import type { SimEventMap } from "@iracedeck/event-bus";
import type { DriverRating, TelemetryData } from "@iracedeck/iracing-sdk";
import type { RoadCar } from "@iracedeck/race-model";
import { describe, expect, it } from "vitest";

import { createClosingCarState } from "../state.js";
import { CLOSING_CAR_REOFFER_S, diffClosingCar, isRacingForClosingCar } from "./closing-car.js";
import { GAP_STABLE_TICKS_FOR_CALLOUTS } from "./gaps.js";

const TICK = 1 / 60;
const STABLE = GAP_STABLE_TICKS_FOR_CALLOUTS;
const RATING: DriverRating = { licenseClass: "b", safetyRatingHundredths: 291, irating: 1853 };

type CarInput = Partial<RoadCar> & { carIdx: number; gapSeconds: number | null };
type Field = { ahead?: CarInput; behind?: CarInput; racing?: boolean };

/** Drives the diff on scripted neighbours and collects what it publishes. */
function driver() {
  const slice = createClosingCarState();
  const offers: SimEventMap["closingCar.entered"]["data"][] = [];
  let time = 100;

  const carOf = (side: RoadCar["side"], input: CarInput | undefined): RoadCar | null =>
    input ? { side, trend: null, approachId: input.carIdx, isOwnClass: true, leaderCrawling: false, ...input } : null;

  /** `ticks` ticks of the same field; returns the cars published in them, as "<side> <carIdx>". */
  function run(ticks: number, { ahead, behind, racing = true }: Field): string[] {
    const from = offers.length;

    for (let i = 0; i < ticks; i++, time += TICK) {
      diffClosingCar(
        slice,
        { SessionTime: time } as TelemetryData,
        {
          roadCars: { ahead: carOf("ahead", ahead), behind: carOf("behind", behind), fasterBehind: [] },
          racing,
          ratings: new Map([[7, RATING]]),
        },
        ({ data }) => void offers.push(data),
      );
    }

    return offers.slice(from).map((offer) => `${offer.side} ${offer.carIdx}`);
  }

  return { run, offers, slice, setTime: (t: number) => void (time = t) };
}

