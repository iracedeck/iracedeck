import type { TelemetryReadoutKind } from "@iracedeck/event-bus";
import type { FuelState, SessionState } from "@iracedeck/sim-contract";
import { simState } from "@iracedeck/sim-contract/testing";
import { describe, expect, it } from "vitest";

import { formatReadoutFigure, type ReadoutItem, readoutKindFor, resolveReadoutFigure } from "./readout-request.js";

const LAST_LAP: ReadoutItem = { mode: "fuel", fuelSubMode: "lastLap" };
const AVERAGE: ReadoutItem = { mode: "fuel", fuelSubMode: "avgN" };
const TRACK_TEMP: ReadoutItem = { mode: "track-temp", fuelSubMode: "now" };
const AIR_TEMP: ReadoutItem = { mode: "air-temp", fuelSubMode: "now" };

interface Reading {
  fuel?: Partial<FuelState>;
  session?: Partial<SessionState>;
  unitSystem?: "metric" | "imperial";
  window?: number;
}

const figure = (kind: TelemetryReadoutKind, { fuel, session, unitSystem = "metric", window = 5 }: Reading) =>
  resolveReadoutFigure(kind, window, simState({ fuel, session, display: { unitSystem } }));

describe("readoutKindFor (issue #466)", () => {
  it("maps each speaking Session Info item to its readout kind", () => {
    expect(readoutKindFor(LAST_LAP)).toBe("fuel-last-lap");
    expect(readoutKindFor(AVERAGE)).toBe("fuel-average");
    expect(readoutKindFor(TRACK_TEMP)).toBe("track-temp");
    expect(readoutKindFor(AIR_TEMP)).toBe("air-temp");
  });

  it("Fuel → Now does not speak yet", () => {
    expect(readoutKindFor({ mode: "fuel", fuelSubMode: "now" })).toBeNull();
  });

  it("an item with no speech yet maps to nothing, whatever its fuel sub-mode", () => {
    expect(readoutKindFor({ mode: "incidents", fuelSubMode: "lastLap" })).toBeNull();
    expect(readoutKindFor({ mode: "laps-to-empty", fuelSubMode: "avgN" })).toBeNull();
    expect(readoutKindFor({ mode: "wind", fuelSubMode: "now" })).toBeNull();
  });

  it("Tire Temperatures has no readout kind, so a press on it publishes nothing (issue #254)", () => {
    expect(readoutKindFor({ mode: "tire-temps", fuelSubMode: "now" })).toBeNull();
    expect(readoutKindFor({ mode: "tire-temps", fuelSubMode: "lastLap" })).toBeNull();
    expect(readoutKindFor({ mode: "tire-temps", fuelSubMode: "avgN" })).toBeNull();
  });
});

describe("resolveReadoutFigure — fuel (issue #466)", () => {
  it("is the latest lap that counts, in liters", () => {
    expect(figure("fuel-last-lap", { fuel: { usedPerLap: [2.6, 2.44] } })).toEqual({
      kind: "fuel-last-lap",
      value: 2.44,
      unit: "liters",
      laps: null,
    });
  });

  it("is in US gallons for a driver on imperial units", () => {
    const gallons = figure("fuel-last-lap", { fuel: { usedPerLap: [3.78541] }, unitSystem: "imperial" });

    expect(gallons?.unit).toBe("gallons");
    expect(gallons?.value).toBeCloseTo(1, 4);
  });

  it("averages the key's window and says how many laps that was, not the window", () => {
    const fuel = { usedPerLap: [9, 2, 3, 4] };

    expect(figure("fuel-average", { fuel, window: 3 })).toMatchObject({ value: 3, laps: 3 });
    expect(figure("fuel-average", { fuel: { usedPerLap: [2, 3] }, window: 7 })).toMatchObject({ value: 2.5, laps: 2 });
  });

  it("has a null value with no lap to go by, so the engineer can say so", () => {
    expect(figure("fuel-average", { unitSystem: "imperial" })).toEqual({
      kind: "fuel-average",
      value: null,
      unit: "gallons",
      laps: null,
    });
    expect(figure("fuel-last-lap", {})).toMatchObject({ value: null, unit: "liters" });
  });
});

describe("resolveReadoutFigure — temperatures (issue #466)", () => {
  it("is the track's in Celsius, and the air's in Fahrenheit for a driver on imperial units", () => {
    const session = { trackTemperature: 41.3, airTemperature: 23 };

    expect(figure("track-temp", { session })).toEqual({ kind: "track-temp", value: 41.3, unit: "celsius", laps: null });

    const air = figure("air-temp", { session, unitSystem: "imperial" });

    expect(air?.unit).toBe("fahrenheit");
    expect(air?.value).toBeCloseTo(73.4, 10);
  });

  it("is nothing at all with no reading, never zero degrees", () => {
    expect(figure("track-temp", {})).toBeNull();
    expect(figure("air-temp", {})).toBeNull();
  });
});

describe("formatReadoutFigure", () => {
  it("has two decimals for fuel and whole degrees for a temperature", () => {
    expect(formatReadoutFigure(figure("fuel-last-lap", { fuel: { usedPerLap: [2.444] } }))).toBe("2.44 L");
    expect(formatReadoutFigure({ kind: "fuel-average", value: 0.5, unit: "gallons", laps: 2 })).toBe("0.50 gal");
    expect(formatReadoutFigure(figure("track-temp", { session: { trackTemperature: 41.5 } }))).toBe("42°C");
    expect(formatReadoutFigure({ kind: "air-temp", value: 73.4, unit: "fahrenheit", laps: null })).toBe("73°F");
  });

  it("is -- with no figure or no value yet, never a zero", () => {
    expect(formatReadoutFigure(null)).toBe("--");
    expect(formatReadoutFigure(figure("fuel-average", {}))).toBe("--");
  });
});
