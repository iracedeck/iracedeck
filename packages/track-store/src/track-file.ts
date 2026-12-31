/**
 * The per-track file (issue #1112): its envelope, its location, and how a
 * file read from disk is classified. Reading, merging and writing it are `@iracedeck/shared-file-store`'s
 * (#2111), which goes by the description at the end of this file;
 * the models of its sections, the pit-lane landmarks, the fuel laps (#1081) and
 * the pit-zone clips (#2067), are `@iracedeck/track-data`'s and are never reimplemented here.
 *
 * `%LOCALAPPDATA%\iRaceDeck\Track Data\<sim>\track_<TrackID>.json` holds
 * what iRaceDeck learns about one track of one simulator: the folder is the
 * identity's `sim` (`iracing`), so two sims' track ids never share a name.
 * The file holds a `pitLane`, a `fuel` and a `pitZone` section, any of which may
 * be missing; the envelope carries the track identity as it was when written (the #1081 re-keying rule: the raw names
 * let a file be re-keyed rather than orphaned if the identity scheme
 * changes). The envelope's `version` covers the envelope only — each section
 * versions its own contents, and one written by a newer build is carried
 * through untouched while the others are read and written as usual.
 *
 * Design: `docs/superpowers/specs/2026-09-04-issue-1112-pit-lane-landmarks.md`
 * with its 2026-11-09 amendments, and
 * `docs/superpowers/specs/2026-09-01-issue-1081-fuel-history-persistence.md`.
 */
import { nonBlank, resolveLocalAppData } from "@iracedeck/persisted-file";
import {
  createFileFormat,
  type FileMismatch,
  type NewerFileSections,
  type SharedFileDescription,
  type SharedFileRead,
} from "@iracedeck/shared-file-store";
import {
  type FuelSection,
  isNewerFuelSection,
  isNewerPitLaneSection,
  isNewerPitZoneSection,
  normalizeFuelSection,
  normalizePitLaneSection,
  normalizePitZoneSection,
  type PitLaneSection,
  type PitLaneTrackIdentity,
  pitLaneTrackKey,
  type PitZoneSection,
} from "@iracedeck/track-data";
import { join } from "node:path";

import { FuelSlot } from "./fuel-slot.js";
import { PitLaneSlot } from "./pit-lane-slot.js";
import { PitZoneSlot } from "./pit-zone-slot.js";

/** The envelope version this build writes. */
export const TRACK_FILE_VERSION = 1;

/** The environment variable that replaces the whole track-data directory (development / testing). */
export const TRACK_DATA_DIR_ENV = "IRACEDECK_TRACK_DATA_DIR";

/** The envelope's own fields: what names the track. */
interface TrackFileHead {
  /** The identity's `sim` (`"iracing"`), the same as the folder the file is in. */
  sim: string;
  trackId: number;
  trackName: string;
  trackConfigName: string;
  /** The identity's raw `trackLength` when last written. */
  trackLength: string;
  /** The identity's raw `trackVersion` when last written; informational only. */
  trackVersion: string | null;
}

/** The envelope fields every track file carries, plus any key a newer build added. */
export interface TrackFileEnvelope extends TrackFileHead {
  [key: string]: unknown;
  version: number;
}

/** The sections this build reads, by their key in the file. */
export interface TrackFileSections {
  /** The pit-lane landmarks (#1112). */
  pitLane?: PitLaneSection;
  /** The fuel laps per car (#1081). */
  fuel?: FuelSection;
  /** The cars seen clipping the pit approach zone (#2067). */
  pitZone?: PitZoneSection;
}

/** The slot of each section. */
export interface TrackSlots {
  pitLane: PitLaneSlot;
  fuel: FuelSlot;
  pitZone: PitZoneSlot;
}

/**
 * The file, as read or as written: a section nobody has recorded anything for
 * is missing. Every key this build does not read is carried through every write.
 */
export interface TrackFile extends TrackFileEnvelope, TrackFileSections {}

/**
 * The sections of a file that a newer build wrote, as they were read. Never
 * read as data and never changed; every write puts them back.
 */
export type NewerSections = NewerFileSections<TrackFileSections>;

/** What a read of the track file found (`SharedFileRead`). */
export type TrackFileRead = SharedFileRead<TrackFileHead, Required<TrackFileSections>>;

/** `track_<TrackID>.json`. */
export function trackFileName(trackId: number): string {
  return `track_${trackId}.json`;
}

