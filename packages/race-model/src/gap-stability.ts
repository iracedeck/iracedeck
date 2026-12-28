/**
 * Whether a gap has been steady long enough to act on (issue #933): one bad
 * reading can show a 2.4 s gap as 0.9 s, and must not make a call.
 *
 * The gap has to hold for a time, not for a number of readings, since one sim
 * reads positions 60 times a second and another 5.
 */

/**
 * A reading this far (s) from what the last ones lead to is no real gap. It is
 * measured from the last reading, and from where the gap would be by now had it
 * kept moving as it did over the two steps before ({@link movingRate}): a car that slows for the pits loses seconds of gap in a
 * second, more than this between two readings of a sim that reads 5 times a
 * second, while a bad reading comes out of nowhere at any rate.
 */
export const GAP_GLITCH_JUMP_S = 0.5;

/**
 * The fastest a real gap is expected to move (s per s). Beyond it, the movement
 * between two readings is not taken as where the gap is going: at 60 readings a
 * second, noise of a hundredth already reads as most of a second per second, and
 * a half-second glitch as thirty. A car braking for the pits measured 3.8.
 */
export const GAP_MAX_RATE = 5;

/** Readings further apart than this (s) do not follow from each other: a run starts again after a hole. */
export const GAP_READING_MAX_STEP_S = 0.5;

/**
 * How long (s of session time) a gap must hold before a call may use it. Ten
 * readings at 60 a second are 0.167 s; the bar sits just under that, so
 * rounding in the clock can't cost an eleventh. At 5 a second it is the reading
 * after the first, and a bad one still can't hold: it is a jump both ways.
 */
export const GAP_STABLE_SECONDS = 0.16;

/** What is remembered about one side's gap. */
export type GapStabilitySide = {
  /** The gap at the last reading; null = there was none. */
  gapSeconds: number | null;
  /** When the positions behind the last reading were read (session time, s); null = nothing read yet. */
  readAt: number | null;
  /** When the current steady run began; null = no run. */
  since: number | null;
  /**
   * How fast the gap moved over the last step (s per s, at most
   * {@link GAP_MAX_RATE}); 0 = no step yet, or a jump faster than a real gap
   * moves. A slower jump is kept: at 5 readings a second it may be the start of
   * a fast steady approach, which the next steps then agree with.
   */
  rate: number;
  /** The same over the step before it. */
  earlierRate: number;
};

/** The steady runs of the gaps to the cars ahead and behind. */
export type GapStabilityState = { ahead: GapStabilitySide; behind: GapStabilitySide };

/** Nothing read yet, on either side. A replay keeps none of it: the gap has to hold again. */
export function createGapStabilityState(): GapStabilityState {
  return { ahead: createSide(), behind: createSide() };
}

function createSide(): GapStabilitySide {
  return { gapSeconds: null, readAt: null, since: null, rate: 0, earlierRate: 0 };
}

/** Forget one side's run, in place. */
export function resetGapStability(side: GapStabilitySide): void {
  Object.assign(side, createSide());
}

/**
 * Take one reading of a gap and say whether it has held for
 * {@link GAP_STABLE_SECONDS}. A missing gap ends the run; a jump
 * ({@link GAP_GLITCH_JUMP_S}), a hole in the readings
 * ({@link GAP_READING_MAX_STEP_S}) or a clock that went back starts a new one; a
 * reading of the same positions again changes nothing.
 *
 * @param readAt - When the positions behind the gap were read (session time, s)
 */
export function stepGapStability(side: GapStabilitySide, gapSeconds: number | null, readAt: number): boolean {
  if (side.readAt !== readAt) {
    const step = stepFrom(side, gapSeconds, readAt);

    if (gapSeconds === null) side.since = null;
    else if (step === null || step.isJump) side.since = readAt;

    side.earlierRate = step === null ? 0 : side.rate;
    side.rate = step?.rate ?? 0;

    side.gapSeconds = gapSeconds;
    side.readAt = readAt;
  }

  return side.since !== null && readAt - side.since >= GAP_STABLE_SECONDS;
}

/** The step from the last reading to this one, or `null` when this one does not follow from it in time. */
function stepFrom(
  side: GapStabilitySide,
  gapSeconds: number | null,
  readAt: number,
): { rate: number; isJump: boolean } | null {
  if (gapSeconds === null || side.gapSeconds === null || side.readAt === null || readAt <= side.readAt) return null;

  const elapsed = readAt - side.readAt;

  if (elapsed > GAP_READING_MAX_STEP_S) return null;

  const moved = gapSeconds - side.gapSeconds;
  const isJump =
    Math.abs(moved) > GAP_GLITCH_JUMP_S && Math.abs(moved - movingRate(side) * elapsed) > GAP_GLITCH_JUMP_S;

  const rate = moved / elapsed;

  if (isJump) return { isJump, rate: Math.abs(rate) <= GAP_MAX_RATE ? rate : 0 };

  return { isJump, rate: Math.min(GAP_MAX_RATE, Math.max(-GAP_MAX_RATE, rate)) };
}

/**
 * How fast the gap is taken to be moving: what its last two steps agree on. One
 * step alone may be the first half of a bad reading that arrives in two.
 */
function movingRate({ rate, earlierRate }: GapStabilitySide): number {
  if (rate * earlierRate <= 0) return 0;

  return Math.abs(rate) < Math.abs(earlierRate) ? rate : earlierRate;
}
