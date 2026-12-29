/** The neutral state's `display` group (#2142): the units the driver chose, which the engineer's briefs speak in too. */
import { type TelemetryData, unitSystemOf } from "@iracedeck/iracing-sdk";
import type { DisplayState } from "@iracedeck/sim-contract";

/** Metric while iRacing hasn't said. */
export function readDisplayState(telemetry: TelemetryData | null): DisplayState {
  const units = telemetry?.DisplayUnits;

  return { unitSystem: units === undefined ? "metric" : unitSystemOf(units) };
}
