/**
 * The rate a gap changes from one lap to the next (issue #1285): each
 * checkpoint's gap against the gap at the same spot one lap earlier, so what
 * the two cars gain and lose on each other within a lap cancels out. This is
 * what a call about the battle reads; the display trend (`gap-trend.ts`)
 * measures one part of the lap.
 *
 * Which laps may be recorded is the caller's to decide: the opening lap and the
 * lap after a restart are not laps a later one can be compared with.
 */
import { GAP_TREND_MAX_RATE_S_PER_LAP, GAP_TREND_MAX_STEP_LAPS, type GapCheckpoint } from "./gap-trend.js";

/**
 * Lap-over-lap gap changes averaged into the lap rate (issue #1285): the last
 * 10 checkpoints, 0.2 lap of track.
 */
export const GAP_LAP_RATE_WINDOW_SAMPLES = 10;
/** Lap-over-lap changes required before the lap rate reads anything but null. */
export const GAP_LAP_RATE_MIN_SAMPLES = 5;

/** One pair's lap history and its recent lap-over-lap changes. */
export type LapRateChain = {
  /** The checkpoints of a little over the last lap, ascending by progress. */
  history: GapCheckpoint[];
  /** The latest lap-over-lap changes (s/lap; negative = closing), oldest first. */
  changes: number[];
};

/** An empty lap-rate chain. */
export function createLapRateChain(): LapRateChain {
  return { history: [], changes: [] };
}

/**
 * Clear a chain: the next lap has no rate. An array that is already empty is
 * kept, since callers clear on every tick of a caution; a full one is replaced,
 * never truncated in place.
 */
export function resetLapRateChain(chain: LapRateChain): void {
  if (chain.history.length > 0) chain.history = [];

  if (chain.changes.length > 0) chain.changes = [];
}

/**
 * Record one checkpoint and fold its lap-over-lap change into the chain. The
 * change is this gap minus the gap at `progress − 1`, interpolated between the
 * two readings around that point. The lookup counts only when those two are at
 * most {@link GAP_TREND_MAX_STEP_LAPS} apart, which refuses a comparison across
 * a gap in the readings. The same checkpoint again is ignored.
 */
export function updateLapRateChain(chain: LapRateChain, progress: number, gapSeconds: number): void {
  const last = chain.history.at(-1);

  if (last?.progress === progress) return;

  // The history must not straddle a jump backwards.
  if (last !== undefined && progress < last.progress) resetLapRateChain(chain);

  const { history, changes } = chain;

  // The changes must not straddle a hole in the readings: those before it
  // describe track that is no longer the last 0.2 lap.
  if (last !== undefined && progress - last.progress > GAP_TREND_MAX_STEP_LAPS) changes.length = 0;

  history.push({ progress, gapSeconds });

  // Keep exactly one reading at or before the lookup point: it is the lower
  // bracket now, and every later lookup lies further on.
  const target = progress - 1;

  while (history.length > 1 && history[1]!.progress <= target) history.shift();

  const gapThen = gapAt(history, target);

  if (gapThen === null) {
    // No same-spot reading a lap ago: the older changes describe track that is
    // no longer the last 0.2 lap, so the rate goes dark rather than serve them.
    changes.length = 0;

    return;
  }

  const change = gapSeconds - gapThen;

  // A single absurd change is a data glitch, skipped as the display trend does.
  if (!Number.isFinite(change) || Math.abs(change) > GAP_TREND_MAX_RATE_S_PER_LAP) return;

  changes.push(change);

  while (changes.length > GAP_LAP_RATE_WINDOW_SAMPLES) changes.shift();
}

/**
 * The gap at `target` interpolated from the two readings around it, or null
 * when they don't surround it or are too far apart. The prune in
 * {@link updateLapRateChain} leaves only the first two readings able to.
 */
function gapAt(history: readonly GapCheckpoint[], target: number): number | null {
  if (history.length < 2) return null;

  const a = history[0]!;
  const b = history[1]!;

  if (a.progress > target || b.progress < target) return null;

  const span = b.progress - a.progress;

  if (span <= 0 || span > GAP_TREND_MAX_STEP_LAPS) return null;

  return a.gapSeconds + ((target - a.progress) / span) * (b.gapSeconds - a.gapSeconds);
}

/**
 * The lap rate (s/lap; negative = closing): the mean of the recent changes, or
 * null until there are {@link GAP_LAP_RATE_MIN_SAMPLES}.
 */
export function readLapRate({ changes }: Readonly<LapRateChain>): number | null {
  if (changes.length < GAP_LAP_RATE_MIN_SAMPLES) return null;

  let sum = 0;

  for (const change of changes) sum += change;

  return sum / changes.length;
}
