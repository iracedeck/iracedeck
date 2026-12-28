/** The pit-zone section of the track file (issue #2067), beside the other two. */
import { silentLogger } from "@iracedeck/logger";
import { nodePersistedFileIo } from "@iracedeck/persisted-file";
import {
  type FuelHistoryLap,
  PIT_ZONE_SECTION_VERSION,
  PIT_ZONE_UNAVAILABLE,
  type PitLaneTrackIdentity,
  type PitZoneClip,
} from "@iracedeck/track-data";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PitZoneSlot } from "./pit-zone-slot.js";
import type { TrackFile } from "./track-file.js";
import {
  createTrackStore,
  TRACK_STORE_WRITE_DEBOUNCE_MS,
  type TrackStore,
  type TrackStoreOptions,
} from "./track-store.js";

const TRACK: PitLaneTrackIdentity = {
  sim: "iracing",
  trackId: 202,
  trackName: "oranpark gp",
  trackConfigName: "",
  trackLength: "2.61 km",
  trackLengthM: 2610,
  trackVersion: null,
};
/** The same track in a process on another build of it. */
const REBUILT: PitLaneTrackIdentity = { ...TRACK, trackLength: "2.70 km", trackLengthM: 2700 };
const T0 = Date.parse("2026-12-27T10:00:00.000Z");

const FUEL_LAP: FuelHistoryLap = {
  subSessionId: 900,
  sessionNum: 0,
  lap: 1,
  endedAt: new Date(T0).toISOString(),
  sessionKind: "practice",
  fuelUsed: 1.5,
  lapTime: 65,
};

let dir: string;
let file: string;

beforeEach(() => {
  vi.useFakeTimers({ now: T0 });
  dir = mkdtempSync(join(tmpdir(), "track-store-zone-"));
  mkdirSync(join(dir, "iracing"));
  file = join(dir, "iracing", "track_202.json");
});

afterEach(() => {
  vi.useRealTimers();
  rmSync(dir, { recursive: true, force: true });
});

function clip(lap: number, overrides: Partial<PitZoneClip> = {}): PitZoneClip {
  return {
    by: "player",
    subSessionId: 900,
    sessionNum: 0,
    carIdx: 14,
    lap,
    at: new Date(T0 + lap * 90_000).toISOString(),
    ...overrides,
  };
}

function makeStore(overrides: Partial<TrackStoreOptions> = {}): TrackStore {
  return createTrackStore({ directory: dir, logger: silentLogger, ...overrides });
}

function record(store: TrackStore, lap: number, track = TRACK): boolean {
  return store.recordPitZoneClip({ track, clip: clip(lap) });
}

function readFile(): TrackFile {
  return JSON.parse(readFileSync(file, "utf-8")) as TrackFile;
}

const writeFile = (content: unknown): void => writeFileSync(file, JSON.stringify(content));

function recordOtherSections(store: TrackStore): void {
  store.recordFuelLap({ track: TRACK, car: { carId: 67, carPath: "mx5" }, lap: FUEL_LAP });
  store.recordSample({
    track: TRACK,
    landmark: "pitRoadStart",
    sample: { pct: 0.98, estTime: 60, carClassId: 1, key: "a", at: T0 },
  });
}

function spyLogger() {
  const logger = { ...silentLogger, warn: vi.fn() };

  return { ...logger, createScope: () => logger, withLevel: () => logger };
}

