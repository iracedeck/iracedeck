/**
 * Whether the racing line runs through this track's pit approach zone, learned
 * from the cars that drive it (issue #1728).
 *
 * At most tracks a car in the zone is on its way into the pits, so the player's
 * entry can be called at the zone's edge, early enough for its limiter reminder
 * to help. At a few (Oran Park) the racing line clips the zone, and the call has
 * to wait for its confirmation (`pit-approach-episode.ts`). Nothing in the
 * telemetry says which kind a track is, but a clip does: a car whose approach
 * ended back on the track, as the pit-place tracker sees it
 * (`CarPitPlaceTick.clipped`).
 *
 * One clip by the player settles it, since that is the call it would repeat.
 * Another car's may be a driver who changed their mind, so those count from
 * {@link PIT_ZONE_CLIP_RIVALS} different cars on. Once settled it stays so until
 * the disconnect: the memory lives on the translator, not in `TranslatorState`,
 * so a session change and a replay glance keep it. It is not saved.
 */

/** How many different cars other than the player must clip the zone before it counts as clipped. */
export const PIT_ZONE_CLIP_RIVALS = 2;

/** The cars seen clipping the zone since the connect. */
export type PitZoneClips = {
  /** Whether the racing line is known to run through the zone. */
  clipped: boolean;
  /** The cars other than the player seen clipping it (carIdx), until {@link clipped} is settled. */
  rivals: number[];
};

/** Nothing seen: a new connection. */
export function createPitZoneClips(): PitZoneClips {
  return { clipped: false, rivals: [] };
}

/** Take in the cars that clipped the zone on this tick. Safe to run twice on a tick. */
export function recordPitZoneClips(memory: PitZoneClips, clipped: readonly number[], playerCarIdx: number): void {
  if (memory.clipped) return;

  for (const carIdx of clipped) {
    if (carIdx !== playerCarIdx && !memory.rivals.includes(carIdx)) memory.rivals.push(carIdx);
  }

  memory.clipped = clipped.includes(playerCarIdx) || memory.rivals.length >= PIT_ZONE_CLIP_RIVALS;
}
