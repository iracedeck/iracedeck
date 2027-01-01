import { CommonSettings } from "@iracedeck/deck-core";
import tcSlot1DecreaseIconSvg from "@iracedeck/icons/setup-traction/tc-slot-1-decrease.svg";
import tcSlot1IncreaseIconSvg from "@iracedeck/icons/setup-traction/tc-slot-1-increase.svg";
import tcSlot2DecreaseIconSvg from "@iracedeck/icons/setup-traction/tc-slot-2-decrease.svg";
import tcSlot2IncreaseIconSvg from "@iracedeck/icons/setup-traction/tc-slot-2-increase.svg";
import tcSlot3DecreaseIconSvg from "@iracedeck/icons/setup-traction/tc-slot-3-decrease.svg";
import tcSlot3IncreaseIconSvg from "@iracedeck/icons/setup-traction/tc-slot-3-increase.svg";
import tcSlot4DecreaseIconSvg from "@iracedeck/icons/setup-traction/tc-slot-4-decrease.svg";
import tcSlot4IncreaseIconSvg from "@iracedeck/icons/setup-traction/tc-slot-4-increase.svg";
import type { ILogger } from "@iracedeck/logger";
import z from "zod";

import tcToggleTemplate from "../../../icons/setup-traction-tc-toggle.svg";
import { toggleStateOf } from "../../icons/status-bar.js";
import { parseKeepingValidFields } from "../../shared/keep-valid-settings.js";
import { SetupAction, type SetupActionDefinition } from "../../shared/setup-action.js";
import { setupKeySettingsFields } from "../../shared/setup-key-view.js";
import { DialSettings, SETUP_TRACTION_DIAL } from "./setup-traction-dial.js";
import { SETUP_TRACTION_ADJUSTMENTS, SETUP_TRACTION_COMMANDS, SETUP_TRACTION_MODES } from "./setup-traction-modes.js";

/**
 * Flat icon lookup record mapping setting + direction keys to standalone SVG templates.
 */
const SETUP_TRACTION_ICONS: Record<string, string> = {
  "tc-slot-1-increase": tcSlot1IncreaseIconSvg,
  "tc-slot-1-decrease": tcSlot1DecreaseIconSvg,
  "tc-slot-2-increase": tcSlot2IncreaseIconSvg,
  "tc-slot-2-decrease": tcSlot2DecreaseIconSvg,
  "tc-slot-3-increase": tcSlot3IncreaseIconSvg,
  "tc-slot-3-decrease": tcSlot3DecreaseIconSvg,
  "tc-slot-4-increase": tcSlot4IncreaseIconSvg,
  "tc-slot-4-decrease": tcSlot4DecreaseIconSvg,
};

/**
 * Title text for each setting + direction combination (format: "subLabel\nmainLabel")
 */
const SETUP_TRACTION_TITLES: Record<string, string> = {
  "tc-slot-1-increase": "TC1",
  "tc-slot-1-decrease": "TC1",
  "tc-slot-2-increase": "TC2",
  "tc-slot-2-decrease": "TC2",
  "tc-slot-3-increase": "TC3",
  "tc-slot-3-decrease": "TC3",
  "tc-slot-4-increase": "TC4",
  "tc-slot-4-decrease": "TC4",
};

/**
 * @internal Exported for the usage catalog (#1814)
 *
 * The schema a context's stored settings parse through; `usage-catalog.ts`
 * hands it to usage data, which reports its leaves by the type rule.
 */
export const SetupTractionSettings = CommonSettings.extend({
  setting: z.enum(SETUP_TRACTION_MODES).default("tc-toggle"),
  ...setupKeySettingsFields,
  // Dial-surface settings (#795), under the `dial` root so keypad and dial keys
  // can't collide. catch: dial garbage degrades to dial defaults instead of
  // failing the whole parse (which would reset a keypad instance).
  dial: DialSettings.catch(() => DialSettings.parse({})),
});

export type SetupTractionSettings = z.infer<typeof SetupTractionSettings>;

/** @internal Exported for testing */
export const SETUP_TRACTION: SetupActionDefinition<SetupTractionSettings> = {
  parse: (raw, onDropped) => parseKeepingValidFields(SetupTractionSettings, raw, onDropped),
  key: {
    adjustments: SETUP_TRACTION_ADJUSTMENTS,
    commands: SETUP_TRACTION_COMMANDS,
    icons: SETUP_TRACTION_ICONS,
    titles: SETUP_TRACTION_TITLES,
    colorSource: tcSlot1IncreaseIconSvg,
    toggles: {
      // The DRS pattern (#827): a big locked "TC" title above a full-width
      // ON/OFF/N-A status bar, with the key border tracking the same state color.
      "tc-toggle": { state: (ird) => toggleStateOf(ird?.car.tractionControlOn), template: tcToggleTemplate },
    },
  },
  dial: SETUP_TRACTION_DIAL,
};

export const SETUP_TRACTION_UUID = "com.iracedeck.sd.core.setup-traction" as const;

/**
 * Setup Traction Action
 * Provides traction control in-car adjustments (TC Toggle, TC1–TC4).
 */
export class SetupTraction extends SetupAction<SetupTractionSettings> {
  constructor(logger?: ILogger) {
    super(SETUP_TRACTION, logger);
  }
}
