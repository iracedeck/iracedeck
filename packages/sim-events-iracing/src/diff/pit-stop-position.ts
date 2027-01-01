/**
 * The player's position once it has settled after a visit to pit road in a
 * race (issue #1756): `position.pitVisitSettled`, published once per visit, a
 * stop or a drive-through, {@link PIT_STOP_POSITION_SETTLE_MS} after the car
 * rejoined the circuit, with the positions before the pit lane and now and the
 * places lost, counted car by car. And the hold: from the pit-lane entry to
 * that reading, the visit owns every position change, so the overtake diff is
 * held (decision 6). The names here say "stop" for either kind of visit. The
 * decision record is
 * `docs/superpowers/specs/2026-11-22-issue-1756-pit-stop-losses.md`.
 *
 * **The stop window.** One window at a time, in the `pitStopPosition` slice
 * (`state.ts`), which this diff alone writes, apart from the replay wipe's
 * marks ({@link keepPitStopPositionAcrossReplay}).
 *
 * - **On the racing surface** means the player in the car (`IsOnTrack`),
 *   `PlayerTrackSurface` a circuit surface (`isRacingSurface`) and `OnPitRoad`
 *   false. On every such tick past the green the player's position is recorded:
 *   overall from the canonical order, the class position from its class
 *   projection (`playerLiveStanding`, `diff/standings.ts`), never
 *   `PlayerCarClassPosition` (`race-positions.md`); and the canonical order
 *   itself, by reference (the translator builds a frozen array every tick).
 * - **It opens** in a race past the green (`isPreGreen` false), with the player
 *   in the car, on the first tick the player is in the pit lane
 *   (`playerInPitLane`, `diff/track-surface.ts`) after a tick on the racing
 *   surface (decision 1). The entry position is the last racing tick's,
 *   copied then, so a place lost braking down the approach lane counts as the
 *   stop's. The pit lane begins once the entry is confirmed (#1728,
 *   `diff/pit-approach.ts`): a tick in the approach zone before that neither is
 *   a racing tick nor breaks a run of them, so a racing line that clips the
 *   zone opens nothing, and the entry position is still the one from before it. A tow (`OnTrack → NotInWorld → InPitStall`) and a pit-lane start
 *   never open one: the tick before the pit lane is not on the racing surface.
 *   A car that goes from the racing surface to its box in one tick was placed
 *   there too: the window closes on that same tick (`towed`). The stall visit
 *   (`updateStallVisit`, `diff/stall-visit.ts`), which sees every live tick,
 *   says how it got there (`StallVisit.arrival`): this diff can miss the drive
 *   down the lane (a run of `Invalid` ticks, an order that threw), and a stop
 *   the car drove into is never a tow. One circuit reading from inside the box
 *   continues an open window, and opens none when the car reads in its box
 *   again on the next tick. Followed by the pit lane it reads as an entry,
 *   which no capture shows from a box.
 * - **The entry cars** (decision 5a) are resolved when it opens, from the last
 *   racing tick's order: every car it ranked but the player's, with the side
 *   of the player it was on, its class and its session-info identity
 *   (`DriverInfo.Drivers[]`: `TeamID` when non-zero, else `UserID`, and
 *   `CarNumberRaw`). The pace car and spectators are left out, and a slot the
 *   roster cannot name is kept with no identity (#2027).
 *   This is the one walk of the field per window on the way in; the racing
 *   ticks before it only keep a reference.
 * - **`reachedPitRoad`** latches on any tick of the window, in the car and in
 *   the world, with `OnPitRoad` true or the car in its stall (decision 2). A
 *   stop and a drive-through both latch it, and whether the car stopped decides
 *   nothing.
 * - **The rejoin edge** is the first tick of the window back on the racing
 *   surface (decision 3): the blend line, where the exit lane meets the
 *   circuit, read from the player's own surface, which reads `AproachingPits`
 *   through the exit lane. It needs no stall departure: a drive-through has
 *   none, and `diffPitLane` publishes none when the car leaves its box and pit
 *   road on one tick. A window that never reached pit road (an entry aborted
 *   in the approach lane) closes there with no event (`not-on-pit-road`).
 * - **The reading** is taken on the first tick at least
 *   {@link PIT_STOP_POSITION_SETTLE_MS} after the rejoin edge, on the tick
 *   clock `now` (decision 4), and publishes for a loss, a gain and no change
 *   alike. Then the window closes. When the canonical order does not rank the
 *   player then, or did not on the entry tick, it closes with no event: an
 *   unranked position is not a fact to report.
 * - **The count** (decision 5a) is `comparePitVisitPlaces` in `race-model`,
 *   which this diff hands each entry car's readings at both ends. `placesLost`:
 *   the entry cars behind the player that the order ranks ahead now, minus
 *   those ahead that it ranks behind now. A car counts only with the same
 *   identity in its slot now, ranked now, in the player's class in a
 *   multi-class race and not left out by a replay wipe (below). Beside it go
 *   how many of the cars that were behind it compared and how many it could
 *   not (`carsBehindCounted`, `carsBehindUncounted`, #2027), since a zero is
 *   only sure when none was missed. So the two positions need not differ by exactly `placesLost`: a
 *   car that joins, leaves or is left out moves them without counting.
 * - **A second pit entry** before the reading continues the window: it keeps
 *   the entry position, the entry cars and `reachedPitRoad`, and its rejoin
 *   edge is cleared, so one reading covers the whole visit, ten seconds after the
 *   final rejoin.
 *
 * **Away from the car** (decision 4). On every live tick with the player in
 * the car and the car in the world, an open window records where the car is:
 * on the circuit, in the pit lane or in its stall. A stretch this diff does not
 * see as such ticks (a replay stretch, whose ticks the translator's guard
 * swallows; live ticks with `IsOnTrack` not true; live ticks with
 * `PlayerTrackSurface` `NotInWorld`; any mix of them) is judged by the place
 * recorded last before it began:
 *
 * - **The pit lane or the stall: the window is kept.** Nothing the stretch
 *   shows closes it, latches anything or clears anything, and it holds
 *   throughout: the garage, a replay through a long repair, a reset in the box
 *   and "Drive" all keep it. On the first live tick back in the car and in the
 *   world it goes on from where the car is then: in the stall or the pit lane
 *   it waits for the rejoin, on the circuit that tick is the rejoin edge (a
 *   glance while driving down the exit lane). A stretch that hides all of pit
 *   road, from the approach lane to the circuit, reads like an aborted entry
 *   and closes the window there: a place can be missed, never invented.
 * - **The circuit: the rejoin tail.** The window opens in the pit lane, so
 *   only the rejoin tail leaves from the circuit. Live ticks away from the car
 *   there are a tow or a reset: the first of them closes the window with no
 *   event (`towed`), as does a tick in the box straight from the circuit. A
 *   replay stretch is judged on the first live tick after
 *   it, by where the car is then. Back in the car on the circuit, it was a
 *   glance: the window goes on with its rejoin edge, so the reading is taken
 *   on time, on that very tick when it fell due during the stretch. In the box
 *   or the pit lane, or out of the car or the world, it was a tow or a reset,
 *   and the window closes (`towed`).
 *
 * No time limit closes the window, however long the stop takes; only the
 * rejoin tail is timed.
 *
 * **Across a replay wipe** the translator keeps the slice
 * ({@link keepPitStopPositionAcrossReplay}), and the count leaves out the
 * cars the wipe made unknowable. It recreates the canonical order's memory of
 * its frozen cars (`positionFrozen`, `diff/race-finish.ts`), so a car the
 * order held at a wipe in the window is left out, its rank after it coming
 * from a fresh anchor. And on the first live tick after the stretch, a car
 * the order holds then, a car out of the world and a car in its stall that
 * was last seen on the circuit before the stretch are left out too: the order
 * seeds such a car where it finds it, never where it was, and a tow during
 * the stretch (`OnTrack → NotInWorld → InPitStall`) lands a car in its stall
 * without driving the pit lane. Where each entry car was last seen comes from
 * the pit-place tracker's baseline (`diff/car-pit-place.ts`), recorded by the
 * stretch's first wipe (`entryPlacesBeforeReplay`, `state.ts`); the wipe at
 * its far edge finds the record pending and keeps it, since the tracker was
 * recreated at the first edge and has not stepped since. A car in the pit
 * lane on that tick drove there and is kept, as is a car in its stall last
 * seen in the pit lane or the stall. A car that entered the pits and reached
 * its stall during the stretch reads like a tow and is left out: a place can
 * be missed, never invented. Every other car is ranked by its live lap
 * progress on both ticks.
 *
 * **Closing with no event** (decision 4): a full-course caution (`Caution` or
 * `CautionWaving`, the overtake diff's full-course bits, never the local
 * yellows) on any live tick, away from the car included (a replay stretch's
 * ticks are never seen, so a caution that comes and goes inside one cannot
 * close it); a tow from the rejoin
 * tail; a pre-green tick in the car and in the world (an admin restart: the
 * stop's positions and the grid's are not one race); the session leaving
 * race. A session change and a disconnect recreate the state.
 *
 * **An `Invalid` session state** (telemetry settling after a connect, or a
 * blip; `isPreGreen` counts it) opens nothing and records no position, and it
 * does not close an open window as a pre-green tick would, nor take the
 * reading: a reading due on one waits for the next valid tick, so the
 * published position never comes from a settling order. An open window
 * otherwise runs through it as on any tick. A reading due while session info
 * cannot say whether the race is multi-class (`isMultiClass` `null`) waits
 * the same way, so the payload never names the overall projection for a
 * multi-class race.
 *
 * **The hold** is the return value: true from the opening tick to the closing
 * tick, both included, for every window, whether or not it reached pit road.
 * While it is true the
 * overtake diff resets and returns as it does on pit road, so it seeds again,
 * silently, on the first tick after the window closes.
 *
 * **Nothing is published on a tick the player is in the pit lane**: a window
 * opens only on such a tick, and an open window clears its rejoin edge on one
 * before any reading. That is what lets the line `pitLane.entered` ends
 * (published by `diffPitLane`, earlier in the tick) be triggered by this later
 * stage (`race-engineer-wiring`'s `ends-on-order.test.ts` exemption).
 *
 * **Logging.** One info line when the event is published (`Pit stop position
 * settled`) and one when a window closes without it (`Pit stop window
 * closed`), with the reason and the numbers at debug: a line heard once a stop
 * is explained afterwards only by the production log (#1284).
 *
 * It writes its slice last, after the work that can throw (#1559).
 */
