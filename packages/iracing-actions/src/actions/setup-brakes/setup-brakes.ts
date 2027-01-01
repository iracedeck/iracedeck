import { CommonSettings } from "@iracedeck/deck-core";
import absAdjustDecreaseIconSvg from "@iracedeck/icons/setup-brakes/abs-adjust-decrease.svg";
import absAdjustIncreaseIconSvg from "@iracedeck/icons/setup-brakes/abs-adjust-increase.svg";
import absToggleIconSvg from "@iracedeck/icons/setup-brakes/abs-toggle.svg";
import brakeBiasDecreaseIconSvg from "@iracedeck/icons/setup-brakes/brake-bias-decrease.svg";
import brakeBiasFineDecreaseIconSvg from "@iracedeck/icons/setup-brakes/brake-bias-fine-decrease.svg";
import brakeBiasFineIncreaseIconSvg from "@iracedeck/icons/setup-brakes/brake-bias-fine-increase.svg";
import brakeBiasIncreaseIconSvg from "@iracedeck/icons/setup-brakes/brake-bias-increase.svg";
import brakeMiscDecreaseIconSvg from "@iracedeck/icons/setup-brakes/brake-misc-decrease.svg";
import brakeMiscIncreaseIconSvg from "@iracedeck/icons/setup-brakes/brake-misc-increase.svg";
import engineBrakingDecreaseIconSvg from "@iracedeck/icons/setup-brakes/engine-braking-decrease.svg";
import engineBrakingIncreaseIconSvg from "@iracedeck/icons/setup-brakes/engine-braking-increase.svg";
import peakBrakeBiasDecreaseIconSvg from "@iracedeck/icons/setup-brakes/peak-brake-bias-decrease.svg";
import peakBrakeBiasIncreaseIconSvg from "@iracedeck/icons/setup-brakes/peak-brake-bias-increase.svg";
import type { ILogger } from "@iracedeck/logger";
import z from "zod";

import absToggleTemplate from "../../../icons/setup-brakes-abs-toggle.svg";
import { toggleStateOf } from "../../icons/status-bar.js";
import { parseKeepingValidFields } from "../../shared/keep-valid-settings.js";
import { SetupAction, type SetupActionDefinition } from "../../shared/setup-action.js";
import { setupKeySettingsFields } from "../../shared/setup-key-view.js";
import { DialSettings, SETUP_BRAKES_DIAL } from "./setup-brakes-dial.js";
import { SETUP_BRAKES_ADJUSTMENTS, SETUP_BRAKES_COMMANDS, SETUP_BRAKES_MODES } from "./setup-brakes-modes.js";

/**
 * Flat icon lookup record mapping setting + direction keys to standalone SVG templates.
 */
const SETUP_BRAKES_ICONS: Record<string, string> = {
  "abs-toggle": absToggleIconSvg,
  "abs-adjust-increase": absAdjustIncreaseIconSvg,
  "abs-adjust-decrease": absAdjustDecreaseIconSvg,
  "brake-bias-increase": brakeBiasIncreaseIconSvg,
  "brake-bias-decrease": brakeBiasDecreaseIconSvg,
  "brake-bias-fine-increase": brakeBiasFineIncreaseIconSvg,
  "brake-bias-fine-decrease": brakeBiasFineDecreaseIconSvg,
  "peak-brake-bias-increase": peakBrakeBiasIncreaseIconSvg,
  "peak-brake-bias-decrease": peakBrakeBiasDecreaseIconSvg,
  "brake-misc-increase": brakeMiscIncreaseIconSvg,
  "brake-misc-decrease": brakeMiscDecreaseIconSvg,
  "engine-braking-increase": engineBrakingIncreaseIconSvg,
  "engine-braking-decrease": engineBrakingDecreaseIconSvg,
};

/**
 * Title text for each setting + direction combination (format: "subLabel\nmainLabel")
 */
