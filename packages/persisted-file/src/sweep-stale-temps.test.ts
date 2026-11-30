import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createMemoryIo, errnoError, type MemoryIo } from "./memory-io.test-support.js";
import { sweepStaleTemps, type SweepStaleTempsOptions, writeFileAtomicSync } from "./temp-files.js";

const DIR = join("/mem", "replays");
const NOW = new Date("2026-11-29T10:00:00.000Z");
const STALE_AFTER_MS = 10 * 60_000;
const OWN_PID = 100;

const SESSION = (name: string): boolean => /^session_\d+\.json$/.test(name);

function sweep(io: MemoryIo, overrides: Partial<SweepStaleTempsOptions> = {}) {
  return sweepStaleTemps({
    directory: DIR,
    base: SESSION,
    variants: ["plain", "sync"],
    liveWriters: "none",
    io,
    ...overrides,
  });
}

function put(io: MemoryIo, name: string, ageMs = 0): void {
  const path = join(DIR, name);

  io.files.set(path, Buffer.from("partial"));
  io.mtimes.set(path, NOW.getTime() - ageMs);
}

/** A write that crashed after its temp file landed: the rename and the cleanup both refused, so the temp stays. */
function crashedWrite(io: MemoryIo, path: string, variant: "plain" | "sync", pid: number): void {
  const crashing: MemoryIo = {
    ...io,
    rename: () => {
      throw errnoError("EPERM");
    },
    unlink: () => {
      throw errnoError("EPERM");
    },
  };

  expect(() => writeFileAtomicSync(path, "{}\n", { variant, pid, io: crashing })).toThrow(/EPERM/);
}

describe("the temp-name round trip", () => {
  const BASES = ["session_7.json", "global-settings.json", "cameras.json", "a.b.c.json", "fresh", "fresh.settings"];

  for (const variant of ["plain", "sync"] as const) {
    for (const pid of [1, 4242, 987654]) {
      for (const fileName of BASES) {
        it(`finds exactly the ${variant} temp a write for ${fileName} by pid ${pid} leaves, and parses it back`, () => {
          const io = createMemoryIo();
          const asked: string[] = [];

          crashedWrite(io, join(DIR, fileName), variant, pid);

          const [temp] = io.list(DIR);

          io.mtimes.set(join(DIR, temp), NOW.getTime());
          io.alivePids.add(pid);

          // The live-writer policy keeps a young temp of another live pid,
          // which is only possible when the sweep parsed out the same pid.
          const result = sweepStaleTemps({
            directory: DIR,
            base: (name) => {
              asked.push(name);

              return name === fileName;
            },
            variants: [variant],
            liveWriters: { ownPid: pid + 1, staleAfterMs: STALE_AFTER_MS, now: NOW },
            io,
          });

          expect(result).toEqual([{ name: temp, outcome: "kept" }]);
          expect(asked).toEqual([fileName]);
          expect(io.calls.filter((call) => call.op === "isProcessAlive").map((call) => call.args[0])).toEqual([
            String(pid),
          ]);

          // The other variant's sweep does not take it for one of its own.
          const other = variant === "plain" ? "sync" : "plain";

          expect(
            sweepStaleTemps({ directory: DIR, base: () => true, variants: [other], liveWriters: "none", io }),
          ).toEqual([]);
          // And "none" removes it.
          expect(
            sweepStaleTemps({ directory: DIR, base: () => true, variants: [variant], liveWriters: "none", io }),
          ).toEqual([{ name: temp, outcome: "removed" }]);
          expect(io.list(DIR)).toEqual([]);
        });
      }
    }
  }

  it("takes no name that is not a temp of either variant", () => {
    const io = createMemoryIo();

    for (const name of [
      "session_7.json", // the bare file
      "session_7.json.tmp", // a .tmp with no pid
      "session_7.json.12a.tmp", // a pid that is not digits
      "session_7.json.-12.tmp",
      "session_7.json.12.sync", // no .tmp
      "session_7.json.sync.tmp", // sync with no pid
      "session_7.json.12.tmp.bak",
      ".12.tmp", // no file
    ]) {
      put(io, name);
    }

    expect(sweep(io, { base: () => true })).toEqual([]);
    expect(io.count("unlink")).toBe(0);
  });
});

