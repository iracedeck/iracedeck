/**
 * The cars driving through this track's pit approach zone and back onto the
 * track (issues #1728, #2067): iRacing's half, which names the clips, publishes
 * the ones to save and logs the load. What they add up to, for the session and
 * for the next visit, is track-data's (`pit-zone-memory.ts` there).
 *
 * Which car clipped it comes from the pit-place tracker
 * (`CarPitPlaceTick.clipped`), which never names one that came into the zone
 * before the player had completed the first racing lap (#2066).
 *
 * The memory lives on the translator, not in `TranslatorState`, so a session
 * change and a replay glance keep it; a disconnect empties it, and another
 * track or length does in `loadPitZoneMemory`.
 */
import type { SimEventName } from "@iracedeck/event-bus";
import type { ILogger } from "@iracedeck/logger";
import {
  isPastPitEntry,
  loadPitZoneMemory,
  type PitLaneTrackIdentity,
  type PitZoneClip,
  type PitZoneEntryPace,
  type PitZoneLoader,
  type PitZoneMemory,
  recordPitZoneClips,
} from "@iracedeck/track-data";

import type { PitZoneClipSeen } from "./car-pit-place.js";
import type { EmitFn } from "./types.js";

/** The events {@link diffPitZoneClips} emits (issue #2067): its emitter's type, and its row in `TICK_ORDER`. */
export const PIT_ZONE_CLIPS_EVENTS = ["pitLane.zoneClipped"] as const satisfies readonly SimEventName[];

/** Load the stored clips of the track in session, and log what came of it. A no-op on the usual tick. */
export function seedPitZoneMemory(
  memory: PitZoneMemory,
  track: PitLaneTrackIdentity | null,
  loader: PitZoneLoader | null,
  now: number,
  logger: ILogger,
): void {
  const outcome = loadPitZoneMemory(memory, track, loader, now);

  if (outcome.kind === "kept" || track === null) return;

  const what = `Pit approach zone: the stored clips for track ${track.trackId}`;

  if (outcome.kind === "unavailable") {
    const message = `${what} cannot be read yet (attempt ${outcome.attempt}); retrying in ${Math.round(outcome.retryInMs / 1000)} s`;

    if (outcome.attempt === 1) logger.warn(message);
    else logger.debug(message);
  } else if (outcome.kind === "threw") {
    logger.warn(`${what} could not be loaded (${String(outcome.error)}); starting without them`);
  } else {
    logger.debug(
      `${what}: ${outcome.clips}; the racing line ${outcome.known ? "runs" : "is not known to run"} through the zone`,
    );
  }
}

/** The session and the player, as {@link diffPitZoneClips} reads them off the tick. */
export type PitZoneClipContext = {
  /** Negative while unknown: nothing is taken in. */
  playerCarIdx: number;
  /** `resolvePaceCars`'s answer: a pace car rolling through the zone says nothing of the racing line. */
  paceCars: ReadonlySet<number>;
  /** `readSubSessionId`'s answer; `null`, unreadable, saves nothing. */
  subSessionId: number | null;
  /** `SessionNum`; `null`, unreadable, saves nothing. */
  sessionNum: number | null;
  /** The learned pit-road line, as a lap fraction; `null` when not published. */
  pitRoadStartPct: number | null;
  /** How the player's speed on entering the zone compared with their usual one (`lastZoneEntryPace`). */
  playerPace: PitZoneEntryPace;
};

/** Take in the cars seen clipping the zone on this tick, and publish each clip the track's file should have. */
export function diffPitZoneClips(
  memory: PitZoneMemory,
  seen: readonly PitZoneClipSeen[],
  { playerCarIdx, paceCars, subSessionId, sessionNum, pitRoadStartPct, playerPace }: PitZoneClipContext,
  emit: EmitFn<(typeof PIT_ZONE_CLIPS_EVENTS)[number]>,
): void {
  // Without the player's own number theirs would pass for another car's clip.
  if (playerCarIdx < 0) return;

  const trackLengthM = memory.track?.trackLengthM ?? null;
  const cars = seen.filter(
    ({ carIdx, pct }) => !paceCars.has(carIdx) && !isPastPitEntry(pct, pitRoadStartPct, trackLengthM),
  );

  if (cars.length === 0) return;

  // A value that could not be read makes a clip that settles the session and is not saved.
  const clips = cars.map(({ carIdx, lap, leftAt }): PitZoneClip => ({
    by: carIdx === playerCarIdx ? "player" : "other",
    subSessionId: subSessionId ?? Number.NaN,
    sessionNum: sessionNum ?? Number.NaN,
    carIdx,
    lap: lap ?? Number.NaN,
    at: new Date(leftAt).toISOString(),
  }));

  for (const clip of recordPitZoneClips(memory, clips, playerPace)) {
    // Set by the load, without which no clip is accepted.
    if (memory.track !== null) emit({ event: "pitLane.zoneClipped", data: { track: { ...memory.track }, clip } });
  }
}
