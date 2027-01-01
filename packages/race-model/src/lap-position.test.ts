import { describe, expect, it } from "vitest";

import { forwardLaps, lapPosition } from "./lap-position.js";

describe("lapPosition", () => {
  it("keeps a reading on the lap exactly", () => {
    for (const reading of [0, 0.3, 0.5, 0.99999]) expect(lapPosition(reading)).toBe(reading);
  });

  it("puts a reading a hair under 0 just short of the line", () => {
    expect(lapPosition(-0.00004)).toBeCloseTo(0.99996, 12);
  });

  it("puts a reading of 1 or a hair past it on the line or just past it", () => {
    expect(lapPosition(1)).toBe(0);
    expect(lapPosition(1.0000126)).toBeCloseTo(0.0000126, 12);
  });

  it("puts a reading well short of the line, a car in the pits, where it stands", () => {
    expect(lapPosition(-51 / 6982)).toBeCloseTo(1 - 51 / 6982, 12);
  });

  it("never answers 1, however little a reading is under 0", () => {
    expect(lapPosition(-1e-20)).toBe(0);
  });
});

describe("forwardLaps", () => {
  it.each([
    [0.2, 0.5, 0.3],
    [0.5, 0.2, 0.7],
    [0.9, 0.1, 0.2],
    [0.99, 1.01, 0.02],
    [-0.01, 0.01, 0.02],
    [0.4, 0.4, 0],
  ])("from %f forward to %f is %f", (from, to, laps) => {
    expect(forwardLaps(from, to)).toBeCloseTo(laps, 12);
  });
});
