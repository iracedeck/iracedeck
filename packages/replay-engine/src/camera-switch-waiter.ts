/**
 * The one camera-switch policy (#1467, Decision 3 of
 * `docs/superpowers/specs/2026-10-20-issue-1467-replay-engine-package.md`;
 * #1428 / #1435, `docs/superpowers/specs/2026-10-24-issue-1428-camera-keys-during-replay-jump.md`):
 * every camera switch an action's key or dial makes goes through
 * {@link requestCameraSwitch}: Replay Control's (the dial's Track Order turn
 * and Jump to My Car gesture; the keys' Jump to My Car, Next / Prev Car and
 * Next / Prev Car Number), Camera Controls' keypad and dial, and Race Admin's
 * Car Selector focus press. Camera Controls' Set Camera State, flags on the
 * camera rather than a target, is sent at once and never comes here. Moved
 * from the dial's Track Order mode (#801), where it began.
 *
 * - **A walk is interrupted first, and nothing else** (#1428 / #1435): a
 *   camera switch in the middle of a Jump to Fastest Lap or Jump to Race
 *   Start walk would point its searches at another car, so the switch
 *   interrupts it (`interruptLapWalks`). The walk keeps its claim, stops its
 *   search and puts the replay back — frame, speed, and its own camera move
 *   undone — and the switch goes out after that. Only the search is
 *   interruptible: a walk that has its answer is jumping to the lap, which
 *   the switch waits for like any jump. A record jump's run, a marker jump's
 *   or the paced search's is left standing. The walks are interrupted at the
 *   request, since a walk would keep moving the replay meanwhile, and again
 *   when the switch goes out; a walk the second interrupt catches is waited
 *   for in turn. A switch that changes only the camera's angle, not its car,
 *   passes `interruptsWalks: false` and leaves a walk alone.
 * - **A lap press drops a switch still waiting from before it** (#1428 /
 *   #1435): Jump to Fastest Lap or Jump to Race Start is the newer press, so
 *   the older switch never goes out at the walk's first quiet moment to
 *   interrupt it, and the wait it sat behind ends with it. A camera switch
 *   asked for after the press interrupts its walk as above, and waits on its
 *   own.
 * - **A switch during a position jump waits for it**: a jump swallows a
 *   camera change (9 of 9, #1430's captures), a search does not. The wait is
 *   the gate's for jumps only, with no claim, so it takes no cursor and
 *   cancels nothing: the jump lands, its playback step runs, and the switch
 *   follows. A jump that starts meanwhile is waited for too. Two holds count
 *   as under way beside the jump reads, whatever reads a caller injects: a
 *   lap press winding down (interrupted, or past its search; its last replay
 *   command and its own camera step still to come), and a jump sequence with a frame
 *   from its press until its `end()` (`isReplayJumpSequenceOpen`), so the
 *   switch follows the jump's own camera switch after its landing rather
 *   than racing it. A paced search's run opens no frame and holds nothing.
 *   Every hold is a read of state the plugin keeps, never a timer.
 * - **One switch waits for the whole plugin.** A further switch meanwhile,
 *   from any key or dial, replaces it, so however many presses and turns
 *   arrive during a jump the camera moves once. It waits for as long as the
 *   jump takes; it is dropped only at the ceiling #1276 puts on any jump's
 *   wait, when the wait fails, or when the switch is no longer valid (its key
 *   or dial left the screen, or the sim went away; `stillValid`).
 * - **An automated switch yields to a user's** (#1656, decision 4 of
 *   `docs/superpowers/specs/2026-11-08-issue-1656-auto-camera-group-on-car-change.md`):
 *   one asked for with `yields: true` (Auto Group on Car Change's) never
 *   replaces a waiting switch that does not yield, and is dropped instead;
 *   any switch that does not yield replaces a waiting yielding one, ending
 *   its wait and then waiting, or going out, on its own terms, as if nothing
 *   had waited. A yielding switch is also held for the whole of a Jump to
 *   Fastest Lap or Jump to Race Start press and for a paced search's run,
 *   interrupts no walk, outlives a lap press that starts while it waits (it
 *   waits for that press anyway), and has its own ceiling
 *   ({@link YIELDING_SWITCH_MAX_WAIT_MS}). One that says when what asked
 *   for it happened (`triggeredMsAgo`) is dropped, at the request and again
 *   when it would go out after a wait, once a switch that does not yield
 *   has gone out since that moment: the user answered the trigger first,
 *   and the automation must not overwrite their pick. One that also says
 *   the earliest that can have been (`earliestTriggerMsAgo`: a change a
 *   periodic read noticed late) is dropped too when the last such switch
 *   changed only the camera's angle (`interruptsWalks: false`) and went
 *   out at or after that earliest moment: an angle pick inside the window
 *   may be the user's answer to the change. A switch of the car inside it
 *   is not, since it may be what made the change. So the automation keeps
 *   no replay state of its own, and the one-slot rule stays here.
 *
 * Not a lane in the replay command gate: the gate's one newest-wins slot
 * holds a speed, search or pause, and the keypad's Next / Prev Car are
 * keystrokes, so `send` is the caller's. Camera sends stay outside the gate's
 * single-sender rule.
 */
