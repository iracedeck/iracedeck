/**
 * The cars around the player on the road (issue #1981, epic #1973): one
 * measurement for every call about a car arriving, so two of them never
 * disagree about the same car. Spec:
 * `2026-12-22-issue-1973-cars-closing-on-you.md`.
 *
 * **The gap** is the crossing time in road order ({@link readRoadGap}): how
 * long ago the front car of the pair passed the place where the other is now.
 * It holds between classes and for a car laps up or down, which comparing
 * two cars' estimated lap times does not. Each car is measured on the side it is
 * nearer to, so it is ahead or behind, never both. This is road order, never a
 * race position (`.claude/rules/race-positions.md`).
 *
 * **It records nothing.** Each car's trace is the caller's
 * ({@link RoadCarReading}).
 *
 * **A stop is not a gap.** A car that stood for thirty seconds, in its box or
 * after a spin, would read as thirty seconds ahead of the car right behind it.
 * So a car's trace counts only from where it was last on pit road, standing or
 * crawling, and a gap that would need the part before is unknown until the car
 * behind has passed that place. While the front car still crawls, the gap is
 * the time the other needs to reach it ({@link readRoadGap}).
 *
 * **An approach** ends when the car is more than {@link ROAD_APPROACH_RELEASE_S}
 * away and at least {@link ROAD_APPROACH_MARGIN_S} further than the closest it
 * came, so a car hovering around thirty seconds, or further out, stays in one. It
 * also ends when either car has been out of the world longer than
 * {@link ROAD_ABSENCE_GRACE_S}, when the player has been on pit road where the
 * caller keeps no trace of them, when they come back from the garage, and when
 * someone else drives the car. It is followed for every car, also while the
 * player is in the pits. Whether a call was made in it is the caller's to
 * remember.
 *
 * **What must hold, holds for a time** ({@link GAP_STABLE_SECONDS}), as a gap
 * must before a call may use it. A hole in the readings
 * ({@link GAP_READING_MAX_STEP_S}) starts it again, and so do a tick on which
 * the pair is not measured and a clock that went back.
 */
import { type CarRunner, runCarDirectly } from "./car-runner.js";
import { GAP_READING_MAX_STEP_S, GAP_STABLE_SECONDS } from "./gap-stability.js";
import { classifyTrendChain, GAP_CHECKPOINT_STEP, resetTrendChain, updateTrendChain } from "./gap-trend.js";
import { type ReadonlyProgressTrace, recentProgressRate } from "./gap-utils.js";
import { lapPosition } from "./lap-position.js";
import { GAP_ETA_LEADER_CRAWL_MPS, GAP_RATE_WINDOW_S, type PairGapReading, readRoadGap } from "./pair-gap.js";
import {
  type ClassPace,
  createRoadCarMemory,
  type FasterCarBehind,
  type RoadCar,
  type RoadCarMemory,
  type RoadCarsState,
} from "./road-cars-state.js";

/**
 * How far away (s) a car must have been for its next arrival to be a new
 * approach (#1199). Niklas's value, 10 until a car that stayed around was
 * introduced again and again (#2164). On a lap under a minute no car gets there.
 */
export const ROAD_APPROACH_RELEASE_S = 30;

/** How much further (s) than the closest it came a car must be for its approach to end. */
export const ROAD_APPROACH_MARGIN_S = 3;

/**
 * The fastest a gap plausibly changes, in seconds per second. It cannot grow
 * faster than time passes (the slack is for rounding), and shrinks by the ratio
 * of the two speeds less one: up to about ten behind a car just too fast to be
 * crawling.
 */
const MAX_GAP_GROWTH = 1.05;
const MAX_GAP_SHRINK = 10;

/**
 * How far behind (s) a faster-class car is still listed, which is minutes from
 * arriving with most classes (#1119). On a lap under a minute it is half a lap
 * instead, since a car further back is measured as ahead.
 */
export const ROAD_FASTER_WINDOW_S = 30;

