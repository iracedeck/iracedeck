/**
 * Replay Control dial — Track Order (#801): iRacing's Next Car / Previous Car
 * binding, one tap per detent, bounded. Camera Controls'
 * Track Order rotation, and named after it (stored `track-order`; it was Car
 * until the maintainer's second test round, when nothing had shipped under
 * that value). A rotation mode of the dial surface
 * (`replay-control-dial-mode.ts`). Design:
 * `docs/superpowers/specs/2026-10-12-issue-801-replay-control-dial-stepping.md`
 * ("Car", "The display"), and for the steps §7 of
 * `docs/superpowers/specs/2026-12-01-issue-1911-key-tap-without-blocking.md`.
 *
 * - **One car per detent, bounded** (#1911). A turn asks for `|ticks|` steps.
 *   The steps not yet tapped are one signed count for the whole plugin: turns
 *   add up, a turn the other way cancels steps not yet made, and the count never
 *   passes {@link MAX_PENDING_TRACK_ORDER_STEPS}, so the camera stops soon after
 *   a fast spin does. One drain at a time makes them, each step a camera switch
 *   of its own, so other keys go between two steps rather than behind them all.
 *   The keys are the ones Camera Controls' Track Order dial and the keypad's car
 *   modes tap (`CAR_CYCLE_BINDING_KEYS`, V / Shift+V by default, SimHub roles
 *   included).
 * - **A walk is cancelled first, and nothing else**: a camera switch in the
 *   middle of a Jump to Fastest Lap or Jump to Race Start walk would point
 *   its searches at another car. A record jump's run, a marker jump's or the
 *   paced search's is left standing.
 * - **A turn during a position jump waits for it**: a jump swallows the tap
 *   (9 of 9, #1430's captures), a search does not. The wait is the gate's for
 *   jumps only, with no claim, so it takes no cursor and cancels nothing: the
 *   jump lands, its playback step runs, and the tap follows. A jump that
 *   starts meanwhile is waited for too.
 * - **One switch waits for the whole plugin.** A further turn meanwhile, on this
 *   dial or another, replaces it with the same drain, so the turns made during a
 *   jump add up. A camera key's press replaces it too, and is replaced by it:
 *   the steps still owed are then forgotten, as they are whenever the switch is
 *   dropped or a tap fails, and when a camera key, a gesture or a lap press comes
 *   between two steps. It waits for as
 *   long as the jump takes; it is dropped only at the ceiling #1276 puts on
 *   any jump's wait, when the dial that turned it has left the screen, or when
 *   the sim has gone away (no telemetry): a replay left meanwhile does not drop
 *   it, since the tap works live too.
 * - **The dial's camera gestures are the same kind of switch**
 *   (`replay-control-camera-gestures.ts`): Jump to My Car and the Focus
 *   gestures cancel only the two walks, wait behind a position jump as the
 *   one waiting switch, and replace a waiting tap or are replaced by a later
 *   turn.
 * - **It works live** (#1806, decision 3 of
 *   `docs/superpowers/specs/2026-11-28-issue-1806-replay-control-owns-car-picks.md`):
 *   iRacing's Next / Previous Car binding moves the camera while spectating
 *   as in a replay, so the surface lets a turn through with telemetry alone,
 *   and with no jump to wait for the tap goes out at once.
 *
 * The waiting is the engine's one camera-switch waiter since #1467
 * (`@iracedeck/replay-engine`'s `camera-switch-waiter.ts`), which every camera
 * switch of the key and the dial goes through; this mode hands it the tap,
 * the dial's own jump reads, and the dial's on-screen check.
 *
 * It sends no replay command, so its origin token is the mode's own, not the
 * dial's, and it draws nothing of #1437's: the token only tells whether the
 * switch that waits is still this mode's.
 *
 * **The box** (the maintainer's second test round, 2026-10-18) shows the
 * viewed car's number, `#12`, and the numbers of the cars on track behind and
 * ahead of it, as Camera Controls' Car # mode flanks its car — only where the
 * per-car track positions are what is on screen: live, in a saved replay, and
 * at the live edge of an in-session replay. Scrubbed back in an in-session replay
 * those arrays read the live field (#1281's capture), so there the number
 * shows alone (`replay-car-arrays.ts`, the rule the lap on screen's fallback
 * reads too). The neighbours are a preview: iRacing's binding picks the car,
 * and the pace car is a stop of its own (#1277). They are drawn in the dash
 * box's neighbours slot, dimmed beside the number, behind on the left and
 * ahead on the right. There is no caption, and its line is kept, so the
 * number has the size and place the other stepping modes' value has. The box
 * label is `TRK ORD`: `TRACK ORDER` ran into the side marks on the Stream
 * Dock knob (`labelClearsSideMarks`); the Mode option keeps the full name.
 */
