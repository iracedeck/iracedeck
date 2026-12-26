import type { TelemetryData } from "@iracedeck/iracing-sdk";
import { describe, expect, it } from "vitest";

import { createFasterClassState, type RoadCar } from "../state.js";
import { diffFasterClass, type FasterClassContext } from "./faster-class.js";

const LAP = 90;
const PLAYER = 0;

type CarInput = { carIdx: number; gap: number | null; trend?: RoadCar["trend"]; leaderCrawling?: boolean };

/** Drives the diff on scripted gaps and collects what it publishes. */
function driver(noticeSeconds = 10) {
  const slice = createFasterClassState();
  const calls: string[] = [];

  /**
   * One tick. `cars` is the reader's answer; a car's place on the lap follows
   * from its gap, or from `at` (laps ahead of the player) when it is not behind.
   */
  function tick(
    t: number,
    cars: CarInput[] | null,
    { at = {}, ...context }: Partial<FasterClassContext> & { at?: Record<number, number> } = {},
  ): void {
    const player = 0.5;
    const dists = [player];

    for (const { carIdx, gap } of cars ?? []) dists[carIdx] = player - (gap ?? 0) / LAP;

    for (const [carIdx, ahead] of Object.entries(at)) dists[Number(carIdx)] = (player + ahead + 1) % 1;

    for (let i = 0; i < dists.length; i++) dists[i] ??= -1;

    diffFasterClass(
      slice,
      { SessionTime: t, CarIdxLapDistPct: dists } as unknown as TelemetryData,
      {
        playerCarIdx: PLAYER,
        fasterBehind:
          cars?.map(({ carIdx, gap, trend = "closing", leaderCrawling = false }) => ({
            carIdx,
            side: "behind",
            gapSeconds: gap,
            trend,
            approachId: carIdx,
            leaderCrawling,
          })) ?? null,
        playerLapTime: LAP,
        slowRunning: false,
        finished: false,
        playerOnPitRoad: false,
        getNoticeSeconds: () => noticeSeconds,
        ...context,
      },
      ({ data: { carIdx, call, seconds, followers } }) =>
        void calls.push([carIdx, call, seconds, ...followers.map((car) => `+${car.carIdx}`)].join(" ")),
    );
  }

  /** One car closing from `from` to `to` seconds at `rate` s/s, from time `t`; returns the time it ended. */
  function close(t: number, from: number, to: number, rate = 0.5, carIdx = 1): number {
    let time = t;

    for (let gap = from; gap >= to; gap -= rate * 0.1, time += 0.1) tick(time, [{ carIdx, gap }]);

    return time;
  }

  return { slice, tick, close, calls };
}

