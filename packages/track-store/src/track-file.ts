/**
 * The per-track file (issue #1112): its envelope, its location, and how a
 * file read from disk is classified. Persistence lives in `track-store.ts`;
 * the models of its two sections, the pit-lane landmarks and the fuel laps
 * (#1081), are `@iracedeck/track-data`'s and are never reimplemented here.
 *
 * `%LOCALAPPDATA%\iRaceDeck\Track Data\<sim>\track_<TrackID>.json` holds
 * what iRaceDeck learns about one track of one simulator: the folder is the
 * identity's `sim` (`iracing`), so two sims' track ids never share a name.
 * The file holds a `pitLane` and a `fuel` section, either of which may be
 * missing; the envelope carries the track identity as it was when written (the #1081 re-keying rule: the raw names
 * let a file be re-keyed rather than orphaned if the identity scheme
 * changes). The envelope's `version` covers the envelope only — each section
 * versions its own contents, and one written by a newer build is carried
 * through untouched while the other is read and written as usual.
 *
 * Design: `docs/superpowers/specs/2026-09-04-issue-1112-pit-lane-landmarks.md`
 * with its 2026-11-09 amendments, and
 * `docs/superpowers/specs/2026-09-01-issue-1081-fuel-history-persistence.md`.
 */
import { nonBlank, resolveLocalAppData } from "@iracedeck/persisted-file";
import {
  type FuelSection,
  isNewerFuelSection,
  isNewerPitLaneSection,
  normalizeFuelSection,
  normalizePitLaneSection,
  type PitLaneSection,
  type PitLaneTrackIdentity,
} from "@iracedeck/track-data";
import { join } from "node:path";

/** The envelope version this build writes. */
export const TRACK_FILE_VERSION = 1;

/** The environment variable that replaces the whole track-data directory (development / testing). */
export const TRACK_DATA_DIR_ENV = "IRACEDECK_TRACK_DATA_DIR";

