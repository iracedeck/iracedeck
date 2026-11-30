import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, normalize } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createMemoryIo, errnoError, type MemoryIo } from "./memory-io.test-support.js";
import { nodePersistedFileIo, type PersistedFileIo } from "./persisted-file-io.js";
import { isoStamp, preserveAside, type PreserveAsideOptions } from "./preserve-aside.js";

const NOW = new Date("2026-11-29T10:11:12.345Z");
const STAMP = "2026-11-29T10-11-12-345Z";
const DIR = join("/mem", "store");
const FILE = join(DIR, "session_7.json");
const CORRUPT = Buffer.from("{ not json");

function stampedAside(reason = "corrupt", suffix = ""): string {
  return join(DIR, `session_7.${reason}-${STAMP}${suffix}.json`);
}

function options(io: PersistedFileIo, overrides: Partial<PreserveAsideOptions> = {}): PreserveAsideOptions {
  return { path: FILE, reason: "corrupt", now: NOW, naming: "stamped", afterCopy: "unlink-original", io, ...overrides };
}

function refuseRename(io: MemoryIo): void {
  io.fail("rename", () => errnoError("EPERM"));
}

describe("isoStamp", () => {
  it("is an ISO time with `:` and `.` replaced, safe in a Windows file name", () => {
    expect(isoStamp(NOW)).toBe(STAMP);
    expect(isoStamp(new Date("2026-01-02T03:04:05.006Z"))).toBe("2026-01-02T03-04-05-006Z");
  });
});

