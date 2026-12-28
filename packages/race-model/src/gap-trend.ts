/**
 * The smoothed trend of a gap within a lap (issue #933), for display: the gap
 * sampled every {@link GAP_CHECKPOINT_STEP} of the player's progress, the
 * change from one sample to the next folded into an average rate in seconds
 * per lap. It measures one part of the lap, so a call that is about the battle
 * reads the lap rate instead (`lap-rate.ts`).
 */
import { classifyGapTrend, type GapTrendDirection } from "./gap-utils.js";

/** Player-progress spacing (laps) between checkpoints (display-trend samples and lap-history readings). */
export const GAP_CHECKPOINT_STEP = 0.02;
/**
 * Deadband for the continuous display trend, in seconds-per-lap of smoothed
 * gap rate. Rates inside it render "steady".
 */
export const GAP_DISPLAY_TREND_DEADBAND_S = 0.15;
/** EMA smoothing factor for the display gap rate (~0.13 lap of memory). Display only. */
const GAP_TREND_EMA_ALPHA = 0.15;
/** Rate samples required before the display trend classifies. ~0.1 lap. */
const GAP_TREND_MIN_SAMPLES = 5;
/**
 * A sampling break wider than this (laps) restarts the display rate chain,
 * and refuses a lap-history lookup whose bracketing readings are further
 * apart than this.
 */
export const GAP_TREND_MAX_STEP_LAPS = 0.1;
/** Single rate samples (display or lap-over-lap) beyond this (s/lap) are glitches — skipped. */
export const GAP_TREND_MAX_RATE_S_PER_LAP = 20;

/** One gap reading at a point of the player's progress. */
export type GapCheckpoint = { progress: number; gapSeconds: number };

/** One pair's display-trend chain (issue #933), display only. The caller keeps it and resets it when the pair changes. */
export type TrendChain = {
  /** The last checkpoint folded (`progress` on the caller's scale). */
  lastCheckpoint: GapCheckpoint | null;
  /** Smoothed gap rate (s/lap; negative = closing). Null until seeded. */
  ema: number | null;
  /** Consecutive rate samples in the current chain. */
  samples: number;
};

/** An empty display-trend chain. */
export function createTrendChain(): TrendChain {
  return { lastCheckpoint: null, ema: null, samples: 0 };
}

/** Clear a display-trend chain in place. */
export function resetTrendChain(chain: TrendChain): void {
  chain.lastCheckpoint = null;
  chain.ema = null;
  chain.samples = 0;
}

/**
 * Fold one checkpoint into a display-trend chain (s/lap EMA). A step that
 * goes backwards (tow, teleport) or is wider than
 * {@link GAP_TREND_MAX_STEP_LAPS} restarts the chain anchored on this
 * checkpoint; a single absurd rate is skipped as a glitch, and the same
 * checkpoint again is ignored.
 *
 * @param maxRatePerLap - The fastest plausible rate, s/lap. The default suits
 * cars of one class; a pair of different classes on a long lap closes faster
 * than that all lap long, so its caller passes a bound of its own (#1981)
 */
export function updateTrendChain(
  chain: TrendChain,
  progress: number,
  gapSeconds: number,
  maxRatePerLap: number = GAP_TREND_MAX_RATE_S_PER_LAP,
): void {
  const last = chain.lastCheckpoint;

  if (last?.progress === progress) return;

  const checkpoint = { progress, gapSeconds };

  chain.lastCheckpoint = checkpoint;

  if (!last) return;

  const step = progress - last.progress;

  if (step < 0 || step > GAP_TREND_MAX_STEP_LAPS) {
    // Went backwards (tow/teleport) or a wide sampling break — restart the
    // chain anchored on this checkpoint.
    resetTrendChain(chain);
    chain.lastCheckpoint = checkpoint;

    return;
  }

  const ratePerLap = (gapSeconds - last.gapSeconds) / step;

  // A single absurd sample is a data glitch (e.g. a trace discontinuity
  // after a blink) — skip it rather than poisoning the average.
  if (!Number.isFinite(ratePerLap) || Math.abs(ratePerLap) > maxRatePerLap) return;

  // A true rate past the ordinary bound counts as the bound: its direction is
  // what matters, and a huge sample would outweigh the next half lap.
  const sample = Math.max(-GAP_TREND_MAX_RATE_S_PER_LAP, Math.min(GAP_TREND_MAX_RATE_S_PER_LAP, ratePerLap));

  chain.ema = chain.ema === null ? sample : chain.ema + GAP_TREND_EMA_ALPHA * (sample - chain.ema);
  chain.samples++;
}

/** The display trend a chain reads, or null until it holds {@link GAP_TREND_MIN_SAMPLES}. */
export function classifyTrendChain(chain: TrendChain): GapTrendDirection | null {
  return classifyTrendRate(chain.ema, chain.samples);
}

/**
 * The display trend of a smoothed rate and its sample count — the field-level
 * form of {@link classifyTrendChain}, which the race calls on its flat state
 * fields without building a chain object every tick.
 */
export function classifyTrendRate(ema: number | null, samples: number): GapTrendDirection | null {
  if (ema === null || samples < GAP_TREND_MIN_SAMPLES) return null;

  return classifyGapTrend(ema, GAP_DISPLAY_TREND_DEADBAND_S);
}
