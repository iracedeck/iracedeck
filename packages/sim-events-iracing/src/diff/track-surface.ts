/**
 * The one statement of "this car is on the circuit, not in the pits" that the
 * diffs share: its `CarIdxTrackSurface` reads `OnTrack` or `OffTrack`.
 *
 * Three diffs ask it, and each used to carry a private copy — the opponent-pit
 * diff for the surface a pit entry starts from (#1212), the caution diff for
 * the pace car reaching and leaving the road (#1127), and the caution-gap
 * measurement for which cars count towards a spacing (#1168). The last two
 * are the same question about the same car: `paceCar.off` and the catch-up
 * call standing down for a pace car that has left must never be decided by
 * two tests that could drift apart.
 *
 * Per-car pit state comes from here and never from `CarIdxOnPitRoad`, which
 * real telemetry shows reading true for cars on the racing surface and for
 * empty slots alike (`diff/race-finish.ts`, `diff/opponent-pit.ts`).
 */
import { type TelemetryData, TrkLoc } from "@iracedeck/iracing-sdk";

/**
 * Whether a `CarIdxTrackSurface` value is a surface of the circuit: the
 * racing surface or the ground beside it. The pit surfaces (`InPitStall`,
 * `AproachingPits`) and `NotInWorld` are not, and neither is a value that
 * could not be read at all.
 */
export function isRacingSurface(surface: unknown): boolean {
  return surface === TrkLoc.OnTrack || surface === TrkLoc.OffTrack;
}

/**
 * Whether a `CarIdxTrackSurface` value is a surface of the pit lane: the stall
 * (`InPitStall`) or the lane itself, in and out (`AproachingPits`, which
 * iRacing reports for the whole lane and for the approach before the speed
 * line). `NotInWorld` is not, and neither is a value that could not be read.
 *
 * The one statement of the predicate every per-car pit reader asks (epic
 * #1923, #1926): the opponent-flag and track-gap screens, the #697 release
 * gate in `race-finish.ts`, the pace car's test in `pace-laps.ts`, the
 * leader's in `leader-finish.ts`, and the pit-place tracker
 * (`car-pit-place.ts`) each used to carry a private copy.
 */
export function isPitLaneSurface(surface: unknown): boolean {
  return surface === TrkLoc.InPitStall || surface === TrkLoc.AproachingPits;
}

/**
 * Whether the player's car is in the pit lane: `OnPitRoad` is true, or
 * `PlayerTrackSurface` is a pit-lane surface ({@link isPitLaneSurface}).
 * Either read alone is enough, because the approach lane reads
 * `AproachingPits` before `OnPitRoad` turns true at the speed line. Missing
 * fields read as not in the pit lane.
 *
 * The pit-lane counterpart of the stall visit's `isDrivingOnCircuit`, and the
 * two deliberately disagree on the approach lane: there the car is in the pit
 * lane by this rule while `isDrivingOnCircuit` still reads it as on the
 * circuit (#1756 decision 1, epic #1923). The rule the Race Engineer catalog
 * reads through `SimRuntime.isPlayerInPitLane` (the translator's
 * `getPlayerInPitLane`), so both sides of the sim seam state it once.
 */
export function playerInPitLane(telemetry: Pick<TelemetryData, "OnPitRoad" | "PlayerTrackSurface">): boolean {
  return telemetry.OnPitRoad === true || isPitLaneSurface(telemetry.PlayerTrackSurface);
}
