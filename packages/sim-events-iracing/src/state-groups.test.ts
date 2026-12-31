import { EngineWarnings, PitSvFlags, type PlayerCar, type TelemetryData } from "@iracedeck/iracing-sdk";
import { describe, expect, it } from "vitest";

import type { FuelLap } from "./diff/fuel-laps.js";
import { readDisplayState } from "./display-state.js";
import { readCarState, readFuelState, readPitSpeedLimit, readPitState } from "./state-groups.js";

const NO_CAR: PlayerCar = { number: null, path: null, tankCapacity: null, fuelDensity: null, tires: [] };
const CAR: PlayerCar = {
  number: "07",
  path: "mx5 mx52016",
  tankCapacity: 45,
  fuelDensity: 0.75,
  tires: [
    { index: 0, name: "Hard" },
    { index: 2, name: "Wet" },
  ],
};

const NONE = {
  id: null,
  number: null,
  isDriverIn: null,
  isInPitStall: null,
  speed: null,
  gear: null,
  engineSpeed: null,
  engine: null,
  ignitionOn: null,
  waterTemperature: null,
  oilTemperature: null,
  pitLimiterOn: null,
  pushToPassOn: null,
  drs: null,
  hasVisorTearoffs: null,
  hasWiperSwitch: null,
  hasSingleWipe: null,
  tractionControlOn: null,
  tractionControl1: null,
  tractionControl2: null,
  tractionControl3: null,
  tractionControl4: null,
  absOn: null,
  absLevel: null,
  brakeBias: null,
  brakeBiasFine: null,
  peakBrakeBias: null,
  brakeMisc: null,
  engineBraking: null,
  enginePower: null,
  throttleShape: null,
  launchRpm: null,
  fuelMixture: null,
  fuelCutPosition: null,
  frontWing: null,
  rearWing: null,
  differentialPreload: null,
  differentialEntry: null,
  differentialMiddle: null,
  differentialExit: null,
  frontAntiRollBar: null,
  rearAntiRollBar: null,
  powerSteering: null,
  steeringMaxForce: null,
  dashPage1: null,
  dashPage2: null,
  leftWeightJacker: null,
  rightWeightJacker: null,
  hybridDeployMode: null,
  hybridRegenGain: null,
  hybridFixedDeploy: null,
  tireCompound: null,
  heading: null,
};

