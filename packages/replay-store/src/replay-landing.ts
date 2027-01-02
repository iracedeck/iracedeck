/**
 * Where a jump to something recorded at an incident lands in the replay
 * (#1641): the one lead-in and the one rule for it, whether the jump goes to
 * the recorded incident or to the marker added there. Pure.
 *
 * The record is in live numbering, and the same moment is
 * {@link REPLAY_FILE_FRAME_LAG} frames later in the replay. Nothing stored is
 * rewritten for that: what compares a stored frame with where the replay is,
 * or jumps to it, asks here.
 */
import { REPLAY_FILE_FRAME_LAG } from "./replay-session-file.js";

/** The `origin` of a marker added automatically at the driver's own incident (#1854). */
export const MARKER_ORIGIN_INCIDENT = "incident";

/** How far before an incident a jump to it lands, and its marker is set: five seconds. */
export const INCIDENT_LEAD_IN_FRAMES = 300;

/** The replay frame a jump to the incident recorded at `frame` lands on. */
export function incidentLandingFrame(frame: number): number {
  return Math.max(0, frame + REPLAY_FILE_FRAME_LAG - INCIDENT_LEAD_IN_FRAMES);
}

/**
 * The replay frame a jump to `marker` lands on. One added at an incident was
 * set its lead-in before the recorded frame already, so only the lag is added;
 * in the first five seconds of the recording the lead-in was cut short at the
 * start, and the marker lands up to a second after its incident's landing.
 * One the driver placed lands on its own frame.
 */
export function markerLandingFrame({ frame, origin }: { readonly frame: number; readonly origin?: unknown }): number {
  return origin === MARKER_ORIGIN_INCIDENT ? frame + REPLAY_FILE_FRAME_LAG : frame;
}