/**
 * How long (s of session time) a car may be missing before its approach
 * ends: a sim can lose a live car for a reading now and then.
 */
export const ROAD_ABSENCE_GRACE_S = 0.5;

/**
 * How far apart two classes' reference laps must be, as a share of the
 * shorter, before one is called slower or faster (#2064). A sim may give one
 * reference lap per car, up to 1.9 % apart inside one class (iRacing at Monza),
 * so a smaller difference may only be which car the class's lap came from.
 */
export const CLASS_PACE_MARGIN = 0.02;

/** Seconds added to the margin, so rounding never puts two laps exactly that far apart outside it. */
const LAP_ROUNDING_S = 1e-9;

/** One competitor as the sim gives it at one tick. */
export type RoadCarReading = {
  /** Its lap-distance reading, raw; null = it is not in the world. */
  readonly lapReading: number | null;
  /** How far it has driven, in laps, on a scale of its own that its trace shares; null = not known. */
  readonly progress: number | null;
  readonly trace: ReadonlyProgressTrace | undefined;
  /** Whether it is on the racing surface; null = the sim does not say. */
  readonly onRacingSurface: boolean | null;
  /** Whether it is on pit road itself, its stall included. */
  readonly onPitRoad: boolean;
  /** Its class; null = unknown. */
  readonly classId: number | null;
  /** The reference lap (s) of its class; null = unknown, so it is of no faster class. */
  readonly classLapSeconds: number | null;
  /** Who drives it; null = unknown. */
  readonly driverId: number | null;
};

/** What one step is given. */
export type RoadCarsInput = {
  /** When the positions were read (session time, s). */
  readonly sessionTime: number;
  /** Every competitor and the player, by car index; undefined = no competitor there (a pace car, a spectator, a gap in the list). */
  readonly cars: readonly (RoadCarReading | undefined)[];
  /** The player's car index; negative = unknown. */
  readonly playerCarIdx: number;
  /** Whether the player is in the pit lane, the way in and out included: nothing is answered. */
  readonly playerInPitLane: boolean;
  /** Whether the player has left the car: nothing is answered. */
  readonly playerOutOfCar: boolean;
  readonly trackLengthMeters: number | null;
  /** Hands out an approach id never used before. */
  readonly nextApproachId: () => number;
};

/** Where the player is this tick, and whether the trends take a sample. */
type PlayerPlace = {
  position: number;
  progress: number;
  roadFrom: number | null;
  inPitLane: boolean;
  /** Standing, crawling or on pit road: no trend is measured. */
  stopped: boolean;
  /** Set on a tick the trends are sampled: the player's pace since the last sample, s/lap. */
  checkpointPace: number | null;
};

/** Which side of the player a car is on, and how far (laps) from them that way round. */
type Placement = { side: RoadCar["side"]; separation: number };

/**
 * Measures every car against the player and writes this tick's answer to
 * `slice.live`. Called once per tick, after the traces were recorded.
 *
 * @param input - This tick's cars; null = none, and what is remembered stands
 * @param runCar - Runs each car's measurement. Defaults to running it as it is
 */
export function stepRoadCars(
  slice: RoadCarsState,
  input: RoadCarsInput | null,
  runCar: CarRunner = runCarDirectly,
): void {
  slice.live = null;

  if (input === null) {
    restartUnmeasuredHolds(slice, []);

    return;
  }

  followClock(slice, input.sessionTime);
  settleReturn(slice, input);

  const { cars, playerCarIdx } = input;
  const player = placePlayer(slice, input);
  const measured: (RoadCar | undefined)[] = [];

  cars.forEach((reading, idx) => {
    if (reading === undefined || idx === playerCarIdx) return;

    runCar(() => {
      measured[idx] = measureCar(slice, input, player, reading, idx);
    });
  });

  restartUnmeasuredHolds(slice, measured);

  if (player === null || player.inPitLane || input.playerOutOfCar) return;

  slice.live = {
    ahead: nearestOn("ahead", input, player, measured),
    behind: nearestOn("behind", input, player, measured),
    fasterBehind: measured
      .flatMap((car) => (car && fasterBehind(car, input, player)) ?? [])
      .sort((a, b) => a.gapSeconds - b.gapSeconds || a.carIdx - b.carIdx),
  };
}

