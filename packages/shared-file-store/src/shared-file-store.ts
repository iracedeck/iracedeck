/**
 * The engine for files several plugin processes share (#2111): two deck hosts
 * can run at once and write the same one. It came out of `track-store`
 * (#1112), its first user. A store describes its file
 * ({@link SharedFileDescription}); the engine reads and judges it, sets a bad
 * one aside, and decides when and how to write.
 *
 * Every write re-reads the file and merges this process's own records into
 * what it finds, instead of writing its in-memory copy over the other
 * process's. One race is left: another process renaming its write between this
 * process's read and its rename drops this process's records from the file. So
 * one debounce after every write a settle check re-reads the file and writes
 * again when any of its own records is missing. Both are safe because merging
 * a record that is already there changes nothing ({@link SectionSlot.merge}).
 *
 * The file operations are `@iracedeck/persisted-file`'s (#1741), given this
 * engine's policy: a free aside name, the original kept after a copy, and a
 * re-read before the move. IO is synchronous: such a file is a few kilobytes,
 * written at most a few times a minute, and a synchronous read-merge-rename
 * leaves no await in which this process could interleave with itself.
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
import { basename, join } from "node:path";

import {
  createFileFormat,
  type FileHeadSpec,
  type NewerFileSections,
  sectionNames,
  type SharedFile,
  type SharedFileRead,
} from "./file-format.js";
import type { SectionSlots, SectionTable } from "./section.js";

/** Trailing debounce for a file's write: a burst of records lands as one write. */
export const SHARED_FILE_WRITE_DEBOUNCE_MS = 2_000;

/** The longest an unsaved record waits for the disk, however many follow it. */
export const SHARED_FILE_WRITE_MAX_WAIT_MS = 10_000;

/**
 * A temp file older than this is removed on creation even when its pid names a
 * running process: no write takes ten minutes, so the pid has been reused.
 */
export const SHARED_FILE_STALE_TEMP_MS = 10 * 60_000;

/** Where an entry's file is, below the store's directory. */
export interface SharedFileLocation {
  /** The folders from the store's directory down, one name each; the first names the sim. */
  folders: readonly string[];
  fileName: string;
}

/**
 * The names a store's folders and files can have. The sweep of old temporary
 * files goes by them and touches nothing else, so every name
 * {@link SharedFileDescription.locate} gives has to be one of them.
 */
export interface SharedFileNames {
  /**
   * Which names a folder can have, one test per level. An entry whose folder
   * or file fails its test is refused, so a test must admit only what is safe
   * as one path segment.
   */
  folders: readonly ((name: string) => boolean)[];
  file(name: string): boolean;
}

/** What the engine calls things in its log lines. */
export interface SharedFileTexts {
  /** What the file holds, in lower case: `track data`. */
  data: string;
  /** What one file is about: `track`. */
  subject: string;
  /** The warning for an entry refused for its folder's name ({@link SharedFileNames.folders}). */
  refusedFolder(name: string): string;
}

export interface SharedFileDescription<
  Identity extends object,
  Head extends object,
  Sections extends object,
  Slots extends SectionSlots<Identity, Sections>,
> {
  /** The version this build writes; a file with a higher one is never read or written. */
  version: number;
  head: FileHeadSpec<Identity, Head>;
  sections: SectionTable<Identity, Sections, Slots>;
  /** Two entries with the same location are one entry. */
  locate(identity: Identity): SharedFileLocation;
  names: SharedFileNames;
  /** Equal for two identities of one entry exactly when nothing that matters to its records changed. */
  identityKey(identity: Identity): string;
  texts: SharedFileTexts;
}

export interface SharedFileStoreOptions {
  /** The store's own folder; the files are in the folders below it. */
  directory: string;
  logger: ILogger;
  /** Clock, for the slots, the debounce and the names of files set aside (test hook). */
  now?: () => Date;
  /** Default {@link SHARED_FILE_WRITE_DEBOUNCE_MS}. */
  debounceMs?: number;
  /** Default {@link SHARED_FILE_WRITE_MAX_WAIT_MS}. */
  maxWaitMs?: number;
  /** Retry schedule after a failed write; default `@iracedeck/persisted-file`'s `WRITE_RETRY_DELAYS_MS`. */
  retryDelaysMs?: readonly number[];
  /** File operations; default `nodePersistedFileIo` (test hook: fail, count or interleave them). */
  io?: PersistedFileIo;
  /** The pid in this process's temp-file names; default `process.pid` (test hook: two stores as two processes). */
  pid?: number;
}

