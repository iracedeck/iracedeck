/**
 * iRacing's side of the neutral state (#714): how each group of
 * `@iracedeck/sim-contract`'s `SimState` is read from the latest tick. Every
 * group here changes with the translator's tick, after its own handling, so a
 * read on the change sees that tick.
 */
import type { TelemetryData } from "@iracedeck/iracing-sdk";
import type { CarState, StateGroupProviders, StateSignal } from "@iracedeck/sim-contract";

import { getLatestTelemetry, onTranslatorTick } from "./translator.js";

/** A number iRacing reports, or `null` where the car or the session has none. */
function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * The driver's own car, from one tick. A variable iRacing leaves out is a
 * control the car lacks. iRacing has no switch of its own to read for traction
 * control: the first control at 0 is off.
 */
export function readCarState(telemetry: TelemetryData | null): CarState {
  const tractionControl1 = numberOrNull(telemetry?.dcTractionControl);

  return {
    tractionControlOn: tractionControl1 === null ? null : tractionControl1 > 0,
    tractionControl1,
    tractionControl2: numberOrNull(telemetry?.dcTractionControl2),
    tractionControl3: numberOrNull(telemetry?.dcTractionControl3),
    tractionControl4: numberOrNull(telemetry?.dcTractionControl4),
  };
}

/** iRacing's telemetry is a new object every tick, and never changed after. */
const translatorSignal: StateSignal = { onChange: onTranslatorTick, moment: getLatestTelemetry };

/** The groups the translator fills. */
export const TRANSLATOR_STATE_GROUPS: Pick<StateGroupProviders, "car"> = {
  car: {
    signal: translatorSignal,
    capture: () => {
      const telemetry = getLatestTelemetry();

      return () => readCarState(telemetry);
    },
  },
};
