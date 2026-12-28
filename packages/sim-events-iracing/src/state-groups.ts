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

/** The driver's own car, from one tick. A variable iRacing leaves out is a control the car lacks. */
export function readCarState(telemetry: TelemetryData | null): CarState {
  return {
    tractionControl1: numberOrNull(telemetry?.dcTractionControl),
    tractionControl2: numberOrNull(telemetry?.dcTractionControl2),
    tractionControl3: numberOrNull(telemetry?.dcTractionControl3),
    tractionControl4: numberOrNull(telemetry?.dcTractionControl4),
  };
}

const translatorSignal: StateSignal = { onChange: onTranslatorTick };

/** The groups the translator fills. */
export const TRANSLATOR_STATE_GROUPS: Pick<StateGroupProviders, "car"> = {
  car: { signal: translatorSignal, read: () => readCarState(getLatestTelemetry()) },
};
