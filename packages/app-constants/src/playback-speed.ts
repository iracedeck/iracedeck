/**
 * How fast a replay plays, as one signed number, sim-neutral (#714): 1 as it
 * was driven, 0.25 a quarter of it, -4 four times backwards, 0 paused. The
 * text a key or a dial shows for it, and the stored setting that picks one.
 */

/** The highest speed, and the slowest as a fraction, a stored setting can pick. */
const MAX_PICKED = 16;

function pickedNumber(digits: string, lowest: number): number {
  const picked = Number.parseInt(digits, 10);

  return Number.isNaN(picked) ? lowest : Math.min(Math.max(picked, lowest), MAX_PICKED);
}

/**
 * The speed a stored setting picks: `"1"` to `"16"` that many times as fast,
 * `"s2"` to `"s16"` that fraction of it. Out of range is the nearest that is
 * in it, and text that is no number the lowest.
 */
export function parsePlaybackSpeed(setting: string): number {
  return setting.startsWith("s") ? 1 / pickedNumber(setting.slice(1), 2) : pickedNumber(setting, 1);
}

/** The speed as text: `4x`, `-1x`, `1/4x`, `-1/4x`, or `PAUSED`. */
export function formatPlaybackSpeed(speed: number): string {
  if (speed === 0) return "PAUSED";

  const size = Math.abs(speed);
  const sign = speed < 0 ? "-" : "";

  return size < 1 ? `${sign}1/${Math.round(1 / size)}x` : `${sign}${size}x`;
}
