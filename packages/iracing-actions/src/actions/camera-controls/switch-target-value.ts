/**
 * What Camera Controls' Switch by Car Number and Switch by Position keys draw
 * in their artwork (#1352): the configured car number (`42`) or position
 * (`P3`), from the key's own settings rather than from telemetry, so it shows
 * out of a session too.
 *
 * The value text and its fit are shared with Replay Control
 * (`shared/switch-target-value.ts`, #1806); what is Camera Controls' own is
 * the frame its icons give the value.
 *
 * Pure and free of the action class, so the website's icon gallery fills its
 * sample keys through the same function the device does.
 */
import {
  isSwitchTarget,
  type SwitchTargetKind,
  type SwitchTargetSettings,
  switchTargetText,
  type SwitchValueFrame,
  switchValueTemplateValues,
} from "../../shared/switch-target-value.js";

export { isSwitchTarget, type SwitchTargetSettings, switchTargetText };

/** The two Camera Controls modes whose key draws its configured target. */
export type SwitchTarget = SwitchTargetKind;

/**
 * The frame each icon gives its value, in the icon's own viewBox units —
 * `packages/icons/camera-focus/switch-by-car-number.svg` and
 * `switch-by-position.svg`.
 */
const SWITCH_VALUE_FRAMES: Readonly<Record<SwitchTarget, SwitchValueFrame>> = {
  "switch-by-car-number": { maxWidth: 52, cap: 28, centerY: 23 },
  "switch-by-position": { maxWidth: 120, cap: 40, centerY: 15.5 },
};

/**
 * The `templateValues` for `assembleIcon()`: the value, a font size fitted to
 * the icon's frame (a value too long for it shrinks instead of overflowing)
 * and the baseline that centres that size. `undefined` for every other mode.
 */
export function switchTargetTemplateValues(
  target: string,
  settings: SwitchTargetSettings,
): Record<string, string> | undefined {
  if (!isSwitchTarget(target)) return undefined;

  return switchValueTemplateValues(SWITCH_VALUE_FRAMES[target], switchTargetText(target, settings));
}
