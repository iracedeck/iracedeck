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
 *
 * **Pit road is not the road.** The race's traces run on through the pit lane,
 * where a car that stood in its box for thirty seconds would read as thirty
 * seconds ahead of the car right behind it. So a car's trace counts only from
 * where it last left pit road, and a gap that would need the part before it is
 * unknown until the car behind has passed the pit exit.
 *
 * **An approach** ends when the car has been more than
 * {@link ROAD_APPROACH_RELEASE_S} away, when either car has been off the road
 * (out of the world, or anywhere the caller keeps no trace) longer than
 * {@link ROAD_ABSENCE_GRACE_S}, or when someone else drives it. It is followed
 * for every car, also while the player is in the pits, so a pit stop ends the
 * approaches it should. Whether a call was made in it is the caller's to
 * remember.
 *
 * Publishes nothing.
 */
import {
  findNearestCarOnTrack,
  readLapFraction,
  type ReadonlyProgressTrace,
  type TelemetryData,
  TrkLoc,
} from "@iracedeck/iracing-sdk";

import { createRoadCarMemory, type RoadCar, type RoadCarMemory, type RoadCarsState } from "../state.js";
import { runUnitsDirectly, type UnitRunner } from "../tick-steps.js";
import {
  classifyTrendChain,
  GAP_CHECKPOINT_STEP,
  GAP_ETA_LEADER_CRAWL_MPS,
  GAP_STABLE_TICKS_FOR_CALLOUTS,
  type PairGapReading,
  readRoadGap,
  resetTrendChain,
  updateTrendChain,
} from "./gaps.js";
import type { RoadRoster } from "./road-roster.js";
import { isPitLaneSurface } from "./track-surface.js";
import { resolveCarClassId, type TrafficClassInfo } from "./traffic-arrival.js";

/** How far away (s) a car must have been for its next arrival to be a new approach (#1199, Niklas's value). */
export const ROAD_APPROACH_RELEASE_S = 10;

/** How far behind (s) a faster-class car is still listed: the widest notice window #1119 offers. */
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
  /** Set on a tick the trends are sampled: the fastest plausible gap rate, s/lap. */
  checkpointMaxRate: number | null;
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
      .filter((car): car is RoadCar => car !== undefined && isFasterBehind(car, telemetry, context))
      .sort((a, b) => a.gapSeconds! - b.gapSeconds! || a.carIdx - b.carIdx),
  };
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

/** Whether a car is off the road altogether: out of the world, or on pit road. */
function isOffRoad(telemetry: TelemetryData, dists: readonly number[], idx: number): boolean {
  return (
    readLapFraction(dists[idx]) === null ||
    surfaceOf(telemetry, idx) === TrkLoc.NotInWorld ||
    isOnPitRoad(telemetry, idx)
  );
}

/** A car's lap position and progress; null when it is not in the world or the caller has no reading for it. */
function placeCar(
  traces: RoadTraces,
  telemetry: TelemetryData,
  dists: readonly number[],
  idx: number,
): { dist: number; progress: number } | null {
  const dist = readLapFraction(dists[idx]);
  const progress = traces.progress[idx];

  if (dist === null || typeof progress !== "number" || surfaceOf(telemetry, idx) === TrkLoc.NotInWorld) return null;

  return { dist, progress };
}

/** The car's memory, created with a new approach on first sight. */
function rememberCar(slice: RoadCarsState, context: RoadCarsContext, idx: number): RoadCarMemory {
  return (slice.cars[idx] ??= createRoadCarMemory(context.nextApproachId()));
}

/** Moves the start of a car's usable trace along while it is on pit road, and back when its progress was rewound. */
function trackPitRoad(car: RoadCarMemory, progress: number, onPitRoad: boolean): void {
  if (onPitRoad || (car.roadFrom !== null && progress < car.roadFrom)) car.roadFrom = progress;
}