import type { ILogger } from "@iracedeck/logger";
import { AsyncResource } from "node:async_hooks";

import { now, pollUntil } from "./engine-clock.js";
import { isLapPressInFlight, isLapPressWindingDown, onLapPressStarted } from "./lap-press.js";
import { interruptLapWalks } from "./lap-walk-owners.js";
import {
  isReplayJumpSequenceOpen,
  readReplayPosition,
  type ReplaySettledOutcome,
  waitForReplaySettled,
} from "./replay-command-gate.js";
import { engineLogger, engineReads } from "./replay-engine-env.js";
import { onReplayLeft } from "./replay-left.js";
import { pendingReplaySearch, SEARCH_QUEUE_MAX } from "./replay-search-queue.js";
import { isSeeking } from "./replay-seek.js";
import { REPLAY_JUMP_MAX_WAIT_MS, STABILIZATION_POLL_INTERVAL_MS } from "./replay-timing.js";

/** How a switch learns of a position jump under way, and waits for the jumps to settle. */
export interface CameraSwitchJumps {
  /** Whether a position jump is under way: a pending target standing, or a seek showing. A search is not one. */
  isUnderWay(): boolean;
  /**
   * Waits until no jump has been under way, with no claim: takes no cursor
   * and sends nothing. `timeoutMs` is what is left of the switch's ceiling;
   * an injected wait may keep its own bound instead.
   */
  waitToSettle(timeoutMs?: number): Promise<ReplaySettledOutcome>;
}

