/**
 * The per-track store (issue #1112): a process singleton and the only owner
 * of `%LOCALAPPDATA%\iRaceDeck\Track Data\<sim>\track_<TrackID>.json`. The
 * folder is the identity's `sim`, so the tracks of two simulators never share
 * a file even when their ids collide; the store is told no sim of its own.
 *
 * It persists what the translator learns about a track, a section each: the
 * pit-lane landmarks, and the player's fuel laps per car (#1081). The
 * translator publishes each accepted edge as `pitLane.landmarkLearned` and
 * each valid lap as `fuel.lapRecorded`; the plugin hands the payloads to
 * {@link TrackStore.recordSample} and {@link TrackStore.recordFuelLap}, which
 * fold them with `@iracedeck/track-data`'s models — the ones the translator
 * uses, never a copy — and schedule a write. At session start the plugin seeds
 * the translator from {@link TrackStore.load} and
 * {@link TrackStore.loadFuelLaps}. This module owns the file; what happens
 * inside a section is its slot's (`pit-lane-slot.ts`, `fuel-slot.ts`).
 *
 * The folder is shared by every deck host (spec decision 3), so two plugin
 * processes may write one file. Every write therefore re-reads the file and
 * re-folds this process's own recent samples and laps into what it finds,
 * instead of writing its in-memory copy over the other process's: folding is
 * idempotent (a duplicate under a minute apart is skipped, one older than a
 * full window is stale), so re-folding what is already on disk changes
 * nothing. Nothing but a track rebuild ever removes a landmark sample, and
 * nothing removes a lap, which
 * is what makes a merge on write safe here where the replay store had to go
 * per ecosystem. The same re-fold heals the one race left: another process
 * renaming its write between this process's read and its rename drops this
 * process's samples from the file; the settle check one debounce after every
 * write re-reads the file and writes again when any of its own samples is
 * missing.
 *
 * The file operations are `@iracedeck/persisted-file`'s (#1741), the ones
 * every store shares: the atomic replace (`writeFileAtomicSync`, temp file +
 * rename), `preserveAside` for a corrupt file, moved aside as
 * `track_<id>.corrupt-<iso>.json` in its sim's folder and never overwritten or
 * deleted (and, the same way, the track's file under the names the sim used
 * before renaming it, as `track_<id>.mismatch-<iso>.json`), the stale-temp
 * sweep and the `WRITE_RETRY_DELAYS_MS` schedule. This store passes them its
 * own policy: a free aside name, the original kept after a copy, and a re-read
 * before the move. The rest is its own: a trailing debounce capped by a max
 * wait, failed writes retried and kept for the shutdown flush, a file written
 * by a newer build or for another track never written. IO is synchronous: the
 * file is a few kilobytes, written at most a few times a minute, and a
 * synchronous read-merge-rename leaves no await in which this process could
 * interleave with itself. Compact JSON.
 */
import type { ILogger } from "@iracedeck/logger";
import {
  nodePersistedFileIo,
  type PersistedFileIo,
  preserveAside,
  sweepStaleTemps,
  WRITE_RETRY_DELAYS_MS,
  writeFileAtomicSync,
} from "@iracedeck/persisted-file";
import {
  FUEL_LAPS_UNAVAILABLE,
  type FuelCarIdentity,
  type FuelHistoryLap,
  isFuelCarIdentity,
  PIT_LANE_LANDMARK_NAMES,
  PIT_LANE_SECTION_UNAVAILABLE,
  type PitLaneLandmarkName,
  type PitLaneLandmarkSample,
  type PitLaneSection,
  type PitLaneTrackIdentity,
  pitLaneTrackKey,
} from "@iracedeck/track-data";
import { basename, join } from "node:path";

import { FuelSlot } from "./fuel-slot.js";
import { PitLaneSlot } from "./pit-lane-slot.js";
import type { SectionSlot } from "./section-slot.js";
import {
  buildTrackFile,
  isTrackDataSim,
  type NewerSections,
  readTrackFile,
  serializeTrackFile,
  TRACK_SECTION_NAMES,
  type TrackFile,
  trackFileMismatch,
  trackFileName,
  type TrackFileRead,
  type TrackFileSections,
  type TrackSectionName,
  trackSimDirectory,
} from "./track-file.js";

