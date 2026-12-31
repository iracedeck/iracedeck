import { CommonSettings } from "@iracedeck/deck-core";
import hysBoostIconSvg from "@iracedeck/icons/setup-hybrid/hys-boost.svg";
import hysNoBoostIconSvg from "@iracedeck/icons/setup-hybrid/hys-no-boost.svg";
import hysRegenIconSvg from "@iracedeck/icons/setup-hybrid/hys-regen.svg";
import mgukDeployModeDecreaseIconSvg from "@iracedeck/icons/setup-hybrid/mguk-deploy-mode-decrease.svg";
import mgukDeployModeIncreaseIconSvg from "@iracedeck/icons/setup-hybrid/mguk-deploy-mode-increase.svg";
import mgukFixedDeployDecreaseIconSvg from "@iracedeck/icons/setup-hybrid/mguk-fixed-deploy-decrease.svg";
import mgukFixedDeployIncreaseIconSvg from "@iracedeck/icons/setup-hybrid/mguk-fixed-deploy-increase.svg";
import mgukRegenGainDecreaseIconSvg from "@iracedeck/icons/setup-hybrid/mguk-regen-gain-decrease.svg";
import mgukRegenGainIncreaseIconSvg from "@iracedeck/icons/setup-hybrid/mguk-regen-gain-increase.svg";
import type { ILogger } from "@iracedeck/logger";
import z from "zod";

import { parseKeepingValidFields } from "../../shared/keep-valid-settings.js";
import { SetupAction, type SetupActionDefinition } from "../../shared/setup-action.js";
import { setupKeySettingsFields } from "../../shared/setup-key-view.js";
import { DialSettings, SETUP_HYBRID_DIAL } from "./setup-hybrid-dial.js";
import { SETUP_HYBRID_ADJUSTMENTS, SETUP_HYBRID_COMMANDS, SETUP_HYBRID_MODES } from "./setup-hybrid-modes.js";

/**
 * Flat icon lookup record mapping setting + direction keys to standalone SVG templates.
 */
const SETUP_HYBRID_ICONS: Record<string, string> = {
  "mguk-regen-gain-increase": mgukRegenGainIncreaseIconSvg,
  "mguk-regen-gain-decrease": mgukRegenGainDecreaseIconSvg,
  "mguk-deploy-mode-increase": mgukDeployModeIncreaseIconSvg,
  "mguk-deploy-mode-decrease": mgukDeployModeDecreaseIconSvg,
  "mguk-fixed-deploy-increase": mgukFixedDeployIncreaseIconSvg,
  "mguk-fixed-deploy-decrease": mgukFixedDeployDecreaseIconSvg,
  "hys-boost": hysBoostIconSvg,
  "hys-regen": hysRegenIconSvg,
  "hys-no-boost": hysNoBoostIconSvg,
};

/**
 * Title text for each setting + direction combination (format: "subLabel\nmainLabel")
 */
const SETUP_HYBRID_TITLES: Record<string, string> = {
  "mguk-regen-gain-increase": "REGEN GAIN",
  "mguk-regen-gain-decrease": "REGEN GAIN",
  "mguk-deploy-mode-increase": "DEPLOY MODE",
  "mguk-deploy-mode-decrease": "DEPLOY MODE",
  "mguk-fixed-deploy-increase": "FIXED DEPLOY",
  "mguk-fixed-deploy-decrease": "FIXED DEPLOY",
  "hys-boost": "BOOST\nHYS",
  "hys-regen": "REGEN\nHYS",
  "hys-no-boost": "NO BOOST\nHYS",
};

/**
 * @internal Exported for the usage catalog (#1814)
 *
 * The schema a context's stored settings parse through; `usage-catalog.ts`
 * hands it to usage data, which reports its leaves by the type rule.
 */
export const SetupHybridSettings = CommonSettings.extend({
  setting: z.enum(SETUP_HYBRID_MODES).default("mguk-regen-gain"),
  ...setupKeySettingsFields,
  // Dial-surface settings (#796), under the `dial` root so keypad and dial keys
  // can't collide. catch: dial garbage degrades to dial defaults instead of
  // failing the whole parse (which would reset a keypad instance).
  dial: DialSettings.catch(() => DialSettings.parse({})),
});

export type SetupHybridSettings = z.infer<typeof SetupHybridSettings>;

/** @internal Exported for testing */
export const SETUP_HYBRID: SetupActionDefinition<SetupHybridSettings> = {
  parse: (raw, onDropped) => parseKeepingValidFields(SetupHybridSettings, raw, onDropped),
  key: {
    adjustments: SETUP_HYBRID_ADJUSTMENTS,
    commands: SETUP_HYBRID_COMMANDS,
    icons: SETUP_HYBRID_ICONS,
    titles: SETUP_HYBRID_TITLES,
    colorSource: mgukRegenGainIncreaseIconSvg,
  },
  dial: SETUP_HYBRID_DIAL,
  // Pressed for as long as the key is.
  holds: ["hys-boost", "hys-regen"],
};

export const SETUP_HYBRID_UUID = "com.iracedeck.sd.core.setup-hybrid" as const;

/**
 * Setup Hybrid Action
 * Provides hybrid/ERS system adjustments (MGU-K regen gain, deploy modes, HYS
 * boost/regen). HYS Boost and HYS Regen last while the key is held.
 */
export class SetupHybrid extends SetupAction<SetupHybridSettings> {
  constructor(logger?: ILogger) {
    super(SETUP_HYBRID, logger);
  }
}