describe("preserveAside (in memory)", () => {
  let io: MemoryIo;

  beforeEach(() => {
    io = createMemoryIo();
    io.files.set(FILE, CORRUPT);
  });

  it("renames the file to the stamped aside when the rename succeeds, copying nothing", () => {
    const outcome = preserveAside(options(io));

    expect(outcome).toEqual({ kind: "renamed", planned: stampedAside(), aside: stampedAside() });
    expect(io.files.has(FILE)).toBe(false);
    expect(io.files.get(stampedAside())).toEqual(CORRUPT);
    expect(io.count("copy")).toBe(0);
    expect(io.count("readdir")).toBe(0);
  });

  it("copies the original aside when the rename is refused", () => {
    refuseRename(io);

    const outcome = preserveAside(options(io));

    expect(outcome).toMatchObject({ kind: "copied", planned: stampedAside(), aside: stampedAside() });
    expect(outcome.kind === "copied" && (outcome.renameError as NodeJS.ErrnoException).code).toBe("EPERM");
    expect(io.files.get(stampedAside())).toEqual(CORRUPT);
    expect(io.files.has(FILE)).toBe(false); // unlink-original
  });

  it("takes an older aside that throws EBUSY on read as no match, and copies", () => {
    refuseRename(io);
    const older = join(DIR, "session_7.corrupt-older.json");

    io.files.set(older, CORRUPT);
    io.fail("readBytes", (path) => (path === older ? errnoError("EBUSY") : undefined));

    const outcome = preserveAside(options(io));

    expect(outcome).toMatchObject({ kind: "copied", aside: stampedAside() });
    expect(io.files.get(stampedAside())).toEqual(CORRUPT);
  });

  it("finds an identical older aside: nothing copied, `aside` its full path", () => {
    refuseRename(io);
    const older = join(DIR, "session_7.corrupt-2026-01-01T00-00-00-000Z.json");

    io.files.set(older, Buffer.from(CORRUPT));

    const outcome = preserveAside(options(io));

    expect(outcome).toMatchObject({ kind: "identical", planned: stampedAside(), aside: older });
    expect(io.count("copy")).toBe(0);
    expect(io.files.has(stampedAside())).toBe(false);
  });

  it("unlinks the original after `copied` and after `identical` under unlink-original", () => {
    refuseRename(io);
    preserveAside(options(io));
    expect(io.files.has(FILE)).toBe(false);

    io.files.set(FILE, CORRUPT); // the same bytes again: now an identical aside exists
    const outcome = preserveAside(options(io));

    expect(outcome.kind).toBe("identical");
    expect(io.files.has(FILE)).toBe(false);
    expect(io.count("unlink")).toBe(2);
  });

  it("reports an unlink failure as `unlinkError` with the outcome otherwise unchanged", () => {
    refuseRename(io);
    io.fail("unlink", () => errnoError("EBUSY"));

    const copied = preserveAside(options(io));

    expect(copied).toMatchObject({ kind: "copied", planned: stampedAside(), aside: stampedAside() });
    expect(copied.kind === "copied" && (copied.unlinkError as NodeJS.ErrnoException).code).toBe("EBUSY");

    const identical = preserveAside(options(io));

    expect(identical).toMatchObject({ kind: "identical", aside: stampedAside() });
    expect(identical.kind === "identical" && (identical.unlinkError as NodeJS.ErrnoException).code).toBe("EBUSY");
    expect(io.files.get(FILE)).toEqual(CORRUPT);
  });

  it("has no `unlinkError` key when the unlink succeeds", () => {
    refuseRename(io);

    expect(preserveAside(options(io))).not.toHaveProperty("unlinkError");
  });

  it("never unlinks under keep-original, after `copied` or `identical`", () => {
    refuseRename(io);

    expect(preserveAside(options(io, { afterCopy: "keep-original" })).kind).toBe("copied");
    expect(preserveAside(options(io, { afterCopy: "keep-original" })).kind).toBe("identical");
    expect(io.count("unlink")).toBe(0);
    expect(io.files.get(FILE)).toEqual(CORRUPT);
  });

  describe("planned", () => {
    it("is the stamped name `<stem>.<reason>-<iso>.json` under stamped naming, even when it exists", () => {
      io.files.set(stampedAside(), Buffer.from("other"));
      refuseRename(io);

      const outcome = preserveAside(options(io));

      expect(outcome).toMatchObject({ kind: "copied", planned: stampedAside(), aside: stampedAside() });
      expect(io.count("exists")).toBe(0);
    });

    it("is the stamped name under free naming when it is absent", () => {
      expect(preserveAside(options(io, { naming: "free" }))).toEqual({
        kind: "renamed",
        planned: stampedAside(),
        aside: stampedAside(),
      });
    });

    it("is `-1` under free naming when the stamped name exists, and `-2` when that does too", () => {
      io.files.set(stampedAside(), Buffer.from("a"));
      expect(preserveAside(options(io, { naming: "free" }))).toMatchObject({ planned: stampedAside("corrupt", "-1") });

      io.files.set(FILE, CORRUPT);
      expect(preserveAside(options(io, { naming: "free" }))).toMatchObject({ planned: stampedAside("corrupt", "-2") });
    });

    it("equals `aside` for `copied`", () => {
      refuseRename(io);
      io.files.set(stampedAside(), Buffer.from("a"));

      const outcome = preserveAside(options(io, { naming: "free" }));

      expect(outcome).toMatchObject({ kind: "copied", planned: stampedAside("corrupt", "-1") });
      expect(outcome.kind === "copied" && outcome.aside).toBe(stampedAside("corrupt", "-1"));
    });

    it("keeps the whole name as the stem when the file does not end in `.json`", () => {
      const override = join(DIR, "fresh.settings");

      io.files.set(override, CORRUPT);

      expect(preserveAside(options(io, { path: override }))).toMatchObject({
        planned: join(DIR, `fresh.settings.corrupt-${STAMP}.json`),
      });
    });

    it("keeps the path's own separators in a stamped name, as the settings store's string replace did", () => {
      const forward = "C:/Users/n/AppData/global-settings.json";

      io.files.set(normalize(forward), CORRUPT);

      // planned is built on the path as given; the in-memory rename normalizes its own keys.
      expect(preserveAside(options(io, { path: forward }))).toMatchObject({
        planned: `C:/Users/n/AppData/global-settings.corrupt-${STAMP}.json`,
      });
    });
  });

  it("copies plainly under stamped naming and exclusively under free naming", () => {
    refuseRename(io);
    preserveAside(options(io, { afterCopy: "keep-original" }));
    io.files.delete(stampedAside());
    preserveAside(options(io, { naming: "free", afterCopy: "keep-original" }));

    expect(io.calls.filter((call) => call.op === "copy").map((call) => call.args[2])).toEqual(["plain", "exclusive"]);
  });

  describe("expectBytes", () => {
    it("answers `changed` for other bytes, planning nothing", () => {
      expect(preserveAside(options(io, { expectBytes: Buffer.from("other") }))).toEqual({ kind: "changed" });
      expect(io.count("rename")).toBe(0);
      expect(io.files.get(FILE)).toEqual(CORRUPT);
    });

    it("answers `changed` for a file that is gone (ENOENT)", () => {
      io.files.delete(FILE);

      expect(preserveAside(options(io, { expectBytes: CORRUPT }))).toEqual({ kind: "changed" });
    });

    it("answers `failed`/`reread` for another read error", () => {
      io.fail("readBytes", () => errnoError("EBUSY"));

      const outcome = preserveAside(options(io, { expectBytes: CORRUPT }));

      expect(outcome).toMatchObject({ kind: "failed", stage: "reread" });
      expect(outcome).not.toHaveProperty("planned");
      expect(io.count("rename")).toBe(0);
    });

    it("moves the file when the bytes match", () => {
      expect(preserveAside(options(io, { expectBytes: Buffer.from(CORRUPT) }))).toMatchObject({ kind: "renamed" });
    });

    it("compares the re-read bytes against older asides, without reading the original again", () => {
      refuseRename(io);
      const older = join(DIR, "session_7.corrupt-older.json");

      io.files.set(older, Buffer.from(CORRUPT));

      const outcome = preserveAside(options(io, { expectBytes: CORRUPT, naming: "free", afterCopy: "keep-original" }));

      expect(outcome).toMatchObject({ kind: "identical", aside: older });
      expect(io.calls.filter((call) => call.op === "readBytes" && call.args[0] === FILE)).toHaveLength(1);
    });
  });

  describe("failed/preserve carries `planned`", () => {
    beforeEach(() => refuseRename(io));

    it("when the copy throws", () => {
      io.fail("copy", () => errnoError("EACCES"));

      const outcome = preserveAside(options(io));

      expect(outcome).toMatchObject({ kind: "failed", stage: "preserve", planned: stampedAside() });
      expect(outcome.kind === "failed" && (outcome.error as NodeJS.ErrnoException).code).toBe("EACCES");
      expect(
        outcome.kind === "failed" &&
          outcome.stage === "preserve" &&
          (outcome.renameError as NodeJS.ErrnoException).code,
      ).toBe("EPERM");
      expect(io.count("unlink")).toBe(0);
      expect(io.files.get(FILE)).toEqual(CORRUPT);
    });

    it("when listing the folder throws", () => {
      io.fail("readdir", () => errnoError("EACCES"));

      expect(preserveAside(options(io))).toMatchObject({ kind: "failed", stage: "preserve", planned: stampedAside() });
      expect(io.count("copy")).toBe(0);
    });

    it("when re-reading the original throws", () => {
      io.fail("readBytes", (path) => (path === FILE ? errnoError("EBUSY") : undefined));

      expect(preserveAside(options(io))).toMatchObject({ kind: "failed", stage: "preserve", planned: stampedAside() });
      expect(io.count("readdir")).toBe(0);
    });
  });

  describe("the identical-aside check", () => {
    beforeEach(() => refuseRename(io));

    it("matches only `<stem>.<reason>-*.json` of its own reason", () => {
      for (const name of [
        "session_7.mismatch-older.json", // another reason
        "session_70.corrupt-older.json", // another file's
        "session_7.corrupt-older.txt", // not .json
        "session_7.json.corrupt-older.json", // not the stem
      ]) {
        io.files.set(join(DIR, name), Buffer.from(CORRUPT));
      }

      expect(preserveAside(options(io))).toMatchObject({ kind: "copied", aside: stampedAside() });
    });

    it("finds a `mismatch` aside for a `mismatch` preserve", () => {
      const older = join(DIR, "session_7.mismatch-older.json");

      io.files.set(older, Buffer.from(CORRUPT));

      expect(preserveAside(options(io, { reason: "mismatch" }))).toMatchObject({ kind: "identical", aside: older });
    });

    it("compares bytes: two invalid-UTF-8 files that decode alike are different", () => {
      const original = Buffer.from([0x7b, 0xff, 0x7d]);
      const lookalike = Buffer.from([0x7b, 0xfe, 0x7d]);

      expect(original.toString("utf-8")).toBe(lookalike.toString("utf-8"));
      io.files.set(FILE, original);
      io.files.set(join(DIR, "session_7.corrupt-older.json"), lookalike);

      expect(preserveAside(options(io))).toMatchObject({ kind: "copied", aside: stampedAside() });
    });
  });

  describe("never throws", () => {
    it("on any operation that throws", () => {
      for (const op of ["readBytes", "rename", "unlink", "copy", "readdir", "exists"] as const) {
        const failing = createMemoryIo();

        failing.files.set(FILE, CORRUPT);
        failing.fail(op, () => errnoError("EIO"));
        failing.fail("rename", () => errnoError("EPERM"));

        for (const naming of ["stamped", "free"] as const) {
          for (const expectBytes of [undefined, CORRUPT]) {
            expect(() => preserveAside(options(failing, { naming, expectBytes }))).not.toThrow();
          }
        }
      }
    });

    it("on a thrown non-Error value", () => {
      io.fail("readBytes", () => null);

      expect(preserveAside(options(io, { expectBytes: CORRUPT }))).toMatchObject({ kind: "failed", stage: "reread" });
    });

    it("when an injected `exists` throws while planning a free name, as failed/preserve on the candidate", () => {
      io.fail("exists", () => errnoError("EIO"));

      expect(preserveAside(options(io, { naming: "free" }))).toMatchObject({
        kind: "failed",
        stage: "preserve",
        planned: stampedAside(),
      });
      expect(io.files.get(FILE)).toEqual(CORRUPT);
    });

    it("when `now` is an invalid date, as failed/preserve with no name planned", () => {
      expect(preserveAside(options(io, { now: new Date(Number.NaN) }))).toMatchObject({
        kind: "failed",
        stage: "preserve",
        planned: "",
      });
      expect(io.count("rename")).toBe(0);
    });
  });
});

