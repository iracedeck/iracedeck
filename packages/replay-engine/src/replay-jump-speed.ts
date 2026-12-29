/**
 * The speed a replay jump leaves the replay at (#1276): the **Replay jump
 * playback** global setting, and the speed it resolves to. Its own module so
 * that both the jump sequence (`replay-jump-playback.ts`) and the replay
 * command gate (`replay-command-gate.ts`, #1430), which applies the same step
 * after a search that waited behind a jump, read one rule without importing
 * each other.
 */
import { parseReplayJumpPlayback, type ReplayJumpPlayback } from "@iracedeck/app-constants";

import { engineEnv } from "./replay-engine-env.js";

/** A replay speed in the units `setPlaySpeed` takes: in slow motion `speed` is the divisor (5 = 1/5x). 0 is paused. */
export interface ReplaySpeed {
  readonly speed: number;
  readonly slowMotion: boolean;
}

export const PAUSED: ReplaySpeed = { speed: 0, slowMotion: false };
export const NORMAL_SPEED: ReplaySpeed = { speed: 1, slowMotion: false };

/** The live **Replay jump playback** setting; anything unreadable is `remember`. */
export function readReplayJumpPlayback(): ReplayJumpPlayback {
  return parseReplayJumpPlayback(engineEnv().settings.replayJumpPlayback());
}

/**
 * @internal Exported for testing
 *
 * The speed a jump should leave the replay at.
 */
export function resolveReplayJumpSpeed(mode: ReplayJumpPlayback, captured: ReplaySpeed): ReplaySpeed {
  switch (mode) {
    case "play":
      return NORMAL_SPEED;
    case "stopped":
      return PAUSED;
    case "remember":
      return captured;
  }
}

/** How close two speed values must be to count as the same speed. */
const SAME_SPEED_EPSILON = 1e-6;

/**
 * A replay speed as one signed number: 8x is 8, -1/4x (`{ -4, true }`) is
 * -0.25, paused is 0, whatever the slow-motion flag says.
 */
export function speedMultiplier(s: ReplaySpeed): number {
  if (s.speed === 0) return 0;

  return s.slowMotion ? Math.sign(s.speed) / Math.abs(s.speed) : s.speed;
}

/** The whole number that one divided by comes nearest to `size`, a fraction above 0. */
function nearestDivisor(size: number): number {
  const divisor = Math.floor(1 / size);

  return 1 / divisor - size <= size - 1 / (divisor + 1) ? divisor : divisor + 1;
}

/** The fastest iRacing plays, and the slowest it divides by. */
const FASTEST = 16;

/**
 * The replay speed of a signed number ({@link speedMultiplier}), as the nearest
 * one iRacing has: whole speeds up to 16x, and slow motion down to 1/16x.
 */
export function speedFromMultiplier(multiplier: number): ReplaySpeed {
  if (multiplier === 0) return PAUSED;

  const size = Math.abs(multiplier);
  const isFraction = size < 1;
  const steps = Math.min(FASTEST, isFraction ? nearestDivisor(size) : Math.round(size));

  // 0.9 is nearest to 1x, which is no slow motion.
  return { speed: Math.sign(multiplier) * steps, slowMotion: isFraction && steps > 1 };
}

/** Whether two replay speeds are the same speed, whatever shape each was written in. */
export function isSameSpeed(a: ReplaySpeed, b: ReplaySpeed): boolean {
  return Math.abs(speedMultiplier(a) - speedMultiplier(b)) < SAME_SPEED_EPSILON;
}
