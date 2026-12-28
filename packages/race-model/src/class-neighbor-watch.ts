/**
 * When there is something to say about the cars the player races for position
 * (issue #1117): a neighbor has settled, and for as long as it stays there.
 *
 * It offers, it does not decide. How often a car is worth a line, what was said
 * about it before and whether now is a moment to talk is the caller's, so the
 * same car is offered again every {@link NEIGHBOR_REOFFER_SECONDS}: a line lost
 * to an incident or a slow corner is made up for a few seconds later. Who the
 * neighbors are is the race order's, handed in ({@link resolveClassNeighbors}).
 *
 * A car that is in the pits, off the track or crawling is no opponent for now.
 * It has to hold again once it is racing.
 */
import { type GapTrendDirection, type ReadonlyProgressTrace, recentProgressRate } from "./gap-utils.js";
import { GAP_ETA_LEADER_CRAWL_MPS, GAP_RATE_WINDOW_S } from "./pair-gap.js";

/** How long (s of session time) a car must be the neighbor, and racing, before it counts as settled. */
export const NEIGHBOR_SETTLE_SECONDS = 5;

/** How often (s of session time) a neighbor that stays is offered again. */
export const NEIGHBOR_REOFFER_SECONDS = 5;

/**
 * How long (s of session time) after a lap is done it counts in an offer. The
 * lap time and the position it brought are news of the finished lap and come
 * first.
 */
export const NEIGHBOR_LAP_OFFER_DELAY_SECONDS = 8;

/** The class neighbor on one side now. */
export type ClassNeighborReading = {
  carIdx: number;
  /** On the track, out of the pits and not crawling. */
  isRacing: boolean;
};

/** A neighbor to say something about: `"new"` until the player has completed a `"lap"` with it there. */
export type ClassNeighborMoment = {
  side: "ahead" | "behind";
  carIdx: number;
  reason: "new" | "lap";
  /** The laps the player has completed, a lap counting {@link NEIGHBOR_LAP_OFFER_DELAY_SECONDS} after its end. */
  lapsCompleted: number;
};

/** A class neighbor that is racing now, and which way the gap to it moves from lap to lap. */
export type RacingClassNeighbor = { carIdx: number; trend: GapTrendDirection | null };

/** The class neighbors that are racing now; null = none on that side. */
export type RacingClassNeighbors = { ahead: RacingClassNeighbor | null; behind: RacingClassNeighbor | null };

type NeighborWatchSide = {
  carIdx: number | null;
  /** When it became the neighbor, or was racing again (session time, s); null = not racing. */
  since: number | null;
  /**
   * The last car that settled on this side, kept through others that did not:
   * the laps completed when it did, and when it was last offered.
   */
  settled: { carIdx: number; lapsCompleted: number; offeredAt: number | null } | null;
};

/** What is remembered between readings. */
export type ClassNeighborsState = {
  ahead: NeighborWatchSide;
  behind: NeighborWatchSide;
  /**
   * The laps the player has completed, when that was first read, and the laps
   * an offer counts, which follow a little later; null = nothing read yet.
   */
  lap: { completed: number; since: number; offered: number } | null;
  readAt: number | null;
  /** The cars that were neighbors at the last reading and racing; null = the player is not. */
  racing: { ahead: number | null; behind: number | null } | null;
};

/** Nobody seen yet. */
export function createClassNeighborsState(): ClassNeighborsState {
  const side = (): NeighborWatchSide => ({ carIdx: null, since: null, settled: null });

  return { ahead: side(), behind: side(), lap: null, readAt: null, racing: null };
}

/**
 * The player is not racing (a caution, a spin, the pits): every neighbor has to
 * hold again afterwards. A car that had settled is still not new.
 */
export function pauseClassNeighbors(state: ClassNeighborsState): void {
  state.ahead.since = null;
  state.behind.since = null;
  state.racing = null;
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
  const lapsCompleted = Math.floor(playerProgress);

  // Both go back when a race is started again, in the same session too.
  if ((state.readAt !== null && readAt < state.readAt) || (state.lap !== null && lapsCompleted < state.lap.completed)) {
    Object.assign(state, createClassNeighborsState());
  }

  state.lap ??= { completed: lapsCompleted, since: readAt, offered: lapsCompleted };

  if (state.lap.completed !== lapsCompleted) {
    state.lap.completed = lapsCompleted;
    state.lap.since = readAt;
  }

  if (readAt - state.lap.since >= NEIGHBOR_LAP_OFFER_DELAY_SECONDS) state.lap.offered = lapsCompleted;

  state.readAt = readAt;

  const moments: ClassNeighborMoment[] = [];

  for (const side of ["ahead", "behind"] as const) {
    const reason = stepSide(state[side], neighbors[side], readAt, state.lap);

    if (reason !== null) {
      moments.push({ side, carIdx: neighbors[side]!.carIdx, reason, lapsCompleted: state.lap.offered });
    }
  }

  state.racing = { ahead: racingCar(neighbors.ahead), behind: racingCar(neighbors.behind) };

  return moments;
}

function racingCar(car: ClassNeighborReading | null): number | null {
  return car?.isRacing ? car.carIdx : null;
}

function stepSide(
  side: NeighborWatchSide,
  car: ClassNeighborReading | null,
  readAt: number,
  lap: { completed: number; offered: number },
): ClassNeighborMoment["reason"] | null {
  if (car === null || car.carIdx !== side.carIdx || !car.isRacing) side.since = null;

  side.carIdx = car?.carIdx ?? null;

  if (!car?.isRacing) return null;

  side.since ??= readAt;

  if (readAt - side.since < NEIGHBOR_SETTLE_SECONDS) return null;

  if (side.settled?.carIdx !== car.carIdx) {
    side.settled = { carIdx: car.carIdx, lapsCompleted: lap.completed, offeredAt: null };
  }

  const { settled } = side;

  if (settled.offeredAt !== null && readAt - settled.offeredAt < NEIGHBOR_REOFFER_SECONDS) return null;

  settled.offeredAt = readAt;

  return lap.offered > settled.lapsCompleted ? "lap" : "new";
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
