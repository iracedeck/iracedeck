/**
 * The one statement of where a car is relative to the pits that the diffs
 * share, read from its `CarIdxTrackSurface`: on the circuit
 * ({@link isRacingSurface}, `OnTrack` or `OffTrack`) or in the pit lane
 * ({@link isPitLaneSurface}, `InPitStall` or `AproachingPits`), plus the
 * player's own pit-lane rule ({@link playerInPitLane}).
 *
 * The circuit test is asked by the caution diff for the pace car reaching and
 * leaving the road (#1127), the caution-gap measurement for which cars count
 * towards a spacing (#1168), the start grid's starter set, the traffic diffs
 * and the pit-place tracker (`car-pit-place.ts`) for the circuit side of a pit
 * entry (#1212). The caution pair is the same question about the same car:
 * `paceCar.off` and the catch-up call standing down for a pace car that has
 * left must never be decided by two tests that could drift apart.
 *
 * The pit-lane test is asked by the opponent-flag and track-gap screens, the
 * #697 release gate in `race-finish.ts`, the pace car's test in
 * `pace-laps.ts`, the leader's in `leader-finish.ts` and the pit-place
 * tracker (#1926); each of the first five used to carry a private copy.
 *
 * `CarIdxOnPitRoad` answers a narrower question: whether the car is between
 * the pit cones, its stall included. A reader that means the whole pit lane,
 * the approach and the way out with it, asks the surface here; the gap calls
 * (`diff/gaps.ts`) and the landmark learner (`diff/pit-lane-landmarks.ts`)
 * mean pit road itself and read the flag. Until #1930 this package held the
 * flag to be wrong, true for cars racing and for empty slots: that was our own
 * SDK reader, which handed each car another car's flag.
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
 * gate in `race-finish.ts`, the pace car's test in `pace-laps.ts` and the
 * leader's in `leader-finish.ts` each used to carry a private copy, and the
 * pit-place tracker (`car-pit-place.ts`) reads it for every car.
 */
export function isPitLaneSurface(surface: unknown): boolean {
  return surface === TrkLoc.InPitStall || surface === TrkLoc.AproachingPits;
}

/**
 * Whether a car is on the circuit, the approach zone before pit road included:
 * at some tracks the racing line runs through that zone (#1728), so a car there
 * may be racing. `CarIdxOnPitRoad` must say it is not on pit road; without the
 * flag the zone counts as the pits. Asked by the traffic speed measurement and
 * the incident-ahead diff (#1978).
 */
export function isOnCircuitOrApproach(surface: unknown, onPitRoad: unknown): boolean {
  return isRacingSurface(surface) || (surface === TrkLoc.AproachingPits && onPitRoad === false);
}

/**
 * Whether the player's car is in the pit lane: `OnPitRoad` is true, or
 * `PlayerTrackSurface` is a pit-lane surface ({@link isPitLaneSurface}).
 * Either read alone is enough, because the approach lane reads
 * `AproachingPits` before `OnPitRoad` turns true at the speed line. Missing
 * fields read as not in the pit lane.
 *
 * Except while the car's approach is not confirmed yet (#1728): at some tracks
 * the racing line clips the approach zone, so until `diffPitApproach`
 * (`pit-approach.ts`) has confirmed a pit entry, the zone is the circuit. The
 * flag is never doubted.
 *
 * The pit-lane counterpart of the stall visit's `isDrivingOnCircuit`, and the
 * two deliberately disagree on the approach lane: there the car is in the pit
 * lane by this rule while `isDrivingOnCircuit` still reads it as on the
 * circuit (#1756 decision 1, epic #1923). The rule the Race Engineer catalog
 * reads through `SimRuntime.isPlayerInPitLane` (the translator's
 * `getPlayerInPitLane`), so both sides of the sim seam state it once.
 *
 * @param approachUnconfirmed - Whether the player's approach episode is open: `diffPitApproach`'s return on its own tick, or its slice's between ticks. Required, so no reader forgets a clipped zone
 */
export function playerInPitLane(
  telemetry: Pick<TelemetryData, "OnPitRoad" | "PlayerTrackSurface">,
  approachUnconfirmed: boolean,
): boolean {
  if (telemetry.OnPitRoad === true) return true;

  return !approachUnconfirmed && isPitLaneSurface(telemetry.PlayerTrackSurface);
}
