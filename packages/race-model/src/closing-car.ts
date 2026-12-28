/**
 * When a car about to be beside the player in a race is offered to the driver
 * (issue #1199, epic #1973): the nearest car on each side, once it is within
 * four seconds on the road. Any lap, and any class.
 *
 * **It measures nothing.** Which car is nearest, how far it is, its approach
 * and its class come from `stepRoadCars` in the same step. What is kept is
 * whether the car has been that near for {@link GAP_STABLE_SECONDS} without a
 * jump in its gap: a bad reading can show a car 2.4 s away as 0.9 s.
 *
 * **It offers, it does not decide.** Whether a line was spoken is the audio
 * layer's to know, so the same car is offered again every
 * {@link CLOSING_CAR_REOFFER_S} while it stays close, and the audio layer drops
 * the offers it has nothing to say about. A line lost to an incident or a
 * switched-off callout therefore gets another chance.
 */
import type { ClosingCarSide, ClosingCarState } from "./closing-car-state.js";
import { GAP_STABLE_SECONDS, resetGapStability, stepGapStability } from "./gap-stability.js";
import type { RaceMoment } from "./race-moment.js";
import type { RoadCar, RoadCars } from "./road-cars-state.js";

/** How near (s) on the road a car is when it is offered. Niklas's value (2 until #2164). */
export const CLOSING_CAR_TRIGGER_S = 4;

/** How often (s) a car that stays that near is offered again. */
export const CLOSING_CAR_REOFFER_S = 5;

/** A car to offer, its gap measured. */
export type ClosingCarOffer = RoadCar & { gapSeconds: number };

/** What one step is given. */
export type ClosingCarInput = {
  /** When the positions were read (session time, s). */
  readonly sessionTime: number;
  /** This step's cars around the player; null = none measured. */
  readonly roadCars: RoadCars | null;
  readonly moment: Pick<RaceMoment, "greenRunning" | "finished" | "startOrRestartLap" | "playerOnRacingSurface">;
};

/** The cars to offer on this step. The car ahead comes first: it is the one being looked at. */
export function stepClosingCar(
  slice: ClosingCarState,
  { sessionTime, roadCars, moment }: ClosingCarInput,
): ClosingCarOffer[] {
  const cars = isRacing(moment) ? roadCars : null;

  return (["ahead", "behind"] as const).flatMap((side) => {
    const car = cars?.[side] ?? null;

    return isOfferDue(slice[side], car, sessionTime) ? [car] : [];
  });
}

/**
 * Whether the player is racing on the racing surface: a race under green, past
 * its first lap and the lap after a restart, and not yet finished. In those
 * laps the whole field is nose to tail.
 */
function isRacing(moment: ClosingCarInput["moment"]): boolean {
  return (
    moment.greenRunning &&
    !moment.finished &&
    moment.startOrRestartLap === false &&
    moment.playerOnRacingSurface === true
  );
}

/** Follows one side's nearest car by a step and says whether it is to be offered now. */
function isOfferDue(side: ClosingCarSide, car: RoadCar | null, now: number): car is ClosingCarOffer {
  if (car === null || car.approachId !== side.approachId) {
    resetGapStability(side.gap);
    side.nearSince = null;
    side.offeredAt = null;
  }

  side.approachId = car?.approachId ?? null;

  const gapSeconds = car?.gapSeconds ?? null;
  const hasHeld = stepGapStability(side.gap, gapSeconds, now);
  const isNear = car !== null && gapSeconds !== null && gapSeconds <= CLOSING_CAR_TRIGGER_S && !car.leaderCrawling;

  // The clock runs backwards when the session is restarted.
  side.nearSince = isNear ? Math.min(side.nearSince ?? now, now) : null;

  if (!hasHeld || side.nearSince === null || now - side.nearSince < GAP_STABLE_SECONDS) return false;

  if (side.offeredAt !== null && now >= side.offeredAt && now - side.offeredAt < CLOSING_CAR_REOFFER_S) return false;

  side.offeredAt = now;

  return true;
}
