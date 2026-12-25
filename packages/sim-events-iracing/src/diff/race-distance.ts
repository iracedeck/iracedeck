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
 * verdict is `null`, not to be told yet (the first lap of a race with both
 * limits), a side is only seeded: a mark reached meanwhile is published once
 * the verdict is in, by the right side, if it is still true.
 *
 * **What a side remembers.** `low` is the lowest reading, and a mark is crossed
 * on the tick a reading reaches it while `low` was still above it. `from` is
 * the reading the side was followed from. The first reading after the green or
 * on connecting sets both without an event, so nothing already passed is ever
 * called.
 *
 * **Only a mark that is still true is published**: at that very lap count, or
 * less than {@link TIME_MARK_LATE_S} past that time. After a stretch without a
 * verdict, or a jump over several marks, one that is no longer true is passed
 * in silence.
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
 * line off. In a timed race the two can lie up to half a minute apart and
 * still be the same number of minutes: a mark just before the midpoint brings
 * halfway forward to it, and one just after is flagged. Halfway is published
 * ahead of the mark on a tick with both.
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
 * so a mark passed meanwhile is not called late. The side is followed anew
 * when time was added meanwhile, or when the leader is back on the race's first
 * lap: it was restarted.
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

/**
 * How far the clock must rise above its lowest reading to be time added
 * (seconds): more than any resync of it, and short enough of a minute that one
 * added minute still counts while the clock runs down through the confirmation.
 */
export const TIME_EXTENSION_MIN_S = 55;

/** From how long after its moment a time mark is no longer published (seconds): until then it is the nearest minute. */
export const TIME_MARK_LATE_S = 30;

/** Consecutive ticks a longer or shorter race must hold to be believed: about a second at iRacing's 60 Hz. */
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

/**
 * The reading halfway is published at in a timed race (seconds): the midpoint,
 * or the mark just ahead of it that a line would give the same minutes, unless
 * the side was only followed `from` below that mark.
 */
function timeHalfwayAt(half: number, from: number | null): number {
  const sameMinutes = RACE_TIME_REMAINING_MARKS.find((mark) => mark === toMinutes(half));

  if (sameMinutes === undefined || from === null || from <= sameMinutes * 60) return half;

  return Math.max(half, sameMinutes * 60);
}

/** Whether halfway, at the reading `at`, is due on a side: not published yet, followed from above it, and just reached. */
function halfwayDue(
  slice: Readonly<RaceDistanceState>,
  side: Readonly<RaceDistanceSide>,
  { left, total }: SideReading,
  at: number,
): boolean {
  return (
    slice.halfway === null &&
    left !== null &&
    total !== null &&
    side.from !== null &&
    side.from > at &&
    left <= at &&
    left >= total * HALFWAY_LATEST_SHARE
  );
}

/**
 * The one of `marks` the reading reached and still tells the truth about, or
 * `null`. `unit` is the size of one mark and `late` the distance past it
 * from which it no longer counts, both in the reading's own unit. `late` is at
 * most the distance between two marks, so at most one fits.
 */
function reachedMark<M extends number>(
  side: Readonly<RaceDistanceSide>,
  left: number,
  marks: readonly M[],
  unit: number,
  late: number,
): M | null {
  const { low } = side;

  if (low === null) return null;

  return marks.find((mark) => low > mark * unit && left <= mark * unit && left > mark * unit - late) ?? null;
}

/**
 * The side after this tick's reading, and whether the reading confirmed an
 * extended race. `change` is whether it shows more or less race than the side
 * was followed with; a race confirmed shorter only has its total recorded.
 */
function advance(
  side: Readonly<RaceDistanceSide>,
  { left, total }: SideReading,
  change: "more" | "less" | null,
): { side: RaceDistanceSide; extended: boolean } {
  if (left === null) return { side: { ...side }, extended: false };

  if (side.low === null) return { side: follow({ left, total }), extended: false };

  const step = change === null ? 0 : change === "more" ? 1 : -1;
  // A tick the other way starts the count over: each direction confirms itself.
  const changedTicks = step === 0 || side.changedTicks * step < 0 ? step : side.changedTicks + step;
  const confirmed = Math.abs(changedTicks) >= EXTENSION_CONFIRM_TICKS;

  if (confirmed && change === "more") return { side: follow({ left, total }), extended: true };

  return {
    side: {
      from: side.from,
      low: Math.min(side.low, left),
      total: confirmed ? total : (side.total ?? total),
      changedTicks: confirmed ? 0 : changedTicks,
    },
    extended: false,
  };
}

