/**
 * The pit-zone section of a track file (issue #2067): the cars seen driving
 * through the pit approach zone and back onto the track, which is how a track
 * whose racing line runs through that zone is recognised at the next visit.
 *
 * It keeps the clips and never the verdict ({@link isPitZoneClipped}), so two
 * processes can merge their files and the rule can change without touching one.
 * A sim's translator decides what a clip is; this module says when two are the
 * same, which are kept and what they add up to. The store
 * (`@iracedeck/track-store`) persists the section and never reimplements any of
 * it. Like the landmark model it does no IO and reads no clock.
 *
 * It never leaves the computer: the later shared upload is a projection of the
 * pit-lane section alone.
 *
 * Design: `docs/superpowers/specs/2026-12-27-issue-2067-remember-clipped-pit-entry.md`.
 */
import { PIT_ENTRY_MAX_ZONE_M } from "./pit-entry-pace.js";
import { pitLaneSignedDeltaPct } from "./pit-lane-landmarks.js";

/** Version of the pit-zone section this code reads and writes. */
export const PIT_ZONE_SECTION_VERSION = 1;

/**
 * The newest clips kept of the player, and as many of other cars, so that the
 * one can't push the other out. Changing it needs a
 * {@link PIT_ZONE_SECTION_VERSION} bump: an older build sharing the file would
 * trim it to its own number.
 */
export const PIT_ZONE_CLIPS_CAP = 5;

/**
 * How far apart two records of one clip by the player may be, in milliseconds.
 * Two deck hosts record the same clip a tick or so apart, and that tick can be
 * the start/finish line, so the lap doesn't count.
 */
export const PIT_ZONE_DUPLICATE_WINDOW_MS = 10_000;

/**
 * How far apart two clips by the player with the same session and lap numbers
 * may be and still be of one lap, in milliseconds. Offline those numbers start
 * over with every visit, and at the start/finish line two laps can share one.
 */
export const PIT_ZONE_SAME_LAP_MS = 60_000;

/** How far apart two clips of one session can be, in milliseconds: an offline session's id is always 0. */
export const PIT_ZONE_SESSION_MS = 24 * 60 * 60 * 1000;

/** How long a clip counts, in milliseconds (12 months): a wrong mark fades, and a real one is renewed on every visit. */
export const PIT_ZONE_CLIP_MAX_AGE_MS = 365 * 24 * 60 * 60 * 1000;

/** How far ahead of the clock a clip may be dated, in milliseconds. Beyond it the clock was wrong when it was saved. */
export const PIT_ZONE_MAX_AHEAD_MS = 24 * 60 * 60 * 1000;

/** On how many laps the player must have clipped the zone before the track is known for it. */
export const PIT_ZONE_KNOWN_PLAYER_LAPS = 2;

/** How many other cars must have clipped it in one session. */
export const PIT_ZONE_KNOWN_RIVALS = 2;

/**
 * How far past the pit-road line a car is no longer at the pit entry, in
 * metres: a car that left the zone over the grass is back on the track by then,
 * and pit road is longer.
 */
export const PIT_ZONE_PAST_LINE_M = 150;

/**
 * Whether a car that left the approach zone at `leftAtPct` was past the pit
 * entry: a sim may paint the zone beyond some pit exits too, and a car that
 * cuts through it there says nothing of the racing line at the entry (#2227).
 * One car did in a recording from Spa. `null` while a value is unknown, the
 * pit-road line above all, until two cars have been seen crossing it.
 */
export function isPastPitEntry(
  leftAtPct: number | null,
  pitRoadStartPct: number | null,
  trackLengthM: number | null,
): boolean | null {
  if (leftAtPct === null || pitRoadStartPct === null || trackLengthM === null) return null;

  const pastM = pitLaneSignedDeltaPct(pitRoadStartPct, leftAtPct) * trackLengthM;

  // Further before the line than any approach is long, it was far past it: the shorter way round goes backwards.
  return pastM > PIT_ZONE_PAST_LINE_M || pastM < -PIT_ENTRY_MAX_ZONE_M;
}

/** One car driving through the approach zone and back onto the track. The examples are iRacing's, the one sim read today. */
export interface PitZoneClip {
  by: "player" | "other";
  /** The sim's id of the subsession; `0` offline (iRacing: `WeekendInfo.SubSessionID`). */
  subSessionId: number;
  /** The session within it (iRacing: `SessionNum`). */
  sessionNum: number;
  /** The car's number in that session (iRacing: `CarIdx`). */
  carIdx: number;
  /** The lap the car was on as it left the zone. */
  lap: number;
  /** ISO wall-clock time it left the zone. */
  at: string;
}

