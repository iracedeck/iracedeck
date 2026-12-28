/**
 * The bytes on disk are a contract between versions (#2111): a released
 * plugin and this one can run at once on one folder. The files below were
 * written by 3.12's store, before the shared engine, and are never
 * regenerated: a difference here is a change of format.
 */
import { silentLogger } from "@iracedeck/logger";
import type { FuelHistoryLap, PitLaneLandmarkSample, PitLaneTrackIdentity } from "@iracedeck/track-data";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { buildTrackFile, parseTrackFile, serializeTrackFile } from "./track-file.js";
import { createTrackStore, type TrackStore } from "./track-store.js";

const TRACK: PitLaneTrackIdentity = {
  sim: "iracing",
  trackId: 101,
  trackName: "daytona 2011 road",
  trackConfigName: "Road Course",
  trackLength: "5.73 km",
  trackLengthM: 5730,
  trackVersion: "2026.12.01.01",
};
const CAR = { carId: 132, carPath: "bmwm4gt3" };
const START = Date.parse("2026-12-20T18:00:00.000Z");
const NOW = new Date(START + 3_600_000);

const RELEASED =
  '{"version":1,"sim":"iracing","trackId":101,"trackName":"daytona 2011 road","trackConfigName":"Road Course","trackLength":"5.73 km","trackVersion":"2026.12.01.01","pitLane":{"version":1,"trackLength":"5.73 km","landmarks":{"pitRoadStart":{"pct":0.9601,"estTimeByClass":{"2":101.55},"samples":2,"updatedAt":"2026-12-20T19:00:00.000Z","origin":"learned","window":[{"pct":0.96,"estTime":101.5,"carClassId":2,"key":"77:0:4:0","at":1797789600000},{"pct":0.9602,"estTime":101.6,"carClassId":2,"key":"77:0:4:90","at":1797789690000}]},"blendEnd":{"pct":0.05,"estTimeByClass":{"2":6.25},"samples":1,"updatedAt":"2026-12-20T19:00:00.000Z","origin":"learned","window":[{"pct":0.05,"estTime":6.25,"carClassId":2,"key":"77:0:4:120","at":1797789720000}]}},"trackVersion":"2026.12.01.01"},"fuel":{"version":1,"cars":{"132":{"carPath":"bmwm4gt3","laps":[{"subSessionId":77,"sessionNum":0,"lap":1,"endedAt":"2026-12-20T18:01:50.000Z","sessionKind":"practice","fuelUsed":3.125,"lapTime":106.5},{"subSessionId":77,"sessionNum":0,"lap":2,"endedAt":"2026-12-20T18:03:40.000Z","sessionKind":"practice","fuelUsed":3.25,"lapTime":107.5}]}}}}\n';

const WITH_NEWER_SECTION =
  '{"later":{"b":1,"a":[2]},"version":1,"sim":"iracing","trackId":101,"trackName":"daytona 2011 road","trackConfigName":"Road Course","trackLength":"5.73 km","trackVersion":null,"pitLane":{"version":99,"x":1},"alsoLater":3}';

const WITH_NEWER_SECTION_WRITTEN =
  '{"version":1,"sim":"iracing","trackId":101,"trackName":"daytona 2011 road","trackConfigName":"Road Course","trackLength":"5.73 km","trackVersion":"2026.12.01.01","fuel":{"version":1,"cars":{"132":{"carPath":"bmwm4gt3","laps":[{"subSessionId":77,"sessionNum":0,"lap":1,"endedAt":"2026-12-20T18:01:50.000Z","sessionKind":"practice","fuelUsed":3.125,"lapTime":106.5},{"subSessionId":77,"sessionNum":0,"lap":2,"endedAt":"2026-12-20T18:03:40.000Z","sessionKind":"practice","fuelUsed":3.25,"lapTime":107.5}]}}},"later":{"b":1,"a":[2]},"alsoLater":3,"pitLane":{"version":99,"x":1}}\n';

/** Two samples of one landmark, one of another and two laps, on a fixed clock. */
function recordAll(store: TrackStore): void {
  store.recordSample({ track: TRACK, landmark: "pitRoadStart", sample: sampleAt(0, 0.96, 101.5) });
  store.recordSample({ track: TRACK, landmark: "pitRoadStart", sample: sampleAt(90, 0.9602, 101.6) });
  store.recordSample({ track: TRACK, landmark: "blendEnd", sample: sampleAt(120, 0.05, 6.25) });
  store.recordFuelLap({ track: TRACK, car: CAR, lap: lapAt(1) });
  store.recordFuelLap({ track: TRACK, car: CAR, lap: lapAt(2) });
}

function sampleAt(seconds: number, pct: number, estTime: number): PitLaneLandmarkSample {
  return { pct, estTime, carClassId: 2, key: `77:0:4:${seconds}`, at: START + seconds * 1000 };
}

function lapAt(lap: number): FuelHistoryLap {
  return {
    subSessionId: 77,
    sessionNum: 0,
    lap,
    endedAt: new Date(START + lap * 110_000).toISOString(),
    sessionKind: "practice",
    fuelUsed: 3 + lap / 8,
    lapTime: 105.5 + lap,
  };
}

describe("files the released store wrote", () => {
  let root: string;
  let path: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "ird-released-"));
    path = join(root, "iracing", "track_101.json");
  });

  afterEach(() => rmSync(root, { recursive: true, force: true }));

  function write(existing?: string): string {
    if (existing !== undefined) {
      mkdirSync(join(root, "iracing"));
      writeFileSync(path, existing);
    }

    const store = createTrackStore({ directory: root, logger: silentLogger, now: () => NOW });

    recordAll(store);
    store.flushSync();
    expect(readdirSync(join(root, "iracing"))).toEqual(["track_101.json"]);

    return readFileSync(path, "utf-8");
  }

  it("writes a new file with the same bytes", () => {
    expect(write()).toBe(RELEASED);
  });

  it("writes the same bytes over a file with a newer section and keys it does not know", () => {
    expect(write(WITH_NEWER_SECTION)).toBe(WITH_NEWER_SECTION_WRITTEN);
  });

  it.each([
    ["a full file", RELEASED],
    ["a newer section and unknown keys", WITH_NEWER_SECTION_WRITTEN],
  ])("reads and rewrites %s byte for byte", (_name, text) => {
    const read = parseTrackFile(text);

    if (read.kind !== "ok") throw new Error(`read as ${read.kind}`);

    const { pitLane, fuel } = read.file;
    const file = buildTrackFile(read.file, TRACK, { ...(pitLane && { pitLane }), ...(fuel && { fuel }) });

    expect(serializeTrackFile(file, read.newer)).toBe(text);
  });

  it("leaves a file that already holds everything as it is", () => {
    expect(write(RELEASED)).toBe(RELEASED);
  });
});