/** What a camera switch is, for the waiter. */
export interface CameraSwitchOptions {
  /** The name the lap walks are interrupted under. */
  readonly by: string;
  /** The opaque token of what asked for it, for {@link subscribeCameraSwitchWaits}; none for one nobody follows. */
  readonly origin?: string;
  /**
   * Whether the switch changes the camera's car, and so interrupts a lap walk
   * (#1428 / #1435): true by default. A switch of the camera's angle only
   * (another camera group or sub-camera on the same car) passes false, since
   * a walk follows the car and not the angle.
   */
  readonly interruptsWalks?: boolean;
  /** What opens the switch's log lines (`Dial track order`, `Replay control`). */
  readonly label: string;
  /** What the switch is called in the log (`next car`, `my car`). */
  readonly name: string;
  /** What asked for it, in the log (`ticks=1`, `Jump to My Car`). */
  readonly asked: string;
  /** What asked for it, as the drop line names it when it is no longer valid (`the dial`, `the key`). */
  readonly surface: string;
  /**
   * Whether the switch may still go out once a wait ends: its key or dial on
   * screen, with the sim to act on — telemetry present, for every surface
   * (#1840). A replay left while it waited does not drop it: iRacing takes a
   * camera switch live as in a replay, so it goes out as a live press would.
   * Replay Control's dial has judged it so since #1806; the keys of Camera
   * Controls, Replay Control and Race Admin, and Camera Controls' dial, once
   * asked for a replay too.
   */
  readonly stillValid: () => boolean;
  /**
   * Called as the switch goes out, with how that ends (rejecting for a send
   * that fails, which the waiter also logs): what tells a caller who has to
   * answer at once whether it went out or waits. Never called for a switch
   * that was dropped or replaced.
   */
  readonly onSent?: (sending: Promise<unknown>) => void;
  /**
   * Whether the switch is an automation's rather than a user's, and so gives
   * way to the user's (#1656): false by default. A yielding switch never
   * replaces a waiting switch that does not yield (it is dropped instead),
   * and any switch that does not yield replaces a waiting yielding one. It is
   * also held while a Jump to Fastest Lap or Jump to Race Start press is in
   * flight, its walk included, and while a paced search runs; never
   * interrupts a walk, whatever `interruptsWalks` says; and waits up to
   * {@link YIELDING_SWITCH_MAX_WAIT_MS} rather than the ceiling of one jump.
   */
  readonly yields?: boolean;
  /**
   * With `yields` only: how long before this request what asked for it
   * happened, in ms (Auto Group's: the camera's car changing, the settle time
   * before its request). A switch that does not yield and has gone out (its
   * `send` called) at or after that moment is the user's own answer to it, so
   * the yielding switch is dropped: at the request, and again when it would
   * go out after a wait. A duration, not a time, so the caller needs no
   * reading of the engine clock; the waiter turns it into an engine time at
   * the request. Left out, or not a finite number, nothing already sent drops
   * the switch; ignored on a switch that does not yield, which is never
   * dropped this way.
   */
  readonly triggeredMsAgo?: number;
  /**
   * With `yields` and `triggeredMsAgo` only: how long before this request
   * what asked for it can have happened at the earliest, in ms, when the
   * caller saw it late. Auto Group's car change seen by its periodic read (a
   * paused replay's frozen tick) happened somewhere after the previous read
   * that still showed the old car; this is that read's age, and
   * `triggeredMsAgo` the age of the read that saw the change. A switch that
   * does not yield, changes only the camera's angle (`interruptsWalks:
   * false`), is the last such switch to have gone out, and went out at or
   * after this earlier moment may be the user's answer to the change, so the
   * yielding switch is dropped as for one sent after `triggeredMsAgo`. A
   * switch of the car inside the window is no answer: it may be what changed
   * the car, and the automation then answers it. Cycle Driving Cam's
   * fallback for a car with no car number (`switchPos` with the car index as
   * a position) can move the car while counting as angle-only, and the
   * automation then gives way: the safe direction, and the same angle-only
   * treatment that fallback already gets for walks. Left out, not a finite
   * number, or shorter than `triggeredMsAgo`, the bound is the trigger itself.
   */
  readonly earliestTriggerMsAgo?: number;
  /**
   * The jump reads; the gate's own ({@link isReplayJumpUnderWay}, {@link waitForReplayJumpsToLand}) by default.
   * The plugin's holds ({@link isHeldByPlugin}) are added to whichever reads are used.
   */
  readonly jumps?: CameraSwitchJumps;
  /** Where the switch's log lines go; the engine's `CameraSwitch` scope by default. */
  readonly logger?: ILogger;
}

/** One switch asked for: its send and what it is. */
interface CameraSwitchRequest {
  readonly send: () => unknown;
  readonly options: CameraSwitchOptions;
  /** A yielding switch's trigger, on the engine clock (`triggeredMsAgo` before the request); null when it gave none. */
  readonly triggeredAt: number | null;
  /**
   * The earliest that trigger can have been, on the engine clock
   * (`earliestTriggerMsAgo` before the request, never after `triggeredAt`);
   * null when it gave no trigger.
   */
  readonly earliestTriggerAt: number | null;
}

/**
 * The longest a yielding switch waits (#1656): a full paced search,
 * `SEARCH_QUEUE_MAX` searches each waited for at most `REPLAY_JUMP_MAX_WAIT_MS`
 * by its runner (20 minutes). A yielding switch waits for the whole run, and
 * the ceiling of one jump would drop it in the middle of a long one. Every
 * hold it waits on still ends on a read, so this bound only gives up on a
 * hold that never ends, and a long one costs nothing meanwhile: the switch
 * never stands in a user's way (any switch that does not yield replaces it),
 * and one whose automation stopped is dropped by its `stillValid()` once the
 * wait ends. Each wait for the jumps inside it is still bounded by
 * `REPLAY_JUMP_MAX_WAIT_MS`.
 */
export const YIELDING_SWITCH_MAX_WAIT_MS = SEARCH_QUEUE_MAX * REPLAY_JUMP_MAX_WAIT_MS;

/** See {@link cameraSwitchCount}. */
let askedCount = 0;

/**
 * How many camera moves a user has asked for: every switch that does not
 * yield, and every lap press. A caller that makes one turn's switches one by
 * one (the dial's Track Order steps, #1911) reads it after its own request,
 * and has been overtaken once it has changed.
 */
export function cameraSwitchCount(): number {
  return askedCount;
}

