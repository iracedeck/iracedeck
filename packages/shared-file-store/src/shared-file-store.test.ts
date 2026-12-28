import type { ILogger } from "@iracedeck/logger";
import { nodePersistedFileIo, type PersistedFileIo } from "@iracedeck/persisted-file";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NOTES, type NotesSections, type NotesSlots, type Topic } from "./notes-store.test-support.js";
import type { SectionTable } from "./section.js";
import {
  createSharedFileStore,
  SHARED_FILE_WRITE_DEBOUNCE_MS,
  SHARED_FILE_WRITE_MAX_WAIT_MS,
  type SharedFileStore,
  type SharedFileStoreOptions,
} from "./shared-file-store.js";

type NotesStore = SharedFileStore<Topic, NotesSlots>;

const TOPIC: Topic = { sim: "sima", owner: "owner_1", id: 7, name: "tyres" };
const LABEL = "sima/owner_1/topic_7.json";

let root: string;
let folder: string;
let path: string;
let stores: NotesStore[];
let log: { level: string; message: string }[];

const logger = Object.fromEntries(
  ["trace", "debug", "info", "warn", "error"].map((level) => [
    level,
    (message: string) => void log.push({ level, message }),
  ]),
) as unknown as ILogger;

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse("2026-12-28T12:00:00.000Z") });
  root = mkdtempSync(join(tmpdir(), "ird-shared-file-"));
  folder = join(root, "sima", "owner_1");
  path = join(folder, "topic_7.json");
  stores = [];
  log = [];
});

afterEach(() => {
  for (const store of stores) store.cancelTimers();

  vi.useRealTimers();
  rmSync(root, { recursive: true, force: true });
});

function makeStore(options: Partial<SharedFileStoreOptions> = {}): NotesStore {
  const store = createSharedFileStore(NOTES, { directory: root, logger, ...options });

  stores.push(store);

  return store;
}

function add(store: NotesStore, section: keyof NotesSlots, value: string, topic = TOPIC): string | null {
  return store.open(topic)!.record(section, (slot) => slot.add(value));
}

function put(content: object | string): void {
  mkdirSync(folder, { recursive: true });
  writeFileSync(path, typeof content === "string" ? content : JSON.stringify(content));
}

function onDisk(): Record<string, unknown> & Partial<NotesSections> {
  return JSON.parse(readFileSync(path, "utf-8"));
}

const list = (...values: string[]) => ({ version: 1, values });
const head = { version: 1, sim: "sima", id: 7, name: "tyres" };
const messages = (level: string) => log.filter((line) => line.level === level).map((line) => line.message);

