/**
 * The gap between two cars in time: the crossing time read from the leading
 * car's trace, or the chaser's estimated time to reach a car that is crawling.
 * One reading for every consumer of a pair's gap, so the gap display, the gap
 * calls and the calls about nearby cars say the same thing about the same two
 * cars.
 *
 * **`sessionTime` is when the positions were read**, not when the function is
 * called. A sim may send positions 5 times a second under a clock that runs on
 * between them, and a gap taken with old positions and a newer time is off by
 * the difference.
 */
import { crossingTimeAt, type ReadonlyProgressTrace, recentProgressRate } from "./gap-utils.js";

/**
 * ETA-regime crawl bar (issue #1285): the leading car's recent average speed
 * (progress rate × track length over {@link GAP_RATE_WINDOW_S}) must be
 * below this (m/s, ~29 km/h) as well as below half the chaser's. A 3 s
 * average through a braking zone includes the braking and the exit, so it
 * stays above the apex speed of even a slow hairpin; a wrecked, stopped or
 * limping car falls below it.
 */
export const GAP_ETA_LEADER_CRAWL_MPS = 8;
/** Window (s) for measuring a car's recent progress rate. */
export const GAP_RATE_WINDOW_S = 3;
/**
 * ETA-regime switch (issue #933 follow-up: a stopped player's behind gap
 * froze while the pursuers physically closed): when the LEADING car of a
 * pair is this much slower than the chaser, the crossing-time gap no longer
 * tracks the pair's true time-distance (both `now` and the lookup advance at
 * the chaser's pace), so the gap becomes the chaser's ETA over the
 * separation at its current pace — counting down as it closes. The relative
 * test alone also passes for a leader braking into a hairpin while the
 * chaser is still flat on the straight (issue #1285), so the regime
 * additionally needs the leader under {@link GAP_ETA_LEADER_CRAWL_MPS}.
 */
const GAP_ETA_LEADER_SLOW_FACTOR = 0.5;
/** Minimum chaser rate (laps/s) for the ETA regime — both-cars-stopped stays crossing-time. */
const GAP_ETA_CHASER_MIN_RATE = 0.002;

/** One pair's race gap, and whether it is the chaser-ETA reading rather than the crossing time. */
export type PairGapReading = { gapSeconds: number | null; etaReading: boolean };

/**
 * The race gap from a chasing car to the car it is chasing — ONE reading for
 * every consumer of a pair's gap, so the gap display, the gap callouts and
 * the opponent-flag range (issue #1274) say the same thing about the same two
 * cars.
 *
 * The race form of {@link readGapAt}: progress is total progress
 * (whole laps + lap fraction), one scale for every car, so the
 * leader's trace is read at the chaser's progress and the separation is the
 * progress difference. See {@link readGapAt} for the crossing time and the
 * ETA regime.
 *
 * Pure: reads the traces, never mutates them. `gapSeconds` is `null` when
 * the leader's trace does not cover the chaser's progress and the regime
 * does not engage.
 */
export function readPairGap(
  traces: readonly (ReadonlyProgressTrace | undefined)[],
  leaderIdx: number,
  leaderProgress: number,
  chaserIdx: number,
  chaserProgress: number,
  sessionTime: number,
  trackLengthMeters: number | null,
): PairGapReading {
  return readGapAt({
    leaderTrace: traces[leaderIdx],
    leaderProgress,
    chaserTrace: traces[chaserIdx],
    chaserProgress,
    lookupProgress: chaserProgress,
    separationLaps: leaderProgress - chaserProgress,
    sessionTime,
    trackLengthMeters,
  });
}

/** What {@link readGapAt} reads: the pair's traces, where each car is on its own trace, and where to look. */
export type GapReadingInput = {
  /** The leading car's progress→time trace (undefined = none recorded). */
  leaderTrace: ReadonlyProgressTrace | undefined;
  /** The leading car's progress now, on its own trace's scale: the end of its trace, and for its recent rate. */
  leaderProgress: number;
  /** The chasing car's progress→time trace (undefined = none recorded). */
  chaserTrace: ReadonlyProgressTrace | undefined;
  /** The chasing car's progress now, on its own trace's scale (for its recent rate). */
  chaserProgress: number;
  /** The point on the LEADER's trace where the chaser stands now. */
  lookupProgress: number;
  /** How far ahead of the chaser the leader is, in laps (a negative separation reads as 0). */
  separationLaps: number;
  sessionTime: number;
  trackLengthMeters: number | null;
};

