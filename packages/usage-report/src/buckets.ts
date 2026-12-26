/**
 * Length buckets, the scheduled minutes, the driven minutes, the lap limit
 * (spec §3) and the ranges of a race's stops and incidents (#1883): the one
 * place a duration, a limit or a count becomes a wire value, so the client's
 * scheduled, driven and session-length values cannot disagree about an edge.
 */
import {
  DRIVEN_MINUTES_STEP,
  DRIVEN_NONE,
  type DrivenMinutes,
  type IncidentRange,
  type LengthBucket,
  MAX_DRIVEN_MINUTES,
  MAX_SCHEDULED_LAPS,
  MAX_SCHEDULED_MINUTES,
  MIN_SCHEDULED_MINUTES,
  SCHEDULED_MINUTES_STEP,
  type ScheduledLength,
  type ScheduledMinutes,
  type StopRange,
} from "./vocabulary.js";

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
 * A positive scheduled time in whole minutes, rounded to the nearest
 * {@link SCHEDULED_MINUTES_STEP} (half up: 7:29 is 5, 7:30 is 10, 22:30 is
 * 25), then held to [{@link MIN_SCHEDULED_MINUTES},
 * {@link MAX_SCHEDULED_MINUTES}]: a limit under 2:30 is 5, never 0, since 0
 * would read as no limit, which `laps-only` and `unlimited` say; a limit of a
 * week or more is a week.
 *
 * @throws RangeError when `seconds` is not positive and finite: a session with
 *   no time limit is `laps-only` or `unlimited`, not a number of minutes.
 */
export function roundScheduledMinutes(seconds: number): number {
  if (!isPositiveFinite(seconds)) {
    throw new RangeError(`Not a scheduled time in seconds: ${seconds}`);
  }

  // In seconds, so a half step is an exact binary fraction: 150 / 300 is 0.5.
  const stepSeconds = SCHEDULED_MINUTES_STEP * 60;
  const rounded = Math.round(seconds / stepSeconds) * SCHEDULED_MINUTES_STEP;

  return Math.min(MAX_SCHEDULED_MINUTES, Math.max(MIN_SCHEDULED_MINUTES, rounded));
}

/**
 * A session's scheduled length as the session report carries it, known when
 * the session opens:
 *
 * - a time limit (a positive, finite `scheduledSeconds`) gives its minutes
 *   ({@link roundScheduledMinutes}), whether or not the session also has a lap
 *   limit, since the time is then the longest it can run;
 * - otherwise a lap limit (a positive, finite `scheduledLaps`) gives
 *   `laps-only`;
 * - otherwise, neither limit, `unlimited`.
 *
 * Zero, negative and non-finite limits count as no limit: the descriptor says
 * "none" as `null`, and a sim writing 0 for it means the same.
 */
export function scheduledMinutesOf(limits: ScheduledLimits): ScheduledMinutes {
  if (isPositiveFinite(limits.scheduledSeconds)) return roundScheduledMinutes(limits.scheduledSeconds);

  if (isPositiveFinite(limits.scheduledLaps)) return "laps-only";

  return "unlimited";
}

/**
 * The install report's value of a session report's scheduled length: the
 * bucket of its minutes, or the untimed word as it is. Every install report
 * value is derived from the session report's minutes, so the bucket a session
 * is tallied under is a function of its row, as it was when the row carried
 * the bucket itself.
 */
export function scheduledLengthOf(scheduled: ScheduledMinutes): ScheduledLength {
  return typeof scheduled === "number" ? bucketSeconds(scheduled * 60) : scheduled;
}

/**
 * A session's scheduled length value, the install report's session length key
 * and tally: the bucket of its reported minutes ({@link scheduledMinutesOf}),
 * so its edges apply to the rounded minutes (a 43-minute limit reports 45 and
 * is `45-90m`), or `laps-only` / `unlimited`.
 */
export function scheduledLengthKey(limits: ScheduledLimits): ScheduledLength {
  return scheduledLengthOf(scheduledMinutesOf(limits));
}

/** The least on-track time, in seconds, that is reported as driven minutes rather than `none`. */
export const MIN_DRIVEN_SECONDS = 60;

/**
 * A session's driven time as the session report carries it (#1933): `none`
 * under {@link MIN_DRIVEN_SECONDS} on track, otherwise the minutes rounded UP
 * to a multiple of {@link DRIVEN_MINUTES_STEP} (1:00 to 5:00 is 5, 5:00.001 is
 * 10), held to {@link MAX_DRIVEN_MINUTES}. Rounding up, so a minute on track
 * always counts: a short run never reads as less than it was. In seconds, so a
 * whole step is exact: 300 / 300 is 1.
 *
 * Whether the session is a replay (always `none`) is the caller's to decide.
 *
 * @throws RangeError when `seconds` is negative, NaN or infinite.
 */
export function drivenMinutesOf(seconds: number): DrivenMinutes {
  if (!Number.isFinite(seconds) || seconds < 0) {
    throw new RangeError(`Not a driven time in seconds: ${seconds}`);
  }

  if (seconds < MIN_DRIVEN_SECONDS) return DRIVEN_NONE;

  const stepSeconds = DRIVEN_MINUTES_STEP * 60;
  const rounded = Math.ceil(seconds / stepSeconds) * DRIVEN_MINUTES_STEP;

  return Math.min(MAX_DRIVEN_MINUTES, rounded);
}

/**
 * The length bucket of a session report's driven time, or `null` for `none`:
 * the bucket of its reported minutes, so a value read back from a row buckets
 * the same as it did when the client built it.
 */
export function drivenBucketOf(driven: DrivenMinutes): LengthBucket | null {
  return typeof driven === "number" ? bucketSeconds(driven * 60) : null;
}

/**
 * A session's lap limit as the session report carries it (#1933): a
 * positive, finite `scheduledLaps` rounded to a whole lap and held to
 * [1, {@link MAX_SCHEDULED_LAPS}]; otherwise `null`. It answers non-null for
 * exactly the limits {@link scheduledMinutesOf} counts as a lap limit, so a
 * report is `laps-only` only with a lap count and `unlimited` only without.
 */
export function scheduledLapsOf(limits: ScheduledLimits): number | null {
  if (!isPositiveFinite(limits.scheduledLaps)) return null;

  return Math.min(MAX_SCHEDULED_LAPS, Math.max(1, Math.round(limits.scheduledLaps)));
}

/** How many stops of a race did something, as the session report says it (#1883). Expects a whole number of at least 0. */
export function stopRangeOf(count: number): StopRange {
  if (count >= 3) return "3+";

  if (count === 2) return "2";

  return count === 1 ? "1" : "none";
}

/** Roughly how many incidents of one value a race had, as the session report says it (#1883). Expects a whole number of at least 0. */
export function incidentRangeOf(count: number): IncidentRange {
  if (count >= 3) return "3+";

  return count >= 1 ? "1-2" : "none";
}
