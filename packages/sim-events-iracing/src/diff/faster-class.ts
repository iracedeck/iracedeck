/**
 * A faster class coming up behind (issue #1119, epic #1973): one notice as a
 * faster-class car closes to the notice window, one follow-up at about three
 * seconds, then nothing, since the blue flag takes over. Specs:
 * `2026-09-04-issue-1119-faster-class-approaching.md`, amended by
 * `2026-12-22-issue-1973-cars-closing-on-you.md`.
 *
 * Which cars are faster, how far behind they are and whether they are closing
 * come from the one measurement of the cars around the player
 * (`diff/road-cars.ts`); this module only decides what is worth saying.
 *
 * **Once per car.** A car called is not called again until it has passed the
 * player, or has not been within the window for a full lap of the player's
 * class. This is stricter than the measurement's approach id, which already
 * changes when the car drops ten seconds back: a car that pits behind the
 * player, or loses time in a fight and catches up again, is the same car
 * coming.
 *
 * **Cars in a group.** A car within {@link FASTER_CLASS_GROUP_S} behind one
 * already called is not called: the driver has been told. It is judged again
 * each tick, so it is called after all if the car it follows drops out.
 *
 * **One call at a time.** Two calls are at least {@link FASTER_CLASS_CALL_SPACING_S}
 * apart, whichever cars they are about: the later would cut the earlier short.
 * A notice that has to wait is made afterwards with the gap it then has; a
 * follow-up is only worth saying at three seconds, so one held past that is
 * not made.
 *
 * **After slow running** the calls wait for a lap of the player's class, as the
 * gap calls do. The gap is a crossing time, so it shrinks for every car as the
 * field accelerates from pace speed, which reads as closing until the trend has
 * been measured at racing speed throughout.
 *
 * **A car first met close** (the player has just left the pits, the trend has
 * only now settled) gets its notice with the seconds it has, down to
 * {@link FASTER_CLASS_NOTICE_MIN_S}. Nearer than that it is not announced.
 */
import { type SimEventName, TRAFFIC_FASTER_CLASS_NOTICE_MIN_SECONDS } from "@iracedeck/event-bus";
import { readLapFraction, type TelemetryData } from "@iracedeck/iracing-sdk";

import { createFasterClassState, type FasterClassCarMemory, type FasterClassState, type RoadCar } from "../state.js";
import type { EmitFn } from "./types.js";

/** The events {@link diffFasterClass} emits (issue #1499): its emitter's type, and its row in `TICK_ORDER`. */
export const FASTER_CLASS_EVENTS = ["traffic.fasterClassClosing"] as const satisfies readonly SimEventName[];

/** The gap (s) of the follow-up: fixed, because it is where the sim's blue flag takes over. */
export const FASTER_CLASS_FOLLOW_UP_S = 3;

/** The smallest gap (s) a notice is worth: the least that rounds to the smallest number it can name. */
export const FASTER_CLASS_NOTICE_MIN_S = TRAFFIC_FASTER_CLASS_NOTICE_MIN_SECONDS - 0.5;

/** A follow-up below this (s) would name the wrong second, so it is not said. */
export const FASTER_CLASS_FOLLOW_UP_MIN_S = 2.5;

/** The least time (s) between two calls (module header). */
export const FASTER_CLASS_CALL_SPACING_S = 4;

/** How close (s) behind a car already called another one is part of the same group. */
export const FASTER_CLASS_GROUP_S = 3;

/** How far round the lap (a fraction) a car still counts as just behind or just ahead of the player. */
const NEAR_LAP_FRACTION = 0.25;

/** What the tick knows, read by the caller. */
export type FasterClassContext = {
  playerCarIdx: number;
  /** The faster-class cars behind, nearest first (`RoadCars.fasterBehind`); null = nothing was measured. */
  fasterBehind: readonly RoadCar[] | null;
  /** The reference lap (s) of the player's class; null = unknown, so no car is of a faster class. */
  playerLapTime: number | null;
  /**
   * The field is at pace speed, before the green or under a full-course
   * caution: nothing is called, nor in the lap after it (module header).
   */
  slowRunning: boolean;
  /** The player has finished: nothing is called. */
  finished: boolean;
  getNoticeSeconds: () => number;
};

