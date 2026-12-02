import { silentLogger } from "@iracedeck/logger";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createFileSettingsStore,
  createMemorySettingsStore,
  resolveSettingsStorePath,
  type SettingsFileRejection,
  type SettingsStore,
} from "./settings-store.js";

/**
 * Poll until `condition` holds, failing at `timeoutMs` rather than passing time
 * back to the caller regardless.
 *
 * For the one thing in this file with no observable signal to await: a write
 * landed by the store's own RETRY TIMER. A fixed sleep sized to "the timer plus
 * a bit" is the shape that made this file non-deterministic (issue #1088) — it
 * assumes a budget the machine may not honour, and fails as an ENOENT three
 * lines later rather than as a timeout that says what it was waiting for. A
 * deadline waits only as long as it must, and the generous default means a
 * failure here is a real one rather than a loaded runner.
 */
async function waitUntil(condition: () => boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;

  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`Timed out after ${timeoutMs} ms waiting for the condition`);

    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe("resolveSettingsStorePath", () => {
  it("defaults to %LOCALAPPDATA%\\iRaceDeck\\Settings\\<ecosystem>\\global-settings.json", () => {
    const p = resolveSettingsStorePath({
      platform: "stream-deck",
      env: { LOCALAPPDATA: "C:\\Users\\n\\AppData\\Local" },
    });

    expect(p.replace(/\\/g, "/")).toBe("C:/Users/n/AppData/Local/iRaceDeck/Settings/Stream Deck/global-settings.json");
  });

  it("falls back to USERPROFILE\\AppData\\Local when LOCALAPPDATA is unset", () => {
    const p = resolveSettingsStorePath({ platform: "mirabox", env: { USERPROFILE: "C:\\Users\\n" } });

    expect(p.replace(/\\/g, "/")).toBe("C:/Users/n/AppData/Local/iRaceDeck/Settings/Mirabox/global-settings.json");
  });

  it("treats a set-but-blank LOCALAPPDATA like an unset one — never a relative path", () => {
    const p = resolveSettingsStorePath({
      platform: "mirabox",
      env: { LOCALAPPDATA: "  ", USERPROFILE: "C:\\Users\\n" },
    });

    expect(p.replace(/\\/g, "/")).toBe("C:/Users/n/AppData/Local/iRaceDeck/Settings/Mirabox/global-settings.json");
  });

  it("stays absolute with BOTH LOCALAPPDATA and USERPROFILE missing — the OS home directory is the last resort", () => {
    const p = resolveSettingsStorePath({ platform: "mirabox", env: {} });

    expect(isAbsolute(p)).toBe(true);
    expect(p.replace(/\\/g, "/")).toBe(
      `${homedir().replace(/\\/g, "/")}/AppData/Local/iRaceDeck/Settings/Mirabox/global-settings.json`,
    );
  });

  it("honours IRACEDECK_SETTINGS_PATH as a full file path override (dev / fresh-install testing)", () => {
    const p = resolveSettingsStorePath({
      platform: "ulanzi",
      env: { LOCALAPPDATA: "C:\\x", IRACEDECK_SETTINGS_PATH: "D:\\test\\fresh.json" },
    });

    expect(p).toBe("D:\\test\\fresh.json");
  });
});