describe("diffClosingCar (issue #1199)", () => {
  it("publishes the car with its approach, its driver and its gap", () => {
    const { run, offers } = driver();

    run(STABLE, { behind: { carIdx: 7, gapSeconds: 1.9, approachId: 42 } });
    expect(offers).toEqual([
      {
        side: "behind",
        carIdx: 7,
        approachId: 42,
        isOwnClass: true,
        isClosing: false,
        driver: RATING,
        gapSeconds: 1.9,
      },
    ]);
  });

  it("says whether the car is of another class, and whether it is closing", () => {
    const { run, offers } = driver();

    run(STABLE, { ahead: { carIdx: 8, gapSeconds: 1, isOwnClass: false, trend: "closing" } });
    expect(offers).toMatchObject([{ carIdx: 8, isOwnClass: false, isClosing: true }]);
  });

  it("publishes a car without a rating, too", () => {
    const { run, offers } = driver();

    run(STABLE, { ahead: { carIdx: 8, gapSeconds: 1 } });
    expect(offers).toMatchObject([{ carIdx: 8, driver: null }]);
  });

  it("triggers at four seconds, not above", () => {
    const { run } = driver();

    expect(run(60, { behind: { carIdx: 7, gapSeconds: 4.01 } })).toEqual([]);
    expect(run(STABLE, { behind: { carIdx: 7, gapSeconds: 4 } })).toEqual(["behind 7"]);
  });

  it("waits until the gap has held, and starts over after a jump", () => {
    const { run } = driver();

    expect(run(STABLE - 1, { behind: { carIdx: 7, gapSeconds: 1.9 } })).toEqual([]);
    expect(run(STABLE - 1, { behind: { carIdx: 7, gapSeconds: 1.3 } })).toEqual([]);
    expect(run(1, { behind: { carIdx: 7, gapSeconds: 1.3 } })).toEqual(["behind 7"]);
  });

  it("publishes nothing for one bad frame", () => {
    const { run } = driver();

    run(30, { behind: { carIdx: 7, gapSeconds: 4.4 } });
    expect(run(1, { behind: { carIdx: 7, gapSeconds: 2.9 } })).toEqual([]);
    expect(run(30, { behind: { carIdx: 7, gapSeconds: 4.4 } })).toEqual([]);
  });

  it("publishes a car that stays close every five seconds", () => {
    const { run } = driver();
    const near = { behind: { carIdx: 7, gapSeconds: 1.5 } };

    expect(run(STABLE, near)).toHaveLength(1);
    expect(run(Math.floor(CLOSING_CAR_REOFFER_S / TICK) - 2, near)).toEqual([]);
    expect(run(4, near)).toEqual(["behind 7"]);
  });

  it("publishes a gap hovering around four seconds no more often than that", () => {
    const { run, offers } = driver();

    for (let i = 0; i < 20; i++) {
      run(15, { behind: { carIdx: 7, gapSeconds: 3.95 } });
      run(15, { behind: { carIdx: 7, gapSeconds: 4.05 } });
    }

    expect(offers).toHaveLength(2);
  });

  it("publishes the next car of a pack when it becomes the nearest, and a new approach at once", () => {
    const { run } = driver();

    expect(run(STABLE, { behind: { carIdx: 7, gapSeconds: 1 } })).toEqual(["behind 7"]);
    expect(run(STABLE, { behind: { carIdx: 8, gapSeconds: 1 } })).toEqual(["behind 8"]);
    expect(run(STABLE, { behind: { carIdx: 8, gapSeconds: 1, approachId: 80 } })).toEqual(["behind 8"]);
  });

  it("publishes the car ahead first when both are due", () => {
    const { run } = driver();

    expect(run(STABLE, { ahead: { carIdx: 8, gapSeconds: 1 }, behind: { carIdx: 7, gapSeconds: 1 } })).toEqual([
      "ahead 8",
      "behind 7",
    ]);
  });

  it("publishes nothing while the car in front of the two crawls, the gap is unknown, or nobody races", () => {
    const { run } = driver();

    expect(run(60, { ahead: { carIdx: 7, gapSeconds: 1, leaderCrawling: true } })).toEqual([]);
    expect(run(60, { ahead: { carIdx: 7, gapSeconds: null } })).toEqual([]);
    expect(run(60, { ahead: { carIdx: 7, gapSeconds: 1 }, racing: false })).toEqual([]);
    expect(run(STABLE, { ahead: { carIdx: 7, gapSeconds: 1 } })).toEqual(["ahead 7"]);
  });

  it("goes on after the session clock ran backwards, and ignores a tick without one", () => {
    const { run, setTime } = driver();

    run(STABLE, { behind: { carIdx: 7, gapSeconds: 1 } });
    setTime(3);
    expect(run(1, { behind: { carIdx: 7, gapSeconds: 1 } })).toEqual(["behind 7"]);
    setTime(Number.NaN);
    expect(run(20, { behind: { carIdx: 8, gapSeconds: 1 } })).toEqual([]);
  });
});

describe("isRacingForClosingCar (#2108)", () => {
  const RACING = { greenRunning: true, finished: false, startOrRestartLap: false, playerOnRacingSurface: true };

  it("holds in a race under green, on the racing surface", () => {
    expect(isRacingForClosingCar(RACING)).toBe(true);
  });

  it.each([
    { greenRunning: false },
    { finished: true },
    { startOrRestartLap: true },
    { startOrRestartLap: null },
    { playerOnRacingSurface: false },
    { playerOnRacingSurface: null },
  ])("does not with %o", (fact) => {
    expect(isRacingForClosingCar({ ...RACING, ...fact })).toBe(false);
  });
});
