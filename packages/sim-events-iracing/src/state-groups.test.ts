import type { TelemetryData } from "@iracedeck/iracing-sdk";
import { describe, expect, it } from "vitest";

import type { FuelLap } from "./diff/fuel-laps.js";
import { readDisplayState } from "./display-state.js";
import { readCarState, readFuelState, readPitState } from "./state-groups.js";

const NONE = {
  speed: null,
  gear: null,
  engineSpeed: null,
  waterTemperature: null,
  oilTemperature: null,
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
  leftWeightJacker: null,
  rightWeightJacker: null,
  hybridDeployMode: null,
  hybridRegenGain: null,
  hybridFixedDeploy: null,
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

    expect(readCarState(telemetry, false)).toEqual({
      ...NONE,
      tractionControlOn: false,
      tractionControl1: 0,
      tractionControl2: 1.5,
      tractionControl3: 7,
      tractionControl4: 12,
    });
  });

  it("has traction control on while the first control is above 0", () => {
    expect(readCarState({ dcTractionControl: 1 } as TelemetryData, false).tractionControlOn).toBe(true);
  });

  it("is null for a control the car lacks, a reading that is no number, and no telemetry", () => {
    expect(readCarState({} as TelemetryData, false)).toEqual(NONE);
    expect(readCarState({ dcTractionControl: Number.NaN } as TelemetryData, false)).toEqual(NONE);
    expect(readCarState(null, false)).toEqual(NONE);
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
      dcWeightJackerLeft: 21,
      dcWeightJackerRight: 22,
      dcMGUKDeployMode: 23,
      dcMGUKRegenGain: 24,
      dcMGUKDeployFixed: 25,
    } as TelemetryData;

    expect(readCarState(settings, false)).toEqual({
      ...NONE,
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
      leftWeightJacker: 21,
      rightWeightJacker: 22,
      hybridDeployMode: 23,
      hybridRegenGain: 24,
      hybridFixedDeploy: 25,
    });
  });

  it("has ABS off at 0 and unknown on a car without it", () => {
    expect(readCarState({ dcABS: 0 } as TelemetryData, false)).toMatchObject({ absOn: false, absLevel: 0 });
    expect(readCarState({} as TelemetryData, false).absOn).toBeNull();
  });

  it("has a heading, clockwise from north, only while the driver is out in the car", () => {
    const out = { YawNorth: Math.PI / 2, IsOnTrack: true } as TelemetryData;

    expect(readCarState(out, false).heading).toBeCloseTo(90, 6);
    expect(readCarState({ ...out, IsOnTrack: false }, false).heading).toBeNull();
    expect(readCarState(out, true).heading).toBeNull();
  });
});

describe("readCarState while the driver is out in the car", () => {
  const out = { IsOnTrack: true, Speed: 53.4, Gear: 4, RPM: 6512, WaterTemp: 88.5, OilTemp: 101.2 } as TelemetryData;

  it("has the speed, the gear and the engine", () => {
    expect(readCarState(out, false)).toMatchObject({
      speed: 53.4,
      gear: 4,
      engineSpeed: 6512,
      waterTemperature: 88.5,
      oilTemperature: 101.2,
    });
    expect(readCarState({ ...out, Speed: 0, Gear: -1 }, false)).toMatchObject({ speed: 0, gear: -1 });
  });

  it("has none of them outside the car, in a replay, or where iRacing gives none", () => {
    expect(readCarState({ ...out, IsOnTrack: false }, false)).toEqual(NONE);
    expect(readCarState(out, true)).toEqual(NONE);
    expect(readCarState({ IsOnTrack: true } as TelemetryData, false)).toEqual(NONE);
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

    expect(readFuelState(telemetry, [lap(2.1), lap(9, false), lap(2.3)])).toEqual({
      level: 40.5,
      levelShare: 0.5,
      usedPerLap: [2.1, 2.3],
    });
  });

  it("is null with no telemetry, and keeps the laps", () => {
    expect(readFuelState(null, [lap(2.1)])).toEqual({ level: null, levelShare: null, usedPerLap: [2.1] });
  });
});

describe("readPitState", () => {
  it("names each tire", () => {
    const zones = (inside: number) => ({ inside, middle: inside + 1, outside: inside + 2 });
    const corners = { lf: zones(60), rf: zones(70), lr: zones(80), rr: zones(90) };

    expect(readPitState(null, { corners }).lastStopTireTemperatures).toEqual({
      leftFront: zones(60),
      rightFront: zones(70),
      leftRear: zones(80),
      rightRear: zones(90),
    });
  });

  it("has none before the first stop", () => {
    expect(readPitState(null, null).lastStopTireTemperatures).toBeNull();
  });

  it("has what the next stop changes on each rear spring, in metres, 0 included", () => {
    const telemetry = { dpWeightJackerLeft: 3.175, dpWeightJackerRight: 0 } as TelemetryData;
    const { leftRearSpringChange, rightRearSpringChange } = readPitState(telemetry, null);

    expect(leftRearSpringChange).toBeCloseTo(0.003175, 9);
    expect(rightRearSpringChange).toBe(0);
  });

  it("has no spring change on a car without that spring", () => {
    expect(readPitState({ dpWeightJackerRight: 2.5 } as TelemetryData, null).leftRearSpringChange).toBeNull();
    expect(readPitState(null, null).rightRearSpringChange).toBeNull();
  });
});
