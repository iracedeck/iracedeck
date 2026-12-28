/**
 * A car about to be beside the player in a race (issue #1199, epic #1973):
 * `@iracedeck/race-model`'s `stepClosingCar` decides which cars are offered and
 * when (#2064); here each becomes a `closingCar.entered`, with what iRacing's
 * driver list says about its driver. Spec:
 * `2026-09-21-issue-1199-closing-car-safety-rating.md`.
 */
import type { SimEventName } from "@iracedeck/event-bus";
import type { DriverRating, TelemetryData } from "@iracedeck/iracing-sdk";
import { type ClosingCarInput, type ClosingCarState, stepClosingCar } from "@iracedeck/race-model";

import type { EmitFn } from "./types.js";

/** The events {@link diffClosingCar} emits (issue #1499): its emitter's type, and its row in `TICK_ORDER`. */
export const CLOSING_CAR_EVENTS = ["closingCar.entered"] as const satisfies readonly SimEventName[];

export type ClosingCarContext = Pick<ClosingCarInput, "roadCars" | "moment"> & {
  /** Each driver's ratings (`resolveDriverRatings`). */
  ratings: ReadonlyMap<number, DriverRating>;
};

/** Publishes the cars about to be beside the player. */
export function diffClosingCar(
  slice: ClosingCarState,
  telemetry: TelemetryData,
  { roadCars, moment, ratings }: ClosingCarContext,
  emit: EmitFn<(typeof CLOSING_CAR_EVENTS)[number]>,
): void {
  const sessionTime = telemetry.SessionTime;

  if (typeof sessionTime !== "number" || !Number.isFinite(sessionTime)) return;

  for (const car of stepClosingCar(slice, { sessionTime, roadCars, moment })) {
    emit({
      event: "closingCar.entered",
      data: {
        side: car.side,
        carIdx: car.carIdx,
        approachId: car.approachId,
        isOwnClass: car.isOwnClass,
        classPace: car.classPace,
        isClosing: car.trend === "closing",
        driver: ratings.get(car.carIdx) ?? null,
        gapSeconds: car.gapSeconds,
      },
    });
  }
}
