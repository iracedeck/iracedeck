import { describe, expect, it } from "vitest";

import {
  type BusHold,
  HOLD_KINDS,
  holdInTheWay,
  HOLDS_FOR_A_COMING_CALL,
  holdsAfter,
  QUIET_WINDOW_HOLD,
  withHold,
  withoutHold,
} from "./bus-holds.js";

const spotter: BusHold = { owner: "spotter", kind: "focus", floor: 70 };
const other: BusHold = { owner: "other", kind: "focus", floor: 50 };

describe("the list of holds", () => {
  it("gives a hold already there its new floor, in its place", () => {
    expect(withHold([spotter, other], { ...spotter, floor: 90 })).toEqual([{ ...spotter, floor: 90 }, other]);
  });

  it("adds a hold of another owner beside the first", () => {
    expect(withHold([spotter], other)).toEqual([spotter, other]);
  });

  it("removes only that hold, and returns the same list when it is not there", () => {
    const holds = [spotter];

    expect(withoutHold([spotter, other], spotter)).toEqual([other]);
    expect(withoutHold(holds, other)).toBe(holds);
  });

  it("keeps the focus floor through every context edge, and ends it at `stop all`", () => {
    expect(holdsAfter([spotter], "session changed", HOLD_KINDS)).toEqual([spotter]);
    expect(holdsAfter([spotter], "live view left", HOLD_KINDS)).toEqual([spotter]);
    expect(holdsAfter([spotter], "sim paused", HOLD_KINDS)).toEqual([spotter]);
    expect(holdsAfter([spotter], "stop all", HOLD_KINDS)).toEqual([]);
  });

  it.each(["session changed", "live view left", "sim paused", "stop all"] as const)(
    "ends the pit-exit hold at %s",
    (edge) => {
      expect(holdsAfter([{ owner: "exit", kind: "pit-exit", floor: 70 }], edge, HOLD_KINDS)).toEqual([]);
    },
  );

  it("ends the quiet window at every edge but leaving the live view, which the driver still listens through", () => {
    const after = (edge: Parameters<typeof holdsAfter>[1]) => holdsAfter([QUIET_WINDOW_HOLD], edge, HOLD_KINDS);

    expect(after("live view left")).toEqual([QUIET_WINDOW_HOLD]);
    expect([after("session changed"), after("sim paused"), after("stop all")]).toEqual([[], [], []]);
  });

  it("never counts the focus floor, which protects a call being made, among the holds for a coming one", () => {
    expect(HOLDS_FOR_A_COMING_CALL).not.toContain("focus");
  });
});

describe("holdInTheWay", () => {
  it("is the first hold above the line's weight", () => {
    expect(holdInTheWay([other, spotter], {}, 40, false)).toBe(other);
    expect(holdInTheWay([other, spotter], {}, 50, false)).toBe(spotter);
    expect(holdInTheWay([other, spotter], {}, 70, false)).toBeNull();
  });

  it("keeps a line back when the floor is not a number", () => {
    const broken = { ...spotter, floor: Number.NaN };

    expect(holdInTheWay([broken], {}, 120, false)).toBe(broken);
  });

  it("is never the line's own, nor of a kind the line passes", () => {
    expect(holdInTheWay([spotter], { focusOwner: "spotter" }, 10, false)).toBeNull();
    expect(holdInTheWay([spotter, other], { focusOwner: "spotter" }, 10, false)).toBe(other);
    expect(holdInTheWay([spotter, other], { passes: ["focus"] }, 10, false)).toBeNull();
  });

  it("is nothing for a `playsWhilePaused` line, only while the sim is paused", () => {
    expect(holdInTheWay([spotter], { playsWhilePaused: true }, 10, true)).toBeNull();
    expect(holdInTheWay([spotter], { playsWhilePaused: true }, 10, false)).toBe(spotter);
    expect(holdInTheWay([spotter], {}, 10, true)).toBe(spotter);
  });

  it("is a quiet window for every weight, also for a readout while paused, unless the line passes it", () => {
    expect(holdInTheWay([QUIET_WINDOW_HOLD], {}, 120, false)).toBe(QUIET_WINDOW_HOLD);
    expect(holdInTheWay([spotter, QUIET_WINDOW_HOLD], { playsWhilePaused: true }, 10, true)).toBe(QUIET_WINDOW_HOLD);
    expect(holdInTheWay([QUIET_WINDOW_HOLD], { passes: ["quiet"] }, 10, false)).toBeNull();
  });
});
