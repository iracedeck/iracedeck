/**
 * Session Info's Gaps item (issue #933): one row per side, each a marker and
 * the gap to the car there, colored by which way it is going.
 */
import type { GapToCar, RaceState } from "@iracedeck/sim-contract";

import type { SessionInfoSettings } from "./session-info-settings.js";
import { GAIN_COLOR, LOSS_COLOR } from "./value-colors.js";

/** Placeholder for a missing neighbor or a gap that can't be told yet. */
const GAP_PLACEHOLDER = "–";

/** One row as the key shows it. */
export interface GapRow {
  readonly side: "ahead" | "behind";
  readonly text: string;
  /** `null` takes the text color: the gap holds, or which way it is going isn't known. */
  readonly color: string | null;
}

/** The rows the key has on, front first. */
export function showGaps(
  race: Pick<RaceState, "gapAhead" | "gapBehind"> | undefined,
  { gapShowAhead, gapShowBehind }: Pick<SessionInfoSettings, "gapShowAhead" | "gapShowBehind">,
): readonly GapRow[] {
  const rows: GapRow[] = [];

  if (gapShowAhead) rows.push(gapRow("ahead", race?.gapAhead ?? null));

  if (gapShowBehind) rows.push(gapRow("behind", race?.gapBehind ?? null));

  return rows;
}

function gapRow(side: GapRow["side"], gap: GapToCar | null): GapRow {
  return { side, text: formatGapValue(gap), color: trendColor(gap, side === "ahead" ? "closing" : "opening") };
}

/**
 * @internal Exported for testing
 *
 * One gap's text: `–` for a missing neighbor or a gap that can't be told yet,
 * `NL` when the neighbor is N full laps away, one decimal below 100 s, whole
 * seconds above.
 */
export function formatGapValue(gap: GapToCar | null): string {
  if (!gap) return GAP_PLACEHOLDER;

  if (gap.laps >= 1) return `${gap.laps}L`;

  if (gap.seconds === null) return GAP_PLACEHOLDER;

  if (gap.seconds < 99.95) return gap.seconds.toFixed(1);

  return String(Math.round(gap.seconds));
}

/** Green when the gap moves in the driver's favor, whichever row it is on. */
function trendColor(gap: GapToCar | null, favorable: "closing" | "opening"): string | null {
  if (!gap || gap.trend === null || gap.trend === "steady") return null;

  return gap.trend === favorable ? GAIN_COLOR : LOSS_COLOR;
}

/**
 * The rows as an SVG fragment, centered vertically in the area the single-value
 * items use; a single row has the full configured size. The marker is a
 * polygon, not a text glyph, so it looks the same whatever glyphs a font has.
 */
export function generateGapsGraphic(rows: readonly GapRow[], fontSize: number, textColor: string): string {
  const rowSize = rows.length === 1 ? fontSize : Math.min(fontSize, 30);
  // Same vertical anchor math as the template's single value slot /
  // telemetry-display's multi-line generator.
  const baseY = 88 + (rowSize - 44) / 3;
  const lineHeight = rowSize * 1.2;
  const startY = baseY - ((rows.length - 1) * lineHeight) / 2;

  return rows
    .flatMap(({ side, text, color }, i) => {
      const fill = color ?? textColor;
      const y = startY + i * lineHeight;
      // Marker triangle vertically centered on the row's cap height.
      const cy = y - rowSize * 0.32;
      const h = rowSize * 0.26;
      const markerX = 30;
      const points =
        side === "ahead"
          ? `${markerX - h},${cy + h * 0.8} ${markerX + h},${cy + h * 0.8} ${markerX},${cy - h}`
          : `${markerX - h},${cy - h * 0.8} ${markerX + h},${cy - h * 0.8} ${markerX},${cy + h}`;

      return [
        `<polygon points="${points}" fill="${fill}"/>`,
        `<text x="82" y="${y}" text-anchor="middle" fill="${fill}" font-family="Arial, sans-serif" font-size="${rowSize}" font-weight="bold">${text}</text>`,
      ];
    })
    .join("\n    ");
}
