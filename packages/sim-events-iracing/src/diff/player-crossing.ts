/**
 * Whether the player crossed the start/finish line under the checkered flag
 * (issue #2122).
 *
 * A driver finishes at their own crossing made after the flag came out. At the
 * line `LapCompleted` can step a tick after the car's lap position wraps
 * (`car-progress.ts`), so the tick the count steps is not always the tick the
 * car crossed. Judged on the count, a flag that comes out as the player
 * crosses to start their last lap reads as flying before a crossing it did not
 * precede, and their race ends a lap early.
 *
 * So the flag is read on the tick the player's line reading reaches a new lap,
 * and the answer is kept for the tick the count follows. Where the count moves
 * first or on the same tick, or there is no reading, the count's own tick is
 * the crossing. So it is when the reading could not be corrected at the line
 * (`readCarProgress`: a telemetry stall or a return to the world just before
 * it), since the new lap then shows only once the count has stepped.
 *
 * "Under the flag" means it flew on the tick before the crossing too: one that
 * rises on the crossing tick predates nothing the player did (the #771 rule).
 * The race winner, whose own crossing brings the flag out, is `diffFlags`' to
 * tell.
 *
 * It publishes nothing. `diffFlags` and `diffLaps` both take its answer, so
 * the two records of a finish cannot disagree.
 */
import { Flags, hasFlag, type TelemetryData } from "@iracedeck/iracing-sdk";

import type { PlayerCrossingState } from "../state.js";

/**
 * Read this live tick's crossing and answer for the lap the player's count
 * names. The answer means something on a tick the count steps, and only there.
 *
 * @param slice - this step's own slice
 * @param telemetry - the live tick
 * @param progress - the player's line reading this tick (`stepLiveProgress`), `null` when they have none
 * @returns whether the crossing that completed lap `LapCompleted` was made under the checkered flag
 */
export function stepPlayerCrossing(
  slice: PlayerCrossingState,
  telemetry: TelemetryData,
  progress: number | null,
): boolean {
  const checkered = hasFlag(telemetry.SessionFlags ?? 0, Flags.Checkered);
  const underCheckered = checkered && slice.prevCheckered;

  slice.prevCheckered = checkered;

  if (progress !== null) {
    const lap = Math.floor(progress);

    // A first reading is no crossing: the car may have made it long ago.
    if (slice.lineLap !== null && lap !== slice.lineLap) slice.atLine = { lap, underCheckered };

    slice.lineLap = lap;
  }

  return slice.atLine !== null && slice.atLine.lap === telemetry.LapCompleted
    ? slice.atLine.underCheckered
    : underCheckered;
}