/** Decides this tick's calls about faster-class cars. */
export function diffFasterClass(
  slice: FasterClassState,
  telemetry: TelemetryData,
  context: FasterClassContext,
  emit: EmitFn<(typeof FASTER_CLASS_EVENTS)[number]>,
): void {
  const now = telemetry.SessionTime;

  if (typeof now !== "number" || !Number.isFinite(now)) return;

  // A restarted session runs its clock from the start again.
  if (slice.lastTickAt !== null && now < slice.lastTickAt) Object.assign(slice, createFasterClassState());

  slice.lastTickAt = now;

  if (context.slowRunning) slice.slowRunningAt = now;

  const noticeSeconds = context.getNoticeSeconds();

  for (const car of context.fasterBehind ?? []) {
    if (car.gapSeconds !== null && car.gapSeconds <= noticeSeconds) touch(slice, car.carIdx, now);
  }

  forgetPassedAndGone(slice, telemetry, context, now);

  if (context.finished || context.fasterBehind === null || !isUpToSpeed(slice, context, now)) return;

  if (slice.lastCallAt !== null && now - slice.lastCallAt < FASTER_CLASS_CALL_SPACING_S) return;

  const calledGaps: number[] = [];

  for (const car of context.fasterBehind) {
    const memory = slice.cars[car.carIdx];
    const { gapSeconds } = car;

    if (memory === undefined || gapSeconds === null) continue;

    if (!memory.noticed && isNoticeDue(car, gapSeconds, noticeSeconds, calledGaps)) {
      memory.noticed = true;
      slice.lastCallAt = now;
      emit({
        event: "traffic.fasterClassClosing",
        data: {
          carIdx: car.carIdx,
          call: "notice",
          seconds: Math.round(gapSeconds),
        },
      });

      return;
    }

    if (isFollowUpDue(car, gapSeconds, memory)) {
      memory.followedUp = true;
      slice.lastCallAt = now;
      emit({
        event: "traffic.fasterClassClosing",
        data: {
          carIdx: car.carIdx,
          call: "followUp",
          seconds: FASTER_CLASS_FOLLOW_UP_S,
        },
      });

      return;
    }

    if (memory.noticed) calledGaps.push(gapSeconds);
  }
}

/** Remembers a car as within the window now, armed when it is new. */
function touch(slice: FasterClassState, carIdx: number, now: number): void {
  const memory = (slice.cars[carIdx] ??= { noticed: false, followedUp: false, lastWithinAt: now, wasBehind: false });

  memory.lastWithinAt = now;
}

/** Forgets the cars that have passed the player or stayed away for a lap, which arms them again. */
function forgetPassedAndGone(
  slice: FasterClassState,
  telemetry: TelemetryData,
  { playerCarIdx, playerLapTime }: FasterClassContext,
  now: number,
): void {
  const dists = telemetry.CarIdxLapDistPct as number[] | undefined;
  const playerDist = readLapFraction(dists?.[playerCarIdx]);

  slice.cars.forEach((memory, carIdx) => {
    if (memory === undefined) return;

    const gone = playerLapTime !== null && now - memory.lastWithinAt > playerLapTime;

    if (gone || hasPassed(memory, playerDist, readLapFraction(dists?.[carIdx]))) slice.cars[carIdx] = undefined;
  });
}

/**
 * Whether a car last seen just behind the player is now just ahead. Read from
 * the lap positions, so a pass while the player is in the pits counts too. A
 * car that drops back round the lap until it reads as ahead does not.
 */
function hasPassed(memory: FasterClassCarMemory, playerDist: number | null, dist: number | null): boolean {
  if (playerDist === null || dist === null) return false;

  const ahead = (((dist - playerDist) % 1) + 1) % 1;

  if (ahead < NEAR_LAP_FRACTION && memory.wasBehind) return true;

  memory.wasBehind = ahead > 1 - NEAR_LAP_FRACTION;

  return false;
}

/** Whether the field has raced for a lap of the player's class since it last ran slowly. */
function isUpToSpeed(slice: FasterClassState, { playerLapTime }: FasterClassContext, now: number): boolean {
  return slice.slowRunningAt === null || (playerLapTime !== null && now - slice.slowRunningAt > playerLapTime);
}

/** Whether a car is coming at a player who is driving: one crawling is a hazard to every car, not only to these. */
function isClosing(car: RoadCar): boolean {
  return car.trend === "closing" && !car.leaderCrawling;
}

function isNoticeDue(car: RoadCar, gapSeconds: number, noticeSeconds: number, calledGaps: readonly number[]): boolean {
  if (!isClosing(car) || gapSeconds > noticeSeconds || gapSeconds < FASTER_CLASS_NOTICE_MIN_S) return false;

  return !calledGaps.some((called) => gapSeconds - called <= FASTER_CLASS_GROUP_S);
}

function isFollowUpDue(car: RoadCar, gapSeconds: number, memory: FasterClassCarMemory): boolean {
  if (!memory.noticed || memory.followedUp || !isClosing(car)) return false;

  return gapSeconds <= FASTER_CLASS_FOLLOW_UP_S && gapSeconds >= FASTER_CLASS_FOLLOW_UP_MIN_S;
}
