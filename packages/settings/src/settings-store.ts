/**
 * Plugin-owned global-settings store (issue #993).
 *
 * The plugin — not the deck host — owns plugin-global settings, in one JSON
 * file per ecosystem under the user's local app data. The host store is
 * read once (migration) and otherwise unused; see the design doc
 * docs/superpowers/specs/2026-08-16-issue-993-plugin-owned-settings-store-design.md.
 *
 * Writes are debounced, so a shutdown can strand the last one: every plugin
 * registers `process.on("exit", () => store.flushSync())` to land it. Only the
 * synchronous variant works there — `exit` handlers get no event-loop turn, so
 * the async `flush()` would never run.
 *
 * The file operations themselves — the atomic replace and preserving a
 * rejected file aside — are `@iracedeck/persisted-file`'s, shared with every
 * other store (#1741); this store decides what to do with each outcome and
 * writes its own log lines from it.
 */
import type { ILogger } from "@iracedeck/logger";
import {
  ecosystemFolderName,
  nonBlank,
  preserveAside,
  type PreserveAsideOutcome,
  resolveLocalAppData,
  WRITE_RETRY_DELAYS_MS,
  writeFileAtomic,
  writeFileAtomicSync,
} from "@iracedeck/persisted-file";
import { readFile } from "node:fs/promises";
import { basename, join } from "node:path";

import { type JsonErrorLocation, locateJsonError } from "./json-error-location.js";

export interface ResolveSettingsStorePathOptions {
  /** `getPluginPlatform()` — "stream-deck" | "mirabox" | "ulanzi". */
  platform: string;
  env: Record<string, string | undefined>;
}

/**
 * `%LOCALAPPDATA%\iRaceDeck\Settings\<ecosystem>\global-settings.json`, or the
 * full path in `IRACEDECK_SETTINGS_PATH` (development / fresh-install testing).
 */
export function resolveSettingsStorePath({ platform, env }: ResolveSettingsStorePathOptions): string {
  const override = nonBlank(env.IRACEDECK_SETTINGS_PATH);

  if (override !== undefined) return override;

  return join(resolveLocalAppData(env), "iRaceDeck", "Settings", ecosystemFolderName(platform), "global-settings.json");
}

export interface SettingsStore {
  readonly path: string;
  load(): Promise<Record<string, unknown> | undefined>;
  save(settings: Record<string, unknown>): void;
  flush(): Promise<void>;
  /**
   * Write any debounced save immediately and SYNCHRONOUSLY. For shutdown paths
   * that cannot await — `process.on("exit")` runs handlers synchronously, and
   * the Mirabox/Ulanzi clients terminate via `process.exit(0)` on socket close
   * — where the async `flush()` would never get its turn on the event loop.
   * Also for a caller that must know its state is on disk before it acts
   * (the usage data erase, #1814): `true` when nothing was pending or the
   * write landed, `false` when it failed. After `true` no older async write
   * replaces what landed, and one whose rename was already under way is written
   * over again; after `false` the state stays pending and is retried
   * like any failed save. A shutdown caller may ignore the answer.
   */
  flushSync(): boolean;
}

export interface FileSettingsStoreOptions {
  path: string;
  logger: ILogger;
  /** Trailing debounce for save(); default 250 ms. */
  debounceMs?: number;
  /** Retry schedule after a failed write; default {@link WRITE_RETRY_DELAYS_MS} (test hook). */
  writeRetryDelaysMs?: readonly number[];
  /**
   * Called when `load()` rejects the file, after the move-aside has been
   * attempted (issue #1036). `load()` itself still reports the rejection as
   * "no file", which is what sends the plugin to the deck host's copy; this is
   * the only route by which the user can learn that happened. A throw from it
   * is logged and swallowed — it must never turn a rejection into a failed
   * read, which would retry and then refuse to save.
   */
  onRejected?: (rejection: SettingsFileRejection) => void;
  /**
   * What happens after a rejected file, for the error line `load()` logs: the
   * global settings store migrates from the deck host (the default); another
   * file this store serves says what it does instead (#1653: the camera
   * catalog starts empty). Wording only — it changes no behaviour.
   */
  rejectedFallback?: string;
  /**
   * A further check of a file that parsed as a JSON object: return a reason to
   * reject it exactly as an unparseable file is rejected — moved aside,
   * reported through `onRejected`, `load()` answering "no file" — or
   * `undefined` to accept it. For a file whose valid JSON can still hold no
   * usable document (#1653: a `cameras.json` without a known shape). A throw
   * from it is treated as that reason. The global settings store passes none.
   */
  validate?: (parsed: Record<string, unknown>) => string | undefined;
}

