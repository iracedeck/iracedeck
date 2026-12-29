/**
 * The neutral state's `race` group (#2142): where the driver is among the
 * others. The order itself is `race-positions.md`'s; this ranks nothing.
 */
import {
  estimateIRatingChanges,
  extractQualifyResults,
  type IRatingFieldDriver,
  isPreGreen,
  resolveIRatingEstimateOrder,
  type TelemetryData,
} from "@iracedeck/iracing-sdk";
import type { GapToCar, RaceState } from "@iracedeck/sim-contract";

import { numberOrNull } from "./number-or-null.js";
import { resolveSessionType } from "./session-type.js";
import {
  type GapNeighbor,
  playerPositionInOrder,
  raceFinishResult,
  type RaceReadings,
  resolveIsMultiClass,
  resolveStartingGridSlots,
} from "./translator.js";

/** One place among all cars, and one in the driver's class. */
interface Places {
  readonly overall: number | null;
  readonly class: number | null;
}

type Driver = IRatingFieldDriver & { readonly CarClassID?: number };

const NONE: RaceState = {
  positionOverall: null,
  positionClass: null,
  standingOverall: null,
  standingClass: null,
  carsOverall: null,
  carsClass: null,
  isMultiClass: null,
  gapAhead: null,
  gapBehind: null,
  ratingChange: null,
};

/** iRacing's places count from 1, and 0 is one it hasn't got. */
function placeOrNull(place: number | undefined): number | null {
  const value = numberOrNull(place);

  return value !== null && value > 0 ? value : null;
}

/** iRacing's own standings. Updated at the line, and it can lag there. */
function officialPlaces(telemetry: TelemetryData): Places {
  return {
    overall: placeOrNull(telemetry.PlayerCarPosition),
    class: placeOrNull(telemetry.PlayerCarClassPosition),
  };
}

/** The starting grid, from the qualifying results: there as soon as the grid is set, for either kind of start. */
function gridPlaces(sessionInfo: Record<string, unknown> | null): Places | null {
  return (sessionInfo && resolveStartingGridSlots(sessionInfo)) ?? null;
}

/**
 * Where the driver stands, by the phase of the session.
 *
 * Before the driver's first lap the grid stands, through the run from the green
 * flag to the line too: the live order is ranked over the cars that have
 * crossed it, and shuffles until the whole field has (#647). `LapCompleted` is
 * -1 until then. Once the driver has finished, only the official result counts,
 * since a car behind them can still pass them on the cool-down lap (#1278). A
 * place that result can't give yet comes from the official standings, never
 * from the live order.
 */
function standing({ telemetry, sessionInfo, raceFinish }: RaceReadings, live: Places): Places {
  const official = officialPlaces(telemetry);

  if (resolveSessionType(sessionInfo, telemetry) !== "Race") return official;

  const result = raceFinishResult(raceFinish, telemetry.SessionNum, sessionInfo);

  if (result) {
    return {
      overall: placeOrNull(result.position) ?? official.overall,
      class: placeOrNull(result.classPosition) ?? official.class,
    };
  }

  const isBeforeFirstLap = typeof telemetry.LapCompleted === "number" && telemetry.LapCompleted < 0;

  return isPreGreen(telemetry) || isBeforeFirstLap ? (gridPlaces(sessionInfo) ?? official) : live;
}

/** The cars entered, without the pace car and spectators. Telemetry's own list keeps cars that have left. */
function carCounts(drivers: readonly Driver[], playerCarIdx: unknown): Places {
  const entered = drivers.filter((driver) => driver.CarIsPaceCar !== 1 && driver.IsSpectator !== 1);
  const playerClass = drivers.find((driver) => driver.CarIdx === playerCarIdx)?.CarClassID;
  const inClass = playerClass === undefined ? [] : entered.filter((driver) => driver.CarClassID === playerClass);

  return { overall: entered.length || null, class: inClass.length || null };
}

function gapToCar(neighbor: GapNeighbor | null | undefined): GapToCar | null {
  return neighbor ? { seconds: neighbor.gapSeconds, laps: neighbor.lapDelta, trend: neighbor.trend } : null;
}

/** The estimated gain or loss of iRating, in whole points. Read on every tick: the estimate keeps its last answer (#1345). */
function ratingChange(
  { telemetry, sessionInfo, order: liveOrder }: RaceReadings,
  drivers: Driver[],
  playerCarIdx: unknown,
): number | null {
  if (typeof playerCarIdx !== "number") return null;

  // As if the session ended now (#872): the live order in a race under way, the
  // official standings in qualifying and before the start, the grid before
  // those are filled. A practice has none.
  const order = resolveIRatingEstimateOrder({
    sessionType: resolveSessionType(sessionInfo, telemetry),
    liveOrder,
    officialPositions: telemetry.CarIdxPosition as number[] | undefined,
    qualifyResults: extractQualifyResults(sessionInfo),
    playerCarIdx,
  });

  if (!order) return null;

  const { changes } = estimateIRatingChanges({
    drivers,
    order,
    carIdxClass: telemetry.CarIdxClass as number[] | undefined,
  });
  const change = changes[playerCarIdx];

  // `+ 0` makes the -0 of a small loss a plain 0.
  return change == null ? null : Math.round(change) + 0;
}

export function readRaceState(readings: RaceReadings | null): RaceState {
  if (!readings) return NONE;

  const { telemetry, sessionInfo, order, gaps } = readings;
  const driverInfo = sessionInfo?.DriverInfo as { Drivers?: Driver[]; DriverCarIdx?: number } | undefined;
  const drivers = Array.isArray(driverInfo?.Drivers) ? driverInfo.Drivers : [];
  const position = playerPositionInOrder(order, telemetry, sessionInfo);
  const live: Places = {
    overall: placeOrNull(position?.position),
    class: placeOrNull(position?.classPosition),
  };
  const stands = standing(readings, live);
  const cars = carCounts(drivers, driverInfo?.DriverCarIdx);

  return {
    positionOverall: live.overall,
    positionClass: live.class,
    standingOverall: stands.overall,
    standingClass: stands.class,
    carsOverall: cars.overall,
    carsClass: cars.class,
    isMultiClass: resolveIsMultiClass(sessionInfo),
    gapAhead: gapToCar(gaps?.ahead),
    gapBehind: gapToCar(gaps?.behind),
    ratingChange: ratingChange(readings, drivers, driverInfo?.DriverCarIdx),
  };
}
