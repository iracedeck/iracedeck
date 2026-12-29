/**
 * The walk through a field of cars, one neighbour at a time or several (#885,
 * #1840): which car a Next or Previous lands on. The caller's list decides the
 * order, by car number for one, and who is in it: a car that has left the
 * world is as good a target as any (#1281), so there is no presence test here.
 */

/** Which way through the list. */
export type CarWalkDirection = "next" | "previous";

/**
 * The car `steps` places from the focused one (a whole number, at least 1),
 * wrapping at the ends. From a car the list does not hold (the pace car) or an
 * unknown one (`undefined`, never a made-up index such as 0, which is a listed
 * car in a session with no pace car, #1072) the first step enters at the
 * first car for `next` and the last for `previous`, and the rest follow it.
 *
 * `null` where there is no other car to land on: an empty list, one with only
 * the focused car, or a walk that lands back on it.
 */
export function walkCars<Car extends { readonly carIdx: number }>(
  focusedCarIdx: number | undefined,
  cars: readonly Car[],
  direction: CarWalkDirection,
  steps = 1,
): Car | null {
  if (cars.length === 0) return null;

  const step = direction === "next" ? 1 : -1;
  const from = focusedCarIdx === undefined ? -1 : cars.findIndex(({ carIdx }) => carIdx === focusedCarIdx);
  const to =
    from === -1
      ? wrapIndex(step === 1 ? 0 : cars.length - 1, step * (steps - 1), cars.length)
      : wrapIndex(from, step * steps, cars.length);

  return to === from ? null : cars[to];
}

/** Index `idx` moved `offset` places round a ring of `len`, wrapping either way. */
export function wrapIndex(idx: number, offset: number, len: number): number {
  return (((idx + offset) % len) + len) % len;
}
