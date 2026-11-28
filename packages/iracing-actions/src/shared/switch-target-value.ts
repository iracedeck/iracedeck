/**
 * What a Switch by Car Number or Switch by Position key draws in its artwork
 * (#1352): the configured car number (`42`) or position (`P3`), from the key's
 * own settings rather than from telemetry, so it shows out of a session too.
 *
 * Shared by every action that offers the two modes (#1806): the value text and
 * its fit are one definition, while each action's icons give the value their
 * own frame ({@link SwitchValueFrame}), since Camera Controls' and Replay
 * Control's artwork differ in geometry.
 *
 * Pure and sim-free (deck-core and the dial fit only), so the website's icon
 * gallery fills its sample keys through the same functions the device does.
 */
import { escapeXml } from "@iracedeck/deck-core";

import { fitValueFontSize } from "./dial-fit.js";

/** The modes whose key draws its configured target, under the same value in every action that offers them. */
export const SWITCH_TARGET_KINDS = ["switch-by-car-number", "switch-by-position"] as const;

export type SwitchTargetKind = (typeof SWITCH_TARGET_KINDS)[number];

export interface SwitchTargetSettings {
  /** A digit string once #1353 keeps leading zeros; a number before it. */
  carNumber?: string | number;
  position?: number;
}

/**
 * The frame an icon gives its value, in the icon's own viewBox units.
 * `maxWidth` is the width a value may fill, `cap` the font size a value that
 * fits is drawn at, `centerY` the line the value is centred on. The frame is
 * fixed rather than following the text, so a row of keys keeps one scale
 * whatever each key is set to.
 */
export interface SwitchValueFrame {
  readonly maxWidth: number;
  readonly cap: number;
  readonly centerY: number;
}

/**
 * Bold Arial / Arimo capitals and digits are 0.72 em tall, so a baseline
 * 0.36 em below a line centres them on it. Computed here because resvg ignores
 * `dominant-baseline` (`svg-platform-compatibility.md`).
 */
const BASELINE_OFFSET_EM = 0.36;

export function isSwitchTarget(mode: string): mode is SwitchTargetKind {
  return (SWITCH_TARGET_KINDS as readonly string[]).includes(mode);
}

/** The text a switch key draws: the stored car number as is, or `P<position>`. */
export function switchTargetText(kind: SwitchTargetKind, settings: SwitchTargetSettings): string {
  return kind === "switch-by-car-number" ? String(settings.carNumber ?? 0) : `P${settings.position ?? 1}`;
}

/**
 * The `templateValues` for `assembleIcon()`: the value, a font size fitted to
 * the frame (a value too long for it shrinks instead of overflowing) and the
 * baseline that centres that size on the frame's line.
 */
export function switchValueTemplateValues(frame: SwitchValueFrame, text: string): Record<string, string> {
  const fontSize = fitValueFontSize(text, frame.maxWidth, frame.cap);
  const baseline = Math.round((frame.centerY + BASELINE_OFFSET_EM * fontSize) * 100) / 100;

  return { value: escapeXml(text), valueFontSize: String(fontSize), valueY: String(baseline) };
}
