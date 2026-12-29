import { describe, expect, it } from "vitest";

import { driverStanding, type DriverStandingInput } from "./driver-standing.js";

const NOWHERE = { overall: null, class: null };
const grid = { overall: 3, class: 2 };
const live = { overall: 5, class: 4 };
const official = { overall: 9, class: 8 };
const result = { overall: 7, class: 6 };

function standing(changes: Partial<DriverStandingInput>) {
  return driverStanding({ isRace: true, hasBegunRacing: true, grid, live, official, result: null, ...changes });
}

describe("driverStanding", () => {
  it("is the grid until the driver's first lap, and the official standings with no grid", () => {
    expect(standing({ hasBegunRacing: false })).toEqual(grid);
    expect(standing({ hasBegunRacing: false, grid: null })).toEqual(official);
  });

  it("is the live place while racing, and nowhere for a driver the order doesn't rank", () => {
    expect(standing({})).toEqual(live);
    expect(standing({ live: NOWHERE })).toEqual(NOWHERE);
  });

  it.each([true, false])("is the result once the driver has finished, having begun racing: %s", (hasBegunRacing) => {
    expect(standing({ result, hasBegunRacing })).toEqual(result);
  });

  it("takes each place the result can't give yet from the official standings, never the live order", () => {
    expect(standing({ result: NOWHERE })).toEqual(official);
    expect(standing({ result: { overall: 7, class: null } })).toEqual({ overall: 7, class: 8 });
  });

  it("is the official standings outside a race, whatever else there is", () => {
    expect(standing({ isRace: false, result })).toEqual(official);
    expect(standing({ isRace: false, hasBegunRacing: false })).toEqual(official);
  });
});
