/**
 * Preserving a file aside before anything writes over it (#1741): the one
 * copy of what the settings, replay and track stores each did in their own
 * `moveAside`. Every decision here is a decision about whether a user's file
 * may be written over, so it is reviewed at `xhigh` (the `review-process` skill).
 *
 * It logs nothing: each store's lines, their levels and their order are its
 * own, so this returns facts (the branch taken, the planned name, the aside,
 * the rename, copy and unlink errors) and the store writes its lines from
 * them. Synchronous only (spec decision 3): the replay store's load and
 * the shared-file engine's I/O are synchronous by contract, and an async twin of this
 * many branches would be the second copy that drifts.
 */
import { basename, dirname, join } from "node:path";

import { nodePersistedFileIo, type PersistedFileIo } from "./persisted-file-io.js";

/** `2026-11-29T10-11-12-345Z`: an ISO time with `:` and `.` replaced, safe in a Windows file name. */
export function isoStamp(date: Date): string {
  return date.toISOString().replace(/[:.]/g, "-");
}

export interface PreserveAsideOptions {
  path: string;
  /** The aside's kind: `corrupt`, or the shared-file engine's `mismatch`. */
  reason: string;
  /** The stamp in the aside's name. */
  now: Date;
  /** "stamped": `<stem>.<reason>-<iso>.json`, copied with a plain copy. "free": the first of that name, `-1`, `-2` … that does not exist, copied exclusively. */
  naming: "stamped" | "free";
  /** After a copy (or an identical aside found): try to unlink the original, or leave it for the write that follows. */
  afterCopy: "unlink-original" | "keep-original";
  /** When given, re-read the file first and move it only while it still holds exactly these bytes. */
  expectBytes?: Buffer;
  io?: PersistedFileIo;
}

/**
 * Every path here is a full path. `planned` is the aside name `preserveAside`
 * chose before its first rename; `aside` is where the file is preserved now
 * (`planned` for `renamed` and `copied`, the older aside for `identical`).
 */
export type PreserveAsideOutcome =
  | { kind: "renamed"; planned: string; aside: string }
  | { kind: "copied"; planned: string; aside: string; renameError: unknown; unlinkError?: unknown }
  | { kind: "identical"; planned: string; aside: string; renameError: unknown; unlinkError?: unknown }
  /** Only with `expectBytes`: the file is gone or holds other bytes now, so no name was planned. Classify again. */
  | { kind: "changed" }
  /** Only with `expectBytes`: the re-read failed before a name was planned. The original must not be written over. */
  | { kind: "failed"; stage: "reread"; error: unknown }
  /** The copy fallback failed (re-reading the original, listing the folder, or copying). The original must not be written over. */
  | { kind: "failed"; stage: "preserve"; planned: string; error: unknown; renameError: unknown };

/** The path less a trailing `.json`: the aside stem, as every store derived it (an override not ending in `.json` keeps its whole name). */
function stemOf(path: string): string {
  return path.replace(/\.json$/, "");
}

function isNotFound(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as NodeJS.ErrnoException).code === "ENOENT";
}

/**
 * The full path of an existing `<stem>.<reason>-*.json` sibling whose bytes
 * equal `original`, or undefined: a file that survives every attempt (locked,
 * undeletable) is then preserved once, not once per start. An older aside that
 * cannot be read (locked, or a directory by that name) is simply no match; it
 * must not stop the file being copied (#1036). Bytes, never decoded text: two
 * different invalid-UTF-8 files decode to the same replacement characters.
 * Listing the folder may throw, which the caller takes as a failed preserve.
 */
function findIdenticalAside(path: string, reason: string, original: Buffer, io: PersistedFileIo): string | undefined {
  const directory = dirname(path);
  const prefix = `${stemOf(basename(path))}.${reason}-`;

  for (const name of io.readdir(directory)) {
    if (!name.startsWith(prefix) || !name.endsWith(".json")) continue;

    const candidatePath = join(directory, name);
    let candidate: Buffer;

    try {
      candidate = io.readBytes(candidatePath);
    } catch {
      continue;
    }

    if (original.equals(candidate)) return candidatePath;
  }

  return undefined;
}

/**
 * Preserve the file at `path` under `<stem>.<reason>-<iso>.json` before
 * anything writes over it. Never throws.
 *
 * In order: with `expectBytes`, re-read the file (`ENOENT` → `changed`,
 * another error → `failed`/`reread`, different bytes → `changed`); plan the
 * aside name; try the rename (`renamed`); on refusal, read the original's
 * bytes (the re-read ones when `expectBytes` was given), look for an identical
 * aside, copy to `planned` when there is none (exclusive under `free` naming,
 * so a lost race fails rather than overwrites; plain under `stamped`, so a
 * same-millisecond collision is not a failed preserve), then apply
 * `afterCopy`, reporting an unlink failure in the outcome and never as a
 * failure. Any throw in the copy fallback is `failed`/`preserve`.
 *
 * `planned` is always the name chosen; the one exception is a name that could
 * not be planned at all (an invalid `now`, or an injected `exists` that throws,
 * neither of which the default io or a store's clock produces), reported as
 * `failed`/`preserve` with `planned` the candidate under check, or `""` when
 * not even the stamp could be built.
 */
export function preserveAside(options: PreserveAsideOptions): PreserveAsideOutcome {
  const { path, reason, now, naming, afterCopy, expectBytes } = options;
  const io = options.io ?? nodePersistedFileIo;
  let reread: Buffer | undefined;

  if (expectBytes !== undefined) {
    try {
      reread = io.readBytes(path);
    } catch (error: unknown) {
      if (isNotFound(error)) return { kind: "changed" };

      return { kind: "failed", stage: "reread", error };
    }

    if (!reread.equals(expectBytes)) return { kind: "changed" };
  }

  let planned = "";

  try {
    const stamped = `${stemOf(path)}.${reason}-${isoStamp(now)}`;

    planned = `${stamped}.json`;

    if (naming === "free") {
      for (let n = 1; io.exists(planned); n++) planned = `${stamped}-${n}.json`;
    }
  } catch (error: unknown) {
    return { kind: "failed", stage: "preserve", planned, error, renameError: undefined };
  }

  try {
    io.rename(path, planned);

    return { kind: "renamed", planned, aside: planned };
  } catch (renameError: unknown) {
    // Copy fallback: the original could not be moved (held open by another
    // process, or no rename right on the folder). Preserve a copy — unless an
    // aside with the very same bytes already exists, which is what a
    // start-after-start re-read of one stuck file produces.
    let kind: "copied" | "identical";
    let aside: string;

    try {
      const original = reread ?? io.readBytes(path);
      const existing = findIdenticalAside(path, reason, original, io);

      if (existing === undefined) {
        io.copy(path, planned, { exclusive: naming === "free" });
        kind = "copied";
        aside = planned;
      } else {
        kind = "identical";
        aside = existing;
      }
    } catch (error: unknown) {
      return { kind: "failed", stage: "preserve", planned, error, renameError };
    }

    if (afterCopy === "unlink-original") {
      // So the next start does not preserve it yet again. A file that cannot
      // be removed either is locked; the identical-aside check is what keeps
      // that case from growing one copy per start for as long as it lasts.
      try {
        io.unlink(path);
      } catch (unlinkError: unknown) {
        return { kind, planned, aside, renameError, unlinkError };
      }
    }

    return { kind, planned, aside, renameError };
  }
}
