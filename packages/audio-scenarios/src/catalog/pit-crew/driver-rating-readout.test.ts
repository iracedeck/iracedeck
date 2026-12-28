import type { DriverRating } from "@iracedeck/event-bus";
import { describe, expect, it } from "vitest";

import { iratingClip, iratingRef, licenseRef, safetyRatingClip, safetyRatingRef } from "./driver-rating-readout.js";

const rating = (overrides: Partial<DriverRating> = {}): DriverRating => ({
  licenseClass: "b",
  safetyRatingHundredths: 310,
  irating: 4400,
  ...overrides,
});

describe("safetyRatingClip", () => {
  it.each([
    [1, "0"],
    [60, "6"],
    [199, "19"],
    [249, "24"],
    [295, "29"],
    [300, "30"],
    [499, "49"],
    [500, null],
  ])("cuts %i hundredths to %s tenths", (safetyRatingHundredths, clip) => {
    expect(safetyRatingClip(rating({ safetyRatingHundredths }))).toBe(clip);
  });
});

describe("iratingClip", () => {
  it.each([
    [49, null],
    [50, "1"],
    [600, "6"],
    [949, "9"],
    [950, "10"],
    [999, "10"],
    [1000, "10"],
    [1100, "11"],
    [4001, "40"],
    [4049, "40"],
    [4050, "41"],
    [4051, "41"],
    [10049, "100"],
    [10050, "over-100"],
  ])("says %i as %s", (irating, clip) => {
    expect(iratingClip(irating)).toBe(clip);
  });
});

describe("the references", () => {
  it("name the clip of each part", () => {
    expect(licenseRef(rating({ licenseClass: "rookie" }))).toBe("pool:driver-rating/license-r");
    expect(safetyRatingRef(rating())).toBe("pool:safety-rating/31");
    expect(iratingRef(rating())).toBe("pool:irating/44");
  });

  it("are nothing for what is not known, and with no driver", () => {
    expect(licenseRef(rating({ licenseClass: null }))).toBeNull();
    expect(iratingRef(rating({ irating: null }))).toBeNull();
    expect([licenseRef(null), safetyRatingRef(null), iratingRef(null)]).toEqual([null, null, null]);
  });
});