describe("writing", () => {
  it("writes one debounce after the last record", () => {
    const store = makeStore();

    expect(add(store, "words", "a")).toBeNull();
    vi.advanceTimersByTime(SHARED_FILE_WRITE_DEBOUNCE_MS - 1);
    add(store, "numbers", "1");
    vi.advanceTimersByTime(SHARED_FILE_WRITE_DEBOUNCE_MS - 1);
    expect(existsSync(path)).toBe(false);
    vi.advanceTimersByTime(1);

    expect(onDisk()).toEqual({ ...head, words: list("a"), numbers: list("1") });
    expect(messages("info")).toEqual(["Topic notes file created"]);
    expect(messages("debug")).toEqual([`Topic notes ${LABEL} written`]);
  });

  it("never waits past the max wait, however many records follow", () => {
    const store = makeStore();

    for (let at = 0; at < SHARED_FILE_WRITE_MAX_WAIT_MS; at += 1_000) {
      expect(existsSync(path)).toBe(false);
      add(store, "words", `w${at}`);
      vi.advanceTimersByTime(1_000);
    }

    expect(existsSync(path)).toBe(true);
  });

  it("schedules nothing for a record the slot refuses", () => {
    put({ ...head, words: list("a") });

    const store = makeStore();
    const before = readFileSync(path, "utf-8");

    expect(add(store, "words", "a")).toBe("duplicate");
    expect(vi.getTimerCount()).toBe(0);
    store.flushSync();
    expect(readFileSync(path, "utf-8")).toBe(before);
  });

  it("merges two processes' records, and each sees the other's after its own write", () => {
    const a = makeStore({ pid: 1001 });
    const b = makeStore({ pid: 1002 });

    a.open(TOPIC);
    b.open(TOPIC);
    add(a, "words", "a");
    add(b, "words", "b");
    add(b, "numbers", "1");
    a.flushSync();
    b.flushSync();

    expect(onDisk()).toEqual({ ...head, words: list("a", "b"), numbers: list("1") });
    expect(b.open(TOPIC)!.slots.words.values).toEqual(["a", "b"]);
  });

  it("finds a write another process dropped and repairs it, once", () => {
    const a = makeStore();

    add(a, "words", "a");
    vi.advanceTimersByTime(SHARED_FILE_WRITE_DEBOUNCE_MS);
    // The other process had read the file before this one's rename.
    put({ ...head, words: list("b") });
    vi.advanceTimersByTime(SHARED_FILE_WRITE_DEBOUNCE_MS);

    expect(onDisk().words).toEqual(list("b", "a"));
    expect(messages("debug")).toContain(
      `Topic notes ${LABEL} rewritten: 1 record(s) another process's write had dropped`,
    );

    // The check after the repair finds nothing missing, and no further one is due.
    const repaired = readFileSync(path, "utf-8");

    vi.advanceTimersByTime(SHARED_FILE_WRITE_DEBOUNCE_MS);
    expect(readFileSync(path, "utf-8")).toBe(repaired);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps a settle check that failed in a flush due for the next one", () => {
    let locked = false;
    const io: PersistedFileIo = {
      ...nodePersistedFileIo,
      readBytes: (file) => {
        if (locked) throw Object.assign(new Error("EBUSY"), { code: "EBUSY" });

        return nodePersistedFileIo.readBytes(file);
      },
    };
    const store = makeStore({ io });

    add(store, "words", "a");
    vi.advanceTimersByTime(SHARED_FILE_WRITE_DEBOUNCE_MS);
    put({ ...head, words: list("b") });
    locked = true;
    store.flushSync();
    locked = false;
    store.flushSync();

    expect(onDisk().words).toEqual(list("b", "a"));
  });

  it("retries a write that failed, and says so when the schedule runs out", () => {
    let refuse = true;
    const io: PersistedFileIo = {
      ...nodePersistedFileIo,
      rename: (from, to) => {
        if (refuse) throw Object.assign(new Error("EPERM"), { code: "EPERM" });

        nodePersistedFileIo.rename(from, to);
      },
    };
    const store = makeStore({ io, retryDelaysMs: [100] });

    add(store, "words", "a");
    vi.advanceTimersByTime(SHARED_FILE_WRITE_DEBOUNCE_MS + 100);
    expect(messages("warn")).toEqual([
      `Topic notes ${LABEL} could not be written; retrying on the next record or at shutdown`,
    ]);
    expect(readdirSync(folder)).toEqual([]);

    refuse = false;
    store.flushSync();
    expect(onDisk().words).toEqual(list("a"));
  });
});

