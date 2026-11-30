/**
 * The write discipline's retry schedule (#1741, from the settings store).
 *
 * A failed write (Windows EPERM/EBUSY on the rename while an AV scanner,
 * backup agent or indexer holds the file) is retried on this schedule; what a
 * store does with the payload meanwhile and after the last delay is its own
 * (the settings store keeps it PENDING for a later save and the shutdown
 * flush), so a transient lock never silently loses the newest change.
 */
export const WRITE_RETRY_DELAYS_MS: readonly number[] = [1_000, 2_000, 5_000, 10_000, 30_000];
