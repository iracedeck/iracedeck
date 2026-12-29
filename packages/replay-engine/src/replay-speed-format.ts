/**
 * Replay speed text: the keypad's speed setting format and how a speed reads
 * on a key or a dial. Kept apart from the action so the dial surface and its
 * modes (#1316) can import them without importing the action that owns them;
 * `replay-control.ts` re-exports both, so its API is unchanged.
 */
import { formatPlaybackSpeed, parsePlaybackSpeed } from "@iracedeck/app-constants";

import { type ReplaySpeed, speedFromMultiplier, speedMultiplier } from "./replay-jump-speed.js";

/** A keypad speed setting (`"4"`, `"s4"`, `parsePlaybackSpeed`) in iRacing's units. */
export function parseSpeedSetting(value: string): ReplaySpeed {
  return speedFromMultiplier(parsePlaybackSpeed(value));
}

/** A speed in iRacing's units as text (`formatPlaybackSpeed`). */
export function formatSpeedDisplay(speed: number, slowMotion: boolean): string {
  return formatPlaybackSpeed(speedMultiplier({ speed, slowMotion }));
}

/**
 * The play-direction marks of {@link formatPlayCaption}: U+25BA and U+25C4,
 * the two pointers the bundled Arimo carries. The look-alike U+25B6 / U+25C0
 * are not in it and draw as empty boxes wherever the dial's screen is
 * rasterized with the bundled fonts (a Stream Dock knob).
 */
const PLAY_FORWARD_MARK = "►";
const PLAY_REVERSE_MARK = "◄";

/**
 * Formats a playing speed as a direction mark and its magnitude — `► 4x`,
 * `◄ 1/4x` — for the dial's resume caption and hold preview (#1316), where
 * the arrow says which way the replay will run. A speed of 0 has no direction;
 * callers pass a non-zero one.
 */
export function formatPlayCaption(speed: number, slowMotion: boolean): string {
  return `${speed < 0 ? PLAY_REVERSE_MARK : PLAY_FORWARD_MARK} ${formatSpeedDisplay(Math.abs(speed), slowMotion)}`;
}
