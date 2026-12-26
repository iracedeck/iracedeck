/**
 * A stopped or crashed car on the road ahead (issue #1978, epic #937; spec
 * `2026-12-22-issue-937-incident-ahead.md`): `incidentAhead.raised`.
 *
 * iRacing reports no crash, so it is worked out from how the cars move, over
 * the speeds the approaching-traffic step measures (`trafficCarSpeedMps`).
 *
 * **A stopped car** is one on the circuit, on or off the track, that has gone
 * slower than {@link INCIDENT_SLOW_MPS} for {@link INCIDENT_CONFIRM_S}. Being
 * off the track alone is not enough: cars run wide every lap. A car whose
 * speed can't be read for a moment (it blinked out of the world, or its
 * measurement started again) keeps its state for {@link INCIDENT_UNREAD_GRACE_S}.
 * A car in the pit lane, the pace car and spectators never count.
 *
 * **An incident** is the stopped cars within {@link INCIDENT_RADIUS_M} of each
 * other. A car stays in its incident until it goes faster than
 * {@link INCIDENT_CLEAR_MPS}, so a car limping round the lap is one incident
 * that moves with it. With no car left it ends after {@link INCIDENT_LINGER_S};
 * a later stop at the same place is then a new one.
 *
 * **In range** is up to {@link INCIDENT_RANGE_M} ahead, or up to
 * {@link INCIDENT_RANGE_CORNERS} corners ahead where the corners are known, and
 * never more than half a lap: from there on the incident is behind.
 *
 * **Published once per incident,** when it is in range. Not while the player
 * is slow too: an incident around the player is used up, since they are in it,
 * and one further on waits until they drive on. A local yellow uses it up as
 * well: the sim is then showing the driver the same thing.
 *
 * **Silent phases** forget everything: a lone session, whose other cars are not
 * on the player's road; before the green and under a full-course caution, when
 * the whole field is slow; and after the race. After the green, slowness counts
 * only from {@link INCIDENT_GETAWAY_S} on, so a standing start is no incident
 * while a stalled car still becomes one. The same wait runs from the first tick
 * there is to go by, after a connect or a replay view: the green may have come
 * just before it, with the grid still standing. A tick whose session type, session
 * state or clock can't be read changes nothing. Replays never reach this diff.
 *
 * All times are `SessionTime`.
 */
import type { IncidentAhead, SimEventName } from "@iracedeck/event-bus";
import {
  Flags,
  hasFlag,
  isPostRace,
  isPreGreen,
  SessionState,
  type TelemetryData,
  TrkLoc,
} from "@iracedeck/iracing-sdk";
import type { ILogger } from "@iracedeck/logger";
import type { CornerMarker } from "@iracedeck/track-data";

import {
  createIncidentAheadState,
  type IncidentAheadState,
  type IncidentScene,
  type TrafficArrivalState,
} from "../state.js";
import { runUnitsDirectly, type UnitRunner } from "../tick-steps.js";
import type { RoadRoster } from "./road-roster.js";
import { isRacingSurface } from "./track-surface.js";
import { isFiniteNumber, normalizeLapPosition, trafficCarSpeedMps } from "./traffic-arrival.js";
import type { EmitFn } from "./types.js";

/** A car slower than this (m/s, 30 km/h) counts as stopped; the slowest hairpins are driven faster. */
export const INCIDENT_SLOW_MPS = 30 / 3.6;

/** A stopped car counts as driving again above this (m/s, 45 km/h). */
export const INCIDENT_CLEAR_MPS = 45 / 3.6;

/** How long (s) a car must be slow before it is an incident: longer than a spin that drives on. */
export const INCIDENT_CONFIRM_S = 2;

/** How long (s) a car must be slow to count towards an incident another car has already confirmed. */
export const INCIDENT_INVOLVED_S = 1;

/** How long (s) a slow car may go unread before it is forgotten: a new speed takes half a second to measure. */
export const INCIDENT_UNREAD_GRACE_S = 1;

/** Stopped cars within this distance (m) of each other are one incident. */
export const INCIDENT_RADIUS_M = 200;