/** The envelope fields every track file carries, plus any key a newer build added. */
export interface TrackFileEnvelope {
  [key: string]: unknown;
  version: number;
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

/** The sections this build reads, by their key in the file. */
export interface TrackFileSections {
  /** The pit-lane landmarks (#1112). */
  pitLane?: PitLaneSection;
  /** The fuel laps per car (#1081). */
  fuel?: FuelSection;
}

/** A section's key in the file. */
export type TrackSectionName = keyof TrackFileSections;

/** Every {@link TrackSectionName}, in the order the sections are written. */
export const TRACK_SECTION_NAMES = ["pitLane", "fuel"] as const satisfies readonly TrackSectionName[];

/**
 * The file, as read or as written: a section nobody has recorded anything for
 * is missing. Every key this build does not read is carried through every write.
 */
export interface TrackFile extends TrackFileEnvelope, TrackFileSections {}

/**
 * The sections of a file that a newer build wrote, as they were read. Never
 * read as data and never changed; every write puts them back.
 */
export type NewerSections = Partial<Record<TrackSectionName, { version: number; raw: unknown }>>;

/**
 * What a read of the track file found.
 *
 * - `absent` — no file.
 * - `unreadable` — the file exists but could not be read (a lock, a
 *   permission): never write over it, try again later.
 * - `corrupt` — not JSON, or not a track file: preserve it aside, never
 *   overwrite or delete it.
 * - `newerVersion` — the envelope is a newer build's: never write.
 * - `ok` — a file this build reads. A section a newer build wrote is in
 *   `newer` and not in `file`, so one section never blocks the other (#1081).
 */
export type TrackFileRead =
  | { kind: "absent" }
  | { kind: "unreadable"; error: unknown }
  | { kind: "corrupt"; error: unknown }
  | { kind: "newerVersion"; version: number }
  | { kind: "ok"; file: TrackFile; newer: NewerSections };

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

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorCode(error: unknown): unknown {
  return typeof error === "object" && error !== null ? (error as NodeJS.ErrnoException).code : undefined;
}

/** How each section is told from a newer build's and read; `normalize` answers `null` for a malformed one. */
const SECTION_READERS: {
  readonly [K in TrackSectionName]: {
    isNewer(raw: unknown): boolean;
    normalize(raw: unknown): Required<TrackFileSections>[K] | null;
  };
} = {
  pitLane: { isNewer: isNewerPitLaneSection, normalize: normalizePitLaneSection },
  fuel: { isNewer: isNewerFuelSection, normalize: normalizeFuelSection },
};

/** One section of a parsed file: missing, a newer build's, malformed or read. */
function readSection<K extends TrackSectionName>(
  name: K,
  raw: unknown,
):
  | { kind: "missing" }
  | { kind: "newer"; version: number }
  | { kind: "malformed" }
  | { kind: "ok"; section: Required<TrackFileSections>[K] } {
  if (raw === undefined) return { kind: "missing" };

  const reader = SECTION_READERS[name];

  if (reader.isNewer(raw)) return { kind: "newer", version: (raw as { version: number }).version };

  const section = reader.normalize(raw);

  return section === null ? { kind: "malformed" } : { kind: "ok", section };
}

/**
 * Classify the text of a track file (everything {@link TrackFileRead} names
 * but `absent` and `unreadable`, which only IO can tell). A leading BOM is
 * tolerated. Lenient on the informational envelope fields (`sim`,
 * `trackLength`, `trackVersion`), which the store rewrites from the session's
 * identity anyway; strict on the identity it checks (`trackId`, `trackName`,
 * `trackConfigName`), since a file it cannot identify is one it must not merge.
 */
export function parseTrackFile(text: string): Exclude<TrackFileRead, { kind: "absent" } | { kind: "unreadable" }> {
  const body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  let raw: unknown;

  try {
    raw = JSON.parse(body);
  } catch (error: unknown) {
    return { kind: "corrupt", error };
  }

  if (!isPlainObject(raw)) return { kind: "corrupt", error: new Error("not a JSON object") };

  const { version } = raw;

  if (typeof version !== "number" || !Number.isInteger(version) || version < 1) {
    return { kind: "corrupt", error: new Error("no envelope version") };
  }

  if (version > TRACK_FILE_VERSION) return { kind: "newerVersion", version };

  if (typeof raw.trackId !== "number" || !Number.isInteger(raw.trackId)) {
    return { kind: "corrupt", error: new Error("no trackId") };
  }

  if (typeof raw.trackName !== "string" || typeof raw.trackConfigName !== "string") {
    return { kind: "corrupt", error: new Error("no track name") };
  }

  const sections: TrackFileSections = {};
  const newer: NewerSections = {};
  const read = <K extends TrackSectionName>(name: K): boolean => {
    const result = readSection(name, raw[name]);

    if (result.kind === "newer") newer[name] = { version: result.version, raw: raw[name] };
    else if (result.kind === "ok") sections[name] = result.section;

    return result.kind !== "malformed";
  };

  // A malformed section makes the whole file corrupt: it is preserved aside and started afresh.
  for (const name of TRACK_SECTION_NAMES) {
    if (!read(name)) return { kind: "corrupt", error: new Error(`malformed ${name} section`) };
  }

  // Every envelope key this build does not read rides along.
  const rest = Object.fromEntries(Object.entries(raw).filter(([key]) => !isKnownKey(key)));

  return {
    kind: "ok",
    file: {
      ...rest,
      version,
      sim: typeof raw.sim === "string" ? raw.sim : "",
      trackId: raw.trackId,
      trackName: raw.trackName,
      trackConfigName: raw.trackConfigName,
      trackLength: typeof raw.trackLength === "string" ? raw.trackLength : "",
      trackVersion: typeof raw.trackVersion === "string" ? raw.trackVersion : null,
      ...sections,
    },
    newer,
  };
}

/**
 * Read and classify the track file at `path`. `readText` is the IO seam
 * (`readFileSync(path, "utf-8")`); an `ENOENT` is `absent`, any other error
 * `unreadable`.
 */
export function readTrackFile(path: string, readText: (path: string) => string): TrackFileRead {
  let text: string;

  try {
    text = readText(path);
  } catch (error: unknown) {
    return errorCode(error) === "ENOENT" ? { kind: "absent" } : { kind: "unreadable", error };
  }

  return parseTrackFile(text);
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
export type TrackFileMismatch = { kind: "foreign" | "renamed"; reason: string };

/**
 * Why a file must not be merged with the session's track
 * ({@link TrackFileMismatch}), or `null` when it may. An envelope with no
 * `sim` (read as `""`) is judged by the rest: the folder already names the
 * sim. The key fields are checked first, so a file that differs in those and
 * in a name is `foreign`.
 */
export function trackFileMismatch(file: TrackFile, track: PitLaneTrackIdentity): TrackFileMismatch | null {
  if (file.trackId !== track.trackId) {
    return { kind: "foreign", reason: `trackId ${file.trackId} is not ${track.trackId}` };
  }

  if (file.sim !== "" && file.sim !== track.sim) {
    return { kind: "foreign", reason: `sim "${file.sim}" is not "${track.sim}"` };
  }

  if (file.trackName !== track.trackName) {
    return { kind: "renamed", reason: `trackName "${file.trackName}" is not "${track.trackName}"` };
  }

  if (file.trackConfigName !== track.trackConfigName) {
    return {
      kind: "renamed",
      reason: `trackConfigName "${file.trackConfigName}" is not "${track.trackConfigName}"`,
    };
  }

  return null;
}

/** The keys this build reads and writes itself: the envelope's and the sections'. */
const KNOWN_KEYS: ReadonlySet<string> = new Set([
  "version",
  "sim",
  "trackId",
  "trackName",
  "trackConfigName",
  "trackLength",
  "trackVersion",
  ...TRACK_SECTION_NAMES,
]);

function isKnownKey(key: string): boolean {
  return KNOWN_KEYS.has(key);
}

/**
 * The file to write: the envelope from the session's identity (its `sim`
 * included), the sections (`pitLane`'s `trackVersion` stamped by the store
 * from the identity), and every key of `base` this build does not read,
 * carried through after them.
 */
export function buildTrackFile(
  base: TrackFile | undefined,
  track: PitLaneTrackIdentity,
  sections: TrackFileSections,
): TrackFile {
  const file: TrackFile = {
    version: TRACK_FILE_VERSION,
    sim: track.sim,
    trackId: track.trackId,
    trackName: track.trackName,
    trackConfigName: track.trackConfigName,
    trackLength: track.trackLength,
    trackVersion: track.trackVersion,
    ...sections,
  };

  if (base !== undefined) {
    for (const [key, value] of Object.entries(base)) {
      if (!isKnownKey(key)) file[key] = value;
    }
  }

  return file;
}

/**
 * The file as compact JSON, with the sections a newer build wrote put back as
 * they were read, whatever `file` holds under their names.
 */
export function serializeTrackFile(file: TrackFile, newer: NewerSections = {}): string {
  const carried = Object.entries(newer).map(([name, section]) => [name, section.raw]);

  return JSON.stringify({ ...file, ...Object.fromEntries(carried) }) + "\n";
}