/**
 * One entry's file, read when it was opened. Use it at once and open it again
 * next time: after another identity of the entry was opened, a kept one would
 * record into that identity's sections.
 */
export interface OpenSharedFile<Slots> {
  /**
   * `false` when the file exists but cannot be read right now (a lock, a
   * permission, a scanner): the slots hold this process's own records only, so
   * the answer to a read is "ask again", never "none".
   */
  readonly readable: boolean;
  readonly slots: Readonly<Slots>;
  /**
   * Add a record to a section and schedule the write. `add` answers why the
   * slot refused it, or `null` when it took it; a refused one schedules nothing.
   */
  record<K extends keyof Slots>(section: K, add: (slot: Slots[K]) => string | null): string | null;
}

export interface SharedFileStore<Identity, Slots> {
  readonly directory: string;
  /**
   * The entry's file: read once and then served from memory, and read again
   * after the identity changed. `null` for an entry whose folder or file name is refused
   * ({@link SharedFileNames}; warned once). Never moves or writes a file.
   */
  open(identity: Identity): OpenSharedFile<Slots> | null;
  /**
   * Write every pending entry SYNCHRONOUSLY, merged as any write is, for
   * `process.on("exit")`. Clears the timers; the store stays usable.
   */
  flushSync(): void;
  /** Clear the timers without writing. */
  cancelTimers(): void;
}

/** Why a whole file is not used and never written: it is about something else, or a newer build's. */
type Refusal = "foreign" | "newerVersion";

/**
 * Why a file is preserved aside before a write replaces it, which names the
 * aside `<stem>.<suffix>-<iso>.json`: `corrupt` (not a file this build reads)
 * or `mismatch` (the entry's file under names it no longer has).
 */
type AsideReason = { suffix: "corrupt" } | { suffix: "mismatch"; mismatch: string };

interface Entry<Identity, Head extends object, Sections extends object, Slots> {
  /** Its temp file and its asides live beside it. */
  path: string;
  /** The path below the store's directory, with `/`, for log lines. */
  label: string;
  /** As last passed to `open`. */
  identity: Identity;
  /** The file as last read or written, when it is this entry's and this build reads it. */
  base: SharedFile<Head, Sections> | undefined;
  /** The sections of the file a newer build wrote: not used, and put back by every write. */
  newer: NewerFileSections<Sections>;
  /** A read has classified the file (anything but unreadable): `open` serves from memory. */
  read: boolean;
  refusal: Refusal | null;
  /** Why the file is the entry's under another name; the next save sets it aside. `null` otherwise. */
  renamed: string | null;
  slots: Slots;
  /** When the first record not yet on disk came in; read only while an entry is dirty. */
  firstDirtyAt: number;
  /** The settle check after a write is due. */
  verifyPending: boolean;
  retryAttempt: number;
  timer?: ReturnType<typeof setTimeout>;
  /**
   * The sections the last merge held back. Their unsaved records stay dirty,
   * so the next write or the shutdown flush offers them again.
   */
  heldBack: Set<PropertyKey>;
  /** Once-warnings already given for this entry. */
  warned: Set<string>;
}

type WriteMode = "save" | "verify";
type WriteOutcome = "done" | "unchanged" | "refused" | "retry";

/** How often a write re-classifies a file that changed under it before it gives up until the retry. */
const RECLASSIFY_ATTEMPTS = 3;