describe("diffFasterClass (issue #1119)", () => {
  it("calls a closing car once at the window and once at three seconds", () => {
    const { close, calls } = driver();

    close(0, 20, 0.2);
    expect(calls).toEqual(["1 notice 10", "1 followUp 3"]);
  });

  it("calls at the driver's own window", () => {
    const { close, calls } = driver(25);

    close(0, 29, 20);
    expect(calls).toEqual(["1 notice 25"]);
  });

  it.each(["steady", "opening", null] as const)("says nothing about a car whose trend is %s", (trend) => {
    const { tick, calls } = driver();

    for (let t = 0; t < 60; t++) tick(t, [{ carIdx: 1, gap: 8, trend: trend as RoadCar["trend"] }]);

    expect(calls).toEqual([]);
  });

  it("names the gap a car has when it is first met inside the window", () => {
    const { tick, calls } = driver();

    tick(0, [{ carIdx: 1, gap: 6.4, trend: null }]);
    tick(1, [{ carIdx: 1, gap: 5.6 }]);
    expect(calls).toEqual(["1 notice 6"]);
  });

  it("announces no car first met nearer than the smallest number", () => {
    const { close, tick, calls } = driver();

    tick(0, [{ carIdx: 1, gap: 3.4 }]);
    close(0, 3.4, 0.2);
    expect(calls).toEqual([]);
    tick(100, [{ carIdx: 2, gap: 3.5 }]);
    expect(calls).toEqual(["2 notice 4"]);
  });

  it("does not follow up a car that stopped closing, nor one that is past three seconds when it closes again", () => {
    const { tick, calls } = driver();

    tick(0, [{ carIdx: 1, gap: 10 }]);
    tick(20, [{ carIdx: 1, gap: 2.9, trend: "steady" }]);
    tick(30, [{ carIdx: 1, gap: 2.3 }]);
    expect(calls).toEqual(["1 notice 10"]);
  });

  it("does not announce a car that has dropped out of the window again", () => {
    const { tick, calls } = driver();

    tick(0, [{ carIdx: 1, gap: 9.8, trend: null }]);
    tick(1, [{ carIdx: 1, gap: 14 }]);
    expect(calls).toEqual([]);
    tick(20, [{ carIdx: 1, gap: 9 }]);
    expect(calls).toEqual(["1 notice 9"]);
  });

  it("skips the follow-up right after the notice", () => {
    const { tick, calls } = driver();

    tick(0, [{ carIdx: 1, gap: 4.2 }]);
    tick(1, [{ carIdx: 1, gap: 3 }]);
    tick(1.5, [{ carIdx: 1, gap: 2.4 }]);
    tick(9, [{ carIdx: 1, gap: 2 }]);
    expect(calls).toEqual(["1 notice 4"]);
  });

  describe("arming again", () => {
    it("does not repeat for a car hovering around the window", () => {
      const { tick, calls } = driver();

      for (let t = 0; t < 600; t++) tick(t, [{ carIdx: 1, gap: 10 + 3 * Math.sin(t / 10) }]);

      expect(calls).toEqual(["1 notice 10"]);
    });

    it("does not repeat for a car that dropped far back for less than a lap", () => {
      const { tick, calls } = driver();

      tick(0, [{ carIdx: 1, gap: 9 }]);

      for (let t = 1; t < LAP; t++) tick(t, [{ carIdx: 1, gap: 25 }]);

      tick(LAP, [{ carIdx: 1, gap: 9 }]);
      expect(calls).toEqual(["1 notice 9"]);
    });

    it("repeats for a car that stayed outside the window for a full lap", () => {
      const { tick, calls } = driver();

      tick(0, [{ carIdx: 1, gap: 9 }]);

      for (let t = 1; t <= LAP + 1; t++) tick(t, []);

      tick(LAP + 2, [{ carIdx: 1, gap: 9 }]);
      expect(calls).toEqual(["1 notice 9", "1 notice 9"]);
    });

    it("repeats for a car whose first tick after a full lap is inside the window again", () => {
      const { tick, calls } = driver();

      tick(0, [{ carIdx: 1, gap: 9 }]);

      for (let t = 1; t <= LAP; t++) tick(t, [{ carIdx: 1, gap: 25 }]);

      tick(LAP + 1, [{ carIdx: 1, gap: 9 }]);
      expect(calls).toEqual(["1 notice 9", "1 notice 9"]);
    });

    it("repeats for a car that has passed, when it comes round again", () => {
      const { close, tick, calls } = driver();
      const t = close(0, 10, 0.1);

      tick(t, [], { at: { 1: 0.001 } });
      tick(t + 5, [], { at: { 1: 0.05 } });
      close(t + 40, 12, 9);
      expect(calls).toEqual(["1 notice 10", "1 followUp 3", "1 notice 10"]);
    });

    it("counts a pass while the player is in the pits, and one on the very same spot", () => {
      const { tick, calls } = driver();

      tick(0, [{ carIdx: 1, gap: 8 }]);
      tick(1, null, { at: { 1: 0 } });
      tick(30, [{ carIdx: 1, gap: 7 }]);
      expect(calls).toEqual(["1 notice 8", "1 notice 7"]);
    });

    it("does not take a car that dropped back round the lap for one that passed", () => {
      const { tick, calls } = driver();

      tick(0, [{ carIdx: 1, gap: 8 }]);
      tick(20, [], { at: { 1: 0.5 } });
      tick(40, [], { at: { 1: 0.2 } });
      tick(60, [{ carIdx: 1, gap: 8 }]);
      expect(calls).toEqual(["1 notice 8"]);
    });
  });

  describe("several cars", () => {
    it("calls a group once, naming the cars behind the first", () => {
      const { tick, calls } = driver();

      for (let g = 12; g > 0.5; g -= 0.1) {
        tick((12 - g) * 2, [
          { carIdx: 1, gap: g },
          { carIdx: 2, gap: g + 1.5 },
          { carIdx: 3, gap: g + 2.9 },
        ]);
      }

      expect(calls).toEqual(["1 notice 10 +2 +3", "1 followUp 3"]);
    });

    it("calls a long train once, until the last of it has passed", () => {
      const { tick, calls } = driver();
      const spacing = 2.4;

      // Closing a second in two; a car that has passed is just ahead.
      for (let lead = 12; lead > -11; lead -= 0.1) {
        const gaps = [0, 1, 2, 3, 4].map((i) => lead + i * spacing);

        tick(
          (12 - lead) * 2,
          gaps.flatMap((gap, i) => (gap > 0 ? [{ carIdx: i + 1, gap }] : [])),
          { at: Object.fromEntries(gaps.flatMap((gap, i) => (gap > 0 ? [] : [[i + 1, -gap / LAP]]))) },
        );
      }

      expect(calls).toEqual(["1 notice 10 +2 +3 +4 +5", "1 followUp 3"]);
    });

    it("leaves a car that is not closing out of the group, and ends it at a longer gap", () => {
      const { tick, calls } = driver();

      tick(0, [
        { carIdx: 1, gap: 10 },
        { carIdx: 2, gap: 11, trend: "steady" },
        { carIdx: 3, gap: 12.5 },
        { carIdx: 4, gap: 16 },
      ]);
      expect(calls).toEqual(["1 notice 10 +3"]);
    });

    it("does not call the rest of an announced group when its first car is gone", () => {
      const { tick, calls } = driver();

      tick(0, [
        { carIdx: 1, gap: 10 },
        { carIdx: 2, gap: 12 },
      ]);
      tick(5, [{ carIdx: 2, gap: 9 }]);
      tick(17, [{ carIdx: 2, gap: 3 }]);
      expect(calls).toEqual(["1 notice 10 +2", "2 followUp 3"]);
    });

    it("calls a car that follows further back", () => {
      const { tick, calls } = driver();

      for (let g = 12; g > 4; g -= 0.1) {
        tick((12 - g) * 2, [
          { carIdx: 1, gap: g },
          { carIdx: 2, gap: g + 4 },
        ]);
      }

      expect(calls).toEqual(["1 notice 10", "2 notice 10"]);
    });

    it("calls a car it held back once the one ahead of it is gone", () => {
      const { tick, calls } = driver();

      tick(0, [
        { carIdx: 1, gap: 8 },
        { carIdx: 2, gap: 9.5, trend: "steady" },
      ]);
      tick(2, [
        { carIdx: 1, gap: 7 },
        { carIdx: 2, gap: 8.5 },
      ]);
      expect(calls).toEqual(["1 notice 8"]);
      tick(5, [{ carIdx: 2, gap: 7 }]);
      expect(calls).toEqual(["1 notice 8", "2 notice 7"]);
    });

    it("leaves four seconds between the calls about two cars, and names the gap the second then has", () => {
      const { tick, calls } = driver();

      tick(0, [{ carIdx: 1, gap: 10 }]);
      tick(14, [
        { carIdx: 1, gap: 3 },
        { carIdx: 2, gap: 10 },
      ]);
      tick(17.9, [{ carIdx: 2, gap: 8.1 }]);
      expect(calls).toEqual(["1 notice 10", "1 followUp 3"]);
      tick(18, [{ carIdx: 2, gap: 8 }]);
      expect(calls).toEqual(["1 notice 10", "1 followUp 3", "2 notice 8"]);
    });

    it("does not call a group again when two of its cars swap places", () => {
      const { tick, calls } = driver();

      // The second joins once the first has been called.
      tick(0, [{ carIdx: 1, gap: 10 }]);

      for (let g = 9.9; g > 0.5; g -= 0.1) {
        const swapped = g < 7;

        tick((12 - g) * 4, [
          { carIdx: swapped ? 2 : 1, gap: g },
          { carIdx: swapped ? 1 : 2, gap: g + 1 },
        ]);
      }

      expect(calls).toEqual(["1 notice 10", "2 followUp 3"]);
    });

    it("keeps holding a car back while the called one is unmeasured for a moment", () => {
      const { tick, calls } = driver();
      const behind = { carIdx: 2, gap: 8 };

      tick(0, [{ carIdx: 1, gap: 6.5 }]);
      tick(5, [{ carIdx: 1, gap: 6.5 }, behind]);
      tick(5.1, [behind]);
      tick(5.2, [{ carIdx: 1, gap: 6.5 }, behind]);
      expect(calls).toEqual(["1 notice 7"]);
    });

    it("lets the second call about a near car go before the first about a farther one", () => {
      const { tick, calls } = driver();

      tick(0, [{ carIdx: 1, gap: 10 }]);

      // Closing a second in three: the near car is at three seconds a second and a half after the far one is at ten.
      for (let t = 0; t < 12; t += 0.1) {
        tick(20 + t, [
          { carIdx: 1, gap: Math.max(0.1, 4.5 - t / 3) },
          { carIdx: 2, gap: 11 - t / 3 },
        ]);
      }

      expect(calls).toEqual(["1 notice 10", "1 followUp 3", "2 notice 8"]);
    });

    it("does not hold a car back for one that was never called", () => {
      const { tick, calls } = driver();

      tick(0, [
        { carIdx: 1, gap: 7, trend: "steady" },
        { carIdx: 2, gap: 8 },
      ]);
      expect(calls).toEqual(["2 notice 8"]);
    });
  });

  it("waits for a lap of racing after slow running, then calls a car still coming", () => {
    const { tick, calls } = driver();

    tick(0, [{ carIdx: 1, gap: 8 }], { slowRunning: true });
    tick(1, [{ carIdx: 1, gap: 7 }]);
    tick(LAP, [{ carIdx: 1, gap: 7 }]);
    expect(calls).toEqual([]);
    tick(LAP + 2, [{ carIdx: 1, gap: 7 }]);
    expect(calls).toEqual(["1 notice 7"]);
  });

  it("counts the lap from the first tick back when the slow running ended unseen", () => {
    const { tick, calls } = driver();

    tick(0, [], { slowRunning: true });
    tick(50, [{ carIdx: 1, gap: 7 }]);
    tick(50 + LAP, [{ carIdx: 1, gap: 7 }]);
    expect(calls).toEqual([]);
    tick(51 + LAP, [{ carIdx: 1, gap: 7 }]);
    expect(calls).toEqual(["1 notice 7"]);
  });

  it("calls a car again when the player comes back from the garage, not from a replay glance", () => {
    const { slice, tick, calls } = driver();

    tick(0, [{ carIdx: 1, gap: 8 }]);
    slice.backFromReplay = true;
    tick(10, [{ carIdx: 1, gap: 7 }]);
    tick(20, [{ carIdx: 1, gap: 7 }], { playerOnPitRoad: true });
    expect(calls).toEqual(["1 notice 8"]);
    slice.backFromReplay = true;
    tick(30, null, { playerOnPitRoad: true });
    tick(40, [{ carIdx: 1, gap: 6 }]);
    expect(calls).toEqual(["1 notice 8", "1 notice 6"]);
  });

  it("stays silent after slow running while the lap of the player's class is unknown", () => {
    const { tick, calls } = driver();

    tick(0, [{ carIdx: 1, gap: 8 }], { slowRunning: true, playerLapTime: null });
    tick(1000, [{ carIdx: 1, gap: 7 }], { playerLapTime: null });
    expect(calls).toEqual([]);
  });

  it("is silent once the player has finished", () => {
    const { tick, calls } = driver();

    tick(0, [{ carIdx: 1, gap: 8 }], { finished: true });
    expect(calls).toEqual([]);
  });

  it("starts afresh when the session clock runs backwards", () => {
    const { tick, calls } = driver();

    tick(500, [{ carIdx: 1, gap: 8 }]);
    tick(3, [{ carIdx: 1, gap: 7 }]);
    expect(calls).toEqual(["1 notice 8", "1 notice 7"]);
  });

  it("says nothing to a player standing still or crawling", () => {
    const { tick, calls } = driver();

    tick(0, [{ carIdx: 1, gap: 8, leaderCrawling: true }]);
    expect(calls).toEqual([]);
  });

  it("does nothing on a tick without a usable session time or lap positions", () => {
    const { tick, calls } = driver();

    tick(Number.NaN, [{ carIdx: 1, gap: 8 }]);
    expect(calls).toEqual([]);
    expect(() => tick(1, [{ carIdx: 1, gap: 8 }], { at: { 1: Number.NaN } })).not.toThrow();
  });
});