/**
 * What a `sim` must look like to name a folder: lowercase letters, digits and
 * hyphens, starting with a letter or digit, at most 32 characters. No
 * separator, dot or space can reach the path, and the case is fixed, so a
 * case-insensitive file system never folds two sims into one folder.
 */
const TRACK_SIM_PATTERN = /^[a-z0-9][a-z0-9-]{0,31}$/;

/** Names Windows reserves for devices, in any folder. */
const WINDOWS_RESERVED_NAMES = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/;

/**
 * Whether `sim` is safe as the one path segment of its folder under the track
 * data directory ({@link TRACK_SIM_PATTERN}, and not a Windows device name).
 * The store refuses an identity whose `sim` is not.
 */
export function isTrackDataSim(sim: unknown): sim is string {
  return typeof sim === "string" && TRACK_SIM_PATTERN.test(sim) && !WINDOWS_RESERVED_NAMES.test(sim);
}

/**
 * The folder of one sim's track files: `<directory>\<sim>`.
 *
 * @throws RangeError when `sim` is not {@link isTrackDataSim}.
 */
export function trackSimDirectory(directory: string, sim: string): string {
  if (!isTrackDataSim(sim)) throw new RangeError(`Not a track data sim: ${JSON.stringify(sim)}`);

  return join(directory, sim);
}

/**
 * `<directory>\<sim>\track_<TrackID>.json`.
 *
 * @throws RangeError when `sim` is not {@link isTrackDataSim}.
 */
export function trackFilePath(directory: string, sim: string, trackId: number): string {
  return join(trackSimDirectory(directory, sim), trackFileName(trackId));
}

export interface ResolveTrackDataDirectoryOptions {
  env: Record<string, string | undefined>;
}

/**
 * `%LOCALAPPDATA%\iRaceDeck\Track Data`, one folder for every deck host; the
 * store keeps each sim's files in a subfolder named for it.
 * Deliberately NOT per ecosystem, unlike the settings and replay stores: a pit
 * lane is a fact about a track, not about which deck is attached, and per-host
 * copies would relearn it on every switch (spec decision 3). Two plugin
 * processes may therefore write one file; the store merges on every write.
 * Hence no `platform` option. `IRACEDECK_TRACK_DATA_DIR` replaces the whole
 * directory.
 */
export function resolveTrackDataDirectory({ env }: ResolveTrackDataDirectoryOptions): string {
  return nonBlank(env[TRACK_DATA_DIR_ENV]) ?? join(resolveLocalAppData(env), "iRaceDeck", "Track Data");
}

/**
 * Why a file must not be merged with the session's track.
 *
 * - `foreign` — its own key fields name another track: the envelope's
 *   TrackID, or a non-empty envelope `sim`, differs from the identity's. It
 *   is not this track's file at all, whatever its folder and name say: never
 *   read as data, never written over.
 * - `renamed` — the same sim and TrackID under another `trackName` or
 *   `trackConfigName`: the sim renamed the track or its configuration. Not
 *   read as data, since its landmarks were learned under the old names; the
 *   store's next write preserves it aside and starts the file afresh, so a
 *   renamed track keeps learning and the old file can still be re-keyed by
 *   hand (the raw names in the envelope exist for that).
 */
export type TrackFileMismatch = FileMismatch;

/**
 * Whether a stored name is the sim's. Builds before #1916 could store U+FFFD in
 * place of a letter outside ASCII, so it stands for any one such letter: the
 * track was not renamed, and what was learned about it still holds.
 */
function isSameName(stored: string, current: string): boolean {
  return (
    stored.length === current.length &&
    stored.split("").every((letter, i) => letter === current[i] || (letter === "\ufffd" && current[i] > "\x7f"))
  );
}

/**
 * Why a file must not be merged with the session's track
 * ({@link TrackFileMismatch}), or `null` when it may. An envelope with no
 * `sim` (read as `""`) is judged by the rest: the folder already names the
 * sim. The key fields are checked first, so a file that differs in those and
 * in a name is `foreign`.
 */
