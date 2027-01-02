/**
 * Pure gap-math primitives (issue #933): crossing-time traces, class-standings
 * neighbor resolution, and trend classification. Stateless — the caller
 * owns the rolling traces; these functions only read/append.
 *
 * The gap model is forward-only: the gap from a chasing car to the car ahead
 * is "how long ago did the car ahead cross the chaser's current position",
 * read from the ahead car's progress→time trace. There is deliberately no
 * ±half-lap wrapping delta anywhere in this module — a wrap-relative delta
 * returns the complement (a plausible-looking, wrong number) whenever the
 * standings neighbor is more than half a lap away on track.
 */

/** One recorded point of a car's progress (laps, whole laps + lap fraction) at a session time (s). */
export type ProgressSample = { progress: number; time: number };

/** Rolling per-car trace, ascending by progress. Owned by the caller. */
export type ProgressTrace = ProgressSample[];

/** A {@link ProgressTrace} as a reader takes it: neither the trace nor a sample may be written. */
export type ReadonlyProgressTrace = readonly Readonly<ProgressSample>[];

/** How much history each trace keeps, in laps. Covers same-lap gaps plus margin. */
export const GAP_TRACE_SPAN_LAPS = 1.15;

/**
 * Minimum progress advance between recorded samples, in laps. 0.002 lap is
 * ~12 m on a 6 km track — linear interpolation between samples this close is
 * comfortably inside the ±0.1 s accuracy target at racing speeds.
 */
export const GAP_TRACE_MIN_STEP = 0.002;

/**
 * Largest forward progress step, in laps, that can be a car actually driving
 * between two recorded samples. Samples land ~every {@link GAP_TRACE_MIN_STEP}
 * lap while a car is in the world, so a bigger jump means the car was ABSENT
 * (towing, teleported to the pit stall, a multi-second gap in the readings) and the
 * span between the two samples was never driven.
 */
export const GAP_TRACE_MAX_STEP = 0.05;

/**
 * What {@link appendProgressSample} did with a reading (issue #1572):
 * `"appended"` — recorded after the last sample, or as the first of an empty
 * trace; `"skipped"` — within {@link GAP_TRACE_MIN_STEP} of the last sample,
 * so not recorded; `"reset"` — a discontinuity emptied the trace and the
 * reading started it again. `"reset"` proves the car's motion was not
 * continuous since its last sample, the one definition of absence the gaps
 * use too. Its absence proves nothing about a tick the reading was never
 * taken on: a caller that needs continuity from one tick to the next must
 * also know that no tick was missed in between.
 */
export type ProgressSampleVerdict = "appended" | "skipped" | "reset";

/**
 * Append a progress sample to a trace, keeping it ascending and pruned to
 * {@link GAP_TRACE_SPAN_LAPS}. A DISCONTINUITY in either direction — a
 * backwards jump (tow, teleport, session reset) or a forward jump past
 * {@link GAP_TRACE_MAX_STEP} (a car towed to a pit stall further around the
 * lap, or a long gap in the readings) — resets the trace. Stale samples across a
 * discontinuity would lie about crossing times: `crossingTimeAt` interpolates
 * linearly between adjacent samples, so a lookup landing inside an undriven
 * span would return a time off by the whole absence.
 *
 * @returns what was done with the reading ({@link ProgressSampleVerdict})
 */
export function appendProgressSample(trace: ProgressTrace, progress: number, time: number): ProgressSampleVerdict {
  const last = trace.length > 0 ? trace[trace.length - 1] : undefined;
  let verdict: ProgressSampleVerdict = "appended";

  if (last !== undefined) {
    const step = progress - last.progress;

    if (step < -GAP_TRACE_MIN_STEP || step > GAP_TRACE_MAX_STEP) {
      trace.length = 0;
      verdict = "reset";
    } else if (step < GAP_TRACE_MIN_STEP) {
      return "skipped";
    }
  }

  trace.push({ progress, time });

  const minProgress = progress - GAP_TRACE_SPAN_LAPS;
  let drop = 0;

  while (drop < trace.length - 1 && trace[drop]!.progress < minProgress) drop++;

  if (drop > 0) trace.splice(0, drop);

  return verdict;
}

/**
 * Session time (s) at which the traced car crossed `progress`, linearly
 * interpolated between the bracketing samples. `null` when neither the trace
 * nor `current` covers the point — callers fall back (cold start) rather than
 * extrapolate.
 *
 * @param current - Where the car is now and when that was read. The trace takes
 * a sample only every {@link GAP_TRACE_MIN_STEP}, so the car is usually a little
 * past the last one; with this, the stretch in between can be read too (#2133)
 */
export function crossingTimeAt(
  trace: ReadonlyProgressTrace,
  progress: number,
  current?: Readonly<ProgressSample>,
): number | null {
  if (trace.length === 0) return null;

  const last = trace[trace.length - 1]!;

  if (progress < trace[0]!.progress) return null;

  if (progress > last.progress) {
    // Further on than a car drives between two samples, it was away in between.
    if (current === undefined || progress > current.progress) return null;

    if (current.progress - last.progress > GAP_TRACE_MAX_STEP) return null;

    return interpolateTime(last, current, progress);
  }

  // Binary search for the last sample with sample.progress <= progress.
  let lo = 0;
  let hi = trace.length - 1;

  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;

    if (trace[mid]!.progress <= progress) lo = mid;
    else hi = mid - 1;
  }

  const a = trace[lo]!;

  if (a.progress === progress || lo === trace.length - 1) return a.time;

  return interpolateTime(a, trace[lo + 1]!, progress);
}

