import { describe, expect, it } from "vitest";

import { computeCarNumberTarget, wrapIndex } from "./car-cycling.js";

/**
 * The walk covers every listed car (issue #1281). The helper takes no
 * world-presence input at all, so neither a departed car (#885's filter, which
 * rested on the false premise that iRacing ignores a camera switch to one) nor
 * a whole formation lap of cars at `CarIdxLapCompleted = -1` (#968, the
 * lap-count term that once killed cycling for a lap) can be skipped by it.
 * The per-surface tests drive the same walk through real telemetry shapes: the
 * post-race snapshot, where every car reads not-in-world, and the formation
 * lap.
 */
describe("computeCarNumberTarget walks every listed car (#1281)", () => {
  /** A field by ascending car number, carIdx deliberately sparse as in a real session. */
  const cars = [
    { carIdx: 1, carNumber: "1", carNumberRaw: 1 },
    { carIdx: 11, carNumber: "11", carNumberRaw: 11 },
    { carIdx: 14, carNumber: "14", carNumberRaw: 14 },
    { carIdx: 17, carNumber: "17", carNumberRaw: 17 },
  ];

  /** Every car number the walk visits from `start`, stepping `direction` once per listed car. */
  function walk(start: number, direction: "next" | "previous"): string[] {
    const visited: string[] = [];
    let focused = start;

    for (let step = 0; step < cars.length; step++) {
      const target = computeCarNumberTarget(focused, cars, direction);

      if (!target) break;

      visited.push(target.carNumber);
      focused = cars.find((c) => c.carNumberRaw === target.carNumberRaw)?.carIdx ?? -1;
    }

    return visited;
  }

  it("reaches every car, wrapping, in both directions", () => {
    expect(walk(14, "next")).toEqual(["17", "1", "11", "14"]);
    expect(walk(14, "previous")).toEqual(["11", "1", "17", "14"]);
  });

  it("returns null when the focused car is the only one listed — never re-targets it", () => {
    expect(computeCarNumberTarget(14, [cars[2]], "next")).toBeNull();
    expect(computeCarNumberTarget(14, [cars[2]], "previous")).toBeNull();
  });

  it("targets a lone listed car when the focus is elsewhere (the pace car)", () => {
    expect(computeCarNumberTarget(0, [cars[2]], "next")?.carNumber).toBe("14");
    expect(computeCarNumberTarget(0, [cars[2]], "previous")?.carNumber).toBe("14");
  });

  it("enters at an end when the focused car is unknown, as for an unlisted one (#1072)", () => {
    expect(computeCarNumberTarget(undefined, cars, "next")?.carNumber).toBe("1");
    expect(computeCarNumberTarget(undefined, cars, "previous")?.carNumber).toBe("17");
    expect(computeCarNumberTarget(undefined, [cars[2]], "next")?.carNumber).toBe("14");
  });
});

/**
 * A dial turn of several detents walks that many cars in one computation
 * (#1840 item 6): one switch per event, never one send per detent.
 */
describe("computeCarNumberTarget walks `steps` cars (#1840)", () => {
  const cars = [
    { carIdx: 1, carNumber: "1", carNumberRaw: 1 },
    { carIdx: 11, carNumber: "11", carNumberRaw: 11 },
    { carIdx: 14, carNumber: "14", carNumberRaw: 14 },
    { carIdx: 17, carNumber: "17", carNumberRaw: 17 },
  ];

  it("walks the given number of neighbours, wrapping at the ends", () => {
    expect(computeCarNumberTarget(14, cars, "next", 2)?.carNumber).toBe("1");
    expect(computeCarNumberTarget(14, cars, "next", 3)?.carNumber).toBe("11");
    expect(computeCarNumberTarget(14, cars, "previous", 3)?.carNumber).toBe("17");
    expect(computeCarNumberTarget(14, cars, "next", 5)?.carNumber).toBe("17");
    expect(computeCarNumberTarget(14, cars, "previous", 6)?.carNumber).toBe("1");
  });

  it("is one step when no count is given", () => {
    expect(computeCarNumberTarget(14, cars, "next")).toEqual(computeCarNumberTarget(14, cars, "next", 1));
  });

  it("is null when the walk lands back on the focused car", () => {
    expect(computeCarNumberTarget(14, cars, "next", 4)).toBeNull();
    expect(computeCarNumberTarget(14, cars, "previous", 8)).toBeNull();
  });

  it("enters at an end from an unlisted or unknown car, and the rest of the steps follow", () => {
    expect(computeCarNumberTarget(0, cars, "next", 2)?.carNumber).toBe("11");
    expect(computeCarNumberTarget(0, cars, "previous", 2)?.carNumber).toBe("14");
    expect(computeCarNumberTarget(undefined, cars, "next", 5)?.carNumber).toBe("1");
    expect(computeCarNumberTarget(undefined, cars, "previous", 4)?.carNumber).toBe("1");
  });
});

describe("wrapIndex", () => {
  it("moves round the ring either way, by any distance", () => {
    expect(wrapIndex(2, 1, 4)).toBe(3);
    expect(wrapIndex(3, 1, 4)).toBe(0);
    expect(wrapIndex(0, -1, 4)).toBe(3);
    expect(wrapIndex(1, -6, 4)).toBe(3);
    expect(wrapIndex(1, 9, 4)).toBe(2);
  });
});
