import { describe, expect, it } from "vitest";

import { computeRacePositionTarget } from "./position-walk.js";

describe("computeRacePositionTarget", () => {
  // carIdx→position: idx1=P3, idx2=P1, idx3=P2.
  const order = [0, 3, 1, 2];

  it("steps the focused car to the next / previous position", () => {
    expect(computeRacePositionTarget(3, order, "next")?.targetPosition).toBe(3);
    expect(computeRacePositionTarget(3, order, "previous")?.targetPosition).toBe(1);
  });

  it("wraps at the ends of the field", () => {
    expect(computeRacePositionTarget(2, order, "previous")?.targetPosition).toBe(3); // P1 prev → P3
    expect(computeRacePositionTarget(1, order, "next")?.targetPosition).toBe(1); // P3 next → P1
  });

  it("returns null with no order (or an out-of-range focused car)", () => {
    expect(computeRacePositionTarget(3, null, "next")).toBeNull();
    expect(computeRacePositionTarget(undefined, order, "next")).toBeNull();
    expect(computeRacePositionTarget(-1, order, "next")).toBeNull();
  });

  it("recovers into the running order when the focused car is unclassified (pace/safety car)", () => {
    // order[0] === 0 (unclassified — pace car / safety car / car not in the
    // order). A detent must still act: next → the leader (P1), previous →
    // last place (maxPosition). No currentPosition, so no position badge.
    expect(computeRacePositionTarget(0, order, "next")).toEqual({
      currentPosition: null,
      targetPosition: 1,
      maxPosition: 3,
    });
    expect(computeRacePositionTarget(0, order, "previous")).toEqual({
      currentPosition: null,
      targetPosition: 3,
      maxPosition: 3,
    });
  });

  it("steps past a position no car holds — a gap in the ranks — and nothing else", () => {
    // carIdx1=P4, carIdx2=P1, carIdx3=P2 (focused): nobody holds P3. Every
    // RANKED car is a target whatever its world presence (#1281); only the
    // empty rank is stepped over, wrapping as usual.
    const gapped = [0, 4, 1, 2];
    expect(computeRacePositionTarget(3, gapped, "next")).toEqual({
      currentPosition: 2,
      targetPosition: 4,
      maxPosition: 4,
    });
    expect(computeRacePositionTarget(1, gapped, "previous")).toEqual({
      currentPosition: 4,
      targetPosition: 2,
      maxPosition: 4,
    });
  });

  it("returns null when the focused car is the only ranked car", () => {
    expect(computeRacePositionTarget(3, [0, 0, 0, 1], "next")).toBeNull();
    expect(computeRacePositionTarget(3, [0, 0, 0, 1], "previous")).toBeNull();
  });

  it("recovery re-entry also steps past an empty rank", () => {
    // Focused pace car (unclassified); nobody holds P1, so next re-enters at
    // P2 rather than resolving a position with no car.
    expect(computeRacePositionTarget(0, [0, 3, 0, 2], "next")).toEqual({
      currentPosition: null,
      targetPosition: 2,
      maxPosition: 3,
    });
  });
});

describe("computeRacePositionTarget walks `steps` positions (#1840)", () => {
  // carIdx→position: idx1=P3, idx2=P1, idx3=P2.
  const order = [0, 3, 1, 2];
  // idx1=P4, idx2=P1, idx3=P2: nobody holds P3.
  const gapped = [0, 4, 1, 2];

  it("walks the given number of ranked cars, wrapping at the ends", () => {
    expect(computeRacePositionTarget(3, order, "next", 2)).toEqual({
      currentPosition: 2,
      targetPosition: 1,
      maxPosition: 3,
    });
    expect(computeRacePositionTarget(3, order, "previous", 2)?.targetPosition).toBe(3);
    expect(computeRacePositionTarget(3, order, "next", 4)?.targetPosition).toBe(3);
  });

  it("is one step when no count is given", () => {
    expect(computeRacePositionTarget(3, order, "next")).toEqual(computeRacePositionTarget(3, order, "next", 1));
  });

  it("counts only the positions a car holds, stepping past a gap", () => {
    expect(computeRacePositionTarget(3, gapped, "next", 2)?.targetPosition).toBe(1); // P2 → P4 → P1
    expect(computeRacePositionTarget(3, gapped, "previous", 2)?.targetPosition).toBe(4); // P2 → P1 → P4
  });

  it("is null when the walk lands back on the focused car's position", () => {
    expect(computeRacePositionTarget(3, order, "next", 3)).toBeNull();
    expect(computeRacePositionTarget(3, gapped, "previous", 6)).toBeNull();
  });

  it("re-enters at an end from an unclassified car, and the rest of the steps follow", () => {
    expect(computeRacePositionTarget(0, gapped, "next", 3)).toEqual({
      currentPosition: null,
      targetPosition: 4,
      maxPosition: 4,
    });
    expect(computeRacePositionTarget(0, gapped, "previous", 3)?.targetPosition).toBe(1);
    expect(computeRacePositionTarget(0, order, "next", 4)?.targetPosition).toBe(1);
  });
});