describe("pit-zone clips", () => {
  it("are written to the track's file and read back by the next process", () => {
    const store = makeStore();

    expect(store.loadPitZone(TRACK)).toBeNull();
    expect(record(store, 3)).toBe(true);
    expect(record(store, 4)).toBe(true);
    expect(record(store, 4)).toBe(false);
    store.flushSync();

    const section = { version: PIT_ZONE_SECTION_VERSION, trackLength: "2.61 km", clips: [clip(3), clip(4)] };

    expect(readFile().pitZone).toEqual(section);
    expect(readFile().pitLane).toBeUndefined();
    expect(readFile().fuel).toBeUndefined();
    expect(makeStore().loadPitZone(TRACK)).toEqual(section);
  });

  it("are loaded before they are written, as a copy", () => {
    const store = makeStore();

    record(store, 3);

    const loaded = store.loadPitZone(TRACK);

    if (loaded === null || loaded === PIT_ZONE_UNAVAILABLE) throw new Error("the clip is there");

    loaded.clips.length = 0;
    expect(store.loadPitZone(TRACK)).toMatchObject({ clips: [clip(3)] });
  });

  it("leave the other two sections as they are, and those leave them", () => {
    const first = makeStore();

    recordOtherSections(first);
    first.flushSync();

    const { pitLane, fuel } = readFile();
    const second = makeStore();

    record(second, 3);
    second.flushSync();
    expect(readFile()).toMatchObject({ pitLane, fuel, pitZone: { clips: [clip(3)] } });

    // The first process, which knows nothing of the clip.
    first.recordFuelLap({
      track: TRACK,
      car: { carId: 67, carPath: "mx5" },
      lap: { ...FUEL_LAP, lap: 2, endedAt: new Date(T0 + 65_000).toISOString() },
    });
    first.flushSync();
    expect(readFile().pitZone?.clips).toEqual([clip(3)]);
  });

  it("of two processes are merged, and one clip both saw is kept once", () => {
    const [a, b] = [makeStore({ pid: 1 }), makeStore({ pid: 2 })];

    record(a, 3);
    record(b, 4);
    // The same clip a tick later, over the start/finish line.
    b.recordPitZoneClip({ track: TRACK, clip: { ...clip(3), lap: 9, at: new Date(T0 + 270_016).toISOString() } });
    a.flushSync();
    b.flushSync();

    expect(readFile().pitZone?.clips).toEqual([clip(3), clip(4)]);
  });

  it("are put back when another process's write dropped them", () => {
    const store = makeStore();

    record(store, 3);
    vi.advanceTimersByTime(TRACK_STORE_WRITE_DEBOUNCE_MS);

    const { pitZone, ...without } = readFile();

    expect(pitZone?.clips).toHaveLength(1);
    writeFile(without);
    vi.advanceTimersByTime(2 * TRACK_STORE_WRITE_DEBOUNCE_MS);
    expect(readFile().pitZone).toEqual(pitZone);
  });

  it("are given up when the track was rebuilt, on the next clip's save and not before", () => {
    const old = makeStore();

    record(old, 3);
    old.flushSync();

    const store = makeStore();

    expect(store.loadPitZone(REBUILT)).toBeNull();
    // A fuel lap's save leaves them for a process on the other build.
    store.recordFuelLap({ track: REBUILT, car: { carId: 67, carPath: "mx5" }, lap: FUEL_LAP });
    store.flushSync();
    expect(readFile().pitZone).toMatchObject({ trackLength: "2.61 km", clips: [clip(3)] });

    record(store, 7, REBUILT);
    store.flushSync();
    expect(readFile().pitZone).toEqual({ version: 1, trackLength: "2.70 km", clips: [clip(7)] });
  });

  it("of two processes on two builds of the track don't empty each other's, except by a new clip", () => {
    const logger = spyLogger();
    const [a, b] = [makeStore({ pid: 1, logger }), makeStore({ pid: 2 })];

    record(a, 3);
    a.flushSync();
    record(b, 4, REBUILT);
    b.flushSync();
    expect(readFile().pitZone).toMatchObject({ trackLength: "2.70 km", clips: [clip(4)] });

    // `a`'s check of its own write finds the other length, and leaves it.
    vi.advanceTimersByTime(4 * TRACK_STORE_WRITE_DEBOUNCE_MS);
    expect(readFile().pitZone).toMatchObject({ trackLength: "2.70 km", clips: [clip(4)] });

    a.recordFuelLap({ track: TRACK, car: { carId: 67, carPath: "mx5" }, lap: FUEL_LAP });
    a.flushSync();
    expect(readFile().pitZone).toMatchObject({ trackLength: "2.70 km" });
    expect(readFile().fuel).toBeDefined();
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("pit-zone clips"));
  });

  it("drops an unsaved clip of another length, and empties nothing for it", () => {
    const old = makeStore();

    record(old, 3);
    old.flushSync();

    const store = makeStore();

    record(store, 4, REBUILT);
    // The session turns out to be on the build the file is from.
    store.loadPitZone(TRACK);
    store.flushSync();
    expect(readFile().pitZone?.clips).toEqual([clip(3)]);
    expect(store.loadPitZone(TRACK)).toMatchObject({ clips: [clip(3)] });
  });

  it("wait for a file that can't be read, and are loaded with it once it can", () => {
    makeStoreAndFlush(3);

    let locked = true;
    const store = makeStore({
      io: {
        ...nodePersistedFileIo,
        readBytes: (path) => {
          if (locked) throw Object.assign(new Error("EBUSY"), { code: "EBUSY" });

          return nodePersistedFileIo.readBytes(path);
        },
      },
    });

    expect(store.loadPitZone(TRACK)).toBe(PIT_ZONE_UNAVAILABLE);
    expect(record(store, 4)).toBe(true);
    locked = false;
    expect(store.loadPitZone(TRACK)).toMatchObject({ clips: [clip(3), clip(4)] });
  });

  it("of a newer build are neither read nor changed", () => {
    const pitZone = { version: PIT_ZONE_SECTION_VERSION + 1, corners: [1] };

    makeStoreAndFlush(3);
    writeFile({ ...readFile(), pitZone });

    const store = makeStore();

    expect(store.loadPitZone(TRACK)).toBeNull();
    record(store, 4);
    store.flushSync();
    expect(readFile().pitZone).toEqual(pitZone);
  });

  it("malformed set the file aside, as any broken section does", () => {
    makeStoreAndFlush(3);
    writeFile({ ...readFile(), pitZone: { version: 1 } });

    const store = makeStore();

    expect(store.loadPitZone(TRACK)).toBeNull();
    record(store, 4);
    store.flushSync();
    expect(readFile().pitZone?.clips).toEqual([clip(4)]);
    expect(readdirSync(join(dir, "iracing")).filter((name) => name.includes(".corrupt-"))).toHaveLength(1);
  });
});

