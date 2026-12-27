/** The fuel section of the track file (issue #1081), and the two sections side by side. */
import { silentLogger } from "@iracedeck/logger";
import { nodePersistedFileIo } from "@iracedeck/persisted-file";
import {
  FUEL_HISTORY_CAP,
  FUEL_LAPS_UNAVAILABLE,
  FUEL_SECTION_VERSION,
  type FuelCarIdentity,
  type FuelHistoryLap,
  PIT_LANE_SECTION_VERSION,
  type PitLaneTrackIdentity,
} from "@iracedeck/track-data";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TRACK_FILE_VERSION, type TrackFile } from "./track-file.js";
import {
  createTrackStore,
  TRACK_STORE_WRITE_DEBOUNCE_MS,
  type TrackStore,
  type TrackStoreOptions,
} from "./track-store.js";

const TRACK: PitLaneTrackIdentity = {
  sim: "iracing",
  trackId: 324,
  trackName: "tsukuba 2kfull",
  trackConfigName: "",
  trackLength: "2.03 km",
  trackLengthM: 2030,
  trackVersion: "2026.11.01.01",
};
const MX5: FuelCarIdentity = { carId: 67, carPath: "mx5 mx52016" };
const GR86: FuelCarIdentity = { carId: 160, carPath: "toyotagr86" };
const T0 = Date.parse("2026-12-25T12:00:00.000Z");

let dir: string;
let file: string;

beforeEach(() => {
  vi.useFakeTimers({ now: T0 });
  dir = mkdtempSync(join(tmpdir(), "track-store-fuel-"));
  mkdirSync(join(dir, "iracing"));
  file = join(dir, "iracing", "track_324.json");
});

afterEach(() => {
  vi.useRealTimers();
  rmSync(dir, { recursive: true, force: true });
});

function lap(number: number, overrides: Partial<FuelHistoryLap> = {}): FuelHistoryLap {
  return {
    subSessionId: 900,
    sessionNum: 0,
    lap: number,
    endedAt: new Date(T0 + number * 65_000).toISOString(),
    sessionKind: "practice",
    fuelUsed: 1 + number / 100,
    lapTime: 65,
    ...overrides,
  };
}

function makeStore(overrides: Partial<TrackStoreOptions> = {}): TrackStore {
  return createTrackStore({ directory: dir, logger: silentLogger, ...overrides });
}

function recordLap(store: TrackStore, number: number, car = MX5, track = TRACK): boolean {
  return store.recordFuelLap({ track, car, lap: lap(number) });
}

function recordEdge(store: TrackStore, key: string, track = TRACK): boolean {
  return store.recordSample({
    track,
    landmark: "pitRoadStart",
    sample: { pct: 0.1, estTime: 6, carClassId: 1, key, at: T0 },
  });
}

function readFile(): TrackFile {
  return JSON.parse(readFileSync(file, "utf-8")) as TrackFile;
}

function writeFile(sections: Record<string, unknown>): void {
  const { sim, trackId, trackName, trackConfigName, trackLength, trackVersion } = TRACK;

  writeFileSync(
    file,
    JSON.stringify({
      version: TRACK_FILE_VERSION,
      sim,
      trackId,
      trackName,
      trackConfigName,
      trackLength,
      trackVersion,
      ...sections,
    }),
  );
}

function storedLaps(car = MX5): number[] {
  return (readFile().fuel?.cars[String(car.carId)]?.laps ?? []).map((stored) => stored.lap);
}

function loadedLaps(store: TrackStore, car = MX5): number[] | null {
  const laps = store.loadFuelLaps(TRACK, car);

  if (laps === FUEL_LAPS_UNAVAILABLE) throw new Error("the file is readable");

  return laps === null ? null : laps.map((stored) => stored.lap);
}

function spyLogger() {
  const logger = { ...silentLogger, warn: vi.fn() };

  return { ...logger, createScope: () => logger, withLevel: () => logger };
}

