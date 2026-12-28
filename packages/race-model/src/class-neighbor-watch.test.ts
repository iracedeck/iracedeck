import { describe, expect, it } from "vitest";

import {
  type ClassNeighborReading,
  createClassNeighborsState,
  isCarCrawling,
  markClassNeighborOffered,
  NEIGHBOR_LAP_OFFER_DELAY_SECONDS,
  NEIGHBOR_SETTLE_SECONDS,
  pauseClassNeighbors,
  stepClassNeighbors as readClassNeighbors,
} from "./class-neighbor-watch.js";

/** One reading whose moments are all offered. */
function stepClassNeighbors(...args: Parameters<typeof readClassNeighbors>) {
  const moments = readClassNeighbors(...args);

  for (const moment of moments) markClassNeighborOffered(args[0], moment);

  return moments;
}

/** The player laps in 100 s and starts at `from` laps. */
function race(rate: number, from = 3) {
  const state = createClassNeighborsState();

  /** Reads `ahead` and `behind` from second `t0` to `t1`, and answers what there was to say. */
  const read = (
    t0: number,
    t1: number,
    ahead: number | ClassNeighborReading | null,
    behind: number | ClassNeighborReading | null = null,
  ) => {
    const reading = (car: typeof ahead) => (typeof car === "number" ? { carIdx: car, isRacing: true } : car);
    const said = [];

    for (let i = Math.round(t0 * rate); i < Math.round(t1 * rate); i++) {
      const t = i / rate;

      for (const moment of stepClassNeighbors(
        state,
        { ahead: reading(ahead), behind: reading(behind) },
        from + t / 100,
        t,
      )) {
        said.push({ ...moment, t });
      }
    }

    return said;
  };

  return { state, read };
}

describe.each([60, 5])("the class neighbors read %i times a second", (rate) => {
  it("offers a new neighbor once it has held, the car ahead first", () => {
    const { read } = race(rate);
    const said = read(0, 60, 7, 8);

    expect(said.map(({ t: _t, ...moment }) => moment)).toEqual([
      { side: "ahead", carIdx: 7, reason: "new", lapsCompleted: 3 },
      { side: "behind", carIdx: 8, reason: "new", lapsCompleted: 3 },
    ]);
    expect(said[0].t).toBeCloseTo(NEIGHBOR_SETTLE_SECONDS, 1);
  });

  it("offers it again on every lap the player completes", () => {
    const { read } = race(rate);

    expect(read(0, 250, 7).map(({ reason, lapsCompleted }) => [reason, lapsCompleted])).toEqual([
      ["new", 3],
      ["lap", 4],
      ["lap", 5],
    ]);
  });

  it("offers a lap a few seconds after it is done, so the news of the lap itself comes first", () => {
    const { read } = race(rate);

    read(0, 90, 7);
    expect(read(90, 120, 7)[0].t).toBeCloseTo(100 + NEIGHBOR_LAP_OFFER_DELAY_SECONDS, 0);
  });

  it("knows which neighbors are racing now, and nobody during a break", () => {
    const { state, read } = race(rate);

    expect(state.racing).toBeNull();
    read(0, 1, 7, { carIdx: 8, isRacing: false });
    expect(state.racing).toEqual({ ahead: 7, behind: null });
    pauseClassNeighbors(state);
    expect(state.racing).toBeNull();
  });

  it("says nothing of a car that took the place for a moment, nor of the one it was taken from", () => {
    const { read } = race(rate);

    read(0, 20, 7);
    expect(read(20, 24, 9)).toEqual([]);
    expect(read(24, 60, 7)).toEqual([]);
  });

  it("offers a car that comes back after another had settled", () => {
    const { read } = race(rate);

    read(0, 20, 7);
    expect(read(20, 40, 9)).toHaveLength(1);
    expect(read(40, 60, 7)).toMatchObject([{ carIdx: 7, reason: "new" }]);
  });

  it("waits for a car that is not racing, and offers the lap done meanwhile once it has settled again", () => {
    const { read } = race(rate);

    expect(read(0, 30, { carIdx: 7, isRacing: false })).toEqual([]);
    expect(read(30, 34, 7)).toEqual([]);
    expect(read(34, 40, 7)).toMatchObject([{ reason: "new" }]);
    expect(read(40, 110, { carIdx: 7, isRacing: false })).toEqual([]);
    expect(read(110, 114, 7)).toEqual([]);
    expect(read(114, 150, 7)).toMatchObject([{ reason: "lap", lapsCompleted: 4 }]);
  });

  it("has a neighbor hold again after a break, and offers the lap done meanwhile without making it new", () => {
    const { state, read } = race(rate);

    read(0, 90, 7);
    pauseClassNeighbors(state);
    expect(read(120, 124, 7)).toEqual([]);
    expect(read(124, 190, 7)).toMatchObject([{ reason: "lap", lapsCompleted: 4 }]);
  });
});

