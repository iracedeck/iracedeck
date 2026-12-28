/**
 * The cars around the player on the road (issue #1981, epic #1973), read from
 * iRacing for `@iracedeck/race-model`'s `stepRoadCars`, which measures them
 * (#2108): the gap, the trend and the approach of every car.
 *
 * **It records nothing.** The traces are the caller's ({@link RoadTraces}): the
 * race's (`stepCarProgress`) or, outside a race, the track-order gaps' store.
 * That store forgets a car on every pit approach reading, so outside a race a
 * racing line that clips the approach (#1728) blanks the gaps read on that
 * car's trace until it is long enough again.
 *
 * Publishes nothing.
 */
import { readLapFraction, type TelemetryData, TrkLoc } from "@iracedeck/iracing-sdk";
import {
  type ReadonlyProgressTrace,
  type RoadCarReading,
  type RoadCarsState,
  stepRoadCars as stepRoadCarsModel,
} from "@iracedeck/race-model";

import { runUnitsDirectly, type UnitRunner } from "../tick-steps.js";
import type { RoadRoster } from "./road-roster.js";
import { isPitLaneSurface } from "./track-surface.js";
import { resolveCarClassId, type TrafficClassInfo } from "./traffic-arrival.js";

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
  // First, so that a throw below leaves no answer rather than the last tick's.
  slice.live = null;

  const dists = telemetry.CarIdxLapDistPct as number[] | undefined;

  if (traces === null || !Array.isArray(dists)) {
    stepRoadCarsModel(slice, null);

    return;
  }

  const { playerCarIdx, playerInPitLane, trackLengthMeters, nextApproachId } = context;
  const cars: (RoadCarReading | undefined)[] = [];

  dists.forEach((dist, idx) => {
    if (idx === playerCarIdx) cars[idx] = readCar(dist, traces, telemetry, context, idx);
    else if (isTraffic(context, idx)) {
      // A car whose reading throws is still there: no car further away stands in for it.
      cars[idx] = { ...UNREAD_CAR, lapReading: readPlace(dist, telemetry, idx) };
      runUnit(noEvents, () => {
        cars[idx] = readCar(dist, traces, telemetry, context, idx);
      });
    }
  });

  stepRoadCarsModel(
    slice,
    {
      sessionTime: traces.sessionTime,
      cars,
      playerCarIdx,
      playerInPitLane,
      playerOutOfCar: telemetry.IsOnTrack === false,
      trackLengthMeters,
      nextApproachId,
    },
    (measure) => runUnit(noEvents, measure),
  );
}

/** What is known of a car when nothing but its place was read. */
const UNREAD_CAR: Omit<RoadCarReading, "lapReading"> = {
  progress: null,
  trace: undefined,
  onRacingSurface: null,
  onPitRoad: false,
  classId: null,
  classLapSeconds: null,
  driverId: null,
};

/** The step's units emit nothing. */
const noEvents = (): void => undefined;

/** Whether a car index is a competitor: not the pace car, by either of the sim's two ways to name it, nor a spectator. */
function isTraffic({ paceCarIdx, roster }: RoadCarsContext, idx: number): boolean {
  return idx !== paceCarIdx && !roster.paceCars.has(idx) && !roster.spectators.has(idx);
}

const surfaceOf = (telemetry: TelemetryData, idx: number): number | undefined =>
  (telemetry.CarIdxTrackSurface as number[] | undefined)?.[idx];

/** A car's lap-distance reading; null when it is not in the world. */
function readPlace(dist: number, telemetry: TelemetryData, idx: number): number | null {
  return surfaceOf(telemetry, idx) === TrkLoc.NotInWorld ? null : readLapFraction(dist);
}

function readCar(
  dist: number,
  traces: RoadTraces,
  telemetry: TelemetryData,
  { classes, roster }: RoadCarsContext,
  idx: number,
): RoadCarReading {
  const surface = surfaceOf(telemetry, idx);
  const onPitRoad = (telemetry.CarIdxOnPitRoad as boolean[] | undefined)?.[idx];
  const classId = resolveCarClassId(telemetry, classes, idx);

  return {
    lapReading: readPlace(dist, telemetry, idx),
    progress: traces.progress[idx] ?? null,
    trace: traces.traces[idx],
    onRacingSurface: surface === undefined ? null : surface === TrkLoc.OnTrack,
    // The road before the pit entry line reads `AproachingPits` too, and at some
    // tracks the racing line clips it (#1728), so that surface decides only when
    // the sim gives no flag.
    onPitRoad: surface === TrkLoc.InPitStall || (onPitRoad ?? isPitLaneSurface(surface)),
    classId,
    classLapSeconds: classId === null ? null : (classes?.lapTimeByClass[classId] ?? null),
    driverId: roster.userIds.get(idx) ?? null,
  };
}
