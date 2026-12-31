/**
 * The two recordings at Oran Park the pit entry's numbers come from (issue
 * #2066, decision 6), replayed: every stop is recognised while the driver
 * brakes for it, seconds before the pit-road line, and no other lap is.
 */
import { SessionState, type TelemetryData, TrkLoc } from "@iracedeck/iracing-sdk";
import {
  createPitLaneLandmarkLearner,
  foldSample,
  PIT_LANE_SECTION_VERSION,
  type PitLaneLandmarkLearner,
} from "@iracedeck/track-data";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { createPitApproachState } from "../../state.js";
import { createPitEntryPaceMemory, isFirstRacingLapDone, readPitEntrySigns } from "../pit-entry-pace.js";

/** `SessionTime`, `Lap`, `LapDistPct`, `Speed`, `PlayerTrackSurface`, `OnPitRoad`, `SessionFlags`, `SessionState`, `PlayerCarMyIncidentCount`. */
type Row = [number, number, number, number, number, 0 | 1, number, number, number];

const TRACK_LENGTH_M = 2607;
/** Where the approach zone starts there, by every entry in both recordings. */
const ZONE_PCT = 0.9482;

function read(name: string): Row[] {
  return JSON.parse(readFileSync(new URL(`./${name}.json`, import.meta.url), "utf8")) as Row[];
}

/**
 * The rows, with 2 s more of the same speed where a lap was cut 500 m past the
 * zone: a lap counts once the car has been on the track for 5 s after the
 * stretch, which since #2227 ends 100 m later than when they were cut.
 */
function drivenOn(rows: readonly Row[]): Row[] {
  return rows.flatMap((row, at) => {
    const [time, lap, pct, mps, surface, pitRoad, ...rest] = row;
    const next = rows[at + 1];

    if (surface !== TrkLoc.OnTrack || pitRoad === 1 || (next !== undefined && next[0] - time < 6)) return [row];

    const more = [0.5, 1, 1.5, 2].map((s): Row => [
      time + s,
      lap,
      (pct + (mps * s) / TRACK_LENGTH_M) % 1,
      mps,
      surface,
      pitRoad,
      ...rest,
    ]);

    return [row, ...more];
  });
}

/** The zone's start as two cars taught it earlier. */
function learned(): PitLaneLandmarkLearner {
  const learner = createPitLaneLandmarkLearner();
  let record: ReturnType<typeof foldSample>["record"];

  for (const key of ["a", "b"]) {
    const sample = { pct: ZONE_PCT, estTime: 60, carClassId: 1, key, at: 0 };

    record = foldSample(record, sample, "2026-12-20T12:00:00.000Z", TRACK_LENGTH_M).record;
  }

  learner.track = {
    sim: "iracing",
    trackId: 202,
    trackName: "oranpark gp",
    trackConfigName: "",
    trackLength: "2.61 km",
    trackLengthM: TRACK_LENGTH_M,
    trackVersion: null,
  };
  learner.section = {
    version: PIT_LANE_SECTION_VERSION,
    trackLength: "2.61 km",
    landmarks: { approachStart: record },
  };

  return learner;
}

/** By lap: when he crossed the pit-road line, and how long before it, or whether at all, he was seen braking for it. */
function replay(rows: readonly Row[], isRace: boolean): { stops: Map<number, number | null>; others: number[] } {
  const memory = createPitEntryPaceMemory();
  const learner = learned();
  const approach = createPitApproachState();
  const seenAt = new Map<number, number>();
  const stops = new Map<number, number | null>();
  const sessionInfo = {
    WeekendInfo: { TrackID: 202 },
    DriverInfo: { DriverCarIdx: 0, Drivers: [{ CarIdx: 0, CarID: 1 }] },
  };

  for (const [time, lap, pct, mps, surface, pitRoad, flags, state, incidents] of rows) {
    const onPitRoad = pitRoad === 1;
    const telemetry = {
      SessionTime: time,
      SessionState: state as SessionState,
      SessionFlags: flags,
      LapCompleted: lap - 1,
      LapDistPct: pct,
      Speed: mps,
      PlayerTrackSurface: surface,
      OnPitRoad: onPitRoad,
      PlayerCarMyIncidentCount: incidents,
      // Nobody near: the practice was driven alone, and the race did not record it.
      CarLeftRight: 1,
      CarDistAhead: 500_000,
    } as TelemetryData;

    const { slowing } = readPitEntrySigns(memory, telemetry, sessionInfo, {
      approach,
      learner,
      trackLengthM: TRACK_LENGTH_M,
      zoneClipped: true,
      firstRacingLapDone: isFirstRacingLapDone(telemetry, isRace),
      now: time * 1000,
    });

    if (onPitRoad && !approach.lastOnPitRoad) stops.set(lap, seenAt.has(lap) ? time - seenAt.get(lap)! : null);
    else if (slowing && surface === TrkLoc.AproachingPits && !onPitRoad && !seenAt.has(lap)) seenAt.set(lap, time);

    if (approach.lastOnPitRoad && !onPitRoad) approach.leftPitRoadAt = time * 1000;

    approach.lastOnPitRoad = onPitRoad;
  }

  return { stops, others: [...seenAt.keys()].filter((lap) => !stops.has(lap)) };
}

describe("the pit entries recorded at Oran Park (issue #2066)", () => {
  it.each([
    { name: "pit-entry-oran-park-practice-20261227", isRace: false, laps: [2, 3, 4, 5, 6, 7] },
    { name: "pit-entry-oran-park-race-20261225", isRace: true, laps: [4, 7, 10, 13] },
  ])("$name: every stop is seen seconds before the line, and no other lap", ({ name, isRace, laps }) => {
    const { stops, others } = replay(drivenOn(read(name)), isRace);

    expect([...stops.keys()]).toEqual(laps);

    for (const [lap, seconds] of stops) {
      expect(seconds, `lap ${lap}`).toBeGreaterThan(1.8);
      expect(seconds, `lap ${lap}`).toBeLessThan(4);
    }

    expect(others).toEqual([]);
  });

  it("the practice holds a lift and coast through the zone, which is not one of them", () => {
    const lap8 = read("pit-entry-oran-park-practice-20261227").filter(
      ([, lap, pct, , surface]) => lap === 8 && pct > 0.9 && surface === TrkLoc.AproachingPits,
    );

    // 114 km/h there, against about 154 usually.
    expect(lap8[0]?.[3]).toBeCloseTo(31.76, 1);
  });
});
