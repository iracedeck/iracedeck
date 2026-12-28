/**
 * Whether a gap has been steady long enough to act on (issue #933): one bad
 * reading can show a 2.4 s gap as 0.9 s, and must not make a call.
 *
 * The gap has to hold for a time, not for a number of readings, since one sim
 * reads positions 60 times a second and another 5.
 */

/** A change from one reading to the next beyond this (s) is no real gap: gaps move by hundredths. */
export const GAP_GLITCH_JUMP_S = 0.5;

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
};

/** The steady runs of the gaps to the cars ahead and behind. */
export type GapStabilityState = { ahead: GapStabilitySide; behind: GapStabilitySide };

/** Nothing read yet, on either side. A replay keeps none of it: the gap has to hold again. */
export function createGapStabilityState(): GapStabilityState {
  return { ahead: createSide(), behind: createSide() };
}

function createSide(): GapStabilitySide {
  return { gapSeconds: null, readAt: null, since: null };
}

/** Forget one side's run, in place. */
export function resetGapStability(side: GapStabilitySide): void {
  Object.assign(side, createSide());
}

/**
 * Take one reading of a gap and say whether it has held for
 * {@link GAP_STABLE_SECONDS}. A missing gap ends the run, a jump past
 * {@link GAP_GLITCH_JUMP_S} or a clock that went back starts a new one, and a
 * reading of the same positions again changes nothing.
 *
 * @param readAt - When the positions behind the gap were read (session time, s)
 */
export function stepGapStability(side: GapStabilitySide, gapSeconds: number | null, readAt: number): boolean {
  if (side.readAt !== readAt) {
    const continues =
      gapSeconds !== null &&
      side.gapSeconds !== null &&
      side.readAt !== null &&
      readAt > side.readAt &&
      Math.abs(gapSeconds - side.gapSeconds) <= GAP_GLITCH_JUMP_S;

    if (gapSeconds === null) side.since = null;
    else if (!continues) side.since = readAt;

    side.gapSeconds = gapSeconds;
    side.readAt = readAt;
  }

  return side.since !== null && readAt - side.since >= GAP_STABLE_SECONDS;
}