function capitalised(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function createSharedFileStore<
  Identity extends object,
  Head extends object,
  Sections extends object,
  Slots extends SectionSlots<Identity, Sections>,
>(
  description: SharedFileDescription<Identity, Head, Sections, Slots>,
  opts: SharedFileStoreOptions,
): SharedFileStore<Identity, Slots> {
  type StoreEntry = Entry<Identity, Head, Sections, Slots>;

  const { sections: table, names, texts } = description;
  const { directory, logger } = opts;
  const now = opts.now ?? (() => new Date());
  const debounceMs = opts.debounceMs ?? SHARED_FILE_WRITE_DEBOUNCE_MS;
  const maxWaitMs = opts.maxWaitMs ?? SHARED_FILE_WRITE_MAX_WAIT_MS;
  const retryDelaysMs = opts.retryDelaysMs ?? WRITE_RETRY_DELAYS_MS;
  const io = opts.io ?? nodePersistedFileIo;
  const pid = opts.pid ?? process.pid;
  const format = createFileFormat<Identity, Head, Sections>(description);
  const sectionKeys = sectionNames<Sections>(table);
  const entries = new Map<string, StoreEntry>();
  /** The refusals already warned about. */
  const refusals = new Set<string>();
  const Data = capitalised(texts.data);

  removeStaleTempFiles();

  /**
   * Remove temp files a crashed process left behind, in the store's own
   * folders: only names of its own pattern, and only when their pid is not a
   * running process or they are older than {@link SHARED_FILE_STALE_TEMP_MS} —
   * another live plugin process may be mid-write in the same folder. Our own
   * pid now is a previous process's: this one has not written yet. Nothing
   * outside a folder the store could have made is touched.
   */
  function removeStaleTempFiles(): void {
    let folders: string[][] = [[]];

    for (const admits of names.folders) {
      folders = folders.flatMap((parents) => {
        try {
          return io
            .readdir(join(directory, ...parents))
            .filter(admits)
            .map((name) => [...parents, name]);
        } catch {
          return []; // no folder yet, a file named like one, or unreadable — nothing to clean
        }
      });
    }

    for (const folder of folders) removeStaleTempFilesIn(folder);
  }

  function removeStaleTempFilesIn(folder: readonly string[]): void {
    // A file named like a folder, or an unreadable one, lists nothing to clean.
    const swept = sweepStaleTemps({
      directory: join(directory, ...folder),
      base: (fileName) => names.file(fileName),
      variants: ["plain"],
      liveWriters: { ownPid: pid, staleAfterMs: SHARED_FILE_STALE_TEMP_MS, now: now() },
      io,
    });
    const kind = `${texts.data.replaceAll(" ", "-")} temp file`;

    // Another live writer's young temp (`kept`) is not logged.
    for (const { name, outcome, error } of swept) {
      const label = [...folder, name].join("/");

      if (outcome === "removed") logger.debug(`Removed a stale ${kind}: ${label}`);
      else if (outcome === "failed") {
        logger.debug(`Stale ${kind} ${label} could not be removed: ${String(error)}`);
      }
    }
  }

  function slotsOf(entry: StoreEntry) {
    return sectionKeys.map((name) => entry.slots[name]);
  }

  /** Whether any section holds a record not yet on disk. */
  function isDirty(entry: StoreEntry): boolean {
    return slotsOf(entry).some((slot) => slot.dirty);
  }

  /** Whether a save is due for any section: a record held back waits for the next one instead. */
  function isSaveDue(entry: StoreEntry): boolean {
    return sectionKeys.some((name) => entry.slots[name].dirty && !entry.heldBack.has(name));
  }

  /** After a write that left nothing to save but what was held back. */
  function clearDirty(entry: StoreEntry): void {
    for (const name of sectionKeys) {
      if (!entry.heldBack.has(name)) entry.slots[name].dirty = false;
    }
  }

  function storedSection<K extends keyof Sections>(entry: StoreEntry, name: K): Sections[K] | undefined {
    const stored: Partial<Sections> | undefined = entry.base;

    return stored?.[name];
  }

  /** Rebuild every section in memory from the entry's base. */
  function rebase(entry: StoreEntry): void {
    for (const name of sectionKeys) entry.slots[name].rebase(storedSection(entry, name));
  }

  function warnOnce(entry: StoreEntry, key: string, message: string): void {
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
   * are no base; only a write moves them aside. An `unreadable` one changes
   * nothing.
   */
  function absorb(
    entry: StoreEntry,
    result: SharedFileRead<Head, Sections>,
  ): "use" | "corrupt" | "renamed" | "unreadable" | "refused" {
    const name = entry.label;
    let verdict: "use" | "corrupt" | "renamed" | "refused";

    if (result.kind === "unreadable") {
      logger.debug(`${Data} file ${name} could not be read: ${String(result.error)}`);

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
        logger.debug(`${Data} file ${name} is not valid: ${String(result.error)}`);
        break;
      case "newerVersion":
        entry.base = undefined;
        entry.refusal = result.kind;
        verdict = "refused";
        warnOnce(
          entry,
          result.kind,
          `${Data} file ${name} was written by a newer version of iRaceDeck (file version ${result.version}); it is not read and never written`,
        );
        break;
      case "ok": {
        const mismatch = description.head.compare(result.file, entry.identity);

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
            `${Data} file ${name} was written under another name (${mismatch.reason}); it is not read, and the next write preserves it aside`,
          );
        } else {
          entry.base = undefined;
          entry.refusal = "foreign";
          verdict = "refused";
          warnOnce(
            entry,
            `foreign:${mismatch.reason}`,
            `${Data} file ${name} belongs to another ${texts.subject} (${mismatch.reason}); it is not read and never written`,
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
  function warnNewerSections(entry: StoreEntry): void {
    for (const name of sectionKeys) {
      const section = entry.newer[name];

      if (section === undefined) continue;

      warnOnce(
        entry,
        `newer:${name}`,
        `The ${table[name].label} section of ${texts.data} file ${entry.label} was written by a newer version of iRaceDeck (section version ${section.version}); it is not read and is kept as it is`,
      );
    }
  }

  /** Whether the location's names are all ones the store may use; one that is not is warned about once. */
  function accepts({ folders, fileName }: SharedFileLocation): boolean {
    if (folders.length !== names.folders.length) {
      throw new RangeError(`${Data} is ${names.folders.length} folder(s) deep, not ${folders.length}`);
    }

    const refused = names.folders.findIndex((admits, level) => !admits(folders[level]));

    if (refused === -1 && names.file(fileName)) return true;

    const message =
      refused === -1
        ? `${Data} is not stored: ${JSON.stringify(fileName)} is not a file name of this store`
        : texts.refusedFolder(String(folders[refused]));

    if (refusals.has(message)) logger.debug(message);
    else {
      refusals.add(message);
      logger.warn(message);
    }

    return false;
  }

  /**
   * The entry at a location, created on first use; an identity that changed is
   * taken, its slots drop what no longer applies, and the file is re-read on
   * next use.
   */
  function entryFor(identity: Identity, { folders, fileName }: SharedFileLocation): StoreEntry {
    const label = [...folders, fileName].join("/");
    let entry = entries.get(label);

    if (entry === undefined) {
      const own = { ...identity };

      entry = {
        path: join(directory, ...folders, fileName),
        label,
        identity: own,
        base: undefined,
        newer: {},
        read: false,
        refusal: null,
        renamed: null,
        slots: createSlots(own),
        firstDirtyAt: 0,
        verifyPending: false,
        retryAttempt: 0,
        heldBack: new Set(),
        warned: new Set(),
      };
      entries.set(label, entry);

      return entry;
    }

    if (description.identityKey(entry.identity) !== description.identityKey(identity)) {
      entry.identity = { ...identity };

      for (const slot of slotsOf(entry)) slot.setIdentity(entry.identity);

      // The file as read for the old identity is no base: should the next
      // read fail, the slots hold this process's own records alone.
      entry.base = undefined;
      entry.newer = {};
      entry.read = false;
      rebase(entry);
    }

    return entry;
  }

  function createSlots(identity: Identity): Slots {
    const slots: Partial<Slots> = {};

    for (const name of sectionKeys) slots[name] = table[name].createSlot(identity, now);

    // The table names every section, so every slot is there.
    return slots as Slots;
  }

  /**
   * Preserve a file a write is about to replace under another name, through
   * `preserveAside`. `classified` is the content that was read and judged so
   * (`expectBytes`): the file is re-read first and moved only while it still
   * holds exactly those bytes, so another process's write landing meanwhile is
   * never moved aside (`changed`: classify again). The aside takes the first
   * free `<stem>.<suffix>-<iso>[-<n>].json` (`naming: "free"`, so its copy is
   * exclusive), and an older aside with the same bytes is reused. `moved`
   * means the original path may now be written over; `failed` that it must not
   * be (the write is retried).
   *
   * When the rename is refused the file is copied instead and the original is
   * left where it is (`afterCopy: "keep-original"`): the write that follows
   * renames over it, which replaces the target on Windows too, and a retried
   * one finds the identical aside and copies nothing.
   */
  function moveAside(entry: StoreEntry, classified: Buffer, reason: AsideReason): "moved" | "changed" | "failed" {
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
        logger.warn(`${Data} file ${name} ${what}; preserved as ${outcome.aside} and started fresh`);

        return "moved";
      case "copied":
        logger.debug(`Move-aside rename failed: ${String(outcome.renameError)}`);
        logger.warn(`${Data} file ${name} ${what} and could not be moved; preserved as a copy, ${outcome.aside}`);

        return "moved";
      case "identical":
        logger.debug(`Move-aside rename failed: ${String(outcome.renameError)}`);
        logger.debug(
          `${Data} file ${name} ${what}; an identical copy is already preserved as ${basename(outcome.aside)}`,
        );

        return "moved";
      case "failed":
        if (outcome.stage === "reread") {
          logger.debug(`${Data} file ${name} to preserve could not be re-read: ${String(outcome.error)}`);

          return "failed";
        }

        // A preserve that failed before its rename (no aside name could be
        // planned) carries no rename error, and so gets no rename line.
        if (outcome.renameError !== undefined) {
          logger.debug(`Move-aside rename failed: ${String(outcome.renameError)}`);
        }

        logger.error(`${Data} file ${name} ${what} and could not be preserved; it is not written over`);
        logger.debug(`Copy also failed: ${String(outcome.error)}`);

        return "failed";
    }
  }

  /**
   * Re-read the file, merge this process's own records into its sections,
   * write it. `verify` (the settle check) writes only when one of them is
   * missing from the file. A section a newer build wrote is put back as it was.
   */
  function writeEntry(entry: StoreEntry, mode: WriteMode): WriteOutcome {
    for (let attempt = 1; attempt <= RECLASSIFY_ATTEMPTS; attempt++) {
      const outcome = writeEntryOnce(entry, mode);

      if (outcome !== "changed") return outcome;
    }

    logger.debug(`${Data} file ${entry.label} kept changing under the write`);

    return "retry";
  }

  /** The sections to write, what they gain, and whether one of them has a record not yet on disk. */
  function mergeSections(entry: StoreEntry): { sections: Partial<Sections>; missing: number; unsaved: boolean } {
    const sections: Partial<Sections> = {};
    const heldBack = new Set<PropertyKey>();
    let missing = 0;
    let unsaved = false;

    for (const name of sectionKeys) {
      if (entry.newer[name] !== undefined) continue;

      const merged = mergeSection(entry, name);

      if (merged.section !== undefined) sections[name] = merged.section;

      if (merged.held) heldBack.add(name);

      missing += merged.missing;
      unsaved ||= merged.unsaved;
    }

    entry.heldBack = heldBack;

    return { sections, missing, unsaved };
  }

  /** One section of {@link mergeSections}; a held one is the file's own, with nothing to save. */
  function mergeSection<K extends keyof Sections & string>(
    entry: StoreEntry,
    name: K,
  ): { section: Sections[K] | undefined; missing: number; unsaved: boolean; held: boolean } {
    const slots: SectionSlots<Identity, Sections> = entry.slots;
    const slot = slots[name];
    const stored = storedSection(entry, name);
    const merged = slot.merge(stored);

    if (merged.held === undefined) {
      return { section: merged.section, missing: merged.missing, unsaved: slot.dirty, held: false };
    }

    warnOnce(entry, `held:${name}:${merged.held.key}`, merged.held.message(entry.label));

    return { section: stored, missing: 0, unsaved: false, held: true };
  }

  function writeEntryOnce(entry: StoreEntry, mode: WriteMode): WriteOutcome | "changed" {
    const name = entry.label;
    let bytes: Buffer | undefined;
    const verdict = absorb(
      entry,
      format.read(entry.path, (path) => {
        bytes = io.readBytes(path);

        return bytes.toString("utf-8");
      }),
    );

    if (verdict === "unreadable") return "retry";

    if (verdict === "refused") return "refused";

    // The settle check never sets a renamed file aside: only a save does, so
    // a file is moved at most once per record, never in a loop.
    if (verdict === "renamed" && mode === "verify") return "unchanged";

    const existed = entry.base !== undefined;
    const { sections, missing, unsaved } = mergeSections(entry);

    // Everything unsaved belongs to a section that is a newer build's or held:
    // nothing to save. This save replaced any settle check that was due, so it
    // does that check's work for the sections this build can write.
    // The other way round, a check that finds a hold ended has a record to save.
    mode = unsaved ? "save" : "verify";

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

    const file = format.build(entry.base, entry.identity, sections);

    try {
      // Atomic: `<file>.<pid>.tmp`, renamed over the file, after a mkdir -p of its folder.
      writeFileAtomicSync(entry.path, format.serialize(file, entry.newer), { variant: "plain", pid, io });
    } catch (error: unknown) {
      logger.debug(`${Data} write of ${name} failed: ${String(error)}`);

      return "retry";
    }

    entry.base = file;
    rebase(entry);

    if (!existed) logger.info(`${Data} file created`);

    logger.debug(
      existed && mode === "verify"
        ? `${Data} ${name} rewritten: ${missing} record(s) another process's write had dropped`
        : `${Data} ${name} written`,
    );

    return "done";
  }

  function arm(entry: StoreEntry, delayMs: number): void {
    if (entry.timer !== undefined) clearTimeout(entry.timer);

    entry.timer = setTimeout(() => {
      entry.timer = undefined;

      try {
        if (isSaveDue(entry)) attempt(entry, "save");
        else if (entry.verifyPending) attempt(entry, "verify");
      } catch (error: unknown) {
        // A timer callback's throw would be uncaught; the records stay in
        // memory for the next one or the shutdown flush.
        logger.error(`${Data} write of ${entry.label} failed: ${String(error)}`);
      }
    }, delayMs);
    entry.timer.unref?.();
  }

  function attempt(entry: StoreEntry, mode: WriteMode): void {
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
        // Unsaved here only when it belongs to a newer build's section, kept in memory, or a held one.
        clearDirty(entry);
        // A held section may lack a record another process dropped. No timer: the shutdown flush looks again.
        entry.verifyPending = entry.heldBack.size > 0;
        break;
      case "refused":
        // Kept in memory; a newer or foreign file is never written.
        clearDirty(entry);
        break;
      case "retry": {
        // A failed settle check stays a settle check: marking a section dirty
        // would retry it as a save, which may do what a settle check must not
        // (set a renamed file aside, rebuild a section). A failed save is
        // still dirty.
        // So does a save whose records all turned out to be held: what failed
        // was the repair of another section.
        if (mode === "verify" || !isSaveDue(entry)) entry.verifyPending = true;

        const delay = retryDelaysMs[entry.retryAttempt];

        if (delay === undefined) {
          logger.warn(`${Data} ${entry.label} could not be written; retrying on the next record or at shutdown`);
          break;
        }

        entry.retryAttempt++;
        logger.debug(`Retrying the ${texts.data} write in ${delay} ms (attempt ${entry.retryAttempt})`);
        arm(entry, delay);
        break;
      }
    }
  }

  /** A new record in a section: debounce the write, but never past the max wait from the first unsaved one. */
  function scheduleSave(entry: StoreEntry, section: PropertyKey, slot: { dirty: boolean }): void {
    const nowMs = now().getTime();

    if (!isSaveDue(entry)) entry.firstDirtyAt = nowMs;

    slot.dirty = true;
    // Whether it is still held is for this save to find out.
    entry.heldBack.delete(section);

    entry.retryAttempt = 0;
    entry.verifyPending = false;
    arm(entry, Math.max(0, Math.min(debounceMs, entry.firstDirtyAt + maxWaitMs - nowMs)));
  }

  return {
    directory,

    open(identity) {
      const location = description.locate(identity);

      if (!accepts(location)) return null;

      const entry = entryFor(identity, location);

      if (!entry.read) {
        absorb(
          entry,
          format.read(entry.path, (path) => io.readBytes(path).toString("utf-8")),
        );
      }

      return {
        readable: entry.read,
        slots: entry.slots,
        record(section, add) {
          const slot = entry.slots[section];
          const refused = add(slot);

          if (refused === null) scheduleSave(entry, section, slot as { dirty: boolean });

          return refused;
        },
      };
    },

    flushSync() {
      for (const entry of entries.values()) {
        if (entry.timer !== undefined) {
          clearTimeout(entry.timer);
          entry.timer = undefined;
        }

        const mode: WriteMode | undefined = isDirty(entry) ? "save" : entry.verifyPending ? "verify" : undefined;

        if (mode === undefined) continue;

        try {
          const outcome = writeEntry(entry, mode);

          if (outcome === "done" || outcome === "refused") clearDirty(entry);
          else if (outcome === "retry") {
            logger.error(`${Data} ${entry.label} could not be written at shutdown`);
          }

          // Still due for a later flush: a check that failed, and one for a held section. A failed save is still dirty.
          entry.verifyPending = outcome === "retry" ? mode === "verify" : entry.heldBack.size > 0;
        } catch (error: unknown) {
          logger.error(`${Data} shutdown flush failed: ${String(error)}`);
        }
      }
    },

    cancelTimers() {
      for (const entry of entries.values()) {
        if (entry.timer !== undefined) clearTimeout(entry.timer);

        entry.timer = undefined;
      }
    },
  };
}
