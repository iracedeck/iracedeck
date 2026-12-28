/**
 * When the race leader has caught the pace car under a full-course caution
 * (#1170): the moment the field behind starts to bunch up and slow.
 *
 * It is a distance along the track, measured only while somebody can still be
 * caught: from the moment the pace car is seen coming out on track until the
 * field is picked up. The pace car merely being on track is no start, since at
 * some tracks it waits parked where it reads as on track all race.
 *
 * Two steps, so a caller reads no car while there is nothing to measure:
 * {@link stepLeaderCatchWindow} on every reading, and {@link readLeaderCatch}
 * on the readings where it answers `true`.
 */

/**
 * How close (m, along the track) the leader has to be to the pace car: the
 * largest gap at which a recorded leader began to brake for it, rounded up to
 * the next 25 m, so the call comes before the braking. They began at 142, 160
 * and 159 m in the cautions of `caution-leader-catch-20261228.json` (in
 * `sim-events-iracing`), whose test holds this number to them. A caught leader
 * settles about 20 m behind.
 */
export const LEADER_CATCH_DISTANCE_M = 175;

/** What is remembered of the leader's run up to the pace car. */
export type LeaderCatchState = {
  /**
   * `idle`: nothing to measure. `armed`: the pace car came out in this caution
   * and the leader has not caught it. `done`: caught, for the rest of the caution.
   */
  phase: "idle" | "armed" | "done";
};

/** No caution seen yet. */
export function createLeaderCatchState(): LeaderCatchState {
  return { phase: "idle" };
}

/** One reading of the caution and the pace car. */
export type LeaderCatchWindowInput = {
  /** A full-course caution is out. */
  isCautionOut: boolean;
  /** The caution is out and the pace car has not picked up the field yet. */
  isBeforePickup: boolean;
  /** What the pace car was seen to do at this reading; null = neither. */
  paceCarMove: "deployed" | "off" | null;
};

/**
 * Follow the caution, and say whether the leader is to be measured. A caution
 * that ends forgets everything, so each caution has a catch of its own; the
 * pickup and the pace car leaving end the wait, and only the pace car coming
 * out again starts another.
 */
export function stepLeaderCatchWindow(state: LeaderCatchState, input: LeaderCatchWindowInput): boolean {
  if (!input.isCautionOut) state.phase = "idle";
  else if (state.phase === "armed" && (!input.isBeforePickup || input.paceCarMove === "off")) state.phase = "idle";
  else if (state.phase === "idle" && input.isBeforePickup && input.paceCarMove === "deployed") state.phase = "armed";

  return state.phase === "armed";
}

/** Where the cars are, each as its place round the lap in `[0, 1)`; null = could not be read, or not on the circuit. */
export type LeaderCatchPositions = {
  paceCar: number | null;
  leader: number | null;
  player: number | null;
  /** The player is the race leader. */
  isPlayerLeader: boolean;
  /** The length of the lap (m); null = unknown. */
  trackLengthMeters: number | null;
};

/** The leader has caught the pace car. */
export type LeaderCatch = {
  /**
   * The player leads, or is between the leader and the pace car: nobody ahead
   * of them will slow. A car level with the leader is not, and neither is a
   * player whose place is unknown.
   */
  isPlayerAtFront: boolean;
};

/**
 * The catch, on the first armed reading within {@link LEADER_CATCH_DISTANCE_M};
 * `null` on every other. The reading the pace car comes out on counts too: it
 * may come out right in front of the leader. A reading without the pace car, the
 * leader or the track length decides nothing.
 */
export function readLeaderCatch(state: LeaderCatchState, positions: LeaderCatchPositions): LeaderCatch | null {
  const { paceCar, leader, player, isPlayerLeader, trackLengthMeters } = positions;

  if (state.phase !== "armed" || paceCar === null || leader === null) return null;

  if (trackLengthMeters === null || !(trackLengthMeters > 0)) return null;

  const leaderGap = forwardDistanceMeters(leader, paceCar, trackLengthMeters);

  if (leaderGap > LEADER_CATCH_DISTANCE_M) return null;

  state.phase = "done";

  return {
    isPlayerAtFront:
      isPlayerLeader || (player !== null && forwardDistanceMeters(player, paceCar, trackLengthMeters) < leaderGap),
  };
}

/**
 * How far (m) a car has to drive forward round the lap to reach a place, both
 * given as a fraction of the lap in `[0, 1)`. Always less than a lap: a place
 * just behind the car is nearly a whole lap ahead of it.
 */
export function forwardDistanceMeters(from: number, to: number, trackLengthMeters: number): number {
  const delta = to - from;

  return (delta < 0 ? delta + 1 : delta) * trackLengthMeters;
}

/** Far more than a parked car's place wavers, and far less than a pace car's roll-out covers: 5 m on a 5 km lap. */
const PARKED_PLACE_TOLERANCE = 0.001;

/**
 * Whether a car that may have been parked is somewhere else round the lap than
 * it was, both places in `[0, 1)`; an unknown one is no evidence that it moved.
 * It tells a pace car that came out unseen from one that waits parked on the track.
 */
export function hasDrivenOff(was: number | null, is: number | null): boolean {
  if (was === null || is === null) return false;

  const apart = Math.abs(is - was);

  return Math.min(apart, 1 - apart) > PARKED_PLACE_TOLERANCE;
}