/**
 * How long (s) an incident with no car left is remembered. Longer than a car
 * takes to confirm after a replay view: {@link INCIDENT_GETAWAY_S} and {@link INCIDENT_CONFIRM_S}.
 */
export const INCIDENT_LINGER_S = 10;

/** How far ahead (m) an incident is in range, whatever the corners. */
export const INCIDENT_RANGE_M = 1000;

/** How many corners ahead an incident is in range, however far that is. */
export const INCIDENT_RANGE_CORNERS = 3;

/** How long (s) slowness does not count yet after a green, and after the first tick since a connect or a replay view. */
export const INCIDENT_GETAWAY_S = 5;

/** The events {@link diffIncidentAhead} emits (issue #1499). */
export const INCIDENT_AHEAD_EVENTS = ["incidentAhead.raised"] as const satisfies readonly SimEventName[];

/** What the tick knows besides telemetry, read by the caller. */
export type IncidentAheadContext = {
  /** Whether the session's other cars share the player's road (`isLoneSession`); null = the session type can't be read. */
  othersOnTheRoad: boolean | null;
  /** Whether a full-course caution is out (`cautionPhase`, written by `diffCaution`). */
  underCaution: boolean;
  playerCarIdx: number;
  /** The pace car (`resolvePaceCarIdx`); null = none known. */
  paceCarIdx: number | null;
  roster: RoadRoster;
  trackLengthMeters: number | null;
  /** The track's corners in lap order; null = not known. */
  cornerMarkers: readonly CornerMarker[] | null;
};

/**
 * Follows the stopped cars and publishes `incidentAhead.raised` for each
 * incident that comes into the player's range.
 *
 * @param slice - This diff's own state, written in place
 * @param motion - The approaching-traffic slice, read for the cars' speeds; this tick's step has run
 */
export function diffIncidentAhead(
  slice: IncidentAheadState,
  motion: Readonly<TrafficArrivalState>,
  telemetry: TelemetryData,
  context: IncidentAheadContext,
  emit: EmitFn<(typeof INCIDENT_AHEAD_EVENTS)[number]>,
  logger: ILogger,
  runUnit: UnitRunner = runUnitsDirectly,
): void {
  const now = telemetry.SessionTime;
  const state = telemetry.SessionState;

  if (context.othersOnTheRoad === null || !isFiniteNumber(now)) return;

  if (state === undefined || state === SessionState.Invalid) return;

  if (isPreGreen(telemetry) || context.underCaution) {
    Object.assign(slice, createIncidentAheadState(), { notBefore: now + INCIDENT_GETAWAY_S });

    return;
  }

  if (!context.othersOnTheRoad || isPostRace(telemetry)) {
    Object.assign(slice, createIncidentAheadState());

    return;
  }

  slice.notBefore ??= now + INCIDENT_GETAWAY_S;
  followSlowCars(slice, motion, telemetry, context, now, runUnit);

  const { trackLengthMeters } = context;

  if (trackLengthMeters === null || !(trackLengthMeters > 0)) return;

  followScenes(slice, now, trackLengthMeters);
  publishInRange(slice, telemetry, context, now, trackLengthMeters, emit, logger);
}

/** The step's units emit nothing. */
const noEvents = (): void => undefined;

