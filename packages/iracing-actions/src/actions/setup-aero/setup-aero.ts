import { CommonSettings } from "@iracedeck/deck-core";
import frontWingDecreaseIconSvg from "@iracedeck/icons/setup-aero/front-wing-decrease.svg";
import frontWingIncreaseIconSvg from "@iracedeck/icons/setup-aero/front-wing-increase.svg";
import qualifyingTapeDecreaseIconSvg from "@iracedeck/icons/setup-aero/qualifying-tape-decrease.svg";
import qualifyingTapeIncreaseIconSvg from "@iracedeck/icons/setup-aero/qualifying-tape-increase.svg";
import rearWingDecreaseIconSvg from "@iracedeck/icons/setup-aero/rear-wing-decrease.svg";
import rearWingIncreaseIconSvg from "@iracedeck/icons/setup-aero/rear-wing-increase.svg";
import rfBrakeAttachedIconSvg from "@iracedeck/icons/setup-aero/rf-brake-attached.svg";
import type { ILogger } from "@iracedeck/logger";
import z from "zod";

import { parseKeepingValidFields } from "../../shared/keep-valid-settings.js";
import { SetupAction, type SetupActionDefinition } from "../../shared/setup-action.js";
import { setupKeySettingsFields } from "../../shared/setup-key-view.js";
import { DialSettings, SETUP_AERO_DIAL } from "./setup-aero-dial.js";
import { SETUP_AERO_ADJUSTMENTS, SETUP_AERO_COMMANDS, SETUP_AERO_MODES } from "./setup-aero-modes.js";

/**
 * Flat icon lookup record mapping setting + direction keys to standalone SVG templates.
 */
const SETUP_AERO_ICONS: Record<string, string> = {
  "front-wing-increase": frontWingIncreaseIconSvg,
  "front-wing-decrease": frontWingDecreaseIconSvg,
  "rear-wing-increase": rearWingIncreaseIconSvg,
  "rear-wing-decrease": rearWingDecreaseIconSvg,
  "qualifying-tape-increase": qualifyingTapeIncreaseIconSvg,
  "qualifying-tape-decrease": qualifyingTapeDecreaseIconSvg,
  "rf-brake-attached": rfBrakeAttachedIconSvg,
};

/**
 * Title text for each setting + direction combination (format: "subLabel\nmainLabel")
 */
const SETUP_AERO_TITLES: Record<string, string> = {
  "front-wing-increase": "FRONT WING",
  "front-wing-decrease": "FRONT WING",
  "rear-wing-increase": "REAR WING",
  "rear-wing-decrease": "REAR WING",
  "qualifying-tape-increase": "QUAL TAPE",
  "qualifying-tape-decrease": "QUAL TAPE",
  "rf-brake-attached": "TOGGLE\nRF BRAKE",
};

/**
 * @internal Exported for the usage catalog (#1814)
 *
 * The schema a context's stored settings parse through; `usage-catalog.ts`
 * hands it to usage data, which reports its leaves by the type rule.
 */
export const SetupAeroSettings = CommonSettings.extend({
  setting: z.enum(SETUP_AERO_MODES).default("front-wing"),
  ...setupKeySettingsFields,
  // Dial-surface settings (#799), under the `dial` root so keypad and dial keys
  // can't collide. catch: dial garbage degrades to dial defaults instead of
  // failing the whole parse (which would reset a keypad instance).
  dial: DialSettings.catch(() => DialSettings.parse({})),
});

export type SetupAeroSettings = z.infer<typeof SetupAeroSettings>;

/** @internal Exported for testing */
export const SETUP_AERO: SetupActionDefinition<SetupAeroSettings> = {
  parse: (raw, onDropped) => parseKeepingValidFields(SetupAeroSettings, raw, onDropped),
  key: {
    adjustments: SETUP_AERO_ADJUSTMENTS,
    commands: SETUP_AERO_COMMANDS,
    icons: SETUP_AERO_ICONS,
    titles: SETUP_AERO_TITLES,
    colorSource: frontWingIncreaseIconSvg,
  },
  dial: SETUP_AERO_DIAL,
};

export const SETUP_AERO_UUID = "com.iracedeck.sd.core.setup-aero" as const;

/**
 * Setup Aero Action
 * Provides aerodynamic in-car adjustments (front wing, rear wing, qualifying
 * tape, RF brake attached).
 */
export class SetupAero extends SetupAction<SetupAeroSettings> {
  constructor(logger?: ILogger) {
    super(SETUP_AERO, logger);
  }
}