/**
 * The gap from a chasing car to the car it is chasing, with the caller saying
 * where the chaser stands on the leader's trace and how far apart the two are
 * — the one regime rule shared by the race gaps ({@link readPairGap}, where
 * every car's progress is on one lap-count scale) and the track-order gaps
 * outside a race (issue #1515, where each car's trace is keyed on its own
 * odometer, so the caller translates the lookup point onto the leader's
 * scale).
 *
 * Normally the crossing time (issue #933): how long ago the leader crossed
 * the lookup point, read from the leader's trace and, past its last sample,
 * from where the leader is now (#2133), unless it stopped or crawled on that stretch. When the leader is
 * dramatically slower than the chaser AND crawling in absolute terms
 * (stopped, wrecked, limping — the ETA regime, issues #933 and #1285), the
 * crossing time overstates the distance and stops tracking it (both `now`
 * and the lookup advance at the chaser's pace), so the reading becomes the
 * chaser's ETA over the separation at its current pace, which counts down as
 * it closes. The crawl bar keeps a leader braking into a hairpin out of it —
 * there the crossing time is right and the ETA would underestimate it by
 * seconds. No usable track length, no regime. Each car's rate is read from
 * its own trace at its own progress.
 *
 * Pure: reads the traces, never mutates them. `gapSeconds` is `null` when
 * neither the leader's trace nor the stretch from it to the leader covers the
 * lookup point, and the regime does not engage.
 */
export function readGapAt(input: GapReadingInput): PairGapReading {
  const {
    leaderTrace,
    leaderProgress,
    chaserTrace,
    chaserProgress,
    lookupProgress,
    separationLaps,
    sessionTime,
    trackLengthMeters,
  } = input;
  const trackLength =
    typeof trackLengthMeters === "number" && Number.isFinite(trackLengthMeters) && trackLengthMeters > 0
      ? trackLengthMeters
      : null;
  const chaserRate = recentProgressRate(chaserTrace, chaserProgress, sessionTime, GAP_RATE_WINDOW_S);
  const leaderRate = recentProgressRate(leaderTrace, leaderProgress, sessionTime, GAP_RATE_WINDOW_S);

  if (
    chaserRate !== null &&
    chaserRate > GAP_ETA_CHASER_MIN_RATE &&
    leaderRate !== null &&
    leaderRate < chaserRate * GAP_ETA_LEADER_SLOW_FACTOR &&
    trackLength !== null &&
    leaderRate * trackLength < GAP_ETA_LEADER_CRAWL_MPS
  ) {
    return { gapSeconds: Math.max(0, separationLaps) / chaserRate, etaReading: true };
  }

  const leaderNow = droveOn(leaderTrace, leaderProgress, sessionTime, trackLength)
    ? { progress: leaderProgress, time: sessionTime }
    : undefined;
  const crossed = leaderTrace ? crossingTimeAt(leaderTrace, lookupProgress, leaderNow) : null;

  return { gapSeconds: crossed !== null ? Math.max(0, sessionTime - crossed) : null, etaReading: false };
}

/**
 * Whether a car has kept driving since the last sample of its trace. One that
 * stood or crawled since then did not cover the stretch evenly, and its stop
 * would count as gap. Judged on that stretch alone: an average over seconds
 * still says "driving" long after a stop. False without a track length.
 */
function droveOn(
  trace: ReadonlyProgressTrace | undefined,
  progress: number,
  sessionTime: number,
  trackLength: number | null,
): boolean {
  const last = trace?.at(-1);

  if (last === undefined || trackLength === null || sessionTime <= last.time) return false;

  return ((progress - last.progress) * trackLength) / (sessionTime - last.time) >= GAP_ETA_LEADER_CRAWL_MPS;
}

/** One car of a pair on the road, as {@link readRoadGap} reads it. */
export type RoadGapCar = {
  /** The car's progress→time trace, on its own scale (undefined = none recorded). */
  trace: ReadonlyProgressTrace | undefined;
  /** The car's progress now, on that same scale. */
  progress: number;
};

/**
 * The gap between two cars in road order, however many laps apart they are:
 * the road form of {@link readGapAt}. Each car's progress may be on a scale of
 * its own (a lap count a lap up or down, or an odometer), so the place where
 * the chaser stands is found on the leader's trace as the leader's own
 * progress less the stretch of road between the two.
 *
 * Shared by the track-order gaps outside a race (`track-gaps.ts`, issue
 * #1515) and the cars around the player (`road-cars.ts`, issue #1981).
 *
 * @param separationLaps - The forward lap fraction from the chaser to the leader, across the line when it lies between them
 */
export function readRoadGap(
  leader: RoadGapCar,
  chaser: RoadGapCar,
  separationLaps: number,
  sessionTime: number,
  trackLengthMeters: number | null,
): PairGapReading {
  const { gapSeconds, etaReading } = readGapAt({
    leaderTrace: leader.trace,
    leaderProgress: leader.progress,
    chaserTrace: chaser.trace,
    chaserProgress: chaser.progress,
    lookupProgress: leader.progress - separationLaps,
    separationLaps,
    sessionTime,
    trackLengthMeters,
  });

  return { gapSeconds: gapSeconds !== null && Number.isFinite(gapSeconds) ? gapSeconds : null, etaReading };
}
