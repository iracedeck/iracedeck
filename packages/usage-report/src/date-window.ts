/**
 * The report dates the endpoint accepts (spec §8 step 4). The endpoint skips
 * a report outside them, and the client never queues one and drops one at
 * every cap pass, both from these constants and functions, so the two cannot
 * disagree about which reports are worth sending.
 *
 * Every date is a UTC calendar day, `YYYY-MM-DD`, which compares as a string.
 * A session report's week is the Monday of its ISO week (the schema holds
 * that), so a week window is a window of Mondays.
 */

export const REPORT_DATE_WINDOW = Object.freeze({
  /** An install report's date is at most this many days before today. */
  installMaxAgeDays: 14,
  /** A session report's week is a Monday at most this many weeks before this week's. */
  sessionMaxAgeWeeks: 3,
  /**
   * How far ahead of the endpoint's clock a client's may run: an install date
   * up to tomorrow, a session week up to the Monday of tomorrow's week (next
   * Monday only on a Sunday). The client dates its reports by its own clock,
   * so it allows none.
   */
  clockSkewDays: 1,
});

/** The dates a window takes, both ends included. */
export interface DateWindow {
  readonly oldest: string;
  readonly newest: string;
}

const DAY_MS = 24 * 60 * 60 * 1000;

const startOf = (date: string): number => Date.parse(`${date}T00:00:00Z`);

const dateOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

const addDays = (date: string, days: number): string => dateOf(startOf(date) + days * DAY_MS);

/** The Monday of the ISO week (Monday to Sunday) holding `date`. */
const mondayOf = (date: string): string => addDays(date, -((new Date(startOf(date)).getUTCDay() + 6) % 7));

/**
 * The install report dates accepted on `today` (UTC): from
 * {@link REPORT_DATE_WINDOW.installMaxAgeDays} days before it to `skewDays`
 * after it.
 */
export function installDateWindow(today: string, skewDays = 0): DateWindow {
  return { oldest: addDays(today, -REPORT_DATE_WINDOW.installMaxAgeDays), newest: addDays(today, skewDays) };
}

/**
 * The session report weeks accepted on `today` (UTC): from
 * {@link REPORT_DATE_WINDOW.sessionMaxAgeWeeks} weeks before this week's
 * Monday to the Monday of the week `skewDays` after today.
 */
export function sessionWeekWindow(today: string, skewDays = 0): DateWindow {
  return {
    oldest: addDays(mondayOf(today), -7 * REPORT_DATE_WINDOW.sessionMaxAgeWeeks),
    newest: mondayOf(addDays(today, skewDays)),
  };
}

/** Whether `date` (`YYYY-MM-DD`) is in `window`, both ends included. */
export function isInDateWindow(date: string, window: DateWindow): boolean {
  return date >= window.oldest && date <= window.newest;
}
