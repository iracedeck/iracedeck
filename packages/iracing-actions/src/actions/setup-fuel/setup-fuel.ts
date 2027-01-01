import { CommonSettings } from "@iracedeck/deck-core";
import disableFuelCutIconSvg from "@iracedeck/icons/setup-fuel/disable-fuel-cut.svg";
import fcyModeToggleIconSvg from "@iracedeck/icons/setup-fuel/fcy-mode-toggle.svg";
import fuelCutPositionDecreaseIconSvg from "@iracedeck/icons/setup-fuel/fuel-cut-position-decrease.svg";
import fuelCutPositionIncreaseIconSvg from "@iracedeck/icons/setup-fuel/fuel-cut-position-increase.svg";
import fuelMixtureDecreaseIconSvg from "@iracedeck/icons/setup-fuel/fuel-mixture-decrease.svg";
import fuelMixtureIncreaseIconSvg from "@iracedeck/icons/setup-fuel/fuel-mixture-increase.svg";
import lowFuelAcceptIconSvg from "@iracedeck/icons/setup-fuel/low-fuel-accept.svg";
import type { ILogger } from "@iracedeck/logger";
import z from "zod";

import { parseKeepingValidFields } from "../../shared/keep-valid-settings.js";
import { SetupAction, type SetupActionDefinition } from "../../shared/setup-action.js";
import { setupKeySettingsFields } from "../../shared/setup-key-view.js";
import { DialSettings, SETUP_FUEL_DIAL } from "./setup-fuel-dial.js";
import { SETUP_FUEL_ADJUSTMENTS, SETUP_FUEL_COMMANDS, SETUP_FUEL_MODES } from "./setup-fuel-modes.js";

/**
 * Flat icon lookup record mapping setting + direction keys to standalone SVG templates.
 */
const SETUP_FUEL_ICONS: Record<string, string> = {
  "fuel-mixture-increase": fuelMixtureIncreaseIconSvg,
  "fuel-mixture-decrease": fuelMixtureDecreaseIconSvg,
  "fuel-cut-position-increase": fuelCutPositionIncreaseIconSvg,
  "fuel-cut-position-decrease": fuelCutPositionDecreaseIconSvg,
  "disable-fuel-cut": disableFuelCutIconSvg,
  "low-fuel-accept": lowFuelAcceptIconSvg,
  "fcy-mode-toggle": fcyModeToggleIconSvg,
};

/**
 * Title text for each setting + direction combination (format: "subLabel\nmainLabel")
 */
const SETUP_FUEL_TITLES: Record<string, string> = {
  "fuel-mixture-increase": "FUEL MIX",
  "fuel-mixture-decrease": "FUEL MIX",
  "fuel-cut-position-increase": "FUEL CUT",
  "fuel-cut-position-decrease": "FUEL CUT",
  "disable-fuel-cut": "DISABLE\nFUEL CUT",
  "low-fuel-accept": "ACCEPT\nLOW FUEL",
  "fcy-mode-toggle": "TOGGLE\nFCY MODE",
};

/**
 * @internal Exported for the usage catalog (#1814)
 *
 * The schema a context's stored settings parse through; `usage-catalog.ts`
 * hands it to usage data, which reports its leaves by the type rule.
 */
export const SetupFuelSettings = CommonSettings.extend({
  setting: z.enum(SETUP_FUEL_MODES).default("fuel-mixture"),
  ...setupKeySettingsFields,
  // Dial-surface settings (#797), under the `dial` root so keypad and dial keys
  // can't collide. catch: dial garbage degrades to dial defaults instead of
  // failing the whole parse (which would reset a keypad instance).
  dial: DialSettings.catch(() => DialSettings.parse({})),
});

export type SetupFuelSettings = z.infer<typeof SetupFuelSettings>;

/** @internal Exported for testing */
export const SETUP_FUEL: SetupActionDefinition<SetupFuelSettings> = {
  parse: (raw, onDropped) => parseKeepingValidFields(SetupFuelSettings, raw, onDropped),
  key: {
    adjustments: SETUP_FUEL_ADJUSTMENTS,
    commands: SETUP_FUEL_COMMANDS,
    icons: SETUP_FUEL_ICONS,
    titles: SETUP_FUEL_TITLES,
    colorSource: fuelMixtureIncreaseIconSvg,
  },
  dial: SETUP_FUEL_DIAL,
};

export const SETUP_FUEL_UUID = "com.iracedeck.sd.core.setup-fuel" as const;

/**
 * Setup Fuel Action
 * Provides fuel-related in-car adjustments (fuel mixture, fuel cut position,
 * disable fuel cut, low fuel accept, FCY mode).
 */
export class SetupFuel extends SetupAction<SetupFuelSettings> {
  constructor(logger?: ILogger) {
    super(SETUP_FUEL, logger);
  }
}
