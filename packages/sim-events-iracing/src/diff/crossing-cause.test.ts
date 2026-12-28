/**
 * Unit tests for the crossing classifier (issue #943, decision 1): which cars
 * cross the player between two canonical orders, and why.
 */
import type { CarPitPlace } from "@iracedeck/race-model";
import { describe, expect, it } from "vitest";

import type { UnitRunner } from "../tick-steps.js";
import type { CarPitPlaceTick } from "./car-pit-place.js";
import {
  carsAheadUnrankedIn,
  classifyCrossing,
  type CrossingFacts,
  type CrossingScreen,
  detectCrossings,
  settleAwaitedPitEntries,
} from "./crossing-cause.js";

const CAR = 3;
const NOW = 1000;

/** A view over one car: its place this tick (`null` out of the world) and its last in-world place before it. */
function viewOf(current: CarPitPlace | null, previous: CarPitPlace | null = current): CarPitPlaceTick {
  const currentPlaces: (CarPitPlace | null)[] = new Array<CarPitPlace | null>(8).fill("circuit");
  const previousPlaces: (CarPitPlace | null)[] = new Array<CarPitPlace | null>(8).fill("circuit");

  currentPlaces[CAR] = current;
  previousPlaces[CAR] = previous;

  return { current: currentPlaces, previous: previousPlaces, approaching: [], confirmed: [], clipped: [] };
}

function facts(over: Partial<CrossingFacts> = {}): CrossingFacts {
  return {
    now: NOW,
    positionFrozen: new Set(),
    positionJustReleased: new Set(),
    carPitPlaces: viewOf("circuit"),
    heldBeforeLeavingWorld: () => false,
    ...over,
  };
}

describe("classifyCrossing (#943)", () => {
  it("is pit for a car in its box", () => {
    expect(classifyCrossing(CAR, facts({ carPitPlaces: viewOf("stall") }))).toBe("pit");
  });

  it("is pit for a car in the pit lane", () => {
    expect(classifyCrossing(CAR, facts({ carPitPlaces: viewOf("pitLane") }))).toBe("pit");
  });

  it("is racing for a car on the circuit", () => {
    expect(classifyCrossing(CAR, facts({ carPitPlaces: viewOf("circuit") }))).toBe("racing");
  });

  it("is pit by this tick's place, not the previous one: a car that just left the pit lane is racing", () => {
    expect(classifyCrossing(CAR, facts({ carPitPlaces: viewOf("circuit", "pitLane") }))).toBe("racing");
    expect(classifyCrossing(CAR, facts({ carPitPlaces: viewOf("pitLane", "circuit") }))).toBe("pit");
  });

  it("stays a retirement for a car frozen after a tow, sitting in its stall", () => {
    const towed = facts({ carPitPlaces: viewOf("stall"), positionFrozen: new Set([CAR]) });

    expect(classifyCrossing(CAR, towed)).toBe("retirement");
    // The control: the same car, not held, is a pit crossing.
    expect(classifyCrossing(CAR, { ...towed, positionFrozen: new Set() })).toBe("pit");
  });

  it("is pit for a car out of the world whose last in-world place was the pit lane, held as every such car is", () => {
    const blinking = facts({ carPitPlaces: viewOf(null, "pitLane"), positionFrozen: new Set([CAR]) });

    expect(classifyCrossing(CAR, blinking)).toBe("pit");
    expect(classifyCrossing(CAR, { ...blinking, carPitPlaces: viewOf(null, "stall") })).toBe("pit");
  });

  it("stays a retirement for a car towed to its stall that then left the world, held where it was towed from", () => {
    const towedThenGone = facts({
      carPitPlaces: viewOf(null, "stall"),
      positionFrozen: new Set([CAR]),
      heldBeforeLeavingWorld: (carIdx) => carIdx === CAR,
    });

    expect(classifyCrossing(CAR, towedThenGone)).toBe("retirement");
    // The control: the same car, rolling when it left the world (a remote blink in its box), is a pit crossing.
    expect(classifyCrossing(CAR, { ...towedThenGone, heldBeforeLeavingWorld: () => false })).toBe("pit");
  });

  it("is a retirement for a car out of the world whose last in-world place was the circuit", () => {
    const gone = facts({ carPitPlaces: viewOf(null, "circuit"), positionFrozen: new Set([CAR]) });

    expect(classifyCrossing(CAR, gone)).toBe("retirement");
  });

  it("is a retirement for a held car never seen in the world by the tracker", () => {
    const unseen = facts({ carPitPlaces: viewOf(null, null), positionFrozen: new Set([CAR]) });

    expect(classifyCrossing(CAR, unseen)).toBe("retirement");
  });

  it("is a retirement for a car released from the hold this tick", () => {
    const released = facts({ carPitPlaces: viewOf("circuit"), positionJustReleased: new Set([CAR]) });

    expect(classifyCrossing(CAR, released)).toBe("retirement");
    expect(classifyCrossing(CAR, { ...released, positionJustReleased: new Set() })).toBe("racing");
  });

  it("is a retirement for a released car whatever its place reads", () => {
    const released = facts({ carPitPlaces: viewOf("pitLane"), positionJustReleased: new Set([CAR]) });

    expect(classifyCrossing(CAR, released)).toBe("retirement");
  });

  it("never answers pit without a view: racing, or a retirement for a held or released car", () => {
    expect(classifyCrossing(CAR, facts({ carPitPlaces: null }))).toBe("racing");
    expect(classifyCrossing(CAR, facts({ carPitPlaces: null, positionFrozen: new Set([CAR]) }))).toBe("retirement");
    expect(classifyCrossing(CAR, facts({ carPitPlaces: null, positionJustReleased: new Set([CAR]) }))).toBe(
      "retirement",
    );
  });

  it("reads a car beyond the view's arrays as not in the pits", () => {
    expect(classifyCrossing(40, facts({ carPitPlaces: viewOf("stall") }))).toBe("racing");
  });
});

