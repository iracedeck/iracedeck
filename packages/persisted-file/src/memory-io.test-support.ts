/**
 * An in-memory {@link PersistedFileIo} for the leaf's tests: a flat map of
 * files, listed in the order they were created, where every operation is
 * counted and any one can be refused by a hook.
 */
import { basename, dirname, normalize } from "node:path";

import type { PersistedFileIo } from "./persisted-file-io.js";

export type MemoryIoOp = keyof PersistedFileIo;

/** Return an error to throw it from the operation, or undefined to let it run. */
export type MemoryIoHook = (...args: string[]) => unknown;

export interface MemoryIo extends PersistedFileIo {
  /** Full (normalized) path → bytes, in creation order. */
  readonly files: Map<string, Buffer>;
  readonly mtimes: Map<string, number>;
  readonly alivePids: Set<number>;
  /** Every operation in call order, with its path arguments. */
  readonly calls: Array<{ op: MemoryIoOp; args: string[] }>;
  /** Refuse an operation: the hook's non-undefined return is thrown. */
  fail(op: MemoryIoOp, hook: MemoryIoHook): void;
  count(op: MemoryIoOp): number;
  /** The names in `directory`, in creation order. */
  list(directory: string): string[];
}

export function errnoError(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`${code}: simulated`), { code });
}

export function createMemoryIo(): MemoryIo {
  const files = new Map<string, Buffer>();
  const mtimes = new Map<string, number>();
  const alivePids = new Set<number>();
  const calls: Array<{ op: MemoryIoOp; args: string[] }> = [];
  const hooks = new Map<MemoryIoOp, MemoryIoHook>();

  const enter = (op: MemoryIoOp, ...args: string[]): void => {
    calls.push({ op, args });
    const error = hooks.get(op)?.(...args);

    if (error !== undefined) throw error;
  };

  const key = (path: string): string => normalize(path);

  const get = (path: string): Buffer => {
    const bytes = files.get(key(path));

    if (bytes === undefined) throw errnoError("ENOENT");

    return bytes;
  };

  const list = (directory: string): string[] =>
    [...files.keys()].filter((path) => dirname(path) === key(directory)).map((path) => basename(path));

  return {
    files,
    mtimes,
    alivePids,
    calls,
    fail: (op, hook) => {
      hooks.set(op, hook);
    },
    count: (op) => calls.filter((call) => call.op === op).length,
    list,
    readBytes(path) {
      enter("readBytes", path);

      return Buffer.from(get(path));
    },
    writeText(path, text) {
      enter("writeText", path);
      files.set(key(path), Buffer.from(text, "utf-8"));
    },
    rename(from, to) {
      enter("rename", from, to);
      const bytes = get(from);

      files.delete(key(from));
      files.set(key(to), bytes);
    },
    unlink(path) {
      enter("unlink", path);
      get(path);
      files.delete(key(path));
    },
    copy(from, to, { exclusive }) {
      enter("copy", from, to, exclusive ? "exclusive" : "plain");
      const bytes = get(from);

      if (exclusive && files.has(key(to))) throw errnoError("EEXIST");

      files.set(key(to), Buffer.from(bytes));
    },
    mkdirp(path) {
      enter("mkdirp", path);
    },
    readdir(path) {
      enter("readdir", path);

      return list(path);
    },
    exists(path) {
      enter("exists", path);

      return files.has(key(path));
    },
    mtimeMs(path) {
      enter("mtimeMs", path);
      get(path);

      return mtimes.get(key(path)) ?? 0;
    },
    isProcessAlive(pid) {
      enter("isProcessAlive", String(pid));

      return alivePids.has(pid);
    },
  };
}