describe("readCarState", () => {
  it("hands on each traction control as the car shows it, 0 included", () => {
    const telemetry = {
      dcTractionControl: 0,
      dcTractionControl2: 1.5,
      dcTractionControl3: 7,
      dcTractionControl4: 12,
    } as TelemetryData;

    expect(readCarState(telemetry, false, NO_CAR)).toEqual({
      ...NONE,
      isInPitStall: false,
      tractionControlOn: false,
      tractionControl1: 0,
      tractionControl2: 1.5,
      tractionControl3: 7,
      tractionControl4: 12,
    });
  });

  it("has traction control on while the first control is above 0", () => {
    expect(readCarState({ dcTractionControl: 1 } as TelemetryData, false, NO_CAR).tractionControlOn).toBe(true);
  });

  it("is null for a control the car lacks, a reading that is no number, and no telemetry", () => {
    expect(readCarState({} as TelemetryData, false, NO_CAR)).toEqual({ ...NONE, isInPitStall: false });
    expect(readCarState({ dcTractionControl: Number.NaN } as TelemetryData, false, NO_CAR)).toEqual({
      ...NONE,
      isInPitStall: false,
    });
    expect(readCarState(null, false, NO_CAR)).toEqual(NONE);
  });

  it("hands on what the car is set to, in the car's own numbers", () => {
    const settings = {
      dcABS: 1,
      dcBrakeBias: 2,
      dcBrakeBiasFine: 3,
      dcPeakBrakeBias: 4,
      dcBrakeMisc: 5,
      dcEngineBraking: 6,
      dcEnginePower: 7,
      dcThrottleShape: 8,
      dcLaunchRPM: 9,
      dcFuelMixture: 10,
      dcFuelCutPosition: 11,
      dcFrontWing: 12,
      dcRearWing: 13,
      dcDiffPreload: 14,
      dcDiffEntry: 15,
      dcDiffMiddle: 16,
      dcDiffExit: 17,
      dcAntiRollFront: 18,
      dcAntiRollRear: 19,
      dcPowerSteering: 20,
      SteeringWheelMaxForceNm: 29.4,
      dcDashPage: 3,
      dcDashPage2: 4,
      dcWeightJackerLeft: 21,
      dcWeightJackerRight: 22,
      dcMGUKDeployMode: 23,
      dcMGUKRegenGain: 24,
      dcMGUKDeployFixed: 25,
    } as TelemetryData;

    expect(readCarState(settings, false, NO_CAR)).toEqual({
      ...NONE,
      isInPitStall: false,
      absOn: true,
      absLevel: 1,
      brakeBias: 2,
      brakeBiasFine: 3,
      peakBrakeBias: 4,
      brakeMisc: 5,
      engineBraking: 6,
      enginePower: 7,
      throttleShape: 8,
      launchRpm: 9,
      fuelMixture: 10,
      fuelCutPosition: 11,
      frontWing: 12,
      rearWing: 13,
      differentialPreload: 14,
      differentialEntry: 15,
      differentialMiddle: 16,
      differentialExit: 17,
      frontAntiRollBar: 18,
      rearAntiRollBar: 19,
      powerSteering: 20,
      steeringMaxForce: 29.4,
      dashPage1: 3,
      dashPage2: 4,
      leftWeightJacker: 21,
      rightWeightJacker: 22,
      hybridDeployMode: 23,
      hybridRegenGain: 24,
      hybridFixedDeploy: 25,
    });
  });

  it("has ABS off at 0 and unknown on a car without it", () => {
    expect(readCarState({ dcABS: 0 } as TelemetryData, false, NO_CAR)).toMatchObject({ absOn: false, absLevel: 0 });
    expect(readCarState({} as TelemetryData, false, NO_CAR).absOn).toBeNull();
  });

  it("names the car and the tires on it", () => {
    expect(readCarState({ PlayerTireCompound: 2 } as TelemetryData, false, CAR)).toEqual({
      ...NONE,
      isInPitStall: false,
      id: "mx5 mx52016",
      number: "07",
      tireCompound: "Wet",
    });
    expect(readCarState({ PlayerTireCompound: 1 } as TelemetryData, false, CAR).tireCompound).toBeNull();
  });

  it("has a heading, clockwise from north, only while the driver is out in the car", () => {
    const out = { YawNorth: Math.PI / 2, IsOnTrack: true } as TelemetryData;

    expect(readCarState(out, false, NO_CAR).heading).toBeCloseTo(90, 6);
    expect(readCarState({ ...out, IsOnTrack: false }, false, NO_CAR).heading).toBeNull();
    expect(readCarState(out, true, NO_CAR).heading).toBeNull();
  });
});

describe("readCarState while the driver is out in the car", () => {
  const out = { IsOnTrack: true, Speed: 53.4, Gear: 4, RPM: 6512, WaterTemp: 88.5, OilTemp: 101.2 } as TelemetryData;

  it("has the speed, the gear and the engine", () => {
    expect(readCarState(out, false, NO_CAR)).toMatchObject({
      speed: 53.4,
      gear: 4,
      engineSpeed: 6512,
      waterTemperature: 88.5,
      oilTemperature: 101.2,
    });
    expect(readCarState({ ...out, Speed: 0, Gear: -1 }, false, NO_CAR)).toMatchObject({ speed: 0, gear: -1 });
  });

  it("has none of them outside the car, in a replay, or where iRacing gives none", () => {
    const nothing = { ...NONE, isInPitStall: false };

    expect(readCarState({ ...out, IsOnTrack: false }, false, NO_CAR)).toEqual({ ...nothing, isDriverIn: false });
    expect(readCarState(out, true, NO_CAR)).toEqual({ ...nothing, isDriverIn: true });
    expect(readCarState({ IsOnTrack: true } as TelemetryData, false, NO_CAR)).toEqual({
      ...nothing,
      isDriverIn: true,
      hasVisorTearoffs: false,
      hasWiperSwitch: false,
      hasSingleWipe: false,
    });
  });

  it.each([
    [{ EngineWarnings: EngineWarnings.EngineStalled, RPM: 300 }, "stopped"],
    [{ EngineWarnings: 0, RPM: 420 }, "cranking"],
    [{ EngineWarnings: 0, RPM: 500 }, "running"],
    [{ EngineWarnings: 0 }, "running"],
    [{ RPM: 900 }, "running"],
    [{ RPM: 300 }, "stopped"],
    [{}, null],
  ])("reads the engine from %o", (values, expected) => {
    const { RPM: _rpm, ...rest } = out;

    expect(readCarState({ ...rest, ...values } as TelemetryData, false, NO_CAR).engine).toBe(expected);
  });

  it.each([
    [13.4, true],
    [6, true],
    [5.9, false],
    [undefined, null],
  ])("reads the ignition from %s volts", (Voltage, expected) => {
    expect(readCarState({ ...out, Voltage } as TelemetryData, false, NO_CAR).ignitionOn).toBe(expected);
  });

  it("tells a visor from wipers by the controls the car has, whatever they say", () => {
    expect(readCarState({ ...out, dcTearOffVisor: false } as TelemetryData, false, NO_CAR)).toMatchObject({
      hasVisorTearoffs: true,
      hasWiperSwitch: false,
      hasSingleWipe: false,
    });
    expect(readCarState({ ...out, dcToggleWindshieldWipers: false } as TelemetryData, false, NO_CAR)).toMatchObject({
      hasVisorTearoffs: false,
      hasWiperSwitch: true,
      hasSingleWipe: false,
    });
    expect(readCarState({ ...out, dcTriggerWindshieldWipers: false } as TelemetryData, false, NO_CAR)).toMatchObject({
      hasWiperSwitch: false,
      hasSingleWipe: true,
    });
  });
});

