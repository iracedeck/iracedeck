/**
 * Whether the racing line runs through this track's pit approach zone, as a
 * running session knows it (issues #1728, #2067): from the cars that drive it
 * now, and from the clips the track's file holds (`pit-zone.ts`).
 *
 * At most tracks a car in the zone is on its way into the pits, so the player's
 * entry can be called at the zone's edge, early enough for its limiter reminder
 * to help. At a few (Oran Park) the racing line runs through the zone, and the
 * call has to wait for another sign. Nothing a sim reports says which kind a
 * track is, but a clip does: a car whose approach ended back on the track and
 * that then stayed out of the pits.
 *
 * **What settles the session.** One clip by the player, since that is the call
 * it would repeat, unless they came into the zone well below their usual speed
 * there: that was a mistake, not the racing line (#2066). Another car's may be
 * a driver who changed their mind, so those count from
 * {@link PIT_ZONE_CLIP_RIVALS} different cars of one subsession on, as the
 * stored ones do. Or the stored clips, once
 * they make the track a known one ({@link isPitZoneClipped}), alone or with a
 * new one.
 *
 * **What is saved** is stricter for the player, because it outlives the
 * session: only a clip at their usual speed, and only while that is known.
 *
 * A translator keeps one {@link PitZoneMemory} from the connect to the
 * disconnect, through session changes and replays, and names the clips; a clip
 * before the player has completed the first racing lap it must not name at all,
 * since cars are pushed wide there (#2066). This module does no IO and reads no
 * clock: the loader is a callback and `now` is the caller's.
 */
import { isLoadRetryDue, type LoadRetry, nextLoadRetry } from "./load-retry.js";
import type { PitZoneEntryPace } from "./pit-entry-pace.js";
import type { PitLaneTrackIdentity } from "./pit-lane-landmarks.js";
import { pitLaneTrackKey } from "./pit-lane-learner.js";
import {
  applyPitZoneTrackLength,
  createPitZoneSection,
  dropPitZoneClipsAhead,
  foldPitZoneClip,
  foldPitZoneClips,
  isPitZoneClipped,
  normalizePitZoneSection,
  type PitZoneClip,
  type PitZoneSection,
} from "./pit-zone.js";

/** How many different cars other than the player must clip the zone before the session takes it as clipped. */
export const PIT_ZONE_CLIP_RIVALS = 2;

/**
 * What a loader answers when the stored clips exist but cannot be read right
 * now (a lock, a scanner): ask again later, unlike `null`, which is final.
 */
export const PIT_ZONE_UNAVAILABLE = "unavailable";

/** Where the plugin's store hands over a track's stored clips; `null` when there are none. */
export type PitZoneLoader = (track: PitLaneTrackIdentity) => PitZoneSection | null | typeof PIT_ZONE_UNAVAILABLE;

/** What is known of one track's approach zone since the connect. */
export type PitZoneMemory = {
  /** The track it is about, as last handed in; `null` until one is known. */
  track: PitLaneTrackIdentity | null;
  /** The clips of {@link track}: the stored ones and those accepted since; `null` until a track is known. */
  section: PitZoneSection | null;
  /** Set while the loader's last answer was {@link PIT_ZONE_UNAVAILABLE}. */
  retry: LoadRetry | null;
  /** Whether the racing line runs through the zone. Once settled it stays so. */
  clipped: boolean;
  /** The cars other than the player seen clipping it in {@link rivalsSeenIn}, until {@link clipped} is settled. */
  rivals: number[];
  /** The subsession {@link rivals} were seen in: a car's number means another car in the next one. `null` before the first. */
  rivalsSeenIn: number | null;
};

/** Nothing seen: a new connection. */
export function createPitZoneMemory(): PitZoneMemory {
  return { track: null, section: null, retry: null, clipped: false, rivals: [], rivalsSeenIn: null };
}

/**
 * What {@link loadPitZoneMemory} did.
 *
 * - `kept`: nothing to do. No track yet, this one is already loaded, or a retry
 *   is not due.
 * - `loaded`: the stored clips are in; `clips` is how many, `known` whether
 *   they make the track a known one.
 * - `threw`: the loader threw. Not asked again for this track.
 * - `unavailable`: ask again in `retryInMs`; `attempt` counts the answers in a
 *   row, so a caller can warn on the first alone.
 */