/** The player's place on the road, stepping the trends' checkpoint; null when they are not in the world. */
function placePlayer(
  slice: RoadCarsState,
  traces: RoadTraces,
  telemetry: TelemetryData,
  dists: readonly number[],
  context: RoadCarsContext,
): PlayerPlace | null {
  const { playerCarIdx, playerInPitLane } = context;
  const place = playerCarIdx < 0 ? null : placeCar(traces, telemetry, dists, playerCarIdx);

  if (place === null) return null;

  const memory = rememberCar(slice, context, playerCarIdx);

  trackPitRoad(memory, place.progress, isOnPitRoad(telemetry, playerCarIdx));

  const last = slice.lastCheckpoint;
  const step = last === null ? 0 : place.progress - last.progress;
  let checkpointMaxRate: number | null = null;

  // Backwards past a checkpoint, the chains restart by themselves
  // (`updateTrendChain`): this only makes the next sample due.
  if (last === null || step >= GAP_CHECKPOINT_STEP || step < -GAP_CHECKPOINT_STEP) {
    // A gap cannot plausibly change by more than the time that passed: growing
    // it never does, and shrinking faster needs a car at twice the speed. As a
    // rate per lap that is the player's own lap time at this pace, which leaves
    // room for the fast class on a long lap.
    checkpointMaxRate = last !== null && step > 0 ? (traces.sessionTime - last.time) / step : 0;
    slice.lastCheckpoint = { progress: place.progress, time: traces.sessionTime };
  }

  return { ...place, roadFrom: memory.roadFrom, inPitLane: playerInPitLane, checkpointMaxRate };
}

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
    if (car.userId !== null) car.approachId = context.nextApproachId();

    car.userId = userId;
  }

  if (place !== null) trackPitRoad(car, place.progress, isOnPitRoad(telemetry, idx));

  if (place === null || player === null) {
    const offRoad =
      (place === null && isOffRoad(telemetry, dists, idx)) ||
      (player === null && isOffRoad(telemetry, dists, context.playerCarIdx));

    // On the road, only not measured: what is remembered stands.
    if (!offRoad) return undefined;

    car.absentSince ??= traces.sessionTime;

    if (traces.sessionTime - car.absentSince > ROAD_ABSENCE_GRACE_S) {
      endApproach(car, context);
      resetTrendChain(car.trend);
    }

    return undefined;
  }

  car.absentSince = null;

  const forward = (((place.dist - player.dist) % 1) + 1) % 1;
  const side = forward <= 0.5 ? "ahead" : "behind";
  const separation = side === "ahead" ? forward : 1 - forward;
  const self = { trace: traces.traces[context.playerCarIdx], progress: player.progress, roadFrom: player.roadFrom };
  const other = { trace: traces.traces[idx], progress: place.progress, roadFrom: car.roadFrom };
  const leader = side === "ahead" ? other : self;
  const chaser = side === "ahead" ? self : other;
  const reading = readRoadGap(leader, chaser, separation, traces.sessionTime, context.trackLengthMeters);

  // The crossing would be read from before the front car left pit road.
  if (!reading.etaReading && leader.roadFrom !== null && leader.progress - separation < leader.roadFrom) {
    reading.gapSeconds = null;
  }

  followApproach(car, reading.gapSeconds, separation, context);

  return {
    carIdx: idx,
    side,
    gapSeconds: reading.gapSeconds,
    trend: followTrend(car, side, reading, player, player.inPitLane || isPitLaneSurface(surfaceOf(telemetry, idx))),
    approachId: car.approachId,
    leaderCrawling: reading.etaReading,
  };
}

function endApproach(car: RoadCarMemory, context: RoadCarsContext): void {
  if (car.near) car.approachId = context.nextApproachId();

  car.near = false;
  car.farTicks = 0;
}

/**
 * Ends the approach once the gap has read past the release distance for as
 * many ticks in a row as a gap must hold before a call may use it, so one bad
 * reading does not make the car beside the player a new one.
 *
 * Two cars standing still behind each other read an ever growing gap, since
 * the front one passed the other's place long ago. So a pair also has to be
 * as far apart as the release time is at a crawl.
 */
function followApproach(
  car: RoadCarMemory,
  gapSeconds: number | null,
  separationLaps: number,
  context: RoadCarsContext,
): void {
  if (gapSeconds === null) return;

  if (gapSeconds <= ROAD_APPROACH_RELEASE_S) {
    car.near = true;
    car.farTicks = 0;

    return;
  }

  const { trackLengthMeters } = context;
  const standingClose =
    trackLengthMeters !== null &&
    separationLaps * trackLengthMeters < ROAD_APPROACH_RELEASE_S * GAP_ETA_LEADER_CRAWL_MPS;

  car.farTicks = standingClose ? 0 : car.farTicks + 1;

  if (car.farTicks >= GAP_STABLE_TICKS_FOR_CALLOUTS) endApproach(car, context);
}

/** The car's trend, on the race's own chain sampled at the player's progress. */
function followTrend(
  car: RoadCarMemory,
  side: RoadCar["side"],
  reading: PairGapReading,
  player: PlayerPlace,
  offTheRoad: boolean,
): RoadCar["trend"] {
  if (offTheRoad || car.side !== side || reading.etaReading) resetTrendChain(car.trend);

  car.side = side;

  if (offTheRoad) return null;

  // The gap to a crawling car is the time to reach it, so it is closing.
  if (reading.etaReading) return "closing";

  if (player.checkpointMaxRate !== null) {
    if (reading.gapSeconds === null) resetTrendChain(car.trend);
    else updateTrendChain(car.trend, player.progress, reading.gapSeconds, player.checkpointMaxRate);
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

/** Whether a car is of a class with a shorter reference lap than the player's, and coming up behind them. */
function isFasterBehind(car: RoadCar, telemetry: TelemetryData, context: RoadCarsContext): boolean {
  if (car.side !== "behind" || car.gapSeconds === null || car.gapSeconds > ROAD_FASTER_WINDOW_S) return false;

  if (isPitLaneSurface(surfaceOf(telemetry, car.carIdx))) return false;

  const own = referenceLap(telemetry, context, context.playerCarIdx);
  const other = referenceLap(telemetry, context, car.carIdx);

  return own !== undefined && other !== undefined && other < own;
}

/** The reference lap (s) of a car's class; undefined when either is unknown. */
function referenceLap(telemetry: TelemetryData, { classes }: RoadCarsContext, idx: number): number | undefined {
  const classId = resolveCarClassId(telemetry, classes, idx);

  return classId === null ? undefined : classes?.lapTimeByClass[classId];
}