describe("a car crossed on its way into the pits (#1728)", () => {
  const ORDER_BEFORE = [2, 0, 0, 1, 0, 0, 0, 0];
  const ORDER_AFTER = [1, 0, 0, 2, 0, 0, 0, 0];
  const screen: CrossingScreen = { paceCars: new Set(), carClasses: undefined, isMultiClass: false };
  const approaching = (): CarPitPlaceTick => ({ ...viewOf("circuit"), approaching: [CAR] });

  it("is racing, and awaits its pit entry", () => {
    expect(detectCrossings(ORDER_BEFORE, ORDER_AFTER, 0, screen, facts({ carPitPlaces: approaching() }))).toEqual([
      { carIdx: CAR, direction: "gained", cause: "racing", awaitingPitEntrySince: NOW },
    ]);
  });

  it("awaits nothing when it is held: a tow stays a retirement", () => {
    const held = facts({ carPitPlaces: approaching(), positionFrozen: new Set([CAR]) });

    expect(detectCrossings(ORDER_BEFORE, ORDER_AFTER, 0, screen, held)).toEqual([
      { carIdx: CAR, direction: "gained", cause: "retirement" },
    ]);
  });

  it("awaits nothing for a car that is not on an approach", () => {
    expect(detectCrossings(ORDER_BEFORE, ORDER_AFTER, 0, screen, facts())).toStrictEqual([
      { carIdx: CAR, direction: "gained", cause: "racing" },
    ]);
  });

  describe("settleAwaitedPitEntries", () => {
    const settle = (over: Partial<CrossingFacts>): ReturnType<typeof settleAwaitedPitEntries> =>
      settleAwaitedPitEntries(new Map([[CAR, NOW]]), facts(over));

    it("is an entry on the tick it is confirmed", () => {
      expect(settle({ carPitPlaces: { ...viewOf("pitLane", "circuit"), confirmed: [CAR] } })).toEqual([
        { carIdx: CAR, entered: true },
      ]);
    });

    it("is an entry for a car already in the pit lane or its stall, its confirming tick missed", () => {
      for (const place of ["pitLane", "stall"] as const) {
        expect(settle({ carPitPlaces: viewOf(place) }), place).toEqual([{ carIdx: CAR, entered: true }]);
      }
    });

    it("is none for a car towed to its stall, held where it was towed from", () => {
      expect(settle({ carPitPlaces: viewOf("stall"), positionFrozen: new Set([CAR]) })).toEqual([
        { carIdx: CAR, entered: false },
      ]);
    });

    it("is none once the car is back on the racing line", () => {
      expect(settle({ carPitPlaces: viewOf("circuit") })).toEqual([{ carIdx: CAR, entered: false }]);
    });

    it("says nothing while the approach is open, and on a tick with no view", () => {
      expect(settle({ carPitPlaces: approaching() })).toEqual([]);
      expect(settle({ carPitPlaces: null })).toEqual([]);
    });

    it("reads each car as a unit: one whose read throws is still awaited, and the others settle", () => {
      const catching: UnitRunner = (emit, unit) => {
        try {
          unit(emit);

          return true;
        } catch {
          return false;
        }
      };
      const breaksOnCar1 = facts({
        carPitPlaces: { ...viewOf("pitLane"), current: new Array<CarPitPlace | null>(8).fill(null) },
        positionFrozen: new Set([1]),
        heldBeforeLeavingWorld: (carIdx) => {
          if (carIdx === 1) throw new Error("car 1 broke");

          return false;
        },
      });
      const inPits = { ...breaksOnCar1.carPitPlaces!, previous: new Array<CarPitPlace | null>(8).fill("pitLane") };

      expect(
        settleAwaitedPitEntries(
          new Map([
            [1, NOW],
            [CAR, NOW],
          ]),
          { ...breaksOnCar1, carPitPlaces: inPits },
          catching,
        ),
      ).toEqual([{ carIdx: CAR, entered: true }]);
    });

    it("says nothing of a car that is not awaited, though its entry is confirmed", () => {
      const entered = facts({ carPitPlaces: { ...viewOf("pitLane", "circuit"), confirmed: [CAR] } });

      expect(settleAwaitedPitEntries(new Map(), entered)).toEqual([]);
    });
  });
});

