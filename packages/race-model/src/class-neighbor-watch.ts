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

type NeighborWatchSide = {
  carIdx: number | null;
  /** When it became the neighbor, or was racing again (session time, s); null = not racing. */
  since: number | null;
  /** The last car that settled on this side, kept through others that did not. */
  settledCarIdx: number | null;
  /** The laps completed when that car was last offered. */
  offeredLaps: number;
};

/** What is remembered between readings. */
export type ClassNeighborsState = {
  ahead: NeighborWatchSide;
  behind: NeighborWatchSide;
  readAt: number | null;
};

/** Nobody seen yet. */
export function createClassNeighborsState(): ClassNeighborsState {
  const side = (): NeighborWatchSide => ({ carIdx: null, since: null, settledCarIdx: null, offeredLaps: 0 });

  return { ahead: side(), behind: side(), readAt: null };
}

/**
 * The player is not racing (a caution, a spin, the pits): every neighbor has to
 * hold again afterwards. A car that had settled is still not new.
 */
export function pauseClassNeighbors(state: ClassNeighborsState): void {
  state.ahead.since = null;
  state.behind.since = null;
  state.readAt = null;
}

/**
 * Takes one reading and answers what there is to say, the car ahead first.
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
  // The clock goes back when a session is restarted.
  if (state.readAt !== null && readAt < state.readAt) {
    pauseClassNeighbors(state);
    state.ahead.settledCarIdx = null;
    state.behind.settledCarIdx = null;
  }

  const lapsCompleted = Math.floor(playerProgress);

  state.readAt = readAt;

  const moments: ClassNeighborMoment[] = [];

  for (const side of ["ahead", "behind"] as const) {
    const reason = stepSide(state[side], neighbors[side], readAt, lapsCompleted);

    if (reason !== null) moments.push({ side, carIdx: neighbors[side]!.carIdx, reason, lapsCompleted });
  }

  return moments;
}

function stepSide(
  side: NeighborWatchSide,
  car: ClassNeighborReading | null,
  readAt: number,
  lapsCompleted: number,
): ClassNeighborMoment["reason"] | null {
  if (car === null || car.carIdx !== side.carIdx || !car.isRacing) side.since = null;

  side.carIdx = car?.carIdx ?? null;

  if (!car?.isRacing) return null;

  side.since ??= readAt;

  if (readAt - side.since < NEIGHBOR_SETTLE_SECONDS) return null;

  const isNew = side.settledCarIdx !== car.carIdx;

  if (!isNew && lapsCompleted <= side.offeredLaps) return null;

  side.settledCarIdx = car.carIdx;
  side.offeredLaps = lapsCompleted;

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
