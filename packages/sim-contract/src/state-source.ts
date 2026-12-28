/**
 * Where the state comes from (#714): the interface every reader holds, and the
 * one implementation every sim uses, put together from one reader per group.
 *
 * Nothing is worked out until it is read. A group is read from the sim the
 * first time someone asks for it after its signal said something changed, and
 * kept, frozen, until the next change. So an update costs what the visible
 * keys read, and a group nobody reads costs nothing.
 */
import type { SimState, SimStateGroup } from "./state.js";

/** The sim's state now, and word of every change to it. */
export interface SimStateSource {
  /** The state as of the latest change, or `null` with no sim. The same object until something changes. */
  current(): SimState | null;
  /** Calls `listener` after every change, the sim going and coming included. Returns what ends it. */
  subscribe(listener: () => void): () => void;
}

/** Word that whatever a group is read from has changed. Groups that change together share one signal. */
export interface StateSignal {
  onChange(listener: () => void): () => void;
}

/** How one group is filled: when it can have changed, and what it holds now. */
export interface StateGroupProvider<Group extends SimStateGroup> {
  readonly signal: StateSignal;
  readonly read: () => SimState[Group];
}

export type StateGroupProviders = { readonly [Group in SimStateGroup]: StateGroupProvider<Group> };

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

/** One group as of one change: read from the sim at most once. */
interface GroupReading {
  readonly get: () => object;
}

function readOnce(read: () => object): GroupReading {
  let value: object | null = null;

  return { get: () => (value ??= Object.freeze(read())) };
}

/**
 * Puts the source together. It listens to the signals from the moment it is
 * built, so build it before anything else that listens to them and then reads
 * the state.
 *
 * A group that nobody read while its state was the latest is read later than
 * the moment the state stands for. Read what you need when you are handed the
 * state, and don't keep it.
 */
export function createSimStateSource({ isPresent, groups, runListener }: SimStateSourceOptions): SimStateSource {
  const names = Object.keys(groups) as SimStateGroup[];
  const readings = new Map<SimStateGroup, GroupReading>();
  const listeners = new Set<() => void>();
  let state: SimState | null = null;

  const signals = new Map<StateSignal, SimStateGroup[]>();

  for (const name of names) {
    const { signal } = groups[name];

    signals.set(signal, [...(signals.get(signal) ?? []), name]);
  }

  for (const [signal, changed] of signals) {
    signal.onChange(() => {
      for (const name of changed) readings.delete(name);

      state = null;

      for (const listener of [...listeners]) runListener(listener);
    });
  }

  const build = (): SimState => {
    const built = {};

    for (const name of names) {
      const reading = readings.get(name) ?? readOnce(groups[name].read);

      readings.set(name, reading);
      Object.defineProperty(built, name, { enumerable: true, get: reading.get });
    }

    return Object.freeze(built) as SimState;
  };

  return {
    current: () => {
      if (!isPresent()) return null;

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
