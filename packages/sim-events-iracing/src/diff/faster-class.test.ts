import type { TelemetryData } from "@iracedeck/iracing-sdk";
import type { ILogger } from "@iracedeck/logger";
import { silentLogger } from "@iracedeck/logger";
import type { RoadCar } from "@iracedeck/race-model";
import { describe, expect, it, vi } from "vitest";

import { createFasterClassState } from "../state.js";
import { diffFasterClass, type FasterClassContext } from "./faster-class.js";

const LAP = 90;
const PLAYER = 0;

/** The faster class gains a second in ten, so a car this many seconds from arriving is a tenth of that behind. */
const RATE = 0.1;

/** Twice that pace, where the driver's notice comes before the car is three seconds behind. */
const QUICK = 0.2;

type CarInput = {
  carIdx: number;
  /** Seconds until it arrives at its class's pace. */
  eta: number;
  between?: number;
  trend?: RoadCar["trend"];
  leaderCrawling?: boolean;
};

/** Drives the diff on scripted cars and collects what it publishes. */
function driver(noticeSeconds = 15, logger: ILogger = silentLogger, rate = RATE) {
  const slice = createFasterClassState();
  const calls: string[] = [];
  const at: number[] = [];
  const ids: (number | null)[] = [];
  let lastId = 0;

  /**
   * One tick. `cars` is the reader's answer; a car's place on the lap follows
   * from its gap, or from `places` (laps ahead of the player) when it is not behind.
   */
  function tickOnce(
    t: number,
    cars: CarInput[] | null,
    { places = {}, ...context }: Partial<FasterClassContext> & { places?: Record<number, number> } = {},
  ): void {
    const player = 0.5;
    const dists = [player];

    for (const { carIdx, eta } of cars ?? []) dists[carIdx] = player - (eta * rate) / LAP;

    for (const [carIdx, ahead] of Object.entries(places)) dists[Number(carIdx)] = (player + ahead + 1) % 1;

    for (let i = 0; i < dists.length; i++) dists[i] ??= -1;

    diffFasterClass(
      slice,
      { SessionTime: t, CarIdxLapDistPct: dists } as unknown as TelemetryData,
      {
        playerCarIdx: PLAYER,
        fasterBehind:
          cars?.map(({ carIdx, eta, between = 0, trend = "closing", leaderCrawling = false }) => ({
            carIdx,
            side: "behind",
            gapSeconds: eta * rate,
            trend,
            approachId: carIdx,
            isOwnClass: false,
            classPace: "faster" as const,
            leaderCrawling,
            classClosingRate: rate,
            carsBetween: between,
          })) ?? null,
        playerLapTime: LAP,
        slowRunning: false,
        finished: false,
        playerOnPitRoad: false,
        carsAlongside: false,
        getNoticeSeconds: () => noticeSeconds,
        nextCallId: () => ++lastId,
        ...context,
      },
      ({ data: { carIdx, call, arrivalSeconds, carsBetween, followers, firstCallId } }) => {
        at.push(t);
        ids.push(firstCallId);
        calls.push(
          [
            carIdx,
            call,
            Math.round(arrivalSeconds),
            `between ${carsBetween}`,
            ...followers.map((follower) => `+${follower}`),
          ].join(" "),
        );
      },
      logger,
    );
  }

  /** The same scene for as long as a call must be due (`FASTER_CLASS_DUE_HOLD_S`), ending at `t`. */
  const tick: typeof tickOnce = (t, ...scene) => {
    tickOnce(t - 0.21, ...scene);
    tickOnce(t, ...scene);
  };

  /** Ticks ten times a second from `from` to `to`, with the cars `at` gives for each moment. */
  function run(from: number, to: number, cars: (t: number) => CarInput[]): void {
    for (let i = 0; from + i / 10 < to; i++) tickOnce(from + i / 10, cars(from + i / 10));
  }

  /** One car arriving at its class's pace, `eta` seconds away at time `t`, until it is `until` seconds away. */
  function approach(t: number, eta: number, until = 1, car: Partial<CarInput> = {}): number {
    run(t, t + eta - until, (now) => [{ carIdx: 1, eta: eta - (now - t), ...car }]);

    return t + eta - until;
  }

  return { slice, tick, tickOnce, run, approach, calls, at, ids };
}