describe("readCarState and what the car can use", () => {
  it("has a pit limiter that is on or off, and none on a car without the control", () => {
    const limiter = { dcPitSpeedLimiterToggle: false } as TelemetryData;

    expect(
      readCarState({ ...limiter, EngineWarnings: EngineWarnings.PitSpeedLimiter }, false, NO_CAR).pitLimiterOn,
    ).toBe(true);
    expect(readCarState(limiter, false, NO_CAR).pitLimiterOn).toBe(false);
    expect(
      readCarState({ EngineWarnings: EngineWarnings.PitSpeedLimiter } as TelemetryData, false, NO_CAR).pitLimiterOn,
    ).toBeNull();
  });

  it("has push to pass on, off or absent", () => {
    expect(readCarState({ P2P_Status: true } as TelemetryData, false, NO_CAR).pushToPassOn).toBe(true);
    expect(readCarState({ P2P_Status: false } as TelemetryData, false, NO_CAR).pushToPassOn).toBe(false);
    expect(readCarState({} as TelemetryData, false, NO_CAR).pushToPassOn).toBeNull();
  });

  it.each([
    [0, "unavailable"],
    [1, "next-zone"],
    [2, "ready"],
    [3, "active"],
    [4, null],
    [undefined, null],
  ])("reads DRS_Status %s", (DRS_Status, expected) => {
    expect(readCarState({ DRS_Status } as TelemetryData, false, NO_CAR).drs).toBe(expected);
  });

  it("stands in its stall by iRacing's own flag", () => {
    expect(readCarState({ PlayerCarInPitStall: true } as TelemetryData, false, NO_CAR).isInPitStall).toBe(true);
    expect(readCarState({ PlayerCarInPitStall: false } as TelemetryData, false, NO_CAR).isInPitStall).toBe(false);
  });
});

describe("readDisplayState", () => {
  it.each([
    [1, "metric"],
    [0, "imperial"],
    [undefined, "metric"],
  ])("takes DisplayUnits %s as %s", (units, expected) => {
    expect(readDisplayState({ DisplayUnits: units } as TelemetryData).unitSystem).toBe(expected);
  });

  it("is metric with no telemetry", () => {
    expect(readDisplayState(null).unitSystem).toBe("metric");
  });
});

describe("readFuelState", () => {
  const lap = (fuelUsed: number, isValidForCalc = true) => ({ fuelUsed, isValidForCalc }) as FuelLap;

  it("reads the tank and the laps that count, oldest first", () => {
    const telemetry = { FuelLevel: 40.5, FuelLevelPct: 0.5 } as TelemetryData;

    expect(readFuelState(telemetry, [lap(2.1), lap(9, false), lap(2.3)], CAR)).toEqual({
      level: 40.5,
      levelShare: 0.5,
      capacity: 45,
      density: 0.75,
      usedPerLap: [2.1, 2.3],
    });
  });

  it("is null with no telemetry, and keeps the laps", () => {
    expect(readFuelState(null, [lap(2.1)], NO_CAR)).toEqual({
      level: null,
      levelShare: null,
      capacity: null,
      density: null,
      usedPerLap: [2.1],
    });
  });
});

