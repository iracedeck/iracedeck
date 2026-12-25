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
 * verdict (`raceBindingLimit` in `translator.ts`, over `session-limit.ts`'
 * whichever-ends-sooner rule), so a 10-lap race with a 23.7-hour clock never
 * publishes an hour. Both sides are still followed on every tick, so when the
 * verdict moves to the other side its passed marks stay passed. While the
 * verdict is `null`, not to be told yet, the tick is left out whole: a mark
 * reached meanwhile is published once the verdict is in, by the right side.
 *
 * **What a side remembers.** `low` is the lowest reading, and a mark is crossed
 * on the tick a reading reaches it while `low` was still above it. `from` is
 * the reading the side was followed from. The first reading after the green or
 * on connecting sets both without an event, so nothing already passed is ever
 * called. A drop over several marks publishes the smallest one only.
 *
 * **Halfway** is due on a side followed from above its midpoint once the
 * reading is at or below it, and is published once per race. Publishing on the
 * level rather than on the crossing is what carries it over a verdict that
 * moves to a side already past its own midpoint. It is given up below
 * {@link HALFWAY_LATEST_SHARE} of the race, where the sentence would be wrong.
 *
 * **An extended race starts again.** The lap counter is the race's total less
 * the leader's completed laps (validated, #880), so it also rises when a leader
 * drops out, by as many laps as they were ahead; only a higher
 * `SessionLapsTotal` is laps added. The clock follows nobody, so a rise of
 * {@link TIME_EXTENSION_MIN_S} is time added. Either must hold for
 * {@link EXTENSION_CONFIRM_TICKS}. The side is then followed anew from the new
 * reading, and when it is the side that ends the race halfway may be published
 * again.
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
 * is cleared. A tick is left out whole, both sides, when the session type
 * could not be read, when the session state is `Invalid` or past the race, and
 * when the clock reads zero or less: iRacing reads -1 from the green to the
 * first line crossing and can blip to zero for a tick or two mid-race (#666),
 * and once a clock really has run out no mark is left. A lap count of 0, the
 * leader's chequered flag, is no reading either.
 *
 * **After a replay view** (`resetRaceDistanceForReplay` in `state.ts`) what was
 * published stays published, and the first reading back lowers `low` silently,
 * so a mark passed meanwhile is not called late.
 *
 * A full-course caution changes nothing: the race goes on counting down.
 *
 * The slice is written last, after the work that can throw (#1559).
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

/** How far the clock must rise above its lowest reading to be time added (seconds): more than any resync of it. */
export const TIME_EXTENSION_MIN_S = 60;

/**
 * How far the laps to go may stand above their lowest reading after a replay
 * view and still be the same count, a new leader a lap behind. More is a race
 * that was extended or restarted meanwhile, and is followed anew.
 */
const RESUME_LAPS_SLACK = 1;

/** Consecutive ticks a rise must hold to be an extended race: about a second at iRacing's 60 Hz. */
export const EXTENSION_CONFIRM_TICKS = 60;

/** The fewest laps to go a midpoint is published with: at one the leader is starting the final lap. */
export const HALFWAY_MIN_LAPS = 2;

/** The share of the race that must be left for halfway to be published late; see the module header. */
export const HALFWAY_LATEST_SHARE = 0.4;

/** The events {@link diffRaceDistance} emits (issue #1499): its emitter's type, and its row in `TICK_ORDER`. */
export const RACE_DISTANCE_EVENTS = [
  "race.halfway.crossed",
  "race.lapsRemaining.crossed",
  "race.timeRemaining.crossed",
] as const satisfies readonly SimEventName[];

type HalfwayData = SimEventMap["race.halfway.crossed"]["data"];

/** One side's reading this tick: what is left, and of how much; `null` = unknown. */
type SideReading = { left: number | null; total: number | null };

/** Seconds as the whole minutes a line would say: the nearest, half a minute going down. */
function toMinutes(seconds: number): number {
  return Math.ceil(seconds / 60 - 0.5);
}

/** A session total, or `null` when it is missing or unlimited. */
function readTotal(total: number | undefined, unlimited: number): number | null {
  return typeof total === "number" && Number.isFinite(total) && total > 0 && total < unlimited ? total : null;
}

/** The midpoint of a side, or `null` when its total is unknown or less than what is left of it. */
function midpoint({ left, total }: SideReading): number | null {
  return left === null || total === null || left > total ? null : total / 2;
}

/** Whether halfway is due on a side: not published yet, followed from above the midpoint, and now at or just past it. */
function halfwayDue(slice: Readonly<RaceDistanceState>, side: Readonly<RaceDistanceSide>, left: number, half: number) {
  return (
    slice.halfway === null &&
    side.from !== null &&
    side.from > half &&
    left <= half &&
    left >= half * 2 * HALFWAY_LATEST_SHARE
  );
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
    const at = mark * unit;

    if (side.low !== null && side.low > at && left <= at && (smallest === null || mark < smallest)) smallest = mark;
  }

  return smallest;
}

/**
 * The side after this tick's reading, and whether the reading confirmed an
 * extended race. `added` is whether it shows more race than the side was
 * followed with.
 */
function advance(
  side: Readonly<RaceDistanceSide>,
  { left, total }: SideReading,
  added: boolean,
): { side: RaceDistanceSide; extended: boolean } {
  if (left === null) return { side: { ...side }, extended: false };

  if (side.low === null) return { side: follow({ left, total }), extended: false };

  const risenTicks = added ? side.risenTicks + 1 : 0;

  if (risenTicks >= EXTENSION_CONFIRM_TICKS) return { side: follow({ left, total }), extended: true };

  return {
    side: { from: side.from, low: Math.min(side.low, left), total: side.total ?? total, risenTicks },
    extended: false,
  };
}

/** A side followed anew from this reading. */
function follow({ left, total }: SideReading): RaceDistanceSide {
  return { from: left, low: left, total, risenTicks: 0 };
}

/** The side on the first reading after a replay view: lowered without an event, or followed anew (see the module header). */
function resume(side: Readonly<RaceDistanceSide>, reading: SideReading, slack: number): RaceDistanceSide {
  const { left } = reading;

  if (left === null) return { ...side };

  if (side.low === null || left > side.low + slack) return follow(reading);

  return { from: left, low: Math.min(side.low, left), total: side.total ?? reading.total, risenTicks: 0 };
}

/**
 * Follow what is left of the race one tick, and publish the marks and the
 * midpoint it crossed (see the module header).
 *
 * @param slice - The `raceDistance` slice, this diff's own
 * @param isRaceSession - Whether the session is a race; outside one the slice is cleared and nothing runs. `null` when the session type could not be read, which leaves the tick out
 * @param binding - Which limit ends the race this tick (`raceBindingLimit`), `null` when it cannot be told yet
 * @param logger - The translator's `RaceDistance` scope
 */
export function diffRaceDistance(
  slice: RaceDistanceState,
  telemetry: TelemetryData,
  isRaceSession: boolean | null,
  binding: BindingLimit | null,
  emit: EmitFn<(typeof RACE_DISTANCE_EVENTS)[number]>,
  logger: ILogger = silentLogger,
): void {
  // `Invalid` before `isPreGreen`, which counts it as pre-green: a blip
  // mid-race would clear the slice and lose a mark.
  if (isRaceSession === null || telemetry.SessionState === SessionState.Invalid) return;

  if (!isRaceSession || isPreGreen(telemetry)) {
    Object.assign(slice, createRaceDistanceState());

    return;
  }

  const clock = telemetry.SessionTimeRemain;

  if (binding === null || isPostRace(telemetry) || (typeof clock === "number" && clock <= 0)) return;

  const laps: SideReading = {
    left: resolveLapsRemaining(telemetry) || null,
    total: readTotal(telemetry.SessionLapsTotal, IRSDK_UNLIMITED_LAPS),
  };
  const time: SideReading = {
    left: resolveTimeRemainingS(telemetry),
    total: readTotal(telemetry.SessionTimeTotal, IRSDK_UNLIMITED_TIME),
  };

  if (slice.resuming) {
    const nextLaps = resume(slice.laps, laps, RESUME_LAPS_SLACK);
    const nextTime = resume(slice.time, time, TIME_EXTENSION_MIN_S);
    const [before, after] = binding === "laps" ? [slice.laps, nextLaps] : [slice.time, nextTime];

    // Followed anew from a higher reading: another race distance, whose midpoint is still to come.
    if (before.low !== null && after.low !== null && after.low > before.low) slice.halfway = null;

    slice.laps = nextLaps;
    slice.time = nextTime;
    slice.resuming = false;

    return;
  }

  let halfway = slice.halfway;

  if (binding === "laps") halfway = publishLaps(slice, laps, emit, logger);
  else if (binding === "time") halfway = publishTime(slice, time, emit, logger);

  const lapsAdded = laps.total !== null && slice.laps.total !== null && laps.total > slice.laps.total;
  const timeAdded = time.left !== null && slice.time.low !== null && time.left >= slice.time.low + TIME_EXTENSION_MIN_S;
  const nextLaps = advance(slice.laps, laps, lapsAdded);
  const nextTime = advance(slice.time, time, timeAdded);

  if ((binding === "laps" && nextLaps.extended) || (binding === "time" && nextTime.extended)) {
    halfway = null;
    logger.info("Race extended");
    logger.debug(`extended: ${binding}, laps left=${laps.left ?? "unknown"}, seconds left=${time.left ?? "unknown"}`);
  }

  slice.laps = nextLaps.side;
  slice.time = nextTime.side;
  slice.halfway = halfway;
}

/** Publish what the lap counter crossed; returns the unit halfway has been published in. */
function publishLaps(
  slice: Readonly<RaceDistanceState>,
  reading: SideReading,
  emit: EmitFn<(typeof RACE_DISTANCE_EVENTS)[number]>,
  logger: ILogger,
): RaceDistanceState["halfway"] {
  const { left } = reading;

  if (left === null) return slice.halfway;

  const half = midpoint(reading);

  const atMidpoint = half !== null && left >= HALFWAY_MIN_LAPS && halfwayDue(slice, slice.laps, left, half);

  if (atMidpoint) publishHalfway({ unit: "laps", remaining: left }, emit, logger);

  const count = smallestCrossed(slice.laps, left, RACE_LAPS_REMAINING_MARKS, 1);

  if (count !== null) {
    // Whole laps: a mark at the midpoint is crossed on the midpoint's own tick.
    emit({ event: "race.lapsRemaining.crossed", data: { count, atHalfway: atMidpoint } });
    logger.info("Race distance mark");
    logger.debug(`mark: ${count} laps (left=${left}, atHalfway=${atMidpoint})`);
  }

  return atMidpoint ? "laps" : slice.halfway;
}

/** Publish what the clock crossed; returns the unit halfway has been published in. */
function publishTime(
  slice: Readonly<RaceDistanceState>,
  reading: SideReading,
  emit: EmitFn<(typeof RACE_DISTANCE_EVENTS)[number]>,
  logger: ILogger,
): RaceDistanceState["halfway"] {
  const { left } = reading;

  if (left === null) return slice.halfway;

  const half = midpoint(reading);

  const remaining = toMinutes(left);
  const atMidpoint = half !== null && remaining >= 1 && halfwayDue(slice, slice.time, left, half);

  if (atMidpoint) publishHalfway({ unit: "minutes", remaining }, emit, logger);

  const minutes = smallestCrossed(slice.time, left, RACE_TIME_REMAINING_MARKS, 60);

  if (minutes !== null) {
    // The mark the halfway line says, which may be crossed some seconds before
    // the midpoint (still ahead) or after it (already published, in minutes).
    const said = slice.halfway === "minutes" || (slice.halfway === null && half !== null && half < left);
    const sameNumber = said && half !== null && toMinutes(half) === minutes;
    const atHalfway = atMidpoint || sameNumber;

    emit({ event: "race.timeRemaining.crossed", data: { minutes, atHalfway } });
    logger.info("Race distance mark");
    logger.debug(`mark: ${minutes} minutes (left=${left.toFixed(1)} s, atHalfway=${atHalfway})`);
  }

  return atMidpoint ? "minutes" : slice.halfway;
}

function publishHalfway(data: HalfwayData, emit: EmitFn<(typeof RACE_DISTANCE_EVENTS)[number]>, logger: ILogger): void {
  emit({ event: "race.halfway.crossed", data });
  logger.info("Race halfway");
  logger.debug(`halfway: ${data.remaining} ${data.unit} left`);
}
