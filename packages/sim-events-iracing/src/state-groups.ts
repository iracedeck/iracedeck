/**
 * iRacing's side of the neutral state (#714): how each group of
 * `@iracedeck/sim-contract`'s `SimState` is read from the latest tick. Every
 * group here changes with the translator's tick, after its own handling, so a
 * read on the change sees that tick.
 */
import {
  getTireChangeGranularity,
  hasFlag,
  PitSvFlags,
  type PlayerCar,
  readPlayerCar,
  type TelemetryData,
  tireNameOf,
} from "@iracedeck/iracing-sdk";
import type { CarState, FuelState, PitState, StateGroupProviders, StateSignal } from "@iracedeck/sim-contract";

import type { FuelLap } from "./diff/fuel-laps.js";
import { readDisplayState } from "./display-state.js";
import { numberOrNull } from "./number-or-null.js";
import { readRaceState } from "./race-state.js";
import { bearingOrNull, readSessionState } from "./session-state.js";
import type { LastStopTireTemps } from "./state.js";
import {
  getLastStopTireTemps,
  getLatestSessionInfo,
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
 * control or ABS: the first control at 0 is off.
 */
export function readCarState(telemetry: TelemetryData | null, isInReplay: boolean, car: PlayerCar): CarState {
  const tractionControl1 = numberOrNull(telemetry?.dcTractionControl);
  const absLevel = numberOrNull(telemetry?.dcABS);
  // Outside the car iRacing leaves 0 or an old value in these, and a replay on
  // screen is no moment of the driver's own. The replay state is the debounced
  // one: iRacing drops its flag for a moment in a seek.
  const out = telemetry?.IsOnTrack === true && !isInReplay ? telemetry : null;

  return {
    id: car.path,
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
    absOn: absLevel === null ? null : absLevel > 0,
    absLevel,
    brakeBias: numberOrNull(telemetry?.dcBrakeBias),
    brakeBiasFine: numberOrNull(telemetry?.dcBrakeBiasFine),
    peakBrakeBias: numberOrNull(telemetry?.dcPeakBrakeBias),
    brakeMisc: numberOrNull(telemetry?.dcBrakeMisc),
    engineBraking: numberOrNull(telemetry?.dcEngineBraking),
    enginePower: numberOrNull(telemetry?.dcEnginePower),
    throttleShape: numberOrNull(telemetry?.dcThrottleShape),
    launchRpm: numberOrNull(telemetry?.dcLaunchRPM),
    fuelMixture: numberOrNull(telemetry?.dcFuelMixture),
    fuelCutPosition: numberOrNull(telemetry?.dcFuelCutPosition),
    frontWing: numberOrNull(telemetry?.dcFrontWing),
    rearWing: numberOrNull(telemetry?.dcRearWing),
    differentialPreload: numberOrNull(telemetry?.dcDiffPreload),
    differentialEntry: numberOrNull(telemetry?.dcDiffEntry),
    differentialMiddle: numberOrNull(telemetry?.dcDiffMiddle),
    differentialExit: numberOrNull(telemetry?.dcDiffExit),
    frontAntiRollBar: numberOrNull(telemetry?.dcAntiRollFront),
    rearAntiRollBar: numberOrNull(telemetry?.dcAntiRollRear),
    powerSteering: numberOrNull(telemetry?.dcPowerSteering),
    steeringMaxForce: numberOrNull(telemetry?.SteeringWheelMaxForceNm),
    dashPage1: numberOrNull(telemetry?.dcDashPage),
    dashPage2: numberOrNull(telemetry?.dcDashPage2),
    leftWeightJacker: numberOrNull(telemetry?.dcWeightJackerLeft),
    rightWeightJacker: numberOrNull(telemetry?.dcWeightJackerRight),
    hybridDeployMode: numberOrNull(telemetry?.dcMGUKDeployMode),
    hybridRegenGain: numberOrNull(telemetry?.dcMGUKRegenGain),
    hybridFixedDeploy: numberOrNull(telemetry?.dcMGUKDeployFixed),
    tireCompound: tireNameOf(car, telemetry?.PlayerTireCompound),
    // `YawNorth`, never `Yaw`, which turns the other way and starts from the
    // track: it would swap a crosswind's sides and leave head and tail winds
    // right (#947).
    heading: bearingOrNull(out?.YawNorth),
  };
}

export function readFuelState(telemetry: TelemetryData | null, laps: readonly FuelLap[], car: PlayerCar): FuelState {
  return {
    level: numberOrNull(telemetry?.FuelLevel),
    levelShare: numberOrNull(telemetry?.FuelLevelPct),
    capacity: car.tankCapacity,
    density: car.fuelDensity,
    usedPerLap: laps.filter((lap) => lap.isValidForCalc).map((lap) => lap.fuelUsed),
  };
}

/** iRacing gives a spring setting in millimetres whatever units it shows (#953). */
function millimetresAsMetres(value: unknown): number | null {
  const millimetres = numberOrNull(value);

  return millimetres === null ? null : millimetres / 1000;
}

function readTireTemperatures(lastStop: LastStopTireTemps | null): PitState["lastStopTireTemperatures"] {
  if (!lastStop) return null;

  const { lf, rf, lr, rr } = lastStop.corners;

  return { leftFront: { ...lf }, rightFront: { ...rf }, leftRear: { ...lr }, rightRear: { ...rr } };
}

/** iRacing's switches are 0 and 1, and an older recording lacks them. */
function onOrNull(value: unknown): boolean | null {
  const number = numberOrNull(value);

  return number === null ? null : number !== 0;
}

/** What iRacing counts as no limit on the fast repairs. */
const UNLIMITED_FAST_REPAIRS = 255;

export function readPitState(
  telemetry: TelemetryData | null,
  lastStop: LastStopTireTemps | null,
  car: PlayerCar,
): PitState {
  const asked = numberOrNull(telemetry?.PitSvFlags);
  const isAsked = (flag: PitSvFlags): boolean | null => (asked === null ? null : hasFlag(asked, flag));
  const fastRepairsLeft = numberOrNull(telemetry?.FastRepairAvailable);

  return {
    lastStopTireTemperatures: readTireTemperatures(lastStop),
    leftRearSpring: millimetresAsMetres(telemetry?.dpWeightJackerLeft),
    rightRearSpring: millimetresAsMetres(telemetry?.dpWeightJackerRight),
    isServicing: telemetry?.PitstopActive ?? null,
    refuelRequested: isAsked(PitSvFlags.FuelFill),
    refuelAmount: numberOrNull(telemetry?.PitSvFuel),
    autofuelOn: onOrNull(telemetry?.dpFuelAutoFillActive),
    autofuelAvailable: onOrNull(telemetry?.dpFuelAutoFillEnabled),
    leftFrontTireRequested: isAsked(PitSvFlags.LFTireChange),
    rightFrontTireRequested: isAsked(PitSvFlags.RFTireChange),
    leftRearTireRequested: isAsked(PitSvFlags.LRTireChange),
    rightRearTireRequested: isAsked(PitSvFlags.RRTireChange),
    tireChangeGranularity: getTireChangeGranularity(telemetry),
    tireCompound: tireNameOf(car, telemetry?.PitSvTireCompound),
    tireCompounds: car.tires.map((tire) => tire.name),
    tearoffRequested: isAsked(PitSvFlags.WindshieldTearoff),
    fastRepairRequested: isAsked(PitSvFlags.FastRepair),
    fastRepairsLeft: fastRepairsLeft === UNLIMITED_FAST_REPAIRS ? null : fastRepairsLeft,
  };
}

const translatorSignal: StateSignal = { onChange: onTranslatorTick, moment: getStateMoment };

/** The groups the translator fills. */
export const TRANSLATOR_STATE_GROUPS: Omit<StateGroupProviders, "replay" | "camera"> = {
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
      const sessionInfo = getLatestSessionInfo();

      return () => readFuelState(telemetry, laps, readPlayerCar(sessionInfo));
    },
  },
  pit: {
    signal: translatorSignal,
    capture: () => {
      const telemetry = getLatestTelemetry();
      const lastStop = getLastStopTireTemps();
      const sessionInfo = getLatestSessionInfo();

      return () => readPitState(telemetry, lastStop, readPlayerCar(sessionInfo));
    },
  },
  car: {
    signal: translatorSignal,
    capture: () => {
      const telemetry = getLatestTelemetry();
      const sessionInfo = getLatestSessionInfo();
      const inReplay = isInReplay();

      return () => readCarState(telemetry, inReplay, readPlayerCar(sessionInfo));
    },
  },
};
