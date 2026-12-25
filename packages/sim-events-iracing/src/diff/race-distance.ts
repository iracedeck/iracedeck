/**
 * Race distance (issue #1974, epic #939): how much of the race is left, called
 * at fixed marks in the unit of the limit that ends the race, and once when it
 * is half done.
 *
 * - `race.lapsRemaining.crossed`: the race ends on laps and the laps to go
 *   (`SessionLapsRemainEx`, leader-relative in a race, the lap in progress
 *   included) came down to one of `RACE_LAPS_REMAINING_MARKS`;
 * - `race.timeRemaining.crossed`: the race ends on time and the clock
 *   (`SessionTimeRemain`) came down to one of `RACE_TIME_REMAINING_MARKS`,
 *   always in minutes, an hour being 60;
 * - `race.halfway.crossed`: the same reading came down to half the race's
 *   length (`SessionLapsTotal` / `SessionTimeTotal`).
 *
 * **Only the limit that ends the race speaks.** The translator hands in the
 * verdict of `session-limit.ts`' whichever-ends-sooner rule
 * (`raceBindingLimit` in `translator.ts`), so a 10-lap race with a 23.7-hour
 * clock never publishes an hour. Both sides are still followed on every tick,
 * so when the verdict moves to the other side its passed marks stay passed.
 *
 * **One number per side.** `low` is the lowest reading since the side was
 * seeded, and a threshold is crossed on the tick a reading reaches it while
 * `low` was still above it. The first reading after the green, on connecting
 * or on returning from a replay view sets `low` without an event, so nothing
 * already passed is ever called. A drop over several marks publishes the
 * smallest one only.
 *
 * **An extended race starts again.** A reading above `low` by
 * {@link LAPS_EXTENSION_MIN} laps or {@link TIME_EXTENSION_MIN_S} seconds, held
 * for {@link EXTENSION_CONFIRM_TICKS}, is an admin adding laps or time: the
 * side is seeded again at the new reading, and when it is the side that ends
 * the race halfway may be published again. A single lap is not an extension:
 * the counter follows the leader, so it also rises by one when the leader
 * drops out just after crossing the line, and the mark just called would be
 * called again a lap later.
 *
 * **Halfway and a mark in one breath.** In many races the midpoint is a mark
 * (30 laps, 30 minutes), and a driver must not hear the same number twice.
 * The mark is published with `atHalfway: true`, so its callout can leave the
 * moment to the halfway line, and still speak for a driver who turned that
 * line off. For a timed race the flag also covers a mark up to half a minute
 * either side of the midpoint, whose halfway line says the same number of
 * minutes. Halfway is published ahead of the mark on a tick with both.
 *
 * Nothing is published for a midpoint with under {@link HALFWAY_MIN_LAPS} laps
 * or a minute left: the last lap is the leader's white flag's (`leader-white.ts`).
 * Nor for one whose total is unknown; it is never estimated.
 *
 * **Ticks that say nothing.** Outside a race, and before the green, the slice
 * is cleared. A tick is left out whole, both sides, when the session state is
 * `Invalid` or past the race, and when the clock reads zero or less: iRacing
 * reads −1 from the green to the first line crossing and can blip to zero for
 * a tick or two mid-race (#666), and once a clock really has run out no mark is
 * left. A lap count of 0, the leader's chequered flag, is no reading either.
 *
 * A full-course caution changes nothing: the race goes on counting down.
 *
 * The slice is written last, after the work that can throw (#1559), and is
 * wiped whole at the replay wipe, which seeds it again silently.
 */
import {
  RACE_LAPS_REMAINING_MARKS,
  RACE_TIME_REMAINING_MARKS,
  type SimEventMap,
  type SimEventName,
} from "@iracedeck/event-bus";
import {
  type BindingLimit,
  IRSDK_UNLIMITED_LAPS,
  IRSDK_UNLIMITED_TIME,
  isPostRace,
  isPreGreen,
  resolveLapsRemaining,
  resolveTimeRemainingS,
  SessionState,
  type TelemetryData,
} from "@iracedeck/iracing-sdk";
import { type ILogger, silentLogger } from "@iracedeck/logger";

import { createRaceDistanceState, type RaceDistanceSide, type RaceDistanceState } from "../state.js";
import type { EmitFn } from "./types.js";