/** What `load()` knew when it rejected the settings file (issue #1036). */
export interface SettingsFileRejection {
  /** The settings file that was rejected. */
  path: string;
  /**
   * Why, in the parser's own words — V8's message carries the position, e.g.
   * `Expected double-quoted property name in JSON at position 11 (line 3 column 1)`.
   */
  reason: string;
  /**
   * Where the text first stops being JSON, from `locateJsonError` — never from
   * `reason`, whose wording differs between the Node versions the three hosts
   * run. Absent when the text is valid JSON that is not a settings object.
   */
  location?: JsonErrorLocation;
  /**
   * Full path of the preserved copy — the new aside, or an identical one an
   * earlier start already made. Always set: a file that cannot be preserved is
   * not rejected but fails the read, so it is never overwritten.
   */
  preservedAt: string;
}

/**
 * The settings file's bytes as text, byte-order mark removed. Hand-editing is
 * an expected input class, and the encoding is not the user's mistake: Windows
 * PowerShell 5.1's `Set-Content` writes a UTF-8 BOM, its `Out-File` and `>`
 * write UTF-16LE with a BOM, and so do some editors. Both decode to the same
 * document; only a BOM-less file is taken as UTF-8.
 */
export function decodeSettingsText(bytes: Buffer): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    const payload = bytes.subarray(2);

    // `toString("utf16le")` silently drops a dangling final byte, which would
    // let a truncated file parse and then be re-saved without it. Decode it as
    // U+FFFD instead, so the parse fails and the file is set aside and reported.
    return payload.toString("utf16le") + (payload.length % 2 === 1 ? "�" : "");
  }

  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return bytes.subarray(3).toString("utf-8");

  return bytes.toString("utf-8");
}

const DEFAULT_DEBOUNCE_MS = 250;

/** {@link locateJsonError}, or undefined when the locator itself fails (a stack overflow on deep nesting). */
function locateJsonErrorSafely(text: string): JsonErrorLocation | undefined {
  try {
    return locateJsonError(text);
  } catch {
    return undefined;
  }
}

/**
 * File-backed store: JSON, pretty-printed, ATOMIC (temp + rename) so a reader
 * never sees a partial file, DEBOUNCED so slider drags and key-binding
 * recording don't hammer the disk, and RETRIED on failure (a transient
 * Windows file lock must not lose the newest change: the payload stays
 * PENDING, so a later save() supersedes it and the shutdown flushSync() still
 * gets one last try — see {@link WRITE_RETRY_DELAYS_MS}). A malformed file is
 * moved aside as `global-settings.corrupt-<iso>.json`, reported through
 * `onRejected` and returned as "no file"; one that cannot be preserved fails
 * the read instead, so a user's file is never silently discarded. A UTF-8 or
 * UTF-16LE BOM is tolerated.
 */
