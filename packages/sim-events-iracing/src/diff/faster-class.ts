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
 * **Cars in a group.** A notice covers the whole train behind its car: every
 * closing car within {@link FASTER_CLASS_GROUP_S} of the one ahead of it. They
 * travel on the event, the line names them as one group, and they count as
 * called. A car that joins later, within the same distance behind one already
 * called, is held back rather than called. It is judged again each tick, so it
 * is called after all if the car it follows drops out. When it takes the lead
 * of the group, the call already made counts as its own.
 *
 * **One call at a time.** Two calls are at least {@link FASTER_CLASS_CALL_SPACING_S}
 * apart, whichever cars they are about: the later would cut the earlier short.
 * A notice that has to wait is made afterwards with the gap it then has. A
 * follow-up is only worth saying at three seconds, so a notice about a farther
 * car waits for one that is near.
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
import {
  type SimEventName,
  TRAFFIC_FASTER_CLASS_NOTICE_MIN_SECONDS,
  type TrafficFasterClassCall,
} from "@iracedeck/event-bus";
import { readLapFraction, type TelemetryData } from "@iracedeck/iracing-sdk";

import { createFasterClassState, type FasterClassCarMemory, type FasterClassState, type RoadCar } from "../state.js";
import { ROAD_ABSENCE_GRACE_S } from "./road-cars.js";
import type { EmitFn } from "./types.js";

/** The events {@link diffFasterClass} emits (issue #1499): its emitter's type, and its row in `TICK_ORDER`. */
export const FASTER_CLASS_EVENTS = ["traffic.fasterClassClosing"] as const satisfies readonly SimEventName[];

/** The gap (s) of the follow-up: fixed, because it is where the sim's blue flag takes over. */
export const FASTER_CLASS_FOLLOW_UP_S = 3;

/** The smallest gap (s) a notice is worth: the least that rounds to the smallest number it can name. */
export const FASTER_CLASS_NOTICE_MIN_S = TRAFFIC_FASTER_CLASS_NOTICE_MIN_SECONDS - 0.5;

/** A follow-up below this (s) would name the wrong second, so it is not said. */
export const FASTER_CLASS_FOLLOW_UP_MIN_S = 2.5;

/** Within this (s), and still closing, a called car reaches its follow-up before another call would be over. */
export const FASTER_CLASS_FOLLOW_UP_NEAR_S = 4;

/** The least time (s) between two calls (module header). */
export const FASTER_CLASS_CALL_SPACING_S = 4;

/** How close (s) behind the car ahead of it a car is part of the same group. */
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
  /** The player is on pit road, which ends every approach after a garage visit. */
  playerOnPitRoad: boolean;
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

  if (context.slowRunning || slice.slowOnLastTick) slice.slowRunningAt = now;

  slice.slowOnLastTick = context.slowRunning;

  // Back from the garage, not from a glance at a replay: every car met is a new one.
  if (slice.backFromReplay && context.playerOnPitRoad) slice.cars = [];

  slice.backFromReplay = false;

  const noticeSeconds = context.getNoticeSeconds();

  // Before this tick's gaps are kept: a car back inside the window after a lap away is new.
  forgetGone(slice, context.playerLapTime, now);

  for (const { carIdx, gapSeconds } of context.fasterBehind ?? []) {
    if (gapSeconds !== null) remember(slice, carIdx, gapSeconds, noticeSeconds, now);
  }

  forgetPassed(slice, telemetry, context.playerCarIdx);

  if (context.finished || context.fasterBehind === null || !isUpToSpeed(slice, context, now)) return;

  let mayCall = slice.lastCallAt === null || now - slice.lastCallAt >= FASTER_CLASS_CALL_SPACING_S;
  const mayNotice = !context.fasterBehind.some(
    (car) => isFollowUpNear(car, slice.cars[car.carIdx]) && !isFollowUpSaidAhead(slice, car.gapSeconds, now),
  );

  const call = (car: RoadCar, kind: TrafficFasterClassCall, seconds: number, followers: RoadCar[]): void => {
    mayCall = false;
    slice.lastCallAt = now;
    emit({
      event: "traffic.fasterClassClosing",
      data: { ...idsOf(car), call: kind, seconds, followers: followers.map(idsOf) },
    });
  };

  // Nearest first, so a group is judged from its leader.
  for (const car of context.fasterBehind) {
    const memory = slice.cars[car.carIdx];
    const { gapSeconds } = car;

    if (memory === undefined || gapSeconds === null) continue;

    if (!memory.noticed) settleGroup(slice, memory, gapSeconds, now);

    if (!memory.noticed) {
      if (mayCall && mayNotice && !memory.held && isNoticeDue(car, gapSeconds, noticeSeconds)) {
        const followers = trainBehind(context.fasterBehind, car);

        memory.noticed = true;

        for (const { carIdx, gapSeconds: gap } of followers) {
          slice.cars[carIdx] = {
            ...(slice.cars[carIdx] ?? newCarMemory(now)),
            noticed: true,
            held: false,
            lastWithinAt: now,
            gap: gap === null ? null : { seconds: gap, at: now },
          };
        }

        call(car, "notice", Math.round(gapSeconds), followers);
      }
    } else if (isFollowUpDue(car, gapSeconds, memory)) {
      if (isFollowUpSaidAhead(slice, gapSeconds, now)) {
        memory.followedUp = true;
      } else if (mayCall) {
        memory.followedUp = true;
        call(car, "followUp", FASTER_CLASS_FOLLOW_UP_S, []);
      }
    }
  }
}

