import { createTrendChain, type TrendChain } from "./gap-trend.js";
import type { GapTrendDirection } from "./gap-utils.js";

/** How a car's class compares with the player's on their reference laps; "same" is within `CLASS_PACE_MARGIN`. */
export type ClassPace = "slower" | "same" | "faster";

/** A car near the player on the road, as {@link stepRoadCars} reads it (issue #1981). */
export type RoadCar = {
  carIdx: number;
  /** Which way round the lap the car is nearer to the player. */
  side: "ahead" | "behind";
  /** The road gap in seconds, however many laps apart the two are; null while the traces can't say. */
  gapSeconds: number | null;
  /** Whether the gap is shrinking, growing or holding; null until about a tenth of a lap has been measured. */
  trend: GapTrendDirection | null;
  /**
   * The car's approach, for a call made once in it. It changes when the car has
   * gone away again, possibly several times while it does, when either car has
   * been out of the world, or when the car has another driver. A pit stop ends
   * it only through the gap it costs; `road-cars.ts` has the player's
   * exceptions. Never reused while the caller's `nextApproachId` lives.
   */
  approachId: number;
  /** Whether the car is of the player's class; also true when either class is unknown. */
  isOwnClass: boolean;
  /** Whether the car's class is slower or faster than the player's (issue #2064); null when that is unknown. */
  classPace: ClassPace | null;
  /**
   * The front car of the two is stopped or crawling, so `gapSeconds` is the
   * time the one behind needs to reach it at its pace now.
   */
  leaderCrawling: boolean;
};

/** A car of a faster class coming up behind (issue #1119). */
export type FasterCarBehind = RoadCar & {
  /** Always measured: a car without a gap is not listed. */
  gapSeconds: number;
  /** How much its class gains on the player's (s per s driven), from the two reference laps. */
  classClosingRate: number;
  /** The cars on the road between it and the player, of any class; none in the pit lane counts. */
  carsBetween: number;
};

/** The cars around the player on the road (issue #1981). */
export type RoadCars = {
  /** The nearest car ahead on the racing surface; null = none within half a lap. */
  ahead: RoadCar | null;
  /** The nearest car behind on the racing surface; null = none within half a lap. */
  behind: RoadCar | null;
  /** Every faster-class car up to `ROAD_FASTER_WINDOW_S` behind, or half a lap where that is less, nearest first. */
  fasterBehind: readonly FasterCarBehind[];
};

/** What is remembered about one car (issue #1981). Times are session time, s. */
export type RoadCarMemory = {
  approachId: number;
  /** The smallest gap (s) that has held in this approach; null = none has yet. */
  closest: number | null;
  /** The run of readings nearer than `closest`: since when, and the widest of them (s); null = none. */
  nearer: { since: number; widest: number } | null;
  /** Who drives the car, when last read; null = not read yet. */
  driverId: number | null;
  /** Since when the gap has read far enough to end the approach; null = it does not. */
  farSince: number | null;
  /** Since when one of the pair has been off the road; null = both are on it. */
  absentSince: number | null;
  /** The car's progress when last on pit road, standing or crawling: its trace gives no gap from before it. */
  roadFrom: number | null;
  /** The side the trend was measured on; null = no trend. */
  side: "ahead" | "behind" | null;
  trend: TrendChain;
};

/** A car seen for the first time, or kept through a replay glance. */
export function createRoadCarMemory(
  approachId: number,
  closest: number | null = null,
  driverId: number | null = null,
): RoadCarMemory {
  return {
    approachId,
    closest,
    nearer: null,
    driverId,
    farSince: null,
    absentSince: null,
    roadFrom: null,
    side: null,
    trend: createTrendChain(),
  };
}

/** The cars around the player on the road. Holds no trace of its own. */
export type RoadCarsState = {
  /** Per car, sparse-indexed by carIdx. */
  cars: (RoadCarMemory | undefined)[];
  /** When the positions of the last step were read (session time, s); null = none yet. */
  readAt: number | null;
  /** The player's progress and the session time at the last trend checkpoint; null = none since the last break. */
  lastCheckpoint: { progress: number; time: number } | null;
  /** This tick's answer; null = the player is not on the road, or nothing could be measured. */
  live: RoadCars | null;
  /** Set by a replay glance until the player is next placed: on pit road then, they had left the car. */
  backFromReplay: boolean;
};

/** An empty cars-around-you slice. */
export function createRoadCarsState(): RoadCarsState {
  return { cars: [], readAt: null, lastCheckpoint: null, live: null, backFromReplay: false };
}

/**
 * The part of a {@link RoadCarsState} a replay glance keeps: each car's
 * approach, so looking at a replay does not make the car beside the player new.
 * A garage visit wipes the state too, and ends every approach when the player
 * is back on pit road (`backFromReplay`). The measurements go, because the wipe
 * empties the traces they were read from.
 */
export function resetRoadCarsForReplay(slice: RoadCarsState): RoadCarsState {
  return {
    ...createRoadCarsState(),
    backFromReplay: true,
    cars: slice.cars.map((car) => car && createRoadCarMemory(car.approachId, car.closest, car.driverId)),
  };
}