/** How far the laps to go must rise above their lowest reading to be an extended race; see the module header. */
export const LAPS_EXTENSION_MIN = 2;

/** How far the clock must rise above its lowest reading to be an extended race (seconds): more than any resync of it. */
export const TIME_EXTENSION_MIN_S = 60;

/** Consecutive ticks a rise must hold to be an extended race: about a second at iRacing's 60 Hz. */
export const EXTENSION_CONFIRM_TICKS = 60;

/** The fewest laps to go a midpoint is published with: at one the leader is starting the final lap. */
export const HALFWAY_MIN_LAPS = 2;

/** The events {@link diffRaceDistance} emits (issue #1499): its emitter's type, and its row in `TICK_ORDER`. */
export const RACE_DISTANCE_EVENTS = [
  "race.halfway.crossed",
  "race.lapsRemaining.crossed",
  "race.timeRemaining.crossed",
] as const satisfies readonly SimEventName[];

type HalfwayData = SimEventMap["race.halfway.crossed"]["data"];

/** One side's reading this tick: what is left, and half of the whole; `null` = unknown. */
type SideReading = { left: number | null; half: number | null };

/** Seconds as the whole minutes a line would say: the nearest, half a minute going down. */
function toMinutes(seconds: number): number {
  return Math.ceil(seconds / 60 - 0.5);
}

/** Half of a session total, or `null` when it is missing, unlimited, or less than what is left of it. */
function halfOf(total: number | undefined, unlimited: number, left: number | null): number | null {
  if (typeof total !== "number" || !Number.isFinite(total) || total <= 0 || total >= unlimited) return null;

  return left === null || left > total ? null : total / 2;
}

/** Whether a reading took the side from above `threshold` to it or below. */
function crossed(side: Readonly<RaceDistanceSide>, left: number, threshold: number): boolean {
  return side.low !== null && side.low > threshold && left <= threshold;
}

/** The smallest of `marks` the reading crossed, or `null`; `unit` is the size of one in the reading's own unit. */
function smallestCrossed<M extends number>(
  side: Readonly<RaceDistanceSide>,
  left: number,
  marks: readonly M[],
  unit: number,
): M | null {
  let smallest: M | null = null;

  for (const mark of marks) {
    if (crossed(side, left, mark * unit) && (smallest === null || mark < smallest)) smallest = mark;
  }

  return smallest;
}

/** The side after this tick's reading, and whether the reading confirmed an extended race. */
function advance(
  side: Readonly<RaceDistanceSide>,
  left: number | null,
  extensionMin: number,
): { side: RaceDistanceSide; extended: boolean } {
  if (left === null) return { side: { ...side }, extended: false };

  if (side.low === null || left <= side.low) return { side: { low: left, risenTicks: 0 }, extended: false };

  const risenTicks = left - side.low >= extensionMin ? side.risenTicks + 1 : 0;

  return risenTicks >= EXTENSION_CONFIRM_TICKS
    ? { side: { low: left, risenTicks: 0 }, extended: true }
    : { side: { low: side.low, risenTicks }, extended: false };
}

/**
 * Follow what is left of the race one tick, and publish the marks and the
 * midpoint it crossed (see the module header).
 *
 * @param slice - The `raceDistance` slice, this diff's own
 * @param isRaceSession - Whether the session is a race; outside one the slice is cleared and nothing runs
 * @param binding - Which limit ends the race this tick (`raceBindingLimit`)
 * @param logger - The translator's `RaceDistance` scope
 */