describe("createFileSettingsStore", () => {
  let dir: string;
  let store: SettingsStore;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ird-settings-store-"));
    store = createFileSettingsStore({
      path: join(dir, "sub", "global-settings.json"),
      logger: silentLogger,
      debounceMs: 10,
    });
  });

  afterEach(async () => {
    await store.flush();
    rmSync(dir, { recursive: true, force: true });
  });

  it("load() is undefined when the file does not exist yet — that is the migration signal", async () => {
    expect(await store.load()).toBeUndefined();
  });

  it("save() then flush() writes pretty-printed JSON, creating the folder", async () => {
    store.save({ driverName: "nick", debugLogging: true });
    await store.flush();

    const text = readFileSync(store.path, "utf-8");

    expect(JSON.parse(text)).toEqual({ driverName: "nick", debugLogging: true });
    expect(text).toContain("\n"); // pretty-printed
  });

  it("load() returns what was saved", async () => {
    store.save({ a: 1 });
    await store.flush();

    expect(await store.load()).toEqual({ a: 1 });
  });

  it("debounces: rapid saves produce one file write with the LAST value", async () => {
    store.save({ n: 1 });
    store.save({ n: 2 });
    store.save({ n: 3 });
    await store.flush();

    expect(await store.load()).toEqual({ n: 3 });
    // No stray temp files left behind by the atomic write.
    expect(readdirSync(join(dir, "sub")).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });

  it("writes atomically — a reader never sees a partial file (temp + rename)", async () => {
    store.save({ big: "x".repeat(200_000) });
    await store.flush();

    expect(readdirSync(join(dir, "sub"))).toEqual(["global-settings.json"]);
    expect(JSON.parse(readFileSync(store.path, "utf-8"))).toEqual({ big: "x".repeat(200_000) });
  });

  it("moves a corrupt file aside and returns undefined — never silently discards a user's file", async () => {
    const dirty = join(dir, "sub");
    store.save({ ok: true });
    await store.flush();
    writeFileSync(store.path, "{ not json", "utf-8");

    expect(await store.load()).toBeUndefined();
    const aside = readdirSync(dirty).filter((f) => /^global-settings\.corrupt-.*\.json$/.test(f));
    expect(aside).toHaveLength(1);
    expect(existsSync(store.path)).toBe(false);
  });

  describe("validate (#1653)", () => {
    const validating = (
      validate: (parsed: Record<string, unknown>) => string | undefined,
      onRejected?: (rejection: SettingsFileRejection) => void,
    ) =>
      createFileSettingsStore({
        path: store.path,
        logger: silentLogger,
        debounceMs: 10,
        validate,
        ...(onRejected ? { onRejected } : {}),
      });

    it("returns a file it accepts", async () => {
      mkdirSync(join(dir, "sub"), { recursive: true });
      writeFileSync(store.path, '{"version":1}', "utf-8");

      expect(await validating(() => undefined).load()).toEqual({ version: 1 });
    });

    it("sets a file it refuses aside and reports the reason, as an unparseable one", async () => {
      mkdirSync(join(dir, "sub"), { recursive: true });
      writeFileSync(store.path, "{}", "utf-8");
      const onRejected = vi.fn<(rejection: SettingsFileRejection) => void>();

      expect(await validating(() => "no version", onRejected).load()).toBeUndefined();

      expect(existsSync(store.path)).toBe(false);
      expect(onRejected).toHaveBeenCalledTimes(1);
      expect(onRejected.mock.calls[0][0].reason).toBe("no version");
      expect(onRejected.mock.calls[0][0].location).toBeUndefined();
      expect(readFileSync(onRejected.mock.calls[0][0].preservedAt, "utf-8")).toBe("{}");
    });

    it("sets aside a refused deeply nested file, with no location (#1653 CodeRabbit)", async () => {
      mkdirSync(join(dir, "sub"), { recursive: true });
      // Valid JSON nested deeper than the locator's recursion can follow.
      const deep = '{"a":' + "[".repeat(50_000) + "]".repeat(50_000) + "}";

      writeFileSync(store.path, deep, "utf-8");
      const onRejected = vi.fn<(rejection: SettingsFileRejection) => void>();

      expect(await validating(() => "refused", onRejected).load()).toBeUndefined();

      expect(existsSync(store.path)).toBe(false);
      expect(onRejected).toHaveBeenCalledTimes(1);
      expect(onRejected.mock.calls[0][0].location).toBeUndefined();
      expect(readFileSync(onRejected.mock.calls[0][0].preservedAt, "utf-8")).toBe(deep);
    });

    it("still preserves a deeply nested file that fails to parse when the locator overflows", async () => {
      mkdirSync(join(dir, "sub"), { recursive: true });
      const broken = "[".repeat(50_000) + "x";

      writeFileSync(store.path, broken, "utf-8");
      const onRejected = vi.fn<(rejection: SettingsFileRejection) => void>();

      expect(await validating(() => undefined, onRejected).load()).toBeUndefined();

      expect(existsSync(store.path)).toBe(false);
      expect(onRejected).toHaveBeenCalledTimes(1);
      expect(readFileSync(onRejected.mock.calls[0][0].preservedAt, "utf-8")).toBe(broken);
    });

    it("treats a validator that throws as a refusal, never as a failed read", async () => {
      mkdirSync(join(dir, "sub"), { recursive: true });
      writeFileSync(store.path, "{}", "utf-8");

      const load = validating(() => {
        throw new Error("boom");
      }).load();

      await expect(load).resolves.toBeUndefined();
      expect(existsSync(store.path)).toBe(false);
    });
  });

  describe("onRejected (issue #1036)", () => {
    const rejectingStore = (onRejected: (rejection: SettingsFileRejection) => void) =>
      createFileSettingsStore({ path: store.path, logger: silentLogger, debounceMs: 10, onRejected });

    it("reports the parser's reason, its own location for the mistake, and the aside it preserved", async () => {
      mkdirSync(join(dir, "sub"), { recursive: true });
      writeFileSync(store.path, '{\n  "a": 1,\n}\n', "utf-8");
      const onRejected = vi.fn<(rejection: SettingsFileRejection) => void>();

      expect(await rejectingStore(onRejected).load()).toBeUndefined();

      expect(onRejected).toHaveBeenCalledTimes(1);
      const rejection = onRejected.mock.calls[0][0];
      const aside = readdirSync(join(dir, "sub")).filter((f) => /^global-settings\.corrupt-.*\.json$/.test(f));

      expect(rejection.path).toBe(store.path);
      expect(rejection.reason).toContain("Expected double-quoted property name");
      // From the store's own locator, not the message: Node 20 (Mirabox, Ulanzi) prints no line or column.
      expect(rejection.location).toEqual({ line: 3, column: 1 });
      expect(rejection.preservedAt).toBe(join(dir, "sub", aside[0]));
      expect(existsSync(rejection.preservedAt)).toBe(true);
    });

    it("puts the location in the error log line, which is logged before debugLogging can be on", async () => {
      mkdirSync(join(dir, "sub"), { recursive: true });
      writeFileSync(store.path, '{\n  "a": 1,\n}\n', "utf-8");
      const logger = { ...silentLogger, error: vi.fn() };

      await createFileSettingsStore({ path: store.path, logger, debounceMs: 10 }).load();

      expect(logger.error).toHaveBeenCalledWith(
        "Settings file could not be parsed at line 3, column 1; moving it aside and migrating from the deck host",
      );
    });

    it("says what a store serving another file does instead of the host migration (#1653)", async () => {
      mkdirSync(join(dir, "sub"), { recursive: true });
      writeFileSync(store.path, '{\n  "a": 1,\n}\n', "utf-8");
      const logger = { ...silentLogger, error: vi.fn() };

      await createFileSettingsStore({
        path: store.path,
        logger,
        debounceMs: 10,
        rejectedFallback: "starting an empty camera list",
      }).load();

      expect(logger.error).toHaveBeenCalledWith(
        "Settings file could not be parsed at line 3, column 1; moving it aside and starting an empty camera list",
      );
    });

    it("locates a mistake V8 gives no position for at all", async () => {
      mkdirSync(join(dir, "sub"), { recursive: true });
      writeFileSync(store.path, '{\n  "debugLogging": True\n}\n', "utf-8");
      const onRejected = vi.fn<(rejection: SettingsFileRejection) => void>();

      await rejectingStore(onRejected).load();

      expect(onRejected.mock.calls[0][0].reason).not.toMatch(/position|line/);
      expect(onRejected.mock.calls[0][0].location).toEqual({ line: 2, column: 19 });
    });

    it("reports valid JSON that is not a settings object in words, not as a parse error", async () => {
      mkdirSync(join(dir, "sub"), { recursive: true });
      writeFileSync(store.path, "[1, 2]", "utf-8");
      const onRejected = vi.fn<(rejection: SettingsFileRejection) => void>();

      await rejectingStore(onRejected).load();

      expect(onRejected.mock.calls[0][0].reason).toBe("It is valid JSON but does not hold a settings object");
      expect(onRejected.mock.calls[0][0]).not.toHaveProperty("location");
    });

    it("rejects a UTF-16LE file with a dangling final byte instead of silently dropping it", async () => {
      mkdirSync(join(dir, "sub"), { recursive: true });
      const complete = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('{"a": 3}', "utf16le")]);
      const truncatedByOne = Buffer.concat([complete, Buffer.from([0x20])]);
      writeFileSync(store.path, truncatedByOne);
      const onRejected = vi.fn<(rejection: SettingsFileRejection) => void>();

      expect(await rejectingStore(onRejected).load()).toBeUndefined();

      expect(onRejected).toHaveBeenCalledTimes(1);
      expect(readFileSync(onRejected.mock.calls[0][0].preservedAt)).toEqual(truncatedByOne);
    });

    it("is not called for a missing file, a valid file, or a UTF-8 or UTF-16LE BOM-prefixed one", async () => {
      const onRejected = vi.fn<(rejection: SettingsFileRejection) => void>();
      const quiet = rejectingStore(onRejected);

      expect(await quiet.load()).toBeUndefined();
      mkdirSync(join(dir, "sub"), { recursive: true });
      writeFileSync(store.path, JSON.stringify({ a: 1 }), "utf-8");
      expect(await quiet.load()).toEqual({ a: 1 });
      writeFileSync(store.path, String.fromCharCode(0xfeff) + JSON.stringify({ a: 2 }), "utf-8");
      expect(await quiet.load()).toEqual({ a: 2 });
      // Windows PowerShell 5.1's Out-File and `>`: FF FE, then UTF-16LE.
      writeFileSync(
        store.path,
        Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('{\r\n  "a": 3\r\n}', "utf16le")]),
      );
      expect(await quiet.load()).toEqual({ a: 3 });

      expect(onRejected).not.toHaveBeenCalled();
    });

    it("a throwing handler still leaves load() reporting 'no file', never a failed read", async () => {
      mkdirSync(join(dir, "sub"), { recursive: true });
      writeFileSync(store.path, "{ not json", "utf-8");

      await expect(
        rejectingStore(() => {
          throw new Error("reporter blew up");
        }).load(),
      ).resolves.toBeUndefined();
    });
  });

  it("load() tolerates a UTF-8 BOM (PowerShell 5.1 Set-Content / BOM-writing editors) instead of calling the file corrupt", async () => {
    mkdirSync(join(dir, "sub"), { recursive: true });
    writeFileSync(store.path, String.fromCharCode(0xfeff) + JSON.stringify({ restored: true }), "utf-8");

    expect(await store.load()).toEqual({ restored: true });
    expect(existsSync(store.path)).toBe(true);
  });

  it("flushSync() lands a write whose debounce already fired but whose async I/O has not finished (the process.exit window)", () => {
    vi.useFakeTimers();

    try {
      store.save({ inFlight: "landed" });
      // The debounce fires: the payload is handed to the async write chain, which
      // has not touched the disk yet (its first await is still queued).
      vi.advanceTimersByTime(10);
      expect(existsSync(store.path)).toBe(false);

      store.flushSync();

      expect(JSON.parse(readFileSync(store.path, "utf-8"))).toEqual({ inFlight: "landed" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps a payload whose write failed, cleans up its temp file, and retries it", async () => {
    // Make the destination un-renamable: the store path is a DIRECTORY, so
    // writeFile(tmp) succeeds but rename(tmp, path) fails — the Windows
    // "file held by another process" shape.
    mkdirSync(store.path, { recursive: true });
    const retrying = createFileSettingsStore({
      path: store.path,
      logger: silentLogger,
      debounceMs: 10,
      writeRetryDelaysMs: [20],
    });

    retrying.save({ survives: "the lock" });
    await retrying.flush(); // the write fails and is logged, but the payload is kept

    expect(readdirSync(join(dir, "sub")).filter((f) => f.endsWith(".tmp"))).toEqual([]);

    rmSync(store.path, { recursive: true, force: true }); // the "lock" clears

    // Wait for the retry to LAND, not for a fixed budget to elapse. This is a
    // POSITIVE assertion behind the wait — the 20 ms timer has to fire and then
    // mkdir + writeFile + rename all have to finish — so a stalled runner turns
    // a fixed sleep into the ENOENT of issue #1088, in this same file. Polling
    // to a generous deadline waits only as long as it must and fails loudly if
    // the retry never comes.
    //
    // `flush()` is not the signal here, unlike the test below: it would take
    // `pending` and enqueue immediately, so the retry TIMER — the thing under
    // test — would never be what lands the write.
    await waitUntil(() => existsSync(store.path));

    expect(JSON.parse(readFileSync(store.path, "utf-8"))).toEqual({ survives: "the lock" });
    await retrying.flush();
  });

  it("does not retry a failed payload that a newer save already superseded — the retry can never overwrite the newer write", async () => {
    // Make the FIRST write fail: the store path is a directory when it runs.
    // The second write, chained behind it, runs after the directory is gone
    // and succeeds; the first must not be re-queued behind it.
    mkdirSync(store.path, { recursive: true });

    // The lock is cleared in RESPONSE to the first write having settled, not
    // after a timeout that assumes it has (issue #1088). The `flush()` promise
    // is that signal: it resolves once the write it enqueued has run, whether it
    // succeeded or failed — the same public contract the retry test above
    // already relies on. Nothing here synchronises on a log message; the logger
    // below only COUNTS failures, for the assertion.
    //
    // The previous `setTimeout(resolve, 0)` was the whole defect: it assumed one
    // macrotask tick separated two writes chained on the same promise. Under
    // load both reached the rename while the path was still a directory, both
    // failed, nothing was written, and the read below threw ENOENT. Observed on
    // PR #1087 — Tests failed at `a6fbbf51` and a re-run of the identical sha
    // passed, with no change to the tree.
    const failures: string[] = [];
    const racing = createFileSettingsStore({
      path: store.path,
      logger: { ...silentLogger, error: (message: string) => void failures.push(message) },
      debounceMs: 10,
      writeRetryDelaysMs: [20],
    });

    racing.save({ v: "older" });
    const first = racing.flush(); // enqueued; rename will fail (destination is a directory)
    racing.save({ v: "newer" });
    const second = racing.flush(); // enqueued behind the first

    // `first` covers the older write's chain only, so this resumes with that
    // write settled. The newer one is chained on the same promise and does start
    // first, but `writeNow` awaits `mkdir` before it touches the path — an I/O
    // completion, which cannot preempt a queued microtask. So the `rmSync` below
    // lands before the newer write's rename either way: ordering, not timing.
    await first;
    rmSync(store.path, { recursive: true, force: true });
    await Promise.all([first, second]);

    // Exactly one, and that is the sequencing assertion: the older write met the
    // lock and the newer one did not. Zero would mean the lock never bit, so
    // nothing below says anything about supersession; two is the old flake,
    // where both writes raced the timeout and neither reached disk. Counted from
    // every `error` call rather than from matching text, so the count survives a
    // reworded message.
    expect(failures).toHaveLength(1);
    // Pinned deliberately: this is the one line that ties the count to the write
    // path rather than to some other error. A reword should fail HERE, visibly,
    // rather than quietly weakening the assertion above.
    expect(failures[0]).toContain("Settings save failed");

    expect(JSON.parse(readFileSync(store.path, "utf-8"))).toEqual({ v: "newer" });
    await new Promise((resolve) => setTimeout(resolve, 60)); // past any retry of the older payload

    expect(JSON.parse(readFileSync(store.path, "utf-8"))).toEqual({ v: "newer" });
    racing.flushSync(); // nor may the shutdown flush resurrect it
    expect(JSON.parse(readFileSync(store.path, "utf-8"))).toEqual({ v: "newer" });
  });

  it("with the retry schedule exhausted the failed payload still lands on the shutdown flushSync()", async () => {
    mkdirSync(store.path, { recursive: true });
    const noRetry = createFileSettingsStore({
      path: store.path,
      logger: silentLogger,
      debounceMs: 10,
      writeRetryDelaysMs: [],
    });

    noRetry.save({ kept: "for shutdown" });
    await noRetry.flush(); // fails, no retry timer, payload kept

    rmSync(store.path, { recursive: true, force: true });
    noRetry.flushSync();

    expect(JSON.parse(readFileSync(store.path, "utf-8"))).toEqual({ kept: "for shutdown" });
  });

  it("flush() with nothing pending resolves immediately", async () => {
    await expect(store.flush()).resolves.toBeUndefined();
  });

  it("flushSync() writes the pending save synchronously — the shutdown path", () => {
    store.save({ shutdown: "saved" });

    // No await anywhere: process.on("exit") can only run synchronous work.
    expect(store.flushSync()).toBe(true);

    expect(JSON.parse(readFileSync(store.path, "utf-8"))).toEqual({ shutdown: "saved" });
    expect(readdirSync(join(dir, "sub")).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });

  it("flushSync() clears the debounce timer so the pending write cannot fire twice", async () => {
    store.save({ n: 1 });
    store.flushSync();
    rmSync(store.path, { force: true });

    // Well past the 10 ms debounce: a surviving timer would recreate the file.
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(existsSync(store.path)).toBe(false);
  });

  it("flushSync() with nothing pending writes nothing, and reports nothing lost", () => {
    expect(store.flushSync()).toBe(true);

    expect(existsSync(store.path)).toBe(false);
  });

  it("flushSync() reports a write that did not land, and leaves no temp file", () => {
    const errors: string[] = [];
    const debugs: string[] = [];
    const failing = createFileSettingsStore({
      path: store.path,
      logger: {
        ...silentLogger,
        error: (message: string) => void errors.push(message),
        debug: (message: string) => void debugs.push(message),
      },
      debounceMs: 10_000,
    });

    // The destination is a directory, so the rename fails.
    mkdirSync(store.path, { recursive: true });
    failing.save({ lost: true });

    expect(failing.flushSync()).toBe(false);
    expect(readdirSync(join(dir, "sub")).filter((f) => f.endsWith(".tmp"))).toEqual([]);
    expect(errors).toHaveLength(1);
    // Not a shutdown: a usage data erase lands its state through this too.
    expect(errors[0]).toContain("Settings synchronous write failed");
    expect(debugs.some((line) => line.includes("written synchronously"))).toBe(false);

    // Lands the kept payload, so its retry timer does not outlive the test.
    rmSync(store.path, { recursive: true, force: true });
    expect(failing.flushSync()).toBe(true);
  });

  it("flushSync() keeps a payload whose write failed, so the next flushSync() lands it", () => {
    const retrying = createFileSettingsStore({
      path: store.path,
      logger: silentLogger,
      debounceMs: 10_000,
      writeRetryDelaysMs: [10_000],
    });

    mkdirSync(store.path, { recursive: true }); // the rename fails
    retrying.save({ kept: true });
    expect(retrying.flushSync()).toBe(false);

    rmSync(store.path, { recursive: true, force: true });

    expect(retrying.flushSync()).toBe(true);
    expect(JSON.parse(readFileSync(store.path, "utf-8"))).toEqual({ kept: true });
  });

  it("flushSync() retries a payload whose write failed on the back-off schedule", async () => {
    const retrying = createFileSettingsStore({
      path: store.path,
      logger: silentLogger,
      debounceMs: 10_000,
      writeRetryDelaysMs: [20],
    });

    mkdirSync(store.path, { recursive: true });
    retrying.save({ kept: true });
    expect(retrying.flushSync()).toBe(false);
    rmSync(store.path, { recursive: true, force: true });

    await waitUntil(() => existsSync(store.path));

    expect(JSON.parse(readFileSync(store.path, "utf-8"))).toEqual({ kept: true });
    await retrying.flush();
  });

  it("an older async write never replaces what flushSync() landed, queued or already running", async () => {
    store.save({ v: "running" });
    const first = store.flush(); // handed to the async chain
    store.save({ v: "queued" });
    const second = store.flush(); // queued behind it
    store.save({ v: "newest" });

    expect(store.flushSync()).toBe(true);
    await Promise.all([first, second]);
    await store.flush();

    expect(JSON.parse(readFileSync(store.path, "utf-8"))).toEqual({ v: "newest" });
    expect(readdirSync(join(dir, "sub")).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });

  it("a second flushSync() does not bring back an older write still on its way", async () => {
    store.save({ v: "older" });
    const older = store.flush();
    store.save({ v: "newest" });

    expect(store.flushSync()).toBe(true);
    expect(store.flushSync()).toBe(true); // nothing newer to write
    expect(JSON.parse(readFileSync(store.path, "utf-8"))).toEqual({ v: "newest" });

    await older;
  });

  it("an older async write that fails after flushSync() landed is not retried over it", async () => {
    mkdirSync(join(dir, "sub"), { recursive: true });
    // Its temp path is a directory, so the older write fails at its first I/O.
    mkdirSync(`${store.path}.${process.pid}.tmp`);
    const racing = createFileSettingsStore({
      path: store.path,
      logger: silentLogger,
      debounceMs: 10_000,
      writeRetryDelaysMs: [10],
    });

    racing.save({ v: "older" });
    const older = racing.flush();
    // Let the older write start, so it is the write that fails.
    await Promise.resolve();
    racing.save({ v: "newest" });
    expect(racing.flushSync()).toBe(true);
    await older;
    rmSync(`${store.path}.${process.pid}.tmp`, { recursive: true });
    await new Promise((resolve) => setTimeout(resolve, 60)); // past any retry

    expect(JSON.parse(readFileSync(store.path, "utf-8"))).toEqual({ v: "newest" });
  });

  it("writes again what flushSync() landed when an older rename could no longer be stopped", async () => {
    // The sync write happens between the older write's check and its rename.
    let overtake: (() => void) | undefined;
    await vi.doMock("node:fs/promises", async () => {
      const actual = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");

      return {
        ...actual,
        rename: async (from: string, to: string) => {
          const run = overtake;

          overtake = undefined;
          run?.();
          await actual.rename(from, to);
        },
      };
    });
    vi.resetModules();

    try {
      const { createFileSettingsStore: createStoreMocked } = await import("./settings-store.js");
      const racing = createStoreMocked({ path: store.path, logger: silentLogger, debounceMs: 10_000 });
      const landed: boolean[] = [];

      overtake = () => {
        racing.save({ v: "newest" });
        landed.push(racing.flushSync());
      };
      racing.save({ v: "older" });
      await racing.flush();
      await racing.flush(); // the write that repairs it

      expect(landed).toEqual([true]);
      expect(JSON.parse(readFileSync(store.path, "utf-8"))).toEqual({ v: "newest" });
    } finally {
      vi.doUnmock("node:fs/promises");
      vi.resetModules();
    }
  });

  it("a save after flushSync() is written as before", async () => {
    store.save({ v: "older" });
    const older = store.flush();
    store.save({ v: "synced" });
    store.flushSync();
    store.save({ v: "after" });
    await older;
    await store.flush();

    expect(JSON.parse(readFileSync(store.path, "utf-8"))).toEqual({ v: "after" });
  });

  it("flushSync() logs a landed write without calling it a shutdown", () => {
    const debugs: string[] = [];
    const logged = createFileSettingsStore({
      path: store.path,
      logger: { ...silentLogger, debug: (message: string) => void debugs.push(message) },
      debounceMs: 10_000,
    });

    logged.save({ landed: true });

    expect(logged.flushSync()).toBe(true);
    expect(debugs).toEqual([`Settings written synchronously: ${store.path}`]);
  });

  it("load() resolves to undefined when rename fails (copy fallback)", async () => {
    // Setup: write a valid file, then corrupt it
    store.save({ ok: true });
    await store.flush();
    const corruptText = "{ not json";
    writeFileSync(store.path, corruptText, "utf-8");

    // Capture the mocked rename function to verify it was called
    let mockRename: ReturnType<typeof vi.fn> | undefined;

    // Mock node:fs with renameSync failing, copyFileSync succeeding: the
    // move-aside runs through @iracedeck/persisted-file's synchronous io (#1741).
    await vi.doMock("node:fs", async () => {
      const actual = await vi.importActual<typeof import("node:fs")>("node:fs");

      mockRename = vi.fn(() => {
        throw Object.assign(new Error("EPERM: operation not permitted"), { code: "EPERM" });
      });

      return {
        ...actual,
        renameSync: mockRename,
      };
    });

    vi.resetModules();
    const { createFileSettingsStore: createStoreMocked } = await import("./settings-store.js");

    const storeWithFailedRename = createStoreMocked({
      path: store.path,
      logger: silentLogger,
      debounceMs: 10,
    });

    // load() should return undefined despite rename failure (copy fallback applies)
    expect(await storeWithFailedRename.load()).toBeUndefined();

    // Assertions unique to copy-fallback path:
    // (a) The original is removed after a successful copy (so the next start
    //     doesn't preserve the same file again) — only the rename was refused here.
    expect(existsSync(store.path)).toBe(false);

    // (b) The mocked rename was called (proves the failure path was triggered)
    expect(mockRename).toBeDefined();
    expect(mockRename?.mock.calls.length).toBeGreaterThan(0);

    // (c) Verify the corrupt file was copied aside with correct content
    const aside = readdirSync(dirname(store.path)).filter((f) => /^global-settings\.corrupt-.*\.json$/.test(f));
    expect(aside.length).toBeGreaterThan(0);
    const asideContent = readFileSync(join(dirname(store.path), aside[0]), "utf-8");
    expect(asideContent).toBe(corruptText);

    vi.doUnmock("node:fs");
  });

  it("copy fallback does not pile up asides: an undeletable corrupt file that is re-read every start is preserved once", async () => {
    store.save({ ok: true });
    await store.flush();
    const corruptText = "{ not json";
    writeFileSync(store.path, corruptText, "utf-8");

    // rename AND unlink refused (the file is held open by another process);
    // copyFile and everything else real.
    await vi.doMock("node:fs", async () => {
      const actual = await vi.importActual<typeof import("node:fs")>("node:fs");
      const locked = () => {
        throw Object.assign(new Error("EBUSY: resource busy or locked"), { code: "EBUSY" });
      };

      return { ...actual, renameSync: locked, unlinkSync: locked };
    });

    vi.resetModules();
    const { createFileSettingsStore: createStoreMocked } = await import("./settings-store.js");
    const rejections: SettingsFileRejection[] = [];
    const lockedStore = createStoreMocked({
      path: store.path,
      logger: silentLogger,
      debounceMs: 10,
      onRejected: (rejection) => rejections.push(rejection),
    });

    // Three "starts" reading the same stuck file.
    expect(await lockedStore.load()).toBeUndefined();
    await new Promise((r) => setTimeout(r, 5)); // distinct ISO timestamps for the aside names
    expect(await lockedStore.load()).toBeUndefined();
    await new Promise((r) => setTimeout(r, 5));
    expect(await lockedStore.load()).toBeUndefined();

    expect(existsSync(store.path)).toBe(true); // still locked in place
    const asides = readdirSync(dirname(store.path)).filter((f) => /^global-settings\.corrupt-.*\.json$/.test(f));
    expect(asides).toHaveLength(1);
    expect(readFileSync(join(dirname(store.path), asides[0]), "utf-8")).toBe(corruptText);
    // Every start names the one copy that exists, not an aside it never wrote (#1036).
    expect(rejections.map((r) => r.preservedAt)).toEqual(Array(3).fill(join(dirname(store.path), asides[0])));

    // A DIFFERENT corruption is a new aside, not deduplicated against the old one.
    writeFileSync(store.path, "{ still not json, but different", "utf-8");
    await new Promise((r) => setTimeout(r, 5));
    expect(await lockedStore.load()).toBeUndefined();
    expect(readdirSync(dirname(store.path)).filter((f) => /^global-settings\.corrupt-.*\.json$/.test(f))).toHaveLength(
      2,
    );

    vi.doUnmock("node:fs");
  });

  it("fails the read — never reports 'no file' — when the corrupt file cannot be preserved at all (#1036)", async () => {
    store.save({ ok: true });
    await store.flush();
    writeFileSync(store.path, "{ not json", "utf-8");

    // Nothing can be moved or copied: reporting "no file" would send the
    // plugin through a migration to a save that replaces the only copy.
    await vi.doMock("node:fs", async () => {
      const actual = await vi.importActual<typeof import("node:fs")>("node:fs");
      const refused = () => {
        throw Object.assign(new Error("EPERM: operation not permitted"), { code: "EPERM" });
      };

      return { ...actual, renameSync: refused, copyFileSync: refused };
    });

    vi.resetModules();
    const { createFileSettingsStore: createStoreMocked } = await import("./settings-store.js");
    const onRejected = vi.fn();
    const stuck = createStoreMocked({ path: store.path, logger: silentLogger, debounceMs: 10, onRejected });

    await expect(stuck.load()).rejects.toThrow("EPERM");
    expect(onRejected).not.toHaveBeenCalled();
    expect(readFileSync(store.path, "utf-8")).toBe("{ not json");

    vi.doUnmock("node:fs");
  });

  it("copy fallback is not stopped by an older aside it cannot read (#1036)", async () => {
    store.save({ ok: true });
    await store.flush();
    writeFileSync(store.path, "{ not json", "utf-8");
    // A directory with an aside's name: reading it throws EISDIR.
    mkdirSync(join(dirname(store.path), "global-settings.corrupt-older.json"));

    await vi.doMock("node:fs", async () => {
      const actual = await vi.importActual<typeof import("node:fs")>("node:fs");

      return {
        ...actual,
        renameSync: () => {
          throw Object.assign(new Error("EBUSY: resource busy or locked"), { code: "EBUSY" });
        },
      };
    });

    vi.resetModules();
    const { createFileSettingsStore: createStoreMocked } = await import("./settings-store.js");
    const rejections: SettingsFileRejection[] = [];
    const lockedStore = createStoreMocked({
      path: store.path,
      logger: silentLogger,
      debounceMs: 10,
      onRejected: (rejection) => rejections.push(rejection),
    });

    expect(await lockedStore.load()).toBeUndefined();
    expect(rejections).toHaveLength(1);
    expect(readFileSync(rejections[0].preservedAt, "utf-8")).toBe("{ not json");

    vi.doUnmock("node:fs");
  });

  // The move-aside runs through @iracedeck/persisted-file, which logs nothing;
  // the store writes its own lines from the outcome afterwards (#1741). Their
  // text, level and ORDER are what support reads, so each branch is pinned.
  describe("the move-aside's log lines (#1741)", () => {
    const refused = (code: string) => (): never => {
      throw Object.assign(new Error(`${code}: refused`), { code });
    };
    const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

    afterEach(() => {
      vi.doUnmock("node:fs");
      vi.resetModules();
    });

    /** Load the corrupt file with these `node:fs` calls refused, recording every log line in order. */
    async function loadRecording(overrides: Record<string, () => never>) {
      vi.doMock("node:fs", async () => ({
        ...(await vi.importActual<typeof import("node:fs")>("node:fs")),
        ...overrides,
      }));
      vi.resetModules();
      const { createFileSettingsStore: createStoreMocked } = await import("./settings-store.js");
      const lines: string[] = [];
      const record =
        (level: string) =>
        (message: string): void =>
          void lines.push(`${level} ${message}`);
      const rejections: SettingsFileRejection[] = [];
      const recordingStore = createStoreMocked({
        path: store.path,
        logger: { ...silentLogger, debug: record("debug"), error: record("error") },
        debounceMs: 10,
        onRejected: (rejection) => rejections.push(rejection),
      });
      const result = await recordingStore.load().then(
        (value) => ({ value }),
        (error: unknown) => ({ error }),
      );

      return { lines, rejections, result };
    }

    const parseLine = expect.stringMatching(
      /^error Settings file could not be parsed at line \d+, column \d+; moving it aside and migrating from the deck host$/,
    );
    /** The `Corrupt settings file <path> → <planned>: <reason>` debug line, capturing the planned aside. */
    const corruptLine = (): RegExp =>
      new RegExp(
        `^debug Corrupt settings file ${escape(store.path)} → (${escape(join(dirname(store.path), "global-settings.corrupt-"))}[^ ]+\\.json): SyntaxError: `,
      );

    beforeEach(() => {
      mkdirSync(join(dir, "sub"), { recursive: true });
      writeFileSync(store.path, "{ not json", "utf-8");
    });

    it("renamed: the parse error, then the debug line naming the aside", async () => {
      const { lines, rejections } = await loadRecording({});

      expect(lines).toEqual([parseLine, expect.stringMatching(corruptLine())]);
      expect(corruptLine().exec(lines[1])?.[1]).toBe(rejections[0].preservedAt);
    });

    it("copied: the debug line, the copy error, the rename error, then the original that could not be removed", async () => {
      const { lines, rejections } = await loadRecording({
        renameSync: refused("EBUSY"),
        unlinkSync: refused("EBUSY"),
      });

      expect(lines).toEqual([
        parseLine,
        expect.stringMatching(corruptLine()),
        "error Settings file could not be moved; preserving as copy instead",
        "debug Copy fallback: Error: EBUSY: refused",
        "debug Corrupt original could not be removed: Error: EBUSY: refused",
      ]);
      expect(corruptLine().exec(lines[1])?.[1]).toBe(rejections[0].preservedAt);
    });

    it("copied with the original removed: no removal line", async () => {
      const { lines } = await loadRecording({ renameSync: refused("EBUSY") });

      expect(lines).toEqual([
        parseLine,
        expect.stringMatching(corruptLine()),
        "error Settings file could not be moved; preserving as copy instead",
        "debug Copy fallback: Error: EBUSY: refused",
      ]);
    });

    it("identical: the planned name first, then the older aside by its bare name, and preservedAt its full path", async () => {
      const older = join(dirname(store.path), "global-settings.corrupt-older.json");

      writeFileSync(older, "{ not json", "utf-8");
      const { lines, rejections } = await loadRecording({ renameSync: refused("EBUSY") });

      expect(lines).toEqual([
        parseLine,
        expect.stringMatching(corruptLine()),
        "error Settings file could not be moved; an identical copy is already preserved",
        "debug Identical aside: global-settings.corrupt-older.json",
        "debug Copy fallback: Error: EBUSY: refused",
      ]);
      expect(corruptLine().exec(lines[1])?.[1]).not.toBe(older);
      expect(rejections[0].preservedAt).toBe(older);
    });

    it("failed: the debug line, the could-not-be-preserved error, the copy error, and the read fails", async () => {
      const { lines, rejections, result } = await loadRecording({
        renameSync: refused("EPERM"),
        copyFileSync: refused("EPERM"),
      });

      expect(lines).toEqual([
        parseLine,
        expect.stringMatching(corruptLine()),
        "error Settings file could not be preserved; treating it as unreadable so it is never overwritten",
        "debug Copy also failed: Error: EPERM: refused",
      ]);
      expect(result).toEqual({ error: expect.objectContaining({ code: "EPERM" }) });
      expect(rejections).toEqual([]);
      expect(readFileSync(store.path, "utf-8")).toBe("{ not json");
    });
  });
});

describe("createMemorySettingsStore", () => {
  it("returns the seed from load(), records every save(), and flush() resolves", async () => {
    const store = createMemorySettingsStore({ a: 1 });

    expect(await store.load()).toEqual({ a: 1 });
    store.save({ a: 2 });
    await store.flush();
    // Every save() is recorded at once, so nothing is ever pending: nothing to lose.
    expect(store.flushSync()).toBe(true);
    expect(store.saved).toEqual([{ a: 2 }]);
  });

  it("load() is undefined with no seed", async () => {
    expect(await createMemorySettingsStore().load()).toBeUndefined();
  });
});