/** The pit-zone section of a per-track file. */
export interface PitZoneSection {
  version: number;
  /** The track length the clips were seen at, as the sim reports it; another one empties them. */
  trackLength: string;
  /** At most {@link PIT_ZONE_CLIPS_CAP} of the player's and as many of other cars', oldest first. */
  clips: PitZoneClip[];
  [key: string]: unknown;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/** Whether a value is a usable stored clip. Unknown keys beside the known ones are allowed. */
export function isPitZoneClip(value: unknown): value is PitZoneClip {
  return (
    isPlainObject(value) &&
    (value.by === "player" || value.by === "other") &&
    isCount(value.subSessionId) &&
    isCount(value.sessionNum) &&
    isCount(value.carIdx) &&
    isCount(value.lap) &&
    typeof value.at === "string" &&
    Number.isFinite(Date.parse(value.at))
  );
}

function apartMs(a: PitZoneClip, b: PitZoneClip): number {
  return Math.abs(Date.parse(a.at) - Date.parse(b.at));
}

function isSameSession(a: PitZoneClip, b: PitZoneClip): boolean {
  return a.subSessionId === b.subSessionId && apartMs(a, b) <= PIT_ZONE_SESSION_MS;
}

/**
 * Whether the second clip adds nothing to the first. The player's clips count
 * by the lap, so only a second record of the very same one; another car counts
 * once a session, so every further clip of it there.
 */
export function isDuplicatePitZoneClip(a: PitZoneClip, b: PitZoneClip): boolean {
  if (a.by !== b.by || a.subSessionId !== b.subSessionId || a.carIdx !== b.carIdx) return false;

  return a.by === "player" ? apartMs(a, b) < PIT_ZONE_DUPLICATE_WINDOW_MS : isSameSession(a, b);
}

/** Oldest first; clips of one moment are ordered by their numbers, so every process evicts the same one. */
function compareClips(a: PitZoneClip, b: PitZoneClip): number {
  return (
    Date.parse(a.at) - Date.parse(b.at) ||
    a.subSessionId - b.subSessionId ||
    a.sessionNum - b.sessionNum ||
    a.carIdx - b.carIdx ||
    a.lap - b.lap
  );
}

/** The newest two cars other than the player that clipped the zone in one session; empty when no two did. */
function newestPair(newestFirst: readonly PitZoneClip[]): PitZoneClip[] {
  for (const [at, clip] of newestFirst.entries()) {
    const partner = newestFirst
      .slice(at + 1)
      .find((earlier) => earlier.carIdx !== clip.carIdx && isSameSession(earlier, clip));

    if (partner !== undefined) return [clip, partner];
  }

  return [];
}

/**
 * The newest {@link PIT_ZONE_CLIPS_CAP} of each, oldest first. The newest pair
 * of other cars in one session always stays: it can be all that makes the track
 * known, and single cars of later sessions would push it out.
 */
function orderAndTrim(clips: readonly PitZoneClip[]): PitZoneClip[] {
  const newestFirst = [...clips].sort((a, b) => compareClips(b, a));
  const others = newestFirst.filter((clip) => clip.by === "other");
  const pair = newestPair(others);
  const single = others.filter((clip) => !pair.includes(clip));

  return [
    ...newestFirst.filter((clip) => clip.by === "player").slice(0, PIT_ZONE_CLIPS_CAP),
    ...pair,
    ...single.slice(0, PIT_ZONE_CLIPS_CAP - pair.length),
  ].sort(compareClips);
}

/** An empty section for a track of this length. */
export function createPitZoneSection(trackLength: string): PitZoneSection {
  return { version: PIT_ZONE_SECTION_VERSION, trackLength, clips: [] };
}

/**
 * The section for a track of `trackLength`: the very one when its length is the
 * same, else without its clips, since a rebuilt track may have moved its pit
 * entry. Unknown keys are kept. Never mutates.
 */
export function applyPitZoneTrackLength(section: PitZoneSection | undefined, trackLength: string): PitZoneSection {
  if (section === undefined) return createPitZoneSection(trackLength);

  return section.trackLength === trackLength ? section : { ...section, trackLength, clips: [] };
}

function isAhead(clip: PitZoneClip, now: number): boolean {
  return Date.parse(clip.at) - now > PIT_ZONE_MAX_AHEAD_MS;
}

/**
 * The section without the clips dated ahead of `now` ({@link PIT_ZONE_MAX_AHEAD_MS}),
 * which a full list would keep in place of every real one; the very one when
 * there are none. Never mutates.
 */
export function dropPitZoneClipsAhead(section: PitZoneSection, now: number): PitZoneSection {
  return section.clips.some((clip) => isAhead(clip, now))
    ? { ...section, clips: section.clips.filter((clip) => !isAhead(clip, now)) }
    : section;
}

/** What {@link foldPitZoneClip} did with a clip. */
export type PitZoneFoldResult =
  { accepted: true; section: PitZoneSection } | { accepted: false; reason: "invalid" | "duplicate" | "stale" };

/**
 * Add one clip to a section: this and {@link foldPitZoneClips} are the only way
 * a clip enters one. A clip that adds
 * nothing to one already there ({@link isDuplicatePitZoneClip}) and one older
 * than all of a full list change nothing, so folding a clip twice is safe,
 * which the store's merge on write rests on. The section is never mutated.
 */
export function foldPitZoneClip(section: PitZoneSection, clip: PitZoneClip): PitZoneFoldResult {
  if (!isPitZoneClip(clip)) return { accepted: false, reason: "invalid" };

  if (section.clips.some((stored) => isDuplicatePitZoneClip(stored, clip))) {
    return { accepted: false, reason: "duplicate" };
  }

  const folded = foldPitZoneClips(section, [clip]);

  return folded.added.length > 0 ? { accepted: true, section: folded.section } : { accepted: false, reason: "stale" };
}

/**
 * Fold several clips in at once, and answer the ones taken: what a merge uses.
 * One by one, the two of a pair ({@link orderAndTrim}) would each be refused by
 * a full list before the other is there. The very section when none is taken.
 */
export function foldPitZoneClips(
  section: PitZoneSection,
  clips: readonly PitZoneClip[],
): { section: PitZoneSection; added: PitZoneClip[] } {
  const fresh: PitZoneClip[] = [];

  for (const clip of clips) {
    if (isPitZoneClip(clip) && ![...section.clips, ...fresh].some((stored) => isDuplicatePitZoneClip(stored, clip))) {
      fresh.push({ ...clip });
    }
  }

  const kept = orderAndTrim([...section.clips, ...fresh]);
  const added = fresh.filter((clip) => kept.includes(clip));

  return added.length > 0 ? { section: { ...section, clips: kept }, added } : { section, added };
}

/** Whether two clips by the player are of two laps: other numbers, or the same ones too far apart ({@link PIT_ZONE_SAME_LAP_MS}). */
function areTwoLaps(a: PitZoneClip, b: PitZoneClip): boolean {
  return (
    a.subSessionId !== b.subSessionId ||
    a.sessionNum !== b.sessionNum ||
    a.lap !== b.lap ||
    apartMs(a, b) > PIT_ZONE_SAME_LAP_MS
  );
}

/**
 * Whether the racing line is known to run through the approach zone: clips of
 * the last 12 months ({@link PIT_ZONE_CLIP_MAX_AGE_MS}) by the player on two
 * laps, or by two other cars in one session. One of each doesn't add up to it.
 *
 * Two of the player's, where one settles a running session: a single one can be
 * a stop that was called off, and saved it would mark an ordinary track. Two
 * others in one session, since strangers' called-off stops would otherwise add
 * up over the months until every track was marked.
 *
 * @param now The caller's clock, epoch ms.
 */
export function isPitZoneClipped(section: PitZoneSection, now: number): boolean {
  const recent = section.clips.filter(
    (clip) => now - Date.parse(clip.at) <= PIT_ZONE_CLIP_MAX_AGE_MS && !isAhead(clip, now),
  );
  const player = recent.filter((clip) => clip.by === "player");
  const others = recent.filter((clip) => clip.by === "other");
  // Against the laps already told apart, not every clip: one between two laps must not hide the second.
  const laps = player.reduce<PitZoneClip[]>(
    (told, clip) => (told.every((lap) => areTwoLaps(lap, clip)) ? [...told, clip] : told),
    [],
  );

  return (
    laps.length >= PIT_ZONE_KNOWN_PLAYER_LAPS ||
    others.some((clip) => {
      const cars = others.filter((other) => isSameSession(clip, other)).map((other) => other.carIdx);

      return new Set(cars).size >= PIT_ZONE_KNOWN_RIVALS;
    })
  );
}

/**
 * Whether a value read from a file is a pit-zone section written by a newer
 * version of this code: carried through a write as it is, never read and never
 * taken for a corrupt one ({@link normalizePitZoneSection} answers `null` for it).
 */
export function isNewerPitZoneSection(raw: unknown): boolean {
  return (
    isPlainObject(raw) &&
    typeof raw.version === "number" &&
    Number.isFinite(raw.version) &&
    raw.version > PIT_ZONE_SECTION_VERSION
  );
}

/**
 * Read a pit-zone section from parsed JSON. `null` when the shape is wrong (not
 * an object, no integer `version` from 1 up, no `trackLength` string, no list
 * of clips) or the version is newer than this code
 * ({@link isNewerPitZoneSection}). A malformed clip is dropped; unknown keys at
 * every level are kept.
 */
export function normalizePitZoneSection(raw: unknown): PitZoneSection | null {
  if (!isPlainObject(raw)) return null;

  const { version, trackLength, clips } = raw;

  if (!isCount(version) || version < 1 || version > PIT_ZONE_SECTION_VERSION) return null;

  if (typeof trackLength !== "string" || !Array.isArray(clips)) return null;

  return {
    ...raw,
    version,
    trackLength,
    clips: orderAndTrim(clips.filter(isPitZoneClip).map((clip) => ({ ...clip }))),
  };
}