export function diffRaceDistance(
  slice: RaceDistanceState,
  telemetry: TelemetryData,
  isRaceSession: boolean,
  binding: BindingLimit,
  emit: EmitFn<(typeof RACE_DISTANCE_EVENTS)[number]>,
  logger: ILogger = silentLogger,
): void {
  if (!isRaceSession) {
    Object.assign(slice, createRaceDistanceState());

    return;
  }

  // Before `isPreGreen`, which counts it as pre-green: a blip mid-race would
  // clear the slice and seed over a mark.
  if (telemetry.SessionState === SessionState.Invalid) return;

  if (isPreGreen(telemetry)) {
    Object.assign(slice, createRaceDistanceState());

    return;
  }

  const clock = telemetry.SessionTimeRemain;

  if (isPostRace(telemetry) || (typeof clock === "number" && clock <= 0)) return;

  const lapsLeft = resolveLapsRemaining(telemetry) || null;
  const laps: SideReading = {
    left: lapsLeft,
    half: halfOf(telemetry.SessionLapsTotal, IRSDK_UNLIMITED_LAPS, lapsLeft),
  };
  const timeLeft = resolveTimeRemainingS(telemetry);
  const time: SideReading = {
    left: timeLeft,
    half: halfOf(telemetry.SessionTimeTotal, IRSDK_UNLIMITED_TIME, timeLeft),
  };

  let halfwayDone = slice.halfwayDone;

  if (binding === "laps") halfwayDone = publishLaps(slice, laps, emit, logger);
  else if (binding === "time") halfwayDone = publishTime(slice, time, emit, logger);

  const nextLaps = advance(slice.laps, laps.left, LAPS_EXTENSION_MIN);
  const nextTime = advance(slice.time, time.left, TIME_EXTENSION_MIN_S);

  if ((binding === "laps" && nextLaps.extended) || (binding === "time" && nextTime.extended)) {
    halfwayDone = false;
    logger.info("Race extended");
    logger.debug(`extended: ${binding}, laps left=${laps.left ?? "unknown"}, seconds left=${time.left ?? "unknown"}`);
  }

  slice.laps = nextLaps.side;
  slice.time = nextTime.side;
  slice.halfwayDone = halfwayDone;
}

/** Publish what the lap counter crossed; returns whether halfway has been published. */
function publishLaps(
  slice: Readonly<RaceDistanceState>,
  { left, half }: SideReading,
  emit: EmitFn<(typeof RACE_DISTANCE_EVENTS)[number]>,
  logger: ILogger,
): boolean {
  if (left === null) return slice.halfwayDone;

  const atMidpoint = !slice.halfwayDone && half !== null && left >= HALFWAY_MIN_LAPS && crossed(slice.laps, left, half);

  if (atMidpoint) publishHalfway({ unit: "laps", remaining: left }, emit, logger);

  const count = smallestCrossed(slice.laps, left, RACE_LAPS_REMAINING_MARKS, 1);

  if (count !== null) {
    // Whole laps: a mark at the midpoint is crossed on the midpoint's own tick.
    emit({ event: "race.lapsRemaining.crossed", data: { count, atHalfway: atMidpoint } });
    logger.info("Race distance mark");
    logger.debug(`mark: ${count} laps (left=${left}, atHalfway=${atMidpoint})`);
  }

  return slice.halfwayDone || atMidpoint;
}

/** Publish what the clock crossed; returns whether halfway has been published. */
function publishTime(
  slice: Readonly<RaceDistanceState>,
  { left, half }: SideReading,
  emit: EmitFn<(typeof RACE_DISTANCE_EVENTS)[number]>,
  logger: ILogger,
): boolean {
  if (left === null) return slice.halfwayDone;

  const remaining = toMinutes(left);
  const atMidpoint = !slice.halfwayDone && half !== null && remaining >= 1 && crossed(slice.time, left, half);

  if (atMidpoint) publishHalfway({ unit: "minutes", remaining }, emit, logger);

  const minutes = smallestCrossed(slice.time, left, RACE_TIME_REMAINING_MARKS, 60);

  if (minutes !== null) {
    // The mark the halfway line says, which may be crossed some seconds before
    // the midpoint (still ahead) or after it (already published).
    const sameNumber = half !== null && toMinutes(half) === minutes && (slice.halfwayDone || half < left);
    const atHalfway = atMidpoint || sameNumber;

    emit({ event: "race.timeRemaining.crossed", data: { minutes, atHalfway } });
    logger.info("Race distance mark");
    logger.debug(`mark: ${minutes} minutes (left=${left.toFixed(1)} s, atHalfway=${atHalfway})`);
  }

  return slice.halfwayDone || atMidpoint;
}

function publishHalfway(data: HalfwayData, emit: EmitFn<(typeof RACE_DISTANCE_EVENTS)[number]>, logger: ILogger): void {
  emit({ event: "race.halfway.crossed", data });
  logger.info("Race halfway");
  logger.debug(`halfway: ${data.remaining} ${data.unit} left`);
}
