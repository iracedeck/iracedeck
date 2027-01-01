/**
 * The steps of a Track Order dial (#1911): iRacing's Next / Previous Car
 * binding, tapped once per step, bounded. Replay Control's dial asks for one
 * step per detent, Camera Controls' for one per rotate event (#1840). Design:
 * §7 of `docs/superpowers/specs/2026-12-01-issue-1911-key-tap-without-blocking.md`.
 *
 * - **One count for the whole plugin.** The steps not yet tapped are signed:
 *   turns add up, a turn the other way cancels steps not yet made, and the count
 *   never passes {@link MAX_PENDING_TRACK_ORDER_STEPS}, so the camera stops soon
 *   after a fast spin does.
 * - **One drain at a time makes them**, each step a camera switch of its own
 *   through the replay engine's one waiter, so other keys go between two steps
 *   rather than behind them all.
 * - **A newer press wins.** The steps still owed are forgotten when a camera key,
 *   a gesture or a lap press comes after them, when something is about to open
 *   the chat (their keys would be typed into it), when the switch is dropped or
 *   replaced, and when a tap fails or the dial has left the screen.
 */
import { queuedKeysWaitCount } from "@iracedeck/deck-core";
import type { ILogger } from "@iracedeck/logger";
import {
  cameraSwitchCount,
  type CameraSwitchOptions,
  isCameraSwitchWaitingFor,
  requestCameraSwitch,
} from "@iracedeck/replay-engine";
import { AsyncLocalStorage } from "node:async_hooks";

/** The token the waiting switch is known by, whichever dial asked for it. */
const STEPS_ORIGIN = "track-order-steps";

/**
 * The most steps that may wait to be tapped: about half a second of taps, so
 * the camera ends at most this many cars behind the dial.
 */
const MAX_PENDING_TRACK_ORDER_STEPS = 5;

export type CarStepDirection = "next" | "previous";

/** The turning dial's side of its steps. */
export interface TrackOrderStepIo {
  /** The name a step interrupts a lap walk under. */
  readonly by: string;
  /** What the waiter's log lines start with. */
  readonly label: string;
  readonly logger: ILogger;
  /** Taps the car binding, unless `isStillWanted` is false when its turn comes; resolves to whether it went out. */
  tapCarStep(direction: CarStepDirection, isStillWanted: () => boolean): Promise<boolean>;
  /** Whether a step may still be made: the dial is on screen and the sim is there. */
  stillValid(): boolean;
  /** The dial's own jump reads, where it has them. */
  readonly jumps?: CameraSwitchOptions["jumps"];
}

/** What a step's switch is called in the log. */
export function describeCarStep(direction: CarStepDirection): string {
  return direction === "next" ? "next car" : "previous car";
}

/** Clockwise, and a positive count of steps, is Next Car. */
function directionOf(steps: number): CarStepDirection {
  return steps > 0 ? "next" : "previous";
}

/** How many newer presses there have been that the steps give way to. */
function newerPresses(): number {
  return cameraSwitchCount() + queuedKeysWaitCount();
}

/**
 * One run through the pending steps, for the dial that turned last.
 * `isStepping` from a step's tap until the next step is asked for; `askedAt` is
 * the count of {@link newerPresses} its last step's request left.
 */
interface Drain {
  io: TrackOrderStepIo;
  /** Runs a step's tap in that turn's own context, so its dial's window focus setting counts (#1654). */
  inTurn: ReturnType<typeof AsyncLocalStorage.snapshot>;
  isStepping: boolean;
  askedAt: number;
  done: Promise<void>;
}

/** Steps asked for and not yet tapped, for the whole plugin: positive is Next Car. */
let pendingSteps = 0;

/** The drain making them, or null when none is. */
let activeDrain: Drain | null = null;

/** @internal Exported for testing */
export function _resetTrackOrderSteps(): void {
  pendingSteps = 0;
  activeDrain = null;
}

/** Forgets the steps left once a newer press has come after them. */
function forgetIfOvertaken(drain: Drain): void {
  if (newerPresses() === drain.askedAt) return;

  drain.askedAt = newerPresses();
  pendingSteps = 0;
}

function addSteps(steps: number): void {
  const total = pendingSteps + steps;

  pendingSteps = Math.max(-MAX_PENDING_TRACK_ORDER_STEPS, Math.min(MAX_PENDING_TRACK_ORDER_STEPS, total));
}

