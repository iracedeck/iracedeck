/**
 * Session Info's Track Wetness item: a bar that fills from the bottom, and the
 * state's name as the key's title.
 */
import type { TrackWetnessLevel } from "@iracedeck/sim-contract";

/** The title for each state, and how many of the bar's segments it lights. */
const LEVELS: Readonly<Record<TrackWetnessLevel, { readonly label: string; readonly lit: number }>> = {
  dry: { label: "DRY", lit: 0 },
  "mostly-dry": { label: "MOSTLY DRY", lit: 1 },
  "very-lightly-wet": { label: "V. LIGHT", lit: 2 },
  "lightly-wet": { label: "LIGHT", lit: 3 },
  "moderately-wet": { label: "MODERATE", lit: 4 },
  "very-wet": { label: "VERY WET", lit: 5 },
  "extremely-wet": { label: "EXTREME", lit: 6 },
};

/**
 * Lit-segment colors, cyan to deep blue from the bottom up. Semantic colors:
 * fixed across themes and platforms (see `.claude/rules/icons.md` "What stays
 * fixed").
 */
const SEGMENT_COLORS = ["#a8e6f0", "#6dc9e3", "#3b9bc4", "#1f7eb0", "#15639a", "#0e4c80"] as const;
const UNLIT_COLOR = "#3a3a3a";

/** The state's short name, `--` with none. */
export function trackWetnessLabel(level: TrackWetnessLevel | null): string {
  return level === null ? "--" : LEVELS[level].label;
}

/** The bar as an SVG fragment: six segments centered on the key, none lit on a dry track or with no state. */
export function generateTrackWetnessGraphic(level: TrackWetnessLevel | null): string {
  const lit = level === null ? 0 : LEVELS[level].lit;

  // 6 × 14 high + 5 × 3 gap = 99, from y=11 to y=110; x=32..112 centers on 72.
  const segH = 14;
  const gap = 3;

  return SEGMENT_COLORS.map((color, i) => {
    const y = 110 - segH - i * (segH + gap);

    return `<rect x="32" y="${y}" width="80" height="${segH}" rx="2" fill="${i < lit ? color : UNLIT_COLOR}"/>`;
  }).join("\n    ");
}
