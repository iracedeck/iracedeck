import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { nodePersistedFileIo as io } from "./persisted-file-io.js";

describe("nodePersistedFileIo (a real folder)", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ird-persisted-file-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("writes text as UTF-8 and reads it back as bytes", () => {
    const file = join(dir, "a.json");

    io.writeText(file, "ä\n");

    expect(io.readBytes(file)).toEqual(Buffer.from("ä\n", "utf-8"));
    expect(io.exists(file)).toBe(true);
    expect(io.readdir(dir)).toEqual(["a.json"]);
    expect(io.mtimeMs(file)).toBeGreaterThan(0);
  });

  it("copies plainly over an existing file, and exclusively fails with EEXIST instead", () => {
    const from = join(dir, "from.json");
    const to = join(dir, "to.json");

    writeFileSync(from, "new");
    writeFileSync(to, "old");

    expect(() => io.copy(from, to, { exclusive: true })).toThrow(expect.objectContaining({ code: "EEXIST" }));
    expect(readFileSync(to, "utf-8")).toBe("old");

    io.copy(from, to, { exclusive: false });
    expect(readFileSync(to, "utf-8")).toBe("new");
  });

  it("creates nested folders, renames and unlinks", () => {
    const nested = join(dir, "x", "y");

    io.mkdirp(nested);
    io.mkdirp(nested); // idempotent
    io.writeText(join(nested, "a"), "1");
    io.rename(join(nested, "a"), join(nested, "b"));
    expect(io.readdir(nested)).toEqual(["b"]);

    io.unlink(join(nested, "b"));
    expect(io.exists(join(nested, "b"))).toBe(false);
  });

  it("knows this process is alive and a pid that cannot exist is not", () => {
    expect(io.isProcessAlive(process.pid)).toBe(true);
    expect(io.isProcessAlive(2 ** 31 - 2)).toBe(false);
  });
});
