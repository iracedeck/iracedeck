import { createGapStabilityState, type GapStabilitySide } from "./gap-stability.js";

/** One side of the closing-car step: the nearest car there and what has been offered about it (issue #1199). Times are session time, s. */
export type ClosingCarSide = {
  /** The nearest car's approach; null = none. */
  approachId: number | null;
  /** Whether its gap has held. */
  gap: GapStabilitySide;
  /** Since when it has been near enough to be offered; null = it is not. */
  nearSince: number | null;
  /** When it was last offered; null = not yet. */
  offeredAt: number | null;
};

/** The nearest car on each side, as `stepClosingCar` follows it (issue #1199). */
export type ClosingCarState = { ahead: ClosingCarSide; behind: ClosingCarSide };

/** No car near yet. A replay keeps none of it: a car still near is offered again. */
export function createClosingCarState(): ClosingCarState {
  const gaps = createGapStabilityState();
  const side = (gap: GapStabilitySide): ClosingCarSide => ({ approachId: null, gap, nearSince: null, offeredAt: null });

  return { ahead: side(gaps.ahead), behind: side(gaps.behind) };
}