/**
 * Starts every open window again when these readings do not follow from the
 * last ones: after a hole nothing says the gap held through it, and a clock that
 * went back measures from another origin, the checkpoint and an absence too.
 */
function followClock(slice: RoadCarsState, sessionTime: number): void {
  const { readAt } = slice;

  slice.readAt = sessionTime;

  if (readAt === null || (sessionTime >= readAt && sessionTime - readAt <= GAP_READING_MAX_STEP_S)) return;

  const wentBack = sessionTime < readAt;

  if (wentBack) slice.lastCheckpoint = null;

  for (const car of slice.cars) {
    if (car === undefined) continue;

    restartHolds(car);

    if (wentBack && car.absentSince !== null) car.absentSince = sessionTime;
  }
}

/**
 * Decides, once the player is placed after a replay glance, what the glance
 * was. A sim may report the garage as a replay too, and a player back from there
 * is on pit road: they left the road, so every approach ends.
 */
function settleReturn(slice: RoadCarsState, input: RoadCarsInput): void {
  const player = input.cars[input.playerCarIdx];

  if (!slice.backFromReplay || !isPlaced(player)) return;

  slice.backFromReplay = false;

  if (!player.onPitRoad) return;

  for (const car of slice.cars) if (car) endApproach(car, input);
}

/** Whether a car is in the world. */
function isPlaced(car: RoadCarReading | undefined): car is RoadCarReading & { lapReading: number } {
  return car !== undefined && car.lapReading !== null;
}

/** Where a car is from the player, the shorter way round. */
function placeFrom(player: PlayerPlace, lapReading: number): Placement {
  const forward = lapPosition(lapPosition(lapReading) - player.position);

  return forward <= 0.5 ? { side: "ahead", separation: forward } : { side: "behind", separation: 1 - forward };
}

/** The car's memory, created with a new approach on first sight. */
function rememberCar(slice: RoadCarsState, input: RoadCarsInput, idx: number): RoadCarMemory {
  return (slice.cars[idx] ??= createRoadCarMemory(input.nextApproachId()));
}

/**
 * Moves the start of a car's usable trace along while the car is on pit road,
 * standing or crawling (the gap model's own bar), and back when its progress
 * was rewound.
 *
 * @returns Whether the car is on pit road, standing or crawling
 */
function trackRoad(
  car: RoadCarMemory,
  { sessionTime, trackLengthMeters }: RoadCarsInput,
  { trace, onPitRoad }: RoadCarReading,
  progress: number,
): boolean {
  const rate = recentProgressRate(trace, progress, sessionTime, GAP_RATE_WINDOW_S);
  const crawling = rate !== null && trackLengthMeters !== null && rate * trackLengthMeters < GAP_ETA_LEADER_CRAWL_MPS;
  const stopped = crawling || onPitRoad;

  if (stopped || (car.roadFrom !== null && progress < car.roadFrom)) car.roadFrom = progress;

  return stopped;
}

/** The player's place on the road, stepping the trends' checkpoint; null when they have no progress. */
function placePlayer(slice: RoadCarsState, input: RoadCarsInput): PlayerPlace | null {
  const { sessionTime, playerCarIdx, playerInPitLane } = input;
  const reading = input.cars[playerCarIdx];

  if (!isPlaced(reading) || reading.progress === null) return null;

  const { progress } = reading;
  const memory = rememberCar(slice, input, playerCarIdx);
  const stopped = trackRoad(memory, input, reading, progress);

  const last = slice.lastCheckpoint;
  const step = last === null ? 0 : progress - last.progress;
  let checkpointPace: number | null = null;

  // Backwards past a checkpoint, the chains restart by themselves
  // (`updateTrendChain`): this only makes the next sample due.
  if (last === null || step >= GAP_CHECKPOINT_STEP || step < -GAP_CHECKPOINT_STEP) {
    checkpointPace = last !== null && step > 0 ? (sessionTime - last.time) / step : 0;
    slice.lastCheckpoint = { progress, time: sessionTime };
  }

  return {
    position: lapPosition(reading.lapReading),
    progress,
    roadFrom: memory.roadFrom,
    inPitLane: playerInPitLane,
    stopped,
    checkpointPace,
  };
}

