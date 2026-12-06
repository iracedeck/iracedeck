import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createMemoryIo, errnoError } from "./memory-io.test-support.js";
import { nodePersistedFileIo, type PersistedFileIo } from "./persisted-file-io.js";
import { writeFileAtomic, writeFileAtomicSync } from "./temp-files.js";

// The async write goes through `node:fs/promises` itself (not the io seam), so
// that a store test mocking that module still reaches it. These hooks let a
// test observe the target between the temp write and the rename, crash the
// temp write half-way, or refuse the rename; by default they pass through.
const hooks = vi.hoisted(() => ({
  afterWriteFile: undefined as ((path: string) => void) | undefined,
  partialWrite: false,
  refuseRename: false,
  writtenPaths: [] as string[],
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  const fail = (code: string) => Object.assign(new Error(`${code}: simulated`), { code });

  return {
    ...actual,
    writeFile: async (path: string, text: string, encoding: "utf-8") => {
      hooks.writtenPaths.push(path);

      if (hooks.partialWrite) {
        await actual.writeFile(path, text.slice(0, Math.floor(text.length / 2)), encoding);
        throw fail("ENOSPC");
      }

      await actual.writeFile(path, text, encoding);
      hooks.afterWriteFile?.(path);
    },
    rename: async (from: string, to: string) => {
      if (hooks.refuseRename) throw fail("EPERM");

      await actual.rename(from, to);
    },
  };
});

const OLD = JSON.stringify({ version: "old" }) + "\n";
const NEW = JSON.stringify({ version: "new", padding: "x".repeat(4096) }) + "\n";

describe("writeFileAtomic (async, a real folder)", () => {
  let dir: string;
  let file: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ird-persisted-file-"));
    file = join(dir, "sub", "global-settings.json");
    hooks.afterWriteFile = undefined;
    hooks.partialWrite = false;
    hooks.refuseRename = false;
    hooks.writtenPaths = [];
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("creates the folder and writes the file", async () => {
    await writeFileAtomic(file, NEW, {});

    expect(readFileSync(file, "utf-8")).toBe(NEW);
    expect(readdirSync(join(dir, "sub"))).toEqual(["global-settings.json"]);
  });

  it("writes `<path>.<pid>.tmp`, with the process's pid by default", async () => {
    await writeFileAtomic(file, NEW, {});
    await writeFileAtomic(file, NEW, { pid: 4242 });

    expect(hooks.writtenPaths).toEqual([`${file}.${process.pid}.tmp`, `${file}.4242.tmp`]);
  });

  it("asks `shouldReplace` once the temp is written, and answers whether the file was replaced", async () => {
    const asked: string[][] = [];
    const ask = (answer: boolean) => () => {
      asked.push(readdirSync(join(dir, "sub")).sort());

      return answer;
    };

    expect(await writeFileAtomic(file, OLD, { shouldReplace: ask(true) })).toBe(true);
    expect(await writeFileAtomic(file, NEW, { shouldReplace: ask(false) })).toBe(false);

    expect(asked).toEqual([
      [`global-settings.json.${process.pid}.tmp`],
      ["global-settings.json", `global-settings.json.${process.pid}.tmp`],
    ]);
    expect(readFileSync(file, "utf-8")).toBe(OLD);
    expect(readdirSync(join(dir, "sub"))).toEqual(["global-settings.json"]);
    expect(await writeFileAtomic(file, NEW, {})).toBe(true);
  });

  it("never lets a reader see a partial file: the target holds the old text until the rename", async () => {
    await writeFileAtomic(file, OLD, {});
    const seen: string[] = [];

    hooks.afterWriteFile = () => seen.push(readFileSync(file, "utf-8"));

    await writeFileAtomic(file, NEW, {});

    expect(seen).toEqual([OLD]);
    expect(readFileSync(file, "utf-8")).toBe(NEW);
    expect(hooks.writtenPaths).not.toContain(file);
  });

  it("a temp write that fails half-way leaves the old file intact and no temp file", async () => {
    await writeFileAtomic(file, OLD, {});
    hooks.partialWrite = true;

    await expect(writeFileAtomic(file, NEW, {})).rejects.toMatchObject({ code: "ENOSPC" });

    expect(readFileSync(file, "utf-8")).toBe(OLD);
    expect(readdirSync(join(dir, "sub"))).toEqual(["global-settings.json"]);
  });

  it("a refused rename leaves the old file intact and no temp file, and rethrows", async () => {
    await writeFileAtomic(file, OLD, {});
    hooks.refuseRename = true;

    await expect(writeFileAtomic(file, NEW, {})).rejects.toMatchObject({ code: "EPERM" });

    expect(readFileSync(file, "utf-8")).toBe(OLD);
    expect(readdirSync(join(dir, "sub"))).toEqual(["global-settings.json"]);
  });

  it("a folder that cannot be created rethrows that error", async () => {
    writeFileSync(join(dir, "blocker"), "a file where the folder should be");

    await expect(writeFileAtomic(join(dir, "blocker", "x.json"), NEW, {})).rejects.toBeInstanceOf(Error);
    expect(hooks.writtenPaths).toEqual([]);
  });
});

describe("writeFileAtomicSync", () => {
  it("writes `<path>.<pid>.tmp` (plain) and `<path>.<pid>.sync.tmp` (sync), then renames it over the path", () => {
    const io = createMemoryIo();
    const file = join("/mem", "store", "session_7.json");

    writeFileAtomicSync(file, OLD, { variant: "plain", pid: 11, io });
    writeFileAtomicSync(file, NEW, { variant: "sync", pid: 12, io });

    expect(io.calls.map(({ op, args }) => [op, ...args])).toEqual([
      ["mkdirp", join("/mem", "store")],
      ["writeText", `${file}.11.tmp`],
      ["rename", `${file}.11.tmp`, file],
      ["mkdirp", join("/mem", "store")],
      ["writeText", `${file}.12.sync.tmp`],
      ["rename", `${file}.12.sync.tmp`, file],
    ]);
    expect(io.files.get(file)?.toString("utf-8")).toBe(NEW);
    expect(io.list(join("/mem", "store"))).toEqual(["session_7.json"]);
  });

  it("uses the process's pid by default", () => {
    const io = createMemoryIo();
    const file = join("/mem", "a.json");

    writeFileAtomicSync(file, NEW, { variant: "sync", io });

    expect(io.calls[1]).toEqual({ op: "writeText", args: [`${file}.${process.pid}.sync.tmp`] });
  });

  it("a refused rename leaves the old file intact and no temp file, and rethrows", () => {
    const io = createMemoryIo();
    const file = join("/mem", "a.json");

    io.files.set(file, Buffer.from(OLD));
    io.fail("rename", () => errnoError("EPERM"));

    expect(() => writeFileAtomicSync(file, NEW, { variant: "plain", io })).toThrow(/EPERM/);
    expect(io.files.get(file)?.toString("utf-8")).toBe(OLD);
    expect(io.list(join("/mem"))).toEqual(["a.json"]);
  });

  it("rethrows the write's own error when the temp cannot be unlinked either", () => {
    const io = createMemoryIo();

    io.fail("writeText", () => errnoError("ENOSPC"));
    io.fail("unlink", () => errnoError("ENOENT"));

    expect(() => writeFileAtomicSync(join("/mem", "a.json"), NEW, { variant: "sync", io })).toThrow(/ENOSPC/);
  });

  describe("a real folder", () => {
    let dir: string;

    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), "ird-persisted-file-"));
    });

    afterEach(() => {
      rmSync(dir, { recursive: true, force: true });
    });

    it("creates the folder and replaces the file", () => {
      const file = join(dir, "Track Data", "iracing", "track_1.json");

      writeFileAtomicSync(file, OLD, { variant: "plain" });
      writeFileAtomicSync(file, NEW, { variant: "plain" });

      expect(readFileSync(file, "utf-8")).toBe(NEW);
      expect(readdirSync(join(dir, "Track Data", "iracing"))).toEqual(["track_1.json"]);
    });

    it("a refused rename leaves the old file intact and no temp file on disk", () => {
      const file = join(dir, "global-settings.json");
      const refusing: PersistedFileIo = {
        ...nodePersistedFileIo,
        rename: () => {
          throw errnoError("EPERM");
        },
      };

      writeFileSync(file, OLD);

      expect(() => writeFileAtomicSync(file, NEW, { variant: "sync", io: refusing })).toThrow(/EPERM/);
      expect(readFileSync(file, "utf-8")).toBe(OLD);
      expect(readdirSync(dir)).toEqual(["global-settings.json"]);
      expect(existsSync(`${file}.${process.pid}.sync.tmp`)).toBe(false);
    });
  });
});