/** The one camera switch waiting behind a jump, for the whole plugin: the newest one asked for. */
let waiting: CameraSwitchRequest | null = null;

/** A switch of `origin`'s that began or stopped waiting. */
export interface CameraSwitchWaitNotice {
  readonly origin: string;
  readonly isWaiting: boolean;
  /** Whether it was given up: what it waited for never ended. Not one replaced, or no longer valid. */
  readonly hasGivenUp: boolean;
}

const waitListeners = new Set<(notice: CameraSwitchWaitNotice) => void>();

/** Calls `listener` whenever a switch that names its origin begins or stops waiting. Returns what ends it. */
export function subscribeCameraSwitchWaits(listener: (notice: CameraSwitchWaitNotice) => void): () => void {
  waitListeners.add(listener);

  return () => waitListeners.delete(listener);
}

/** Whether the one switch that waits is `origin`'s. */
export function isCameraSwitchWaitingFor(origin: string): boolean {
  return waiting?.options.origin === origin;
}

function tellWait(notice: CameraSwitchWaitNotice): void {
  for (const listener of waitListeners) {
    try {
      listener(notice);
    } catch (error) {
      engineLogger("CameraSwitch").debug(`Camera switch listener failed: ${String(error)}`);
    }
  }
}

/** Puts `next` in the one waiting place, or empties it, and tells whose wait that ends and begins. */
function setWaiting(next: CameraSwitchRequest | null, hasGivenUp = false): void {
  const before = waiting?.options.origin;
  const after = next?.options.origin;

  waiting = next;

  if (before === after) return;

  if (before !== undefined) tellWait({ origin: before, isWaiting: false, hasGivenUp });

  if (after !== undefined) tellWait({ origin: after, isWaiting: true, hasGivenUp: false });
}

/** The wait that switch sits behind, or null when none waits. */
let waiter: Promise<void> | null = null;

/** Which wait {@link waiter} is, so a wait that ended clears only itself. */
let waitGeneration = 0;

/**
 * The last switch that does not yield to go out, its `send` called: when, on
 * the engine clock, its name for the drop line, and whether it changed only
 * the camera's angle (`interruptsWalks: false`). A yielding switch whose
 * trigger is no later than this is dropped (`triggeredMsAgo`, #1656), and so
 * is one whose earliest trigger is no later than an angle-only one
 * (`earliestTriggerMsAgo`). One record, not one per kind: a switch of the
 * car after an angle pick is the likelier cause of the change seen, so the
 * pick before it answers nothing.
 */
let lastUserSend: { readonly at: number; readonly name: string; readonly angleOnly: boolean } | null = null;

/** The gate's jump reads: the default for a switch that injects none. */
const GATE_JUMPS: CameraSwitchJumps = {
  isUnderWay: () => isReplayJumpUnderWay(),
  waitToSettle: (timeoutMs) => waitForReplayJumpsToLand(timeoutMs),
};

/**
 * Whether a position jump is under way, on a fresh reading: a target
 * standing (settled against this reading first), or a seek showing in a
 * replay. A search is not one.
 */
function isReplayJumpUnderWay(): boolean {
  const telemetry = engineReads().readTelemetry();

  return readReplayPosition(telemetry)?.seeking === true || (engineReads().inReplay() && isSeeking(telemetry));
}

/**
 * Waits until no jump has been under way on three reads 50 ms apart, with no
 * claim and bounded by the longest any jump waits (`REPLAY_JUMP_MAX_WAIT_MS`),
 * or by what is left of it: a jump that starts meanwhile is waited for too.
 * Takes no cursor and sends nothing.
 */
function waitForReplayJumpsToLand(timeoutMs: number = REPLAY_JUMP_MAX_WAIT_MS): Promise<ReplaySettledOutcome> {
  return waitForReplaySettled({ jumpsOnly: true, reads: 3, timeoutMs });
}

/**
 * What the plugin holds a camera switch for beside the jump reads (#1428 /
 * #1435): a lap press winding down — a walk a camera switch interrupted,
 * putting the replay back and undoing its own camera move, or one past its
 * search, jumping to the lap or putting back a search that came to nothing,
 * its own camera step still to run — and a jump sequence with a
 * frame that has not ended — between its landing and its `end()` it runs its
 * own camera switch and its playback step. Both are reads of what the plugin
 * keeps, not of a timer.
 */
function isHeldByPlugin(): boolean {
  return isLapPressWindingDown() || isReplayJumpSequenceOpen();
}