export function trackFileMismatch(file: TrackFileHead, track: PitLaneTrackIdentity): TrackFileMismatch | null {
  if (file.trackId !== track.trackId) {
    return { kind: "foreign", reason: `trackId ${file.trackId} is not ${track.trackId}` };
  }

  if (file.sim !== "" && file.sim !== track.sim) {
    return { kind: "foreign", reason: `sim "${file.sim}" is not "${track.sim}"` };
  }

  if (!isSameName(file.trackName, track.trackName)) {
    return { kind: "renamed", reason: `trackName "${file.trackName}" is not "${track.trackName}"` };
  }

  // The same builds could store no name for a configuration named by a number
  // alone (`300`); the TrackID above already names the configuration.
  const lostNumber = file.trackConfigName === "" && /^\d+$/.test(track.trackConfigName);

  if (!lostNumber && !isSameName(file.trackConfigName, track.trackConfigName)) {
    return {
      kind: "renamed",
      reason: `trackConfigName "${file.trackConfigName}" is not "${track.trackConfigName}"`,
    };
  }

  return null;
}

/** The files whose temps (`track_<id>.json.<pid>.tmp`) the stale-temp sweep may remove, and nothing else. */
const TRACK_FILE = /^track_\d+\.json$/;

/**
 * The track file as the engine reads and writes it. A section added to
 * {@link TrackFileSections} does not compile until it has its entry in
 * `sections` and its slot in {@link TrackSlots}.
 */
export const TRACK_FILE_DESCRIPTION: SharedFileDescription<
  PitLaneTrackIdentity,
  TrackFileHead,
  Required<TrackFileSections>,
  TrackSlots
> = {
  version: TRACK_FILE_VERSION,
  head: {
    keys: { sim: true, trackId: true, trackName: true, trackConfigName: true, trackLength: true, trackVersion: true },
    // Lenient on the informational fields (`sim`, `trackLength`,
    // `trackVersion`), which every write takes from the session's identity
    // anyway; strict on the identity it checks, since a file it cannot
    // identify is one it must not merge.
    read(raw) {
      const { trackId, trackName, trackConfigName } = raw;

      if (typeof trackId !== "number" || !Number.isInteger(trackId)) return { error: "no trackId" };

      if (typeof trackName !== "string" || typeof trackConfigName !== "string") return { error: "no track name" };

      return {
        head: {
          sim: typeof raw.sim === "string" ? raw.sim : "",
          trackId,
          trackName,
          trackConfigName,
          trackLength: typeof raw.trackLength === "string" ? raw.trackLength : "",
          trackVersion: typeof raw.trackVersion === "string" ? raw.trackVersion : null,
        },
      };
    },
    build: (track) => ({
      sim: track.sim,
      trackId: track.trackId,
      trackName: track.trackName,
      trackConfigName: track.trackConfigName,
      trackLength: track.trackLength,
      trackVersion: track.trackVersion,
    }),
    compare: trackFileMismatch,
  },
  sections: {
    pitLane: {
      label: "pit-lane",
      isNewer: isNewerPitLaneSection,
      normalize: normalizePitLaneSection,
      createSlot: (track, now) => new PitLaneSlot(track, now),
    },
    fuel: {
      label: "fuel",
      isNewer: isNewerFuelSection,
      normalize: normalizeFuelSection,
      createSlot: () => new FuelSlot(),
    },
    pitZone: {
      label: "pit-zone",
      isNewer: isNewerPitZoneSection,
      normalize: normalizePitZoneSection,
      createSlot: (track, now) => new PitZoneSlot(track, now),
    },
  },
  locate: (track) => ({ folders: [track.sim], fileName: trackFileName(track.trackId) }),
  names: { folders: [isTrackDataSim], file: (name) => TRACK_FILE.test(name) },
  // track-data's one definition of a changed identity, the one the learner reloads on.
  identityKey: pitLaneTrackKey,
  texts: {
    data: "track data",
    subject: "track",
    refusedFolder: (sim) =>
      `Track data for sim ${JSON.stringify(sim)} is not stored: a sim must be lowercase letters, digits and hyphens to name its folder`,
  },
};

const format = createFileFormat<PitLaneTrackIdentity, TrackFileHead, Required<TrackFileSections>>(
  TRACK_FILE_DESCRIPTION,
);

/** Classify the text of a track file (everything {@link TrackFileRead} names but `absent` and `unreadable`). */
export const parseTrackFile = format.parse;

/**
 * Read and classify the track file at `path`. `readText` is the IO seam
 * (`readFileSync(path, "utf-8")`).
 */
export const readTrackFile = format.read;

/**
 * The file to write: the envelope from the session's identity (its `sim`
 * included), the sections, and every key of `base` this build does not read,
 * carried through after them.
 */
export const buildTrackFile = format.build;

/** The file as compact JSON, with the sections a newer build wrote put back as they were read. */
export const serializeTrackFile = format.serialize;