/**
 * A turn whose own binding is unset: it taps nothing, but still cancels the
 * steps left the other way, as any turn back does.
 */
export function cancelTrackOrderSteps(steps: number): void {
  if (Math.sign(steps) !== -Math.sign(pendingSteps)) return;

  pendingSteps = Math.abs(steps) >= Math.abs(pendingSteps) ? 0 : pendingSteps + steps;
}

/**
 * Takes a turn's steps: adds them for the drain already stepping, or starts
 * one. Resolves when that drain ends. `asked` names the turn in the log.
 */
export function stepTrackOrder(io: TrackOrderStepIo, steps: number, asked: string): Promise<void> {
  if (activeDrain?.isStepping) {
    forgetIfOvertaken(activeDrain);
    activeDrain.io = io;
    activeDrain.inTurn = AsyncLocalStorage.snapshot();
    addSteps(steps);

    return activeDrain.done;
  }

  if (activeDrain !== null) {
    forgetIfOvertaken(activeDrain);

    // The switch that waited was replaced or dropped: its steps went with it.
    if (!isCameraSwitchWaitingFor(STEPS_ORIGIN)) pendingSteps = 0;
  }

  addSteps(steps);

  // A drain still waiting behind a jump hands over to this one, whose request
  // takes its place in the waiter.
  const drain: Drain = {
    io,
    inTurn: AsyncLocalStorage.snapshot(),
    isStepping: false,
    askedAt: newerPresses(),
    done: Promise.resolve(),
  };

  activeDrain = drain;
  drain.done = drainSteps(drain, asked);

  return drain.done;
}

/** Makes the pending steps one camera switch at a time, re-reading the count after each. */
async function drainSteps(drain: Drain, turn: string): Promise<void> {
  let asked = turn;

  while (activeDrain === drain && pendingSteps !== 0) {
    const didStep = await requestStep(drain, asked);

    // A later turn took over while this one waited.
    if (activeDrain !== drain) return;

    forgetIfOvertaken(drain);

    if (!didStep || (pendingSteps !== 0 && !drain.io.stillValid())) pendingSteps = 0;

    asked = `steps left=${pendingSteps}`;
  }

  if (activeDrain === drain) activeDrain = null;
}

/**
 * Asks the engine's one camera-switch waiter (`requestCameraSwitch`, #1467)
 * for one step's tap: made at once on a quiet replay or live, or behind a
 * position jump under way as the one switch that waits for the whole plugin,
 * key and dial alike. The direction is read as the switch goes out, since turns
 * made while it waited may have changed it. Resolves with whether the step was
 * made: false when the switch was dropped or replaced, or the tap did not go
 * out. A step a newer press overtook in the keyboard's queue counts as made:
 * the drain has forgotten the steps from before that press by then, and the
 * ones left are a later turn's.
 */
async function requestStep(drain: Drain, asked: string): Promise<boolean> {
  const { io, inTurn } = drain;
  let didStep = false;

  const chatAt = queuedKeysWaitCount();

  drain.isStepping = false;

  const step = async (): Promise<void> => {
    // Turned back to where it began while it waited, or another drain's now.
    if (activeDrain !== drain || pendingSteps === 0) return;

    // The chat was opened while it waited: its key would be typed there.
    if (queuedKeysWaitCount() !== chatAt) return;

    const direction = directionOf(pendingSteps);

    drain.isStepping = true;
    pendingSteps -= Math.sign(pendingSteps);

    const pressesAt = newerPresses();
    let isOvertaken = false;
    const isSent = await inTurn(() =>
      io.tapCarStep(direction, () => {
        isOvertaken = newerPresses() !== pressesAt;

        // Asked of the dial that turned last: a turn made while the tap waited took the steps over.
        return !isOvertaken && drain.io.stillValid();
      }),
    );

    didStep = isSent || isOvertaken;
  };

  const asking = requestCameraSwitch(step, {
    by: io.by,
    origin: STEPS_ORIGIN,
    label: io.label,
    name: describeCarStep(directionOf(pendingSteps)),
    asked,
    surface: "the dial",
    stillValid: () => io.stillValid(),
    ...(io.jumps && { jumps: io.jumps }),
    logger: io.logger,
  });

  drain.askedAt = newerPresses();
  await asking;

  return didStep;
}