/** Trailing debounce for a track's write: a burst of edges (a pit cycle's four) lands as one file. */
export const TRACK_STORE_WRITE_DEBOUNCE_MS = 2_000;

/** The longest an unsaved sample waits for the disk, however many follow it. */
export const TRACK_STORE_WRITE_MAX_WAIT_MS = 10_000;

/**
 * A temp file older than this is removed on init even when its pid names a
 * running process: no write takes ten minutes, so the pid has been reused.
 */
export const TRACK_STORE_STALE_TEMP_MS = 10 * 60_000;

/** The `pitLane.landmarkLearned` payload as the store reads it; its `summary` is not read. */
export interface TrackStoreSampleInput {
  track: PitLaneTrackIdentity;
  landmark: PitLaneLandmarkName;
  sample: PitLaneLandmarkSample;
}

/** The `fuel.lapRecorded` payload. */
export interface TrackStoreFuelLapInput {
  track: PitLaneTrackIdentity;
  car: FuelCarIdentity;
  lap: FuelHistoryLap;
}

export interface TrackStore {
  /** The track data root; each sim's `track_*.json` files are in `<directory>\<sim>`. */
  readonly directory: string;
  /**
   * The track's pit-lane section, for seeding the translator: the file
   * (read once per track, then cached) brought to the session's track length
   * (`applyTrackLength`, a rebuild when it differs) with this process's
   * samples not yet written folded in. A copy. `null` when nothing is known:
   * no file, a file of another track (logged once, never written over), the
   * track's file under the names it had before the sim renamed it (set aside
   * by the next write, never by a load), a newer build's file, or one that
   * cannot be parsed — and no sample
   * recorded meanwhile — and for an identity whose `sim` cannot name a
   * folder (`isTrackDataSim`; warned once). `PIT_LANE_SECTION_UNAVAILABLE`
   * when the file exists but cannot be read right now (a lock, a permission,
   * a scanner): the learner asks again later, and that later load holds this
   * process's samples recorded meanwhile, folded in as always.
   * SYNCHRONOUS, and never throws.
   */
  load(track: PitLaneTrackIdentity): PitLaneSection | null | typeof PIT_LANE_SECTION_UNAVAILABLE;
  /**
   * Fold one accepted sample (the `pitLane.landmarkLearned` payload) into the
   * track's section and schedule a write. Returns whether the fold accepted
   * it; a duplicate, a stale or a malformed sample, or one whose identity's
   * `sim` cannot name a folder (warned once), changes nothing. Never throws.
   */
  recordSample(input: TrackStoreSampleInput): boolean;
  /**
   * The stored fuel laps of a car at the track, oldest first, with this
   * process's laps not yet written among them: the seed of the translator's
   * fuel history. A copy. `null` when there are none, by the rules of
   * {@link load}; `FUEL_LAPS_UNAVAILABLE` when the file cannot be read right
   * now. SYNCHRONOUS, and never throws.
   */
  loadFuelLaps(
    track: PitLaneTrackIdentity,
    car: FuelCarIdentity,
  ): FuelHistoryLap[] | null | typeof FUEL_LAPS_UNAVAILABLE;
  /**
   * Add one lap (the `fuel.lapRecorded` payload) to the car's stored laps and
   * schedule a write. Returns whether it was new; a duplicate, a stale or a
   * malformed lap changes nothing. Never throws.
   */
  recordFuelLap(input: TrackStoreFuelLapInput): boolean;
  /**
   * Write every pending track SYNCHRONOUSLY, merged as any write is, for
   * `process.on("exit")`. Clears the timers; the store stays usable.
   */
  flushSync(): void;
}

