/** What iRacing's reading becomes of the offers `stepClosingCar` makes; when it makes them is tested there. */
import type { SimEventMap } from "@iracedeck/event-bus";
import type { DriverRating, TelemetryData } from "@iracedeck/iracing-sdk";
import { createClosingCarState, type RoadCar } from "@iracedeck/race-model";
import { describe, expect, it } from "vitest";

import { diffClosingCar } from "./closing-car.js";

const RATING: DriverRating = { licenseClass: "b", safetyRatingHundredths: 291, irating: 1853 };
const CAR: RoadCar = {
  carIdx: 7,
  side: "ahead",
  gapSeconds: 1.9,
  trend: null,
  approachId: 42,
  isOwnClass: true,
  classPace: "same",
  leaderCrawling: false,
};

/** What is published over half a second with `car` ahead. */
function publish(car: Partial<RoadCar>, timeOf = (tick: number): number => 100 + tick / 60) {
  const slice = createClosingCarState();
  const offers: SimEventMap["closingCar.entered"]["data"][] = [];

  for (let tick = 0; tick < 30; tick++) {
    diffClosingCar(
      slice,
      { SessionTime: timeOf(tick) } as TelemetryData,
      {
        roadCars: { ahead: { ...CAR, ...car }, behind: null, fasterBehind: [] },
        moment: { greenRunning: true, finished: false, startOrRestartLap: false, playerOnRacingSurface: true },
        ratings: new Map([[7, RATING]]),
      },
      ({ data }) => void offers.push(data),
    );
  }

  return offers;
}

describe("diffClosingCar (issue #1199)", () => {
  it("publishes the car with its approach, its class, its driver and its gap", () => {
    expect(publish({})).toEqual([
      {
        side: "ahead",
        carIdx: 7,
        approachId: 42,
        isOwnClass: true,
        classPace: "same",
        isClosing: false,
        driver: RATING,
        gapSeconds: 1.9,
      },
    ]);
  });

  it("says how the class compares (#2064), and whether the gap is closing", () => {
    expect(publish({ isOwnClass: false, classPace: "slower", trend: "closing" })).toMatchObject([
      { isOwnClass: false, classPace: "slower", isClosing: true },
    ]);
  });

  it("publishes a car without a rating, too", () => {
    expect(publish({ carIdx: 8 })).toMatchObject([{ carIdx: 8, driver: null }]);
  });

  it("publishes nothing without a session time", () => {
    expect(publish({}, () => Number.NaN)).toEqual([]);
  });
});
