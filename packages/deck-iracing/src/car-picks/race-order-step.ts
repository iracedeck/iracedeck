/**
 * The camera's step through the race order (#1448, #714): which car is so many
 * places on from the one on camera. The one answer for the switch that goes
 * there and for the neighbours a dial shows.
 */
import { type CarWalkDirection, computeRacePositionTarget } from "@iracedeck/race-model";
import { areCarArraysOnScreen, type ReplayMoment } from "@iracedeck/replay-engine";

import { carNumberRawAtPosition, resolveRaceOrder } from "./race-order.js";

/** What the sim says at one moment, and the race order the plugin ranks for it. */
export interface RaceOrderReading {
  readonly moment: ReplayMoment;
  readonly racePositions: readonly number[] | null;
}

/**
 * The race order of what is on screen, by car index. `null` in a replay
 * scrubbed back inside a live session, where the order is the live field's.
 * While the replay is moving it says nothing of where it will land, which is
 * the caller's to rule out.
 */
export function raceOrderOnScreen({ moment, racePositions }: RaceOrderReading): readonly number[] | null {
  return areCarArraysOnScreen(moment) ? resolveRaceOrder(racePositions, moment.telemetry?.CarIdxPosition) : null;
}

/** The place `steps` on from the car on camera, or `null` where there is no other to go to. */
export function racePositionStep(
  order: readonly number[] | null,
  { moment }: RaceOrderReading,
  direction: CarWalkDirection,
  steps = 1,
): number | null {
  // As the sim gives it: a camera on no car enters the order at its end.
  const carIdx = moment.telemetry?.CamCarIdx;

  return (
    computeRacePositionTarget(typeof carIdx === "number" ? carIdx : undefined, order, direction, steps)
      ?.targetPosition ?? null
  );
}

/** The car a step through the race order lands on. */
export interface RaceOrderTarget {
  readonly carNumberRaw: number;
  readonly position: number;
}

export function raceOrderTarget(
  reading: RaceOrderReading,
  direction: CarWalkDirection,
  steps: number,
): RaceOrderTarget | null {
  const order = raceOrderOnScreen(reading);
  const position = racePositionStep(order, reading, direction, steps);
  const carNumberRaw =
    order === null || position === null ? null : carNumberRawAtPosition(order, reading.moment.sessionInfo, position);

  return position === null || carNumberRaw === null ? null : { carNumberRaw, position };
}
