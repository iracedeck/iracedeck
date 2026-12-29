/**
 * Session Info's Wind item (issue #947): an arrow with the speed below it, and
 * in absolute mode the compass name.
 */
import {
  compassPoint,
  formatWindSpeed,
  isCalmWind,
  normalizeDegrees,
  relativeWindAngle,
} from "@iracedeck/app-constants";
import type { SimState } from "@iracedeck/sim-contract";

import type { SessionInfoSettings } from "./session-info-settings.js";

/**
 * Everything the wind graphic needs, resolved once so the
 * renderer stays free of unit and convention logic.
 */
export type WindDisplay = {
  /**
   * Arrow rotation in degrees clockwise from "pointing up". Up is forward in
   * relative mode and north in absolute mode; the arrow always points where
   * the wind TRAVELS, never where it comes from.
   *
   * `null` when the wind is calm at the chosen unit's display precision — a
   * direction is meaningless once the speed reads zero, so the renderer draws
   * the reading without an arrow rather than asserting a heading.
   */
  arrowDeg: number | null;
  /** Single text line under the arrow, e.g. `"11 km/h"` or `"NE 11 km/h"`. */
  label: string;
};

/**
 * Arrow rotation is quantized to this many degrees. Relative wind direction
 * changes continuously while cornering, so an unquantized angle would draw the
 * key again on essentially every update. 5° still
 * gives 72 distinct headings — far finer than the eye resolves on a 72 px key,
 * and far more than the 8 states the feature request asked for.
 */
export const WIND_ARROW_STEP_DEG = 5;

/** Placeholder shown when wind data isn't available. */
const WIND_PLACEHOLDER = "--";

function quantizeArrowDeg(degrees: number): number {
  return normalizeDegrees(Math.round(degrees / WIND_ARROW_STEP_DEG) * WIND_ARROW_STEP_DEG);
}

/**
 * What the key shows of the wind, or `null` with no reading. Relative mode needs
 * the car's heading, which there is only while the driver is out in it; absolute
 * mode needs only the wind, so it works in the garage too.
 */
export function resolveWindDisplay(
  ird: SimState | null,
  { windDirectionMode, windSpeedUnit }: Pick<SessionInfoSettings, "windDirectionMode" | "windSpeedUnit">,
): WindDisplay | null {
  const windSpeed = ird?.session.windSpeed ?? null;
  const windBearing = ird?.session.windBearing ?? null;
  const speed = formatWindSpeed(windSpeed, windSpeedUnit);

  if (speed === null) return null;

  // A calm reading still shows the speed, but with no arrow — pointing one
  // would assert a direction the number says doesn't exist.
  const calm = isCalmWind(windSpeed, windSpeedUnit);

  if (windDirectionMode === "absolute") {
    const name = compassPoint(windBearing);

    if (windBearing === null || name === null) return null;

    // The bearing names where the wind comes FROM; the arrow shows where it
    // goes, hence the 180° rotation: a north wind is labelled "N" with the
    // arrow pointing down.
    return {
      arrowDeg: calm ? null : quantizeArrowDeg(windBearing + 180),
      label: calm ? speed : `${name} ${speed}`,
    };
  }

  const relative = relativeWindAngle(windBearing, ird?.car.heading ?? null);

  if (relative === null) return null;

  return { arrowDeg: calm ? null : quantizeArrowDeg(relative), label: speed };
}

/**
 * Largest font size, in SVG units, that renders `text` within `maxWidth` for
 * the icon's bold Arial, never below `MIN_LABEL_SIZE`. The 0.62em average
 * advance is measured from the existing value-slot text; auto-fitting is what
 * lets a long compass label ("NNE 11 km/h") share one sizing rule with a short
 * one ("7 mph") instead of hand-tuning a size per mode.
 */
function fitFontSize(text: string, maxWidth: number, maxSize: number): number {
  if (text.length === 0) return maxSize;

  return Math.max(MIN_LABEL_SIZE, Math.min(maxSize, Math.floor(maxWidth / (text.length * 0.62))));
}

/** Smallest label size the wind graphic will shrink to before overflowing. */
const MIN_LABEL_SIZE = 10;

/** Usable label width inside the key, leaving a margin on both sides. */
const LABEL_MAX_WIDTH = 128;

/** Baseline the wind label sits on. */
const WIND_LABEL_BASELINE = 106;

/** Top of the area the arrow may occupy. */
const WIND_GRAPHIC_TOP = 10;

/** Gap between the bottom of the arrow and the top of the label. */
const WIND_LABEL_GAP = 6;

/**
 * Generates the wind-mode graphic: a bold arrow rotated to the wind direction
 * with the speed (and, in absolute mode, the compass name) on one line below.
 * The arrow is a single filled polygon rotated by an SVG transform — both are
 * in the always-safe SVG feature set, so it renders identically on every
 * platform and at any angle rather than snapping to a sprite set.
 *
 * Both the label and the placeholder are sized by the same `fitFontSize` rule
 * so the text doesn't change size when a reading appears, and the arrow shrinks
 * to whatever room the label leaves — which is what lets the Font Size setting
 * work across its whole documented range instead of saturating at a fixed cap.
 */
export function generateWindGraphic(display: WindDisplay | null, configuredSize: number, textColor: string): string {
  const label = display?.label ?? WIND_PLACEHOLDER;
  const labelSize = fitFontSize(label, LABEL_MAX_WIDTH, configuredSize);
  const text = `<text x="72" y="${WIND_LABEL_BASELINE}" text-anchor="middle" fill="${textColor}" font-family="Arial, sans-serif" font-size="${labelSize}" font-weight="bold">${label}</text>`;

  // No arrow when there's no reading, or when the wind is calm enough that its
  // direction is meaningless — the label alone carries the display.
  if (!display || display.arrowDeg === null) return text;

  // The arrow fills the space above the label's cap height, so a large font
  // shrinks it rather than overlapping it.
  const labelTop = WIND_LABEL_BASELINE - labelSize * 0.72;
  const available = labelTop - WIND_LABEL_GAP - WIND_GRAPHIC_TOP;
  const half = Math.min(34, Math.max(12, available / 2));
  const cx = 72;
  const cy = WIND_GRAPHIC_TOP + half;
  const scale = half / 34;
  const headHalf = 22 * scale; // half width across the head's barbs
  const headDepth = 30 * scale; // tip to the barb line
  const shaftHalf = 8 * scale;
  const barbY = cy - half + headDepth;
  const round = (n: number) => Math.round(n * 10) / 10;
  const points = [
    `${cx},${round(cy - half)}`,
    `${round(cx + headHalf)},${round(barbY)}`,
    `${round(cx + shaftHalf)},${round(barbY)}`,
    `${round(cx + shaftHalf)},${round(cy + half)}`,
    `${round(cx - shaftHalf)},${round(cy + half)}`,
    `${round(cx - shaftHalf)},${round(barbY)}`,
    `${round(cx - headHalf)},${round(barbY)}`,
  ].join(" ");

  return [
    `<polygon points="${points}" fill="${textColor}" transform="rotate(${display.arrowDeg} ${cx} ${round(cy)})"/>`,
    text,
  ].join("\n    ");
}
