import type { UnitSystem } from "@iracedeck/app-constants";
import { DisplayUnits } from "@iracedeck/iracing-native";

/**
 * Maps iRacing's DisplayUnits value onto the sim-neutral unit system: Metric is
 * metric, anything else — English, or a value not yet known — is imperial.
 * @param displayUnits - The iRacing DisplayUnits value (0=English, 1=Metric)
 * @returns `"metric"` for Metric, otherwise `"imperial"`
 */
export function unitSystemOf(displayUnits: DisplayUnits | number | undefined): UnitSystem {
  return displayUnits === DisplayUnits.Metric ? "metric" : "imperial";
}