const SETUP_BRAKES_TITLES: Record<string, string> = {
  "abs-toggle": "TOGGLE\nABS",
  "abs-adjust-increase": "ABS",
  "abs-adjust-decrease": "ABS",
  "brake-bias-increase": "BRAKE BIAS",
  "brake-bias-decrease": "BRAKE BIAS",
  "brake-bias-fine-increase": "BIAS FINE",
  "brake-bias-fine-decrease": "BIAS FINE",
  "peak-brake-bias-increase": "PEAK BIAS",
  "peak-brake-bias-decrease": "PEAK BIAS",
  "brake-misc-increase": "BRAKE MISC",
  "brake-misc-decrease": "BRAKE MISC",
  "engine-braking-increase": "ENG BRAKE",
  "engine-braking-decrease": "ENG BRAKE",
};

/**
 * ISO ABS symbol drawn above the status bar. Lives here (not baked into the
 * chrome template) so `generateToggleStateSvg` can dim it together with the
 * bar under the binding-missing warning — the DRS pattern. Rendered with the
 * icon's resolved colors, so the placeholders resolve at compose time.
 */
const ABS_TOGGLE_ARTWORK = `
    <defs>
      <linearGradient id="abs-mtl" x1="0" y1="0" x2="0" y2="1"><stop stop-color="{{graphic1Color}}"/><stop offset="1" stop-color="{{graphic1Color}}" stop-opacity="0.55"/></linearGradient>
    </defs>
    <path d="M40.5 25.5 A31.5 31.5 0 0 0 40.5 70.5" fill="none" stroke="url(#abs-mtl)" stroke-width="5.25" stroke-linecap="round"/>
    <path d="M103.5 25.5 A31.5 31.5 0 0 1 103.5 70.5" fill="none" stroke="url(#abs-mtl)" stroke-width="5.25" stroke-linecap="round"/>
    <circle cx="72" cy="48" r="25.5" fill="none" stroke="url(#abs-mtl)" stroke-width="5.25"/>
    <text x="72" y="54.75" font-family="Arial, sans-serif" font-size="17.25" font-weight="bold" fill="{{graphic1Color}}" text-anchor="middle">ABS</text>`;

/**
 * @internal Exported for the usage catalog (#1814)
 *
 * The schema a context's stored settings parse through; `usage-catalog.ts`
 * hands it to usage data, which reports its leaves by the type rule.
 */
export const SetupBrakesSettings = CommonSettings.extend({
  setting: z.enum(SETUP_BRAKES_MODES).default("brake-bias"),
  ...setupKeySettingsFields,
  // Dial-surface settings (#775), under the `dial` root so keypad and dial keys
  // can't collide. catch: dial garbage degrades to dial defaults instead of
  // failing the whole parse (which would reset a keypad instance).
  dial: DialSettings.catch(() => DialSettings.parse({})),
});

export type SetupBrakesSettings = z.infer<typeof SetupBrakesSettings>;

/** @internal Exported for testing */
export const SETUP_BRAKES: SetupActionDefinition<SetupBrakesSettings> = {
  parse: (raw, onDropped) => parseKeepingValidFields(SetupBrakesSettings, raw, onDropped),
  key: {
    adjustments: SETUP_BRAKES_ADJUSTMENTS,
    commands: SETUP_BRAKES_COMMANDS,
    icons: SETUP_BRAKES_ICONS,
    titles: SETUP_BRAKES_TITLES,
    colorSource: brakeBiasIncreaseIconSvg,
    toggles: {
      // The ABS artwork above a full-width ON/OFF/N-A status bar (#827), with the
      // key border tracking the same state color.
      "abs-toggle": {
        state: (ird) => toggleStateOf(ird?.car.absOn),
        template: absToggleTemplate,
        artwork: ABS_TOGGLE_ARTWORK,
      },
    },
  },
  dial: SETUP_BRAKES_DIAL,
};

export const SETUP_BRAKES_UUID = "com.iracedeck.sd.core.setup-brakes" as const;

/**
 * Setup Brakes Action
 * Provides brake-related in-car adjustments (ABS, brake bias, peak bias, brake
 * misc, engine braking).
 */
export class SetupBrakes extends SetupAction<SetupBrakesSettings> {
  constructor(logger?: ILogger) {
    super(SETUP_BRAKES, logger);
  }
}