import { CAR_CYCLE_BINDING_KEY_LIST, CAR_CYCLE_BINDING_KEYS } from "@iracedeck/deck-iracing/car-cycle-bindings";
import { carInWorld, findNearestCarOnTrack, type TelemetryData } from "@iracedeck/iracing-sdk";
import { cameraSwitchCount, isCameraSwitchWaitingFor, NO_CAR_IDX, requestCameraSwitch } from "@iracedeck/replay-engine";

import type { DialNeighbours } from "../../shared/dial-box.js";
import { carArraysTrusted, readingIsBlind } from "./replay-car-arrays.js";
import { carNumberOf } from "./replay-car-numbers.js";
import type { ReplayDialMode, ReplayDialStepIo } from "./replay-control-dial-mode.js";

/** The name a Track Order turn cancels a walk under. */
const CURSOR_OWNER = "dial-track-order";

/**
 * The most steps that may wait to be tapped: about half a second of taps, so
 * the camera ends at most this many cars behind the dial.
 */
const MAX_PENDING_TRACK_ORDER_STEPS = 5;

type CarDirection = keyof typeof CAR_CYCLE_BINDING_KEYS;

/** Clockwise, and a positive count of steps, is Next Car. */
function directionOf(steps: number): CarDirection {
  return steps > 0 ? "next" : "previous";
}

/** What a turn's switch is called in the log. */
function describe(direction: CarDirection): string {
  return direction === "next" ? "next car" : "previous car";
}

/** Makes the switch: the car binding's tap. The waiter has interrupted a walk first. Answers whether it went out. */
async function tapCar(io: ReplayDialStepIo, direction: CarDirection): Promise<boolean> {
  const key = CAR_CYCLE_BINDING_KEYS[direction];
  const sent = await io.tapBinding(key);

  io.logger.info(`Dial track order: ${describe(direction)}`);
  io.logger.debug(`Dial track order: tapped ${key}, result: ${sent}`);

  return sent;
}

/**
 * One run through the pending steps. `isStepping` from a step's tap until the
 * next step is asked for; `askedAt` is the camera switch count its last step's
 * request left.
 */