export interface TrackStoreOptions {
  /** The track data root, `resolveTrackDataDirectory({ env: process.env })`; each sim's files go in a subfolder. */
  directory: string;
  logger: ILogger;
  /** Clock, for `updatedAt`, the debounce and the corrupt-aside name (test hook). */
  now?: () => Date;
  /** Trailing debounce; default {@link TRACK_STORE_WRITE_DEBOUNCE_MS}. */
  debounceMs?: number;
  /** The most an unsaved sample waits; default {@link TRACK_STORE_WRITE_MAX_WAIT_MS}. */
  maxWaitMs?: number;
  /** Retry schedule after a failed write; default `@iracedeck/persisted-file`'s `WRITE_RETRY_DELAYS_MS`. */
  retryDelaysMs?: readonly number[];
  /**
   * File operations, the store's own and those of the persisted-file
   * primitives it calls; default `nodePersistedFileIo` (test hook: fail,
   * count or interleave them).
   */
  io?: PersistedFileIo;
  /** The pid in this process's temp-file names; default `process.pid` (test hook: two stores as two processes). */
  pid?: number;
}

/** Why a whole file is not used and never written: another track's, or a newer build's. */
type Refusal = "foreign" | "newerVersion";

/**
 * Why a file is preserved aside before a write replaces it, which names the
 * aside `track_<id>.<suffix>-<iso>.json`: `corrupt` (not a track file this
 * build reads) or `mismatch` (this track's file under the names the sim used
 * before a rename).
 */
type AsideReason = { suffix: "corrupt" } | { suffix: "mismatch"; mismatch: string };

interface TrackEntry {
  /** `<directory>\<sim>\track_<id>.json`; its temp file and its asides live beside it. */
  path: string;
  /** `<sim>/track_<id>.json`, for log lines. */
  label: string;
  /** The session's identity, as last passed to `load` or `recordSample`. */
  identity: PitLaneTrackIdentity;
  /** The file as last read or written, when it is this track's and this build reads it. */
  base: TrackFile | undefined;
  /** The sections of the file a newer build wrote: not used, and put back by every write. */
  newer: NewerSections;
  /** A read has classified the file (anything but unreadable): `load` serves from memory. */
  read: boolean;
  /** Why the file on disk is not used, when it is not. */
  refusal: Refusal | null;
  /**
   * The file on disk is this track's (same sim and TrackID) under another
   * name or configuration: why, for the log. Not used as data; the next save
   * sets it aside and writes afresh. `null` otherwise.
   */
  renamed: string | null;
  /** Each section in memory, with this process's own records of it. */
  slots: { readonly pitLane: PitLaneSlot; readonly fuel: FuelSlot };
  /** When the first record not yet on disk came in; read only while {@link isDirty}. */
  firstDirtyAt: number;
  /** The settle check after a write is due. */
  verifyPending: boolean;
  retryAttempt: number;
  timer?: ReturnType<typeof setTimeout>;
  /** Once-warnings already given for this track. */
  warned: Set<string>;
}

type WriteMode = "save" | "verify";

/** How often a write re-classifies a file that changed under it before it gives up until the retry. */
const RECLASSIFY_ATTEMPTS = 3;
type WriteOutcome = "done" | "unchanged" | "refused" | "retry";

/** Per store, clears its timers without writing; used by {@link _resetTrackStore}. */
const timerCleaners = new WeakMap<TrackStore, () => void>();

/** The files whose temps (`track_<id>.json.<pid>.tmp`) the stale-temp sweep may remove, and nothing else. */
const TRACK_FILE = /^track_\d+\.json$/;

/** The key of a track's entry: its sim and its id, which are what name its file. */
function entryKey(track: PitLaneTrackIdentity): string {
  return `${track.sim}/${track.trackId}`;
}

/** What each section is called in a log line. */
const SECTION_LABELS: Readonly<Record<TrackSectionName, string>> = { pitLane: "pit-lane", fuel: "fuel" };

function slotsOf(entry: TrackEntry): readonly SectionSlot[] {
  return TRACK_SECTION_NAMES.map((name) => entry.slots[name]);
}

/** Whether any section holds a record not yet on disk. */
function isDirty(entry: TrackEntry): boolean {
  return slotsOf(entry).some((slot) => slot.dirty);
}

function clearDirty(entry: TrackEntry): void {
  for (const slot of slotsOf(entry)) slot.dirty = false;
}

/** Rebuild every section in memory from the entry's base. */
function rebase(entry: TrackEntry): void {
  entry.slots.pitLane.rebase(entry.base?.pitLane);
  entry.slots.fuel.rebase(entry.base?.fuel);
}