describe("diffFasterClass (issue #1119)", () => {
  it("calls a car once ahead of the notice and once as it gets there", () => {
    const { approach, calls, at, ids } = driver(15, silentLogger, QUICK);

    approach(0, 60);
    expect(calls).toEqual(["1 first 21 between 0", "1 last 6 between 0"]);
    // The notice before the last call.
    expect(at[1]! - at[0]!).toBeCloseTo(15, 0);
    expect(ids).toEqual([1, 1]);
  });

  it("calls at the driver's own notice, and names the cars in between", () => {
    const { approach, calls } = driver(25);

    approach(0, 40, 25, { between: 2 });
    expect(calls).toEqual(["1 first 32 between 2"]);
  });

  it.each(["steady", "opening", null] as const)("makes no first call about a car whose trend is %s", (trend) => {
    const { approach, calls } = driver();

    approach(0, 40, 8, { trend });
    expect(calls).toEqual([]);
  });

  it("gives a car first met too late for a first call the last one only", () => {
    const { approach, calls, ids } = driver();

    approach(0, 11.9);
    expect(calls).toEqual(["1 last 7 between 0"]);
    expect(ids).toEqual([null]);
  });

  describe("a car that gains slowly", () => {
    const behind = (gapSeconds: number): FasterClassContext["fasterBehind"] => [
      {
        carIdx: 1,
        side: "behind",
        gapSeconds,
        trend: "closing",
        approachId: 1,
        isOwnClass: false,
        classPace: "faster" as const,
        leaderCrawling: false,
        carsBetween: 0,
        classClosingRate: 0.02,
      },
    ];

    it("is called three seconds behind, long before the notice", () => {
      const { tick, calls } = driver();

      tick(0, null, { fasterBehind: behind(3.05) });
      expect(calls).toEqual([]);
      tick(1, null, { fasterBehind: behind(2.99) });
      expect(calls).toEqual(["1 first 150 between 0"]);
    });

    it("is not called again for hovering at the distance of its first call", () => {
      const { tick, calls } = driver();

      // Called, then half a second further back for longer than a lap, then closing again.
      for (let t = 0; t <= LAP + 20; t++) tick(t, null, { fasterBehind: behind(t > 5 && t < LAP + 10 ? 3.5 : 2.9) });

      expect(calls).toHaveLength(1);
    });

    it("gets no first call once it is so close that the last one would follow at once", () => {
      const { tick, calls } = driver();

      tick(0, null, { fasterBehind: behind(1.15) });
      expect(calls).toEqual([]);
    });
  });

  describe("the estimate", () => {
    it("takes the mean of the classes' pace and the closing measured, once there is enough of it", () => {
      const { run, calls, at } = driver(25, silentLogger, QUICK);

      // Closing at half its class's pace, so at three quarters of it by the mean.
      run(0, 60, (t) => [{ carIdx: 1, eta: 45 - t / 2 }]);
      expect(calls[0]).toBe("1 first 31 between 0");
      // By the class's pace alone that would have been at 28 s.
      expect(at[0]).toBeCloseTo(43.5, 0);
    });

    it("never takes a car slower than a quarter of its class's pace", () => {
      const { tick, calls } = driver(30);

      // It lost 0.84 s in fifteen, more than half of what its class gains in that time.
      for (let t = 0; t <= 15; t++) tick(t, [{ carIdx: 1, eta: 0.1 + t * 0.56 }], { finished: true });

      tick(15.4, [{ carIdx: 1, eta: 15 }]);
      expect(calls).toEqual(["1 first 60 between 0"]);
    });

    it("measures afresh after a hole in the gaps", () => {
      const { slice, tick, run } = driver();

      run(0, 20, () => [{ carIdx: 1, eta: 60 }]);
      tick(23, [{ carIdx: 1, eta: 60 }]);
      expect(slice.cars[1]!.trace).toHaveLength(1);
    });
  });

  describe("an update", () => {
    it("says the smaller number once it has held", () => {
      const { run, calls, at } = driver(25);

      run(0, 24, (t) => [{ carIdx: 1, eta: 30 - t, between: t < 8 ? 2 : 1 }]);
      expect(calls.slice(0, 2)).toEqual(["1 first 30 between 2", "1 update 21 between 1"]);
      expect(at[1]).toBeCloseTo(9.5, 1);
    });

    it("waits until the first call is over, and then says only the newest number", () => {
      const { run, calls, at } = driver(25);

      run(0, 12, (t) => [{ carIdx: 1, eta: 30 - t, between: t < 1 ? 3 : t < 4 ? 2 : 1 }]);
      expect(calls).toEqual(["1 first 30 between 3", "1 update 25 between 1"]);
      expect(at[1]).toBeCloseTo(5.5, 0);
    });

    it("says nothing about a swap that did not last, a number going up, or one still above three", () => {
      const { run, calls } = driver(25);
      const between = (t: number): number => (t < 7 ? 6 : t < 9 ? 4 : t < 10 ? 3 : 5);

      run(0, 14, (t) => [{ carIdx: 1, eta: 30 - t, between: between(t) }]);
      expect(calls).toEqual(["1 first 30 between 6"]);
    });

    it("says that nobody is in between only with four seconds to the last call", () => {
      const emptyFrom = (clearAt: number): string[] => {
        const { run, calls } = driver(25);

        run(0, 22, (t) => [{ carIdx: 1, eta: 30 - t, between: t < clearAt ? 1 : 0 }]);

        return calls;
      };

      expect(emptyFrom(10)).toEqual(["1 first 30 between 1", "1 update 19 between 0"]);
      // Eleven seconds from arriving, and four from its last call.
      expect(emptyFrom(17)).toHaveLength(2);
      expect(emptyFrom(18)).toEqual(["1 first 30 between 1"]);
    });
  });

  describe("a called car that falls back", () => {
    const spun = { carIdx: 1, eta: 120, trend: "opening" } as const;

    it("is not talked about any more", () => {
      const { run, calls } = driver();

      run(0, 2, () => [{ carIdx: 1, eta: 20, between: 2 }]);
      run(2, 8, () => [{ ...spun, between: 2 }]);
      run(8, 30, () => [{ ...spun, between: 0 }]);
      expect(calls).toEqual(["1 first 20 between 2"]);
    });

    it("leaves its call to no car that passes it", () => {
      const { run, calls } = driver();

      run(0, 2, () => [{ carIdx: 1, eta: 20 }]);
      run(2, 10, () => [spun, { carIdx: 2, eta: 130 }]);
      run(10, 12, () => [{ carIdx: 2, eta: 110 }, spun]);
      run(12, 14, () => [{ carIdx: 2, eta: 19 }, spun]);
      expect(calls.map((call) => call.slice(0, 7))).toEqual(["1 first", "2 first"]);
    });

    it("does not silence an update about another car still coming", () => {
      const { tick, calls } = driver();
      const car = (carIdx: number, gapSeconds: number, carsBetween: number, trend: RoadCar["trend"] = "closing") => ({
        carIdx,
        side: "behind" as const,
        gapSeconds,
        trend,
        approachId: carIdx,
        isOwnClass: false,
        classPace: "faster" as const,
        leaderCrawling: false,
        carsBetween,
        classClosingRate: carIdx === 1 ? 0.02 : 0.5,
      });
      const second = (t: number, ...cars: ReturnType<typeof car>[]): void => tick(t, null, { fasterBehind: cars });

      second(0, car(1, 1.9, 1));
      second(6, car(1, 1.9, 1), car(2, 6, 3));
      expect(calls).toEqual([expect.stringMatching(/^1 first/), expect.stringMatching(/^2 first/)]);

      // Car 2 spins.
      for (let t = 7; t < 20; t++) second(t, car(1, 1.8, t < 15 ? 1 : 0), car(2, 25, 3, "opening"));

      expect(calls.slice(2)).toEqual([expect.stringMatching(/^1 update .* 0$/)]);
    });
  });

  describe("the last call", () => {
    it("comes with a car that has come right behind, whatever its pace since, once", () => {
      const { run, calls } = driver();

      run(0, 60, (t) => [{ carIdx: 1, eta: Math.max(6.9, 9 - t), trend: "steady" }]);
      expect(calls).toEqual(["1 last 7 between 0"]);
    });

    it.each([null, "opening"] as const)("is not made about a car the player has just passed, its trend %s", (trend) => {
      const { run, calls } = driver();

      run(0, 20, (t) => [{ carIdx: 1, eta: 0.5 + t, trend }]);
      expect(calls).toEqual([]);
    });

    it("is not made about a car that is dropping back, unless it is right behind", () => {
      const { tick, calls } = driver();
      const fast = { classClosingRate: 0.3 };

      tick(0, null, {
        fasterBehind: [
          {
            carIdx: 1,
            side: "behind",
            gapSeconds: 1,
            trend: "opening",
            approachId: 1,
            isOwnClass: false,
            classPace: "faster" as const,
            leaderCrawling: false,
            carsBetween: 0,
            ...fast,
          },
        ],
      });
      tick(2, [{ carIdx: 1, eta: 10, trend: "opening" }]);
      tick(4, [{ carIdx: 1, eta: 10, trend: "opening" }]);
      expect(calls).toEqual([]);
      tick(5, [{ carIdx: 1, eta: 6, trend: "opening" }]);
      expect(calls).toEqual(["1 last 6 between 0"]);
    });

    it("holds back another car's first call when it is due by the gap, long before the car arrives", () => {
      const { tick, calls } = driver();
      const car = (carIdx: number, gapSeconds: number, classClosingRate: number) => ({
        carIdx,
        side: "behind" as const,
        gapSeconds,
        trend: "closing" as const,
        approachId: carIdx,
        isOwnClass: false,
        classPace: "faster" as const,
        leaderCrawling: false,
        carsBetween: 0,
        classClosingRate,
      });
      const scene = (gap: number) => ({ fasterBehind: [car(1, gap, 0.01), car(2, 5, 0.25)] });

      tick(0, null, scene(0.74));
      expect(calls).toEqual([]);
      tick(1, null, scene(0.76));
      expect(calls).toEqual(["2 first 20 between 0"]);
    });

    it("holds back the first call of a car right behind one too close for its own", () => {
      const { tick, calls } = driver();
      const car = (carIdx: number, gapSeconds: number, carsBetween: number) => ({
        carIdx,
        side: "behind" as const,
        gapSeconds,
        trend: "closing" as const,
        approachId: carIdx,
        isOwnClass: false,
        classPace: "faster" as const,
        leaderCrawling: false,
        carsBetween,
        classClosingRate: 0.02,
      });

      // The last call of car 1 is fifteen seconds away; it would be taken as about car 2.
      tick(0, null, { fasterBehind: [car(1, 1, 0), car(2, 1.9, 1)] });
      expect(calls).toEqual([]);
      tick(15, null, { fasterBehind: [car(1, 0.69, 0), car(2, 1.6, 1)] });
      expect(calls).toEqual([expect.stringMatching(/^1 last .* \+2$/)]);
      tick(25, null, { fasterBehind: [car(2, 1.4, 0)] });
      expect(calls).toHaveLength(2);
      expect(calls[1]).toMatch(/^2 first/);
    });

    it("holds back another car's first call while its own waits, also with its trend not known", () => {
      const { tick, calls } = driver();
      const scene = (eta: number) => [
        { carIdx: 1, eta, trend: null },
        { carIdx: 2, eta: 29 },
      ];

      // Car 1 comes nearer and is due, but the spotter is talking about a car alongside.
      for (let t = 0; t < 5; t++) tick(t, [{ carIdx: 1, eta: 12 - t, trend: null }]);

      tick(5, scene(6), { carsAlongside: true });
      expect(calls).toEqual([]);
      tick(6, scene(6));
      expect(calls).toEqual([expect.stringMatching(/^1 last/)]);
    });

    it("does not hold back a car that arrives before the slow one ahead of it has its last call", () => {
      const { tick, calls } = driver();
      const car = (carIdx: number, gapSeconds: number, classClosingRate: number) => ({
        carIdx,
        side: "behind" as const,
        gapSeconds,
        trend: "closing" as const,
        approachId: carIdx,
        isOwnClass: false,
        classPace: "faster" as const,
        leaderCrawling: false,
        carsBetween: 0,
        classClosingRate,
      });

      tick(0, null, { fasterBehind: [car(1, 1.1, 0.005), car(2, 3.5, 0.2)] });
      expect(calls).toEqual([expect.stringMatching(/^2 first/)]);
    });

    it("must be due afresh after a hole in the gaps", () => {
      const { tickOnce, calls } = driver();
      const close = [{ carIdx: 1, eta: 5 }];

      tickOnce(0, close);
      tickOnce(3, close);
      expect(calls).toEqual([]);
      tickOnce(3.2, close);
      expect(calls).toEqual(["1 last 5 between 0"]);
    });

    it("is not made on one bad reading of the gap, near or far", () => {
      const { run, tickOnce, calls } = driver();

      run(0, 20, () => [{ carIdx: 1, eta: 40 }]);
      tickOnce(20, [{ carIdx: 1, eta: 0.5 }]);
      run(20.1, 25, () => [{ carIdx: 1, eta: 40 }]);
      expect(calls).toEqual([]);

      const passed = driver();

      passed.tickOnce(0, [{ carIdx: 1, eta: 40, trend: null }]);
      passed.run(0.1, 20, (t) => [{ carIdx: 1, eta: 0.5 + t, trend: null }]);
      expect(passed.calls).toEqual([]);
    });

    it("waits while a car is alongside, and is not made once the faster car has gone by", () => {
      const { tick, calls } = driver();

      tick(0, [{ carIdx: 1, eta: 5 }], { carsAlongside: true });
      expect(calls).toEqual([]);
      tick(1, [{ carIdx: 1, eta: 4 }]);
      expect(calls).toEqual(["1 last 4 between 0"]);
      tick(10, [{ carIdx: 2, eta: 5 }], { carsAlongside: true });
      tick(11, [], { places: { 2: 0.001 } });
      tick(12, []);
      expect(calls).toHaveLength(1);
    });

    it("is made for the next car too, but not within five seconds of the one before", () => {
      const lastCalls = (spacing: number): string[] => {
        const { run, calls } = driver();

        run(0, 20, (t) =>
          [
            { carIdx: 1, eta: 11 - t },
            { carIdx: 2, eta: 11 + spacing - t },
          ].filter(({ eta }) => eta > 0),
        );

        return calls.map((call) => call.slice(0, 6));
      };

      expect(lastCalls(4)).toEqual(["1 last"]);
      expect(lastCalls(7)).toEqual(["1 last", "2 last"]);
    });
  });

  describe("arming again", () => {
    it("does not repeat for a car hovering around the notice, or following at the same distance", () => {
      const { run, calls } = driver(15, silentLogger, QUICK);

      run(0, 400, (t) => [{ carIdx: 1, eta: 16 + 6 * Math.sin(t / 10) }]);
      expect(calls).toEqual([expect.stringMatching(/^1 first/)]);

      const following = driver();

      following.run(0, 400, () => [{ carIdx: 1, eta: 12.7 }]);
      expect(following.calls.filter((call) => call.includes("first"))).toHaveLength(1);
    });

    it("repeats for a car that stayed out of reach for a full lap, not for less", () => {
      const callsAfter = (away: number): string[] => {
        const { tick, calls } = driver();

        tick(0, [{ carIdx: 1, eta: 18 }]);
        tick(away, [{ carIdx: 1, eta: 18 }]);

        return calls.filter((call) => call.includes("first"));
      };

      expect(callsAfter(LAP - 1)).toEqual(["1 first 18 between 0"]);
      expect(callsAfter(LAP + 1)).toEqual(["1 first 18 between 0", "1 first 18 between 0"]);
    });

    it("repeats for a car that has passed, when it comes round again", () => {
      const { approach, tick, calls } = driver();
      const t = approach(0, 20);

      tick(t, [], { places: { 1: 0.001 } });
      tick(t + 5, [], { places: { 1: 0.05 } });
      approach(t + 40, 25, 15);
      expect(calls.map((call) => call.split(" ")[1])).toEqual(["first", "last", "first"]);
    });

    it("counts a pass while the player is in the pits, and one on the very same spot", () => {
      const { tick, calls } = driver();

      tick(0, [{ carIdx: 1, eta: 18 }]);
      tick(1, null, { places: { 1: 0 } });
      tick(30, [{ carIdx: 1, eta: 17 }]);
      expect(calls).toEqual(["1 first 18 between 0", "1 first 17 between 0"]);
    });

    it("does not take a car that dropped back round the lap for one that passed", () => {
      const { tick, calls } = driver();

      tick(0, [{ carIdx: 1, eta: 18 }]);
      tick(20, [], { places: { 1: 0.5 } });
      tick(40, [], { places: { 1: 0.2 } });
      tick(60, [{ carIdx: 1, eta: 18 }]);
      expect(calls.filter((call) => call.includes("first"))).toHaveLength(1);
    });
  });

  describe("several cars", () => {
    it("calls a group once, naming the cars behind the first, with a last call when each is due", () => {
      const { run, calls, ids } = driver();

      // Two seconds apart on the road, so twenty apart in arriving.
      run(0, 65, (t) =>
        [
          { carIdx: 1, eta: 25 - t },
          { carIdx: 2, eta: 45 - t, between: t < 25 ? 1 : 0 },
          { carIdx: 3, eta: 65 - t, between: t < 25 ? 2 : t < 45 ? 1 : 0 },
        ].filter(({ eta }) => eta > 0),
      );
      expect(calls).toEqual([
        "1 first 25 between 0 +2 +3",
        "1 last 7 between 0 +2 +3",
        "2 last 7 between 0 +3",
        "3 last 7 between 0",
      ]);
      expect(ids).toEqual([1, 1, 1, 1]);
    });

    it("does not call a follower again that was long in view before the group was called", () => {
      const { run, calls } = driver();

      run(0, 124, (t) =>
        [
          { carIdx: 1, eta: 95 - t },
          { carIdx: 2, eta: 124 - t },
        ].filter(({ eta }) => eta > 0),
      );
      expect(calls.filter((call) => call.includes("first"))).toEqual(["1 first 30 between 0 +2"]);
    });

    it("goes on about the group when another of its cars takes the lead", () => {
      const { run, calls } = driver(25);

      run(0, 5, (t) => [
        { carIdx: 1, eta: 30 - t, between: 2 },
        { carIdx: 2, eta: 32 - t, between: 3 },
      ]);
      run(5, 12, (t) => [
        { carIdx: 2, eta: 29 - t, between: 1 },
        { carIdx: 1, eta: 31 - t, between: 2 },
      ]);
      expect(calls).toEqual(["1 first 30 between 2 +2", "2 update 23 between 1 +1"]);
    });

    it("goes on about the car it called while one that had its last call sits behind the player", () => {
      const { run, calls } = driver(25);

      run(0, 32, (t) => [
        { carIdx: 1, eta: Math.max(5, 9 - t), trend: "steady" },
        { carIdx: 2, eta: Math.max(20, 60 - t * 2) + 15.5 - Math.max(0, t - 20), between: t < 30 ? 2 : 1 },
      ]);
      expect(calls.map((call) => call.slice(0, 8))).toContain("2 update");
    });

    it("calls a car that passes one it was held back behind, when that one had its last call", () => {
      const { run, calls } = driver();

      // Car 1 follows the player at a steady second and a half; car 2 catches it, and passes it.
      run(0, 10, (t) => [{ carIdx: 1, eta: Math.max(15, 21 - t), trend: t < 6 ? "closing" : "steady" }]);
      run(10, 40, () => [{ carIdx: 1, eta: 5, trend: "closing" }]);
      run(40, 50, (t) => [
        { carIdx: 1, eta: 14, trend: "steady" },
        { carIdx: 2, eta: 64 - t },
      ]);
      run(50, 62, (t) => [
        { carIdx: 2, eta: 64 - t },
        { carIdx: 1, eta: 14, trend: "steady" },
      ]);
      expect(calls.map((call) => call.slice(0, 6))).toEqual(["1 firs", "1 last", "2 firs", "2 last"]);
    });

    it("says what changed about the car it called last, not about a nearer one called before", () => {
      const { run, calls, at } = driver(25);

      // Car 1 is called and then follows closely; car 2 comes at twice its class's pace, more than three seconds back.
      run(0, 66, (t) => [
        { carIdx: 1, eta: Math.max(7.5, 28 - t), between: t < 58 ? 2 : 1, trend: t < 20.5 ? "closing" : "steady" },
        { carIdx: 2, eta: Math.max(36, 151 - t * 2), between: t < 59 ? 3 : 2 },
      ]);

      const second = calls.findIndex((call) => call.startsWith("2 first"));

      expect(at[second]).toBeCloseTo(52.6, 0);
      expect(calls.slice(second)).toEqual([
        expect.stringMatching(/between 3$/),
        expect.stringMatching(/^2 update .* 2$/),
      ]);
    });

    it("takes over from the car the driver was told about, not from a follower", () => {
      const { run, calls } = driver(25);

      // Car 5 leads car 3; car 9 joins behind them, held back, and passes both.
      run(0, 1, (t) => [
        { carIdx: 5, eta: 30 - t, between: 2 },
        { carIdx: 3, eta: 32 - t, between: 3 },
      ]);
      run(1, 5, (t) => [
        { carIdx: 5, eta: 30 - t, between: 2 },
        { carIdx: 3, eta: 32 - t, between: 3 },
        { carIdx: 9, eta: 34 - t, between: 4 },
      ]);
      run(5, 12, (t) => [
        { carIdx: 9, eta: 28 - t, between: 1 },
        { carIdx: 5, eta: 30 - t, between: 2 },
        { carIdx: 3, eta: 32 - t, between: 3 },
      ]);
      expect(calls).toEqual(["5 first 30 between 2 +3", "9 update 22 between 1 +5 +3"]);
    });

    it("leaves a car that is not closing out of the group, and ends it at a longer gap", () => {
      const { tick, calls } = driver();

      tick(0, [
        { carIdx: 1, eta: 18 },
        { carIdx: 2, eta: 25, trend: "steady" },
        { carIdx: 3, eta: 40 },
        { carIdx: 4, eta: 75 },
      ]);
      expect(calls).toEqual(["1 first 18 between 0 +3"]);
    });

    it("tells a follower's cars in between to nobody", () => {
      const { tick, run, calls } = driver();

      tick(0, [
        { carIdx: 1, eta: 14 },
        { carIdx: 2, eta: 20, between: 1 },
      ]);
      // The first has gone into the pits; the second has nobody in between any more.
      run(7, 30, () => [{ carIdx: 2, eta: 25, between: 0 }]);
      expect(calls).toEqual(["1 first 14 between 0 +2"]);
    });

    it("holds back a car that joins a called group, and calls it once the one ahead is gone", () => {
      const { run, calls } = driver();

      run(0, 2, (t) => [
        { carIdx: 1, eta: 18 - t },
        { carIdx: 2, eta: 30 - t, trend: "steady" },
      ]);
      run(2, 12, (t) => [
        { carIdx: 1, eta: 18 - t, trend: "steady" },
        { carIdx: 2, eta: 30 - t },
      ]);
      expect(calls.filter((call) => call.startsWith("2"))).toEqual([]);
      run(13, 15, (t) => [{ carIdx: 2, eta: 30 - t }]);
      expect(calls.filter((call) => call.startsWith("2"))).toEqual(["2 first 16 between 0"]);
    });

    it("does not call a group again when a held car takes its lead", () => {
      const { run, calls } = driver();

      run(0, 7, (t) => [
        { carIdx: 1, eta: 20 - t },
        { carIdx: 2, eta: 22 - t, trend: "steady" },
      ]);
      run(7, 9, () => [
        { carIdx: 2, eta: 13 },
        { carIdx: 1, eta: 14 },
      ]);
      expect(calls).toEqual(["1 first 20 between 0"]);
    });

    it("makes no first call just before a last one", () => {
      const { run, calls } = driver();

      // Three and a half seconds apart on the road.
      run(0, 40, (t) =>
        [
          { carIdx: 1, eta: 20 - t },
          { carIdx: 2, eta: 30 - t + 1, between: 1 },
        ].filter(({ eta }) => eta > 0),
      );
      expect(calls[1]).toMatch(/^1 last/);
    });
  });

  it("waits for a lap of racing after slow running, then calls a car still coming", () => {
    const { tick, calls } = driver();

    tick(0, [{ carIdx: 1, eta: 18 }], { slowRunning: true });
    tick(1, [{ carIdx: 1, eta: 17 }]);
    tick(LAP, [{ carIdx: 1, eta: 17 }]);
    expect(calls).toEqual([]);
    tick(LAP + 2, [{ carIdx: 1, eta: 17 }]);
    expect(calls).toEqual(["1 first 17 between 0"]);
  });

  it("takes up nothing after slow running that was said before it", () => {
    const { run, tick, calls } = driver();

    tick(0, [{ carIdx: 1, eta: 18, between: 3 }]);
    tick(20, [{ carIdx: 1, eta: 14, between: 3 }], { slowRunning: true });
    run(21, 22 + LAP, (t) => [{ carIdx: 1, eta: 38 + LAP - t, between: 1 }]);
    expect(calls).toEqual(["1 first 18 between 3", "1 first 17 between 1"]);
  });

  it("counts the lap from the first tick back when the slow running ended unseen", () => {
    const { tick, calls } = driver();

    tick(0, [], { slowRunning: true });
    tick(50, [{ carIdx: 1, eta: 17 }]);
    tick(50 + LAP, [{ carIdx: 1, eta: 17 }]);
    expect(calls).toEqual([]);
    tick(51 + LAP, [{ carIdx: 1, eta: 17 }]);
    expect(calls).toEqual(["1 first 17 between 0"]);
  });

  it("calls a car again when the player comes back from the garage, not from a replay glance", () => {
    const { slice, tick, calls } = driver();

    tick(0, [{ carIdx: 1, eta: 18 }]);
    slice.backFromReplay = true;
    tick(4, [{ carIdx: 1, eta: 17 }]);
    tick(5, [{ carIdx: 1, eta: 17 }], { playerOnPitRoad: true });
    expect(calls).toEqual(["1 first 18 between 0"]);
    slice.backFromReplay = true;
    tick(30, null, { playerOnPitRoad: true });
    tick(40, [{ carIdx: 1, eta: 16 }]);
    expect(calls).toEqual(["1 first 18 between 0", "1 first 16 between 0"]);
  });

  it("stays silent after slow running while the lap of the player's class is unknown", () => {
    const { tick, calls } = driver();

    tick(0, [{ carIdx: 1, eta: 18 }], { slowRunning: true, playerLapTime: null });
    tick(1000, [{ carIdx: 1, eta: 17 }], { playerLapTime: null });
    expect(calls).toEqual([]);
  });

  it("is silent once the player has finished, and to a player standing still or crawling", () => {
    const { tick, calls } = driver();

    tick(0, [{ carIdx: 1, eta: 18 }], { finished: true });
    tick(1, [{ carIdx: 1, eta: 18, leaderCrawling: true }]);
    tick(2, [{ carIdx: 1, eta: 3, leaderCrawling: true }]);
    expect(calls).toEqual([]);
  });

  it("starts afresh when the session clock runs backwards", () => {
    const { tick, calls } = driver();

    tick(500, [{ carIdx: 1, eta: 18 }]);
    tick(3, [{ carIdx: 1, eta: 17 }]);
    expect(calls).toEqual(["1 first 18 between 0", "1 first 17 between 0"]);
  });

  it("does nothing on a tick without a usable session time or lap positions", () => {
    const { tick, calls } = driver();

    tick(Number.NaN, [{ carIdx: 1, eta: 18 }]);
    expect(calls).toEqual([]);
    expect(() => tick(1, [{ carIdx: 1, eta: 18 }], { places: { 1: Number.NaN } })).not.toThrow();
  });

  it("logs what each call was decided on", () => {
    const debug = vi.fn<(message: string) => void>();
    const { tick } = driver(15, { ...silentLogger, debug } as ILogger);

    tick(12, [
      { carIdx: 1, eta: 18, between: 2 },
      { carIdx: 2, eta: 30, between: 3 },
    ]);
    expect(debug.mock.calls).toEqual([
      [
        'At 12.0 s: {"carIdx":1,"call":"first","arrivalSeconds":18,"carsBetween":2,"followers":[2],"firstCallId":1,"gapSeconds":1.8,"trend":"closing","closingRate":0.1}',
      ],
    ]);
  });
});
