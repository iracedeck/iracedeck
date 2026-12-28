/**
 * The facts about the moment that decide whether a call may be made, worked out
 * once per tick and handed to every call as a value.
 *
 * It is a set, never one yes or no, because the calls differ on purpose: a
 * faster class is called in practice too, a closing car only in a race. A call
 * takes the facts it needs with `Pick<RaceMoment, ...>`.
 */
export type RaceMoment = {
  /** A race is running at racing speed: past the start, with no full-course caution. False outside a race. */
  greenRunning: boolean;
  /** The field is at pace speed: a race before its green, or a full-course caution in any session. */
  slowRunning: boolean;
  /**
   * The player is on the race's first lap, under a caution or on the lap after
   * one, when the field is nose to tail. `null` while how far they have driven
   * is unknown, so a call that needs the field spread out waits.
   */
  startOrRestartLap: boolean | null;
  /** The player's own finish, not the leader's: in a race they drive on to their own flag. */
  finished: boolean;
  /** The player's car is on the racing surface; `null` when the sim did not say. A car on pit road can be on neither. */
  playerOnRacingSurface: boolean | null;
  /** The player's car is on pit road, its stall included. */
  playerOnPitRoad: boolean;
};

/**
 * The player is racing on the racing surface: a race under green, past its
 * first lap and the lap after a restart, and not yet finished. In those laps
 * the whole field is nose to tail.
 */
export function isRacingSpreadOut(
  moment: Pick<RaceMoment, "greenRunning" | "finished" | "startOrRestartLap" | "playerOnRacingSurface">,
): boolean {
  return (
    moment.greenRunning &&
    !moment.finished &&
    moment.startOrRestartLap === false &&
    moment.playerOnRacingSurface === true
  );
}
