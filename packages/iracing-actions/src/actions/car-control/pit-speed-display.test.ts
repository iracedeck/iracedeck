import { describe, expect, it } from "vitest";

import { displayedPitSpeedLimit, PIT_SPEED_UNIT_OPTIONS, PitSpeedUnitField } from "./pit-speed-display.js";

/** Metres a second. */
const kmh = (value: number): number => value / 3.6;
const POSTED_45_MPH = kmh(72.42);

describe("PitSpeedUnitField (#1476)", () => {
  it("keeps each known value, and reads any other as auto", () => {
    for (const unit of PIT_SPEED_UNIT_OPTIONS) expect(PitSpeedUnitField.parse(unit)).toBe(unit);

    for (const other of [undefined, "knots", 3]) expect(PitSpeedUnitField.parse(other)).toBe("auto");
  });
});

describe("displayedPitSpeedLimit (#1476)", () => {
  it.each([
    ["45 mph, published as 72.42 km/h, in km/h", POSTED_45_MPH, "kmh", 72],
    ["the same in mph, rounded to the posted figure rather than truncated", POSTED_45_MPH, "mph", 45],
    ["80 km/h in km/h", kmh(80), "kmh", 80],
    ["80 km/h in mph", kmh(80), "mph", 50],
    ["no limit yet in km/h", null, "kmh", 80],
    ["no limit yet in mph", null, "mph", 50],
  ] as const)("%s", (_name, limit, unit, expected) => {
    expect(displayedPitSpeedLimit(limit, unit, null)).toBe(expected);
  });

  it("follows the units the sim shows under auto, and shows km/h without a sim", () => {
    expect(displayedPitSpeedLimit(POSTED_45_MPH, "auto", "imperial")).toBe(45);
    expect(displayedPitSpeedLimit(POSTED_45_MPH, "auto", "metric")).toBe(72);
    expect(displayedPitSpeedLimit(POSTED_45_MPH, "auto", undefined)).toBe(72);
    expect(displayedPitSpeedLimit(null, "auto", "imperial")).toBe(50);
  });

  it("ignores them when the key is set to a unit", () => {
    expect(displayedPitSpeedLimit(POSTED_45_MPH, "kmh", "imperial")).toBe(72);
    expect(displayedPitSpeedLimit(POSTED_45_MPH, "mph", "metric")).toBe(45);
  });
});