/** One car of the pair a gap is read for; no progress = no reading of it this tick. */
type PairedCar = { trace: ReadonlyProgressTrace | undefined; progress: number | null; roadFrom: number | null };

/** One car against the player: its gap, trend and approach. Undefined when the pair cannot be placed this tick. */
function measureCar(
  slice: RoadCarsState,
  input: RoadCarsInput,
  player: PlayerPlace | null,
  reading: RoadCarReading,
  idx: number,
): RoadCar | undefined {
  const { cars, playerCarIdx, sessionTime } = input;

  // An empty slot is never remembered.
  if (!isPlaced(reading) && slice.cars[idx] === undefined) return undefined;

  const car = rememberCar(slice, input, idx);
  const { driverId } = reading;

  if (driverId !== null && driverId !== car.driverId) {
    if (car.driverId !== null) startApproach(car, input);

    car.driverId = driverId;
  }

  const stopped = isPlaced(reading) && reading.progress !== null && trackRoad(car, input, reading, reading.progress);
  const playerReading = cars[playerCarIdx];

  if (!isPlaced(reading) || player === null) {
    // The player on the road without progress is only not measured: what is
    // remembered stands (a racing line over the pit approach, #1728).
    if (isPlaced(reading) && isPlaced(playerReading) && !playerReading.onPitRoad) {
      endAbsence(car, input);

      return undefined;
    }

    car.absentSince ??= sessionTime;
    settleAbsence(car, input);

    return undefined;
  }

  endAbsence(car, input);

  const { side, separation } = placeFrom(player, reading.lapReading);
  const self = { trace: playerReading?.trace, progress: player.progress, roadFrom: player.roadFrom };
  const other = { trace: reading.trace, progress: reading.progress, roadFrom: car.roadFrom };
  const gap = side === "ahead" ? readGap(other, self) : readGap(self, other);

  function readGap(leader: PairedCar, chaser: PairedCar): PairGapReading {
    // A car before its first crossing in a race has no progress. Behind, it
    // needs none: the gap is on the front car's trace.
    if (leader.progress === null) return { gapSeconds: null, etaReading: false };

    const roadGap = readRoadGap(
      { trace: leader.trace, progress: leader.progress },
      chaser.progress === null ? { trace: undefined, progress: 0 } : { trace: chaser.trace, progress: chaser.progress },
      separation,
      sessionTime,
      input.trackLengthMeters,
    );
    const crossedBeforeStop = leader.roadFrom !== null && leader.progress - separation < leader.roadFrom;

    return crossedBeforeStop && !roadGap.etaReading ? { gapSeconds: null, etaReading: false } : roadGap;
  }

  followApproach(car, gap.gapSeconds, input);

  return {
    carIdx: idx,
    side,
    gapSeconds: gap.gapSeconds,
    trend: followTrend(car, side, gap, player, player.inPitLane || player.stopped || stopped),
    approachId: car.approachId,
    isOwnClass: isOwnClass(playerReading, reading),
    classPace: compareClasses(playerReading, reading),
    leaderCrawling: gap.etaReading,
  };
}

/** Ends the approach and its trend once the pair has been unplaced for longer than the grace. */
function settleAbsence(car: RoadCarMemory, input: RoadCarsInput): void {
  if (car.absentSince === null || input.sessionTime - car.absentSince <= ROAD_ABSENCE_GRACE_S) return;

  endApproach(car, input);
  resetTrendChain(car.trend);
}