describe("carsAheadUnrankedIn (#1990)", () => {
  /** Ranks by carIdx, the player car 0. */
  const PLAYER_THIRD = [3, 1, 2, 4];
  const screen: CrossingScreen = { paceCars: new Set(), carClasses: undefined, isMultiClass: false };

  it("names the cars ahead that the other order does not rank, or is too short to hold", () => {
    expect(carsAheadUnrankedIn([1, 0, 2, 0], PLAYER_THIRD, 0, screen)).toEqual([1]);
    expect(carsAheadUnrankedIn([1, 2], PLAYER_THIRD, 0, screen)).toEqual([2]);
    expect(carsAheadUnrankedIn([4, 1, 2, 3], PLAYER_THIRD, 0, screen)).toEqual([]);
  });

  it("leaves out the pace car, and a car of another class in a multi-class race", () => {
    const carClasses = [10, 20, 10, 10];

    expect(carsAheadUnrankedIn([1, 0, 0, 0], PLAYER_THIRD, 0, { ...screen, paceCars: new Set([1]) })).toEqual([2]);
    expect(carsAheadUnrankedIn([1, 0, 0, 0], PLAYER_THIRD, 0, { ...screen, carClasses, isMultiClass: true })).toEqual([
      2,
    ]);
  });

  it("names none while the order does not rank the player", () => {
    expect(carsAheadUnrankedIn([0, 0], [0, 1], 0, screen)).toEqual([]);
  });
});