/**
 * What holds a yielding switch beside {@link isHeldByPlugin} (#1656): a Jump
 * to Fastest Lap or Jump to Race Start press in flight, its walk included, and
 * a paced search's run. Both are the user's, and an automated switch neither
 * interrupts the one nor lands in the middle of the other.
 */
function isHeldForYielding(): boolean {
  return isLapPressInFlight() || pendingReplaySearch() !== null;
}

/** Whether the plugin holds a switch of this kind: a yielding one is held for more. */
function isHeld(yields: boolean): boolean {
  return isHeldByPlugin() || (yields && isHeldForYielding());
}

function yieldsOf(options: CameraSwitchOptions): boolean {
  return options.yields === true;
}

/** How the failed-wait line names a dropped switch: a user's is a tap, an automation's is not. */
function droppedOf(options: CameraSwitchOptions): string {
  return yieldsOf(options) ? "automatic switch dropped" : "tap dropped";
}

/** How long before the request a yielding switch's trigger was, from its `triggeredMsAgo`; null when it gave none it can use. */
function triggerAgeOf(options: CameraSwitchOptions): number | null {
  const ago = options.triggeredMsAgo;

  if (!yieldsOf(options) || typeof ago !== "number" || !Number.isFinite(ago)) return null;

  return Math.max(0, ago);
}

/**
 * The earliest a yielding switch's trigger can have been, `earliestTriggerMsAgo`
 * before `at`: never after the trigger itself, and the trigger when it gave no
 * usable bound.
 */
function earliestTriggerAtOf(options: CameraSwitchOptions, triggeredAt: number, at: number): number {
  const ago = options.earliestTriggerMsAgo;

  if (typeof ago !== "number" || !Number.isFinite(ago)) return triggeredAt;

  return Math.min(triggeredAt, at - Math.max(0, ago));
}

/**
 * One switch asked for, with its trigger and earliest trigger on the engine
 * clock. The clock is read only for a switch with a trigger it can use, and
 * then once for both moments (#1805): two ages measured from two reads would
 * move the earliest moment by however far the clock moved between them. A
 * switch with no trigger reads no clock here, so a clock that throws fails
 * its wait, where the waiter logs and drops it, not its request.
 */
function requestOf(send: () => unknown, options: CameraSwitchOptions): CameraSwitchRequest {
  const age = triggerAgeOf(options);

  if (age === null) return { send, options, triggeredAt: null, earliestTriggerAt: null };

  const at = now();
  const triggeredAt = at - age;

  return { send, options, triggeredAt, earliestTriggerAt: earliestTriggerAtOf(options, triggeredAt, at) };
}

/**
 * Why a yielding switch is dropped because the user answered what asked for
 * it first, for its drop line: the last switch that does not yield went out
 * at or after its trigger, or changed only the angle and went out at or
 * after the earliest the trigger can have been. Null when neither holds, or
 * the switch gave no trigger.
 */
function answeredBy(request: CameraSwitchRequest): string | null {
  if (request.triggeredAt === null || request.earliestTriggerAt === null || lastUserSend === null) return null;

  if (lastUserSend.at >= request.triggeredAt) {
    return `the ${lastUserSend.name} switch went out after what asked for it`;
  }

  if (lastUserSend.angleOnly && lastUserSend.at >= request.earliestTriggerAt) {
    return `the ${lastUserSend.name} switch, of the angle only, went out when what asked for it may already have happened`;
  }

  return null;
}

function jumpsOf(options: CameraSwitchOptions): CameraSwitchJumps {
  return options.jumps ?? GATE_JUMPS;
}

/**
 * Whether the replay has been left and not come back since: the engine's own
 * departure event (`onReplayLeft`), which is held through the plugin's seeks.
 * Not the debounced replay state alone, which reads false a second into a
 * long seek in an in-session replay — exactly when a switch must wait.
 */
let replayDeparted = false;

onReplayLeft(() => {
  replayDeparted = true;
});

/** Whether the replay has been left, on a fresh reading: back in a replay, the departure no longer stands. */
function hasLeftReplay(): boolean {
  if (engineReads().inReplay()) replayDeparted = false;

  return replayDeparted;
}

