/**
 * iRacing's side of the neutral state (#714): how each group of
 * `@iracedeck/sim-contract`'s `SimState` is read from the latest tick. Every
 * group here changes with the translator's tick, after its own handling, so a
 * read on the change sees that tick.
 */
import {
  EngineWarnings,
  getTireChangeGranularity,
  hasFlag,
  hasPitLimiter,
  hasVisor,
  isPitLimiterEngaged,
  isPlayerInPitStall,
  parseTrackPitSpeedLimit,
  PitSvFlags,
  type PlayerCar,
  readPlayerCar,
  type TelemetryData,
  tireNameOf,
} from "@iracedeck/iracing-sdk";
import type {
  CarState,
  DrsState,
  EngineState,
  FuelState,
  PitState,
  StateGroupProviders,
  StateSignal,
} from "@iracedeck/sim-contract";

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
 * iRacing has no value for the ignition. The voltage is about 0 with it off and
 * 13.4 with it on, and halfway between them noise can't turn it over.
 */
const IGNITION_ON_VOLTS = 6;

/** Below the slowest idle seen, near 900, and above the 300 a standing engine reports. */
const RUNNING_ENGINE_RPM = 500;

/**
 * iRacing takes back its stalled warning as soon as the starter turns the
 * engine, long before it runs, so the speed tells the two apart (#1438).
 */
function engineState(telemetry: TelemetryData | null): EngineState | null {
  const warnings = numberOrNull(telemetry?.EngineWarnings);
  const rpm = numberOrNull(telemetry?.RPM);
  const isFast = rpm === null || rpm >= RUNNING_ENGINE_RPM;

  if (warnings === null) return rpm === null ? null : isFast ? "running" : "stopped";

  if (hasFlag(warnings, EngineWarnings.EngineStalled)) return "stopped";

  return isFast ? "running" : "cranking";
}

function ignitionOn(telemetry: TelemetryData | null): boolean | null {
  const volts = numberOrNull(telemetry?.Voltage);

  return volts === null ? null : volts >= IGNITION_ON_VOLTS;
}

/** iRacing's `DRS_Status`, from 0 up. */
const DRS_STATES: readonly DrsState[] = ["unavailable", "next-zone", "ready", "active"];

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
    number: car.number,
    isDriverIn: telemetry?.IsOnTrack ?? null,
    isInPitStall: telemetry && isPlayerInPitStall(telemetry),
    speed: numberOrNull(out?.Speed),
    gear: numberOrNull(out?.Gear),
    engineSpeed: numberOrNull(out?.RPM),
    engine: engineState(out),
    ignitionOn: ignitionOn(out),
    waterTemperature: numberOrNull(out?.WaterTemp),
    oilTemperature: numberOrNull(out?.OilTemp),
    pitLimiterOn: hasPitLimiter(telemetry) ? isPitLimiterEngaged(telemetry) : null,
    pushToPassOn: telemetry?.P2P_Status ?? null,
    drs: DRS_STATES[telemetry?.DRS_Status ?? -1] ?? null,
    hasVisorTearoffs: out && hasVisor(out),
    hasWiperSwitch: out && out.dcToggleWindshieldWipers !== undefined,
    hasSingleWipe: out && out.dcTriggerWindshieldWipers !== undefined,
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

const METRES_PER_SECOND = { kmh: 1 / 3.6, mph: 0.44704 } as const;

/** The limit the track publishes for its pit road, in m/s. */
export function readPitSpeedLimit(sessionInfo: Readonly<Record<string, unknown>> | null): number | null {
  const { TrackPitSpeedLimit } = (sessionInfo?.WeekendInfo ?? {}) as Readonly<Record<string, unknown>>;
  const limit = parseTrackPitSpeedLimit(TrackPitSpeedLimit);

  return limit && limit.value * METRES_PER_SECOND[limit.unit];
}

export function readPitState(
  telemetry: TelemetryData | null,
  lastStop: LastStopTireTemps | null,
  car: PlayerCar,
  speedLimit: number | null,
): PitState {
  const asked = numberOrNull(telemetry?.PitSvFlags);
  const isAsked = (flag: PitSvFlags): boolean | null => (asked === null ? null : hasFlag(asked, flag));
  const fastRepairsLeft = numberOrNull(telemetry?.FastRepairAvailable);

  return {
    lastStopTireTemperatures: readTireTemperatures(lastStop),
    leftRearSpring: millimetresAsMetres(telemetry?.dpWeightJackerLeft),
    rightRearSpring: millimetresAsMetres(telemetry?.dpWeightJackerRight),
    speedLimit,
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

      return () => readPitState(telemetry, lastStop, readPlayerCar(sessionInfo), readPitSpeedLimit(sessionInfo));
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
