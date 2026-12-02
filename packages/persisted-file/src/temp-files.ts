/**
 * The atomic replace and the stale-temp sweep (#1741). Both live in this one
 * module because both depend on the temp file's name, which is built in one
 * place ({@link tempPathFor}) and read in one place ({@link parseTempName}),
 * its exact inverse. Neither is exported: a writer and its sweep cannot
 * disagree on what a temp file is, and no store can build one beside them.
 */
import { mkdir, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { nodePersistedFileIo, type PersistedFileIo } from "./persisted-file-io.js";

/** The two temp names a write leaves: `<path>.<pid>.tmp` and `<path>.<pid>.sync.tmp`. */
type TempVariant = "plain" | "sync";

/** The one place a temp name is built: `<path>.<pid>.tmp` ("plain") or `<path>.<pid>.sync.tmp` ("sync"). */
function tempPathFor(path: string, pid: number, variant: TempVariant): string {
  return variant === "plain" ? `${path}.${pid}.tmp` : `${path}.${pid}.sync.tmp`;
}

/**
 * A name in the folder → the file a temp was written for, its writer's pid and
 * its variant; `undefined` for a name that is not a temp of either variant.
 * The exact inverse of {@link tempPathFor} on a file name: the pid is the last
 * all-digit segment before `.tmp` or `.sync.tmp`, so a file name with dots of
 * its own (or none ending in `.json`) still parses back to itself.
 */
function parseTempName(name: string): { file: string; pid: number; variant: TempVariant } | undefined {
  const match = /^(.+)\.(\d+)(\.sync)?\.tmp$/.exec(name);

  if (match === null) return undefined;

  return { file: match[1], pid: Number(match[2]), variant: match[3] === undefined ? "plain" : "sync" };
}

/**
 * Atomic replace: mkdir -p the folder, write the temp file, rename it over
 * `path`; on any failure unlink the temp (best effort) and rethrow. A reader
 * never sees a partial file. Uses `node:fs/promises` (the "plain" temp), for a
 * write that must not block the main thread.
 *
 * `shouldReplace` is asked once the temp is written: on `false` the temp is
 * removed and the file left as it is, for a write overtaken meanwhile. Answers
 * whether the file was replaced.
 */
export async function writeFileAtomic(
  path: string,
  text: string,
  options: { pid?: number; shouldReplace?: () => boolean },
): Promise<boolean> {
  const tmp = tempPathFor(path, options.pid ?? process.pid, "plain");

  try {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(tmp, text, "utf-8");

    if (options.shouldReplace?.() === false) {
      await unlink(tmp);

      return false;
    }

    await rename(tmp, path);

    return true;
  } catch (error: unknown) {
    // Never leave a half-written temp file behind for the user to find.
    await unlink(tmp).catch(() => undefined);
    throw error;
  }
}

/**
 * {@link writeFileAtomic}, synchronously: for a shutdown flush, where an
 * `exit` handler gets no event-loop turn, and for a store whose I/O is
 * synchronous throughout. `variant` names the temp file.
 */
export function writeFileAtomicSync(
  path: string,
  text: string,
  options: { variant: "plain" | "sync"; pid?: number; io?: PersistedFileIo },
): void {
  const io = options.io ?? nodePersistedFileIo;
  const tmp = tempPathFor(path, options.pid ?? process.pid, options.variant);

  try {
    io.mkdirp(dirname(path));
    io.writeText(tmp, text);
    io.rename(tmp, path);
  } catch (error: unknown) {
    try {
      io.unlink(tmp);
    } catch {
      // best effort — the temp file may never have been created
    }

    throw error;
  }
}

export interface SweepStaleTempsOptions {
  directory: string;
  /** Whether `fileName` is one of this store's own files (`session_\d+\.json`, `track_\d+\.json`). */
  base: (fileName: string) => boolean;
  /** The temp variants this store writes. */
  variants: ReadonlyArray<"plain" | "sync">;
  /** "none": remove every match. Otherwise keep a temp whose pid is another running process and that is younger than `staleAfterMs`. */
  liveWriters: "none" | { ownPid: number; staleAfterMs: number; now: Date };
  io?: PersistedFileIo;
}

/** One entry per matching temp file, in the order the folder listed them. */
export type SweepStaleTempsResult = Array<{ name: string; outcome: "removed" | "kept" | "failed"; error?: unknown }>;

/**
 * Remove temp files a crashed process left, per the live-writer policy.
 * Touches only the temps of `base`'s files in the listed variants; an
 * unreadable or missing folder yields an empty list, and a failure on one name
 * (its unlink, or reading its mtime) is a `failed` entry that never stops the
 * sweep. Under a live-writer policy our own pid is a previous process's: this
 * one has not written yet. Logs nothing and never throws.
 */
export function sweepStaleTemps(options: SweepStaleTempsOptions): SweepStaleTempsResult {
  const { directory, base, variants, liveWriters } = options;
  const io = options.io ?? nodePersistedFileIo;
  const result: SweepStaleTempsResult = [];
  let names: string[];

  try {
    names = io.readdir(directory);
  } catch {
    return result; // no folder yet, or unreadable — nothing to clean
  }

  for (const name of names) {
    try {
      const temp = parseTempName(name);

      if (temp === undefined || !variants.includes(temp.variant) || !base(temp.file)) continue;

      const path = join(directory, name);

      if (liveWriters !== "none") {
        const ageMs = liveWriters.now.getTime() - io.mtimeMs(path);

        // Another live plugin process may be mid-write in the same folder.
        if (temp.pid !== liveWriters.ownPid && ageMs < liveWriters.staleAfterMs && io.isProcessAlive(temp.pid)) {
          result.push({ name, outcome: "kept" });
          continue;
        }
      }

      io.unlink(path);
      result.push({ name, outcome: "removed" });
    } catch (error: unknown) {
      result.push({ name, outcome: "failed", error });
    }
  }

  return result;
}
