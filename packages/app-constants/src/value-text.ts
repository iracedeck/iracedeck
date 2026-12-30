/**
 * A single value as text for a reader, sim-neutral (#2147): what a template
 * shows for a gear, a lap time or a gain. No unit is written, since on a small
 * key it could not be left out again.
 */

/** A number with at most `decimals` decimals: `53.4`, `2`, never `-0`. */
export function formatNumberText(value: number, decimals: number): string {
  // Adding 0 turns -0 into 0.
  return String(Number(value.toFixed(decimals)) + 0);
}

/** A number with always `decimals` decimals, so that the text keeps its width while it changes: `40.0`. */
export function formatFixedText(value: number, decimals: number): string {
  return (Number(value.toFixed(decimals)) + 0).toFixed(decimals);
}

/** A whole number that says which way it goes: `+31`, `-15`, `0`. */
export function formatChangeText(value: number): string {
  const text = formatNumberText(value, 0);

  return Number(text) > 0 ? `+${text}` : text;
}

/** `Yes` or `No`. */
export function formatFlagText(value: boolean): string {
  return value ? "Yes" : "No";
}

/** A gear: `R` below 0, `N` at 0, its number above. */
export function formatGearText(gear: number): string {
  if (gear < 0) return "R";

  return gear === 0 ? "N" : formatNumberText(gear, 0);
}

/** A lap time in seconds, to the thousandth: `1:32.345`, `0:58.100`. */
export function formatLapTimeText(seconds: number): string {
  const total = Math.round(seconds * 1000);
  const minutes = Math.floor(total / 60_000);
  const rest = ((total % 60_000) / 1000).toFixed(3).padStart(6, "0");

  return `${minutes}:${rest}`;
}

/** One of a few words, `mostly-dry`, as a reader sees it: `Mostly dry`. */
export function formatChoiceText(choice: string): string {
  return choice.charAt(0).toUpperCase() + choice.slice(1).replaceAll("-", " ");
}