describe("detectCrossings (#943)", () => {
  const PLAYER = 0;
  const PACE = 7;
  const screen: CrossingScreen = { paceCars: new Set(), carClasses: undefined, isMultiClass: false };

  /** An order from the car indices in rank order; a car not listed is unranked (`0`). */
  function order(...carsInRankOrder: number[]): number[] {
    const ranks: number[] = new Array<number>(8).fill(0);

    carsInRankOrder.forEach((carIdx, i) => {
      ranks[carIdx] = i + 1;
    });

    return ranks;
  }

  it("finds a gained crossing: ahead on the previous order, behind on this one", () => {
    const crossings = detectCrossings(order(1, CAR, PLAYER, 2), order(1, PLAYER, CAR, 2), PLAYER, screen, facts());

    expect(crossings).toEqual([{ carIdx: CAR, direction: "gained", cause: "racing" }]);
  });

  it("finds a lost crossing the other way round", () => {
    const crossings = detectCrossings(order(1, PLAYER, CAR, 2), order(1, CAR, PLAYER, 2), PLAYER, screen, facts());

    expect(crossings).toEqual([{ carIdx: CAR, direction: "lost", cause: "racing" }]);
  });

  it("reads each car as a unit: a car whose read throws is no crossing, and the others still are", () => {
    const thrown: unknown[] = [];
    // A runner that catches, as the translator's step runner does.
    const catching: UnitRunner = (emit, unit) => {
      try {
        unit(emit);

        return true;
      } catch (error) {
        thrown.push(error);

        return false;
      }
    };
    // Every car out of the world, last seen in its stall and held, so the
    // classifier asks each one whether it was held before it left; car 2's
    // read throws.
    const view: CarPitPlaceTick = {
      current: new Array<CarPitPlace | null>(8).fill(null),
      previous: new Array<CarPitPlace | null>(8).fill("stall"),
      approaching: [],
      confirmed: [],
      clipped: [],
    };
    const breaksOnCar2 = facts({
      carPitPlaces: view,
      positionFrozen: new Set([1, 2, CAR]),
      heldBeforeLeavingWorld: (carIdx) => {
        if (carIdx === 2) throw new Error("car 2 broke");

        return false;
      },
    });
    const previous = order(1, 2, CAR, PLAYER);
    const current = order(PLAYER, 1, 2, CAR);

    const crossings = detectCrossings(previous, current, PLAYER, screen, breaksOnCar2, catching);

    expect(crossings.map((c) => c.carIdx)).toEqual([1, CAR]);
    expect(thrown).toHaveLength(1);
    // The default runner catches nothing, so the throw surfaces in a test.
    expect(() => detectCrossings(previous, current, PLAYER, screen, breaksOnCar2)).toThrow("car 2 broke");
  });

  it("gives each crossing the classifier's cause", () => {
    const pitted = facts({ carPitPlaces: viewOf("stall") });
    const crossings = detectCrossings(order(1, 2, CAR, PLAYER), order(PLAYER, 1, 2, CAR), PLAYER, screen, pitted);

    expect(crossings).toEqual([
      { carIdx: 1, direction: "gained", cause: "racing" },
      { carIdx: 2, direction: "gained", cause: "racing" },
      { carIdx: CAR, direction: "gained", cause: "pit" },
    ]);
  });

  it("finds nothing when the order around the player did not change", () => {
    expect(detectCrossings(order(1, PLAYER, CAR), order(1, PLAYER, CAR), PLAYER, screen, facts())).toEqual([]);
    // Two other cars swapping is not a crossing of the player.
    expect(detectCrossings(order(1, 2, PLAYER, CAR), order(2, 1, PLAYER, CAR), PLAYER, screen, facts())).toEqual([]);
  });

  it("never counts the pace car", () => {
    const previous = order(PACE, CAR, PLAYER);
    const current = order(PLAYER, PACE, CAR);

    expect(detectCrossings(previous, current, PLAYER, { ...screen, paceCars: new Set([PACE]) }, facts())).toEqual([
      { carIdx: CAR, direction: "gained", cause: "racing" },
    ]);
    // The control: without its index the pace car is a crossing like any car.
    expect(detectCrossings(previous, current, PLAYER, screen, facts()).map((c) => c.carIdx)).toEqual([CAR, PACE]);
  });

  it("never counts a car unranked on either tick", () => {
    // Ranked ahead, then gone from the order.
    expect(detectCrossings(order(CAR, PLAYER, 1), order(PLAYER, 1), PLAYER, screen, facts())).toEqual([]);
    // Not in the previous order, then ranked behind.
    expect(detectCrossings(order(PLAYER, 1), order(PLAYER, CAR, 1), PLAYER, screen, facts())).toEqual([]);
    // Ranked behind, then gone from the order: not a car that got past.
    expect(detectCrossings(order(PLAYER, CAR, 1), order(PLAYER, 1), PLAYER, screen, facts())).toEqual([]);
    // Not in the previous order, then ranked ahead.
    expect(detectCrossings(order(PLAYER, 1), order(CAR, PLAYER, 1), PLAYER, screen, facts())).toEqual([]);
  });

  it("finds nothing while either order does not rank the player", () => {
    expect(detectCrossings(order(CAR, 1), order(PLAYER, CAR, 1), PLAYER, screen, facts())).toEqual([]);
    expect(detectCrossings(order(CAR, PLAYER, 1), order(CAR, 1), PLAYER, screen, facts())).toEqual([]);
    expect(detectCrossings([], order(PLAYER, CAR), PLAYER, screen, facts())).toEqual([]);
  });

  it("leaves out a car of another class in a multi-class race, and one whose class cannot be read", () => {
    const previous = order(1, 2, CAR, PLAYER);
    const current = order(PLAYER, 1, 2, CAR);
    const classes: number[] = new Array<number>(8).fill(10);

    classes[1] = 20;
    // A hole: the class of car 2 cannot be read.
    delete classes[2];

    const multi: CrossingScreen = { paceCars: new Set(), carClasses: classes, isMultiClass: true };

    expect(detectCrossings(previous, current, PLAYER, multi, facts()).map((c) => c.carIdx)).toEqual([CAR]);
  });

  it("takes no class screen in a single-class race", () => {
    const classes: number[] = new Array<number>(8).fill(10);

    classes[1] = -1;

    const single: CrossingScreen = { paceCars: new Set(), carClasses: classes, isMultiClass: false };
    const crossings = detectCrossings(order(1, CAR, PLAYER), order(PLAYER, 1, CAR), PLAYER, single, facts());

    expect(crossings.map((c) => c.carIdx)).toEqual([1, CAR]);
  });

  it("produces no crossing for a lapped car in its box as the player drives past it", () => {
    // The order ranks lap progress: the lapped car is behind the player before
    // and after, wherever it sits on the lap.
    const pitted = facts({ carPitPlaces: viewOf("stall") });

    expect(detectCrossings(order(1, PLAYER, 2, CAR), order(1, PLAYER, 2, CAR), PLAYER, screen, pitted)).toEqual([]);
  });
});