/**
 * Whether anything a switch waits for is under way: a jump, or one of the
 * plugin's holds. Not once the replay has been left: live, no seek can
 * swallow the switch, and a jump or walk left standing by the departure (its
 * target not yet given up, its landing wait not yet run out) must not park a
 * live Camera Controls or Race Admin press behind it, to wait out a landing
 * that no longer matters.
 */
function isUnderWay(options: CameraSwitchOptions): boolean {
  return !hasLeftReplay() && (jumpsOf(options).isUnderWay() || isHeld(yieldsOf(options)));
}

/**
 * Waits until nothing a switch waits for is under way: the plugin's holds
 * end, then the jumps settle, and again while a hold has begun meanwhile.
 * Bounded overall by `REPLAY_JUMP_MAX_WAIT_MS` from the start, or for a
 * yielding switch by {@link YIELDING_SWITCH_MAX_WAIT_MS}, each wait for the
 * jumps inside it by `REPLAY_JUMP_MAX_WAIT_MS` still; both only give up:
 * every end is a read.
 *
 * Ends early, `orphaned`, once `isCurrent()` is false: the wait was ended
 * under it (a switch that does not yield replacing a yielding one, a lap
 * press, a reset), and its caller sends nothing for it. The held poll stops
 * at its next read and no further wait for the jumps starts, so presses that
 * keep ending waits during a long paced search do not stack loops polling
 * for up to {@link YIELDING_SWITCH_MAX_WAIT_MS} each. A wait for the jumps
 * already under way runs to its own end, since the gate's wait takes no
 * cancel, and the loop ends after it.
 */
async function waitUntilQuiet(
  jumps: CameraSwitchJumps,
  yields: boolean,
  isCurrent: () => boolean,
): Promise<ReplaySettledOutcome | "orphaned"> {
  const deadline = now() + (yields ? YIELDING_SWITCH_MAX_WAIT_MS : REPLAY_JUMP_MAX_WAIT_MS);
  const left = (): number => Math.max(0, deadline - now());
  const held = (): boolean => isHeld(yields);

  for (;;) {
    if (held()) {
      const released = await pollUntil(
        (): "released" | "orphaned" | undefined => (!isCurrent() ? "orphaned" : held() ? undefined : "released"),
        { intervalMs: STABILIZATION_POLL_INTERVAL_MS, timeoutMs: left() },
      );

      if (released.kind === "timed-out") return "gave-up";
    }

    if (!isCurrent()) return "orphaned";

    const outcome = await jumps.waitToSettle(Math.min(left(), REPLAY_JUMP_MAX_WAIT_MS));

    if (!isCurrent()) return "orphaned";

    if (outcome !== "settled" || !held()) return outcome;

    if (left() === 0) return "gave-up";
  }
}

function loggerOf(options: CameraSwitchOptions): ILogger {
  return options.logger ?? engineLogger("CameraSwitch");
}

/** Interrupts a lap walk for a switch that changes the camera's car. The walk's owner, or null when none was. */
function interruptWalks(options: CameraSwitchOptions): string | null {
  if (options.interruptsWalks === false || yieldsOf(options)) return null;

  const owner = interruptLapWalks(options.by);

  if (owner !== null) {
    loggerOf(options).debug(`${options.label}: ${options.asked}; the ${owner} is interrupted and puts the replay back`);
  }

  return owner;
}

/**
 * Makes the switch, a walk interrupted first. A walk that interrupt catches
 * (one pressed while the switch waited) is waited for in turn: the switch
 * is asked for again, behind the walk putting the replay back. A send that
 * fails is logged here and never rejects: a parked switch goes out through
 * the wait every caller of that wait shares, so its failure is no one
 * caller's to handle.
 */
