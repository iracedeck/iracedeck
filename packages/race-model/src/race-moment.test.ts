import { describe, expect, it } from "vitest";

import { isRacingSpreadOut } from "./race-moment.js";

describe("isRacingSpreadOut", () => {
  const RACING = { greenRunning: true, finished: false, startOrRestartLap: false, playerOnRacingSurface: true };

  it("holds in a race under green, on the racing surface", () => {
    expect(isRacingSpreadOut(RACING)).toBe(true);
  });

  it.each([
    { greenRunning: false },
    { finished: true },
    { startOrRestartLap: true },
    { startOrRestartLap: null },
    { playerOnRacingSurface: false },
    { playerOnRacingSurface: null },
  ])("does not with %o", (fact) => {
    expect(isRacingSpreadOut({ ...RACING, ...fact })).toBe(false);
  });
});
