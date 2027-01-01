/**
 * The race order the camera steps through, and the car at a place in it (#803,
 * #1448). A place is always turned into a car NUMBER from this same order and
 * switched to with `camera.switchNum`, never `switchPos`, which iRacing would
 * resolve against its own, possibly different, order. The walk itself is
 * `race-model`'s `computeRacePositionTarget`.
 */
import { getCarNumberRawFromSessionInfo } from "@iracedeck/iracing-sdk";

/** The carIdx running at a given race position (the inverse of `order`), or null when unclassified. */
function carIdxAtPosition(order: readonly number[], position: number): number | null {
  const carIdx = order.findIndex((p) => p === position);

  return carIdx < 0 ? null : carIdx;
}

/**
 * The raw car number (the camera-API identity, not the display string) running
 * at a given race position. Used by the race-position rotation dispatch so
 * execution focuses the car at the SAME target position the side preview
 * shows, rather than a bare position that iRacing's own `switchPos` would
 * resolve against a potentially different (official) order.
 */
export function carNumberRawAtPosition(
  order: readonly number[],
  sessionInfo: unknown,
  position: number,
): number | null {
  const carIdx = carIdxAtPosition(order, position);

  return carIdx === null ? null : getCarNumberRawFromSessionInfo(sessionInfo, carIdx);
}

/**
 * The race order, canonical first, official `CarIdxPosition` as fallback.
 *
 * The canonical order is a dense array of 1-based ranks with `0` for every
 * car it omits, so "no order at all" arrives as a NON-NULL array of zeros —
 * `??` alone accepts it and strands the walk at `maxPosition = 0`. An order
 * that ranks NOBODY is therefore "no live order at all" in the sense
 * `race-positions.md` means it, and the official counter takes over (#968).
 *
 * Before the green flag of a race the canonical order is the qualifying grid
 * (issue #974), so the walk cycles the formation exactly as it does the race;
 * the all-zero case is the rarer one — a non-race session, or a race whose
 * grid can't be resolved — where the official counter is the last resort and
 * is itself all-zero pre-green (iRacing scores positions at start/finish).
 */
export function resolveRaceOrder(
  canonical: readonly number[] | null,
  carIdxPosition: number[] | null | undefined,
): readonly number[] | null {
  if (canonical?.some((position) => position > 0)) return canonical;

  return carIdxPosition ?? canonical ?? null;
}
