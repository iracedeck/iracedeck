/**
 * The session clock as text: `H:MM:SS` from an hour up, `M:SS` below, whole
 * seconds floored (#1292). The hours are not padded and never wrap into days.
 *
 * The one formatter for everything that shows the time side. Session Info's
 * Time / Laps Remaining key and the template context's
 * `session.time_remaining` each had their own, and they disagreed past an
 * hour: two hours read `2:00:00` on the key and `120:00` in a template.
 *
 * Blank for anything that is not a clock reading — `null` / `undefined` (the
 * time side does not bind), NaN, infinite, negative. What blank means is the
 * caller's: a template leaves it blank, Session Info shows `0:00`. An expired
 * clock is not one of those cases when the value comes from
 * {@link resolveShownTimeRemainingS}, which has already made it the `0` that
 * reads `0:00` here.
 *
 * @param seconds - The seconds left on the clock, or null/undefined when the time side does not bind
 * @returns the clock text, or an empty string when there is no usable reading
 */
export function formatSessionClock(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0) return "";

  const totalSeconds = Math.floor(seconds);
  const hours = Math.floor(totalSeconds / 3600);
  const mins = Math.floor((totalSeconds % 3600) / 60);
  const secs = String(totalSeconds % 60).padStart(2, "0");

  return hours > 0 ? `${hours}:${String(mins).padStart(2, "0")}:${secs}` : `${mins}:${secs}`;
}
