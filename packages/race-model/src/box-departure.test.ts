import { describe, expect, it } from "vitest";

import {
  type BoxDepartureInput,
  type BoxDepartureState,
  createBoxDepartureState,
  PIT_CRAWL_SPEED_MPS,
  stepBoxDeparture,
} from "./box-departure.js";

const IN_BOX: BoxDepartureInput = {
  isDriving: true,
  isOnPitRoad: true,
  isInBox: true,
  isLimiterOn: false,
  speed: 0,
};
/** Out of the box on pit road, limiter off, still rolling. */
const CRAWLING: BoxDepartureInput = { ...IN_BOX, isInBox: false, speed: 1 };
const GOING: BoxDepartureInput = { ...CRAWLING, speed: PIT_CRAWL_SPEED_MPS };

/** Every reading's answer, from a fresh state unless one is given. */
const run = (readings: BoxDepartureInput[], state: BoxDepartureState = createBoxDepartureState()): boolean[] =>
  readings.map((reading) => stepBoxDeparture(state, reading));

describe("stepBoxDeparture (#1993)", () => {
  it("answers once, when the car is up to speed after a slow pull-away", () => {
    expect(run([IN_BOX, CRAWLING, CRAWLING, GOING, GOING])).toEqual([false, false, false, true, false]);
  });

  it("answers at once when the first reading out of the box is up to speed, as at a slow reading rate", () => {
    expect(run([IN_BOX, GOING, GOING])).toEqual([false, true, false]);
  });

  it("holds just below the crawl speed", () => {
    expect(run([IN_BOX, { ...GOING, speed: PIT_CRAWL_SPEED_MPS - 0.01 }, GOING])).toEqual([false, false, true]);
  });

  it.each<[string, BoxDepartureInput]>([
    ["the car left pit road", { ...CRAWLING, isOnPitRoad: false }],
    ["the driver left the car", { ...CRAWLING, isDriving: false }],
  ])("forgets the departure once %s", (_, ending) => {
    expect(run([IN_BOX, CRAWLING, ending, CRAWLING, GOING])).toEqual([false, false, false, false, false]);
  });

  it("stays silent when the limiter is on by the time the car gets going", () => {
    const on = { isLimiterOn: true };

    expect(run([IN_BOX, CRAWLING, { ...CRAWLING, ...on }, { ...GOING, ...on }, GOING])).not.toContain(true);
  });

  it("answers when the limiter was switched on and off again at a crawl", () => {
    expect(run([IN_BOX, { ...CRAWLING, isLimiterOn: true }, CRAWLING, GOING])).toEqual([false, false, false, true]);
  });

  it("starts over when the car is in a box again: silent there, one answer after it", () => {
    expect(run([IN_BOX, CRAWLING, { ...IN_BOX, speed: 6 }, CRAWLING, GOING])).toEqual([
      false,
      false,
      false,
      false,
      true,
    ]);
  });

  it("never answers for a car that leaves with the limiter on", () => {
    const on = { isLimiterOn: true };

    expect(run([{ ...IN_BOX, ...on }, { ...CRAWLING, ...on }, { ...GOING, ...on }, GOING])).not.toContain(true);
  });

  it("never answers for a car it has not seen in a box", () => {
    expect(run([CRAWLING, GOING])).toEqual([false, false]);
  });

  it("answers for each departure", () => {
    expect(run([IN_BOX, CRAWLING, GOING, IN_BOX, CRAWLING, GOING]).filter(Boolean)).toHaveLength(2);
  });
});