async function send(request: CameraSwitchRequest): Promise<void> {
  const { options } = request;

  if (interruptWalks(options) !== null) return askForSwitch(request.send, options);

  // Recorded as it goes out, before any await: a yielding switch asked for
  // while this send is still under way already sees it.
  if (!yieldsOf(options)) {
    lastUserSend = { at: now(), name: options.name, angleOnly: options.interruptsWalks === false };
  }

  // Runs the send before anything else can, as a plain call would.
  const sending = (async () => request.send())();

  try {
    options.onSent?.(sending);
    await sending;
  } catch (error) {
    loggerOf(options).warn(
      `${options.label}: the ${options.name} switch failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/** Waits for the jump under way, then makes whatever switch is waiting by then — or drops it. */
async function switchWhenJumpsSettle(starter: CameraSwitchOptions, generation: number): Promise<void> {
  let outcome: ReplaySettledOutcome | "orphaned";

  try {
    outcome = await waitUntilQuiet(jumpsOf(starter), yieldsOf(starter), () => waitGeneration === generation);
  } catch (error) {
    // A wait that failed sends nothing, and leaves no switch waiting: the
    // next one asked for is one of its own, by a listener told of this too.
    if (waitGeneration === generation) {
      waiter = null;
      setWaiting(null, true);
    }

    loggerOf(starter).warn(
      `${starter.label}: ${droppedOf(starter)}, the wait for the jump under way failed: ${error instanceof Error ? error.message : String(error)}`,
    );

    return;
  } finally {
    // The wait is over: a switch asked for from here on is one of its own,
    // never one folded into a switch that is already going out.
    if (waitGeneration === generation) waiter = null;
  }

  // A wait ended under it sends nothing: what it held is dropped or waits on its own.
  if (waitGeneration !== generation || outcome === "orphaned") return;

  const turn = waiting;

  setWaiting(null, outcome !== "settled");

  if (turn === null) return;

  const { options } = turn;

  if (outcome !== "settled") {
    loggerOf(options).debug(
      yieldsOf(options)
        ? `${options.label}: automatic switch dropped (${options.name}), the replay was still busy at the longest it waits`
        : `${options.label}: tap dropped (${options.name}), the jump under way did not land within the longest a jump waits`,
    );

    return;
  }

  if (!options.stillValid()) {
    loggerOf(options).debug(
      yieldsOf(options)
        ? `${options.label}: automatic switch dropped (${options.name}), ${options.surface} no longer asks for it`
        : `${options.label}: tap dropped (${options.name}), ${options.surface} left the screen or the sim went away while it waited`,
    );

    return;
  }

  // Today a switch that does not yield ends a waiting yielding one's wait
  // before it goes out (endYieldingWait), so this drop is the second line:
  // it keeps the rule whole for any path that sends one while this waited.
  const answered = answeredBy(turn);

  if (answered !== null) {
    loggerOf(options).debug(`${options.label}: automatic switch dropped (${options.name}), ${answered}`);

    return;
  }

  await send(turn);
}

/**
 * Asks for a camera switch: made at once on a quiet replay, or behind a
 * position jump under way as the one switch that waits for the whole plugin,
 * replacing any switch already waiting. A lap walk is interrupted at once,
 * not when the switch goes out: it would keep moving the replay meanwhile,
 * and the switch then waits for it to put the replay back. A yielding switch
 * (`yields`, #1656) is dropped while a switch that does not yield waits, and
 * a switch that does not yield ends a yielding one's wait and then goes on as
 * if nothing had waited. A yielding switch with a `triggeredMsAgo` is
 * dropped once a switch that does not yield has gone out since its trigger,
 * or the last one changed only the angle and went out since the earliest
 * that trigger can have been (`earliestTriggerMsAgo`). Resolves when the
 * switch has gone out, failed (logged) or been dropped; never rejects for a
 * failed send.
 */
export function requestCameraSwitch(sendSwitch: () => unknown, options: CameraSwitchOptions): Promise<void> {
  if (!yieldsOf(options)) askedCount++;

  return askForSwitch(sendSwitch, options);
}

/** {@link requestCameraSwitch}, for a switch already counted: one asked for again behind a walk it interrupted. */
function askForSwitch(sendSwitch: () => unknown, options: CameraSwitchOptions): Promise<void> {
  // One that waits goes out in the wait of whichever press began it, so it
  // keeps its own press's context: that holds the key's window focus setting.
  const request = requestOf(AsyncResource.bind(sendSwitch), options);
  const answered = answeredBy(request);

  if (answered !== null) {
    loggerOf(options).debug(`${options.label}: automatic switch dropped (${options.name}), ${answered}`);

    return Promise.resolve();
  }

  if (yieldsOf(options) && waiting !== null && !yieldsOf(waiting.options)) {
    loggerOf(options).debug(
      `${options.label}: automatic switch dropped (${options.name}), the ${waiting.options.name} switch waiting for a jump goes first`,
    );

    return Promise.resolve();
  }

  interruptWalks(options);

  if (!yieldsOf(options) && waiting !== null && yieldsOf(waiting.options)) endYieldingWait(options);

  if (waiter !== null) {
    const replaced = waiting?.options.name;

    setWaiting(request);
    loggerOf(options).debug(
      `${options.label}: ${options.asked}; the switch waiting for a jump now goes to the ${options.name}` +
        (replaced === undefined ? "" : ` (was ${replaced})`),
    );

    return waiter;
  }

  if (!isUnderWay(options)) return send(request);

  setWaiting(request);
  loggerOf(options).debug(
    `${options.label}: ${options.asked}; a jump is under way, the ${options.name} switch waits for it`,
  );

  const generation = ++waitGeneration;
  const run = switchWhenJumpsSettle(options, generation);

  // Set after the call: a wait that ended at once (one that threw before its
  // first await) has already cleared nothing of its own, so the run clears
  // it when it settles, either way.
  waiter = run;

  const clear = (): void => {
    if (waitGeneration === generation && waiter === run) waiter = null;
  };

  run.then(clear, clear);

  return run;
}

/**
 * Ends the wait under way with the switch in it, which it returns. The wait
 * goes first, so that a listener told of the switch can ask for one of its own.
 */
function endWait(): CameraSwitchRequest | null {
  const dropped = waiting;

  if (waiter !== null) {
    waiter = null;
    waitGeneration++;
  }

  setWaiting(null);

  return dropped;
}

/**
 * A switch that does not yield replaces a waiting yielding one (#1656): the
 * yielding switch is dropped and its wait ends, as a lap press ends one, so
 * the new switch waits by its own holds, ceiling and jump reads rather than
 * a yielding switch's, or goes out at once when nothing it waits for is
 * under way.
 */
function endYieldingWait(by: CameraSwitchOptions): void {
  const dropped = endWait();

  if (dropped === null) return;

  const { options } = dropped;

  loggerOf(options).debug(
    `${options.label}: automatic switch dropped (${options.name}), the ${by.name} switch asked for after it goes instead`,
  );
}

/**
 * A lap press drops the switch still waiting from before it (#1428 / #1435):
 * the press is the newer one, and the older switch would otherwise go out at
 * its walk's first quiet moment and interrupt it. The wait it sat behind ends
 * with it, as {@link _resetCameraSwitchWaiter} ends one: its run stops at
 * its next read and sends nothing, and a switch asked for after the press is one of
 * its own — its own ceiling from its own request, and its own jump reads —
 * never folded into the older wait. A yielding switch (#1656) is the
 * exception: it is held for the whole press in any case and interrupts no
 * walk, so it keeps waiting, in its own wait, and goes out after the press.
 */
onLapPressStarted((label) => {
  askedCount++;

  if (waiting !== null && yieldsOf(waiting.options)) {
    const { options } = waiting;

    loggerOf(options).debug(`${options.label}: the ${options.name} switch waits for the ${label} press too`);

    return;
  }

  const dropped = endWait();

  if (dropped === null) return;

  const { options } = dropped;

  loggerOf(options).debug(`${options.label}: tap dropped (${options.name}), a ${label} press came after it`);
});

/**
 * A jump that brings its own view is the newer choice (#2023): a switch still
 * waiting from before it is dropped where that view replaces what it would
 * change, or it would go out after the jump's own and win. So one that brings
 * the car alone leaves a switch of the angle waiting, and Auto Group's, which
 * yields by its own rules. The jump counts as a camera move of the user's.
 */
export function dropCameraSwitchBefore(by: string, brings: "car" | "car and group"): void {
  askedCount++;

  if (waiting === null) return;

  const { options } = waiting;

  if (brings === "car" && (yieldsOf(options) || options.interruptsWalks === false)) return;

  endWait();
  loggerOf(options).debug(
    `${options.label}: ${yieldsOf(options) ? "automatic switch" : "tap"} dropped (${options.name}), a ${by} came after it`,
  );
}

/** Records a user's switch made outside the waiter, so that a yielding switch triggered before it gives way. */
export function noteCameraSwitchSent(name: string, angleOnly: boolean): void {
  lastUserSend = { at: now(), name, angleOnly };
}

/** Whether a camera switch is waiting behind a jump. */
export function isCameraSwitchWaiting(): boolean {
  return waiting !== null;
}

/**
 * @internal For tests: forgets the switch waiting behind a jump. The wait
 * itself stops at its next read and sends nothing.
 */
export function _resetCameraSwitchWaiter(): void {
  waiting = null;
  waitListeners.clear();
  waiter = null;
  waitGeneration++;
  replayDeparted = false;
  lastUserSend = null;
  askedCount = 0;
}
