/** The endpoint's notion of now, injected so the tests run on a fake clock. */
export interface Clock {
  /** Milliseconds since the epoch. */
  now(): number;
}

export const systemClock: Clock = { now: () => Date.now() };

/**
 * The UTC calendar day of `epochMs`, `YYYY-MM-DD`. The date windows of the
 * report checks are `usage-report`'s, which the client reads too.
 */
export function utcDate(epochMs: number): string {
  return new Date(epochMs).toISOString().slice(0, 10);
}
