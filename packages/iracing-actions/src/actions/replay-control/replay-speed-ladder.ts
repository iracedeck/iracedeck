/**
 * Replay Control dial — the speeds a turn of Speed Control walks (#1316): the
 * magnitudes ticked in `dial.speedStops`, mirrored round a pause. A speed is
 * one signed number, as the state has it: 4 is 4x, -0.25 is a quarter
 * backwards, 0 is paused. Pure.
 */
import { parsePlaybackSpeed } from "@iracedeck/app-constants";

import { SPEED_STOP_TOKENS, type SpeedStops } from "./replay-control-dial-settings.js";

/** How close two speeds must be to count as the same. The nearest two a sim plays, 1/16x and 1/17x, are 0.0037 apart. */
const SAME_SPEED_EPSILON = 1e-6;

/** Which way a turn goes: 1 is clockwise, toward the fastest forward, -1 counter-clockwise. */
export type LadderDirection = 1 | -1;

/**
 * The stops, slowest number first: every ticked magnitude backwards, fastest
 * first, then a pause, then the same magnitudes forward. A pause is always a
 * stop, and is not ticked.
 */
export function buildLadder(stops: SpeedStops): number[] {
  // The tokens are listed slowest first, so the forward half is in order already.
  const forward = SPEED_STOP_TOKENS.filter((token) => stops[token]).map(parsePlaybackSpeed);

  return [...forward.map((speed) => -speed).reverse(), 0, ...forward];
}

/**
 * Where a turn of `ticks` detents takes the replay from `speed`: one stop a
 * detent, stopping at the end of the ladder. From a speed that is no stop the
 * first detent goes to the nearest one that way. `null` with none that way.
 */
export function walkLadder(ladder: readonly number[], speed: number, ticks: number): number | null {
  if (ticks === 0) return null;

  const direction: LadderDirection = ticks > 0 ? 1 : -1;
  const first =
    direction > 0
      ? ladder.findIndex((stop) => stop > speed + SAME_SPEED_EPSILON)
      : ladder.findLastIndex((stop) => stop < speed - SAME_SPEED_EPSILON);

  if (first === -1) return null;

  // The first detent is spent reaching `first`; the rest walk on from there.
  const target = Math.min(Math.max(first + direction * (Math.abs(ticks) - 1), 0), ladder.length - 1);

  return ladder[target];
}

/** Whether a turn that way would change the speed: the walk itself, so a side mark can't promise a turn the dial won't make. */
export function canStep(ladder: readonly number[], speed: number, direction: LadderDirection): boolean {
  return walkLadder(ladder, speed, direction) !== null;
}