describe("a section that is not written", () => {
  it("is a newer build's: put back as it was, while the other is written", () => {
    put({ ...head, words: { version: 9, anything: [1] }, numbers: list("1") });

    const store = makeStore();

    add(store, "words", "a");
    add(store, "numbers", "2");
    store.flushSync();

    expect(onDisk()).toEqual({ ...head, words: { version: 9, anything: [1] }, numbers: list("1", "2") });
    expect(store.open(TOPIC)!.slots.words.values).toEqual(["a"]);
    expect(messages("warn")).toEqual([
      `The words section of topic notes file ${LABEL} was written by a newer version of iRaceDeck (section version 9); it is not read and is kept as it is`,
    ]);
  });

  it("is held back: left as it is, while the other is written", () => {
    const locked = { ...list("x"), lockedBy: "b" };

    put({ ...head, words: locked, numbers: list("1") });

    const store = makeStore();

    add(store, "words", "a");
    add(store, "numbers", "2");
    store.flushSync();

    expect(onDisk()).toEqual({ ...head, words: locked, numbers: list("1", "2") });
  });

  it("warns once for each reason it is held back", () => {
    const store = makeStore();

    for (const [value, lockedBy] of Object.entries({ a: "b", c: "b", d: "e" })) {
      put({ ...head, words: { ...list("x"), lockedBy } });
      add(store, "words", value);
      store.flushSync();
    }

    expect(messages("warn")).toEqual([`${LABEL} is locked by b`, `${LABEL} is locked by e`]);
  });

  it("does not rewrite the file when the only unsaved record is held back", () => {
    const text = JSON.stringify({ ...head, words: { ...list("x"), lockedBy: "b" } }, null, 2);

    put(text);

    const store = makeStore();

    add(store, "words", "a");
    vi.advanceTimersByTime(SHARED_FILE_WRITE_DEBOUNCE_MS);

    expect(readFileSync(path, "utf-8")).toBe(text);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("is offered its held records again by the next write", () => {
    put({ ...head, words: { ...list("x"), lockedBy: "b" } });

    const store = makeStore();

    add(store, "words", "a");
    store.flushSync();
    put({ ...head, words: list("x") });
    add(store, "numbers", "1");
    store.flushSync();

    expect(onDisk()).toEqual({ ...head, words: list("x", "a"), numbers: list("1") });
  });
});

describe("a held record at shutdown", () => {
  it("is written when the hold has ended since", () => {
    put({ ...head, words: { ...list("x"), lockedBy: "b" } });

    const store = makeStore();

    add(store, "words", "a");
    vi.advanceTimersByTime(SHARED_FILE_WRITE_DEBOUNCE_MS);
    put({ ...head, words: list("x") });
    store.flushSync();

    expect(onDisk().words).toEqual(list("x", "a"));

    // Saved now, so a later flush has nothing to offer.
    put({ ...head, words: list("y") });
    vi.advanceTimersByTime(SHARED_FILE_WRITE_DEBOUNCE_MS);
    store.flushSync();
    expect(onDisk().words).toEqual(list("y"));
  });
});

describe("a held record that has not been written", () => {
  const locked = { ...list("x"), lockedBy: "b" };

  function heldRecord(options: Partial<SharedFileStoreOptions> = {}): NotesStore {
    put({ ...head, words: locked });

    const store = makeStore(options);

    add(store, "words", "a");
    vi.advanceTimersByTime(SHARED_FILE_WRITE_DEBOUNCE_MS);

    return store;
  }

  it("sets a renamed file aside at shutdown, as any unsaved record does", () => {
    const store = heldRecord();

    put({ ...head, name: "old", words: list("x") });
    store.flushSync();

    expect(readdirSync(folder).some((name) => name.startsWith("topic_7.mismatch-"))).toBe(true);
    expect(onDisk().words).toEqual(list("a"));
  });

  it("is still offered when a write failed and the hold came back in between", () => {
    let refuse = false;
    const io: PersistedFileIo = {
      ...nodePersistedFileIo,
      rename: (from, to) => {
        if (refuse) throw Object.assign(new Error("EBUSY"), { code: "EBUSY" });

        nodePersistedFileIo.rename(from, to);
      },
    };
    const store = heldRecord({ io, retryDelaysMs: [100] });

    put({ ...head, words: list("x") });
    refuse = true;
    add(store, "numbers", "1");
    vi.advanceTimersByTime(SHARED_FILE_WRITE_DEBOUNCE_MS);
    refuse = false;
    put({ ...head, words: locked });
    vi.advanceTimersByTime(100);
    expect(onDisk()).toEqual({ ...head, words: locked, numbers: list("1") });

    put({ ...head, words: list("x"), numbers: list("1") });
    store.flushSync();
    expect(onDisk().words).toEqual(list("x", "a"));
    expect(messages("debug").some((message) => message.includes("had dropped"))).toBe(false);
  });

  it("does not stop the retry of a repair that failed beside it", () => {
    let refuse = false;
    const io: PersistedFileIo = {
      ...nodePersistedFileIo,
      rename: (from, to) => {
        if (refuse) throw Object.assign(new Error("EBUSY"), { code: "EBUSY" });

        nodePersistedFileIo.rename(from, to);
      },
    };
    const store = makeStore({ io, retryDelaysMs: [100] });

    add(store, "words", "a");
    vi.advanceTimersByTime(2 * SHARED_FILE_WRITE_DEBOUNCE_MS);
    put({ ...head, words: list("b"), numbers: locked });
    refuse = true;
    add(store, "numbers", "1");
    vi.advanceTimersByTime(SHARED_FILE_WRITE_DEBOUNCE_MS);
    refuse = false;
    vi.advanceTimersByTime(100);

    expect(onDisk()).toEqual({ ...head, words: list("b", "a"), numbers: locked });
  });

  it("does not make the next record's write come early", () => {
    const store = heldRecord();

    vi.advanceTimersByTime(SHARED_FILE_WRITE_MAX_WAIT_MS);
    add(store, "numbers", "1");
    vi.advanceTimersByTime(SHARED_FILE_WRITE_DEBOUNCE_MS - 1);
    expect(onDisk().numbers).toBeUndefined();
    vi.advanceTimersByTime(1);
    expect(onDisk().numbers).toEqual(list("1"));
  });

  it("waits no longer than the max wait while more records come for its section", () => {
    const store = heldRecord();

    put({ ...head, words: list("x") });

    for (let at = 0; at < SHARED_FILE_WRITE_MAX_WAIT_MS; at += 1_000) {
      expect(onDisk().words).toEqual(list("x"));
      add(store, "words", `w${at}`);
      vi.advanceTimersByTime(1_000);
    }

    expect(onDisk().words!.values).toContain("a");
  });

  it("leaves a renamed file to the shutdown flush, not to the check after another section's write", () => {
    const store = heldRecord();

    add(store, "numbers", "1");
    vi.advanceTimersByTime(SHARED_FILE_WRITE_DEBOUNCE_MS);
    put({ ...head, name: "old" });
    vi.advanceTimersByTime(SHARED_FILE_WRITE_DEBOUNCE_MS);
    expect(readdirSync(folder)).toEqual(["topic_7.json"]);
    store.flushSync();

    expect(onDisk()).toEqual({ ...head, words: list("a"), numbers: list("1") });
  });

  it("is repaired at shutdown when another process dropped it and held the section", () => {
    const store = makeStore();

    add(store, "words", "a");
    vi.advanceTimersByTime(SHARED_FILE_WRITE_DEBOUNCE_MS);
    put({ ...head, words: locked });
    vi.advanceTimersByTime(SHARED_FILE_WRITE_DEBOUNCE_MS);
    expect(vi.getTimerCount()).toBe(0);
    // A flush while it is still held leaves it due.
    store.flushSync();
    put({ ...head, words: list("x") });
    store.flushSync();

    expect(onDisk().words).toEqual(list("x", "a"));
  });
});

describe("a file that is not used", () => {
  it("has a malformed section: set aside whole, and started afresh", () => {
    const text = JSON.stringify({ ...head, words: list("x"), numbers: { version: 1 } });

    put(text);

    const store = makeStore();

    expect(store.open(TOPIC)!.slots.words.values).toEqual([]);
    expect(readdirSync(folder)).toEqual(["topic_7.json"]);
    add(store, "words", "a");
    store.flushSync();

    const aside = "topic_7.corrupt-2026-12-28T12-00-00-000Z.json";

    expect(readdirSync(folder).sort()).toEqual([aside, "topic_7.json"].sort());
    expect(readFileSync(join(folder, aside), "utf-8")).toBe(text);
    expect(onDisk()).toEqual({ ...head, words: list("a") });
  });

  it("carries a name the entry no longer has: set aside by a save, never by the settle check", () => {
    const store = makeStore();

    add(store, "words", "a");
    vi.advanceTimersByTime(SHARED_FILE_WRITE_DEBOUNCE_MS);
    put({ ...head, name: "old", words: list("x") });
    vi.advanceTimersByTime(SHARED_FILE_WRITE_DEBOUNCE_MS);
    expect(readdirSync(folder)).toEqual(["topic_7.json"]);

    add(store, "words", "b");
    store.flushSync();

    expect(readdirSync(folder).some((name) => name.startsWith("topic_7.mismatch-"))).toBe(true);
    expect(onDisk()).toEqual({ ...head, words: list("a", "b") });
  });

  it.each([
    ["is about something else", { ...head, id: 8 }, "belongs to another topic (id 8 is not 7)"],
    ["is a newer build's", { version: 2 }, "was written by a newer version of iRaceDeck (file version 2)"],
  ])("%s: never written, warned about once", (_name, content, reason) => {
    put(content);

    const store = makeStore();

    add(store, "words", "a");
    store.flushSync();
    add(store, "words", "b");
    store.flushSync();

    expect(onDisk()).toEqual(content);
    expect(store.open(TOPIC)!.slots.words.values).toEqual(["a", "b"]);
    expect(messages("warn")).toEqual([expect.stringContaining(reason)]);
  });

  it("cannot be read right now: says so, and holds what was in it once it can", () => {
    put({ ...head, words: list("x") });

    let locked = true;
    const io: PersistedFileIo = {
      ...nodePersistedFileIo,
      readBytes: (file) => {
        if (locked) throw Object.assign(new Error("EBUSY"), { code: "EBUSY" });

        return nodePersistedFileIo.readBytes(file);
      },
    };
    const store = makeStore({ io });

    expect(store.open(TOPIC)!.readable).toBe(false);
    add(store, "words", "a");
    store.flushSync();
    locked = false;
    expect(onDisk().words).toEqual(list("x"));

    const opened = store.open(TOPIC)!;

    expect(opened.readable).toBe(true);
    expect(opened.slots.words.values).toEqual(["x", "a"]);
  });
});

describe("an entry", () => {
  it("drops what no longer applies when its identity changes, and reads the file again", () => {
    const store = makeStore();

    add(store, "words", "a");
    put({ ...head, name: "brakes", words: list("x") });

    expect(store.open({ ...TOPIC, name: "brakes" })!.slots.words.values).toEqual(["x"]);
  });

  it("holds nothing of the old identity while the file cannot be read for the new one", () => {
    put({ ...head, words: list("x") });

    let locked = false;
    const io: PersistedFileIo = {
      ...nodePersistedFileIo,
      readBytes: (file) => {
        if (locked) throw Object.assign(new Error("EBUSY"), { code: "EBUSY" });

        return nodePersistedFileIo.readBytes(file);
      },
    };
    const store = makeStore({ io });

    expect(store.open(TOPIC)!.slots.words.values).toEqual(["x"]);
    locked = true;

    expect(store.open({ ...TOPIC, name: "brakes" })!.slots.words.values).toEqual([]);
  });

  it("is refused for a folder the store may not use, with one warning per name", () => {
    const store = makeStore();

    expect(store.open({ ...TOPIC, sim: ".." })).toBeNull();
    expect(store.open({ ...TOPIC, sim: ".." })).toBeNull();
    expect(store.open({ ...TOPIC, owner: "../x" })).toBeNull();
    expect(messages("warn")).toEqual(['No notes under ".."', 'No notes under "../x"']);
    store.flushSync();
    expect(readdirSync(root)).toEqual([]);
  });

  it("is refused for a file name the store may not use", () => {
    const store = makeStore();

    expect(store.open({ ...TOPIC, id: -1 })).toBeNull();
    expect(messages("warn")).toEqual([
      'Topic notes is not stored: "topic_-1.json" is not a file name of this store',
    ]);
  });

  it("has as many folders as the store says", () => {
    const store = createSharedFileStore(
      { ...NOTES, locate: () => ({ folders: ["sima"], fileName: "topic_7.json" }) },
      { directory: root, logger },
    );

    expect(() => store.open(TOPIC)).toThrow(RangeError);
  });
});

describe("old temporary files", () => {
  it("are removed from the store's own folders, at every level, and nowhere else", () => {
    const stale = "topic_7.json.1001.tmp";
    const other = "other.json.1001.tmp";

    for (const parts of [["sima", "owner_1"], ["sima"], ["sima", "elsewhere"], ["SIM", "owner_1"], []]) {
      mkdirSync(join(root, ...parts), { recursive: true });
      writeFileSync(join(root, ...parts, stale), "");
    }

    writeFileSync(join(folder, other), "");
    // This process's own pid is a previous process's: nothing has been written yet.
    makeStore({ pid: 1001 });

    expect(readdirSync(folder)).toEqual([other]);
    expect(messages("debug")).toEqual([`Removed a stale topic-notes temp file: sima/owner_1/${stale}`]);

    for (const parts of [["sima"], ["sima", "elsewhere"], ["SIM", "owner_1"], []]) {
      expect(readdirSync(join(root, ...parts))).toContain(stale);
    }
  });
});

describe("the table of sections", () => {
  it("does not compile without every section", () => {
    const { words, numbers } = NOTES.sections;
    const whole: SectionTable<Topic, NotesSections, NotesSlots> = { words, numbers };
    // @ts-expect-error -- `numbers` is missing: the next write would erase it
    const partial: SectionTable<Topic, NotesSections, NotesSlots> = { words };

    expect(Object.keys(whole)).not.toEqual(Object.keys(partial));
  });
});
