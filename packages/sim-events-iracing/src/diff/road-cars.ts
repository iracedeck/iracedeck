/**
 * The cars around the player on the road (issue #1981, epic #1973): one
 * measurement for every call about a car arriving, so two of them never
 * disagree about the same car. Spec:
 * `2026-12-22-issue-1973-cars-closing-on-you.md`.
 *
 * **The gap** is the crossing time in road order ({@link readRoadGap}): how
 * long ago the front car of the pair passed the place where the other is now.
 * It holds between classes and for a car laps up or down, which subtracting
 * two cars' `CarIdxEstTime` does not. Each car is measured on the side it is
 * nearer to, so it is ahead or behind, never both. This is road order, never a
 * race position (`.claude/rules/race-positions.md`), and the nearest car on a
 * side comes from `findNearestCarOnTrack`, the one track-order primitive.
 *
 * **It records nothing.** The traces are the caller's ({@link RoadTraces}): the
 * race's (`stepCarProgress`) or, outside a race, the track-order gaps' store.
 * That store forgets a car on every pit approach reading, so outside a race a
 * racing line that clips the approach (#1728) blanks the gaps read on that
 * car's trace until it is long enough again.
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
 * came, so a car hovering around thirty seconds, or further out,
 * stays in one. It also ends when either car has been out of the world longer
 * than {@link ROAD_ABSENCE_GRACE_S}, when the player has been on pit road where
 * the caller keeps no trace of them, when they come back from the garage, and
 * when someone else drives the car. It is followed for every car, also while the player is in the pits. Whether a
 * call was made in it is the caller's to remember.
 *
 * Publishes nothing.
 */
import {
  findNearestCarOnTrack,
  readLapFraction,
  type ReadonlyProgressTrace,
  recentProgressRate,
  type TelemetryData,
  TrkLoc,
} from "@iracedeck/iracing-sdk";

