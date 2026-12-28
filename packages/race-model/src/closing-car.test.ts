import { describe, expect, it } from "vitest";

import { createClosingCarState } from "./closing-car-state.js";
import { CLOSING_CAR_REOFFER_S, type ClosingCarInput, type ClosingCarOffer, stepClosingCar } from "./closing-car.js";
import type { RoadCar } from "./road-cars-state.js";

const TICK = 1 / 60;
/** The first reading, and the ten steps after it that make up the hold. */
const STABLE = 11;
const RACING: ClosingCarInput["moment"] = {
  greenRunning: true,
  finished: false,
  startOrRestartLap: false,
  playerOnRacingSurface: true,
};

type CarInput = Partial<RoadCar> & { carIdx: number; gapSeconds: number | null };
type Field = { ahead?: CarInput; behind?: CarInput; moment?: Partial<ClosingCarInput["moment"]> };

/** Steps over scripted neighbours and collects what is offered. */
function driver(step = TICK) {
  const slice = createClosingCarState();
  const offers: ClosingCarOffer[] = [];
  let time = 100;

  const carOf = (side: RoadCar["side"], input: CarInput | undefined): RoadCar | null =>
    input
      ? {
          side,
          trend: null,
          approachId: input.carIdx,
          isOwnClass: true,
          classPace: "same",
          leaderCrawling: false,
          ...input,
        }
      : null;

  /** `readings` readings of the same field; returns the cars offered in them, as "<side> <carIdx>". */
  function run(readings: number, { ahead, behind, moment }: Field): string[] {
    const from = offers.length;

    for (let i = 0; i < readings; i++, time += step) {
      offers.push(
        ...stepClosingCar(slice, {
          sessionTime: time,
          roadCars: { ahead: carOf("ahead", ahead), behind: carOf("behind", behind), fasterBehind: [] },
          moment: { ...RACING, ...moment },
        }),
      );
    }

    return offers.slice(from).map((offer) => `${offer.side} ${offer.carIdx}`);
  }

  return { run, setTime: (t: number) => void (time = t) };
}

describe("stepClosingCar (issue #1199)", () => {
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
    expect(run(5, near)).toEqual(["behind 7"]);
  });

  it("publishes a gap hovering around four seconds no more often than that", () => {
    const { run } = driver();
    const offers: string[] = [];

    for (let i = 0; i < 20; i++) {
      offers.push(...run(15, { behind: { carIdx: 7, gapSeconds: 3.95 } }));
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
    expect(run(60, { ahead: { carIdx: 7, gapSeconds: 1 }, moment: { greenRunning: false } })).toEqual([]);
    expect(run(STABLE, { ahead: { carIdx: 7, gapSeconds: 1 } })).toEqual(["ahead 7"]);
  });

  it("goes on after the session clock ran backwards", () => {
    const { run, setTime } = driver();

    run(STABLE, { behind: { carIdx: 7, gapSeconds: 1 } });
    setTime(3);
    expect(run(STABLE, { behind: { carIdx: 7, gapSeconds: 1 } })).toEqual(["behind 7"]);
  });

  it("offers a car on the second reading of a sim that reads five times a second, and nothing for one bad reading", () => {
    const { run } = driver(0.2);

    expect(run(1, { behind: { carIdx: 7, gapSeconds: 1.9 } })).toEqual([]);
    expect(run(1, { behind: { carIdx: 7, gapSeconds: 1.8 } })).toEqual(["behind 7"]);

    run(5, { ahead: { carIdx: 8, gapSeconds: 2.6 } });
    expect(run(1, { ahead: { carIdx: 8, gapSeconds: 2.9 } })).toEqual([]);
    expect(run(5, { ahead: { carIdx: 8, gapSeconds: 2.6 } })).toEqual([]);
  });

  it.each([
    { greenRunning: false },
    { finished: true },
    { startOrRestartLap: true },
    { startOrRestartLap: null },
    { playerOnRacingSurface: false },
    { playerOnRacingSurface: null },
  ])("offers nothing with %o", (moment) => {
    expect(driver().run(60, { ahead: { carIdx: 7, gapSeconds: 1 }, moment })).toEqual([]);
  });
});