import type { SimEventMap, SimEventName } from "@iracedeck/event-bus";
import { Flags, hasFlag, isPreGreen, SessionState, type TelemetryData, TrkLoc } from "@iracedeck/iracing-sdk";
import { type ILogger, silentLogger } from "@iracedeck/logger";
import { type CarPitPlace, comparePitVisitPlaces, type PitVisitPlaces } from "@iracedeck/race-model";

import {
  type CarPitPlaceState,
  createPitStopPositionState,
  type PitStopCarIdentity,
  type PitStopEntryCar,
  type PitStopPlace,
  type PitStopPositionState,
  resetPitStopPositionForReplay,
} from "../state.js";
import type { StallVisit } from "./stall-visit.js";
import { playerLiveStanding } from "./standings.js";
import { isRacingSurface, playerInPitLane } from "./track-surface.js";
import type { EmitFn } from "./types.js";

/**
 * How long after the rejoin edge the position is read (issue #1756, decision
 * 4): Niklas's ten seconds, measured from the blend line, past the pit-exit
 * traffic calls and the exit readback.
 */
export const PIT_STOP_POSITION_SETTLE_MS = 10_000;

/** The events {@link diffPitStopPosition} emits (issue #1499): its emitter's type, and its row in `TICK_ORDER`. */
export const PIT_STOP_POSITION_EVENTS = ["position.pitVisitSettled"] as const satisfies readonly SimEventName[];

