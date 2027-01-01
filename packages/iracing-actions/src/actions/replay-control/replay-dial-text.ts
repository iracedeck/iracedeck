/**
 * How Replay Control's dial writes a speed to resume at, a moment and a lap
 * (#1316, #1317, #801). Pure.
 */
import { formatPlaybackSpeed } from "@iracedeck/app-constants";

/**
 * U+25BA and U+25C4, the two pointers the bundled Arimo has. The look-alike
 * U+25B6 and U+25C0 are not in it and come out as empty boxes on a Stream Dock
 * knob, whose screen is drawn with the bundled fonts.
 */
const FORWARD_MARK = "►";
const BACKWARD_MARK = "◄";

/** A speed the replay will play at, the mark saying which way: `► 4x`, `◄ 1/4x`. Not for 0, which has no way. */
export function formatPlayCaption(speed: number): string {
  return `${speed < 0 ? BACKWARD_MARK : FORWARD_MARK} ${formatPlaybackSpeed(Math.abs(speed))}`;
}

/** Whether `seconds` is a moment in a session. */
function isMoment(seconds: number | null): seconds is number {
  return seconds !== null && Number.isFinite(seconds) && seconds >= 0;
}

const twoDigits = (value: number): string => String(value).padStart(2, "0");

/**
 * A moment to the hundredth, `m:ss.ss`, which every single frame changes.
 * Minutes are not folded into hours. `""` for none.
 */
export function formatReplayTime(seconds: number | null): string {
  if (!isMoment(seconds)) return "";

  // Rounded as one number, so 59.999 carries into the minute instead of reading 0:60.00.
  const hundredths = Math.round(seconds * 100);

  return `${Math.floor(hundredths / 6000)}:${twoDigits(Math.floor((hundredths % 6000) / 100))}.${twoDigits(hundredths % 100)}`;
}

/** The same to the second, `m:ss`. */
export function formatReplayClock(seconds: number | null): string {
  if (!isMoment(seconds)) return "";

  const whole = Math.floor(seconds);

  return `${Math.floor(whole / 60)}:${twoDigits(whole % 60)}`;
}

/**
 * The lap on screen over the laps in the session, `12/25`, never past the
 * count: the lap a finisher drives in on is none of the race's. `--` for a lap
 * that isn't known, and no second number with no count.
 */
export function formatLapOfLaps(lap: number | null, laps: number | null): string {
  if (lap === null) return laps === null ? "--" : `--/${laps}`;

  return laps === null ? String(lap) : `${Math.min(lap, laps)}/${laps}`;
}