/** Keeps `slice.slow` to the cars that are slow on the circuit now, or were a moment ago. */
function followSlowCars(
  slice: IncidentAheadState,
  motion: Readonly<TrafficArrivalState>,
  telemetry: TelemetryData,
  { playerCarIdx, paceCarIdx, roster, trackLengthMeters }: IncidentAheadContext,
  now: number,
  runUnit: UnitRunner,
): void {
  const pcts = telemetry.CarIdxLapDistPct as number[] | undefined;
  const surfaces = telemetry.CarIdxTrackSurface as number[] | undefined;

  if (!Array.isArray(pcts) || !Array.isArray(surfaces)) return;

  for (let idx = 0; idx < surfaces.length; idx++) {
    if (idx === playerCarIdx || idx === paceCarIdx || roster.paceCars.has(idx) || roster.spectators.has(idx)) {
      delete slice.slow[idx];
      continue;
    }

    runUnit(noEvents, () => followCar(idx));
  }

  function followCar(idx: number): void {
    const surface = surfaces![idx];
    const car = slice.slow[idx];
    const onCircuit = isRacingSurface(surface);
    const pct = onCircuit ? normalizeLapPosition(pcts![idx]) : null;
    const speed = pct === null ? null : trafficCarSpeedMps(motion, idx, now, trackLengthMeters);

    if (pct === null || speed === null) {
      // In the pit lane, or gone for longer than a blink.
      const inPits = !onCircuit && surface !== TrkLoc.NotInWorld;

      if (car && (inPits || now - car.lastSlowAt > INCIDENT_UNREAD_GRACE_S || now < car.lastSlowAt)) {
        delete slice.slow[idx];
      }

      return;
    }

    const inScene = slice.scenes.some((scene) => scene.cars.includes(idx));

    if (speed >= (inScene ? INCIDENT_CLEAR_MPS : INCIDENT_SLOW_MPS)) {
      delete slice.slow[idx];

      return;
    }

    const since = car === undefined || now < car.since ? now : car.since;

    slice.slow[idx] = { since: Math.max(since, slice.notBefore ?? since), lastSlowAt: now, pct };
  }
}

/** The distance between two places on the lap, the shorter way round. */
function apartMeters(a: number, b: number, trackLengthMeters: number): number {
  const apart = Math.abs(a - b) % 1;

  return Math.min(apart, 1 - apart) * trackLengthMeters;
}

/** How far ahead of one place another is, as a lap fraction in [0, 1). */
function lapFractionAhead(from: number, to: number): number {
  return (((to - from) % 1) + 1) % 1;
}

/** Whether a place is within an incident: near one of its cars, or near where it was when none is left. */
function isAtScene(
  scene: IncidentScene,
  pct: number,
  slow: IncidentAheadState["slow"],
  trackLengthMeters: number,
): boolean {
  const places = scene.cars.length === 0 ? [scene.pct] : scene.cars.map((idx) => slow[idx]!.pct);

  return places.some((place) => apartMeters(place, pct, trackLengthMeters) <= INCIDENT_RADIUS_M);
}

/** Puts every stopped car in an incident, and ends the incidents left empty. */
function followScenes(slice: IncidentAheadState, now: number, trackLengthMeters: number): void {
  for (const scene of slice.scenes) scene.cars = scene.cars.filter((idx) => slice.slow[idx] !== undefined);

  for (const [key, car] of Object.entries(slice.slow)) {
    const idx = Number(key);

    if (car === undefined || now - car.since < INCIDENT_CONFIRM_S) continue;

    if (slice.scenes.some((scene) => scene.cars.includes(idx))) continue;

    const near = slice.scenes.filter((scene) => isAtScene(scene, car.pct, slice.slow, trackLengthMeters));

    if (near.length === 0) {
      slice.scenes.push({ cars: [idx], pct: car.pct, lastActiveAt: now, announced: false, seenOutOfRange: false });
      continue;
    }

    // The car can link two incidents that were apart until now.
    const [scene, ...linked] = near as [IncidentScene, ...IncidentScene[]];

    scene.cars.push(idx, ...linked.flatMap((other) => other.cars));
    scene.announced = near.some((other) => other.announced);
    scene.seenOutOfRange = near.some((other) => other.seenOutOfRange);
    slice.scenes = slice.scenes.filter((other) => !linked.includes(other));
  }

  slice.scenes = slice.scenes.filter((scene) => {
    if (scene.cars.length > 0) {
      scene.pct = slice.slow[scene.cars[0]!]!.pct;
      scene.lastActiveAt = now;
    }

    scene.lastActiveAt ??= now;

    return now >= scene.lastActiveAt && now - scene.lastActiveAt <= INCIDENT_LINGER_S;
  });
}

