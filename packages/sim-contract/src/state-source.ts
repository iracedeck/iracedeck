/**
 * Where the state comes from (#714): the interface every reader holds, and the
 * one implementation every sim uses, put together from one reader per group.
 *
 * Nothing is worked out until it is read. A group is read from the sim the
 * first time someone asks for it after its signal said something changed, and
 * kept, frozen, until the next change. So an update costs what the visible
 * keys read, and a group nobody reads costs nothing.
 */
import type { CameraState, ReplayState, SimState, SimStateGroup } from "./state.js";

/** The sim's state now, and word of every change to it. */
export interface SimStateSource {
  /**
   * The state as of the latest change, or `null` with no sim. The same object
   * until something changes. An update that settles is a change as well: what
   * was read in the middle of it is read again, whether or not a value differs.
   */
  current(): SimState | null;
  /** Calls `listener` after every change, the sim going and coming included. Returns what ends it. */
  subscribe(listener: () => void): () => void;
}

/** When whatever a group is read from changes. Groups that change together share one signal. */
export interface StateSignal {
  /** Calls `listener` after every change, once everything it is read from has settled. */
  onChange(listener: () => void): () => void;
  /**
   * What stands for the sim's latest update, compared by identity: another
   * object as soon as the sim has moved on, even before `onChange`. So code
   * that runs in the middle of an update, such as an event's handler, never
   * gets a state built for the update before. It gets what has been worked out
   * so far; a value the update has yet to work out is right from `onChange` on.
   */
  moment(): unknown;
}

/** How one group is filled: when it can have changed, and what it holds. */
export interface StateGroupProvider<Group extends SimStateGroup> {
  readonly signal: StateSignal;
  /**
   * Takes hold of what the group is read from, as it is now, and returns the
   * reading of it. Called for every state, so it only keeps references to
   * values the sim replaces and never changes; the work belongs in what it
   * returns, which runs at most once, when someone reads the group, perhaps
   * after the sim has moved on. A record that grows and is dear to copy may be
   * looked up there, for the moment taken hold of. What it returns must make a
   * new object, which is frozen.
   */
  readonly capture: () => () => SimState[Group];
}

export type StateGroupProviders = { readonly [Group in SimStateGroup]: StateGroupProvider<Group> };

const NEVER_CHANGES: StateSignal = { onChange: () => () => {}, moment: () => null };

/** A replay the sim says nothing about, and none on screen. */
export const UNKNOWN_REPLAY: ReplayState = {
  isOnScreen: false,
  speed: null,
  hasRace: null,
  resumeSpeed: null,
  time: null,
  sessionName: null,
  lap: null,
  lapsTotal: null,
  canStep: {
    lap: { back: true, forward: true },
    session: { back: true, forward: true },
    viewedCar: { incident: { back: false, forward: false } },
    myCar: { incident: { back: false, forward: false } },
  },
  search: null,
  markers: null,
};

/** No car on camera that the sim says anything about. */
export const UNKNOWN_CAMERA: CameraState = {
  carNumber: null,
  position: null,
  canShowMyCar: false,
  group: null,
  groups: null,
  subCamera: null,
  subCamerasBeside: null,
  beside: { onTrack: null, byNumber: null, byPosition: null },
};

/** The `replay` and `camera` groups of a program that shows and controls neither. */
export const NO_REPLAY: { readonly [Group in "replay" | "camera"]: StateGroupProvider<Group> } = {
  replay: { signal: NEVER_CHANGES, capture: () => () => structuredClone(UNKNOWN_REPLAY) },
  camera: { signal: NEVER_CHANGES, capture: () => () => structuredClone(UNKNOWN_CAMERA) },
};

export interface SimStateSourceOptions {
  /** Whether there is a sim to read. While `false` the state is `null` and no group is read. */
  readonly isPresent: () => boolean;
  readonly groups: StateGroupProviders;
  /**
   * Runs one listener, so that a throw from it stops no other: the caller's
   * error boundary. Must not throw.
   */
  readonly runListener: (listener: () => void) => void;
}

/** One group as of one change: read at most once. */
interface GroupReading {
  readonly get: () => object;
}

/** Freezes a value with every list and object in it. */
function freezeAll<Value>(value: Value): Value {
  if (typeof value === "object" && value !== null) {
    Object.values(Object.freeze(value)).forEach(freezeAll);
  }

  return value;
}

function readOnce(read: () => object): GroupReading {
  let value: object | null = null;

  return { get: () => (value ??= freezeAll(read())) };
}

/**
 * Puts the source together. It listens to the signals from the moment it is
 * built, so build it before anything else that listens to them and then reads
 * the state.
 *
 * A state answers for its own moment however late it is read, so an older one
 * can be compared with the latest. Only what a group takes from a record that
 * grows, as the lap of a replay, is as the record stands at the read.
 */
export function createSimStateSource({ isPresent, groups, runListener }: SimStateSourceOptions): SimStateSource {
  const names = Object.keys(groups) as SimStateGroup[];
  const readings = new Map<SimStateGroup, GroupReading>();
  const moments = new Map<StateSignal, unknown>();
  const listeners = new Set<() => void>();
  let state: SimState | null = null;

  const signals = new Map<StateSignal, SimStateGroup[]>();

  for (const name of names) {
    const { signal } = groups[name];

    signals.set(signal, [...(signals.get(signal) ?? []), name]);
  }

  const forget = (changed: readonly SimStateGroup[]): void => {
    for (const name of changed) readings.delete(name);

    state = null;
  };

  /** Forgets every group whose sim has moved on since it was captured. */
  const catchUp = (): void => {
    for (const [signal, changed] of signals) {
      const moment = signal.moment();

      if (moments.get(signal) === moment) continue;

      moments.set(signal, moment);
      forget(changed);
    }
  };

  for (const [signal, changed] of signals) {
    signal.onChange(() => {
      // Even when the moment is the one already read: a group read in the
      // middle of the update may hold what had not settled yet.
      forget(changed);

      for (const listener of [...listeners]) runListener(listener);
    });
  }

  const build = (): SimState => {
    const built = {};

    for (const name of names) {
      const reading = readings.get(name) ?? readOnce(groups[name].capture());

      readings.set(name, reading);
      Object.defineProperty(built, name, { enumerable: true, get: reading.get });
    }

    return Object.freeze(built) as SimState;
  };

  return {
    current: () => {
      if (!isPresent()) return null;

      catchUp();

      return (state ??= build());
    },
    subscribe: (listener) => {
      // Each subscription is its own, so the same function subscribed twice
      // is called twice and ended one at a time.
      const own = (): void => listener();

      listeners.add(own);

      return () => {
        listeners.delete(own);
      };
    },
  };
}
