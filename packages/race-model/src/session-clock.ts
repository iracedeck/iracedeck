/** What a reading's session time says about the one before it. */
export type ClockStep = "first" | "forward" | "same" | "corrected" | "restarted";

/**
 * How far (s) the session time may go back without the session having started
 * again: a game online can correct its clock.
 */
export const CLOCK_CORRECTION_S = 1;

/**
 * Judges the time at which positions were read against the last such time.
 * `"same"` is a pause or the same positions again, so nothing is new. On
 * `"corrected"` the times remembered have to move by the same amount, or they
 * lie ahead of the clock. A correction by less than the time between two
 * readings looks like a short step forward, and can't be told from one.
 */
export function judgeClock(lastReadAt: number | null, readAt: number): ClockStep {
  if (lastReadAt === null) return "first";

  if (readAt === lastReadAt) return "same";

  if (readAt > lastReadAt) return "forward";

  return lastReadAt - readAt <= CLOCK_CORRECTION_S ? "corrected" : "restarted";
}
