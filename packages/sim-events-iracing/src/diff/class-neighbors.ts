/**
 * The cars one place ahead and behind in class, for the briefing about them
 * (issue #1117): publishes `classNeighbor.offered` when
 * `@iracedeck/race-model` says there may be something to say about one.
 *
 * It only reads: who the neighbors are comes from the race order (`diffGaps`
 * resolved it this tick), the gap and its trend from the gap model, and the
 * ratings and the name from the session's driver list.
 */
import type { ClassNeighborOffered, DriverRating, SimEventName } from "@iracedeck/event-bus";
import { type TelemetryData, TrkLoc } from "@iracedeck/iracing-sdk";
import {
  type ClassNeighborReading,
  type ClassNeighborsState,
  isCarCrawling,
  pauseClassNeighbors,
  type StandingsNeighbors,
  stepClassNeighbors,
} from "@iracedeck/race-model";

import type { CarProgressTick } from "./car-progress.js";
import type { EmitFn } from "./types.js";

/** The events {@link diffClassNeighbors} emits (issue #1499): its emitter's type, and its row in `TICK_ORDER`. */
export const CLASS_NEIGHBORS_EVENTS = ["classNeighbor.offered"] as const satisfies readonly SimEventName[];

export type ClassNeighborsContext = {
  /**
   * This tick's car progress while the player races on the racing surface,
   * under green, past the first lap and the lap after a restart, and not yet
   * finished; null at any other time.
   */
  progressTick: CarProgressTick | null;
  playerCarIdx: number;
  /** The neighbors `diffGaps` resolved from the race order this tick; null = none resolved. */
  neighbors: StandingsNeighbors | null;
  trackLengthMeters: number | null;
  /** The gap on one side as the gap model reads it now. */
  readGap: (side: ClassNeighborOffered["side"]) => Pick<ClassNeighborOffered, "gapSeconds" | "trend">;
  /** Each driver's ratings (`resolveDriverRatings`). */
  ratings: ReadonlyMap<number, DriverRating>;
  readFirstName: (carIdx: number) => string | null;
  /** The approach the car is in on the road (`stepRoadCars`); null = it is not followed. */
  readApproachId: (carIdx: number) => number | null;
};

export function diffClassNeighbors(
  state: ClassNeighborsState,
  telemetry: TelemetryData,
  context: ClassNeighborsContext,
  emit: EmitFn<(typeof CLASS_NEIGHBORS_EVENTS)[number]>,
): void {
  const { progressTick, playerCarIdx, neighbors, trackLengthMeters, readGap, ratings } = context;
  const playerProgress = progressTick?.progress[playerCarIdx] ?? null;

  if (progressTick === null || neighbors === null || playerProgress === null) {
    pauseClassNeighbors(state);

    return;
  }

  const read = (carIdx: number): ClassNeighborReading | null =>
    carIdx < 0 ? null : { carIdx, isRacing: isRacing(telemetry, progressTick, carIdx, trackLengthMeters) };
  const moments = stepClassNeighbors(
    state,
    { ahead: read(neighbors.aheadIdx), behind: read(neighbors.behindIdx) },
    playerProgress,
    progressTick.sessionTime,
  );

  for (const moment of moments) {
    emit({
      event: "classNeighbor.offered",
      data: {
        ...moment,
        ...readGap(moment.side),
        driver: ratings.get(moment.carIdx) ?? null,
        driverFirstName: context.readFirstName(moment.carIdx),
        approachId: context.readApproachId(moment.carIdx),
      },
    });
  }
}

/** On the track, off pit road and at more than a crawl. A field the sim does not send says nothing against it. */
function isRacing(
  telemetry: TelemetryData,
  { progress, traces, sessionTime }: CarProgressTick,
  carIdx: number,
  trackLengthMeters: number | null,
): boolean {
  const surface = (telemetry.CarIdxTrackSurface as number[] | undefined)?.[carIdx] ?? TrkLoc.OnTrack;
  const isOnPitRoad = (telemetry.CarIdxOnPitRoad as boolean[] | undefined)?.[carIdx] === true;
  const carProgress = progress[carIdx] ?? null;

  return (
    surface === TrkLoc.OnTrack &&
    !isOnPitRoad &&
    carProgress !== null &&
    !isCarCrawling(traces[carIdx], carProgress, sessionTime, trackLengthMeters)
  );
}
