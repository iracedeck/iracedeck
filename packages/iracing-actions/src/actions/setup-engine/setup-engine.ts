import { CommonSettings } from "@iracedeck/deck-core";
import boostLevelDecreaseIconSvg from "@iracedeck/icons/setup-engine/boost-level-decrease.svg";
import boostLevelIncreaseIconSvg from "@iracedeck/icons/setup-engine/boost-level-increase.svg";
import enginePowerDecreaseIconSvg from "@iracedeck/icons/setup-engine/engine-power-decrease.svg";
import enginePowerIncreaseIconSvg from "@iracedeck/icons/setup-engine/engine-power-increase.svg";
import launchRpmDecreaseIconSvg from "@iracedeck/icons/setup-engine/launch-rpm-decrease.svg";
import launchRpmIncreaseIconSvg from "@iracedeck/icons/setup-engine/launch-rpm-increase.svg";
import throttleShapingDecreaseIconSvg from "@iracedeck/icons/setup-engine/throttle-shaping-decrease.svg";
import throttleShapingIncreaseIconSvg from "@iracedeck/icons/setup-engine/throttle-shaping-increase.svg";
import type { ILogger } from "@iracedeck/logger";
import z from "zod";

import { parseKeepingValidFields } from "../../shared/keep-valid-settings.js";
import { SetupAction, type SetupActionDefinition } from "../../shared/setup-action.js";
import { setupKeySettingsFields } from "../../shared/setup-key-view.js";
import { DialSettings, SETUP_ENGINE_DIAL } from "./setup-engine-dial.js";
import { SETUP_ENGINE_ADJUSTMENTS, SETUP_ENGINE_COMMANDS, SETUP_ENGINE_MODES } from "./setup-engine-modes.js";

/**
 * Flat icon lookup record mapping setting + direction keys to standalone SVG templates.
 */
const SETUP_ENGINE_ICONS: Record<string, string> = {
  "engine-power-increase": enginePowerIncreaseIconSvg,
  "engine-power-decrease": enginePowerDecreaseIconSvg,
  "throttle-shaping-increase": throttleShapingIncreaseIconSvg,
  "throttle-shaping-decrease": throttleShapingDecreaseIconSvg,
  "boost-level-increase": boostLevelIncreaseIconSvg,
  "boost-level-decrease": boostLevelDecreaseIconSvg,
  "launch-rpm-increase": launchRpmIncreaseIconSvg,
  "launch-rpm-decrease": launchRpmDecreaseIconSvg,
};

/**
 * Title text for each setting + direction combination (format: "subLabel\nmainLabel")
 */
const SETUP_ENGINE_TITLES: Record<string, string> = {
  "engine-power-increase": "ENG POWER",
  "engine-power-decrease": "ENG POWER",
  "throttle-shaping-increase": "THROTTLE",
  "throttle-shaping-decrease": "THROTTLE",
  "boost-level-increase": "BOOST",
  "boost-level-decrease": "BOOST",
  "launch-rpm-increase": "LAUNCH RPM",
  "launch-rpm-decrease": "LAUNCH RPM",
};

/**
 * @internal Exported for the usage catalog (#1814)
 *
 * The schema a context's stored settings parse through; `usage-catalog.ts`
 * hands it to usage data, which reports its leaves by the type rule.
 */
export const SetupEngineSettings = CommonSettings.extend({
  setting: z.enum(SETUP_ENGINE_MODES).default("engine-power"),
  ...setupKeySettingsFields,
  // Dial-surface settings (#798), under the `dial` root so keypad and dial keys
  // can't collide. catch: dial garbage degrades to dial defaults instead of
  // failing the whole parse (which would reset a keypad instance).
  dial: DialSettings.catch(() => DialSettings.parse({})),
});

export type SetupEngineSettings = z.infer<typeof SetupEngineSettings>;

/** @internal Exported for testing */
export const SETUP_ENGINE: SetupActionDefinition<SetupEngineSettings> = {
  parse: (raw, onDropped) => parseKeepingValidFields(SetupEngineSettings, raw, onDropped),
  key: {
    adjustments: SETUP_ENGINE_ADJUSTMENTS,
    commands: SETUP_ENGINE_COMMANDS,
    icons: SETUP_ENGINE_ICONS,
    titles: SETUP_ENGINE_TITLES,
    colorSource: enginePowerIncreaseIconSvg,
  },
  dial: SETUP_ENGINE_DIAL,
};

export const SETUP_ENGINE_UUID = "com.iracedeck.sd.core.setup-engine" as const;

/**
 * Setup Engine Action
 * Provides engine-related in-car adjustments (engine power, throttle shaping,
 * boost level, launch RPM).
 */
export class SetupEngine extends SetupAction<SetupEngineSettings> {
  constructor(logger?: ILogger) {
    super(SETUP_ENGINE, logger);
  }
}
