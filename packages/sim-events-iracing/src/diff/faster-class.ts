/**
 * A faster class coming up behind (issue #1119, epic #1973): that it is
 * coming, how many cars are in between, and a last call as it gets there.
 * Specs: `2026-09-04-issue-1119-faster-class-approaching.md` and
 * `2026-12-22-issue-1973-cars-closing-on-you.md`.
 *
 * Which cars are faster, how far behind they are and who is in between come
 * from the one measurement of the cars around the player
 * (`diff/road-cars.ts`); this module decides what is worth saying. It
 * publishes a call without knowing whether it is heard: the audio layer drops
 * an update about a car whose first call it did not speak.
 *
 * **Arrival** is the gap over the closing speed, the mean of what the two
 * classes' reference laps give and what was measured over the last
 * {@link FASTER_CLASS_MEASURE_S}. The gap swings through a lap, so neither is
 * good alone. It is never slower than a quarter of the class difference: a car
 * held up for a moment is not minutes away. It is too rough to be spoken
 * (Niklas, 2026-12-27, after the first online race): classes a second a lap
 * apart on paper were five apart in that race. A car at the player's bumper
 * may also need half a minute to get past. So it decides only when to call.
 *
 * **The calls.** A first call once per car, at the driver's notice before the
 * last one or with the car {@link FASTER_CLASS_FIRST_CALL_GAP_S} behind,
 * whichever comes first. The gap is what counts between classes close in pace,
 * where the estimate puts a car that is nearly there far away. Then only fewer
 * cars in between. A last call when the car is about to be there, also for a
 * car that had no first call. The sim's blue flag is not read: not every
 * session shows it.
 *
 * **Once per car.** A car called is not called again until it has passed the
 * player, or has not been within reach for a full lap of the player's class.
 * This is stricter than the measurement's approach id, which already changes
 * when the car drops ten seconds back.
 *
 * **Cars in a group.** A first call covers the whole train behind its car:
 * every closing car within {@link FASTER_CLASS_GROUP_S} of the one ahead of it.
 * A car that joins later, within the same distance behind one already called,
 * is held back rather than called. It is judged again each tick, so it is
 * called after all if the car it follows drops out. When it takes the lead of
 * the group, the first call already made counts as its own. If the car it
 * passes has had its last call, or has fallen back
 * ({@link FASTER_CLASS_FALLEN_BACK_S}), there is nothing to take over: it is new.
 * The last call is per car, but one that comes due within
 * {@link FASTER_CLASS_LAST_CALL_REPEAT_S} of another is covered by that one, for
 * good.
 *
 * **After slow running** the calls wait for a lap of the player's class, as the
 * gap calls do. The gap is a crossing time, so it shrinks for every car as the
 * field accelerates from pace speed, which reads as closing until it has been
 * measured at racing speed throughout. What was said before it is forgotten: it
 * is minutes old by the restart.
 */
import type { SimEventName, TrafficFasterClassCall } from "@iracedeck/event-bus";
import { readLapFraction, type TelemetryData } from "@iracedeck/iracing-sdk";
import type { ILogger } from "@iracedeck/logger";

import {
  createFasterClassState,
  type FasterCarBehind,
  type FasterClassCarMemory,
  type FasterClassState,
} from "../state.js";
import { ROAD_ABSENCE_GRACE_S } from "./road-cars.js";
import type { EmitFn } from "./types.js";

/** The events {@link diffFasterClass} emits (issue #1499): its emitter's type, and its row in `TICK_ORDER`. */
export const FASTER_CLASS_EVENTS = ["traffic.fasterClassClosing"] as const satisfies readonly SimEventName[];

/** How far back (s) the closing is measured, about a third of a lap, so that slow and fast corners even out. */
export const FASTER_CLASS_MEASURE_S = 30;

/** The least time (s) of gaps the closing is measured on; before that only the reference laps count. */
export const FASTER_CLASS_MEASURE_MIN_S = 15;

/** The slowest closing assumed, as a share of the class difference (module header). */
export const FASTER_CLASS_MIN_RATE_SHARE = 0.25;

/**
 * A closing car this close (s) gets its first call before its estimate reaches
 * the notice, unless its last call is about to come. The sim's blue flag comes
 * at about 1.5 s, and this is well ahead of it (Niklas, 2026-12-27, after a
 * race with 2 s). Only a class gaining about a seventh of a second or more per
 * second reaches the default notice from further back.
 */