/** Why a window closed without publishing; logged at debug. */
type CloseReason = "not-race" | "pre-green" | "towed" | "caution" | "not-on-pit-road" | "unranked";

/** What the roster says of a slot: who is in it, or that no competitor is. A slot it can't name is absent. */
type RosterEntry = PitStopCarIdentity | typeof NO_COMPETITOR;

/** The pace car or a spectator. */
const NO_COMPETITOR = "no-competitor";

/** A roster field that names something: a finite number, else `null` (`replay-incidents.ts`' rule). */
function readIdentityField(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * What the roster says of each slot, by carIdx (decision 5a): `DriverInfo
 * .Drivers[]` rows found by `CarIdx`, the pace car and spectators as no
 * competitor, as `replay-incidents.ts` reads them. A row names its car with a
 * non-zero `TeamID` (the team car, whoever drives it), else its `UserID`, and
 * in either case its `CarNumberRaw`; a row missing either names nobody, so its
 * slot is absent like one with no row.
 */
function readRoster(sessionInfo: Record<string, unknown> | null): Map<number, RosterEntry> {
  const roster = new Map<number, RosterEntry>();
  const driverInfo = sessionInfo?.DriverInfo as Record<string, unknown> | undefined;
  const drivers = driverInfo?.Drivers;

  if (!Array.isArray(drivers)) return roster;

  for (const row of drivers as Array<Record<string, unknown> | null | undefined>) {
    const carIdx = row?.CarIdx;

    if (typeof carIdx !== "number" || !Number.isInteger(carIdx) || carIdx < 0) continue;

    if (row?.CarIsPaceCar === 1 || row?.IsSpectator === 1) {
      roster.set(carIdx, NO_COMPETITOR);
      continue;
    }

    const teamId = readIdentityField(row?.TeamID);
    const userId = readIdentityField(row?.UserID);
    const carNumberRaw = readIdentityField(row?.CarNumberRaw);

    if (carNumberRaw === null) continue;

    if (teamId !== null && teamId !== 0) {
      roster.set(carIdx, { teamId, userId: null, carNumberRaw });
    } else if (userId !== null) {
      roster.set(carIdx, { teamId: 0, userId, carNumberRaw });
    }
  }

  return roster;
}

/**
 * Whether a slot still holds the entrant the window saw at its entry; `null`
 * when the roster can't name it at either end. A slot with no competitor in it
 * now holds somebody else.
 */
function isSameEntrant(entry: PitStopCarIdentity | null, now: RosterEntry | undefined): boolean | null {
  if (now === NO_COMPETITOR) return false;

  if (entry === null || now === undefined) return null;

  return now.teamId === entry.teamId && now.userId === entry.userId && now.carNumberRaw === entry.carNumberRaw;
}

/** A car's class as the sim gives it, a negative one included; `null` when it gives no number. */
function readClass(carClasses: readonly number[] | undefined, carIdx: number): number | null {
  const value = carClasses?.[carIdx];

  return typeof value === "number" ? value : null;
}

/**
 * The entry cars (decision 5a): every competitor the last racing tick's order
 * ranked but the player's, with the side of the player it was on and its class
 * now. One the roster can't name is kept without an identity (#2027): it can't
 * be compared, and that is worth knowing. None when that order is unknown or
 * did not rank the player.
 */
function resolveEntryCars(
  order: readonly number[] | null,
  playerCarIdx: number,
  carClasses: readonly number[] | undefined,
  sessionInfo: Record<string, unknown> | null,
): PitStopEntryCar[] {
  const playerRank = order !== null && playerCarIdx >= 0 ? (order[playerCarIdx] ?? 0) : 0;

  if (order === null || playerRank <= 0) return [];

  const roster = readRoster(sessionInfo);
  const cars: PitStopEntryCar[] = [];

  for (let carIdx = 0; carIdx < order.length; carIdx++) {
    const rank = order[carIdx] ?? 0;
    const entry = roster.get(carIdx);

    if (carIdx === playerCarIdx || rank <= 0 || entry === NO_COMPETITOR) continue;

    cars.push({ carIdx, ahead: rank < playerRank, class: readClass(carClasses, carIdx), identity: entry ?? null });
  }

  return cars;
}

/** What the visit did to the player's place (decision 5a): the window's entry cars, read again now, for `race-model` to compare. */
function comparePlaces(
  window: PitStopPositionState,
  canonicalPositions: readonly number[],
  carClasses: readonly number[] | undefined,
  sessionInfo: Record<string, unknown> | null,
  playerCarIdx: number,
  isMultiClass: boolean,
): PitVisitPlaces {
  const roster = readRoster(sessionInfo);
  const excluded = new Set(window.excludedCars);

  return comparePitVisitPlaces({
    playerPlace: canonicalPositions[playerCarIdx] ?? 0,
    playerClassBefore: window.entryPlayerClass,
    playerClassNow: readClass(carClasses, playerCarIdx),
    isMultiClass,
    rivals: window.entryCars.map((car) => ({
      wasBehind: !car.ahead,
      classBefore: car.class,
      classNow: readClass(carClasses, car.carIdx),
      placeNow: canonicalPositions[car.carIdx] ?? 0,
      sameEntrant: isSameEntrant(car.identity, roster.get(car.carIdx)),
      followed: !excluded.has(car.carIdx),
    })),
  });
}

/**
 * Whether the window can still place an entry car on the first live tick after
 * a replay stretch by its surface then (decision 5a): on the circuit or in the
 * pit lane, which it drove to, yes; in its stall only when it was last seen in
 * the pit lane or the stall before the stretch, since a car towed there from
 * the circuit (or last seen nowhere) lands without driving the pit lane; out
 * of the world, or with a surface that cannot be read, no.
 */
function placedAcrossReplay(surface: unknown, placeBefore: CarPitPlace | null): boolean {
  if (isRacingSurface(surface) || surface === TrkLoc.AproachingPits) return true;

  if (surface === TrkLoc.InPitStall) return placeBefore === "pitLane" || placeBefore === "stall";

  return false;
}

/**
 * The entry cars the window can no longer place on the first live tick after
 * a replay stretch (decision 5a): those the order holds now, and those
 * {@link placedAcrossReplay} refuses, read against the places the stretch's
 * first wipe recorded. Added to the ones already left out.
 */
function excludeUnseenAcrossReplay(
  window: PitStopPositionState,
  telemetry: TelemetryData,
  positionFrozen: ReadonlySet<number>,
): readonly number[] {
  const surfaces = telemetry.CarIdxTrackSurface as readonly number[] | undefined;
  const placesBefore = window.entryPlacesBeforeReplay;
  const excluded = new Set(window.excludedCars);

  window.entryCars.forEach((car, index) => {
    const placeBefore = placesBefore?.[index] ?? null;

    if (positionFrozen.has(car.carIdx) || !placedAcrossReplay(surfaces?.[car.carIdx], placeBefore)) {
      excluded.add(car.carIdx);
    }
  });

  return excluded.size === window.excludedCars.length ? window.excludedCars : [...excluded].sort((a, b) => a - b);
}

/** A full-course caution: the overtake diff's full-course bits, without the local yellows. */
function isFullCourseCaution(telemetry: TelemetryData): boolean {
  const flags = telemetry.SessionFlags ?? 0;

  return hasFlag(flags, Flags.Caution) || hasFlag(flags, Flags.CautionWaving);
}

/** The player in the car on a circuit surface, off pit road: the rule a window opens after and rejoins on. */
function isOnRacingSurface(telemetry: TelemetryData): boolean {
  return telemetry.IsOnTrack === true && isRacingSurface(telemetry.PlayerTrackSurface) && telemetry.OnPitRoad !== true;
}

/** The player in the car and the car in the world: the only ticks an open window records a place on. */
function isInCarInWorld(telemetry: TelemetryData): boolean {
  return telemetry.IsOnTrack === true && telemetry.PlayerTrackSurface !== TrkLoc.NotInWorld;
}

/**
 * Where the car is on a tick in the car and in the world: its box by the stall
 * visit's signature, either read alone. Deliberately not the one stall reader
 * (`isPlayerInPitStall`, #1742), which lets the flag sent false overrule the
 * surface: this asks where the car is, and the surface reads the box first on
 * the way in (measured 0.9–1.5 s ahead of the flag), which is the first tick
 * back from a tow the window has to read as the box, as `pit-status.ts` reads
 * the surface for an overshooting car.
 */
function placeOf(telemetry: TelemetryData, approachUnconfirmed: boolean): PitStopPlace {
  if (telemetry.PlayerCarInPitStall === true || telemetry.PlayerTrackSurface === TrkLoc.InPitStall) return "stall";

  return playerInPitLane(telemetry, approachUnconfirmed) ? "pitLane" : "circuit";
}

/**
 * Advance the stop window one tick, publish `position.pitVisitSettled` when a
 * visit's position has settled, and answer whether the window holds the
 * overtake diff this tick (see the module header).
 *
 * @param slice - The `pitStopPosition` slice, this diff's own
 * @param stallVisit - This tick's stall visit (`updateStallVisit`, `diff/stall-visit.ts`), `null` when that step threw; read only for `arrival`, to tell a drive into the box from a tow
 * @param approachUnconfirmed - Whether the player is in the approach zone with no pit entry confirmed (`diffPitApproach`'s return, #1728): the pit lane begins once it is
 * @param canonicalPositions - This tick's canonical order (`race-positions.md`), 1-based ranks by carIdx; kept by reference on a racing tick, never written
 * @param positionFrozen - The cars the canonical order holds at their last known score this tick (`updatePositionTracking`), read on the first live tick after a replay stretch
 * @param sessionInfo - The session info, whose `DriverInfo.Drivers[]` names each car (decision 5a); read when a window opens and at the reading
 * @param isRaceSession - Whether the session is a race; outside one the slice is cleared and nothing opens
 * @param isMultiClass - Whether the race has more than one class, carried on the payload; `null` when session info cannot say, and a reading then waits
 * @param playerCarIdx - The player's car index
 * @param now - The translator's tick clock (ms)
 * @param logger - The translator's `PitStopPosition` scope
 * @returns `heldForPitStop`: whether a window was open on this tick
 */
export function diffPitStopPosition(
  slice: PitStopPositionState,
  telemetry: TelemetryData,
  stallVisit: StallVisit | null,
  approachUnconfirmed: boolean,
  canonicalPositions: readonly number[],
  positionFrozen: ReadonlySet<number>,
  sessionInfo: Record<string, unknown> | null,
  isRaceSession: boolean,
  isMultiClass: boolean | null,
  playerCarIdx: number,
  now: number,
  emit: EmitFn<(typeof PIT_STOP_POSITION_EVENTS)[number]>,
  logger: ILogger = silentLogger,
): boolean {
  if (!isRaceSession) {
    const wasOpen = slice.open;

    if (wasOpen) logClose(slice, "not-race", logger);

    Object.assign(slice, createPitStopPositionState());

    return wasOpen;
  }

  const invalid = telemetry.SessionState === SessionState.Invalid;
  const racingTick = !invalid && !isPreGreen(telemetry) && isOnRacingSurface(telemetry);
  const standing = playerLiveStanding(canonicalPositions, telemetry.CarIdxClass, playerCarIdx, isMultiClass === true);
  const next: PitStopPositionState = { ...slice, firstTickAfterReplay: false };

  // An `Invalid` tick claims nothing: it neither is nor breaks a run of racing
  // ticks, so the last racing tick before it still counts. Nor does a tick in
  // the approach zone with no entry confirmed (#1728), so the entry position
  // stays the one from before the zone.
  if (!invalid && !(approachUnconfirmed && isInCarInWorld(telemetry))) next.lastTickRacing = racingTick;

  if (racingTick) {
    next.lastRacingPosition = standing.overall;
    next.lastRacingClassPosition = standing.class;
    next.lastRacingOrder = canonicalPositions;
  }

  if (!slice.open) {
    const opens =
      !invalid &&
      !isPreGreen(telemetry) &&
      telemetry.IsOnTrack === true &&
      slice.lastTickRacing &&
      playerInPitLane(telemetry, approachUnconfirmed);

    if (!opens) {
      Object.assign(slice, next);

      return false;
    }

    // The entry is the last racing tick's: this tick is in the pit lane. The
    // car came from the circuit, which is where the window starts.
    next.open = true;
    next.entryPosition = slice.lastRacingPosition;
    next.entryClassPosition = slice.lastRacingClassPosition;
    next.entryCars = resolveEntryCars(slice.lastRacingOrder, playerCarIdx, telemetry.CarIdxClass, sessionInfo);
    next.entryPlayerClass = readClass(telemetry.CarIdxClass, playerCarIdx);
    next.excludedCars = [];
    next.reachedPitRoad = false;
    next.rejoinedAt = null;
    next.lastPlace = "circuit";
    next.away = false;
    logger.debug(
      `window opened: entry P${next.entryPosition}, class P${next.entryClassPosition || "-"}, ${next.entryCars.length} cars`,
    );
  }

  // The first live tick after a replay stretch: leave out the cars the
  // window can no longer place (decision 5a). The places the stretch's first
  // wipe recorded are spent here.
  if (slice.firstTickAfterReplay) {
    next.excludedCars = excludeUnseenAcrossReplay(next, telemetry, positionFrozen);
    next.entryPlacesBeforeReplay = null;
  }

  // Away from the car (decision 4): judged by the last place recorded before.
  if (!isInCarInWorld(telemetry)) {
    if (next.lastPlace === "circuit") {
      closeWindow(slice, next, "towed", logger);

      return true;
    }

    // A caution is the session's, not the car's: its flags are live on these
    // ticks, and Niklas's ruling holds for any tick of the window.
    if (isFullCourseCaution(telemetry)) {
      closeWindow(slice, next, "caution", logger);

      return true;
    }

    if (!next.away) logger.debug(`away from the car, window kept (last place: ${next.lastPlace})`);

    next.away = true;
    Object.assign(slice, next);

    return true;
  }

  const backFromAway = next.away;

  next.away = false;

  if (!invalid && isPreGreen(telemetry)) {
    closeWindow(slice, next, "pre-green", logger);

    return true;
  }

  if (isFullCourseCaution(telemetry)) {
    closeWindow(slice, next, "caution", logger);

    return true;
  }

  const place = placeOf(telemetry, approachUnconfirmed);

  // Placed, not driven, from the circuit. Between two live ticks that is the
  // car in its box: no car drives from the circuit into its box in one tick,
  // and a tow can show no tick out of the world. The stall visit says how it
  // got there, since the car may have driven down the lane on ticks this diff
  // missed; with none to ask, it is read as a tow. A car that never left its box
  // is the visit the open window has already, and no reason to open one. Across
  // a replay stretch begun in the rejoin tail (live ticks away from the car
  // there have closed the window already) it is the box or the pit lane; back on
  // the circuit it was a glance and the window goes on, rejoin edge and all.
  const drivenOrSameVisit =
    stallVisit?.arrival === "driven" || (slice.open && stallVisit !== null && stallVisit.arrival !== "placed");
  const placedFromCircuit = backFromAway ? place !== "circuit" : place === "stall" && !drivenOrSameVisit;

  if (next.lastPlace === "circuit" && placedFromCircuit) {
    closeWindow(slice, next, "towed", logger);

    return true;
  }

  // Pit road, stop or no stop (decision 2). The box counts by itself: a window
  // back from a stretch away from the car can find the car already in it.
  if (telemetry.OnPitRoad === true || place === "stall") next.reachedPitRoad = true;

  if (backFromAway) logger.debug(`back in the car (place: ${place}, reachedPitRoad=${next.reachedPitRoad})`);

  next.lastPlace = place;

  // A tick in the pit lane is never read on: a second entry before the reading
  // continues the window and clears its rejoin edge.
  if (playerInPitLane(telemetry, approachUnconfirmed)) {
    next.rejoinedAt = null;
    Object.assign(slice, next);

    return true;
  }

  if (next.rejoinedAt === null && isOnRacingSurface(telemetry)) {
    if (!next.reachedPitRoad) {
      closeWindow(slice, next, "not-on-pit-road", logger);

      return true;
    }

    next.rejoinedAt = now;
    logger.debug("rejoined the circuit after pit road");
  }

  // In a multi-class race the count is screened by class: with the classes
  // unreadable it would leave out every car and publish a zero, so a reading
  // due then waits for a tick that can screen them, as for `isMultiClass`.
  const classesUnreadable = isMultiClass === true && typeof telemetry.CarIdxClass?.[playerCarIdx] !== "number";

  if (
    !invalid &&
    isMultiClass !== null &&
    !classesUnreadable &&
    next.rejoinedAt !== null &&
    now - next.rejoinedAt >= PIT_STOP_POSITION_SETTLE_MS
  ) {
    const entry = { overall: next.entryPosition, class: next.entryClassPosition };

    if (entry.overall <= 0 || standing.overall <= 0) {
      closeWindow(slice, next, "unranked", logger);

      return true;
    }

    const count = comparePlaces(
      next,
      canonicalPositions,
      telemetry.CarIdxClass,
      sessionInfo,
      playerCarIdx,
      isMultiClass,
    );
    const data: SimEventMap["position.pitVisitSettled"]["data"] = {
      placesLost: count.placesLost,
      carsBehindCounted: count.carsBehindCounted,
      carsBehindUncounted: count.carsBehindUncounted,
      previousPosition: entry.overall,
      position: standing.overall,
      isMultiClass,
    };

    if (entry.class > 0) data.previousClassPosition = entry.class;

    if (standing.class > 0) data.classPosition = standing.class;

    emit({ event: "position.pitVisitSettled", data });
    logger.info("Pit stop position settled");
    logger.debug(
      `settled: P${data.previousPosition}→P${data.position}, class P${data.previousClassPosition ?? "-"}→P${data.classPosition ?? "-"}, placesLost=${count.placesLost} (lost ${count.lost}, gained ${count.gained}, ${next.excludedCars.length} left out), behind: ${count.carsBehindCounted} counted, ${count.carsBehindUncounted} not, multiClass=${isMultiClass}`,
    );
    Object.assign(slice, resetWindow(next));

    return true;
  }

  Object.assign(slice, next);

  return true;
}

/**
 * The slice as the replay wipe keeps it (issue #1756). An open window first
 * leaves out every car the canonical order holds at its last known score
 * (`positionFrozen`, the translator's before the wipe), since the wipe
 * recreates that memory and such a car's rank after it comes from a fresh
 * anchor (decision 5a), and records where each entry car was last seen in the
 * world (`entryPlacesBeforeReplay`), from the pit-place tracker's baseline
 * before the wipe recreates it; then what {@link resetPitStopPositionForReplay}
 * keeps.
 *
 * The wipe runs at both edges of a replay stretch, so the cars left out
 * accumulate, while the places are recorded once: only when none are pending,
 * which is the stretch's first edge. At the far edge the tracker is the one
 * the first edge recreated, never stepped since (the guard swallows the
 * replay's ticks before it), so the record taken at the first edge is kept;
 * it is spent on the first live tick after. A tracker that has not seeded
 * records nothing for any car (`null`), which leaves out a car in its stall.
 *
 * @param slice - The `pitStopPosition` slice before the wipe
 * @param positionFrozen - The cars the canonical order holds at their last known score
 * @param carPitPlace - The pit-place tracker's slice before the wipe (`diff/car-pit-place.ts`)
 * @param logger - The translator's `PitStopPosition` scope
 */
export function keepPitStopPositionAcrossReplay(
  slice: PitStopPositionState,
  positionFrozen: ReadonlySet<number>,
  carPitPlace: CarPitPlaceState,
  logger: ILogger = silentLogger,
): PitStopPositionState {
  if (!slice.open) return resetPitStopPositionForReplay(slice);

  let excludedCars = slice.excludedCars;

  if (positionFrozen.size > 0) {
    const excluded = new Set(excludedCars);

    for (const carIdx of positionFrozen) excluded.add(carIdx);

    excludedCars = [...excluded].sort((a, b) => a - b);
    logger.debug(`replay stretch: window kept, ${positionFrozen.size} held cars left out of the count`);
  }

  const entryPlacesBeforeReplay =
    slice.entryPlacesBeforeReplay ??
    slice.entryCars.map(({ carIdx }) => {
      if (!carPitPlace.seeded) return null;

      // A car on an approach was driving in, though its entry was not confirmed
      // yet (#1728): one back in its stall stopped, it was not towed there.
      return carPitPlace.episodes[carIdx] ? "pitLane" : (carPitPlace.places[carIdx] ?? null);
    });

  return resetPitStopPositionForReplay({ ...slice, excludedCars, entryPlacesBeforeReplay });
}

/** The slice with its window closed, keeping the racing-tick record. */
function resetWindow(next: PitStopPositionState): PitStopPositionState {
  return {
    ...createPitStopPositionState(),
    lastTickRacing: next.lastTickRacing,
    lastRacingPosition: next.lastRacingPosition,
    lastRacingClassPosition: next.lastRacingClassPosition,
    lastRacingOrder: next.lastRacingOrder,
  };
}

/** Close the window without publishing: one info line, the reason and the numbers at debug. */
function closeWindow(
  slice: PitStopPositionState,
  next: PitStopPositionState,
  reason: CloseReason,
  logger: ILogger,
): void {
  logClose(next, reason, logger);
  Object.assign(slice, resetWindow(next));
}

function logClose(window: PitStopPositionState, reason: CloseReason, logger: ILogger): void {
  logger.info("Pit stop window closed");
  logger.debug(
    `closed: ${reason} (entry P${window.entryPosition}, reachedPitRoad=${window.reachedPitRoad}, rejoinedAt=${window.rejoinedAt ?? "-"}, last place: ${window.lastPlace})`,
  );
}
