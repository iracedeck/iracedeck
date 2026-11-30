/**
 * Time, injected. Nothing in this package reads `Date.now()` or
 * `performance.now()` itself: every class takes a {@link Clock} (and the
 * service an {@link ElapsedClock} for its intervals), so the tests run on fake
 * ones and the day, the week and the one-second tick sampling are exact.
 *
 * Every date here is a UTC calendar day (`YYYY-MM-DD`): the install report
 * covers a UTC day and the session report names the Monday of the UTC ISO week
 * the session ended in (spec §3).
 */

/** Where the current time comes from. */
export interface Clock {
  /** Milliseconds since the epoch, as `Date.now()` gives them. */
  now(): number;
}

/** The real clock. */
export const systemClock: Clock = { now: () => Date.now() };

/**
 * Where elapsed time comes from: a monotonic millisecond count, unmoved when
 * the wall clock is set. For intervals ("every five minutes"); the {@link Clock}
 * stays the source of every date and every wall-clock deadline.
 */
export interface ElapsedClock {
  /** Milliseconds from an arbitrary origin, never going back. */
  now(): number;
}

/** The real elapsed clock: `performance.now()`. */
export const systemElapsedClock: ElapsedClock = { now: () => performance.now() };

/** One day in milliseconds. */
export const DAY_MS = 24 * 60 * 60 * 1000;

/** The start (00:00 UTC) of the day `ms` falls in. */
export function utcDayStart(ms: number): number {
  return Math.floor(ms / DAY_MS) * DAY_MS;
}

/** The UTC calendar day `ms` falls in, `YYYY-MM-DD`. */
export function utcDateOf(ms: number): string {
  return new Date(utcDayStart(ms)).toISOString().slice(0, 10);
}

/** The start (00:00 UTC) of a `YYYY-MM-DD` day. */
export function utcDateStart(date: string): number {
  return Date.parse(`${date}T00:00:00Z`);
}

/** `date` moved by `days` (negative for earlier), `YYYY-MM-DD`. */
export function addDays(date: string, days: number): string {
  return utcDateOf(utcDateStart(date) + days * DAY_MS);
}

/** The Monday of the ISO week (Monday to Sunday, UTC) that `ms` falls in, `YYYY-MM-DD`. */
export function isoWeekMonday(ms: number): string {
  const start = utcDayStart(ms);
  const daysSinceMonday = (new Date(start).getUTCDay() + 6) % 7;

  return utcDateOf(start - daysSinceMonday * DAY_MS);
}
