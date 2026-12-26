import { describe, expect, it } from "vitest";

import { parseLicenseString, resolveDriverRatings } from "./license-utils.js";

const rated = (driver: Record<string, unknown>) =>
  resolveDriverRatings({ DriverInfo: { Drivers: [{ CarIdx: 3, ...driver }] } }).get(3);

describe("parseLicenseString (issue #1199)", () => {
  // As three recorded races print them.
  it.each([
    ["R 2.70", "rookie", 270],
    ["D 2.61", "d", 261],
    ["C 1.91", "c", 191],
    ["B 2.90", "b", 290],
    ["A 2.33", "a", 233],
    ["A 1.25", "a", 125],
    ["R 0.01", "rookie", 1],
  ])("reads %s", (text, licenseClass, safetyRatingHundredths) => {
    expect(parseLicenseString(text)).toEqual({ licenseClass, safetyRatingHundredths });
  });

  it.each(["P 3.45", "WC 4.99", "Pro/WC 4.99"])("keeps the rating of an unknown license: %s", (text) => {
    expect(parseLicenseString(text)).toMatchObject({ licenseClass: null, safetyRatingHundredths: expect.any(Number) });
  });

  it.each([
    [2.91, 291],
    [2.9, 290],
    [3, 300],
  ])("reads a bare figure the YAML parser made a number of: %s", (figure, safetyRatingHundredths) => {
    expect(parseLicenseString(figure)).toEqual({ licenseClass: null, safetyRatingHundredths });
  });

  it.each([null, undefined, "", " ", "B", "B 2", "B 2.9", "R 0.00", "B -1.00", 0, -1, NaN, 123.45, {}])(
    "reads nothing from %j",
    (value) => {
      expect(parseLicenseString(value).safetyRatingHundredths).toBeNull();
    },
  );
});

describe("resolveDriverRatings (issue #1199)", () => {
  it("reads the license, the safety rating and the iRating", () => {
    expect(rated({ LicString: "B 2.91", LicSubLevel: 291, IRating: 1853 })).toEqual({
      licenseClass: "b",
      safetyRatingHundredths: 291,
      irating: 1853,
    });
  });

  it("checks the printed rating against the level", () => {
    expect(rated({ LicString: "B 2.91", LicSubLevel: 290 })?.safetyRatingHundredths).toBe(291);
    expect(rated({ LicString: "B 2.91", LicSubLevel: 289 })).toBeUndefined();
  });

  it("takes either one when the other is missing", () => {
    expect(rated({ LicString: "B 2.91" })?.safetyRatingHundredths).toBe(291);
    expect(rated({ LicString: null, LicSubLevel: 291 })).toMatchObject({
      licenseClass: null,
      safetyRatingHundredths: 291,
    });
  });

  it("knows no driver without a safety rating", () => {
    expect(rated({ LicString: "R 0.00", LicSubLevel: 0, IRating: 1500 })).toBeUndefined();
    expect(rated({ IRating: 1500 })).toBeUndefined();
  });

  it.each([undefined, 0, -1, "1500"])("carries no iRating for %j", (IRating) => {
    expect(rated({ LicString: "B 2.91", IRating })?.irating).toBeNull();
  });

  // The recorded race at Lakeland: `PaceCarIdx` reads 62, the pace car is car 64.
  it.each(["CarIsPaceCar", "IsSpectator", "CarIsAI"])("leaves out a car with %s, by the roster's own flag", (flag) => {
    expect(rated({ LicString: "B 2.91", [flag]: 1 })).toBeUndefined();
    expect(rated({ LicString: "B 2.91", [flag]: 0 })).toBeDefined();
  });

  it("reads one session info once, and nothing from an unusable one", () => {
    const info = { DriverInfo: { Drivers: [null, {}, { CarIdx: 1, LicString: "A 3.50" }] } };

    expect(resolveDriverRatings(info)).toBe(resolveDriverRatings(info));
    expect([...resolveDriverRatings(info).keys()]).toEqual([1]);
    expect(resolveDriverRatings(null).size).toBe(0);
    expect(resolveDriverRatings({}).size).toBe(0);
    expect(resolveDriverRatings({ DriverInfo: { Drivers: "none" } }).size).toBe(0);
  });
});
