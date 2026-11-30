/** The endpoint's notion of now, injected so the tests run on a fake clock. */
export interface Clock {
  /** Milliseconds since the epoch. */
  now(): number;
}

export const systemClock: Clock = { now: () => Date.now() };

const DAY_MS = 24 * 60 * 60 * 1000;

/** The UTC calendar day of `epochMs`, `YYYY-MM-DD`. */
export function utcDate(epochMs: number): string {
  return new Date(epochMs).toISOString().slice(0, 10);
}

/** The UTC day `days` after (negative: before) the `YYYY-MM-DD` day `date`. */
export function addDays(date: string, days: number): string {
  return utcDate(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS);
}

/** The Monday of the ISO week holding the UTC day of `epochMs`, `YYYY-MM-DD`. */
export function isoWeekMonday(epochMs: number): string {
  const today = utcDate(epochMs);
  // getUTCDay: Sunday 0 … Saturday 6; the ISO week starts on Monday.
  const daysSinceMonday = (new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7;

  return addDays(today, -daysSinceMonday);
}
