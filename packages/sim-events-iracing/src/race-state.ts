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
import { driverStanding, type Places } from "@iracedeck/race-model";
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

/** The official result once the driver has finished, a place at a time. */
function resultPlaces({ telemetry, sessionInfo, raceFinish }: RaceReadings): Places | null {
  const result = raceFinishResult(raceFinish, telemetry.SessionNum, sessionInfo);

  return result && { overall: placeOrNull(result.position), class: placeOrNull(result.classPosition) };
}

/** `LapCompleted` is -1 until the driver's first lap of the race. */
function hasBegunRacing(telemetry: TelemetryData): boolean {
  const isBeforeFirstLap = typeof telemetry.LapCompleted === "number" && telemetry.LapCompleted < 0;

  return !isPreGreen(telemetry) && !isBeforeFirstLap;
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

/**
 * What the session info says about the field. Every tick asks for it, and
 * iRacing sends a new session info, as a new object, whenever it changes.
 */
interface Field {
  readonly drivers: Driver[];
  readonly playerCarIdx: number | undefined;
  readonly cars: Places;
  readonly isMultiClass: boolean | null;
  readonly grid: Places | null;
}

const fields = new WeakMap<object, Field>();

function fieldOf(sessionInfo: Record<string, unknown> | null): Field {
  const known = sessionInfo && fields.get(sessionInfo);

  if (known) return known;

  const driverInfo = sessionInfo?.DriverInfo as { Drivers?: Driver[]; DriverCarIdx?: number } | undefined;
  const drivers = Array.isArray(driverInfo?.Drivers) ? driverInfo.Drivers : [];
  const playerCarIdx = driverInfo?.DriverCarIdx;
  const field = {
    drivers,
    playerCarIdx,
    cars: carCounts(drivers, playerCarIdx),
    isMultiClass: resolveIsMultiClass(sessionInfo),
    grid: gridPlaces(sessionInfo),
  };

  if (sessionInfo) fields.set(sessionInfo, field);

  return field;
}

/** What the rating estimate is worked out from. */
interface RatingInput {
  readonly sessionInfo: Record<string, unknown>;
  readonly sessionType: string | undefined;
  readonly liveOrder: readonly number[];
  readonly officialPositions: number[] | undefined;
  readonly carIdxClass: number[] | undefined;
}

let lastRating: { readonly input: RatingInput; readonly change: number | null } | null = null;

function isSameList(a: readonly number[] | undefined, b: readonly number[] | undefined): boolean {
  return a === b || (a?.length === b?.length && a !== undefined && a.every((value, index) => value === b?.[index]));
}

/**
 * The estimated gain or loss of iRating, in whole points. A reader of any value
 * in the group has this read on every tick, so it is worked out again only when
 * a place or the field has changed (#1345).
 */
function ratingChange({ telemetry, sessionInfo, order: liveOrder }: RaceReadings): number | null {
  if (!sessionInfo) return null;

  const input: RatingInput = {
    sessionInfo,
    sessionType: resolveSessionType(sessionInfo, telemetry),
    liveOrder,
    officialPositions: telemetry.CarIdxPosition as number[] | undefined,
    carIdxClass: telemetry.CarIdxClass as number[] | undefined,
  };
  const last = lastRating?.input;

  if (
    !lastRating ||
    last?.sessionInfo !== input.sessionInfo ||
    last.sessionType !== input.sessionType ||
    !isSameList(last.liveOrder, input.liveOrder) ||
    !isSameList(last.officialPositions, input.officialPositions) ||
    !isSameList(last.carIdxClass, input.carIdxClass)
  ) {
    lastRating = { input, change: estimateRatingChange(input) };
  }

  return lastRating.change;
}

function estimateRatingChange({
  sessionInfo,
  sessionType,
  liveOrder,
  officialPositions,
  carIdxClass,
}: RatingInput): number | null {
  const { drivers, playerCarIdx } = fieldOf(sessionInfo);

  if (typeof playerCarIdx !== "number") return null;

  // As if the session ended now (#872): the live order in a race under way, the
  // official standings in qualifying and before the start, the grid before
  // those are filled. A practice has none.
  const order = resolveIRatingEstimateOrder({
    sessionType,
    liveOrder,
    officialPositions,
    qualifyResults: extractQualifyResults(sessionInfo),
    playerCarIdx,
  });

  if (!order) return null;

  const change = estimateIRatingChanges({ drivers, order, carIdxClass }).changes[playerCarIdx];

  // `+ 0` makes the -0 of a small loss a plain 0.
  return change == null ? null : Math.round(change) + 0;
}

export function readRaceState(readings: RaceReadings | null): RaceState {
  if (!readings) return NONE;

  const { telemetry, sessionInfo, order, gaps } = readings;
  const { cars, grid, isMultiClass } = fieldOf(sessionInfo);
  const position = playerPositionInOrder(order, telemetry, sessionInfo);
  const live: Places = {
    overall: placeOrNull(position?.position),
    class: placeOrNull(position?.classPosition),
  };
  const stands = driverStanding({
    isRace: resolveSessionType(sessionInfo, telemetry) === "Race",
    hasBegunRacing: hasBegunRacing(telemetry),
    grid,
    live,
    official: officialPlaces(telemetry),
    result: resultPlaces(readings),
  });

  return {
    positionOverall: live.overall,
    positionClass: live.class,
    standingOverall: stands.overall,
    standingClass: stands.class,
    carsOverall: cars.overall,
    carsClass: cars.class,
    isMultiClass,
    gapAhead: gapToCar(gaps?.ahead),
    gapBehind: gapToCar(gaps?.behind),
    ratingChange: ratingChange(readings),
  };
}
