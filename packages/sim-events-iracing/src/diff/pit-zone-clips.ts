/**
 * Whether the racing line runs through this track's pit approach zone, learned
 * from the cars that drive it (issue #1728).
 *
 * At most tracks a car in the zone is on its way into the pits, so the player's
 * entry can be called at the zone's edge, early enough for its limiter reminder
 * to help. At a few (Oran Park) the racing line clips the zone, and the call has
 * to wait for its confirmation (`pit-approach-episode.ts`). Nothing in the
 * telemetry says which kind a track is, but a clip does: a car whose approach
 * ended back on the track and that then stayed out of the pits, as the
 * pit-place tracker sees it
 * (`CarPitPlaceTick.clipped`).
 *
 * One clip by the player settles it, since that is the call it would repeat,
 * unless they came into the zone well below their usual speed there: that was a
 * mistake, not the racing line (#2066). Nor does any car's before the player has
 * completed the first racing lap, which `stepCarPitPlaces` never names.
 * Another car's may be a driver who changed their mind, so those count from
 * {@link PIT_ZONE_CLIP_RIVALS} different cars on. Once settled it stays so until
 * the disconnect or another track: the memory lives on the translator, not in
 * `TranslatorState`, so a session change and a replay glance keep it. It is not
 * saved.
 */
import type { PitZoneEntryPace } from "@iracedeck/track-data";

/** How many different cars other than the player must clip the zone before it counts as clipped. */
export const PIT_ZONE_CLIP_RIVALS = 2;

/** The cars seen clipping the zone of one track since the connect. */
export type PitZoneClips = {
  /** The track it was learned at (`WeekendInfo.TrackID`); `null` until one is known. */
  trackId: number | null;
  /** Whether the racing line is known to run through the zone. */
  clipped: boolean;
  /** The cars other than the player seen clipping it (carIdx), until {@link clipped} is settled. */
  rivals: number[];
};

/** Nothing seen: a new connection. */
export function createPitZoneClips(): PitZoneClips {
  return { trackId: null, clipped: false, rivals: [] };
}

/**
 * Take in the cars that clipped the zone on this tick. Safe to run twice on a
 * tick. A `trackId` other than the one it holds starts it over; `null` (session
 * info not loaded) keeps it.
 *
 * @param playerPace - How the player's speed on entering the zone compared with their usual one (`lastZoneEntryPace`)
 */
export function recordPitZoneClips(
  memory: PitZoneClips,
  clipped: readonly number[],
  playerCarIdx: number,
  trackId: number | null,
  playerPace: PitZoneEntryPace,
): void {
  if (trackId !== null && trackId !== memory.trackId) {
    if (memory.trackId !== null) Object.assign(memory, createPitZoneClips());

    memory.trackId = trackId;
  }

  if (memory.clipped) return;

  for (const carIdx of clipped) {
    if (carIdx !== playerCarIdx && !memory.rivals.includes(carIdx)) memory.rivals.push(carIdx);
  }

  memory.clipped =
    (clipped.includes(playerCarIdx) && playerPace !== "slow") || memory.rivals.length >= PIT_ZONE_CLIP_RIVALS;
}
