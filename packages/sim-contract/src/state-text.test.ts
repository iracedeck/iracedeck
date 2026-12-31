import { describe, expect, it } from "vitest";

import { STATE_FIELDS, type StateFieldPath } from "./state-fields.js";
import { stateValueText, unitsOfField } from "./state-text.js";

function text(path: StateFieldPath, value: number | string | boolean, system: "metric" | "imperial" = "metric") {
  return stateValueText(STATE_FIELDS[path], value, system);
}

describe("stateValueText", () => {
  it.each([
    ["car.speed", 53.44, "192", "120"],
    ["session.trackTemperature", 31.4, "31", "89"],
    ["fuel.level", 40, "40.0", "10.6"],
    ["pit.leftRearSpringChange", 0.00254, "3", "0.100"],
  ] as const)("shows %s in the driver's units", (path, value, metric, imperial) => {
    expect(text(path, value)).toBe(metric);
    expect(text(path, value, "imperial")).toBe(imperial);
  });

  it.each([
    ["session.lastLapTime", 92.345, "1:32.345"],
    ["session.timeRemaining", 3725.9, "1:02:05"],
    ["fuel.levelShare", 0.534, "53"],
    ["car.gear", -1, "R"],
    ["car.gear", 0, "N"],
    ["car.engineSpeed", 6512.4, "6512"],
    ["race.positionClass", 3, "3"],
    ["race.ratingChange", 31, "+31"],
    ["car.tractionControl2", 1.5, "1.5"],
    ["car.brakeBias", 54.25, "54.3"],
    ["car.leftWeightJacker", -0.25, "-25"],
    ["car.tractionControlOn", true, "Yes"],
    ["session.trackWetness", "mostly-dry", "Mostly dry"],
    ["replay.speed", 0.0625, "0.06"],
    ["replay.speed", -4, "-4"],
    // As it is written, unlike the words of a choice.
    ["camera.carNumber", "007", "007"],
    ["replay.sessionName", "Open Qualify", "Open Qualify"],
  ] as const)("shows %s, %s, as %s for everyone", (path, value, expected) => {
    expect(text(path, value)).toBe(expected);
    expect(text(path, value, "imperial")).toBe(expected);
  });
});

describe("unitsOfField", () => {
  it("names a unit for every measured value and for a setting that has one", () => {
    expect(unitsOfField(STATE_FIELDS["car.speed"])).toEqual({ value: "m/s", metric: "km/h", imperial: "mph" });
    expect(unitsOfField(STATE_FIELDS["car.leftWeightJacker"])).toEqual({
      value: "-1 to 1",
      metric: "%",
      imperial: "%",
    });
    expect(unitsOfField(STATE_FIELDS["race.positionClass"]).value).toBeNull();
  });
});
