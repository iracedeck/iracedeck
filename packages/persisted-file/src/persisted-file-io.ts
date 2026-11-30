/**
 * The synchronous file operations the persisted-file primitives use (#1741):
 * track-store's `TrackStoreIo`, generalised, so a test can refuse, fail,
 * count or interleave each one. The default reaches `node:fs` at call time,
 * so a store test that mocks `node:fs` for its worker still reaches it.
 */
import {
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";

/** The synchronous file operations the primitives use; track-store's `TrackStoreIo`, generalised. */
export interface PersistedFileIo {
  /** The file's raw bytes: compared as bytes, never as decoded text. */
  readBytes(path: string): Buffer;
  /** Write `text` as UTF-8, replacing the file. */
  writeText(path: string, text: string): void;
  rename(from: string, to: string): void;
  unlink(path: string): void;
  /** Copy `from` to `to`; `exclusive` fails when `to` exists instead of overwriting it. */
  copy(from: string, to: string, options: { exclusive: boolean }): void;
  /** `mkdir -p`. */
  mkdirp(path: string): void;
  readdir(path: string): string[];
  exists(path: string): boolean;
  mtimeMs(path: string): number;
  /** Whether a process with this pid is running. */
  isProcessAlive(pid: number): boolean;
}

export const nodePersistedFileIo: PersistedFileIo = {
  readBytes: (path) => readFileSync(path),
  writeText: (path, text) => writeFileSync(path, text, "utf-8"),
  rename: (from, to) => renameSync(from, to),
  unlink: (path) => unlinkSync(path),
  // A plain copy passes no mode, exactly the call the settings and replay
  // stores made before #1741; only the exclusive one adds COPYFILE_EXCL.
  copy: (from, to, { exclusive }) => {
    if (exclusive) copyFileSync(from, to, constants.COPYFILE_EXCL);
    else copyFileSync(from, to);
  },
  mkdirp: (path) => {
    mkdirSync(path, { recursive: true });
  },
  readdir: (path) => readdirSync(path),
  exists: (path) => existsSync(path),
  mtimeMs: (path) => statSync(path).mtimeMs,
  isProcessAlive: (pid) => {
    try {
      process.kill(pid, 0);

      return true;
    } catch (error: unknown) {
      // EPERM: the process exists but belongs to someone else.
      return (error as NodeJS.ErrnoException).code === "EPERM";
    }
  },
};