describe("sweepStaleTemps", () => {
  let io: MemoryIo;

  beforeEach(() => {
    io = createMemoryIo();
  });

  it("touches only temps whose file `base` accepts and whose variant is listed", () => {
    put(io, "session_1.json.5.tmp");
    put(io, "session_1.json.5.sync.tmp");
    put(io, "track_1.json.5.tmp"); // another store's file
    put(io, "global-settings.json.5.tmp");

    expect(sweep(io, { variants: ["plain"] })).toEqual([{ name: "session_1.json.5.tmp", outcome: "removed" }]);
    expect(io.list(DIR)).toEqual(["session_1.json.5.sync.tmp", "track_1.json.5.tmp", "global-settings.json.5.tmp"]);
  });

  it("removes every match under `none`, whatever its pid and age, reading no mtime", () => {
    io.alivePids.add(5);
    put(io, "session_1.json.5.tmp");
    put(io, "session_2.json.6.sync.tmp", 1);

    expect(sweep(io)).toEqual([
      { name: "session_1.json.5.tmp", outcome: "removed" },
      { name: "session_2.json.6.sync.tmp", outcome: "removed" },
    ]);
    expect(io.count("mtimeMs")).toBe(0);
    expect(io.count("isProcessAlive")).toBe(0);
  });

  it("lists the result in the folder's order, removed, kept and failed interleaved as met", () => {
    io.alivePids.add(7);
    io.alivePids.add(9);
    put(io, "session_1.json.6.tmp"); // a dead pid
    put(io, "session_2.json.7.tmp"); // another live pid, young
    put(io, "notes.txt");
    put(io, "session_3.json.8.tmp"); // its unlink fails
    put(io, `session_4.json.${OWN_PID}.sync.tmp`); // our own pid: a previous process's
    put(io, "session_5.json.9.tmp", STALE_AFTER_MS); // another live pid, but old: the pid was reused
    put(io, "session_6.json.7.sync.tmp", STALE_AFTER_MS - 1); // live and just young enough
    io.fail("unlink", (path) => (path.endsWith("session_3.json.8.tmp") ? errnoError("EBUSY") : undefined));

    const result = sweep(io, { liveWriters: { ownPid: OWN_PID, staleAfterMs: STALE_AFTER_MS, now: NOW } });

    expect(result.map(({ name, outcome }) => [name, outcome])).toEqual([
      ["session_1.json.6.tmp", "removed"],
      ["session_2.json.7.tmp", "kept"],
      ["session_3.json.8.tmp", "failed"],
      [`session_4.json.${OWN_PID}.sync.tmp`, "removed"],
      ["session_5.json.9.tmp", "removed"],
      ["session_6.json.7.sync.tmp", "kept"],
    ]);
    expect((result[2].error as NodeJS.ErrnoException).code).toBe("EBUSY");
    expect(result.filter((entry) => entry.outcome !== "failed").every((entry) => entry.error === undefined)).toBe(true);
    expect(io.list(DIR)).toEqual([
      "session_2.json.7.tmp",
      "notes.txt",
      "session_3.json.8.tmp",
      "session_6.json.7.sync.tmp",
    ]);
  });

  it("asks whether a pid is alive only for another pid's young temp", () => {
    put(io, `session_1.json.${OWN_PID}.tmp`);
    put(io, "session_2.json.6.tmp", STALE_AFTER_MS);
    put(io, "session_3.json.7.tmp");

    sweep(io, { liveWriters: { ownPid: OWN_PID, staleAfterMs: STALE_AFTER_MS, now: NOW } });

    expect(io.calls.filter((call) => call.op === "isProcessAlive").map((call) => call.args[0])).toEqual(["7"]);
  });

  it("makes an mtime failure a `failed` entry and goes on", () => {
    put(io, "session_1.json.6.tmp");
    put(io, "session_2.json.7.tmp");
    io.fail("mtimeMs", (path) => (path.endsWith("session_1.json.6.tmp") ? errnoError("ENOENT") : undefined));

    const result = sweep(io, { liveWriters: { ownPid: OWN_PID, staleAfterMs: STALE_AFTER_MS, now: NOW } });

    expect(result.map(({ name, outcome }) => [name, outcome])).toEqual([
      ["session_1.json.6.tmp", "failed"],
      ["session_2.json.7.tmp", "removed"],
    ]);
  });

  it("gives an empty list for an unreadable or missing folder", () => {
    io.fail("readdir", () => errnoError("ENOENT"));
    expect(sweep(io)).toEqual([]);

    io.fail("readdir", () => errnoError("EACCES"));
    expect(sweep(io)).toEqual([]);
  });

  it("never throws, even when `base` does", () => {
    put(io, "session_1.json.6.tmp");

    const result = sweep(io, {
      base: () => {
        throw new Error("predicate");
      },
    });

    expect(result).toMatchObject([{ name: "session_1.json.6.tmp", outcome: "failed" }]);
  });

  describe("a real folder", () => {
    let dir: string;

    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), "ird-persisted-file-"));
    });

    afterEach(() => {
      rmSync(dir, { recursive: true, force: true });
    });

    it("removes a temp, keeps everything else, and lists nothing for a missing folder", () => {
      writeFileSync(join(dir, "session_1.json"), "{}");
      writeFileSync(join(dir, "session_1.json.99999999.tmp"), "partial");
      writeFileSync(join(dir, "session_1.corrupt-2026.json"), "x");
      mkdirSync(join(dir, "session_2.json.5.tmp")); // a directory by a temp's name cannot be unlinked

      const result = sweepStaleTemps({ directory: dir, base: SESSION, variants: ["plain"], liveWriters: "none" });

      expect(result.map(({ name, outcome }) => [name, outcome])).toEqual(
        expect.arrayContaining([
          ["session_1.json.99999999.tmp", "removed"],
          ["session_2.json.5.tmp", "failed"],
        ]),
      );
      expect(result).toHaveLength(2);
      expect(readdirSync(dir).sort()).toEqual([
        "session_1.corrupt-2026.json",
        "session_1.json",
        "session_2.json.5.tmp",
      ]);
      expect(
        sweepStaleTemps({ directory: join(dir, "missing"), base: SESSION, variants: ["plain"], liveWriters: "none" }),
      ).toEqual([]);
    });
  });
});
