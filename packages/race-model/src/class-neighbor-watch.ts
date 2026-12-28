/**
 * When there is something to say about the cars the player races for position
 * (issue #1117): a new neighbor has settled, or the player has completed
 * another lap with the same one.
 *
 * It says when, never whether: how often a car is worth a line, and what was
 * said about it before, is the caller's. Who the neighbors are is the race
 * order's, handed in ({@link resolveClassNeighbors}).
 *
 * A car that is in the pits, off the track or crawling is no opponent for now.
 * It has to hold again once it is racing. A lap completed in the meantime is not
 * lost: it is offered as soon as the car has settled again.
 */
import { type ReadonlyProgressTrace, recentProgressRate } from "./gap-utils.js";
import { GAP_ETA_LEADER_CRAWL_MPS, GAP_RATE_WINDOW_S } from "./pair-gap.js";

/** How long (s of session time) a car must be the neighbor, and racing, before it counts as settled. */
export const NEIGHBOR_SETTLE_SECONDS = 5;

/**
 * How long (s of session time) after a lap is done it is offered. The lap time
 * and the position it brought are news of the finished lap and come first.
 */
export const NEIGHBOR_LAP_OFFER_DELAY_SECONDS = 8;

/** The class neighbor on one side now. */
export type ClassNeighborReading = {
  carIdx: number;
  /** On the track, out of the pits and not crawling. */
  isRacing: boolean;
};

/** Something to say about a neighbor: it is `"new"`, or another `"lap"` was completed with it. */
export type ClassNeighborMoment = {
  side: "ahead" | "behind";
  carIdx: number;
  reason: "new" | "lap";
  /** The laps the player has completed. */
  lapsCompleted: number;
};

/** The class neighbors that are racing now, by car; null = none on that side. */
export type RacingClassNeighbors = { ahead: number | null; behind: number | null };

type NeighborWatchSide = {
  carIdx: number | null;
  /** When it became the neighbor, or was racing again (session time, s); null = not racing. */
  since: number | null;
  /** The last car that was offered on this side, kept through others that did not. */
  settledCarIdx: number | null;
  /** The laps completed when that car was last offered. */
  offeredLaps: number;
};

/** What is remembered between readings. */
export type ClassNeighborsState = {
  ahead: NeighborWatchSide;
  behind: NeighborWatchSide;
  /** The laps the player has completed and when that was first read; null = nothing read yet. */
  lap: { completed: number; since: number } | null;
  readAt: number | null;
  /** The neighbors at the last reading, those that were racing; null = the player is not. */
  racing: RacingClassNeighbors | null;
};

/** Nobody seen yet. */
export function createClassNeighborsState(): ClassNeighborsState {
  const side = (): NeighborWatchSide => ({ carIdx: null, since: null, settledCarIdx: null, offeredLaps: 0 });

  return { ahead: side(), behind: side(), lap: null, readAt: null, racing: null };
}

/**
 * The player is not racing (a caution, a spin, the pits): every neighbor has to
 * hold again afterwards. A car that was offered is still not new.
 */
export function pauseClassNeighbors(state: ClassNeighborsState): void {
  state.ahead.since = null;
  state.behind.since = null;
  state.racing = null;
}

/**
 * Takes one reading and answers what there is to say, the car ahead first. The
 * same is answered on every reading until {@link markClassNeighborOffered} says
 * that it has been offered, so a caller that fails half-way loses nothing.
 *
 * @param playerProgress - The player's distance in laps, whole laps and fraction
 * @param readAt - When the positions were read (session time, s)
 */
export function stepClassNeighbors(
  state: ClassNeighborsState,
  neighbors: { ahead: ClassNeighborReading | null; behind: ClassNeighborReading | null },
  playerProgress: number,
  readAt: number,
): ClassNeighborMoment[] {
  const lapsCompleted = Math.floor(playerProgress);

  // Both go back when a race is started again, in the same session too.
  if ((state.readAt !== null && readAt < state.readAt) || (state.lap !== null && lapsCompleted < state.lap.completed)) {
    Object.assign(state, createClassNeighborsState());
  }

  if (state.lap?.completed !== lapsCompleted) state.lap = { completed: lapsCompleted, since: readAt };

  const isLapDue = readAt - state.lap.since >= NEIGHBOR_LAP_OFFER_DELAY_SECONDS;

  state.readAt = readAt;

  const moments: ClassNeighborMoment[] = [];

  for (const side of ["ahead", "behind"] as const) {
    const reason = stepSide(state[side], neighbors[side], readAt, lapsCompleted, isLapDue);

    if (reason !== null) moments.push({ side, carIdx: neighbors[side]!.carIdx, reason, lapsCompleted });
  }

  state.racing = { ahead: racingCar(neighbors.ahead), behind: racingCar(neighbors.behind) };

  return moments;
}

/** What {@link stepClassNeighbors} answered has been offered: the car has settled, and its lap is done with. */
export function markClassNeighborOffered(state: ClassNeighborsState, moment: ClassNeighborMoment): void {
  const side = state[moment.side];

  side.settledCarIdx = moment.carIdx;
  side.offeredLaps = moment.lapsCompleted;
}

function racingCar(car: ClassNeighborReading | null): number | null {
  return car?.isRacing ? car.carIdx : null;
}

function stepSide(
  side: NeighborWatchSide,
  car: ClassNeighborReading | null,
  readAt: number,
  lapsCompleted: number,
  isLapDue: boolean,
): ClassNeighborMoment["reason"] | null {
  if (car === null || car.carIdx !== side.carIdx || !car.isRacing) side.since = null;

  side.carIdx = car?.carIdx ?? null;

  if (!car?.isRacing) return null;

  side.since ??= readAt;

  if (readAt - side.since < NEIGHBOR_SETTLE_SECONDS) return null;

  const isNew = side.settledCarIdx !== car.carIdx;

  if (!isNew && (!isLapDue || lapsCompleted <= side.offeredLaps)) return null;

  return isNew ? "new" : "lap";
}

/**
 * Whether a car has been crawling or standing over the last seconds: the bar
 * the pair gap uses for a leader ({@link GAP_ETA_LEADER_CRAWL_MPS}). `false`
 * when its speed can't be measured.
 */
export function isCarCrawling(
  trace: ReadonlyProgressTrace | undefined,
  progress: number,
  readAt: number,
  trackLengthMeters: number | null,
): boolean {
  const rate = recentProgressRate(trace, progress, readAt, GAP_RATE_WINDOW_S);

  return rate !== null && trackLengthMeters !== null && rate * trackLengthMeters < GAP_ETA_LEADER_CRAWL_MPS;
}
