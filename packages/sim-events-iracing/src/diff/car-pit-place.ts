/**
 * The pit-place tracker (issue #1926, epic #1923): where every car is
 * relative to the pit lane, read from `CarIdxTrackSurface`, and where it was
 * last seen in the world.
 *
 * One baseline of one per-car fact, shared by every reader that asks it: the
 * opponent pit-entry diff's arrival edge (#622, #1212) today, the overtake
 * diff's crossing classifier and the pit-stop window after it. A car blinking
 * `NotInWorld` keeps its last in-world place, so a remote car flickering out
 * mid pit lane still reads as in it (#1212).
 *
 * The step runs once per live tick in `handleOrderSteps`, directly before its
 * first reader, gated or not, and hands its readings on as a value valid for
 * that tick only (the `CarProgressTick` and start-grid view precedent). Every
 * car slot in the array is tracked, the player's and the pace car's included;
 * readers screen those themselves. The player's own pit-lane test is
 * `playerInPitLane` (`track-surface.ts`), which reads the player's scalars.
 *
 * **A pit entry counts once it is confirmed (#1728).** At some tracks the
 * racing line clips the approach zone, so a car driving into it from the
 * circuit opens an approach episode (`pit-approach-episode.ts`) and its place
 * stays "circuit" until the entry is confirmed: by its own pit-road flag
 * (`CarIdxOnPitRoad`), by its stall, or by the distance driven in the zone,
 * which counts only where the racing line is not known to run through it
 * (#2227). A car back on the circuit was never in the pit lane for any reader,
 * unless the distance had confirmed it: that was wrong, and tells the next
 * time, since the car is named as a clip like any other. Every
 * other way of reading a pit surface (the drive out of the stall, a car placed
 * there, one first seen there) is its place at once, and never an entry. The
 * episode is held through a `NotInWorld` blink; the seed opens none.
 *
 * It publishes nothing. The decision records are
 * `docs/superpowers/specs/2026-12-06-issue-1923-pit-cycle-position-changes.md` (WI 1)
 * and `docs/superpowers/specs/2026-11-21-issue-1728-pit-entry-on-racing-line.md`,
 * amended by `2026-12-30-issue-2227-long-clip-of-the-pit-entry.md`.
 */
import { type TelemetryData, TrkLoc } from "@iracedeck/iracing-sdk";
import type { CarPitPlace } from "@iracedeck/race-model";
import { PIT_ENTRY_CONFIRM_M } from "@iracedeck/track-data";

import type { CarPitPlaceState, PitApproachEpisode, PitApproachPosition } from "../state.js";
import { runUnitsDirectly, type UnitRunner } from "../tick-steps.js";
import {
  couldHaveDriven,
  hasDrivenInZone,
  openPitApproachEpisode,
  PIT_APPROACH_MAX_ABSENCE_S,
  type PitApproachReading,
  readPitApproachClock,
  readPitApproachPct,
  readPitApproachPosition,
  stepPitApproachEpisode,
} from "./pit-approach-episode.js";
import { elapsedSeconds } from "./pit-lane-landmarks.js";
import { isPitLaneSurface, isRacingSurface } from "./track-surface.js";

/** A car that clipped the approach zone, as it was on the tick it left the zone (#2067). */
export type PitZoneClipSeen = {
  readonly carIdx: number;
  /** Its lap there (`CarIdxLap`); `null` when unreadable. */
  readonly lap: number | null;
  /** Its lap fraction there; `null` when unreadable. */
  readonly pct: number | null;
  /** Whether it had driven `PIT_ENTRY_CONFIRM_M` in the zone, whether or not that confirmed its entry (#2227). */
  readonly long: boolean;
  /** The wall clock there, epoch ms. */
  readonly leftAt: number;
};

/**
 * Every car's pit-lane place on one tick, valid for that tick only (the
 * `CarProgressTick` and start-grid view precedent). Indexed by car index over
 * the `CarIdxTrackSurface` array.
 */