describe("the clock", () => {
  it("adds no time while it stands still, and starts the wait again when it goes back", () => {
    const state = createClassNeighborsState();
    const read = (t: number) => stepClassNeighbors(state, { ahead: { carIdx: 7, isRacing: true }, behind: null }, 3, t);

    read(100);

    for (let i = 0; i < 1000; i++) expect(read(104)).toEqual([]);

    expect(read(10)).toEqual([]);
    expect(read(14)).toEqual([]);
    expect(read(15)).toHaveLength(1);
    expect(read(16)).toEqual([]);
    // The same car is new in a restarted session, whose laps count from the start.
    expect(read(0)).toEqual([]);
    expect(read(5)).toMatchObject([{ reason: "new" }]);
  });
});

describe("a race started again", () => {
  const read = (state: ReturnType<typeof createClassNeighborsState>, laps: number, from: number) => {
    const reasons = [];

    for (let t = from; t < from + 20; t++) {
      const cars = { ahead: { carIdx: 7, isRacing: true }, behind: null };

      reasons.push(...stepClassNeighbors(state, cars, laps, t).map((m) => m.reason));
    }

    return reasons;
  };

  // The caller pauses until the new race is under way, so the first reading comes after the break.
  it.each([
    ["the clock goes back", 100, 11],
    ["the clock runs on and the laps go back", 5000, 1],
  ])("makes the same car new when %s", (_name, from, laps) => {
    const state = createClassNeighborsState();

    expect(read(state, 11, 2000)).toEqual(["new"]);
    pauseClassNeighbors(state);
    expect(read(state, laps, from)).toEqual(["new"]);
  });
});

describe("isCarCrawling", () => {
  /** A car lapping a 5 km track at `mps`. */
  const trace = (mps: number) => Array.from({ length: 11 }, (_, t) => ({ progress: (t * mps) / 5000, time: t }));

  it("tells a car at speed from one that crawls or stands", () => {
    expect(isCarCrawling(trace(60), 600 / 5000, 10, 5000)).toBe(false);
    expect(isCarCrawling(trace(5), 50 / 5000, 10, 5000)).toBe(true);
    expect(isCarCrawling(trace(60), 600 / 5000, 200, 5000)).toBe(true);
  });

  it("is false when the speed can't be measured", () => {
    expect(isCarCrawling(undefined, 1, 10, 5000)).toBe(false);
    expect(isCarCrawling(trace(5), 50 / 5000, 10, null)).toBe(false);
  });
});

describe("a moment that was not offered", () => {
  it("is answered again until it is marked", () => {
    const state = createClassNeighborsState();
    const cars = { ahead: { carIdx: 7, isRacing: true }, behind: null };
    const moment = { side: "ahead", carIdx: 7, reason: "new", lapsCompleted: 3 };

    readClassNeighbors(state, cars, 3, 0);
    expect(readClassNeighbors(state, cars, 3, NEIGHBOR_SETTLE_SECONDS)).toEqual([moment]);

    const [again] = readClassNeighbors(state, cars, 3, NEIGHBOR_SETTLE_SECONDS + 1);

    expect(again).toEqual(moment);
    markClassNeighborOffered(state, again);
    expect(readClassNeighbors(state, cars, 3, NEIGHBOR_SETTLE_SECONDS + 2)).toEqual([]);
  });
});
