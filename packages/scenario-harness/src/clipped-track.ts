/**
 * The track the harness knows for a racing line that runs through the pit
 * approach zone (issue #2067): what the plugins' track store answers after an
 * earlier visit, without a store. The `race-clipped-pit-entry` session
 * preset is at it.
 */
import type { SimEventsIracingOptions } from "@iracedeck/sim-events-iracing";

/** `WeekendInfo.TrackID` of the `race-clipped-pit-entry` preset. */
export const CLIPPED_TRACK_ID = 2067;

/** The clips of a visit an hour ago, one on each of two laps, at that track; none at any other. */
export const loadHarnessPitZone: NonNullable<SimEventsIracingOptions["loadPitZone"]> = (track) => {
  if (track.trackId !== CLIPPED_TRACK_ID) return null;

  const clips = [3, 4].map((lap) => ({
    by: "player" as const,
    subSessionId: 0,
    sessionNum: 0,
    carIdx: 0,
    lap,
    at: new Date(Date.now() - 3_600_000 + lap * 60_000).toISOString(),
  }));

  return { version: 1, trackLength: track.trackLength, clips };
};