export type PitZoneLoad =
  | { kind: "kept" }
  | { kind: "loaded"; clips: number; known: boolean }
  | { kind: "threw"; error: unknown }
  | { kind: "unavailable"; attempt: number; retryInMs: number };

const KEPT: PitZoneLoad = { kind: "kept" };

/**
 * Hand the memory the track in session, on every live tick: the one place it
 * starts over for another track or another length, and the one that takes in
 * the stored clips, so neither undoes the other. The loader is asked once per
 * track, and again on a back-off while it cannot read them; clips accepted
 * meanwhile stay in. A `null` track (not known yet) keeps everything.
 *
 * Cheap on the usual tick: hand in the same object while the session info is
 * unchanged, and never mutate it after.
 *
 * @param now The caller's clock, epoch ms.
 */
export function loadPitZoneMemory(
  memory: PitZoneMemory,
  track: PitLaneTrackIdentity | null,
  loader: PitZoneLoader | null,
  now: number,
): PitZoneLoad {
  if (track === null) return KEPT;

  const same = memory.track !== null && isSameZone(memory.track, track);

  if (same) {
    memory.track = track;

    if (memory.retry === null || !isLoadRetryDue(memory.retry, now)) return KEPT;
  } else {
    // What was seen before the first track was known was seen at that track.
    if (memory.track !== null) Object.assign(memory, createPitZoneMemory());

    memory.track = track;
    memory.section = createPitZoneSection(track.trackLength);
  }

  const pending = memory.retry;
  let answer: ReturnType<PitZoneLoader>;

  // A loader that throws is not asked again.
  memory.retry = null;

  try {
    answer = loader === null ? null : loader({ ...track });
  } catch (error: unknown) {
    return { kind: "threw", error };
  }

  if (answer === PIT_ZONE_UNAVAILABLE) {
    memory.retry = nextLoadRetry(pending, now);

    return { kind: "unavailable", attempt: memory.retry.attempts, retryInMs: memory.retry.delayMs };
  }

  const read = dropPitZoneClipsAhead(
    applyPitZoneTrackLength(normalizePitZoneSection(answer) ?? undefined, track.trackLength),
    now,
  );
  const { section } = foldPitZoneClips(read, memory.section?.clips ?? []);

  memory.section = section;

  const known = isPitZoneClipped(section, now);

  if (known) settle(memory);

  return { kind: "loaded", clips: read.clips.length, known };
}

/** Whether two identities have one approach zone: all but the track's version, which moves on any update of the sim. */
function isSameZone(a: PitLaneTrackIdentity, b: PitLaneTrackIdentity): boolean {
  return a === b || pitLaneTrackKey({ ...a, trackVersion: null }) === pitLaneTrackKey({ ...b, trackVersion: null });
}

/** The question is answered for this track, until the disconnect. */
function settle(memory: PitZoneMemory): void {
  memory.clipped = true;
  memory.rivals = [];
}

/**
 * Take in the cars that clipped the zone on this tick, and answer the clips to
 * save: the ones the section did not hold yet. They are taken in once the
 * session is settled too, since the second lap is what makes the track known.
 *
 * @param playerPace How the player's speed on entering the zone compared with their usual one (`lastZoneEntryPace`)
 */
export function recordPitZoneClips(
  memory: PitZoneMemory,
  clips: readonly PitZoneClip[],
  playerPace: PitZoneEntryPace,
): PitZoneClip[] {
  const accepted: PitZoneClip[] = [];

  for (const clip of clips) {
    const isPlayer = clip.by === "player";

    if (!memory.clipped) {
      if (!isPlayer) {
        // `Object.is`, since an unreadable id is `NaN`.
        if (!Object.is(memory.rivalsSeenIn, clip.subSessionId)) {
          memory.rivals = [];
          memory.rivalsSeenIn = clip.subSessionId;
        }

        if (!memory.rivals.includes(clip.carIdx)) memory.rivals.push(clip.carIdx);
      }

      if ((isPlayer && playerPace !== "slow") || memory.rivals.length >= PIT_ZONE_CLIP_RIVALS) settle(memory);
    }

    if (memory.section === null || (isPlayer && playerPace !== "usual")) continue;

    const result = foldPitZoneClip(memory.section, clip);

    if (!result.accepted) continue;

    memory.section = result.section;
    accepted.push(clip);

    // Together with the stored ones it can make the track a known one, after a reconnect in the same session.
    if (!memory.clipped && isPitZoneClipped(result.section, Date.parse(clip.at))) settle(memory);
  }

  return accepted;
}