export function createTrackStore(opts: TrackStoreOptions): TrackStore {
  const { directory, logger } = opts;
  const now = opts.now ?? (() => new Date());
  const debounceMs = opts.debounceMs ?? TRACK_STORE_WRITE_DEBOUNCE_MS;
  const maxWaitMs = opts.maxWaitMs ?? TRACK_STORE_WRITE_MAX_WAIT_MS;
  const retryDelaysMs = opts.retryDelaysMs ?? WRITE_RETRY_DELAYS_MS;
  const io = opts.io ?? nodePersistedFileIo;
  const pid = opts.pid ?? process.pid;
  const entries = new Map<string, TrackEntry>();
  /** The refused `sim` values already warned about. */
  const warnedSims = new Set<string>();

  removeStaleTempFiles();

  /**
   * Remove temp files a crashed process left behind, in every sim's folder
   * present: only names of this store's own pattern, and only when their pid
   * is not a running process or they are older than
   * {@link TRACK_STORE_STALE_TEMP_MS} — another live plugin process may be
   * mid-write in the same folder. Our own pid at init is a previous
   * process's: this one has not written yet. Nothing at the root, and no
   * folder whose name is not a sim's, is touched.
   */
  function removeStaleTempFiles(): void {
    let sims: string[];

    try {
      sims = io.readdir(directory).filter(isTrackDataSim);
    } catch {
      return; // no folder yet, or unreadable — nothing to clean
    }

    for (const sim of sims) removeStaleTempFilesIn(sim);
  }

  function removeStaleTempFilesIn(sim: string): void {
    // A file named like a sim, or an unreadable folder, lists nothing to clean.
    const swept = sweepStaleTemps({
      directory: trackSimDirectory(directory, sim),
      base: (fileName) => TRACK_FILE.test(fileName),
      variants: ["plain"],
      liveWriters: { ownPid: pid, staleAfterMs: TRACK_STORE_STALE_TEMP_MS, now: now() },
      io,
    });

    // Another live writer's young temp (`kept`) is not logged.
    for (const { name, outcome, error } of swept) {
      if (outcome === "removed") logger.debug(`Removed a stale track-data temp file: ${sim}/${name}`);
      else if (outcome === "failed") {
        logger.debug(`Stale track-data temp file ${sim}/${name} could not be removed: ${String(error)}`);
      }
    }
  }

  function warnOnce(entry: TrackEntry, key: string, message: string): void {
    if (entry.warned.has(key)) {
      logger.debug(message);

      return;
    }

    entry.warned.add(key);
    logger.warn(message);
  }

  /**
   * Take a read of the file into the entry: the base it now merges onto, and
   * why the file is refused when it is. A `corrupt` file and a `renamed` one
   * (this track's under its old names) are no base; only a write moves them
   * aside. An `unreadable` one changes nothing.
   */
  function absorb(entry: TrackEntry, result: TrackFileRead): "use" | "corrupt" | "renamed" | "unreadable" | "refused" {
    const name = entry.label;
    let verdict: "use" | "corrupt" | "renamed" | "refused";

    if (result.kind === "unreadable") {
      logger.debug(`Track data file ${name} could not be read: ${String(result.error)}`);

      return "unreadable";
    }

    entry.renamed = null;
    entry.newer = {};

    switch (result.kind) {
      case "absent":
        entry.base = undefined;
        entry.refusal = null;
        verdict = "use";
        break;
      case "corrupt":
        entry.base = undefined;
        entry.refusal = null;
        verdict = "corrupt";
        logger.debug(`Track data file ${name} is not valid: ${String(result.error)}`);
        break;
      case "newerVersion":
        entry.base = undefined;
        entry.refusal = result.kind;
        verdict = "refused";
        warnOnce(
          entry,
          result.kind,
          `Track data file ${name} was written by a newer version of iRaceDeck (file version ${result.version}); it is not read and never written`,
        );
        break;
      case "ok": {
        const mismatch = trackFileMismatch(result.file, entry.identity);

        if (mismatch === null) {
          entry.base = result.file;
          entry.newer = result.newer;
          entry.refusal = null;
          verdict = "use";
          warnNewerSections(entry);
        } else if (mismatch.kind === "renamed") {
          entry.base = undefined;
          entry.refusal = null;
          entry.renamed = mismatch.reason;
          verdict = "renamed";
          logger.debug(
            `Track data file ${name} was written under another name (${mismatch.reason}); it is not read, and the next write preserves it aside`,
          );
        } else {
          entry.base = undefined;
          entry.refusal = "foreign";
          verdict = "refused";
          warnOnce(
            entry,
            `foreign:${mismatch.reason}`,
            `Track data file ${name} belongs to another track (${mismatch.reason}); it is not read and never written`,
          );
        }

        break;
      }
    }

    entry.read = true;
    rebase(entry);

    return verdict;
  }

  /** One section of the file is a newer build's: say so once, since the rest is used as usual. */
  function warnNewerSections(entry: TrackEntry): void {
    for (const name of TRACK_SECTION_NAMES) {
      const section = entry.newer[name];

      if (section === undefined) continue;

      warnOnce(
        entry,
        `newer:${name}`,
        `The ${SECTION_LABELS[name]} section of track data file ${entry.label} was written by a newer version of iRaceDeck (section version ${section.version}); it is not read and is kept as it is`,
      );
    }
  }

  /**
   * Whether the identity's `sim` can name a folder; one that cannot is
   * refused, with a warn once per value per process.
   */
  function acceptsSim(track: PitLaneTrackIdentity): boolean {
    if (isTrackDataSim(track.sim)) return true;

    const sim = String(track.sim);
    const message = `Track data for sim ${JSON.stringify(sim)} is not stored: a sim must be lowercase letters, digits and hyphens to name its folder`;

    if (warnedSims.has(sim)) logger.debug(message);
    else {
      warnedSims.add(sim);
      logger.warn(message);
    }

    return false;
  }

  /**
   * The entry for a track (keyed by its sim and id), created on first use; an
   * identity that changed (a rebuilt track's length, a renamed configuration)
   * is taken and the file is re-read on next use. Own samples of another
   * track length are dropped: they belong to the old geometry. The caller has
   * checked the sim ({@link acceptsSim}).
   */
  function entryFor(track: PitLaneTrackIdentity): TrackEntry {
    const key = entryKey(track);
    let entry = entries.get(key);

    if (entry === undefined) {
      const folder = trackSimDirectory(directory, track.sim);

      entry = {
        path: join(folder, trackFileName(track.trackId)),
        label: `${track.sim}/${trackFileName(track.trackId)}`,
        identity: { ...track },
        base: undefined,
        newer: {},
        read: false,
        refusal: null,
        renamed: null,
        slots: { pitLane: new PitLaneSlot({ ...track }, now), fuel: new FuelSlot() },
        firstDirtyAt: 0,
        verifyPending: false,
        retryAttempt: 0,
        warned: new Set(),
      };
      entries.set(key, entry);

      return entry;
    }

    // track-data's one definition of a changed identity, the one the learner reloads on.
    if (pitLaneTrackKey(entry.identity) !== pitLaneTrackKey(track)) {
      entry.identity = { ...track };

      for (const slot of slotsOf(entry)) slot.setIdentity(entry.identity);

      entry.read = false;
      rebase(entry);
    }

    return entry;
  }

  function ensureRead(entry: TrackEntry): void {
    if (!entry.read)
      absorb(
        entry,
        readTrackFile(entry.path, (path) => io.readBytes(path).toString("utf-8")),
      );
  }

  /**
   * Preserve a file a write is about to replace under another name, through
   * `preserveAside`: a corrupt one, or this track's file under the names the
   * sim used before a rename (`reason`, which names the aside). `classified`
   * is the content that was read and judged so (`expectBytes`): the file is
   * re-read first and moved only while it still holds exactly those bytes, so
   * another process's write landing meanwhile is never moved aside (`changed`:
   * classify again). The aside takes the first free
   * `track_<id>.<suffix>-<iso>[-<n>].json` (`naming: "free"`, so its copy is
   * exclusive), and an older aside with the same bytes is reused. `moved`
   * means the original path may now be written over; `failed` that it must
   * not be (the write is retried). The lines are this store's own, written
   * from the outcome in the order the steps ran.
   *
   * When the rename is refused the file is copied instead and the original is
   * left where it is (`afterCopy: "keep-original"`): the write that follows
   * renames over it, which replaces the target on Windows too. The settings
   * and replay stores pass `"unlink-original"`, because a later open would
   * otherwise preserve it again with nothing written over it; here a write
   * always follows, and a retried one finds the identical aside and copies
   * nothing.
   */
  function moveAside(entry: TrackEntry, classified: Buffer, reason: AsideReason): "moved" | "changed" | "failed" {
    const name = entry.label;
    const what = reason.suffix === "corrupt" ? "is not valid" : `was written under another name (${reason.mismatch})`;
    const outcome = preserveAside({
      path: entry.path,
      reason: reason.suffix,
      now: now(),
      naming: "free",
      afterCopy: "keep-original",
      expectBytes: classified,
      io,
    });

    switch (outcome.kind) {
      case "changed":
        return "changed";
      case "renamed":
        logger.warn(`Track data file ${name} ${what}; preserved as ${outcome.aside} and started fresh`);

        return "moved";
      case "copied":
        logger.debug(`Move-aside rename failed: ${String(outcome.renameError)}`);
        logger.warn(`Track data file ${name} ${what} and could not be moved; preserved as a copy, ${outcome.aside}`);

        return "moved";
      case "identical":
        logger.debug(`Move-aside rename failed: ${String(outcome.renameError)}`);
        logger.debug(
          `Track data file ${name} ${what}; an identical copy is already preserved as ${basename(outcome.aside)}`,
        );

        return "moved";
      case "failed":
        if (outcome.stage === "reread") {
          logger.debug(`Track data file ${name} to preserve could not be re-read: ${String(outcome.error)}`);

          return "failed";
        }

        // A preserve that failed before its rename (no aside name could be
        // planned) carries no rename error, and so gets no rename line.
        if (outcome.renameError !== undefined) {
          logger.debug(`Move-aside rename failed: ${String(outcome.renameError)}`);
        }

        logger.error(`Track data file ${name} ${what} and could not be preserved; it is not written over`);
        logger.debug(`Copy also failed: ${String(outcome.error)}`);

        return "failed";
    }
  }

  /**
   * Re-read the file, merge this process's own records into its sections,
   * write it. `verify` (the settle check) writes only when one of them is
   * missing from the file. A section a newer build wrote is put back as it was.
   */
  function writeEntry(entry: TrackEntry, mode: WriteMode): WriteOutcome {
    for (let attempt = 1; attempt <= RECLASSIFY_ATTEMPTS; attempt++) {
      const outcome = writeEntryOnce(entry, mode);

      if (outcome !== "changed") return outcome;
    }

    logger.debug(`Track data file ${entry.label} kept changing under the write`);

    return "retry";
  }

  function writeEntryOnce(entry: TrackEntry, mode: WriteMode): WriteOutcome | "changed" {
    const name = entry.label;
    let bytes: Buffer | undefined;
    const verdict = absorb(
      entry,
      readTrackFile(entry.path, (path) => {
        bytes = io.readBytes(path);

        return bytes.toString("utf-8");
      }),
    );

    if (verdict === "unreadable") return "retry";

    if (verdict === "refused") return "refused";

    // The settle check never sets a renamed file aside: only a save does, so
    // a file is moved at most once per learned sample, never in a loop.
    if (verdict === "renamed" && mode === "verify") return "unchanged";

    const slots = slotsOf(entry).filter((slot) => entry.newer[slot.name] === undefined);

    // Everything unsaved belongs to a section a newer build wrote: nothing to
    // save. This save replaced any settle check that was due, so it does that
    // check's work for the section this build can write.
    if (mode === "save" && !slots.some((slot) => slot.dirty)) mode = "verify";

    const existed = entry.base !== undefined;
    const sections: TrackFileSections = {};
    let missing = 0;

    if (slots.includes(entry.slots.pitLane)) {
      const merged = entry.slots.pitLane.merge(entry.base?.pitLane);

      if (merged.section !== undefined) sections.pitLane = merged.section;

      missing += merged.missing;

      if (merged.heldLength !== undefined) {
        warnOnce(
          entry,
          `length:${merged.heldLength}`,
          `Track data file ${name} holds track length "${merged.heldLength}" while this session has "${entry.identity.trackLength}"; another process may be on another build of the track, so its landmarks are only written when one is learned`,
        );
      }
    }

    if (slots.includes(entry.slots.fuel)) {
      const merged = entry.slots.fuel.merge(entry.base?.fuel);

      if (merged.section !== undefined) sections.fuel = merged.section;

      missing += merged.missing;
    }

    if (mode === "verify" && missing === 0) return "unchanged";

    if (verdict === "corrupt" || verdict === "renamed") {
      const aside = moveAside(
        entry,
        bytes!,
        verdict === "corrupt" ? { suffix: "corrupt" } : { suffix: "mismatch", mismatch: entry.renamed ?? "" },
      );

      if (aside === "changed") return "changed";

      if (aside === "failed") return "retry";
    }

    const file = buildTrackFile(entry.base, entry.identity, sections);

    try {
      // Atomic: `track_<id>.json.<pid>.tmp`, renamed over the file, after a mkdir -p of the sim's folder.
      writeFileAtomicSync(entry.path, serializeTrackFile(file, entry.newer), { variant: "plain", pid, io });
    } catch (error: unknown) {
      logger.debug(`Track data write of ${name} failed: ${String(error)}`);

      return "retry";
    }

    entry.base = file;
    rebase(entry);

    if (existed) {
      logger.debug(
        mode === "verify"
          ? `Track data ${name} rewritten: ${missing} record(s) another process's write had dropped`
          : `Track data ${name} written`,
      );
    } else {
      logger.info(`Track data file created: ${name}`);
    }

    return "done";
  }

  function arm(entry: TrackEntry, delayMs: number): void {
    if (entry.timer !== undefined) clearTimeout(entry.timer);

    entry.timer = setTimeout(() => {
      entry.timer = undefined;

      try {
        if (isDirty(entry)) attempt(entry, "save");
        else if (entry.verifyPending) attempt(entry, "verify");
      } catch (error: unknown) {
        // A timer callback's throw would be uncaught; the records stay in
        // memory for the next one or the shutdown flush.
        logger.error(`Track data write of ${entry.label} failed: ${String(error)}`);
      }
    }, delayMs);
    entry.timer.unref?.();
  }

  function attempt(entry: TrackEntry, mode: WriteMode): void {
    entry.verifyPending = false;

    const outcome = writeEntry(entry, mode);

    switch (outcome) {
      case "done":
        clearDirty(entry);
        entry.retryAttempt = 0;
        entry.verifyPending = true;
        arm(entry, debounceMs);
        break;
      case "unchanged":
        // Unsaved here only when it belongs to a newer build's section, kept in memory for load().
        clearDirty(entry);
        break;
      case "refused":
        // Kept in memory for load(); a newer or foreign file is never written.
        clearDirty(entry);
        break;
      case "retry": {
        // A failed settle check stays a settle check: marking a section dirty
        // would retry it as a save, which rebuilds landmarks at another track
        // length — exactly what the settle check must never do. A failed save
        // is still dirty.
        if (mode === "verify") entry.verifyPending = true;

        const delay = retryDelaysMs[entry.retryAttempt];

        if (delay === undefined) {
          logger.warn(`Track data ${entry.label} could not be written; retrying on the next record or at shutdown`);
          break;
        }

        entry.retryAttempt++;
        logger.debug(`Retrying the track data write in ${delay} ms (attempt ${entry.retryAttempt})`);
        arm(entry, delay);
        break;
      }
    }
  }

  /** A new record in `slot`: debounce the write, but never past the max wait from the first unsaved one. */
  function scheduleSave(entry: TrackEntry, slot: SectionSlot): void {
    const nowMs = now().getTime();

    if (!isDirty(entry)) entry.firstDirtyAt = nowMs;

    slot.dirty = true;

    entry.retryAttempt = 0;
    entry.verifyPending = false;
    arm(entry, Math.max(0, Math.min(debounceMs, entry.firstDirtyAt + maxWaitMs - nowMs)));
  }

  const store: TrackStore = {
    directory,

    load(track) {
      try {
        if (!acceptsSim(track)) return null;

        const entry = entryFor(track);

        ensureRead(entry);

        // The file is there but could not be read (an `unreadable` read
        // leaves the entry unread): not "none", which the learner would
        // keep for the session, but "ask again".
        if (!entry.read) return PIT_LANE_SECTION_UNAVAILABLE;

        return entry.slots.pitLane.read();
      } catch (error: unknown) {
        logger.error(`Track data for track ${track.trackId} could not be loaded: ${String(error)}`);

        return null;
      }
    },

    recordSample({ track, landmark, sample }) {
      try {
        if (!(PIT_LANE_LANDMARK_NAMES as readonly string[]).includes(landmark)) {
          logger.debug(`Track data sample for an unknown landmark ignored: ${String(landmark)}`);

          return false;
        }

        if (!acceptsSim(track)) return false;

        const entry = entryFor(track);

        ensureRead(entry);

        const refused = entry.slots.pitLane.record(landmark, sample, track.trackLengthM);

        if (refused !== null) {
          logger.debug(`Track data sample for ${landmark} not folded: ${refused}`);

          return false;
        }

        scheduleSave(entry, entry.slots.pitLane);

        return true;
      } catch (error: unknown) {
        logger.error(`Track data sample could not be recorded: ${String(error)}`);

        return false;
      }
    },

    loadFuelLaps(track, car) {
      try {
        if (!acceptsSim(track)) return null;

        const entry = entryFor(track);

        ensureRead(entry);

        if (!entry.read) return FUEL_LAPS_UNAVAILABLE;

        return entry.slots.fuel.read(car.carId);
      } catch (error: unknown) {
        logger.error(`Fuel laps for track ${track.trackId} could not be loaded: ${String(error)}`);

        return null;
      }
    },

    recordFuelLap({ track, car, lap }) {
      try {
        if (!acceptsSim(track)) return false;

        const entry = entryFor(track);

        ensureRead(entry);

        const refused = entry.slots.fuel.record(car, lap);

        if (refused !== null) {
          logger.debug(`Fuel lap for car ${isFuelCarIdentity(car) ? car.carId : "?"} not stored: ${refused}`);

          return false;
        }

        scheduleSave(entry, entry.slots.fuel);

        return true;
      } catch (error: unknown) {
        logger.error(`Fuel lap could not be recorded: ${String(error)}`);

        return false;
      }
    },

    flushSync() {
      for (const entry of entries.values()) {
        if (entry.timer !== undefined) {
          clearTimeout(entry.timer);
          entry.timer = undefined;
        }

        const mode: WriteMode | undefined = isDirty(entry) ? "save" : entry.verifyPending ? "verify" : undefined;

        if (mode === undefined) continue;

        entry.verifyPending = false;

        try {
          const outcome = writeEntry(entry, mode);

          if (outcome === "done" || outcome === "refused") clearDirty(entry);
          else if (outcome === "retry") {
            logger.error(`Track data ${entry.label} could not be written at shutdown`);
          }
        } catch (error: unknown) {
          logger.error(`Track data shutdown flush failed: ${String(error)}`);
        }
      }
    },
  };

  timerCleaners.set(store, () => {
    for (const entry of entries.values()) {
      if (entry.timer !== undefined) clearTimeout(entry.timer);

      entry.timer = undefined;
    }
  });

  return store;
}

/**
 * The one store of this process. Nothing reads it back: there is no getter,
 * because the plugin threads the handle `initializeTrackStore` returns to the
 * one place that needs it, and a global one would invite reading the file
 * around the translator (spec decision 4: consumers read the translator).
 * It is kept only so a second store cannot be created, since two stores in
 * one process would share its pid in their temp-file names and each re-fold
 * only its own samples.
 */
let trackStore: TrackStore | null = null;

/**
 * Create the process's track store. Called once at plugin startup; the
 * plugin also registers `process.on("exit", () => store.flushSync())` and
 * threads the returned handle to its consumers.
 *
 * @throws Error if called more than once
 */
export function initializeTrackStore(options: TrackStoreOptions): TrackStore {
  if (trackStore) {
    throw new Error("Track store already initialized. initializeTrackStore() should only be called once.");
  }

  trackStore = createTrackStore(options);

  return trackStore;
}

/**
 * Reset the singleton (for testing purposes only).
 * @internal
 */
export function _resetTrackStore(): void {
  if (trackStore) timerCleaners.get(trackStore)?.();

  trackStore = null;
}