export const FASTER_CLASS_FIRST_CALL_GAP_S = 3;

/** A car this close (s) is within reach however slowly it gains: beyond the first call, so that one hovering there stays called. */
export const FASTER_CLASS_REACH_GAP_S = 4;

/** A car closer than this (s) gets the last call only: that would follow a first one within seconds. */
export const FASTER_CLASS_FIRST_CALL_MIN_GAP_S = 1.2;

/** How long (s) a first or last call must be due: one bad reading of a gap makes neither. */
export const FASTER_CLASS_DUE_HOLD_S = 0.2;

/** The last call: this long (s) before the car arrives, … */
export const FASTER_CLASS_LAST_CALL_S = 6;

/** … or with the car this close (s), however slowly it gains. */
export const FASTER_CLASS_LAST_CALL_GAP_S = 0.7;

/**
 * How much nearer (s) a car must have come for its last call while its trend
 * is not known. A car the player has just passed is right behind too.
 */
export const FASTER_CLASS_NEARER_S = 0.1;

/** Within this (s) of a last call, another car's would only repeat it. */
export const FASTER_CLASS_LAST_CALL_REPEAT_S = 5;

/** How long (s) a smaller number of cars in between must hold: cars side by side swap for a moment. */
export const FASTER_CLASS_FEWER_HOLD_S = 1.5;

/** From this many cars in between the call says "several", so a change above it is not worth a call. */
export const FASTER_CLASS_SEVERAL = 4;

/** "Nobody in between" is only worth saying with this long (s) to the last call, which says as much. */
export const FASTER_CLASS_NONE_BETWEEN_MIN_S = 4;

/** The least time (s) from a first call, the longest line, to any other: it is not made with a last one due sooner. */
export const FASTER_CLASS_FIRST_CALL_SPACING_S = 5;

/** The same from any other call. */
export const FASTER_CLASS_CALL_SPACING_S = 3;

/** How close (s) behind the car ahead of it a car is part of the same group. */
export const FASTER_CLASS_GROUP_S = 3;

/**
 * A called car that has been neither within reach nor closing for this long (s)
 * has fallen back, after a spin for example: nothing more is said about it, and
 * its call counts for no other car, until it comes again.
 */
export const FASTER_CLASS_FALLEN_BACK_S = 5;

/** How often (s) a gap is kept to measure the closing on. */
const TRACE_STEP_S = 1;

/** Without a gap for this long (s) the closing is measured afresh: a stop is not a change of pace. */
const TRACE_HOLE_S = 2;

/** How far round the lap (a fraction) a car still counts as just behind or just ahead of the player. */
const NEAR_LAP_FRACTION = 0.25;

/** What the tick knows, read by the caller. */
export type FasterClassContext = {
  playerCarIdx: number;
  /** The faster-class cars behind, nearest first (`RoadCars.fasterBehind`); null = nothing was measured. */
  fasterBehind: readonly FasterCarBehind[] | null;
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
  /** A car is beside the player, which the spotter calls: a last call waits. */
  carsAlongside: boolean;
  getNoticeSeconds: () => number;
  /** Hands out an id never used before. */
  nextCallId: () => number;
};

/** How a car is coming: how fast it closes (s per s), and in how long (s) it is with the player and has its last call. */
type Approach = { closingRate: number; arrivalSeconds: number; lastCallIn: number };

