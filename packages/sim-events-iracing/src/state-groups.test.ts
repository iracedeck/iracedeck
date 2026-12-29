import type { TelemetryData } from "@iracedeck/iracing-sdk";
import { describe, expect, it } from "vitest";

import type { FuelLap } from "./diff/fuel-laps.js";
import { readDisplayState } from "./display-state.js";
import { readCarState, readFuelState, readPitState } from "./state-groups.js";

const NONE = {
  tractionControlOn: null,
  tractionControl1: null,
  tractionControl2: null,
  tractionControl3: null,
  tractionControl4: null,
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
      tractionControlOn: false,
      tractionControl1: 0,
      tractionControl2: 1.5,
      tractionControl3: 7,
      tractionControl4: 12,
      heading: null,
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

  it("has a heading, clockwise from north, only while the driver is out in the car", () => {
    const out = { YawNorth: Math.PI / 2, IsOnTrack: true } as TelemetryData;

    expect(readCarState(out, false).heading).toBeCloseTo(90, 6);
    expect(readCarState({ ...out, IsOnTrack: false }, false).heading).toBeNull();
    expect(readCarState(out, true).heading).toBeNull();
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

    expect(readPitState({ corners }).lastStopTireTemperatures).toEqual({
      leftFront: zones(60),
      rightFront: zones(70),
      leftRear: zones(80),
      rightRear: zones(90),
    });
  });

  it("has none before the first stop", () => {
    expect(readPitState(null).lastStopTireTemperatures).toBeNull();
  });
});
