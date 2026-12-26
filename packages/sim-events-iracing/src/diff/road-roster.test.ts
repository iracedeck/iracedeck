/** Unit tests for the driver list the road diffs read (issues #1515, #1981). */
import { describe, expect, it } from "vitest";

import { resolveRoadRoster } from "./road-roster.js";

const info = (Drivers: unknown): Record<string, unknown> => ({ DriverInfo: { Drivers } });

describe("resolveRoadRoster", () => {
  it("sorts the cars into spectators, pace cars and drivers", () => {
    const roster = resolveRoadRoster(
      info([
        { CarIdx: 0, UserID: 11 },
        { CarIdx: 1, UserID: 12, IsSpectator: 1 },
        { CarIdx: 64, UserID: -1, CarIsPaceCar: 1 },
      ]),
    );

    expect([...roster.spectators]).toEqual([1]);
    expect([...roster.paceCars]).toEqual([64]);
    expect([...roster.userIds]).toEqual([
      [0, 11],
      [1, 12],
    ]);
  });

  it("skips entries it cannot read", () => {
    const roster = resolveRoadRoster(
      info([null, { UserID: 5 }, { CarIdx: "2", UserID: 5 }, { CarIdx: 3, UserID: "x" }]),
    );

    expect(roster.userIds.size + roster.spectators.size + roster.paceCars.size).toBe(0);
  });

  it.each([null, {}, info(undefined), info("x")])("is empty for %j", (sessionInfo) => {
    expect(resolveRoadRoster(sessionInfo).userIds.size).toBe(0);
  });

  it("builds one roster per session-info object", () => {
    const sessionInfo = info([{ CarIdx: 0, UserID: 11 }]);

    expect(resolveRoadRoster(sessionInfo)).toBe(resolveRoadRoster(sessionInfo));
    expect(resolveRoadRoster(info([{ CarIdx: 0, UserID: 12 }])).userIds.get(0)).toBe(12);
  });
});
