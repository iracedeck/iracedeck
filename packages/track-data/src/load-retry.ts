/**
 * When a loader that could not read its file is asked again (issues #1112,
 * #1081): the one back-off behind the pit-lane landmarks' load and the fuel
 * history's. It reads no clock: every `now` is the caller's, epoch ms.
 */

/** A pending retry of a load whose loader answered "not readable yet". */
export type LoadRetry = {
  /** How many asks in a row answered unavailable. */
  attempts: number;
  /** The `now` of the last ask, epoch ms. */
  since: number;
  /** How long after {@link since} the loader is asked again. */
  delayMs: number;
};

/**
 * The first wait before such a loader is asked again, in milliseconds. Each
 * further unavailable answer in a row doubles it, up to
 * {@link LOAD_RETRY_MAX_MS}. A reasoned default: a scanner or a backup holds a
 * file for a moment, so the first retry comes soon, while a file that stays
 * locked is asked about at most once a minute.
 */
export const LOAD_RETRY_MS = 5_000;

/** The longest wait between two asks of a loader that keeps answering unavailable. */
export const LOAD_RETRY_MAX_MS = 60_000;

/**
 * Whether a pending retry may ask the loader now: its delay has passed since
 * the last ask, or the clock went back before that ask (a wall-clock
 * adjustment, which would otherwise postpone the retry by as much). Never on
 * a `now` that is not a finite number.
 */
export function isLoadRetryDue(retry: LoadRetry, now: number): boolean {
  if (!Number.isFinite(now)) return false;

  return !Number.isFinite(retry.since) || now < retry.since || now - retry.since >= retry.delayMs;
}

/** The retry after one more unavailable answer at `now`: the wait doubles per answer in a row, capped. */
export function nextLoadRetry(previous: LoadRetry | null, now: number): LoadRetry {
  const attempts = (previous?.attempts ?? 0) + 1;

  return {
    attempts,
    since: now,
    delayMs: Math.min(LOAD_RETRY_MAX_MS, LOAD_RETRY_MS * 2 ** Math.min(attempts - 1, 16)),
  };
}