/** A store that has written the clip of `lap`. */
function makeStoreAndFlush(lap: number): TrackStore {
  const store = makeStore();

  record(store, lap);
  store.flushSync();

  return store;
}

it("clips a wrong clock dated ahead don't keep a real one out of a full list", () => {
  const store = makeStore();

  vi.setSystemTime(T0 + 3 * 365 * 24 * 60 * 60 * 1000);

  for (let lap = 0; lap < 5; lap++) {
    const at = new Date(Date.now() + lap * 90_000).toISOString();

    expect(store.recordPitZoneClip({ track: TRACK, clip: clip(lap, { at }) })).toBe(true);
  }

  store.flushSync();
  vi.setSystemTime(T0);

  const later = makeStore();

  expect(later.recordPitZoneClip({ track: TRACK, clip: clip(1) })).toBe(true);
  later.flushSync();
  expect((JSON.parse(readFileSync(file, "utf8")) as TrackFile).pitZone?.clips).toEqual([clip(1)]);
});

it("an own clip stays while the file's section needs it, though newer ones of its own would push it out", () => {
  const rival = (carIdx: number, subSessionId: number, minutes: number): PitZoneClip =>
    clip(1, { by: "other", carIdx, subSessionId, at: new Date(T0 + minutes * 60_000).toISOString() });
  const [fromFile, partner] = [rival(3, 900, 0), rival(5, 900, 1)];
  const singles = [2, 3, 4, 5, 6].map((minutes) => rival(7, 900 + minutes, minutes));
  const first = makeStore();

  first.recordPitZoneClip({ track: TRACK, clip: fromFile });
  first.flushSync();

  const before = readFileSync(file, "utf8");
  const store = makeStore();

  store.loadPitZone(TRACK);

  for (const seen of [partner, ...singles]) store.recordPitZoneClip({ track: TRACK, clip: seen });

  store.flushSync();
  // The file as if none of it had been written, and one more clip.
  writeFileSync(file, before);
  store.recordPitZoneClip({ track: TRACK, clip: rival(7, 950, 7) });
  store.flushSync();

  const clips = (JSON.parse(readFileSync(file, "utf8")) as TrackFile).pitZone?.clips;

  expect(clips).toEqual(expect.arrayContaining([fromFile, partner]));
  expect(clips).toHaveLength(5);
});

it("a clip of its own is not missing from the file for ever after the clock was set back", () => {
  const ahead = T0 + 3 * 24 * 60 * 60 * 1000;
  const seen = clip(1, { at: new Date(ahead).toISOString() });
  let now = ahead;
  const slot = new PitZoneSlot(TRACK, () => new Date(now));

  expect(slot.record(seen)).toBeNull();
  now = T0;

  const stored = { version: PIT_ZONE_SECTION_VERSION, trackLength: TRACK.trackLength, clips: [seen] };

  expect(slot.merge(stored)).toEqual({ section: stored, missing: 0 });
});