/** Decides this tick's calls about faster-class cars. */
export function diffFasterClass(
  slice: FasterClassState,
  telemetry: TelemetryData,
  context: FasterClassContext,
  emit: EmitFn<(typeof FASTER_CLASS_EVENTS)[number]>,
  logger: ILogger,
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

  // Nor is anything said before slow running taken up again after it.
  if (context.slowRunning) slice.cars = [];

  const notice = context.getNoticeSeconds();
  const fasterBehind = context.fasterBehind ?? [];

  // Before this tick's gaps are kept: a car back within reach after a lap away is new.
  forgetGone(slice, context.playerLapTime, now);

  const approaches = new Map(fasterBehind.map((car) => [car.carIdx, remember(slice, car, notice, now)]));

  forgetPassed(slice, telemetry, context.playerCarIdx);

  if (context.finished || context.fasterBehind === null || !isUpToSpeed(slice, context, now)) return;

  const call = (car: FasterCarBehind, kind: TrafficFasterClassCall, firstCallId: number | null): void => {
    const { closingRate, arrivalSeconds } = approaches.get(car.carIdx)!;
    const data = {
      carIdx: car.carIdx,
      call: kind,
      arrivalSeconds: roundTo(arrivalSeconds, 1),
      carsBetween: car.carsBetween,
      followers: trainBehind(fasterBehind, car).map(({ carIdx }) => carIdx),
      firstCallId,
    };

    slice.quietUntil = now + (kind === "first" ? FASTER_CLASS_FIRST_CALL_SPACING_S : FASTER_CLASS_CALL_SPACING_S);
    emit({ event: "traffic.fasterClassClosing", data });
    logger.info(`Faster class: ${kind} call`);
    logger.debug(
      `At ${now.toFixed(1)} s: ${JSON.stringify({
        ...data,
        gapSeconds: roundTo(car.gapSeconds, 2),
        trend: car.trend,
        closingRate: roundTo(closingRate, 3),
      })}`,
    );
  };

  /**
   * Another car's last call is due before a first one would be over, or that
   * car is just ahead of this one and too close for a first call itself: the
   * driver would take its last call, if that comes first, as about this one.
   */
  const isLastCallNear = (self: FasterCarBehind): boolean =>
    fasterBehind.some((car) => {
      const memory = slice.cars[car.carIdx];

      if (car === self || memory === undefined || memory.lastCalled) return false;

      const { arrivalSeconds, lastCallIn } = approaches.get(car.carIdx)!;

      // Due already, which a car whose trend is not known can be too.
      if (isLastCallDue(car, memory, arrivalSeconds)) return true;

      return (
        car.trend === "closing" &&
        (lastCallIn < FASTER_CLASS_FIRST_CALL_SPACING_S ||
          (memory.firstCallId === null &&
            car.gapSeconds < FASTER_CLASS_FIRST_CALL_MIN_GAP_S &&
            self.gapSeconds - car.gapSeconds <= FASTER_CLASS_GROUP_S &&
            lastCallIn <= approaches.get(self.carIdx)!.lastCallIn))
      );
    });

  handOverLead(slice, fasterBehind);

  const toldId = lastToldId(slice, fasterBehind, now);

  // Nearest first, so a group is judged from its leader.
  for (const car of fasterBehind) {
    const memory = slice.cars[car.carIdx];

    // A player who is crawling is a hazard to every car, not only to these.
    if (memory === undefined || memory.lastCalled || car.leaderCrawling) continue;

    const approach = approaches.get(car.carIdx)!;

    if (memory.firstCallId === null) settleGroup(slice, memory, car.gapSeconds, now);

    followCarsBetween(memory, car.carsBetween, now);

    const isLastDue = isLastCallDue(car, memory, approach.arrivalSeconds);
    const isFirstDue = memory.firstCallId === null && isFirstCallDue(car, approach, notice);
    const isDue = followDue(memory, isLastDue ? "last" : isFirstDue ? "first" : null, now);

    if (isLastDue) {
      if (!isDue || context.carsAlongside) continue;

      memory.lastCalled = true;

      if (slice.lastLastCallAt !== null && now - slice.lastLastCallAt < FASTER_CLASS_LAST_CALL_REPEAT_S) continue;

      slice.lastLastCallAt = now;
      call(car, "last", memory.firstCallId);
    } else if (memory.firstCallId === null) {
      if (!isDue || memory.held || now < slice.quietUntil || isLastCallNear(car)) continue;

      memory.firstCallId = context.nextCallId();
      memory.said = { carsBetween: car.carsBetween };

      for (const { carIdx } of trainBehind(fasterBehind, car)) {
        amend(slice.cars[carIdx]!, { firstCallId: memory.firstCallId, said: null, held: false, lastWithinAt: now });
      }

      call(car, "first", memory.firstCallId);
    } else if (
      memory.said !== null &&
      isComing(memory, now) &&
      // Only about the car of the latest first call: the driver takes "one car in between" as about that one.
      memory.firstCallId === toldId &&
      now >= slice.quietUntil &&
      isFewerWorthSaying(memory, approach.lastCallIn, now)
    ) {
      memory.said = { carsBetween: car.carsBetween };
      memory.fewer = null;
      call(car, "update", memory.firstCallId);
    }
  }
}