/** Which car, and in which of its approaches. */
function idsOf({ carIdx, approachId }: RoadCar): { carIdx: number; approachId: number } {
  return { carIdx, approachId };
}

/**
 * The closing cars that arrive with `lead`, nearest first: each within
 * {@link FASTER_CLASS_GROUP_S} of the one ahead of it.
 */
function trainBehind(fasterBehind: readonly RoadCar[], lead: RoadCar): RoadCar[] {
  const train: RoadCar[] = [];
  let last = lead.gapSeconds;

  for (const car of fasterBehind.slice(fasterBehind.indexOf(lead) + 1)) {
    if (last === null || car.gapSeconds === null || !isClosing(car)) continue;

    if (car.gapSeconds - last > FASTER_CLASS_GROUP_S) break;

    train.push(car);
    last = car.gapSeconds;
  }

  return train;
}

/** Whether a car just ahead of this gap has had its follow-up, which then spoke for this one too. */
function isFollowUpSaidAhead(slice: FasterClassState, gapSeconds: number | null, now: number): boolean {
  return (
    gapSeconds !== null &&
    calledWithin(slice, gapSeconds - FASTER_CLASS_GROUP_S, gapSeconds, now).some((ahead) => ahead.followedUp)
  );
}

/**
 * Settles whether a car not called itself belongs to a group that was. Behind
 * a called car it is held back; when it then takes the lead of that group the
 * call is its own, so two cars swapping places are not announced twice.
 */
function settleGroup(slice: FasterClassState, memory: FasterClassCarMemory, gapSeconds: number, now: number): void {
  const wasHeld = memory.held;

  memory.held = calledWithin(slice, gapSeconds - FASTER_CLASS_GROUP_S, gapSeconds, now).length > 0;

  if (memory.held || !wasHeld) return;

  const [follower] = calledWithin(slice, gapSeconds, gapSeconds + FASTER_CLASS_GROUP_S, now);

  if (follower) {
    memory.noticed = true;
    memory.followedUp = follower.followedUp;
  }
}

/** The called cars whose gap lies from `from` to `to`, one that has only just gone unmeasured included. */
function calledWithin(slice: FasterClassState, from: number, to: number, now: number): FasterClassCarMemory[] {
  return slice.cars.filter(
    (memory): memory is FasterClassCarMemory =>
      memory !== undefined &&
      memory.noticed &&
      memory.gap !== null &&
      now - memory.gap.at <= ROAD_ABSENCE_GRACE_S &&
      memory.gap.seconds >= from &&
      memory.gap.seconds <= to,
  );
}

/** What is kept of a car nothing has been said about yet. */
function newCarMemory(now: number): FasterClassCarMemory {
  return { noticed: false, followedUp: false, lastWithinAt: now, wasBehind: false, held: false, gap: null };
}

/** Keeps a car's gap, and arms a car that is new within the window. */
function remember(
  slice: FasterClassState,
  carIdx: number,
  gapSeconds: number,
  noticeSeconds: number,
  now: number,
): void {
  const isWithin = gapSeconds <= noticeSeconds;
  const memory = slice.cars[carIdx] ?? (isWithin ? newCarMemory(now) : undefined);

  if (memory === undefined) return;

  slice.cars[carIdx] = memory;
  memory.gap = { seconds: gapSeconds, at: now };

  if (isWithin) memory.lastWithinAt = now;
}

/** Forgets the cars that have stayed outside the window for a lap, which arms them again. */
function forgetGone(slice: FasterClassState, playerLapTime: number | null, now: number): void {
  if (playerLapTime === null) return;

  slice.cars.forEach((memory, carIdx) => {
    if (memory !== undefined && now - memory.lastWithinAt > playerLapTime) slice.cars[carIdx] = undefined;
  });
}

/** Forgets the cars that have passed the player, which arms them again. */
function forgetPassed(slice: FasterClassState, telemetry: TelemetryData, playerCarIdx: number): void {
  const dists = telemetry.CarIdxLapDistPct as number[] | undefined;
  const playerDist = readLapFraction(dists?.[playerCarIdx]);

  slice.cars.forEach((memory, carIdx) => {
    if (memory !== undefined && hasPassed(memory, playerDist, readLapFraction(dists?.[carIdx]))) {
      slice.cars[carIdx] = undefined;
    }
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

function isNoticeDue(car: RoadCar, gapSeconds: number, noticeSeconds: number): boolean {
  return isClosing(car) && gapSeconds <= noticeSeconds && gapSeconds >= FASTER_CLASS_NOTICE_MIN_S;
}

function isFollowUpDue(car: RoadCar, gapSeconds: number, memory: FasterClassCarMemory): boolean {
  if (memory.followedUp || !isClosing(car)) return false;

  return gapSeconds <= FASTER_CLASS_FOLLOW_UP_S && gapSeconds >= FASTER_CLASS_FOLLOW_UP_MIN_S;
}

/** Whether a called car is so near its follow-up that a notice about another one now would cost it that. */
function isFollowUpNear(car: RoadCar, memory: FasterClassCarMemory | undefined): boolean {
  if (!memory?.noticed || memory.followedUp || !isClosing(car) || car.gapSeconds === null) return false;

  return car.gapSeconds <= FASTER_CLASS_FOLLOW_UP_NEAR_S && car.gapSeconds >= FASTER_CLASS_FOLLOW_UP_MIN_S;
}
