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
 * measurement started again) keeps its time for {@link INCIDENT_UNREAD_GRACE_S}
 * but takes no part until it is read again. A car on pit road, the pace car and
 * spectators never count; the approach zone does, since at some tracks the
 * racing line runs through it (#1728, `isOnCircuitOrApproach`).
 *
 * **A car leaving the pits** is none either, however slowly it goes: iRacing
 * gives the lane behind pit road the surface of the approach zone, where a car
 * counts as on the circuit once its pit road flag is off. So from pit road on it
 * takes no part while it is in that lane, nor on the track until it has gone
 * faster than {@link INCIDENT_CLEAR_MPS} there, or for
 * {@link INCIDENT_PIT_EXIT_S}, after which a car still slow has stalled. This
 * is followed through the silent phases too ({@link followPitExits}).
 *
 * **An incident** is the stopped cars that are within {@link INCIDENT_RADIUS_M}
 * of each other now, worked out afresh every tick, so cars that drift together
 * become one incident and cars that drift apart stop being one.
 *
 * **In range** is up to {@link INCIDENT_RANGE_M} ahead, or up to
 * {@link INCIDENT_RANGE_CORNERS} corners ahead where the corners are known, and
 * never more than half a lap: from there on the incident is behind.
 *
 * **Published once.** What was published is remembered twice, because a car can
 * move and a place cannot:
 * - *Per car* (`used`), until it goes faster than {@link INCIDENT_CLEAR_MPS} or
 *   is on pit road, so a car limping round the lap is one call however far it goes.
 * - *Per place* (`places`), while a used car is still there and for
 *   {@link INCIDENT_LINGER_S} after, so a car stopping there joins the incident
 *   already called. A crash next to a limping car somewhere else is a new one.
 *
 * Both are also taken when nothing is published: an incident around the player
 * while they are slow themselves, since they are in it; one in range under a
 * local yellow, since the sim is then showing the driver the same thing; and
 * one the player reaches within {@link INCIDENT_AHEAD_MIN_SECONDS}, since the
 * line would end beside it. One further on waits until the player drives, and
 * everything waits while the player is in the pit lane.
 *
 * **One call per corner** (issue #1979). A corner's section can hold two
 * incidents further apart than the radius, and the driver would hear the same
 * words twice. So a call takes in every other stopped car ahead in its corner,
 * in range or not yet, and one that stops there within
 * {@link INCIDENT_SAME_CORNER_S} of it. A later one is news again, by the same
 * car too: a driver who crashes twice is called twice.
 *
 * **Silent phases** forget everything: a lone session, whose other cars are not
 * on the player's road; before the green and under a full-course caution, when
 * the whole field is slow; and once the player has finished. A tick whose
 * session type, session state or clock can't be read changes nothing.
 *
 * **The way to the flag** (issue #2114). The session turns chequered for the
 * whole field at the leader's finish, and the player races on to their own, so
 * incidents are still called. Only those before the line: the player's race
 * ends there, and the cars that finished before them slow down and park just
 * beyond it. The crossing is also read here from the player's place on the
 * lap ({@link followFinish}): the lap count can step a tick later, and the
 * caller loses a finish made during a replay view. A connect under the flag
 * can't tell whether the player has finished, and stays silent.
 *
 * **The wait.** For {@link INCIDENT_GETAWAY_S} after a green slowness does not
 * count, so a standing start is no incident while a stalled car still becomes
 * one. The same wait follows a connect and every gap in the ticks (a replay
 * view, which never reaches this diff, or the garage): the green may have come
 * in the gap, with the grid still standing. A gap up to {@link INCIDENT_GAP_KEEP_S}
 * keeps what was published, a longer one forgets it, and a clock that ran
 * backwards (the session restarted in place) starts everything again.
 *
 * **Measured** over three recorded AI races of 30 cars, about 35 minutes of
 * racing (2026-12-26), each car taken in turn as the player: four incidents,
 * all of them cars that had left the track, and no corner taken slower than
 * 30 km/h for two seconds. The index is a car's own, so its `CarIdxOnPitRoad`
 * must be too: captures from before #1930 carry other cars' flags, and there a
 * pit stop reads as an incident.
 *
 * All times are `SessionTime`.
 */
import { INCIDENT_AHEAD_MIN_SECONDS, type IncidentAhead, type SimEventName } from "@iracedeck/event-bus";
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
  type IncidentSlowCar,
  type TrafficArrivalState,
} from "../state.js";
import { runUnitsDirectly, type UnitRunner } from "../tick-steps.js";
import type { RoadRoster } from "./road-roster.js";
import { isOnCircuitOrApproach, isPitLaneSurface, isRacingSurface } from "./track-surface.js";
import { isFiniteNumber, readLapPosition, trafficCarSpeedMps } from "./traffic-arrival.js";
import type { EmitFn } from "./types.js";

/** A car slower than this (m/s, 30 km/h) counts as stopped; the slowest hairpins are driven faster. */
export const INCIDENT_SLOW_MPS = 30 / 3.6;

/** A car whose incident is used up counts as driving again above this (m/s, 45 km/h). */
export const INCIDENT_CLEAR_MPS = 45 / 3.6;

/** How long (s) a car must be slow before it is an incident: longer than a spin that drives on. */
export const INCIDENT_CONFIRM_S = 2;

/** How long (s) a car must be slow to count towards an incident another car has already confirmed. */
export const INCIDENT_INVOLVED_S = 1;

/** How long (s) a slow car may go unread before it is forgotten: a new speed takes half a second to measure. */
export const INCIDENT_UNREAD_GRACE_S = 1;

/** Stopped cars within this distance (m) of each other are one incident. */
export const INCIDENT_RADIUS_M = 200;

/** How long (s) a place is remembered once no used car is left there. Longer than a car takes to be confirmed after a gap. */
export const INCIDENT_LINGER_S = 10;

/** How long (s) after a call another incident in the same corner is still part of it. */
export const INCIDENT_SAME_CORNER_S = 10;

/** The longest gap (s) in the ticks that keeps what was published; after a longer one the road is taken as new. */
export const INCIDENT_GAP_KEEP_S = 60;

/** How far ahead (m) an incident is in range, whatever the corners. */
export const INCIDENT_RANGE_M = 1000;

/** How many corners ahead an incident is in range, however far that is. */
export const INCIDENT_RANGE_CORNERS = 3;

/** How long (s) slowness does not count yet after a green, a connect or a gap in the ticks. */
export const INCIDENT_GETAWAY_S = 5;

/** How long (s) a car that came onto the track from the pits may take to get going before its slowness counts. */
export const INCIDENT_PIT_EXIT_S = 20;

/** How long (s) after joining the track a car's speed still says how it drove before: a speed can be that old. */
const INCIDENT_JOIN_SPEED_S = 1;

/** The events {@link diffIncidentAhead} emits (issue #1499). */
export const INCIDENT_AHEAD_EVENTS = ["incidentAhead.raised"] as const satisfies readonly SimEventName[];

/** What the tick knows besides telemetry, read by the caller. */
export type IncidentAheadContext = {
  /** Whether the session's other cars share the player's road (`isLoneSession`); null = the session type can't be read. */
  othersOnTheRoad: boolean | null;
  /** Whether a full-course caution is out (`cautionPhase`, written by `diffCaution`). */
  underCaution: boolean;
  /** Whether the session is over for the player: in a race from their own finish on, not the leader's. */
  finished: boolean;
  playerCarIdx: number;
  /** Whether the player is in the pit lane (`playerInPitLane`). */
  playerInPits: boolean;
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

  const over = followFinish(slice, telemetry, context, now);

  const gap = slice.lastTickAt === null ? 0 : now - slice.lastTickAt;

  // Who left the pits before a long gap has driven since. Before the silent phases, which take up the clock again.
  if (gap < 0 || gap > INCIDENT_GAP_KEEP_S) slice.leavingPits = {};

  followPitExits(slice, motion, telemetry, context.trackLengthMeters, now, runUnit);

  // The flags beside the phase: on a tick whose caution step failed, the phase is the last tick's.
  const caution =
    hasFlag(telemetry.SessionFlags, Flags.Caution) || hasFlag(telemetry.SessionFlags, Flags.CautionWaving);

  if (isPreGreen(telemetry) || context.underCaution || caution) {
    forget(slice);
    slice.notBefore = now + INCIDENT_GETAWAY_S;
    slice.lastTickAt = now;

    return;
  }

  if (!context.othersOnTheRoad || over) {
    forget(slice);

    return;
  }

  bridgeGap(slice, now);
  followSlowCars(slice, motion, telemetry, context, now, runUnit);

  const { trackLengthMeters } = context;

  if (trackLengthMeters === null || !(trackLengthMeters > 0)) return;

  followPlaces(slice, now, trackLengthMeters);

  const incidents = groupIncidents(slice, now, trackLengthMeters);

  publishInRange(slice, incidents, telemetry, context, now, trackLengthMeters, emit, logger);
}

/** Forgets everything but the player's finish and the cars leaving the pits. */
function forget(slice: IncidentAheadState): void {
  Object.assign(slice, createIncidentAheadState(), { finish: slice.finish, leavingPits: slice.leavingPits });
}

/**
 * Whether the session is over for the player: the caller says so, or they have
 * crossed the line since the session turned chequered. Stays true until the
 * session is no longer chequered.
 *
 * From tick to tick a crossing is the lap fraction falling from the lap's end
 * to its start; one on the tick the flag came out predates it, and a car put
 * in the pits has not crossed. Over a gap only the lap count tells: unchanged,
 * the player has not finished; otherwise they may have, and it counts as over.
 */
function followFinish(
  slice: IncidentAheadState,
  telemetry: TelemetryData,
  { finished, playerCarIdx, playerInPits }: IncidentAheadContext,
  now: number,
): boolean {
  const last = slice.finish;
  const chequered = isPostRace(telemetry);
  const pct = readLapPosition((telemetry.CarIdxLapDistPct as number[] | undefined)?.[playerCarIdx]);
  const lap = isFiniteNumber(telemetry.LapCompleted) ? telemetry.LapCompleted : null;
  const isGap = last.at === null || now < last.at || now - last.at > INCIDENT_UNREAD_GRACE_S;
  const crossed = isGap
    ? lap === null || lap !== last.lap
    : last.chequered && !playerInPits && pct !== null && last.playerPct !== null && last.playerPct - pct > 0.5;
  const over = finished || (chequered && (last.over || crossed));

  slice.finish = { over, chequered, playerPct: pct, lap, at: now };

  return over;
}

/** Takes up again after a connect or a gap in the ticks (module header, "The wait"). */
function bridgeGap(slice: IncidentAheadState, now: number): void {
  const gap = slice.lastTickAt === null ? null : now - slice.lastTickAt;

  if (gap === null || gap < 0 || gap > INCIDENT_GAP_KEEP_S) forget(slice);

  if (gap === null || gap < 0 || gap > INCIDENT_UNREAD_GRACE_S) {
    slice.slow = {};
    slice.notBefore = now + INCIDENT_GETAWAY_S;

    // A place holds on only if a used car is read there again before the wait is over.
    for (const place of slice.places) place.lastActiveAt = now - INCIDENT_LINGER_S + INCIDENT_GETAWAY_S;
  }

  slice.lastTickAt = now;
}

/** The step's units emit nothing. */
const noEvents = (): void => undefined;

/** Keeps `slice.leavingPits` to the cars on pit road and those that have not got going since (module header). */
function followPitExits(
  slice: IncidentAheadState,
  motion: Readonly<TrafficArrivalState>,
  telemetry: TelemetryData,
  trackLengthMeters: number | null,
  now: number,
  runUnit: UnitRunner,
): void {
  const surfaces = telemetry.CarIdxTrackSurface as number[] | undefined;
  const onPitRoad = telemetry.CarIdxOnPitRoad as boolean[] | undefined;

  if (!Array.isArray(surfaces)) return;

  for (let idx = 0; idx < surfaces.length; idx++) runUnit(noEvents, () => followCar(idx));

  function followCar(idx: number): void {
    if (onPitRoad?.[idx] === true) {
      slice.leavingPits[idx] = { joinedAt: null };

      return;
    }

    const car = slice.leavingPits[idx];

    if (car === undefined) return;

    // In the lane behind pit road still, or back in it after its edge read as the track.
    if (isPitLaneSurface(surfaces![idx])) car.joinedAt = null;
    // Never in the future: the session may restart in place while nothing else here follows the clock.
    else if (isRacingSurface(surfaces![idx])) car.joinedAt = Math.min(car.joinedAt ?? now, now);

    if (car.joinedAt === null) return;

    const onTrackFor = now - car.joinedAt;
    const speed = onTrackFor > INCIDENT_JOIN_SPEED_S ? trafficCarSpeedMps(motion, idx, now, trackLengthMeters) : null;

    if ((speed !== null && speed >= INCIDENT_CLEAR_MPS) || onTrackFor > INCIDENT_PIT_EXIT_S) {
      delete slice.leavingPits[idx];
    }
  }
}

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
  const onPitRoad = telemetry.CarIdxOnPitRoad as boolean[] | undefined;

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
    // The flag decides over any surface: a car on pit road is no incident, out of the world or not.
    const inPits = onPitRoad?.[idx] === true;
    const onCircuit = !inPits && isOnCircuitOrApproach(surface, onPitRoad?.[idx]);

    const isLeavingPits = slice.leavingPits[idx] !== undefined;

    if (inPits || isLeavingPits || (!onCircuit && surface !== TrkLoc.NotInWorld)) {
      driveOn(slice, idx);

      return;
    }

    const pct = onCircuit ? readLapPosition(pcts![idx]) : null;
    const speed = pct === null ? null : trafficCarSpeedMps(motion, idx, now, trackLengthMeters);

    if (pct === null || speed === null) {
      const car = slice.slow[idx];

      // Gone for longer than a blink. What was published of it stays published.
      if (car && now - car.lastSlowAt > INCIDENT_UNREAD_GRACE_S) delete slice.slow[idx];

      return;
    }

    if (speed >= INCIDENT_CLEAR_MPS) {
      driveOn(slice, idx);

      return;
    }

    if (slice.used[idx] !== undefined && hasMovedOn(slice.used[idx], pct, now, trackLengthMeters)) driveOn(slice, idx);

    if (slice.used[idx] !== undefined) {
      slice.used[idx] = { pct, at: now };
    } else if (speed >= INCIDENT_SLOW_MPS) {
      delete slice.slow[idx];

      return;
    }

    // Read only now: a car that has moved on starts again.
    const car = slice.slow[idx];
    const waiting = now < (slice.notBefore ?? now);

    slice.slow[idx] = {
      since: Math.max(car?.since ?? now, slice.notBefore ?? now),
      lastSlowAt: now,
      pct,
      seenOutOfRange: waiting || (car?.seenOutOfRange ?? false),
    };
  }
}

