/**
 * The start-grid step (issue #1758): the grid the field leaves from.
 *
 * On every live tick whose canonical order came from the qualifying grid
 * (`race-order.ts`'s `"grid"` source, a race before its green with
 * `QualifyResultsInfo` resolved), it records that frozen order and the
 * STARTER set: each car ranked on the grid that is in the world (`carInWorld`),
 * on the circuit (`isRacingSurface`) and not the pace car. The last grid
 * tick's record is the one kept; a tick of any other source keeps it. The
 * step returns a read-only view of the record on every tick, `null` before
 * any grid tick.
 *
 * It is the one sanctioned presence-filtered snapshot of the grid
 * (`race-positions.md` lets a consumer that needs presence filter the order
 * itself): the cars that actually take the start, which the qualifying grid
 * alone cannot say. A no-show stays in `QualifyResultsInfo` and is out of the
 * world; a pit-lane starter is in the world but in the pit stall, which is
 * why `carInWorld` alone is not the rule. A car on the grid that stalls IS a
 * starter. The player's starting slot over the view is `startingSlot`
 * (`diff/standings.ts`), a pure helper, so the overtake seed and the start
 * review (#623) read one fact the same way.
 *
 * **Accepted edge** (the spec's decision 7). A car that blinks out of the
 * world on exactly the last grid tick is left out of the starter set. The
 * alternative, counting any car seen on the circuit on any grid tick, would
 * count a car that leaves the grid before the green.
 *
 * It publishes nothing. The decision record is
 * `docs/superpowers/specs/2026-11-29-issue-1758-overtakes-canonical-class-position.md`.
 */
import { carInWorld, type TelemetryData } from "@iracedeck/iracing-sdk";

import type { CanonicalOrderSource } from "../race-order.js";
import type { StartGridState } from "../state.js";
import { isRacingSurface } from "./track-surface.js";

/**
 * The start grid as one tick's step saw it: the record of the last grid tick.
 *
 * **Valid for the tick it came with only.** Its arrays are the `startGrid`
 * slice's own, frozen, and the next grid tick replaces them, the replay wipe
 * and a session change drop them: read it during the tick it was returned
 * on and keep no reference to it or to either array.
 */
export type StartGridView = {
  /**
   * The canonical order on the last grid tick: 1-based rank indexed by
   * carIdx, `0` = not on the grid. Ranks may have holes
   * (`calculateGridPositions` keeps an unusable entry's slot empty).
   */
  readonly grid: readonly number[];
  /**
   * Per car, by carIdx, on that same tick: whether it took the start (ranked
   * on the grid, in the world, on the circuit, not the pace car). Sized to
   * `grid`, so an index past it reads `undefined`: not a starter.
   */
  readonly starters: readonly boolean[];
};

/**
 * Record the start grid on a grid tick, and return the view of the record.
 *
 * On a tick whose `orderSource` is `"grid"`, `order` (the grid itself) and
 * each car's starter flag replace the record; on any other tick the record
 * is kept as it is. The starter set is built before anything is written, so
 * a throw leaves the previous record whole.
 *
 * A car's surface is read from `CarIdxTrackSurface`: with that array missing
 * no car is on the circuit, so the record has no starters and the player has
 * no starting slot (`startingSlot` answers `null`), which a consumer treats
 * as "seed live". `carInWorld` itself takes every car as in the world when
 * `CarIdxLapDistPct` is missing.
 *
 * @param order - The tick's canonical order (`race-positions.md`), the grid when `orderSource` is `"grid"`
 * @param orderSource - Which source `order` came from, as `race-order.ts` chose it
 * @param paceCarIdx - The pace car's index, `null` when unknown
 * @returns The record's view, or `null` before any grid tick
 */
export function stepStartGrid(
  slice: StartGridState,
  telemetry: TelemetryData,
  order: readonly number[],
  orderSource: CanonicalOrderSource,
  paceCarIdx: number | null,
): StartGridView | null {
  if (orderSource === "grid") {
    const inWorld = carInWorld(telemetry);
    const surfaces = telemetry.CarIdxTrackSurface as readonly unknown[] | undefined;
    const starters = new Array<boolean>(order.length).fill(false);

    for (let carIdx = 0; carIdx < order.length; carIdx++) {
      starters[carIdx] =
        (order[carIdx] ?? 0) > 0 && carIdx !== paceCarIdx && inWorld(carIdx) && isRacingSurface(surfaces?.[carIdx]);
    }

    slice.grid = order;
    slice.starters = Object.freeze(starters);
  }

  return slice.grid === null ? null : { grid: slice.grid, starters: slice.starters };
}