import {
  createRoadCarMemory,
  type FasterCarBehind,
  type RoadCar,
  type RoadCarMemory,
  type RoadCarsState,
} from "../state.js";
import { runUnitsDirectly, type UnitRunner } from "../tick-steps.js";
import {
  classifyTrendChain,
  GAP_CHECKPOINT_STEP,
  GAP_ETA_LEADER_CRAWL_MPS,
  GAP_RATE_WINDOW_S,
  GAP_STABLE_TICKS_FOR_CALLOUTS,
  type PairGapReading,
  readRoadGap,
  resetTrendChain,
  updateTrendChain,
} from "./gaps.js";
import type { RoadRoster } from "./road-roster.js";
import { isPitLaneSurface } from "./track-surface.js";
import { resolveCarClassId, type TrafficClassInfo } from "./traffic-arrival.js";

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
 * arriving with most classes (#1119). On a lap under a minute it is half a lap instead, since
 * a car further back is measured as ahead.
 */
export const ROAD_FASTER_WINDOW_S = 30;

/**
 * How long (s of `SessionTime`) a car may be missing before its approach
 * ends. A live car blinks out of the world for a tick now and then; the same
 * grace as the track-order gaps' (`TRACK_GAP_ABSENCE_GRACE_S`).
 */
export const ROAD_ABSENCE_GRACE_S = 0.5;

/** Every car's progress and trace at one tick, each car on a scale of its own. `CarProgressTick` is one. */
export type RoadTraces = {
  readonly sessionTime: number;
  /** Per car; null or undefined = no reading. */
  readonly progress: readonly (number | null | undefined)[];
  readonly traces: readonly (ReadonlyProgressTrace | undefined)[];
};

/** What the tick knows about the field, read by the caller. */
export type RoadCarsContext = {
  playerCarIdx: number;
  /** Whether the player is in the pit lane (`playerInPitLane`). */
  playerInPitLane: boolean;
  /** The pace car (`resolvePaceCarIdx`); null = none known. */
  paceCarIdx: number | null;
  roster: RoadRoster;
  /** Each class's reference lap (`resolveTrafficClassInfo`); null = unknown, so no car is of a faster class. */
  classes: TrafficClassInfo | null;
  trackLengthMeters: number | null;
  /** Hands out an approach id never used before. */
  nextApproachId: () => number;
};

/** Where the player is this tick, and whether the trends take a sample. */
type PlayerPlace = {
  dist: number;
  progress: number;
  roadFrom: number | null;
  inPitLane: boolean;
  /** Standing, crawling or on pit road: no trend is measured. */
  stopped: boolean;
  /** Set on a tick the trends are sampled: the player's pace since the last sample, s/lap. */
  checkpointPace: number | null;
};

/**
 * Measures every car against the player and writes this tick's answer to
 * `slice.live`. Called once per live tick, after the step that recorded the
 * traces.
 *
 * @param traces - This tick's progress and traces; null = none, and what is remembered stands
 */
export function stepRoadCars(
  slice: RoadCarsState,
  traces: RoadTraces | null,
  telemetry: TelemetryData,
  context: RoadCarsContext,
  runUnit: UnitRunner = runUnitsDirectly,
): void {
  slice.live = null;

  const dists = telemetry.CarIdxLapDistPct as number[] | undefined;

  if (traces === null || !Array.isArray(dists)) return;

  const { playerCarIdx } = context;

  settleReturn(slice, traces, telemetry, dists, context);

  const player = placePlayer(slice, traces, telemetry, dists, context);
  const measured: (RoadCar | undefined)[] = [];

  for (let idx = 0; idx < dists.length; idx++) {
    if (idx === playerCarIdx || !isTraffic(context, idx)) continue;

    runUnit(noEvents, () => {
      measured[idx] = measureCar(slice, traces, telemetry, dists, context, player, idx);
    });
  }

  if (player === null || player.inPitLane || telemetry.IsOnTrack === false) return;

  slice.live = {
    ahead: nearestOn("ahead", telemetry, context, measured),
    behind: nearestOn("behind", telemetry, context, measured),
    fasterBehind: measured
      .flatMap((car) => (car && fasterBehind(car, telemetry, dists, context)) ?? [])
      .sort((a, b) => a.gapSeconds - b.gapSeconds || a.carIdx - b.carIdx),
  };
}

/**
 * Decides, once the player is placed after a replay glance, what the glance
 * was. The sim reports the garage as a replay too, and a player back from there
 * is on pit road: they left the road, so every approach ends.
 */
function settleReturn(
  slice: RoadCarsState,
  traces: RoadTraces,
  telemetry: TelemetryData,
  dists: readonly number[],
  context: RoadCarsContext,
): void {
  const { playerCarIdx } = context;

  if (!slice.backFromReplay || playerCarIdx < 0) return;

  if (placeCar(traces, telemetry, dists, playerCarIdx) === null) return;

  slice.backFromReplay = false;

  if (!isOnPitRoad(telemetry, playerCarIdx)) return;

  for (const car of slice.cars) if (car) endApproach(car, context);
}

/** The step's units emit nothing. */
const noEvents = (): void => undefined;

/** Whether a car index is a competitor: not the pace car, by either of the sim's two ways to name it, nor a spectator. */
function isTraffic({ paceCarIdx, roster }: RoadCarsContext, idx: number): boolean {
  return idx !== paceCarIdx && !roster.paceCars.has(idx) && !roster.spectators.has(idx);
}

function surfaceOf(telemetry: TelemetryData, idx: number): number | undefined {
  return (telemetry.CarIdxTrackSurface as number[] | undefined)?.[idx];
}

/**
 * Whether a car is on pit road itself, its stall included. The road before the
 * pit entry line reads `AproachingPits` too, and at some tracks the racing line
 * clips it (#1728), so that surface decides only when the sim gives no flag.
 */
function isOnPitRoad(telemetry: TelemetryData, idx: number): boolean {
  const surface = surfaceOf(telemetry, idx);
  const onPitRoad = (telemetry.CarIdxOnPitRoad as boolean[] | undefined)?.[idx];

  return surface === TrkLoc.InPitStall || (onPitRoad ?? isPitLaneSurface(surface));
}

/** A car in the world: its lap position, and its progress where the caller has a reading (null otherwise). */
type CarPlace = { dist: number; progress: number | null };

/** Where a car is; null when it is not in the world. */
function placeCar(
  traces: RoadTraces,
  telemetry: TelemetryData,
  dists: readonly number[],
  idx: number,
): CarPlace | null {
  const dist = readLapFraction(dists[idx]);

  if (dist === null || surfaceOf(telemetry, idx) === TrkLoc.NotInWorld) return null;

  return { dist, progress: traces.progress[idx] ?? null };
}

/** The car's memory, created with a new approach on first sight. */
function rememberCar(slice: RoadCarsState, context: RoadCarsContext, idx: number): RoadCarMemory {
  return (slice.cars[idx] ??= createRoadCarMemory(context.nextApproachId()));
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
  traces: RoadTraces,
  telemetry: TelemetryData,
  { trackLengthMeters }: RoadCarsContext,
  idx: number,
  progress: number,
): boolean {
  const rate = recentProgressRate(traces.traces[idx], progress, traces.sessionTime, GAP_RATE_WINDOW_S);
  const crawling = rate !== null && trackLengthMeters !== null && rate * trackLengthMeters < GAP_ETA_LEADER_CRAWL_MPS;

  const stopped = crawling || isOnPitRoad(telemetry, idx);

  if (stopped || (car.roadFrom !== null && progress < car.roadFrom)) car.roadFrom = progress;

  return stopped;
}

/** The player's place on the road, stepping the trends' checkpoint; null when they have no progress. */
function placePlayer(
  slice: RoadCarsState,
  traces: RoadTraces,
  telemetry: TelemetryData,
  dists: readonly number[],
  context: RoadCarsContext,
): PlayerPlace | null {
  const { playerCarIdx, playerInPitLane } = context;
  const place = playerCarIdx < 0 ? null : placeCar(traces, telemetry, dists, playerCarIdx);

  if (place === null || place.progress === null) return null;

  const { dist, progress } = place;
  const memory = rememberCar(slice, context, playerCarIdx);

  const stopped = trackRoad(memory, traces, telemetry, context, playerCarIdx, progress);

  const last = slice.lastCheckpoint;
  const step = last === null ? 0 : progress - last.progress;
  let checkpointPace: number | null = null;

  // Backwards past a checkpoint, the chains restart by themselves
  // (`updateTrendChain`): this only makes the next sample due.
  if (last === null || step >= GAP_CHECKPOINT_STEP || step < -GAP_CHECKPOINT_STEP) {
    checkpointPace = last !== null && step > 0 ? (traces.sessionTime - last.time) / step : 0;
    slice.lastCheckpoint = { progress, time: traces.sessionTime };
  }

  return { dist, progress, roadFrom: memory.roadFrom, inPitLane: playerInPitLane, stopped, checkpointPace };
}

/** One car of the pair a gap is read for; no progress = no reading of it this tick. */
type PairedCar = { trace: ReadonlyProgressTrace | undefined; progress: number | null; roadFrom: number | null };

/** One car against the player: its gap, trend and approach. Undefined when the pair cannot be placed this tick. */
function measureCar(
  slice: RoadCarsState,
  traces: RoadTraces,
  telemetry: TelemetryData,
  dists: readonly number[],
  context: RoadCarsContext,
  player: PlayerPlace | null,
  idx: number,
): RoadCar | undefined {
  const place = placeCar(traces, telemetry, dists, idx);

  // An empty slot is never remembered.
  if (place === null && slice.cars[idx] === undefined) return undefined;

  const car = rememberCar(slice, context, idx);
  const userId = context.roster.userIds.get(idx) ?? null;

  if (userId !== null && userId !== car.userId) {
    if (car.userId !== null) startApproach(car, context);

    car.userId = userId;
  }

  const stopped =
    place !== null && place.progress !== null && trackRoad(car, traces, telemetry, context, idx, place.progress);

  if (place === null || player === null) {
    // The player on the road without progress is only not measured: what is
    // remembered stands (a racing line over the pit approach, #1728).
    const playerPlace = player ?? placeCar(traces, telemetry, dists, context.playerCarIdx);

    if (place !== null && playerPlace !== null && !isOnPitRoad(telemetry, context.playerCarIdx)) {
      endAbsence(car, traces, context);

      return undefined;
    }

    car.absentSince ??= traces.sessionTime;
    settleAbsence(car, traces, context);

    return undefined;
  }

  endAbsence(car, traces, context);

  const forward = (((place.dist - player.dist) % 1) + 1) % 1;
  const side = forward <= 0.5 ? "ahead" : "behind";
  const separation = side === "ahead" ? forward : 1 - forward;
  const self = { trace: traces.traces[context.playerCarIdx], progress: player.progress, roadFrom: player.roadFrom };
  const other = { trace: traces.traces[idx], progress: place.progress, roadFrom: car.roadFrom };
  const reading = side === "ahead" ? readGap(other, self) : readGap(self, other);

  function readGap(leader: PairedCar, chaser: PairedCar): PairGapReading {
    // A car before its first crossing in a race has no progress. Behind, it
    // needs none: the gap is on the front car's trace.
    if (leader.progress === null) return { gapSeconds: null, etaReading: false };

    const gap = readRoadGap(
      { trace: leader.trace, progress: leader.progress },
      chaser.progress === null ? { trace: undefined, progress: 0 } : { trace: chaser.trace, progress: chaser.progress },
      separation,
      traces.sessionTime,
      context.trackLengthMeters,
    );
    const crossedBeforeStop = leader.roadFrom !== null && leader.progress - separation < leader.roadFrom;

    return crossedBeforeStop && !gap.etaReading ? { gapSeconds: null, etaReading: false } : gap;
  }

  followApproach(car, reading.gapSeconds, context);

  return {
    carIdx: idx,
    side,
    gapSeconds: reading.gapSeconds,
    trend: followTrend(car, side, reading, player, player.inPitLane || player.stopped || stopped),
    approachId: car.approachId,
    isOwnClass: isOwnClass(idx, telemetry, context),
    leaderCrawling: reading.etaReading,
  };
}

/** Ends the approach and its trend once the pair has been unplaced for longer than the grace. */
function settleAbsence(car: RoadCarMemory, traces: RoadTraces, context: RoadCarsContext): void {
  if (car.absentSince === null || traces.sessionTime - car.absentSince <= ROAD_ABSENCE_GRACE_S) return;

  endApproach(car, context);
  resetTrendChain(car.trend);
}

/**
 * Both cars are on the road again. The absence is judged once more: the last
 * tick of it may have been inside the grace and this one past it.
 */
function endAbsence(car: RoadCarMemory, traces: RoadTraces, context: RoadCarsContext): void {
  settleAbsence(car, traces, context);
  car.absentSince = null;
}

/** Ends the approach, unless no gap has held in it: then nothing can have been called in it. */
function endApproach(car: RoadCarMemory, context: RoadCarsContext): void {
  if (car.closest !== null) startApproach(car, context);
  else car.nearer = { ticks: 0, widest: 0 };
}

/** A new approach, with nothing measured in it yet. */
function startApproach(car: RoadCarMemory, context: RoadCarsContext): void {
  car.approachId = context.nextApproachId();
  car.closest = null;
  car.nearer = { ticks: 0, widest: 0 };
  car.farTicks = 0;
}

/**
 * Ends the approach once the car has gone away again (module header). Both the
 * closest it came and its going away must hold for as many ticks in a row as a
 * gap must before a call may use it, so one bad reading, near or far, does not
 * make the car beside the player a new one.
 */
function followApproach(car: RoadCarMemory, gapSeconds: number | null, context: RoadCarsContext): void {
  followClosest(car, gapSeconds);

  const far =
    gapSeconds !== null &&
    car.closest !== null &&
    gapSeconds > Math.max(ROAD_APPROACH_RELEASE_S, car.closest + ROAD_APPROACH_MARGIN_S);

  car.farTicks = far ? car.farTicks + 1 : 0;

  if (car.farTicks >= GAP_STABLE_TICKS_FOR_CALLOUTS) endApproach(car, context);
}

/** Takes a nearer gap as the approach's closest once it has held. */
function followClosest(car: RoadCarMemory, gapSeconds: number | null): void {
  if (gapSeconds === null || (car.closest !== null && gapSeconds >= car.closest)) {
    car.nearer = { ticks: 0, widest: 0 };

    return;
  }

  const ticks = car.nearer.ticks + 1;
  const widest = Math.max(car.nearer.widest, gapSeconds);
  const held = ticks >= GAP_STABLE_TICKS_FOR_CALLOUTS;

  if (held) car.closest = widest;

  car.nearer = held ? { ticks: 0, widest: 0 } : { ticks, widest };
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
 * The nearest car on a side. Only a car on the racing surface counts: one in
 * the pit lane is not racing the player, and one off the track is a hazard, not
 * a neighbour. A car whose surface the sim does not give counts.
 */
function nearestOn(
  side: RoadCar["side"],
  telemetry: TelemetryData,
  context: RoadCarsContext,
  measured: readonly (RoadCar | undefined)[],
): RoadCar | null {
  const idx = findNearestCarOnTrack(telemetry, context.playerCarIdx, side, {
    skipIdx: (i) => !isTraffic(context, i) || (surfaceOf(telemetry, i) ?? TrkLoc.OnTrack) !== TrkLoc.OnTrack,
  });
  const car = idx === null ? undefined : measured[idx];

  // On an empty road the nearest car ahead can be the one just behind.
  return car?.side === side ? car : null;
}

/** The car as one of a faster class coming up behind the player; null when it is not. */
function fasterBehind(
  car: RoadCar,
  telemetry: TelemetryData,
  dists: readonly number[],
  context: RoadCarsContext,
): FasterCarBehind | null {
  const { gapSeconds } = car;

  if (car.side !== "behind" || gapSeconds === null || gapSeconds > ROAD_FASTER_WINDOW_S) return null;

  if (isOnPitRoad(telemetry, car.carIdx)) return null;

  const own = referenceLap(telemetry, context, context.playerCarIdx);
  const other = referenceLap(telemetry, context, car.carIdx);

  // Reads as not faster when either is unknown.
  if (own === undefined || other === undefined || !(other < own)) return null;

  return {
    ...car,
    gapSeconds,
    classClosingRate: (own - other) / other,
    carsBetween: countBetween(car.carIdx, telemetry, dists, context),
  };
}

/** How many competitors are on the road between the player and a car behind. One in the pit lane is not. */
function countBetween(
  carIdx: number,
  telemetry: TelemetryData,
  dists: readonly number[],
  context: RoadCarsContext,
): number {
  const { playerCarIdx } = context;
  const distBehind = (idx: number): number | null => {
    const own = readLapFraction(dists[playerCarIdx]);
    const other = readLapFraction(dists[idx]);

    return own === null || other === null ? null : (((own - other) % 1) + 1) % 1;
  };
  const reach = distBehind(carIdx);

  return dists.filter((_, idx) => {
    if (idx === playerCarIdx || idx === carIdx || !isTraffic(context, idx)) return false;

    if (surfaceOf(telemetry, idx) === TrkLoc.NotInWorld || isOnPitRoad(telemetry, idx)) return false;

    const behind = distBehind(idx);

    return reach !== null && behind !== null && behind > 0 && behind < reach;
  }).length;
}

/** Whether a car is of the player's class; true when either is unknown, as in a session without classes. */
function isOwnClass(idx: number, telemetry: TelemetryData, { classes, playerCarIdx }: RoadCarsContext): boolean {
  const own = resolveCarClassId(telemetry, classes, playerCarIdx);
  const other = resolveCarClassId(telemetry, classes, idx);

  return own === null || other === null || own === other;
}

/** The reference lap (s) of a car's class; undefined when either is unknown. */
function referenceLap(telemetry: TelemetryData, { classes }: RoadCarsContext, idx: number): number | undefined {
  const classId = resolveCarClassId(telemetry, classes, idx);

  return classId === null ? undefined : classes?.lapTimeByClass[classId];
}