/**
 * Both cars are on the road again. The absence is judged once more: the last
 * tick of it may have been inside the grace and this one past it.
 */
function endAbsence(car: RoadCarMemory, input: RoadCarsInput): void {
  settleAbsence(car, input);
  car.absentSince = null;
}

/** Ends the approach, unless no gap has held in it: then nothing can have been called in it. */
function endApproach(car: RoadCarMemory, input: RoadCarsInput): void {
  if (car.closest !== null) startApproach(car, input);
  else car.nearer = null;
}

/** A new approach, with nothing measured in it yet. */
function startApproach(car: RoadCarMemory, input: RoadCarsInput): void {
  car.approachId = input.nextApproachId();
  car.closest = null;
  car.nearer = null;
  car.farSince = null;
}

/**
 * Ends the approach once the car has gone away again (module header). Both the
 * closest it came and its going away must hold for as long as a gap must
 * before a call may use it, so one bad reading, near or far, does not
 * make the car beside the player a new one.
 */
function followApproach(car: RoadCarMemory, gapSeconds: number | null, input: RoadCarsInput): void {
  followClosest(car, gapSeconds, input.sessionTime);

  const far =
    gapSeconds !== null &&
    car.closest !== null &&
    gapSeconds > Math.max(ROAD_APPROACH_RELEASE_S, car.closest + ROAD_APPROACH_MARGIN_S);

  car.farSince = far ? (car.farSince ?? input.sessionTime) : null;

  if (!hasHeld(car.farSince, input.sessionTime)) return;

  endApproach(car, input);
  // The new approach starts on this reading, so the same one again adds nothing.
  followClosest(car, gapSeconds, input.sessionTime);
}

/** Nothing says a gap held while it was not measured: missing, left out by the caller or failed. */
function restartUnmeasuredHolds(slice: RoadCarsState, measured: readonly (RoadCar | undefined)[]): void {
  slice.cars.forEach((car, idx) => {
    if (car !== undefined && measured[idx] === undefined) restartHolds(car);
  });
}

/** Ends what was holding, near and far: the next reading starts again. */
function restartHolds(car: RoadCarMemory): void {
  car.nearer = null;
  car.farSince = null;
}

/** Whether something that began at `since` has lasted as long as a gap must hold. */
function hasHeld(since: number | null, sessionTime: number): boolean {
  return since !== null && sessionTime - since >= GAP_STABLE_SECONDS;
}

/**
 * Takes a nearer gap as the approach's closest once it has held. The next run
 * starts on the reading that ended this one, so the same reading handed over
 * again leaves what the first time left.
 */
function followClosest(car: RoadCarMemory, gapSeconds: number | null, sessionTime: number): void {
  if (gapSeconds === null || (car.closest !== null && gapSeconds >= car.closest)) {
    car.nearer = null;

    return;
  }

  const since = car.nearer?.since ?? sessionTime;
  const widest = Math.max(car.nearer?.widest ?? 0, gapSeconds);

  if (!hasHeld(since, sessionTime)) {
    car.nearer = { since, widest };

    return;
  }

  car.closest = widest;
  car.nearer = gapSeconds < widest ? { since: sessionTime, widest: gapSeconds } : null;
}

/** The car's trend, on the race's own chain sampled at the player's progress. */
function followTrend(
  car: RoadCarMemory,
  side: RoadCar["side"],
  reading: PairGapReading,
  player: PlayerPlace,
  stopped: boolean,
): RoadCar["trend"] {
  // A stop changes the gap by its own length, which says nothing about the
  // pace after it.
  if (stopped || car.side !== side || reading.etaReading) resetTrendChain(car.trend);

  car.side = side;

  // The gap to a crawling car is the time to reach it, so it is closing.
  if (reading.etaReading) return "closing";

  if (stopped) return null;

  if (player.checkpointPace !== null) {
    if (reading.gapSeconds === null) {
      resetTrendChain(car.trend);
    } else {
      const last = car.trend.lastCheckpoint;
      const plausible = last !== null && reading.gapSeconds < last.gapSeconds ? MAX_GAP_SHRINK : MAX_GAP_GROWTH;

      updateTrendChain(car.trend, player.progress, reading.gapSeconds, player.checkpointPace * plausible);
    }
  }

  return reading.gapSeconds === null ? null : classifyTrendChain(car.trend);
}