/** Forgets a car that is driving again or in the pits: its next stop is a new one. */
function driveOn(slice: IncidentAheadState, idx: number): void {
  delete slice.slow[idx];
  delete slice.used[idx];
}

/** Whether a used car is too far from where it was last read to have limped there: it drove while nobody was looking. */
function hasMovedOn(
  last: { pct: number; at: number },
  pct: number,
  now: number,
  trackLengthMeters: number | null,
): boolean {
  if (trackLengthMeters === null) return false;

  return apartMeters(last.pct, pct, trackLengthMeters) > INCIDENT_CLEAR_MPS * (now - last.at) + INCIDENT_RADIUS_M;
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

/** Keeps the places where a used car is read this tick, and forgets the others in time. */
function followPlaces(slice: IncidentAheadState, now: number, trackLengthMeters: number): void {
  const usedCars = Object.keys(slice.used)
    .map((idx) => slice.slow[Number(idx)])
    .filter((car) => car?.lastSlowAt === now) as IncidentSlowCar[];

  slice.places = slice.places.filter((place) => {
    if (usedCars.some((car) => apartMeters(car.pct, place.pct, trackLengthMeters) <= INCIDENT_RADIUS_M)) {
      place.lastActiveAt = now;
    }

    return now - place.lastActiveAt <= INCIDENT_LINGER_S;
  });
}

/** A stopped car, as one tick sees it. */
type StoppedCar = IncidentSlowCar & { carIdx: number };

/** The stopped cars read this tick, in groups whose cars are each close to another one of the group. */
function groupIncidents(slice: IncidentAheadState, now: number, trackLengthMeters: number): StoppedCar[][] {
  const incidents: StoppedCar[][] = [];

  for (const [key, car] of Object.entries(slice.slow)) {
    // Slow for a second is enough to be part of an incident: a pile-up stops one by one.
    if (car === undefined || car.lastSlowAt !== now || now - car.since < INCIDENT_INVOLVED_S) continue;

    const joined = incidents.filter((cars) =>
      cars.some((other) => apartMeters(other.pct, car.pct, trackLengthMeters) <= INCIDENT_RADIUS_M),
    );

    for (const cars of joined) incidents.splice(incidents.indexOf(cars), 1);

    incidents.push([...joined.flat(), { ...car, carIdx: Number(key) }]);
  }

  return incidents;
}

/** Marks an incident as published, or as one that is not to be. */
function useUp(slice: IncidentAheadState, cars: readonly StoppedCar[], now: number): void {
  for (const { carIdx, pct } of cars) {
    slice.used[carIdx] = { pct, at: now };
    slice.places.push({ pct, lastActiveAt: now });
  }
}

/** Publishes the incidents that are in range and not yet used up, the nearest first. */
function publishInRange(
  slice: IncidentAheadState,
  allIncidents: readonly StoppedCar[][],
  telemetry: TelemetryData,
  context: IncidentAheadContext,
  now: number,
  trackLengthMeters: number,
  emit: EmitFn<(typeof INCIDENT_AHEAD_EVENTS)[number]>,
  logger: ILogger,
): void {
  const playerPct = readLapPosition((telemetry.CarIdxLapDistPct as number[] | undefined)?.[context.playerCarIdx]);

  if (playerPct === null || telemetry.IsOnTrack !== true || !isFiniteNumber(telemetry.Speed)) return;

  // Chequered and not finished: the player's race ends at the line (module header, "The way to the flag").
  const incidents = isPostRace(telemetry) ? beforeTheLine(allIncidents, playerPct) : allIncidents;
  const playerSlow = telemetry.Speed < INCIDENT_SLOW_MPS;
  const flags = telemetry.SessionFlags;
  const localYellow = hasFlag(flags, Flags.Yellow) || hasFlag(flags, Flags.YellowWaving);
  const near = (a: number, b: number): boolean => apartMeters(a, b, trackLengthMeters) <= INCIDENT_RADIUS_M;
  const locate = (cars: readonly PlacedCar[]): PlaceAhead | null => {
    const place = context.playerInPits ? null : locateAhead(cars, playerPct, context.cornerMarkers, trackLengthMeters);

    return place !== null && isInRange(place) ? place : null;
  };
  const candidates: Array<{ cars: readonly StoppedCar[]; fresh: readonly StoppedCar[]; ahead: PlaceAhead }> = [];

  slice.calledCorners = slice.calledCorners.filter(({ at }) => now - at <= INCIDENT_SAME_CORNER_S);

  // From the first slow reading on, not only once confirmed: the player may come into range meanwhile.
  for (const [key, car] of Object.entries(slice.slow)) {
    if (car?.lastSlowAt === now && locate([{ carIdx: Number(key), pct: car.pct }]) === null) car.seenOutOfRange = true;
  }

  for (const cars of incidents) {
    const fresh = cars.filter(({ carIdx }) => slice.used[carIdx] === undefined);

    if (fresh.length === 0) continue;

    // The incident called there has grown.
    if (fresh.some((car) => slice.places.some((place) => near(place.pct, car.pct)))) {
      useUp(slice, fresh, now);
      continue;
    }

    if (!fresh.some(({ since }) => now - since >= INCIDENT_CONFIRM_S)) continue;

    const ahead = locate(fresh);

    // Before the player's own standing still: the yellow is theirs whether or not they drive.
    if (ahead !== null && localYellow) {
      useUp(slice, fresh, now);
      logger.debug(`Left to the local yellow: car ${ahead.carIdx}, ${ahead.distanceMeters} m ahead`);
      continue;
    }

    if (playerSlow && !context.playerInPits) {
      if (cars.some((car) => near(car.pct, playerPct))) useUp(slice, fresh, now);

      continue;
    }

    if (ahead === null) continue;

    if (ahead.distanceMeters < telemetry.Speed * INCIDENT_AHEAD_MIN_SECONDS) {
      useUp(slice, fresh, now);
      logger.debug(`Too close to call: car ${ahead.carIdx}, ${ahead.distanceMeters} m ahead`);
      continue;
    }

    if (slice.calledCorners.some(({ startPct }) => startPct === ahead.corner?.startPct)) {
      useUp(slice, fresh, now);
      logger.debug(`Part of the call just made for its corner: car ${ahead.carIdx}`);
      continue;
    }

    candidates.push({ cars, fresh, ahead });
  }

  candidates.sort((a, b) => a.ahead.distanceMeters - b.ahead.distanceMeters);

  for (const { cars, fresh, ahead } of candidates) {
    // Taken in by a nearer one in the same corner.
    if (fresh.every(({ carIdx }) => slice.used[carIdx] !== undefined)) continue;

    const others = alsoInCorner(slice, incidents, cars, ahead, context.cornerMarkers, playerPct);

    useUp(slice, [...fresh, ...others], now);

    if (ahead.corner !== null) slice.calledCorners.push({ startPct: ahead.corner.startPct, at: now });

    const data: IncidentAhead = {
      ...ahead,
      carCount: cars.length + others.length,
      trigger: slice.slow[ahead.carIdx]!.seenOutOfRange ? "entered-range" : "crash",
    };

    emit({ event: "incidentAhead.raised", data });
    logger.info("Incident ahead");

    // Where the car was, which tells a car by the pits from one on the road.
    const { pct } = slice.slow[ahead.carIdx]!;
    const surface = (telemetry.CarIdxTrackSurface as number[])[ahead.carIdx];

    logger.debug(`At ${now.toFixed(1)} s, lap fraction ${pct.toFixed(4)}, surface ${surface}: ${JSON.stringify(data)}`);
  }
}

/** The stopped cars between the player and the start/finish line, in their incidents. */
function beforeTheLine(incidents: readonly StoppedCar[][], playerPct: number): StoppedCar[][] {
  return incidents.map((cars) => cars.filter(({ pct }) => pct >= playerPct)).filter((cars) => cars.length > 0);
}

/** A car and where it is on the lap. */
type PlacedCar = { carIdx: number; pct: number };

/** The car of an incident the player reaches first, and where it is. */
type PlaceAhead = Omit<IncidentAhead, "carCount" | "trigger">;

/** Whether a place ahead is near enough to call (module header, "In range"). */
function isInRange({ distanceMeters, cornersAhead }: PlaceAhead): boolean {
  return distanceMeters <= INCIDENT_RANGE_M || (cornersAhead !== null && cornersAhead <= INCIDENT_RANGE_CORNERS);
}

/**
 * The unpublished cars of the other incidents that reach into the corner of
 * the one at `ahead`, beyond it. Such an incident is taken whole, a car of it
 * past the corner's end included, so no part of it is left to be called again.
 */
function alsoInCorner(
  slice: IncidentAheadState,
  incidents: readonly StoppedCar[][],
  cars: readonly StoppedCar[],
  { carIdx, corner }: PlaceAhead,
  markers: readonly CornerMarker[] | null,
  playerPct: number,
): StoppedCar[] {
  if (corner === null || markers === null) return [];

  const first = cars.find((car) => car.carIdx === carIdx)!;
  const reach = lapFractionAhead(playerPct, first.pct);

  const isInCorner = ({ pct }: StoppedCar): boolean => {
    const ahead = lapFractionAhead(playerPct, pct);

    return ahead > reach && ahead <= 0.5 && cornerAt(pct, markers)?.startPct === corner.startPct;
  };

  return incidents
    .filter((other) => other !== cars)
    .map((other) => other.filter((car) => slice.used[car.carIdx] === undefined))
    .filter((unpublished) => unpublished.some(isInCorner))
    .flat();
}

/** The first of an incident's new cars ahead and its place, or null when all of its cars are behind. */
function locateAhead(
  cars: readonly PlacedCar[],
  playerPct: number,
  markers: readonly CornerMarker[] | null,
  trackLengthMeters: number,
): PlaceAhead | null {
  const [first] = cars
    .map(({ carIdx, pct }) => ({ carIdx, pct, ahead: lapFractionAhead(playerPct, pct) }))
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

  return { carIdx: first.carIdx, distanceMeters, cornersAhead, corner: known ? cornerAt(first.pct, markers) : null };
}

/** The corner whose section a place is in: the last one to start at or before it, across the line for the lap's first metres. */
function cornerAt(pct: number, markers: readonly CornerMarker[]): IncidentAhead["corner"] {
  const { name, slug, startPct } = markers.reduce((best, marker) =>
    lapFractionAhead(marker.startPct, pct) < lapFractionAhead(best.startPct, pct) ? marker : best,
  );

  return { name, slug, startPct };
}