/** Whether a car is still on its way ({@link FASTER_CLASS_FALLEN_BACK_S}). */
function isComing({ comingAt }: FasterClassCarMemory, now: number): boolean {
  return now - comingAt <= FASTER_CLASS_FALLEN_BACK_S;
}

/** The latest first call about a car that is still on its way; null = none. */
function lastToldId(slice: FasterClassState, fasterBehind: readonly FasterCarBehind[], now: number): number | null {
  const ids = fasterBehind.flatMap(({ carIdx }) => {
    const memory = slice.cars[carIdx];

    return memory?.said && !memory.lastCalled && isComing(memory, now) ? (memory.firstCallId ?? []) : [];
  });

  return ids.length > 0 ? Math.max(...ids) : null;
}

/** Whether a call has been due for long enough to be made; null = none is due. */
function followDue(memory: FasterClassCarMemory, call: "first" | "last" | null, now: number): boolean {
  if (call === null) memory.due = null;
  else if (memory.due?.call !== call) memory.due = { call, since: now };

  return memory.due !== null && now - memory.due.since >= FASTER_CLASS_DUE_HOLD_S;
}

/** Whether the cars in between have been fewer than was said for long enough, and the number is worth a call. */
function isFewerWorthSaying({ fewer }: FasterClassCarMemory, lastCallIn: number, now: number): boolean {
  if (fewer === null || now - fewer.since < FASTER_CLASS_FEWER_HOLD_S || fewer.count >= FASTER_CLASS_SEVERAL) {
    return false;
  }

  return fewer.count > 0 || lastCallIn >= FASTER_CLASS_NONE_BETWEEN_MIN_S;
}

/** Follows how long the cars in between have been fewer than was last said. */
function followCarsBetween(memory: FasterClassCarMemory, count: number, now: number): void {
  if (memory.said === null || count >= memory.said.carsBetween) memory.fewer = null;
  else if (memory.fewer?.count !== count) memory.fewer = { count, since: now };
}

/** Whether a car is near enough for its first call, and the last one not so near that the two would run together. */
function isFirstCallDue({ trend, gapSeconds }: FasterCarBehind, { lastCallIn }: Approach, notice: number): boolean {
  return (
    trend === "closing" &&
    gapSeconds >= FASTER_CLASS_FIRST_CALL_MIN_GAP_S &&
    lastCallIn >= FASTER_CLASS_FIRST_CALL_SPACING_S &&
    (lastCallIn <= notice || gapSeconds <= FASTER_CLASS_FIRST_CALL_GAP_S)
  );
}

/** Whether a car is about to be there, and coming rather than left behind. */
function isLastCallDue(car: FasterCarBehind, { trace }: FasterClassCarMemory, arrivalSeconds: number): boolean {
  // More than one of the gaps kept, as one may be a bad reading.
  const hasComeNearer = trace.filter(({ seconds }) => seconds - car.gapSeconds >= FASTER_CLASS_NEARER_S).length > 1;

  if (car.trend !== "closing" && !hasComeNearer) return false;

  if (car.gapSeconds <= FASTER_CLASS_LAST_CALL_GAP_S) return true;

  return arrivalSeconds <= FASTER_CLASS_LAST_CALL_S && car.trend !== "opening";
}

function amend(memory: FasterClassCarMemory, changes: Partial<FasterClassCarMemory>): void {
  Object.assign(memory, changes);
}

function roundTo(value: number, decimals: number): number {
  return Number(value.toFixed(decimals));
}

/**
 * The closing cars that arrive with `lead`, nearest first: each within
 * {@link FASTER_CLASS_GROUP_S} of the one ahead of it.
 */
function trainBehind(fasterBehind: readonly FasterCarBehind[], lead: FasterCarBehind): FasterCarBehind[] {
  const train: FasterCarBehind[] = [];
  let last = lead.gapSeconds;

  for (const car of fasterBehind.slice(fasterBehind.indexOf(lead) + 1)) {
    if (car.trend !== "closing") continue;

    if (car.gapSeconds - last > FASTER_CLASS_GROUP_S) break;

    train.push(car);
    last = car.gapSeconds;
  }

  return train;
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

  const followers = calledWithin(slice, gapSeconds, gapSeconds + FASTER_CLASS_GROUP_S, now);
  // Not a car that had its last call: this one is news to the driver.
  const onTheirWay = followers.filter(({ lastCalled }) => !lastCalled);
  const follower = onTheirWay.find(({ said }) => said !== null) ?? onTheirWay[0];

  if (follower) {
    // What was said about the cars in between is about the car in front, which is now this one.
    amend(memory, { firstCallId: follower.firstCallId, said: follower.said });
    follower.said = null;
  }
}

