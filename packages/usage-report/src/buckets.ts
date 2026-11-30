/**
 * Length buckets (spec §3): the one place a duration becomes a wire value, so
 * the client's scheduled, driven and session-length values cannot disagree
 * about an edge.
 */
import type { LengthBucket, ScheduledLength } from "./vocabulary.js";

/** Each bucket's lower edge in seconds, longest first; a bucket holds `[edge, next edge)`. */
const BUCKET_EDGES: ReadonlyArray<readonly [number, LengthBucket]> = [
  [6 * 60 * 60, "gt6h"],
  [3 * 60 * 60, "3-6h"],
  [90 * 60, "90m-3h"],
  [45 * 60, "45-90m"],
  [20 * 60, "20-45m"],
  [0, "lt20m"],
];

/**
 * The length bucket of a duration. Lower edges are inclusive: 19:59 is
 * `lt20m`, 20:00 is `20-45m`, and 6 h or more is `gt6h`.
 *
 * @throws RangeError when `seconds` is negative, NaN or infinite: a caller
 *   with no finite length has `unlimited` or no session, not a bucket.
 */
export function bucketSeconds(seconds: number): LengthBucket {
  if (!Number.isFinite(seconds) || seconds < 0) {
    throw new RangeError(`Not a duration in seconds: ${seconds}`);
  }

  for (const [edge, bucket] of BUCKET_EDGES) {
    if (seconds >= edge) return bucket;
  }

  // Unreachable: the last edge is 0 and `seconds` is a non-negative number.
  return "lt20m";
}

/** A session's scheduled limits, as the sim-neutral session descriptor carries them (`null` for none). */
export type ScheduledLimits = {
  readonly scheduledSeconds: number | null;
  readonly scheduledLaps: number | null;
};

function isPositiveFinite(value: number | null): value is number {
  return value !== null && Number.isFinite(value) && value > 0;
}

/**
 * A session's scheduled length value, known when the session opens:
 *
 * - a time limit (a positive, finite `scheduledSeconds`) gives its bucket,
 *   whether or not the session also has a lap limit, since the time is then
 *   the longest it can run;
 * - otherwise a lap limit (a positive, finite `scheduledLaps`) gives
 *   `laps-only`;
 * - otherwise, neither limit, `unlimited`.
 *
 * Zero, negative and non-finite limits count as no limit: the descriptor says
 * "none" as `null`, and a sim writing 0 for it means the same.
 */
export function scheduledLengthKey(limits: ScheduledLimits): ScheduledLength {
  if (isPositiveFinite(limits.scheduledSeconds)) return bucketSeconds(limits.scheduledSeconds);

  if (isPositiveFinite(limits.scheduledLaps)) return "laps-only";

  return "unlimited";
}
