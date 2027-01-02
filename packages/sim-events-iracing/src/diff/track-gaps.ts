/**
 * Track-order gaps outside a race (issue #1515).
 *
 * In practice, warmup, testing and open qualifying, Session Info's Gaps rows
 * show the cars physically ahead and behind the player on the road, not the
 * class-standings neighbours the race gaps (`gaps.ts`, issue #933) follow.
 * Traffic is traffic whatever its class there: a faster-class car closing
 * from behind is the one a driver most needs to see.
 *
 * The measuring is `@iracedeck/race-model`'s: `recordRoadTraces` keeps where
 * every car was when, and `stepRoadGaps` finds the two neighbours and reads
 * the gaps and their trends. This module says which cars are on the road. This
 * is track order, never a race position (`.claude/rules/race-positions.md`,
 * "Physical track order").
 *
 * Publishes no bus event, and the Race Engineer never reads it: the
 * `getTrackGaps()` accessor is separate from `getLiveGaps()`, and the two
 * gates are disjoint.
 *
 * Whether a car is in the pits is the pit-place tracker's answer
 * (`car-pit-place.ts`), never this module's (#2079). At some tracks the racing
 * line clips the pit approach zone, and the tracker keeps such a car on the
 * circuit until its entry is confirmed (#1728), so a clip breaks neither its
 * gap nor its trend.
 */
import { type TelemetryData, TrkLoc } from "@iracedeck/iracing-sdk";
import {
  type CarTracesState,
  gapScope,
  type NeighborGapsState,
  recordRoadTraces,
  resetCarTraces,
  resetNeighborGaps,
  stepRoadGaps,
} from "@iracedeck/race-model";

import { classifySessionKind } from "../session-kind.js";
import { isLoneSession } from "../session-type.js";
import { type CarPitPlaceTick, lastSeenPitPlace } from "./car-pit-place.js";
import type { RoadTraces } from "./road-cars.js";
import { resolveRoadRoster } from "./road-roster.js";

/**
 * Whether a session gets track-order gaps (issue #1515, spec Decision 1):
 * practice, warmup, testing and open qualifying, by `classifySessionKind`'s
 * table — and not the lone sessions, whose other cars are not on the player's
 * road (`isLoneSession`). An allow-list on purpose: a race, a
 * `"Heat Race"`, an empty or unknown session type all answer false.
 */
export function isTrackGapSession(sessionType: string): boolean {
  // Called after the replay guard, where no saved replay reaches, so the
  // `SimMode` half of the classifier has nothing to say.
  const kind = classifySessionKind(sessionType, undefined);

  return kind !== null && gapScope({ isRace: kind === "race", isAlone: isLoneSession(sessionType) }) === "road";
}

/** A usable lap-distance fraction: finite and non-negative (`-1` = not in the world). */
function isValidDist(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

/**
 * Whether a car is in the pits; one on an unconfirmed approach is not. A car
 * without a place this tick is where it was last seen, so one bad reading does
 * not put a car in its stall on the road.
 */
function isInPits(pitPlaces: CarPitPlaceTick, idx: number): boolean {
  const place = lastSeenPitPlace(pitPlaces, idx);

  return place === "pitLane" || place === "stall";
}

/**
 * Per-tick track-order gaps. Called from the translator's `handleTick` after
 * the replay guard, beside `diffGaps`, on the translator state's `roadTraces`
 * and `trackGaps` slices. Outside {@link isTrackGapSession} both are cleared in
 * place, so they never grow in a race.
 */
export function diffTrackGaps(
  traces: CarTracesState,
  gaps: NeighborGapsState,
  telemetry: TelemetryData,
  sessionType: string,
  sessionInfo: Record<string, unknown> | null,
  playerCarIdx: number,
  /** Every pace car (`resolvePaceCars`, resolved once per tick in `handleTick` for both gap diffs). */
  paceCars: ReadonlySet<number>,
  trackLengthMeters: number | null,
  /**
   * Where every car is relative to the pits this tick (`stepCarPitPlaces`);
   * `null` on a tick it has no answer for, and then nothing is recorded or
   * forgotten.
   */
  pitPlaces: CarPitPlaceTick | null,
): void {
  if (!isTrackGapSession(sessionType)) {
    if (traces.scale !== null) resetCarTraces(traces);

    if (gaps.scale !== null) resetNeighborGaps(gaps);

    return;
  }

  const pct = telemetry.CarIdxLapDistPct as number[] | undefined;
  // Finite, not merely numeric: a NaN session time stamped into a trace
  // would surface as a NaN gap.
  const rawSessionTime = telemetry.SessionTime;
  const sessionTime = typeof rawSessionTime === "number" && Number.isFinite(rawSessionTime) ? rawSessionTime : null;

  if (!Array.isArray(pct) || sessionTime === null || pitPlaces === null) {
    // Keep the traces — a brief data gap must not wipe them; only the live
    // snapshots go blank. Without the pit places the raw surface is no
    // stand-in: it would forget a car that only clips the approach zone.
    stepRoadGaps(gaps, null);

    return;
  }

  const surface = telemetry.CarIdxTrackSurface as number[] | undefined;
  const surfaces = Array.isArray(surface) ? surface : null;
  const { spectators } = resolveRoadRoster(sessionInfo);
  const playerSurface = surfaces
    ? surfaces[playerCarIdx]
    : typeof telemetry.PlayerTrackSurface === "number"
      ? telemetry.PlayerTrackSurface
      : undefined;
  const playerInRange = playerCarIdx >= 0 && playerCarIdx < pct.length;
  // The player must be on the road (spec Decision 2): in the world, out of the
  // pits and in the car. In the pit lane a "car behind" read from the
  // player's pit-lane passage would be badly wrong; in the garage there is
  // no road position at all. Out of the car or in the pits clears at once;
  // out of the world is first given the absence grace, as any car is.
  const playerCleared = !playerInRange || telemetry.IsOnTrack === false || isInPits(pitPlaces, playerCarIdx);

  recordRoadTraces(
    traces,
    sessionTime,
    pct.map((dist, i) => {
      // Not traffic: the pace cars, the spectators and whoever is in the pits.
      if (paceCars.has(i) || spectators.has(i) || isInPits(pitPlaces, i)) return undefined;

      if (i === playerCarIdx && playerCleared) return undefined;

      const surface = i === playerCarIdx ? playerSurface : surfaces?.[i];

      return isValidDist(dist) && surface !== TrkLoc.NotInWorld ? dist : null;
    }),
  );
  stepRoadGaps(gaps, { traces, trackLengthMeters, playerIdx: playerCarIdx });
}

/**
 * The store as the cars-around-you step reads it (`road-cars.ts`, issue
 * #1981): every car's odometer and trace at this tick's `SessionTime`. `null`
 * when the store holds no car or the tick has no session time. The arrays are
 * the store's own, so the view is valid only for the tick it was made on.
 */
export function readTrackGapTraces(traces: Readonly<CarTracesState>, telemetry: TelemetryData): RoadTraces | null {
  const sessionTime = telemetry.SessionTime;

  if (typeof sessionTime !== "number" || !Number.isFinite(sessionTime) || traces.cars.length === 0) return null;

  return {
    sessionTime,
    progress: traces.cars.map((car) => car?.progress),
    traces: traces.cars.map((car) => car?.trace),
  };
}
