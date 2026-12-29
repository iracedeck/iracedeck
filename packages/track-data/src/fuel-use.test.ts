import { describe, expect, it } from "vitest";

import { averageFuelUse } from "./fuel-use.js";

describe("averageFuelUse", () => {
  it("averages the latest laps of the window", () => {
    expect(averageFuelUse([9, 2, 4], 2)).toEqual({ average: 3, laps: 2 });
  });

  it("averages what there is when fewer laps were driven", () => {
    expect(averageFuelUse([2, 4], 5)).toEqual({ average: 3, laps: 2 });
  });

  it("has no average with no lap", () => {
    expect(averageFuelUse([], 5)).toEqual({ average: null, laps: 0 });
  });

  it.each([0, -3, Number.NaN, Number.POSITIVE_INFINITY])("takes a window of %s as one lap", (window) => {
    expect(averageFuelUse([2, 4], window)).toEqual({ average: 4, laps: 1 });
  });
});