describe("readPitState", () => {
  it("names each tire", () => {
    const zones = (inside: number) => ({ inside, middle: inside + 1, outside: inside + 2 });
    const corners = { lf: zones(60), rf: zones(70), lr: zones(80), rr: zones(90) };

    expect(readPitState(null, { corners }, NO_CAR, null).lastStopTireTemperatures).toEqual({
      leftFront: zones(60),
      rightFront: zones(70),
      leftRear: zones(80),
      rightRear: zones(90),
    });
  });

  it("has none before the first stop", () => {
    expect(readPitState(null, null, NO_CAR, null).lastStopTireTemperatures).toBeNull();
  });

  it("has what the next stop changes on each rear spring, in metres, 0 included", () => {
    const telemetry = { dpWeightJackerLeft: 3.175, dpWeightJackerRight: 0 } as TelemetryData;
    const { leftRearSpring, rightRearSpring } = readPitState(telemetry, null, NO_CAR, null);

    expect(leftRearSpring).toBeCloseTo(0.003175, 9);
    expect(rightRearSpring).toBe(0);
  });

  it("has no spring change on a car without that spring", () => {
    expect(readPitState({ dpWeightJackerRight: 2.5 } as TelemetryData, null, NO_CAR, null).leftRearSpring).toBeNull();
    expect(readPitState(null, null, NO_CAR, null).rightRearSpring).toBeNull();
  });

  it("has what is asked for at the next stop", () => {
    const telemetry = {
      PitSvFlags: PitSvFlags.LFTireChange | PitSvFlags.RRTireChange | PitSvFlags.FuelFill | PitSvFlags.FastRepair,
      PitSvFuel: 31.5,
      PitSvTireCompound: 0,
      PitstopActive: false,
      dpFuelAutoFillActive: 0,
      dpFuelAutoFillEnabled: 1,
      dpLTireChange: 0,
      FastRepairAvailable: 2,
    } as TelemetryData;

    expect(readPitState(telemetry, null, CAR, null)).toMatchObject({
      isServicing: false,
      refuelRequested: true,
      refuelAmount: 31.5,
      autofuelOn: false,
      autofuelAvailable: true,
      leftFrontTireRequested: true,
      rightFrontTireRequested: false,
      leftRearTireRequested: false,
      rightRearTireRequested: true,
      tireChangeGranularity: "side",
      tireCompound: "Hard",
      tireCompounds: ["Hard", "Wet"],
      tearoffRequested: false,
      fastRepairRequested: true,
      fastRepairsLeft: 2,
    });
  });

  it("tells right front from left rear, and a tearoff from a fast repair", () => {
    const flags = PitSvFlags.RFTireChange | PitSvFlags.LRTireChange | PitSvFlags.WindshieldTearoff;

    expect(readPitState({ PitSvFlags: flags } as TelemetryData, null, NO_CAR, null)).toMatchObject({
      leftFrontTireRequested: false,
      rightFrontTireRequested: true,
      leftRearTireRequested: true,
      rightRearTireRequested: false,
      tearoffRequested: true,
      fastRepairRequested: false,
    });
  });

  it("has no count of fast repairs with no limit on them", () => {
    expect(readPitState({ FastRepairAvailable: 255 } as TelemetryData, null, NO_CAR, null).fastRepairsLeft).toBeNull();
    expect(readPitState({ FastRepairAvailable: 0 } as TelemetryData, null, NO_CAR, null).fastRepairsLeft).toBe(0);
  });

  it.each([null, {} as TelemetryData])("knows nothing of the next stop from %j", (telemetry) => {
    const { lastStopTireTemperatures, tireCompounds, ...rest } = readPitState(telemetry, null, NO_CAR, null);

    expect(lastStopTireTemperatures).toBeNull();
    expect(tireCompounds).toEqual([]);
    expect(new Set(Object.values(rest))).toEqual(new Set([null]));
  });
});

describe("readPitSpeedLimit", () => {
  const limit = (TrackPitSpeedLimit: unknown) => readPitSpeedLimit({ WeekendInfo: { TrackPitSpeedLimit } });

  it("reads the track's limit in metres a second", () => {
    expect(limit("80.00 kph")).toBeCloseTo(22.2222, 4);
    expect(limit("45 mph")).toBeCloseTo(20.1168, 4);
  });

  it("is null where the track publishes none", () => {
    expect(limit("fast")).toBeNull();
    expect(readPitSpeedLimit({})).toBeNull();
    expect(readPitSpeedLimit(null)).toBeNull();
  });
});