describe("fuel laps", () => {
  it("are written to the track's file per car, and read back by the next process", () => {
    const store = makeStore();

    expect(store.loadFuelLaps(TRACK, MX5)).toBeNull();
    expect(recordLap(store, 1)).toBe(true);
    expect(recordLap(store, 2)).toBe(true);
    expect(recordLap(store, 3, GR86)).toBe(true);
    store.flushSync();

    expect(readFile().fuel).toEqual({
      version: FUEL_SECTION_VERSION,
      cars: {
        "67": { carPath: "mx5 mx52016", laps: [lap(1), lap(2)] },
        "160": { carPath: "toyotagr86", laps: [lap(3)] },
      },
    });
    // Nothing was learned about the pit lane, so nothing says so.
    expect(readFile().pitLane).toBeUndefined();

    const next = makeStore();

    expect(loadedLaps(next)).toEqual([1, 2]);
    expect(loadedLaps(next, GR86)).toEqual([3]);
    expect(loadedLaps(next, { carId: 1, carPath: "other" })).toBeNull();
  });

  it("are loaded before they are written, as a copy", () => {
    const store = makeStore();

    recordLap(store, 1);

    const loaded = store.loadFuelLaps(TRACK, MX5) as FuelHistoryLap[];

    loaded[0]!.fuelUsed = 99;
    loaded.length = 0;

    expect(store.loadFuelLaps(TRACK, MX5)).toEqual([lap(1)]);
  });

  it("keep the newest per car", () => {
    const store = makeStore();

    for (let number = 1; number <= FUEL_HISTORY_CAP + 5; number++) recordLap(store, number);

    store.flushSync();

    expect(storedLaps()).toHaveLength(FUEL_HISTORY_CAP);
    expect(storedLaps()[0]).toBe(6);
  });

  it("are refused when malformed or already there, and nothing is written", () => {
    const store = makeStore();

    recordLap(store, 1);
    store.flushSync();

    const text = readFileSync(file, "utf-8");

    expect(recordLap(store, 1)).toBe(false);
    expect(store.recordFuelLap({ track: TRACK, car: MX5, lap: lap(2, { fuelUsed: Number.NaN }) })).toBe(false);
    expect(store.recordFuelLap({ track: { ...TRACK, sim: "Not A Sim" }, car: MX5, lap: lap(2) })).toBe(false);
    vi.advanceTimersByTime(TRACK_STORE_WRITE_DEBOUNCE_MS * 5);

    expect(readFileSync(file, "utf-8")).toBe(text);
  });

  it("answer unavailable while the file cannot be read", () => {
    recordLapsOnDisk([1]);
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

    expect(store.loadFuelLaps(TRACK, MX5)).toBe(FUEL_LAPS_UNAVAILABLE);

    recordLap(store, 2);
    locked = false;

    expect(loadedLaps(store)).toEqual([1, 2]);
  });

  it("outlive a rebuilt track", () => {
    recordLapsOnDisk([1]);
    const store = makeStore();
    const rebuilt = { ...TRACK, trackLength: "2.05 km", trackLengthM: 2050 };

    recordLap(store, 2, MX5, rebuilt);
    store.flushSync();

    expect(storedLaps()).toEqual([1, 2]);
  });
});

function recordLapsOnDisk(numbers: number[]): void {
  writeFile({
    fuel: { version: FUEL_SECTION_VERSION, cars: { "67": { carPath: MX5.carPath, laps: numbers.map((n) => lap(n)) } } },
  });
}

describe("two processes", () => {
  it("each keep the other's laps, and one both recorded is stored once", () => {
    const a = makeStore({ pid: 1001 });
    const b = makeStore({ pid: 1002 });

    recordLap(a, 1);
    recordLap(b, 2);
    recordLap(a, 3);
    b.recordFuelLap({ track: TRACK, car: MX5, lap: lap(3, { endedAt: new Date(T0 + 3 * 65_000 + 16).toISOString() }) });
    a.flushSync();
    b.flushSync();

    expect(storedLaps()).toEqual([1, 2, 3]);
    expect(loadedLaps(b)).toEqual([1, 2, 3]);
  });

  it("heal a write that dropped the other's lap at the settle check", () => {
    const store = makeStore();

    recordLap(store, 1);
    vi.advanceTimersByTime(TRACK_STORE_WRITE_DEBOUNCE_MS);
    recordLapsOnDisk([2]); // another process renamed its write over ours
    vi.advanceTimersByTime(TRACK_STORE_WRITE_DEBOUNCE_MS);

    expect(storedLaps()).toEqual([1, 2]);
  });
});