interface Drain {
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

/**
 * Forgets the steps left once a camera key, a gesture or a lap press has come
 * after them: the newer press wins, and its camera is not moved on.
 */
function forgetIfOvertaken(drain: Drain): void {
  if (cameraSwitchCount() === drain.askedAt) return;

  drain.askedAt = cameraSwitchCount();
  pendingSteps = 0;
}

function addSteps(ticks: number): void {
  const total = pendingSteps + ticks;

  pendingSteps = Math.max(-MAX_PENDING_TRACK_ORDER_STEPS, Math.min(MAX_PENDING_TRACK_ORDER_STEPS, total));
}

/** Takes a turn's steps: adds them for the drain already stepping, or starts one. Resolves when that drain ends. */
function turnBy(io: ReplayDialStepIo, ticks: number): Promise<void> {
  if (activeDrain?.isStepping) {
    forgetIfOvertaken(activeDrain);
    addSteps(ticks);

    return activeDrain.done;
  }

  // The switch that waited was replaced or dropped: its steps went with it.
  if (activeDrain !== null && !isCameraSwitchWaitingFor(CURSOR_OWNER)) pendingSteps = 0;

  addSteps(ticks);

  // A drain still waiting behind a jump hands over to this one, whose request
  // takes its place in the waiter.
  const drain: Drain = { isStepping: false, askedAt: cameraSwitchCount(), done: Promise.resolve() };

  activeDrain = drain;
  drain.done = drainSteps(io, drain, `ticks=${ticks}`);

  return drain.done;
}

/** Makes the pending steps one camera switch at a time, re-reading the count after each. */
async function drainSteps(io: ReplayDialStepIo, drain: Drain, turn: string): Promise<void> {
  let asked = turn;

  while (activeDrain === drain && pendingSteps !== 0) {
    const didStep = await requestStep(io, drain, asked);

    // A later turn took over while this one waited.
    if (activeDrain !== drain) return;

    forgetIfOvertaken(drain);

    if (!didStep || (pendingSteps !== 0 && !io.isStillOnScreen())) pendingSteps = 0;

    asked = `steps left=${pendingSteps}`;
  }

  if (activeDrain === drain) activeDrain = null;
}

/**
 * Asks the engine's one camera-switch waiter (`requestCameraSwitch`, #1467)
 * for one step's tap: made at once on a quiet replay or live, or behind a
 * position jump under way as the one switch that waits for the whole plugin,
 * key and dial alike. The dial's own jump reads and the check that it is
 * still on screen go with it. The direction is read as the switch goes out,
 * since turns made while it waited may have changed it. Resolves with whether
 * the step was made: false when the switch was dropped or replaced, or the tap
 * did not go out.
 */
async function requestStep(io: ReplayDialStepIo, drain: Drain, asked: string): Promise<boolean> {
  let didStep = false;

  drain.isStepping = false;

  const step = async (): Promise<void> => {
    // Turned back to where it began while it waited, or another drain's now.
    if (activeDrain !== drain || pendingSteps === 0) return;

    const direction = directionOf(pendingSteps);

    drain.isStepping = true;
    pendingSteps -= Math.sign(pendingSteps);
    didStep = await tapCar(io, direction);
  };

  const asking = requestCameraSwitch(step, {
    by: CURSOR_OWNER,
    origin: CURSOR_OWNER,
    label: "Dial track order",
    name: describe(directionOf(pendingSteps)),
    asked,
    surface: "the dial",
    stillValid: () => io.isStillOnScreen(),
    jumps: { isUnderWay: () => io.isJumpUnderWay(), waitToSettle: () => io.waitForJumpsToSettle() },
    logger: io.logger,
  });

  drain.askedAt = cameraSwitchCount();
  await asking;

  return didStep;
}

/** The Track Order mode. Clockwise is iRacing's Next Car, the car ahead on track; counter-clockwise Previous Car. */
export const trackOrderMode: ReplayDialMode<ReplayDialStepIo> = {
  label: "TRK ORD",
  rotateDescription: "Cycle Cars by Track Order",
  live: true,

  rotate(ticks, _dial, io) {
    const direction = directionOf(ticks);
    const key = CAR_CYCLE_BINDING_KEYS[direction];

    // `tapBinding` resolves with nothing to say for an unset binding, so check first.
    if (io.isBindingMissing(key)) {
      io.logger.warn("Dial track order: binding not configured, nothing sent");
      io.logger.debug(`Dial track order: direction=${direction}, binding=${key}`);

      return;
    }

    return turnBy(io, ticks);
  },

  view(_dial, io) {
    const position = io.position();
    const telemetry = io.telemetry();
    const carIdx = telemetry?.CamCarIdx;
    const sessionInfo = io.sessionInfo();
    const number =
      typeof carIdx === "number" && carIdx >= 0 && carIdx !== NO_CAR_IDX ? carNumberOf(sessionInfo, carIdx) : null;

    // A tick read mid-seek is not the replay's: the value is null, and the box
    // keeps the car and the neighbours it showed. While a jump is under way in
    // a replay the arrays are not the replay's either, so the number shows
    // alone. Live there is no replay to seek, and the reading is what is on
    // screen: a `seeking` left from a replay jump hides nothing there, as in
    // the Position view.
    const blind = readingIsBlind(io, position);
    const seeking = io.inReplay() && position?.seeking === true;
    const neighbours =
      !blind && number !== null && !seeking && carArraysTrusted(io, telemetry)
        ? neighbourNumbers(telemetry, carIdx as number, sessionInfo)
        : null;

    return {
      value: blind ? null : number === null ? "" : `#${number}`,
      caption: "",
      reserveCaption: true,
      neighbours,
      sides: { left: true, right: true },
      bindingMissing: io.isBindingMissing(CAR_CYCLE_BINDING_KEY_LIST),
    };
  },
};

/**
 * @internal Exported for testing
 *
 * The cars immediately ahead of and behind `carIdx` on track: the SDK's
 * `findNearestCarOnTrack` each way, by `CarIdxLapDistPct` round the lap, over
 * the cars in the world (`carInWorld`) that `isCandidate` accepts. A car at
 * the same lap distance is no neighbour either way (a gap of 0, the SDK's
 * rule), and a tie goes to the lower index. Null either way when there is no
 * other such car (with one, it is both), or the camera car is not in the
 * world: off it, the SDK would fall back to the car nearest the line.
 */
export function trackOrderNeighbours(
  telemetry: TelemetryData | null,
  carIdx: number,
  isCandidate: (idx: number) => boolean = () => true,
): { ahead: number | null; behind: number | null } {
  if (!Array.isArray(telemetry?.CarIdxLapDistPct) || !carInWorld(telemetry)(carIdx)) {
    return { ahead: null, behind: null };
  }

  const options = { skipIdx: (idx: number) => !isCandidate(idx) };

  return {
    ahead: findNearestCarOnTrack(telemetry, carIdx, "ahead", options),
    behind: findNearestCarOnTrack(telemetry, carIdx, "behind", options),
  };
}

/**
 * @internal Exported for testing
 *
 * The numbers that flank the car in the box: the car behind on the left and
 * the car ahead on the right. Only cars with a number in the session info
 * count. Null when there is no other such car on track.
 */
export function neighbourNumbers(
  telemetry: TelemetryData | null,
  carIdx: number,
  sessionInfo: unknown,
): DialNeighbours | null {
  const numberOf = (idx: number): string | null => carNumberOf(sessionInfo, idx);
  const { ahead, behind } = trackOrderNeighbours(telemetry, carIdx, (idx) => numberOf(idx) !== null);

  if (ahead === null || behind === null) return null;

  return { left: `#${numberOf(behind)}`, right: `#${numberOf(ahead)}` };
}