/** The called cars whose gap lies from `from` to `to`, one that has only just gone unmeasured included. */
function calledWithin(slice: FasterClassState, from: number, to: number, now: number): FasterClassCarMemory[] {
  return slice.cars.filter(
    (memory): memory is FasterClassCarMemory =>
      memory !== undefined &&
      (memory.lastCalled || (memory.firstCallId !== null && isComing(memory, now))) &&
      memory.gap !== null &&
      now - memory.gap.at <= ROAD_ABSENCE_GRACE_S &&
      memory.gap.seconds >= from &&
      memory.gap.seconds <= to,
  );
}

/** Passes what was said about a group on when another of its cars takes the lead on the road. */
function handOverLead(slice: FasterClassState, fasterBehind: readonly FasterCarBehind[]): void {
  const cars = fasterBehind.flatMap(({ carIdx }) => slice.cars[carIdx] ?? []);

  cars.forEach((memory, i) => {
    if (memory.said === null) return;

    const lead = cars.slice(0, i).find((car) => car.firstCallId === memory.firstCallId && !car.lastCalled);

    if (lead === undefined) return;

    lead.said = memory.said;
    memory.said = null;
  });
}

/** What is kept of a car nothing has been said about yet. */
function newCarMemory(now: number): FasterClassCarMemory {
  return {
    firstCallId: null,
    lastCalled: false,
    said: null,
    fewer: null,
    due: null,
    lastWithinAt: now,
    comingAt: now,
    wasBehind: false,
    held: false,
    gap: null,
    trace: [],
  };
}

/** Keeps a car's gap and estimates its arrival from the gaps kept. */
function remember(slice: FasterClassState, car: FasterCarBehind, notice: number, now: number): Approach {
  const memory = (slice.cars[car.carIdx] ??= newCarMemory(now));
  const { gapSeconds } = car;

  // What happened in a hole is unknown, so nothing is measured or held across it.
  if (memory.gap !== null && now - memory.gap.at > TRACE_HOLE_S) {
    amend(memory, { trace: [], due: null, fewer: null });
  }

  memory.gap = { seconds: gapSeconds, at: now };
  memory.trace = memory.trace.filter(({ at }) => now - at <= FASTER_CLASS_MEASURE_S);

  const last = memory.trace.at(-1);

  if (last === undefined || now - last.at >= TRACE_STEP_S) memory.trace.push(memory.gap);

  const closingRate = closingRateOf(memory.trace, car, now);
  const arrivalSeconds = gapSeconds / closingRate;
  const lastCallIn = Math.min(
    arrivalSeconds - FASTER_CLASS_LAST_CALL_S,
    (gapSeconds - FASTER_CLASS_LAST_CALL_GAP_S) / closingRate,
  );

  if (lastCallIn <= notice || gapSeconds <= FASTER_CLASS_REACH_GAP_S) memory.lastWithinAt = now;

  if (memory.lastWithinAt === now || car.trend === "closing") memory.comingAt = now;

  return { closingRate, arrivalSeconds, lastCallIn };
}

/** How many seconds a car gains per second driven (module header). */
function closingRateOf(
  trace: FasterClassCarMemory["trace"],
  { gapSeconds, classClosingRate }: FasterCarBehind,
  now: number,
): number {
  const oldest = trace[0];

  if (oldest === undefined || now - oldest.at < FASTER_CLASS_MEASURE_MIN_S) return classClosingRate;

  const measured = (oldest.seconds - gapSeconds) / (now - oldest.at);

  return Math.max((classClosingRate + measured) / 2, classClosingRate * FASTER_CLASS_MIN_RATE_SHARE);
}

/** Forgets the cars that have stayed out of reach for a lap, which arms them again. */
function forgetGone(slice: FasterClassState, playerLapTime: number | null, now: number): void {
  if (playerLapTime === null) return;

  slice.cars.forEach((memory, carIdx) => {
    if (memory === undefined || now - memory.lastWithinAt <= playerLapTime) return;

    slice.cars[carIdx] = { ...newCarMemory(now), gap: memory.gap, trace: memory.trace, wasBehind: memory.wasBehind };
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