/** A side that has no reading yet, seeded with this one; any other as it was. */
function seed(side: RaceDistanceSide, reading: SideReading): RaceDistanceSide {
  return side.low === null && reading.left !== null ? follow(reading) : side;
}

/** A side followed anew from this reading. */
function follow({ left, total }: SideReading): RaceDistanceSide {
  return { from: left, low: left, total, changedTicks: 0 };
}

/**
 * The side on the first reading after a replay view: lowered without an event,
 * or followed anew when the race `restarted` meanwhile.
 */
function resume(side: Readonly<RaceDistanceSide>, reading: SideReading, restarted: boolean): RaceDistanceSide {
  const { left } = reading;

  if (left === null) return { ...side };

  if (side.low === null || restarted) return follow(reading);

  return { from: left, low: Math.min(side.low, left), total: side.total ?? reading.total, changedTicks: 0 };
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

  if (isPostRace(telemetry) || (typeof clock === "number" && clock <= 0)) return;

  const laps: SideReading = {
    left: resolveLapsRemaining(telemetry) || null,
    total: readTotal(telemetry.SessionLapsTotal, IRSDK_UNLIMITED_LAPS),
  };
  const time: SideReading = {
    left: resolveTimeRemainingS(telemetry),
    total: readTotal(telemetry.SessionTimeTotal, IRSDK_UNLIMITED_TIME),
  };

  // The clock follows nobody, so a clear rise of it is more race. A rise of the
  // lap counter can be a new leader further back: only a new total tells, or,
  // after a replay view, a leader back on the first lap.
  const moreTime = time.left !== null && slice.time.low !== null && time.left >= slice.time.low + TIME_EXTENSION_MIN_S;

  if (binding === null) {
    slice.laps = seed(slice.laps, laps);
    slice.time = seed(slice.time, time);

    return;
  }

  if (slice.resuming) {
    const lapsRestarted =
      laps.left !== null && slice.laps.low !== null && laps.left > slice.laps.low && laps.left === laps.total;

    if (binding === "laps" ? lapsRestarted : moreTime) slice.halfway = null;

    slice.laps = resume(slice.laps, laps, lapsRestarted);
    slice.time = resume(slice.time, time, moreTime);
    slice.resuming = false;

    return;
  }

  let halfway = slice.halfway;

  if (binding === "laps") halfway = publishLaps(slice, laps, emit, logger);
  else if (binding === "time") halfway = publishTime(slice, time, emit, logger);

  const lapsChange = Math.sign((laps.total ?? 0) - (slice.laps.total ?? laps.total ?? 0));
  const nextLaps = advance(
    slice.laps,
    laps,
    laps.total === null || lapsChange === 0 ? null : lapsChange > 0 ? "more" : "less",
  );
  const nextTime = advance(slice.time, time, moreTime ? "more" : null);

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

  const atMidpoint = half !== null && left >= HALFWAY_MIN_LAPS && halfwayDue(slice, slice.laps, reading, half);

  if (atMidpoint) publishHalfway({ unit: "laps", remaining: left }, emit, logger);

  const count = reachedMark(slice.laps, left, RACE_LAPS_REMAINING_MARKS, 1, 1);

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
  const atMidpoint =
    half !== null && left >= 60 && halfwayDue(slice, slice.time, reading, timeHalfwayAt(half, slice.time.from));

  if (atMidpoint) publishHalfway({ unit: "minutes", remaining }, emit, logger);

  const minutes = reachedMark(slice.time, left, RACE_TIME_REMAINING_MARKS, 60, TIME_MARK_LATE_S);

  if (minutes !== null) {
    // Said on this tick, or up to half a minute ago when the midpoint came first.
    const atHalfway = atMidpoint || (slice.halfway === "minutes" && half !== null && toMinutes(half) === minutes);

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
