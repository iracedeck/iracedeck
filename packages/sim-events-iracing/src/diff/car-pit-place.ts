/**
 * The pit-place tracker (issue #1926, epic #1923): where every car is
 * relative to the pit lane, read from `CarIdxTrackSurface` alone, and where it
 * was last seen in the world.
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
 * It publishes nothing. The decision record is
 * `docs/superpowers/specs/2026-12-06-issue-1923-pit-cycle-position-changes.md` (WI 1).
 */
import { type TelemetryData, TrkLoc } from "@iracedeck/iracing-sdk";

import type { CarPitPlaceState } from "../state.js";
import { runUnitsDirectly, type UnitRunner } from "../tick-steps.js";
import { isPitLaneSurface, isRacingSurface } from "./track-surface.js";

/** Where a car is relative to the pit lane, read from `CarIdxTrackSurface` alone. */
export type CarPitPlace = "circuit" | "pitLane" | "stall";

/**
 * Every car's pit-lane place on one tick, valid for that tick only (the
 * `CarProgressTick` and start-grid view precedent). Indexed by car index over
 * the `CarIdxTrackSurface` array.
 */
export type CarPitPlaceTick = {
  /**
   * The car's place on this tick's surface: `OnTrack` / `OffTrack` →
   * "circuit", `AproachingPits` → "pitLane", `InPitStall` → "stall". `null`
   * when the car is not in the world this tick (`NotInWorld`) or its surface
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
};

/** A surface's place: `null` for `NotInWorld` and for anything that is not a surface at all. */
function placeOf(surface: unknown): CarPitPlace | null {
  if (isRacingSurface(surface)) return "circuit";

  if (isPitLaneSurface(surface)) return surface === TrkLoc.InPitStall ? "stall" : "pitLane";

  return null;
}

/** A unit's emit: the tracker publishes nothing. */
const noEmit = (): void => {};

/** Where the car was last seen in the world, this tick included: `current` when in the world, else `previous`. */
export function lastSeenPitPlace(view: CarPitPlaceTick, carIdx: number): CarPitPlace | null {
  return view.current[carIdx] ?? view.previous[carIdx] ?? null;
}

/** Whether the car drove into the pit lane on this tick: from the circuit, to the pit lane, in the world. */
export function enteredPitLane(view: CarPitPlaceTick, carIdx: number): boolean {
  // From the circuit only: `stall → pitLane` is the drive OUT of the stall,
  // which iRacing reports as `AproachingPits` too (#1212), and a car whose
  // last place is unknown was placed, not driven in.
  return view.current[carIdx] === "pitLane" && view.previous[carIdx] === "circuit";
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
 * this tick (`current` is `null`) and keeps its baseline, so its edge is seen
 * on the next tick, while every other car is read and advanced as usual.
 *
 * @param slice - The tracker's own slice, `TranslatorState.carPitPlace`
 * @param runUnit - The translator hands `steps.runUnit`; the default catches nothing, so these tests stay loud
 * @returns The tick's view, or `null` on the seed tick and on a tick without the surface array
 */
export function stepCarPitPlaces(
  slice: CarPitPlaceState,
  telemetry: TelemetryData,
  runUnit: UnitRunner = runUnitsDirectly,
): CarPitPlaceTick | null {
  const surfaces = telemetry.CarIdxTrackSurface as readonly unknown[] | undefined;

  if (!Array.isArray(surfaces)) return null;

  const before = slice.places;
  const count = surfaces.length;
  const current = new Array<CarPitPlace | null>(count);
  const next = new Array<CarPitPlace | null>(count);

  for (let carIdx = 0; carIdx < count; carIdx++) {
    // Until the unit completes the car has no place this tick and keeps its
    // baseline, so a car whose read throws is judged again on the next tick.
    current[carIdx] = null;
    next[carIdx] = before[carIdx] ?? null;

    runUnit<never>(noEmit, () => {
      const surface: unknown = surfaces[carIdx];
      const place = placeOf(surface);

      current[carIdx] = place;
      // A `NotInWorld` tick keeps the last in-world place; any other surface,
      // an unreadable one included (which clears it), replaces it.
      next[carIdx] = surface === TrkLoc.NotInWorld ? (before[carIdx] ?? null) : place;
    });
  }

  if (!slice.seeded) {
    slice.places = next;
    slice.seeded = true;

    return null;
  }

  // The old baseline is handed on as `previous`: the slice takes a new array
  // below, so nothing writes to it again. Sized to this tick's array when the
  // field grew or shrank.
  const previous =
    before.length === count ? before : Array.from({ length: count }, (_, carIdx) => before[carIdx] ?? null);

  slice.places = next;

  return { current, previous };
}