export function createFileSettingsStore(opts: FileSettingsStoreOptions): SettingsStore {
  const { path, logger } = opts;
  const debounceMs = opts.debounceMs ?? DEFAULT_DEBOUNCE_MS;
  const retryDelaysMs = opts.writeRetryDelaysMs ?? WRITE_RETRY_DELAYS_MS;
  /** Debounced: saved but not yet handed to a write. */
  let pending: Record<string, unknown> | undefined;
  /**
   * Handed to an async write that has not yet landed on disk. Tracked so
   * flushSync() at shutdown can land it synchronously — process.exit() abandons
   * in-flight libuv work, so an async rename still awaiting its turn would be
   * lost — and so a failed write can be re-queued instead of dropped.
   */
  let inFlightPayload: Record<string, unknown> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let inFlight: Promise<void> = Promise.resolve();
  let retryAttempt = 0;
  /**
   * Counts the synchronous writes that landed. Each holds the newest state, so
   * an async write handed out under an earlier count is superseded: it must not
   * replace the file, nor be retried.
   */
  let syncGeneration = 0;
  /** What the newest of them wrote. */
  let lastSynced: Record<string, unknown> | undefined;

  const serialize = (settings: Record<string, unknown>): string => JSON.stringify(settings, null, 2) + "\n";

  async function writeNow(settings: Record<string, unknown>, generation: number): Promise<void> {
    const current = (): boolean => generation === syncGeneration;

    if (!current()) return;

    // Temp `<path>.<pid>.tmp`, renamed over the file; a failure leaves no temp.
    if (!(await writeFileAtomic(path, serialize(settings), { shouldReplace: current }))) return;

    logger.debug(`Settings saved: ${path}`);

    // A rename already handed to the OS cannot be taken back: a synchronous
    // write made meanwhile is written again, unless a newer save is already
    // queued behind this one and will replace the file itself.
    if (!current() && lastSynced !== undefined && inFlightPayload === undefined) enqueue(lastSynced);
  }

  /**
   * Write the move-aside's lines from its outcome — after it ran, but in the
   * order and with the text and level the store always wrote them — and
   * answer where the rejected file is preserved now. Throws when it is not
   * preserved anywhere, so the read fails closed (#1036): reporting "no file"
   * then would send the store through the migration to a save that replaces
   * the only copy of the user's file. A failed READ is retried on the load
   * back-off (the lock may clear), and on exhaustion the store never becomes
   * ready and never saves.
   *
   * Every kind is mapped on its own, with no default: a kind added to the
   * outcome later fails to compile here rather than passing as preserved.
   */
  function reportPreserved(outcome: PreserveAsideOutcome, rejection: unknown): string {
    const corruptLine = (planned: string): void =>
      logger.debug(`Corrupt settings file ${path} → ${planned}: ${String(rejection)}`);
    const notPreserved = (): void =>
      logger.error("Settings file could not be preserved; treating it as unreadable so it is never overwritten");
    const copyTail = (renameError: unknown, unlinkError: unknown): void => {
      logger.debug(`Copy fallback: ${String(renameError)}`);

      if (unlinkError !== undefined) logger.debug(`Corrupt original could not be removed: ${String(unlinkError)}`);
    };

    switch (outcome.kind) {
      case "renamed":
        corruptLine(outcome.planned);

        return outcome.aside;

      case "copied":
        // Copy fallback: the original could not be moved (held open by
        // another process, or no rename right on the folder), so a copy was
        // preserved and removing the original was tried, so the next start
        // doesn't preserve it yet again.
        corruptLine(outcome.planned);
        logger.error("Settings file could not be moved; preserving as copy instead");
        copyTail(outcome.renameError, outcome.unlinkError);

        return outcome.aside;

      case "identical":
        // A file that survives every start (locked, undeletable) is preserved
        // once, not once per start: the aside an earlier start made is reused.
        corruptLine(outcome.planned);
        logger.error("Settings file could not be moved; an identical copy is already preserved");
        logger.debug(`Identical aside: ${basename(outcome.aside)}`);
        copyTail(outcome.renameError, outcome.unlinkError);

        return outcome.aside;

      case "failed":
        if (outcome.stage === "preserve") {
          corruptLine(outcome.planned);
          notPreserved();
          logger.debug(`Copy also failed: ${String(outcome.error)}`);

          throw outcome.error;
        }

        // `reread` comes only with `expectBytes`, which this store never
        // passes. Should it come, nothing was preserved: fail closed all the same.
        notPreserved();
        logger.debug(`Re-read failed: ${String(outcome.error)}`);

        throw outcome.error;

      case "changed":
        // Also only with `expectBytes`. Nothing was preserved, so the read fails.
        notPreserved();

        throw new Error(`Settings file ${path} changed while it was being preserved`);
    }
  }

  const clearTimer = (): void => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  };

  /** Take the debounced payload (clearing its timer); undefined when nothing is pending. */
  const takePending = (): Record<string, unknown> | undefined => {
    clearTimer();
    const toWrite = pending;

    pending = undefined;

    return toWrite;
  };

  const scheduleIn = (delayMs: number): void => {
    clearTimer();
    timer = setTimeout(() => {
      timer = undefined;
      const toWrite = pending;

      pending = undefined;

      if (toWrite !== undefined) enqueue(toWrite);
    }, delayMs);
  };

  /** Keep a payload whose write failed pending, and retry it on the back-off schedule. */
  function keepForRetry(payload: Record<string, unknown>): void {
    pending = payload;
    const delay = retryDelaysMs[retryAttempt];

    if (delay === undefined) {
      logger.error(
        "Settings save keeps failing; the last change is kept in memory and retried on the next save or at shutdown",
      );

      return;
    }

    retryAttempt++;
    logger.debug(`Retrying the settings save in ${delay} ms (attempt ${retryAttempt})`);
    scheduleIn(delay);
  }

  function enqueue(toWrite: Record<string, unknown>): void {
    const generation = syncGeneration;

    inFlightPayload = toWrite;
    inFlight = inFlight
      .then(() => writeNow(toWrite, generation))
      .then(
        () => {
          if (inFlightPayload === toWrite) inFlightPayload = undefined;

          retryAttempt = 0;
        },
        (error: unknown) => {
          logger.error(`Settings save failed: ${String(error)}`);

          if (inFlightPayload === toWrite) inFlightPayload = undefined;

          // Keep the payload unless a newer save has already superseded it —
          // written synchronously, debounced in `pending`, or enqueued behind
          // this one (then `inFlightPayload` is that newer payload, not ours):
          // re-queuing the older snapshot would let its retry overwrite the
          // newer write. Kept, it goes back to `pending`, where a later save()
          // replaces it and the shutdown flushSync() lands it.
          if (generation !== syncGeneration || pending !== undefined || inFlightPayload !== undefined) return;

          keepForRetry(toWrite);
        },
      );
  }

  return {
    path,

    async load() {
      let text: string;

      try {
        text = decodeSettingsText(await readFile(path));
      } catch (error: unknown) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;

        throw error;
      }

      try {
        const parsed: unknown = JSON.parse(text);

        if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
          throw new Error("It is valid JSON but does not hold a settings object");
        }

        // Inside this try on purpose: a reason (or a throw) takes the same
        // move-aside path as a parse error, never the fail-closed read error.
        const invalid = opts.validate?.(parsed as Record<string, unknown>);

        if (invalid !== undefined) throw new Error(invalid);

        return parsed as Record<string, unknown>;
      } catch (error: unknown) {
        // A position exists only for a JSON.parse failure: a refused object or
        // a validator's reason is valid JSON (#1653). And the locator must never
        // stop the file being preserved — it recurses per nesting level, so a
        // deeply nested text can overflow the stack.
        const location = error instanceof SyntaxError ? locateJsonErrorSafely(text) : undefined;

        // The location goes in the ERROR line itself, not only the debug one:
        // this runs before the settings (and so `debugLogging`) have loaded,
        // so the debug detail never reaches a support log (#1036).
        logger.error(
          `Settings file could not be parsed${location === undefined ? "" : ` at line ${location.line}, column ${location.column}`}; moving it aside and ${opts.rejectedFallback ?? "migrating from the deck host"}`,
        );
        // Synchronous (#1741): it runs at most once per start, on a file of
        // kilobytes, before the store is ready — so nothing else writes the
        // file meanwhile, and no exit can cut it between two awaited steps.
        // A stamped name copied plainly: a same-millisecond collision must not
        // become a failed preserve, which here would fail the read.
        const outcome = preserveAside({
          path,
          reason: "corrupt",
          now: new Date(),
          naming: "stamped",
          afterCopy: "unlink-original",
        });
        const preservedAt = reportPreserved(outcome, error);

        try {
          opts.onRejected?.({
            path,
            reason: error instanceof Error ? error.message : String(error),
            ...(location === undefined ? {} : { location }),
            preservedAt,
          });
        } catch (reportError: unknown) {
          logger.error("Could not report the rejected settings file");
          logger.debug(`Report error: ${String(reportError)}`);
        }

        return undefined;
      }
    },

    save(settings) {
      pending = settings;
      // A fresh save resets any failure back-off: it is a new payload.
      retryAttempt = 0;
      scheduleIn(debounceMs);
    },

    async flush() {
      const toWrite = takePending();

      if (toWrite !== undefined) enqueue(toWrite);

      await inFlight;
    },

    flushSync() {
      // The newest payload wins: a still-debounced save supersedes an
      // in-flight one; with nothing debounced, an async write that has not
      // confirmed yet is re-done synchronously — process.exit() would
      // otherwise abandon its rename mid-way and lose it.
      const debounced = takePending();
      const toWrite = debounced ?? inFlightPayload;

      if (toWrite === undefined) return true;

      // Same atomic shape as writeNow(), synchronously: a shutdown must not be
      // the one write that can leave a half-written settings file behind. The
      // usual caller is process.on("exit"), where the async chain never gets
      // another turn — so this sync write is the last one. A caller that runs
      // on gets the same promise: an older async write still on its way is
      // superseded (`syncGeneration`). Temp `<path>.<pid>.sync.tmp`, removed on failure.
      try {
        writeFileAtomicSync(path, serialize(toWrite), { variant: "sync" });
        syncGeneration++;
        lastSynced = toWrite;
        inFlightPayload = undefined;
        retryAttempt = 0;
        logger.debug(`Settings written synchronously: ${path}`);

        return true;
      } catch (error: unknown) {
        logger.error(`Settings synchronous write failed: ${String(error)}`);

        // Taken out of `pending` above, so it goes back; an in-flight payload
        // is still its own async write's to land or retry.
        if (debounced !== undefined) keepForRetry(debounced);

        return false;
      }
    },
  };
}

/** Test / harness store: no disk. `saved` records every save() payload in order. */
export function createMemorySettingsStore(
  initial?: Record<string, unknown>,
): SettingsStore & { readonly saved: Array<Record<string, unknown>> } {
  const saved: Array<Record<string, unknown>> = [];

  return {
    path: "<memory>",
    saved,
    load: async () => (initial === undefined ? undefined : { ...initial }),
    save: (settings) => {
      saved.push({ ...settings });
    },
    flush: async () => {},
    // save() records immediately, so there is never anything pending to land.
    flushSync: () => true,
  };
}