export type CarPitPlaceTick = {
  /**
   * The car's place on this tick's surface: `OnTrack` / `OffTrack` →
   * "circuit", `AproachingPits` → "pitLane", `InPitStall` → "stall"; a car
   * whose approach is not confirmed yet ({@link approaching}) is still on the
   * "circuit". `null` when the car is not in the world this tick (`NotInWorld`) or its surface
   * could not be read.
   */
  readonly current: readonly (CarPitPlace | null)[];
  /**
   * The car's last in-world place before this tick. A `NotInWorld` tick never
   * overwrites it; an unreadable surface clears it to `null`, as opponent-pit's
   * baseline loses it today. `null` when the car has not been seen in the
   * world since the tracker seeded.
   */
  readonly previous: readonly (CarPitPlace | null)[];
  /**
   * The cars (carIdx) with an approach episode open after this tick: in the
   * approach zone from the circuit, or out of the world since, their entry not
   * confirmed yet (#1728).
   */
  readonly approaching: readonly number[];
  /**
   * The cars (carIdx) whose pit entry was confirmed on this tick (#1728): one
   * that drove into the approach zone from the circuit, on this tick or an
   * earlier one, and is now in the pit lane or, seen again only there, in its
   * stall. Never the drive OUT of the stall, which iRacing reports as
   * `AproachingPits` too (#1212), nor a car whose last place is unknown: it was
   * placed, not driven in.
   */
  readonly confirmed: readonly number[];
  /**
   * The cars that came back onto the track from an approach never
   * confirmed, or only by the distance driven (#2227), over the grass or the kerb included, and were seen to stay out of
   * the pits for {@link PIT_ZONE_CLIP_SETTLE_S} since: the racing line clips the
   * zone (#1728). Named once, on the tick that time is up. Not one that wavered
   * over the zone's edge on its way in, nor one just out of the pits, since
   * iRacing paints the zone past some pit exits too, nor one moved there rather
   * than driven, nor one that came into the zone before the player had completed the
   * first racing lap, when cars are pushed wide (#2066).
   */
  readonly clipped: readonly PitZoneClipSeen[];
};

/** How long after a car rejoins from the pits its crossing of the zone is no clip, in seconds (#1728). */
export const PIT_ZONE_CLIP_REJOIN_S = 20;

/**
 * How long a car stays out of the pits after it left the zone before that was a
 * clip, in seconds (#1728). A car on its way in can waver over the zone's edge:
 * one at Oran Park read the zone for 0.3 s, the track for 0.35 s, then the zone
 * again, and pitted.
 */
export const PIT_ZONE_CLIP_SETTLE_S = 5;

/** No car: shared, so the usual tick allocates none of the lists. */
const NO_CARS: readonly never[] = Object.freeze([]);

/** A surface's place: `null` for `NotInWorld` and for anything that is not a surface at all. */
function placeOf(surface: unknown): CarPitPlace | null {
  if (isRacingSurface(surface)) return "circuit";

  if (isPitLaneSurface(surface)) return surface === TrkLoc.InPitStall ? "stall" : "pitLane";

  return null;
}

/** Whether the car came out of the pits less than {@link PIT_ZONE_CLIP_REJOIN_S} ago; an unreadable time is not. */
function justRejoined(at: CarPitPlaceState["rejoined"][number], clock: { sessionTime: number; sessionTick: number }) {
  return at !== null && elapsedSeconds(at, clock.sessionTime, clock.sessionTick) < PIT_ZONE_CLIP_REJOIN_S;
}

/** A unit's emit: the tracker publishes nothing. */
const noEmit = (): void => {};

/** Where the car was last seen in the world, this tick included: `current` when in the world, else `previous`. */
export function lastSeenPitPlace(view: CarPitPlaceTick, carIdx: number): CarPitPlace | null {
  return view.current[carIdx] ?? view.previous[carIdx] ?? null;
}

