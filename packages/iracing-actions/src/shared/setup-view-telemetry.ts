/**
 * Where iRacing reports the value each setup "View …" shows, for the setup
 * actions that have not moved to the neutral state yet (#714). It goes when the
 * last one has.
 */
import type { UnitSystem } from "@iracedeck/app-constants";
import { DisplayUnits, type TelemetryData } from "@iracedeck/iracing-sdk";

import { getViewIdForAdjustment } from "./adjust-styles.js";
import { isViewSetting, NO_READING, type ViewReading, type ViewSettingId } from "./setup-view.js";

const TELEMETRY_FIELDS: Readonly<Record<ViewSettingId, keyof TelemetryData>> = {
  "view-brake-bias": "dcBrakeBias",
  "view-brake-bias-fine": "dcBrakeBiasFine",
  "view-peak-brake-bias": "dcPeakBrakeBias",
  "view-brake-misc": "dcBrakeMisc",
  "view-engine-braking": "dcEngineBraking",
  "view-abs-adjust": "dcABS",
  "view-tc-slot-1": "dcTractionControl",
  "view-tc-slot-2": "dcTractionControl2",
  "view-tc-slot-3": "dcTractionControl3",
  "view-tc-slot-4": "dcTractionControl4",
  "view-fuel-mixture": "dcFuelMixture",
  "view-fuel-cut-position": "dcFuelCutPosition",
  "view-engine-power": "dcEnginePower",
  "view-throttle-shape": "dcThrottleShape",
  "view-launch-rpm": "dcLaunchRPM",
  "view-front-wing": "dcFrontWing",
  "view-rear-wing": "dcRearWing",
  "view-diff-preload": "dcDiffPreload",
  "view-diff-entry": "dcDiffEntry",
  "view-diff-middle": "dcDiffMiddle",
  "view-diff-exit": "dcDiffExit",
  "view-anti-roll-front": "dcAntiRollFront",
  "view-anti-roll-rear": "dcAntiRollRear",
  "view-power-steering": "dcPowerSteering",
  "view-weight-jacker-left": "dcWeightJackerLeft",
  "view-weight-jacker-right": "dcWeightJackerRight",
  "view-lr-spring-offset": "dpWeightJackerLeft",
  "view-rr-spring-offset": "dpWeightJackerRight",
  "view-mguk-deploy-mode": "dcMGUKDeployMode",
  "view-mguk-regen-gain": "dcMGUKRegenGain",
  "view-mguk-deploy-fixed": "dcMGUKDeployFixed",
};

/** The driver's choice of units on a key: `auto` follows iRacing's own (#953). */
export type UnitsPreference = "auto" | UnitSystem;

/**
 * What the car reports for a mode, a View or the adjustment it belongs to. The
 * units follow iRacing's `DisplayUnits`, metric until it has said, unless
 * `units` names them.
 */
export function readingOf(
  setting: string,
  telemetry: TelemetryData | null | undefined,
  units: UnitsPreference = "auto",
): ViewReading {
  const viewId = isViewSetting(setting) ? setting : getViewIdForAdjustment(setting);

  if (!viewId || !telemetry) return NO_READING;

  const value = telemetry[TELEMETRY_FIELDS[viewId]];
  const simUnits = telemetry.DisplayUnits === DisplayUnits.English ? "imperial" : "metric";

  return {
    value: typeof value === "number" ? value : null,
    unitSystem: units === "auto" ? simUnits : units,
  };
}
