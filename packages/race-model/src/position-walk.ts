/**
 * The walk through a field by race position (#803, #1448): which position a
 * step lands on, for every dial and key that takes the camera through the race
 * order, and for the neighbours they show.
 *
 * As with the walk along a list (`walkCars`, #1281) there is no presence test:
 * every ranked car is a target, the frozen rank of a car that has been towed,
 * has finished or has left included.
 */
import { type CarWalkDirection, wrapIndex } from "./car-walk.js";

/**
 * Compute the target race position for a rotation. `order` is a per-car,
 * 1-based rank array indexed by `carIdx`; `0` is a car it does not rank.
 *
 * When the focused car IS classified, returns its current position, the wrapped
 * target one detent away, and the field size. When the focused car is NOT
 * classified (the pace / safety car, or a car missing from the order) but the
 * field is non-empty, a detent still acts by re-entering the running order at
 * its natural end — `next` → the leader (P1), `previous` → last place (issue
 * #803, so the pace car in focus doesn't stall cycling). Which physical turn
 * dispatches which direction is the caller's (#884): under the number-primary
 * default, a clockwise detent dispatches `previous`, so it re-enters at last
 * place and walks up the field. `currentPosition` is then `null` (no position
 * badge). Returns `null` when there is no usable order at all (no order, or an
 * empty field), or when no other position along the walk holds a car.
 *
 * `steps` (a whole number, at least 1) walks that many held positions in one
 * computation, wrapping as a single step does: a dial turn of several detents
 * (#1840), which the caller sends as ONE switch. From an unclassified car the
 * first step re-enters at the end as above and the rest follow it.
 *
 * Every ranked car is a target, frozen ranks included: the canonical order
 * keeps a towed / finished / departed car at its last-known rank, and a camera
 * switch to it works (issue #1281), so there is no world-presence filter. The
 * walk (both the classified step and the recovery re-entry) only steps past a
 * position NO car holds — a gap in the ranks — wrapping, and never re-targets
 * the focused car's own position: a walk that lands back on it is `null`.
 */
export function computeRacePositionTarget(
  camCarIdx: number | undefined,
  order: readonly number[] | null,
  direction: CarWalkDirection,
  steps = 1,
): { currentPosition: number | null; targetPosition: number; maxPosition: number } | null {
  if (!order || camCarIdx === undefined || camCarIdx < 0) return null;

  // The positions some car holds, ascending: the walk's stops. A gap in the
  // ranks is no stop, so the walk steps past it.
  const held = heldPositions(order);

  if (held.length === 0) return null;

  const maxPosition = held[held.length - 1];
  const dir = direction === "next" ? 1 : -1;
  const currentPosition = order[camCarIdx];
  const classified = typeof currentPosition === "number" && currentPosition > 0;
  const len = held.length;

  // Walk `steps` stops from the focused car's own position — or, for an
  // unclassified focused car (pace / safety car, or a car not in the order),
  // re-enter the order at its natural end so a detent isn't a no-op: next →
  // P1, previous → last place, the rest of the steps following from there.
  // No currentPosition → the carousel omits the position badge.
  const targetIdx = classified
    ? wrapIndex(held.indexOf(currentPosition), dir * steps, len)
    : wrapIndex(dir === 1 ? 0 : len - 1, dir * (steps - 1), len);
  const targetPosition = held[targetIdx];

  // Back on the focused car's position: a full circle, or no other ranked car.
  if (classified && targetPosition === currentPosition) return null;

  return { currentPosition: classified ? currentPosition : null, targetPosition, maxPosition };
}

/** The distinct positions the order ranks some car at, ascending. */
function heldPositions(order: readonly number[]): number[] {
  const held = new Set<number>();

  for (const position of order) {
    if (typeof position === "number" && position > 0) held.add(position);
  }

  return [...held].sort((a, b) => a - b);
}