/** Publishes the incidents that are in range and not yet used up, the nearest first. */
function publishInRange(
  slice: IncidentAheadState,
  telemetry: TelemetryData,
  context: IncidentAheadContext,
  now: number,
  trackLengthMeters: number,
  emit: EmitFn<(typeof INCIDENT_AHEAD_EVENTS)[number]>,
  logger: ILogger,
): void {
  const playerPct = normalizeLapPosition((telemetry.CarIdxLapDistPct as number[] | undefined)?.[context.playerCarIdx]);

  if (playerPct === null || telemetry.IsOnTrack !== true || !isFiniteNumber(telemetry.Speed)) return;

  const playerSlow = telemetry.Speed < INCIDENT_SLOW_MPS;
  const flags = telemetry.SessionFlags;
  const localYellow = hasFlag(flags, Flags.Yellow) || hasFlag(flags, Flags.YellowWaving);
  const raised: IncidentAhead[] = [];

  for (const scene of slice.scenes) {
    if (scene.announced || scene.cars.length === 0) continue;

    if (playerSlow) {
      scene.announced = isAtScene(scene, playerPct, slice.slow, trackLengthMeters);
      continue;
    }

    const ahead = locateAhead(scene, slice.slow, playerPct, context.cornerMarkers, trackLengthMeters);

    if (ahead === null) {
      scene.seenOutOfRange = true;
      continue;
    }

    scene.announced = true;

    if (localYellow) {
      logger.debug(`Left to the local yellow: car ${ahead.carIdx}, ${ahead.distanceMeters} m ahead`);
      continue;
    }

    raised.push({
      ...ahead,
      carCount: countCars(scene, slice.slow, now, trackLengthMeters),
      trigger: scene.seenOutOfRange ? "entered-range" : "crash",
    });
  }

  raised.sort((a, b) => a.distanceMeters - b.distanceMeters);

  for (const data of raised) {
    emit({ event: "incidentAhead.raised", data });
    logger.info("Incident ahead");
    logger.debug(`At ${now.toFixed(1)} s: ${JSON.stringify(data)}`);
  }
}

/** The incident's first car ahead and its place, or null when none of its cars is in range. */
function locateAhead(
  scene: IncidentScene,
  slow: IncidentAheadState["slow"],
  playerPct: number,
  markers: readonly CornerMarker[] | null,
  trackLengthMeters: number,
): Omit<IncidentAhead, "carCount" | "trigger"> | null {
  const [first] = scene.cars
    .map((carIdx) => ({ carIdx, pct: slow[carIdx]!.pct, ahead: lapFractionAhead(playerPct, slow[carIdx]!.pct) }))
    .filter(({ ahead }) => ahead <= 0.5)
    .sort((a, b) => a.ahead - b.ahead);

  if (first === undefined) return null;

  const known = markers !== null && markers.length > 0;
  const distanceMeters = Math.round(first.ahead * trackLengthMeters);
  const cornersAhead = known
    ? markers.filter(({ startPct }) => {
        const start = lapFractionAhead(playerPct, startPct);

        return start > 0 && start <= first.ahead;
      }).length
    : null;

  if (distanceMeters > INCIDENT_RANGE_M && (cornersAhead === null || cornersAhead > INCIDENT_RANGE_CORNERS)) {
    return null;
  }

  return { carIdx: first.carIdx, distanceMeters, cornersAhead, corner: known ? cornerAt(first.pct, markers) : null };
}

/** The corner whose section a place is in: the last one to start at or before it, across the line for the lap's first metres. */
function cornerAt(pct: number, markers: readonly CornerMarker[]): IncidentAhead["corner"] {
  const { name, slug } = markers.reduce((best, marker) =>
    lapFractionAhead(marker.startPct, pct) < lapFractionAhead(best.startPct, pct) ? marker : best,
  );

  return { name, slug };
}

/** The incident's cars, with those beside them that are slow but not confirmed yet: a pile-up stops one by one. */
function countCars(
  scene: IncidentScene,
  slow: IncidentAheadState["slow"],
  now: number,
  trackLengthMeters: number,
): number {
  const joining = Object.entries(slow).filter(
    ([key, car]) =>
      car !== undefined &&
      !scene.cars.includes(Number(key)) &&
      now - car.since >= INCIDENT_INVOLVED_S &&
      isAtScene(scene, car.pct, slow, trackLengthMeters),
  );

  return scene.cars.length + joining.length;
}
