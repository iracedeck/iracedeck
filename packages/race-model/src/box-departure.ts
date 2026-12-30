/**
 * When a car that left its pit box with the pit limiter off has got going
 * (#1993): the moment a reminder to switch it on is worth giving.
 *
 * A car pulls away from standstill, so on the reading it leaves the box it is
 * nearly always still at a crawl, where every pit road warning holds. The
 * departure is therefore remembered until the car is above
 * {@link PIT_CRAWL_SPEED_MPS}, and forgotten when there is nothing left to say:
 * the limiter came on, the car is off pit road, or it is in a box again (which
 * a box reading that blinks off for a moment also ends in).
 */

/** Below this speed (m/s) a car on pit road is rolling into or out of a box: 18 km/h. */
export const PIT_CRAWL_SPEED_MPS = 5;

/** What is remembered of the player's box between readings. */
export type BoxDepartureState = {
  /** The car was in its box at the last reading. */
  wasInBox: boolean;
  /** The car left its box with the limiter off and has not got going since. */
  isLimiterOwed: boolean;
};

/** Not seen in a box, so nothing to remind of. */
export function createBoxDepartureState(): BoxDepartureState {
  return { wasInBox: false, isLimiterOwed: false };
}

/** One reading of the player's car. */
export type BoxDepartureInput = {
  /** The driver is in the car and driving it live. */
  isDriving: boolean;
  isOnPitRoad: boolean;
  isInBox: boolean;
  isLimiterOn: boolean;
  /** m/s */
  speed: number;
};

/**
 * Follow the car out of its box. `true` on the one reading, per departure, on
 * which it has got going on pit road with the limiter never switched on.
 */
export function stepBoxDeparture(state: BoxDepartureState, input: BoxDepartureInput): boolean {
  const { isDriving, isOnPitRoad, isInBox, isLimiterOn, speed } = input;
  const isOwed = (state.wasInBox || state.isLimiterOwed) && isDriving && isOnPitRoad && !isInBox && !isLimiterOn;
  const hasGotGoing = isOwed && speed >= PIT_CRAWL_SPEED_MPS;

  state.wasInBox = isDriving && isInBox;
  state.isLimiterOwed = isOwed && !hasGotGoing;

  return hasGotGoing;
}
