/**
 * What Replay Control's Switch by Position and Switch by Car Number keys draw
 * in their artwork (#1806, as Camera Controls' do since #1352): the configured
 * position (`P3`) or car number (`42`), from the key's own settings rather
 * than from telemetry, so it shows out of a session too.
 *
 * The value text and its fit are shared with Camera Controls
 * (`shared/switch-target-value.ts`); what is Replay Control's own is the frame
 * its icons give the value, above the car they share with the other Replay
 * Control camera icons.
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

/**
 * The frame each icon gives its value, in the icon's own viewBox units
 * (118 × 76, the value above the car) —
 * `packages/icons/replay-control/switch-by-position.svg` and
 * `switch-by-car-number.svg`. The value is centred on x 60 in both; the car
 * number sits in the box (x 18–102, y 1–35) with a margin inside it.
 */
export const REPLAY_SWITCH_VALUE_FRAMES: Readonly<Record<SwitchTargetKind, SwitchValueFrame>> = {
  "switch-by-position": { maxWidth: 110, cap: 40, centerY: 18 },
  "switch-by-car-number": { maxWidth: 68, cap: 30, centerY: 18 },
};

/**
 * The `templateValues` for `assembleIcon()`: the value, a font size fitted to
 * the icon's frame (a value too long for it shrinks instead of overflowing)
 * and the baseline that centres that size. `undefined` for every other mode.
 */
export function replaySwitchTargetTemplateValues(
  mode: string,
  settings: SwitchTargetSettings,
): Record<string, string> | undefined {
  if (!isSwitchTarget(mode)) return undefined;

  return switchValueTemplateValues(REPLAY_SWITCH_VALUE_FRAMES[mode], switchTargetText(mode, settings));
}