/**
 * Read every car's pit-lane place for this tick and advance the baseline.
 *
 * The first tick seeds the baseline and returns `null`, so no edge is read off
 * an unseeded baseline; every tick after returns the view. A tick without a
 * `CarIdxTrackSurface` array returns `null` and leaves the baseline as it is,
 * so an edge across it is seen on the next tick with the array. The baseline
 * is written last, after the view is built, so a throw hands on `null` (the
 * translator's fallback) and leaves the baseline for the next tick, which then
 * sees the edge.
 *
 * Each car is read as a unit (`runUnit`): a car whose read throws has no place
 * this tick (`current` is `null`) and keeps its baseline, an open approach
 * included, so its edge is seen
 * on the next tick, while every other car is read and advanced as usual.
 *
 * @param slice - The tracker's own slice, `TranslatorState.carPitPlace`
 * @param trackLengthM - The track length in metres (`resolveTrackLengthMeters`), for the confirm distance and the speed check of an approach (#1728); `null` when unknown, and the pit-road flag and the stall alone confirm then
 * @param confirmDistanceM - The distance in the zone that confirms an entry (`pitEntryConfirmDistanceM`); `null` when none does
 * @param firstRacingLapDone - Whether the player has completed the first racing lap (`isFirstRacingLapDone`): a car that came into the zone before that is no clip
 * @param now - The wall clock, epoch ms: when a car left the zone
 * @param runUnit - The translator hands `steps.runUnit`; the default catches nothing, so these tests stay loud
 * @returns The tick's view, or `null` on the seed tick and on a tick without the surface array
 */
