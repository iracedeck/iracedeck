/**
 * iRacing's side of the neutral state (#714): how each group of
 * `@iracedeck/sim-contract`'s `SimState` is read from the latest tick. Every
 * group here changes with the translator's tick, after its own handling, so a
 * read on the change sees that tick.
 */
import type { TelemetryData } from "@iracedeck/iracing-sdk";
import type { CarState, FuelState, PitState, StateGroupProviders, StateSignal } from "@iracedeck/sim-contract";

import type { FuelLap } from "./diff/fuel-laps.js";
import { readDisplayState } from "./display-state.js";
import { numberOrNull } from "./number-or-null.js";
import { readRaceState } from "./race-state.js";
import { bearingOrNull, readSessionState } from "./session-state.js";
import type { LastStopTireTemps } from "./state.js";
import {
  getLastStopTireTemps,
  getLatestTelemetry,
  getStateMoment,
  isInReplay,
  onTranslatorTick,
  takeFuelLaps,
  takeRaceReadings,
} from "./translator.js";

/**
 * The driver's own car, from one tick. A variable iRacing leaves out is a
 * control the car lacks. iRacing has no switch of its own to read for traction
 * control: the first control at 0 is off.
 */
export function readCarState(telemetry: TelemetryData | null, isInReplay: boolean): CarState {
  const tractionControl1 = numberOrNull(telemetry?.dcTractionControl);
  // Outside the car iRacing leaves 0 or an old value in these, and a replay on
  // screen is no moment of the driver's own. The replay state is the debounced
  // one: iRacing drops its flag for a moment in a seek.
  const out = telemetry?.IsOnTrack === true && !isInReplay ? telemetry : null;

  return {
    speed: numberOrNull(out?.Speed),
    gear: numberOrNull(out?.Gear),
    engineSpeed: numberOrNull(out?.RPM),
    waterTemperature: numberOrNull(out?.WaterTemp),
    oilTemperature: numberOrNull(out?.OilTemp),
    tractionControlOn: tractionControl1 === null ? null : tractionControl1 > 0,
    tractionControl1,
    tractionControl2: numberOrNull(telemetry?.dcTractionControl2),
    tractionControl3: numberOrNull(telemetry?.dcTractionControl3),
    tractionControl4: numberOrNull(telemetry?.dcTractionControl4),
    // `YawNorth`, never `Yaw`, which turns the other way and starts from the
    // track: it would swap a crosswind's sides and leave head and tail winds
    // right (#947).
    heading: bearingOrNull(out?.YawNorth),
  };
}

export function readFuelState(telemetry: TelemetryData | null, laps: readonly FuelLap[]): FuelState {
  return {
    level: numberOrNull(telemetry?.FuelLevel),
    levelShare: numberOrNull(telemetry?.FuelLevelPct),
    usedPerLap: laps.filter((lap) => lap.isValidForCalc).map((lap) => lap.fuelUsed),
  };
}

export function readPitState(lastStop: LastStopTireTemps | null): PitState {
  if (!lastStop) return { lastStopTireTemperatures: null };

  const { lf, rf, lr, rr } = lastStop.corners;

  return {
    lastStopTireTemperatures: {
      leftFront: { ...lf },
      rightFront: { ...rf },
      leftRear: { ...lr },
      rightRear: { ...rr },
    },
  };
}

const translatorSignal: StateSignal = { onChange: onTranslatorTick, moment: getStateMoment };

/** The groups the translator fills. */
export const TRANSLATOR_STATE_GROUPS: Omit<StateGroupProviders, "replay"> = {
  race: {
    signal: translatorSignal,
    capture: () => {
      const readings = takeRaceReadings();

      return () => readRaceState(readings);
    },
  },
  session: {
    signal: translatorSignal,
    capture: () => {
      const readings = takeRaceReadings();

      return () => readSessionState(readings);
    },
  },
  display: {
    signal: translatorSignal,
    capture: () => {
      const telemetry = getLatestTelemetry();

      return () => readDisplayState(telemetry);
    },
  },
  fuel: {
    signal: translatorSignal,
    capture: () => {
      const telemetry = getLatestTelemetry();
      const laps = takeFuelLaps();

      return () => readFuelState(telemetry, laps);
    },
  },
  pit: {
    signal: translatorSignal,
    capture: () => {
      const lastStop = getLastStopTireTemps();

      return () => readPitState(lastStop);
    },
  },
  car: {
    signal: translatorSignal,
    capture: () => {
      const telemetry = getLatestTelemetry();

      const inReplay = isInReplay();

      return () => readCarState(telemetry, inReplay);
    },
  },
};