describe("preserveAside (a real folder)", () => {
  let dir: string;
  let file: string;
  const renameRefused: PersistedFileIo = {
    ...nodePersistedFileIo,
    rename: () => {
      throw errnoError("EPERM");
    },
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ird-persisted-file-"));
    file = join(dir, "global-settings.json");
    writeFileSync(file, CORRUPT);
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("renames the file aside on disk", () => {
    const outcome = preserveAside({
      path: file,
      reason: "corrupt",
      now: NOW,
      naming: "stamped",
      afterCopy: "unlink-original",
    });

    expect(outcome).toEqual({
      kind: "renamed",
      planned: join(dir, `global-settings.corrupt-${STAMP}.json`),
      aside: join(dir, `global-settings.corrupt-${STAMP}.json`),
    });
    expect(readdirSync(dir)).toEqual([`global-settings.corrupt-${STAMP}.json`]);
  });

  it("takes a directory named like an aside (EISDIR) as no match, and copies", () => {
    mkdirSync(join(dir, "global-settings.corrupt-older.json"));

    const outcome = preserveAside({
      path: file,
      reason: "corrupt",
      now: NOW,
      naming: "stamped",
      afterCopy: "unlink-original",
      io: renameRefused,
    });

    expect(outcome).toMatchObject({ kind: "copied", aside: join(dir, `global-settings.corrupt-${STAMP}.json`) });
    expect(readFileSync(join(dir, `global-settings.corrupt-${STAMP}.json`))).toEqual(CORRUPT);
  });

  it("under free naming, fails rather than overwrite a name that appears between the check and the copy", () => {
    const aside = join(dir, `global-settings.corrupt-${STAMP}.json`);
    const racing: PersistedFileIo = {
      ...renameRefused,
      copy: (from, to, copyOptions) => {
        writeFileSync(to, "another process's aside");
        nodePersistedFileIo.copy(from, to, copyOptions);
      },
    };

    const outcome = preserveAside({
      path: file,
      reason: "corrupt",
      now: NOW,
      naming: "free",
      afterCopy: "keep-original",
      io: racing,
    });

    expect(outcome).toMatchObject({ kind: "failed", stage: "preserve", planned: aside });
    expect(outcome.kind === "failed" && (outcome.error as NodeJS.ErrnoException).code).toBe("EEXIST");
    expect(readFileSync(aside, "utf-8")).toBe("another process's aside");
    expect(readFileSync(file)).toEqual(CORRUPT);
  });

  it("under stamped naming, keeps today's plain copy over a name that appears in between", () => {
    const aside = join(dir, `global-settings.corrupt-${STAMP}.json`);
    const racing: PersistedFileIo = {
      ...renameRefused,
      copy: (from, to, copyOptions) => {
        writeFileSync(to, "same millisecond");
        nodePersistedFileIo.copy(from, to, copyOptions);
      },
    };

    const outcome = preserveAside({
      path: file,
      reason: "corrupt",
      now: NOW,
      naming: "stamped",
      afterCopy: "unlink-original",
      io: racing,
    });

    expect(outcome).toMatchObject({ kind: "copied", aside });
    expect(readFileSync(aside)).toEqual(CORRUPT);
  });
});