export function stepCarPitPlaces(
  slice: CarPitPlaceState,
  telemetry: TelemetryData,
  trackLengthM: number | null,
  confirmDistanceM: number | null,
  firstRacingLapDone: boolean,
  now: number,
  runUnit: UnitRunner = runUnitsDirectly,
): CarPitPlaceTick | null {
  const surfaces = telemetry.CarIdxTrackSurface as readonly unknown[] | undefined;

  if (!Array.isArray(surfaces)) return null;

  const before = slice.places;
  const count = surfaces.length;
  const current = new Array<CarPitPlace | null>(count);
  const next = new Array<CarPitPlace | null>(count);
  const onPitRoads = telemetry.CarIdxOnPitRoad as readonly unknown[] | undefined;
  const pcts = telemetry.CarIdxLapDistPct as readonly unknown[] | undefined;
  const laps = telemetry.CarIdxLap as readonly unknown[] | undefined;
  const clock = readPitApproachClock(telemetry);
  const episodes = new Array<PitApproachEpisode | null>(count);
  const strayed = new Array<CarPitPlaceState["strayed"][number]>(count);
  const byDistance = new Array<PitApproachPosition | null>(count);
  const rejoined = new Array<CarPitPlaceState["rejoined"][number]>(count);
  const leftZone = new Array<CarPitPlaceState["leftZone"][number]>(count);
  const onFirstLap = new Array<boolean>(count);
  const drivenLong = new Array<boolean>(count);
  let approaching: number[] | null = null;
  let confirmed: number[] | null = null;
  let clipped: PitZoneClipSeen[] | null = null;

  for (let carIdx = 0; carIdx < count; carIdx++) {
    // Until the unit completes the car has no place this tick and keeps its
    // baseline, so a car whose read throws is judged again on the next tick.
    current[carIdx] = null;
    next[carIdx] = before[carIdx] ?? null;
    episodes[carIdx] = slice.episodes[carIdx] ?? null;
    strayed[carIdx] = slice.strayed[carIdx] ?? null;
    byDistance[carIdx] = slice.byDistance[carIdx] ?? null;
    rejoined[carIdx] = slice.rejoined[carIdx] ?? null;
    leftZone[carIdx] = slice.leftZone[carIdx] ?? null;
    onFirstLap[carIdx] = slice.onFirstLap[carIdx] ?? false;
    drivenLong[carIdx] = slice.drivenLong[carIdx] ?? false;

    runUnit<never>(noEmit, () => {
      const surface: unknown = surfaces[carIdx];
      let place = placeOf(surface);
      let episode = episodes[carIdx];
      let entryConfirmed = false;
      const strayedAt = strayed[carIdx];
      const lastByDistance = byDistance[carIdx];
      // Out of the world, or standing still, for longer than a blink: what it does next says nothing of the racing line.
      const byDistanceAt =
        lastByDistance !== null &&
        elapsedSeconds(lastByDistance, clock.sessionTime, clock.sessionTick) > PIT_APPROACH_MAX_ABSENCE_S
          ? null
          : lastByDistance;
      const onPitRoad = onPitRoads?.[carIdx] === true;
      const arrived = place === "pitLane" && before[carIdx] === "circuit";

      // Neither on an approach nor just off one: every car, most of the lap.
      const reading: PitApproachReading | null =
        episode === null && !arrived && strayedAt === null && byDistanceAt === null
          ? null
          : {
              surface,
              onPitRoad,
              pct: readPitApproachPct(pcts?.[carIdx]),
              ...clock,
              trackLengthM,
              confirmDistanceM,
            };

      onFirstLap[carIdx] = reading !== null && (onFirstLap[carIdx] === true || !firstRacingLapDone);

      // Where the car was last read on an approach that ended without the pits, or that only the distance confirmed.
      const from = strayedAt ?? byDistanceAt;
      const drivenOn =
        reading !== null &&
        from !== null &&
        couldHaveDriven(from, reading, elapsedSeconds(from, clock.sessionTime, clock.sessionTick)) !== false;
      // Off the approach without a pit entry, driven rather than moved.
      let offApproach = drivenOn && place === "circuit" && !onPitRoad;
      // As far into the zone as confirms an entry elsewhere, whether or not the distance confirms one here.
      // Moved rather than driven, it starts over.
      let isLong = (drivenLong[carIdx] === true || byDistanceAt !== null) && (from === null || drivenOn);
      const left = leftZone[carIdx];

      // Back in the zone it just left: it wavered over the edge, and goes on.
      if (reading !== null && episode === null && arrived && left?.long === true) {
        const leftFrom = left.pct === null ? null : { ...left, pct: left.pct };

        isLong ||=
          couldHaveDriven(leftFrom, reading, elapsedSeconds(left, clock.sessionTime, clock.sessionTick)) !== false;
      }

      // Still in the zone, its entry confirmed by the distance alone.
      let unproven = drivenOn && byDistanceAt !== null && place === "pitLane" && !onPitRoad;

      // An arrival in the approach zone from the circuit, or one still open.
      // The arrival tick is stepped too: a car whose pit-road flag is already
      // up needs no second tick to be confirmed.
      if (reading !== null && (episode !== null || arrived)) {
        const open = episode ?? openPitApproachEpisode(reading);
        const step = stepPitApproachEpisode(open, reading);

        if (step.outcome !== "confirmed" && step.placed === true) isLong = false;
        else
          isLong ||= hasDrivenInZone(step.outcome === "open" ? step.episode : open, trackLengthM, PIT_ENTRY_CONFIRM_M);

        episode = step.outcome === "open" ? step.episode : null;
        entryConfirmed = step.outcome === "confirmed";
        // Just out of the pits it says nothing of the racing line, however far the zone goes on.
        unproven = step.outcome === "confirmed" && step.byDistance === true && !justRejoined(rejoined[carIdx], clock);
        offApproach = step.outcome === "closed" && step.placed !== true && place === "circuit";

        // On the circuit until confirmed; in the pits from then on, whatever
        // the surface reads at the line. Closed, it is where its surface says.
        if (entryConfirmed) place = place === "stall" ? "stall" : "pitLane";
        else if (episode !== null && place !== null) place = "circuit";
      }

      // Read ahead of every write, so that a throw leaves the car's baseline for the next tick.
      const lap = laps?.[carIdx];

      current[carIdx] = place;
      // A `NotInWorld` tick keeps the last in-world place; any other surface,
      // an unreadable one included (which clears it), replaces it.
      next[carIdx] = surface === TrkLoc.NotInWorld ? (before[carIdx] ?? null) : place;
      episodes[carIdx] = episode;

      const wasIn = before[carIdx];

      // Back from a zone it only drove through, it was never in the pits.
      if (
        place === "circuit" &&
        (wasIn === "pitLane" || wasIn === "stall") &&
        !(byDistanceAt !== null && offApproach)
      ) {
        rejoined[carIdx] = clock;
      }

      // Kept over the grass and back into the zone, until it is back on the track.
      const long = reading !== null && isLong;
      const position = reading === null ? null : readPitApproachPosition(reading);

      const clippedZone = offApproach && surface === TrkLoc.OnTrack;

      // Back on the track, the clip it left holds it.
      drivenLong[carIdx] = long && !clippedZone;

      // A repeated position keeps its first clocks: the next move has all that time.
      if (reading === null || !offApproach || clippedZone) strayed[carIdx] = null;
      else if (strayedAt === null || strayedAt.pct !== reading.pct) {
        strayed[carIdx] = position;
      }

      // A blink out of the world decides nothing, as before the confirmation.
      if (surface === TrkLoc.NotInWorld) byDistance[carIdx] = byDistanceAt;
      else if (reading === null || !unproven) byDistance[carIdx] = null;
      else if (byDistanceAt === null || (reading.pct !== null && byDistanceAt.pct !== reading.pct)) {
        byDistance[carIdx] = position;
      }

      if (entryConfirmed) (confirmed ??= []).push(carIdx);

      if (clippedZone && !onFirstLap[carIdx] && !justRejoined(rejoined[carIdx], clock)) {
        leftZone[carIdx] = {
          ...clock,
          lap: Number.isSafeInteger(lap) ? (lap as number) : null,
          pct: position?.pct ?? from?.pct ?? null,
          long,
          at: now,
        };
      }
      // In the pits after all, so it wavered over the zone's edge on its way in,
      // or out of the world, where it may have gone into them unseen.
      else if (place !== "circuit" || onPitRoad) leftZone[carIdx] = null;

      const leftAt = leftZone[carIdx];

      // Not while it is on another approach, or beside one: that decides.
      if (
        leftAt !== null &&
        episode === null &&
        strayed[carIdx] === null &&
        elapsedSeconds(leftAt, clock.sessionTime, clock.sessionTick) >= PIT_ZONE_CLIP_SETTLE_S
      ) {
        leftZone[carIdx] = null;
        (clipped ??= []).push({ carIdx, lap: leftAt.lap, pct: leftAt.pct, long: leftAt.long, leftAt: leftAt.at });
      }
    });

    // Outside the unit: a car whose read threw is still on its approach.
    if (episodes[carIdx] !== null) (approaching ??= []).push(carIdx);
  }

  slice.strayed = strayed;
  slice.byDistance = byDistance;
  slice.rejoined = rejoined;
  slice.leftZone = leftZone;
  slice.onFirstLap = onFirstLap;
  slice.drivenLong = drivenLong;

  if (!slice.seeded) {
    slice.places = next;
    slice.episodes = episodes;
    slice.seeded = true;

    return null;
  }

  // The old baseline is handed on as `previous`: the slice takes a new array
  // below, so nothing writes to it again. Sized to this tick's array when the
  // field grew or shrank.
  const previous =
    before.length === count ? before : Array.from({ length: count }, (_, carIdx) => before[carIdx] ?? null);

  slice.places = next;
  slice.episodes = episodes;

  return {
    current,
    previous,
    approaching: approaching ?? NO_CARS,
    confirmed: confirmed ?? NO_CARS,
    clipped: clipped ?? NO_CARS,
  };
}