/**
 * The nearest car on a side, never one exactly level with the player. Only a car
 * on the racing surface counts: one in the pit lane is not racing the player,
 * and one off the track is a hazard, not a neighbour. A car whose surface the
 * sim does not give counts.
 */
function nearestOn(
  side: RoadCar["side"],
  { cars, playerCarIdx }: RoadCarsInput,
  player: PlayerPlace,
  measured: readonly (RoadCar | undefined)[],
): RoadCar | null {
  let nearest: number | null = null;
  let closest = Infinity;

  cars.forEach((reading, idx) => {
    if (idx === playerCarIdx || !isPlaced(reading) || reading.onRacingSurface === false) return;

    const place = placeFrom(player, reading.lapReading);

    if (place.side !== side || place.separation === 0 || place.separation >= closest) return;

    nearest = idx;
    closest = place.separation;
  });

  // Undefined when its measurement failed: no car further away stands in for it.
  return nearest === null ? null : (measured[nearest] ?? null);
}

/** The car as one of a faster class coming up behind the player; null when it is not. */
function fasterBehind(
  car: RoadCar,
  { cars, playerCarIdx }: RoadCarsInput,
  player: PlayerPlace,
): FasterCarBehind | null {
  const { gapSeconds } = car;
  const reading = cars[car.carIdx];

  if (car.side !== "behind" || gapSeconds === null || gapSeconds > ROAD_FASTER_WINDOW_S) return null;

  if (!isPlaced(reading) || reading.onPitRoad) return null;

  const own = cars[playerCarIdx]?.classLapSeconds ?? null;
  const other = reading.classLapSeconds;

  // Any difference counts here, not only a clear one (CLASS_PACE_MARGIN): the closing rate already weighs it.
  // Written so that a lap that is not a number reads as not faster.
  if (own === null || other === null || !(other < own)) return null;

  const { separation: reach } = placeFrom(player, reading.lapReading);

  return {
    ...car,
    gapSeconds,
    classClosingRate: (own - other) / other,
    carsBetween: cars.filter((between, idx) => idx !== playerCarIdx && isBetween(player, between, reach)).length,
  };
}

/** Whether a car is on the road behind the player and nearer than `reach` (laps). One in the pit lane is not. */
function isBetween(player: PlayerPlace, reading: RoadCarReading | undefined, reach: number): boolean {
  if (!isPlaced(reading) || reading.onPitRoad) return false;

  const { side, separation } = placeFrom(player, reading.lapReading);

  return side === "behind" && separation < reach;
}

/**
 * How the other car's class compares with the player's: by the two reference
 * laps, unless it is the same class. Within {@link CLASS_PACE_MARGIN} the two
 * count as the same pace.
 */
function compareClasses(player: RoadCarReading | undefined, other: RoadCarReading): ClassPace | null {
  if (other.classId !== null && other.classId === player?.classId) return "same";

  const ownLap = player?.classLapSeconds ?? null;
  const otherLap = other.classLapSeconds;

  if (ownLap === null || otherLap === null || Number.isNaN(ownLap) || Number.isNaN(otherLap)) return null;

  if (Math.abs(otherLap - ownLap) <= Math.min(otherLap, ownLap) * CLASS_PACE_MARGIN + LAP_ROUNDING_S) return "same";

  return otherLap < ownLap ? "faster" : "slower";
}

/** Whether a car is of the player's class; true when either is unknown, as in a session without classes. */
function isOwnClass(player: RoadCarReading | undefined, other: RoadCarReading): boolean {
  const own = player?.classId ?? null;

  return own === null || other.classId === null || own === other.classId;
}