describe("the two sections of one file", () => {
  it("a file with landmarks alone gains the laps and loses nothing", () => {
    const first = makeStore();

    recordEdge(first, "a");
    first.flushSync();

    const { pitLane } = readFile();
    const second = makeStore();

    recordLap(second, 1);
    second.flushSync();

    expect(readFile().pitLane).toEqual(pitLane);
    expect(storedLaps()).toEqual([1]);

    recordEdge(second, "b");
    second.flushSync();

    expect(readFile().pitLane?.landmarks.pitRoadStart?.window).toHaveLength(2);
    expect(storedLaps()).toEqual([1]);
  });

  it("a lap on a rebuilt track leaves the landmarks to the next one learned", () => {
    const first = makeStore();

    recordEdge(first, "a");
    first.flushSync();

    const { pitLane } = readFile();
    const rebuilt = { ...TRACK, trackLength: "2.05 km", trackLengthM: 2050 };
    const logger = spyLogger();
    const second = makeStore({ logger });

    recordLap(second, 1, MX5, rebuilt);
    vi.advanceTimersByTime(TRACK_STORE_WRITE_DEBOUNCE_MS * 5);

    expect(readFile().pitLane).toEqual(pitLane);
    expect(logger.warn).not.toHaveBeenCalled();

    recordEdge(second, "b", rebuilt);
    second.flushSync();

    expect(readFile().pitLane?.trackLength).toBe("2.05 km");
  });

  it("a lap on a rebuilt track leaves the landmarks alone with an edge of the old length unsaved, too", () => {
    const first = makeStore();

    recordEdge(first, "a");
    first.flushSync();

    const { pitLane } = readFile();
    const second = makeStore();

    recordEdge(second, "b");
    recordLap(second, 1, MX5, { ...TRACK, trackLength: "2.05 km", trackLengthM: 2050 });
    second.flushSync();

    expect(readFile().pitLane).toEqual(pitLane);
    expect(storedLaps()).toEqual([1]);
  });

  it("a newer fuel section is kept as it is while landmarks are written", () => {
    const fuel = { version: FUEL_SECTION_VERSION + 1, tanks: ["new"] };
    writeFile({ fuel });
    const logger = spyLogger();
    const store = makeStore({ logger });

    expect(store.loadFuelLaps(TRACK, MX5)).toBeNull();

    recordLap(store, 1);
    recordEdge(store, "a");
    store.flushSync();

    expect(readFile().fuel).toEqual(fuel);
    expect(readFile().pitLane?.landmarks.pitRoadStart?.window).toHaveLength(1);
    // This process's own lap is still served.
    expect(loadedLaps(store)).toEqual([1]);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringMatching(/fuel section .* newer version/));
  });

  it("a newer pit-lane section is kept as it is while laps are written", () => {
    const pitLane = { version: PIT_LANE_SECTION_VERSION + 1, shape: "new" };
    writeFile({ pitLane });
    const store = makeStore();

    recordEdge(store, "a");
    store.flushSync();
    expect(readFile().fuel).toBeUndefined();

    recordLap(store, 1);
    store.flushSync();

    expect(readFile().pitLane).toEqual(pitLane);
    expect(storedLaps()).toEqual([1]);
  });

  it("an edge under a newer pit-lane section does not cost the laps their settle check", () => {
    const pitLane = { version: PIT_LANE_SECTION_VERSION + 1, shape: "new" };
    writeFile({ pitLane });
    const store = makeStore();

    recordLap(store, 1);
    vi.advanceTimersByTime(TRACK_STORE_WRITE_DEBOUNCE_MS);
    writeFile({ pitLane }); // another process's write dropped the lap
    recordEdge(store, "a");
    vi.advanceTimersByTime(TRACK_STORE_WRITE_DEBOUNCE_MS);

    expect(storedLaps()).toEqual([1]);
    expect(readFile().pitLane).toEqual(pitLane);
  });

  it("a malformed fuel section sets the file aside whole", () => {
    writeFile({ fuel: { version: 1, cars: "none" } });
    const store = makeStore();

    recordLap(store, 1);
    store.flushSync();

    expect(storedLaps()).toEqual([1]);
    expect(readdirSync(join(dir, "iracing")).some((name) => name.startsWith("track_324.corrupt-"))).toBe(true);
  });
});
