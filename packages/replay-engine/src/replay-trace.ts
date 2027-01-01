/** The debug lines that say where a paused replay went (#1317). */
import { engineLogger } from "./replay-engine-env.js";
import type { SimReading } from "./replay-moment.js";

/**
 * Logs, at debug, every move of the replay frame between two ticks of which
 * at least one read as paused. A paused replay moves only when something moves
 * it — a frame step, a jump, the replay bar — so together with the command
 * lines the log reads as what was sent and where the replay went, which is the
 * only way to tell a command iRacing took as asked from one it did not: a fast
 * Frame Jog turn once sent the replay to its start. A tick that reads as
 * playing next to a paused one is logged too, with its raw speed and
 * `IsReplayPlaying`: for about 300 ms after a seek the snapshot is not the
 * replay's, and that is exactly the stretch in question. Give it every tick.
 */
export function createPausedFrameTrace(): (reading: Pick<SimReading, "telemetry" | "isOnScreen">) => void {
  let last: { readonly frame: number; readonly isPaused: boolean } | null = null;

  return ({ telemetry, isOnScreen }) => {
    const frame = telemetry?.ReplayFrameNum;
    const previous = last;

    if (!telemetry || frame === undefined || !isOnScreen) {
      last = null;

      return;
    }

    const isPaused = telemetry.ReplayPlaySpeed === 0;

    last = { frame, isPaused };

    if (previous === null || previous.frame === frame || !(isPaused || previous.isPaused)) return;

    const moved = frame - previous.frame;

    engineLogger("ReplayTrace").debug(
      `Paused replay moved: frame ${previous.frame} -> ${frame} (${moved > 0 ? "+" : ""}${moved}), ` +
        `time=${telemetry.ReplaySessionTime?.toFixed(3) ?? "n/a"}, speed=${telemetry.ReplayPlaySpeed ?? "n/a"}, ` +
        `replaying=${telemetry.IsReplayPlaying ?? "n/a"}`,
    );
  };
}