/** The time at `progress` on a straight line from one sample to the next. */
function interpolateTime(from: Readonly<ProgressSample>, to: Readonly<ProgressSample>, progress: number): number {
  const span = to.progress - from.progress;

  if (span <= 0) return from.time;

  return from.time + ((progress - from.progress) / span) * (to.time - from.time);
}

/** Class-standings neighbor car indices; `-1` = no such car. */
export type StandingsNeighbors = {
  /** Car one class position ahead of `carIdx`. */
  aheadIdx: number;
  /** Car one class position behind `carIdx`. */
  behindIdx: number;
  /** Best-ranked car in the player's class (the player itself when leading). */
  leaderIdx: number;
};

const NO_NEIGHBORS: StandingsNeighbors = { aheadIdx: -1, behindIdx: -1, leaderIdx: -1 };

/**
 * Resolve the player's class-standings neighbors from the canonical order.
 *
 * `positions` is the 1-based overall rank array indexed by carIdx (`0` =
 * unclassified) — always the canonical live order per
 * `.claude/rules/race-positions.md`, never a local recomputation. Class
 * membership comes from `carIdxClass`, each car's class id. `excluded` removes the pace
 * cars explicitly — the canonical order itself carries no pace-car filter, so
 * relying on class-id conventions alone is not a guarantee (issue #933).
 */
export function resolveClassNeighbors(
  positions: readonly number[],
  carIdxClass: readonly (number | string | undefined)[] | undefined,
  carIdx: number,
  excluded?: ReadonlySet<number>,
): StandingsNeighbors {
  if (!Array.isArray(carIdxClass)) return { ...NO_NEIGHBORS };

  if (carIdx < 0 || carIdx >= positions.length) return { ...NO_NEIGHBORS };

  const myRank = positions[carIdx];

  if (myRank === undefined || myRank <= 0) return { ...NO_NEIGHBORS };

  const myClass = carIdxClass[carIdx];

  if (myClass === undefined) return { ...NO_NEIGHBORS };

  let aheadIdx = -1;
  let aheadRank = -1;
  let behindIdx = -1;
  let behindRank = Number.POSITIVE_INFINITY;
  let leaderIdx = carIdx;
  let leaderRank = myRank;

  for (let i = 0; i < positions.length; i++) {
    if (i === carIdx || excluded?.has(i)) continue;

    const rank = positions[i];

    if (rank === undefined || rank <= 0 || carIdxClass[i] !== myClass) continue;

    if (rank < myRank && rank > aheadRank) {
      aheadRank = rank;
      aheadIdx = i;
    }

    if (rank > myRank && rank < behindRank) {
      behindRank = rank;
      behindIdx = i;
    }

    if (rank < leaderRank) {
      leaderRank = rank;
      leaderIdx = i;
    }
  }

  return { aheadIdx, behindIdx, leaderIdx };
}

/**
 * A car's recent progress rate (laps per second) over roughly the trailing
 * `windowSeconds` of session time, anchored on `now` — NOT on the trace's last
 * sample, so a stopped car (whose trace stops growing) decays toward 0 as
 * time passes instead of reporting its old racing pace. `null` when the
 * trace doesn't reach back far enough to measure.
 */
export function recentProgressRate(
  trace: ReadonlyProgressTrace | undefined,
  currentProgress: number,
  now: number,
  windowSeconds: number,
): number | null {
  if (!trace || trace.length === 0) return null;

  const cutoff = now - windowSeconds;
  let ref: Readonly<ProgressSample> | null = null;

  for (let i = trace.length - 1; i >= 0; i--) {
    if (trace[i]!.time <= cutoff) {
      ref = trace[i]!;
      break;
    }
  }

  if (ref === null) return null;

  const dt = now - ref.time;

  if (dt <= 0) return null;

  return Math.max(0, (currentProgress - ref.progress) / dt);
}

/** Direction the gap is moving. "closing" = shrinking, "opening" = growing. */
export type GapTrendDirection = "closing" | "opening" | "steady";

/**
 * Classify a gap change (seconds; negative = the gap shrank) against a
 * deadband. Returns `null` for missing/non-finite input so callers can
 * distinguish "no data" from "steady".
 */
export function classifyGapTrend(deltaSeconds: number | null, deadbandSeconds: number): GapTrendDirection | null {
  if (deltaSeconds === null || !Number.isFinite(deltaSeconds)) return null;

  if (deltaSeconds < -deadbandSeconds) return "closing";

  if (deltaSeconds > deadbandSeconds) return "opening";

  return "steady";
}

/**
 * Whole laps the ahead car is up on the behind car (`0` = same racing lap).
 * Both are total progress: laps completed plus the lap fraction, the same
 * count the race order is ranked by.
 */
export function lapDeltaBetween(progressAhead: number, progressBehind: number): number {
  // Epsilon guards the exact-lap boundary: 8.2 − 5.2 is 2.999… in IEEE floats
  // and must still count as 3 laps.
  return Math.max(0, Math.floor(progressAhead - progressBehind + 1e-9));
}
