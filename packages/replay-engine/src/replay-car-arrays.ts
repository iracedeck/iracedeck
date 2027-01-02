/**
 * Whether the per-car telemetry arrays are what is on screen (#801). Design:
 * `docs/superpowers/specs/2026-10-12-issue-801-replay-control-dial-stepping.md`
 * ("The display").
 *
 * In a saved replay the per-car arrays (`CarIdxLapDistPct`,
 * `CarIdxLapCompleted`, …) are the replay's wherever the cursor is: snapshots
 * of saved replays show them varying per car and over frames. In a replay
 * watched inside a live session they read the live field, so they describe
 * the frame on screen only at the live edge; scrubbed back further they are
 * the live cars' (#1281's capture; scrubbed back to the camera car racing,
 * its `CarIdxLapCompleted` reads −1). The cars beside the camera car, its race
 * position and the lap on screen's fallback when the record has none all read
 * the arrays only where this says so.
 *
 * Outside a replay the camera works live (#1806), and there the arrays are the
 * field on screen.
 */
import { REPLAY_LIVE_EDGE_MAX_FRAMES } from "@iracedeck/iracing-sdk";

import type { SimReading } from "./replay-moment.js";

/**
 * Whether the per-car telemetry arrays are what is on screen: outside a
 * replay always, since they are the live field the camera shows (#1806); in a
 * saved replay always; in an in-session replay only at the live edge, the
 * cursor within the SDK's `REPLAY_LIVE_EDGE_MAX_FRAMES` of the end of the tape
 * (`ReplayFrameNumEnd`). Scrubbed back further, they read the live field.
 * Says nothing of a tick read mid-seek, which the caller rules out first.
 */
export function areCarArraysOnScreen({
  isOnScreen,
  isSavedReplay,
  telemetry,
}: Pick<SimReading, "isOnScreen" | "isSavedReplay" | "telemetry">): boolean {
  return !isOnScreen || isSavedReplay || isAtLiveEdge(telemetry);
}

/** Whether the replay of a running session shows its live end, as it does while the driver sits in the garage. */
export function isAtLiveEdge(telemetry: SimReading["telemetry"]): boolean {
  const toEnd = telemetry?.ReplayFrameNumEnd;

  return typeof toEnd === "number" && toEnd >= 0 && toEnd <= REPLAY_LIVE_EDGE_MAX_FRAMES;
}
