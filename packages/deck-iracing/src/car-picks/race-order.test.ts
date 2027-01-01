import { describe, expect, it } from "vitest";

import { carNumberRawAtPosition, resolveRaceOrder } from "./race-order.js";

describe("carNumberRawAtPosition", () => {
  const SESSION_INFO = {
    DriverInfo: {
      Drivers: [
        { CarIdx: 1, CarNumber: "3", CarNumberRaw: 3 },
        { CarIdx: 2, CarNumber: "042", CarNumberRaw: 3042 },
      ],
    },
  };

  it("is the raw number of the car the order ranks at the position, the camera API's identity", () => {
    expect(carNumberRawAtPosition([0, 2, 1], SESSION_INFO, 1)).toBe(3042);
    expect(carNumberRawAtPosition([0, 2, 1], SESSION_INFO, 2)).toBe(3);
  });

  it("is null for a position nobody holds, or a car with no number in the session info", () => {
    expect(carNumberRawAtPosition([0, 2, 1], SESSION_INFO, 3)).toBeNull();
    expect(carNumberRawAtPosition([1, 0, 0], SESSION_INFO, 1)).toBeNull();
  });
});

describe("resolveRaceOrder", () => {
  it("is the canonical order when it ranks anybody", () => {
    expect(resolveRaceOrder([0, 2, 1], [1, 2, 0])).toEqual([0, 2, 1]);
  });

  it("falls back to the official CarIdxPosition when the canonical order ranks nobody, or there is none (#968)", () => {
    expect(resolveRaceOrder([0, 0, 0], [1, 2, 0])).toEqual([1, 2, 0]);
    expect(resolveRaceOrder(null, [1, 2, 0])).toEqual([1, 2, 0]);
  });

  it("keeps an all-zero canonical order with no official one, and is null with neither", () => {
    expect(resolveRaceOrder([0, 0], undefined)).toEqual([0, 0]);
    expect(resolveRaceOrder(null, undefined)).toBeNull();
  });
});
