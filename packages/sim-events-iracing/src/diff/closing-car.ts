/**
 * A car about to be beside the player in a race (issue #1199, epic #1973):
 * publishes `closingCar.entered` for the nearest car on each side once it is
 * within two seconds on the road, with what the driver list says about its
 * driver. Any lap, and any class: the payload says whether it is the player's
 * own and whether the gap is closing. Spec:
 * `2026-09-21-issue-1199-closing-car-safety-rating.md`.
 *
 * **It measures nothing.** Which car is nearest, how far it is and its approach
 * come from `stepRoadCars` in the same tick. What is kept is only whether the
 * gap has held: a bad frame can read a car 2.4 s away as 0.9 s, so the car must
 * have been close for {@link GAP_STABLE_TICKS_FOR_CALLOUTS} ticks without a
 * jump, as the gap calls ask for a time (`stepGapStability`).
 *
 * **It offers, it does not decide.** Whether a line was spoken is the audio
 * layer's to know, so the same car is offered again every
 * {@link CLOSING_CAR_REOFFER_S} while it stays close, and the audio layer drops
 * the offers of an approach it has introduced. A line lost to an incident or a
 * switched-off callout therefore gets another chance.
 */
import type { SimEventName } from "@iracedeck/event-bus";
import type { DriverRating, TelemetryData } from "@iracedeck/iracing-sdk";
import type { RaceMoment } from "@iracedeck/race-model";
import { GAP_GLITCH_JUMP_S } from "@iracedeck/race-model";

import type { ClosingCarSide, ClosingCarState, RoadCar, RoadCars } from "../state.js";
import { GAP_STABLE_TICKS_FOR_CALLOUTS } from "./gaps.js";
import type { EmitFn } from "./types.js";

/** The events {@link diffClosingCar} emits (issue #1499): its emitter's type, and its row in `TICK_ORDER`. */
export const CLOSING_CAR_EVENTS = ["closingCar.entered"] as const satisfies readonly SimEventName[];

/** How near (s) on the road a car is when it is published. Niklas's value. */
export const CLOSING_CAR_TRIGGER_S = 2;

/** How often (s) a car that stays that near is published again. */
export const CLOSING_CAR_REOFFER_S = 5;

export type ClosingCarContext = {
  /** This tick's cars around the player (`stepRoadCars`); null = none measured. */
  roadCars: RoadCars | null;
  /**
   * The player is racing on the racing surface: a race under green, past its
   * first lap and the lap after a restart, and not yet finished. In those laps
   * the whole field is nose to tail.
   */
  racing: boolean;
  /** Each driver's ratings (`resolveDriverRatings`). */
  ratings: ReadonlyMap<number, DriverRating>;
};

/** The facts about the moment a closing car is called by: {@link ClosingCarContext.racing}. */
export function isRacingForClosingCar(
  moment: Pick<RaceMoment, "greenRunning" | "finished" | "startOrRestartLap" | "playerOnRacingSurface">,
): boolean {
  return (
    moment.greenRunning &&
    !moment.finished &&
    moment.startOrRestartLap === false &&
    moment.playerOnRacingSurface === true
  );
}

/** Publishes the cars about to be beside the player. The car ahead goes first: it is the one being looked at. */
export function diffClosingCar(
  slice: ClosingCarState,
  telemetry: TelemetryData,
  { roadCars, racing, ratings }: ClosingCarContext,
  emit: EmitFn<(typeof CLOSING_CAR_EVENTS)[number]>,
): void {
  const now = telemetry.SessionTime;

  if (typeof now !== "number" || !Number.isFinite(now)) return;

  for (const side of ["ahead", "behind"] as const) {
    const car = racing ? (roadCars?.[side] ?? null) : null;

    if (!isOfferDue(slice[side], car, now)) continue;

    slice[side].offeredAt = now;
    emit({
      event: "closingCar.entered",
      data: {
        side,
        carIdx: car.carIdx,
        approachId: car.approachId,
        isOwnClass: car.isOwnClass,
        isClosing: car.trend === "closing",
        driver: ratings.get(car.carIdx) ?? null,
        gapSeconds: car.gapSeconds,
      },
    });
  }
}

/** Follows one side's nearest car by a tick and says whether it is to be published now. */
function isOfferDue(side: ClosingCarSide, car: RoadCar | null, now: number): car is RoadCar & { gapSeconds: number } {
  if (car === null || car.approachId !== side.approachId) side.offeredAt = null;

  const gapSeconds = car?.gapSeconds ?? null;
  const isSteady =
    car !== null &&
    car.approachId === side.approachId &&
    gapSeconds !== null &&
    side.gapSeconds !== null &&
    Math.abs(gapSeconds - side.gapSeconds) <= GAP_GLITCH_JUMP_S;
  const isClose = car !== null && gapSeconds !== null && gapSeconds <= CLOSING_CAR_TRIGGER_S && !car.leaderCrawling;

  side.approachId = car?.approachId ?? null;
  side.gapSeconds = gapSeconds;
  side.closeTicks = isClose ? (isSteady ? side.closeTicks : 0) + 1 : 0;

  if (side.closeTicks < GAP_STABLE_TICKS_FOR_CALLOUTS) return false;

  // The clock runs backwards when the session is restarted.
  return side.offeredAt === null || now < side.offeredAt || now - side.offeredAt >= CLOSING_CAR_REOFFER_S;
}
