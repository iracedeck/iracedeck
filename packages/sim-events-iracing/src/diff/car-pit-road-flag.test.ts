/**
 * The two diffs that decide something on `CarIdxOnPitRoad`, fed from raw
 * telemetry bytes through the real `IRacingSDK` reader (issue #1930).
 *
 * The reader used to step through that 1-byte bool array 4 bytes at a time,
 * so element i was car 4i's flag, and from element 18 on it was
 * `CarIdxPosition`: true for as long as the car 18 places down the index had
 * a position. The diffs' own tests hand them a ready-made array, so none of
 * them could see it. These lay the arrays out as iRacing does, the 72-byte
 * flag array with the positions right behind it.
 */
import { type INativeSDK, IRacingSDK, type TelemetryData, TrkLoc, VarType } from "@iracedeck/iracing-sdk";
import { createPitLaneLandmarkLearner, loadPitLaneLandmarkLearner } from "@iracedeck/track-data";
import { describe, expect, it } from "vitest";

import { createInitialState, createPitLaneLandmarksState } from "../state.js";
import { stepCarProgress } from "./car-progress.js";
import { diffGaps, GAP_DEFAULT_ALERT_THRESHOLD_S } from "./gaps.js";
import { stepLiveProgress } from "./line-progress.js";
import { diffPitLaneLandmarks } from "./pit-lane-landmarks.js";
import type { PendingEvent } from "./types.js";

/** iRacing's per-car array length. */
const CARS = 72;

/** The variables the two diffs read, in the order they are laid out. */
const LAYOUT: readonly { name: string; type: VarType; count: number }[] = [
  { name: "SessionTime", type: VarType.Double, count: 1 },
  { name: "SessionTick", type: VarType.Int, count: 1 },
  { name: "SessionNum", type: VarType.Int, count: 1 },
  { name: "SessionState", type: VarType.Int, count: 1 },
  { name: "PlayerCarIdx", type: VarType.Int, count: 1 },
  { name: "LapCompleted", type: VarType.Int, count: 1 },
  { name: "CarIdxLap", type: VarType.Int, count: CARS },
  { name: "CarIdxLapCompleted", type: VarType.Int, count: CARS },
  { name: "CarIdxLapDistPct", type: VarType.Float, count: CARS },
  { name: "CarIdxEstTime", type: VarType.Float, count: CARS },
  { name: "CarIdxTrackSurface", type: VarType.Int, count: CARS },
  { name: "CarIdxOnPitRoad", type: VarType.Bool, count: CARS },
  { name: "CarIdxPosition", type: VarType.Int, count: CARS },
  { name: "CarIdxClass", type: VarType.Int, count: CARS },
  { name: "OnPitRoad", type: VarType.Bool, count: 1 },
  { name: "IsOnTrack", type: VarType.Bool, count: 1 },
];

/** Bytes per element, as `irsdk_defines.h` gives them. */
const BYTES: Partial<Record<VarType, number>> = {
  [VarType.Bool]: 1,
  [VarType.Int]: 4,
  [VarType.Float]: 4,
  [VarType.Double]: 8,
};

type Values = Record<string, number | boolean | readonly (number | boolean)[]>;

/** Write the values into a buffer as iRacing lays them out, and read them back through the SDK. */
function readThroughSdk(values: Values): TelemetryData {
  let size = 0;
  const headers = LAYOUT.map((entry) => {
    const offset = size;

    size += BYTES[entry.type]! * entry.count;

    return { ...entry, offset, countAsTime: false, desc: "", unit: "" };
  });
  const buffer = Buffer.alloc(size);

  for (const { name, type, count, offset } of headers) {
    const value = values[name]!;

    for (let i = 0; i < count; i++) {
      const at = offset + i * BYTES[type]!;
      const n = Number(Array.isArray(value) ? value[i] : value);

      if (type === VarType.Bool) buffer.writeInt8(n, at);
      else if (type === VarType.Int) buffer.writeInt32LE(n, at);
      else if (type === VarType.Float) buffer.writeFloatLE(n, at);
      else buffer.writeDoubleLE(n, at);
    }
  }

  const native = {
    startup: () => true,
    shutdown: () => undefined,
    isConnected: () => true,
    getHeader: () => ({ numVars: headers.length }),
    getVarHeaderEntry: (index: number) => headers[index]!,
    waitForData: () => buffer,
  } as unknown as INativeSDK;
  const sdk = new IRacingSDK(native);

  expect(sdk.connect()).toBe(true);

  return sdk.getTelemetry()!;
}

/** One car's readings; every car not named is out of the world, with no position. */
type Car = { progress: number; surface: TrkLoc; onPitRoad: boolean; position: number };

const PLAYER = 0;

function tick(sessionTime: number, cars: Record<number, Car>): TelemetryData {
  const perCar = <T extends number | boolean>(pick: (car: Car) => T, absent: T): T[] =>
    Array.from({ length: CARS }, (_, i) => (cars[i] ? pick(cars[i]) : absent));

  return readThroughSdk({
    SessionTime: sessionTime,
    SessionTick: Math.round(sessionTime * 60),
    SessionNum: 0,
    SessionState: 4, // racing
    PlayerCarIdx: PLAYER,
    LapCompleted: Math.floor(cars[PLAYER]!.progress),
    CarIdxLap: perCar((car) => Math.floor(car.progress) + 1, -1),
    CarIdxLapCompleted: perCar((car) => Math.floor(car.progress), -1),
    CarIdxLapDistPct: perCar((car) => car.progress - Math.floor(car.progress), -1),
    CarIdxEstTime: perCar((car) => (car.progress - Math.floor(car.progress)) * 90, -1),
    CarIdxTrackSurface: perCar((car) => car.surface, TrkLoc.NotInWorld),
    CarIdxOnPitRoad: perCar((car) => car.onPitRoad, false),
    CarIdxPosition: perCar((car) => car.position, 0),
    CarIdxClass: perCar(() => 10, 0),
    OnPitRoad: cars[PLAYER]!.onPitRoad,
    IsOnTrack: true,
  });
}

describe("the gap calls, from raw telemetry", () => {
  /** Car 19 leads the player by a gap closing from 2 s to 0.6 s over a lap, after two laps at 2 s. */
  function closeOnCar19(ahead: Pick<Car, "surface" | "onPitRoad">): PendingEvent[] {
    const AHEAD = 19;
    const LAP_S = 90;
    const state = createInitialState();
    const events: PendingEvent[] = [];
    const order = Array<number>(CARS).fill(0);

    order[AHEAD] = 1;
    order[PLAYER] = 2;
    // Car 1 is far back, and only there because it has a position: the old
    // reader took car 19's flag from it.
    order[1] = 3;

    for (let progress = 1; progress <= 4; progress += 0.005) {
      const closing = progress > 3;
      const gap = closing ? 2 - 1.4 * (progress - 3) : 2;
      const sessionTime = progress * LAP_S;
      const telemetry = tick(sessionTime, {
        [PLAYER]: { progress, surface: TrkLoc.OnTrack, onPitRoad: false, position: 2 },
        [AHEAD]: {
          progress: progress + gap / LAP_S,
          surface: closing ? ahead.surface : TrkLoc.OnTrack,
          onPitRoad: closing && ahead.onPitRoad,
          position: 1,
        },
        1: { progress: progress - 0.4, surface: TrkLoc.OnTrack, onPitRoad: false, position: 3 },
      });

      diffGaps(
        state,
        telemetry,
        stepCarProgress(
          state.carProgress,
          telemetry,
          true,
          PLAYER,
          order,
          stepLiveProgress(state.liveProgress, telemetry),
        ),
        PLAYER,
        new Set(),
        order,
        () => GAP_DEFAULT_ALERT_THRESHOLD_S,
        (event) => events.push(event),
      );
    }

    return events.filter((event) => event.event === "gap.thresholdCrossed");
  }

  it("call the gap to a car with a high index that is racing", () => {
    const events = closeOnCar19({ surface: TrkLoc.OnTrack, onPitRoad: false });

    expect(events).toHaveLength(1);
    expect(events[0]!.data).toMatchObject({ side: "ahead", carIdx: 19 });
  });

  it("stand down for that car while it is on pit road", () => {
    expect(closeOnCar19({ surface: TrkLoc.AproachingPits, onPitRoad: true })).toEqual([]);
  });
});

describe("the pit-lane landmarks, from raw telemetry", () => {
  it("are all four learned from a remote car's own visit, and none from the car the old reader confused it with", () => {
    const PITTING = 40;
    // The old reader gave car 10 the flag of car 40, and car 40 the position
    // of car 22.
    const RACING = 10;
    const learner = createPitLaneLandmarkLearner();
    const slice = createPitLaneLandmarksState();
    const learned: [landmark: string, carIdx: number, pct: number][] = [];

    loadPitLaneLandmarkLearner(
      learner,
      {
        sim: "iracing",
        trackId: 123,
        trackName: "testtrack",
        trackConfigName: "Grand Prix",
        trackLength: "4.00 km",
        trackLengthM: 4000,
        trackVersion: "2026.11.01.01",
      },
      () => null,
      0,
    );

    const visit: [sessionTime: number, surface: TrkLoc, onPitRoad: boolean, pct: number][] = [
      [100.0, TrkLoc.OnTrack, false, 0.3],
      [100.1, TrkLoc.OnTrack, false, 0.301],
      [100.2, TrkLoc.AproachingPits, false, 0.302],
      [102.0, TrkLoc.AproachingPits, false, 0.31],
      [102.1, TrkLoc.AproachingPits, true, 0.311],
      [110.0, TrkLoc.AproachingPits, true, 0.33],
      [110.1, TrkLoc.InPitStall, true, 0.331],
      [130.0, TrkLoc.InPitStall, true, 0.331],
      [130.1, TrkLoc.AproachingPits, true, 0.3312],
      [140.0, TrkLoc.AproachingPits, true, 0.35],
      [140.1, TrkLoc.AproachingPits, false, 0.351],
      [145.0, TrkLoc.AproachingPits, false, 0.36],
      [145.1, TrkLoc.OnTrack, false, 0.361],
    ];

    for (const [sessionTime, surface, onPitRoad, pct] of visit) {
      const racing = { surface: TrkLoc.OnTrack, onPitRoad: false };

      diffPitLaneLandmarks(
        slice,
        learner,
        tick(sessionTime, {
          [PLAYER]: { ...racing, progress: 3 + (sessionTime - 100) / 90, position: 1 },
          [RACING]: { ...racing, progress: 3.2 + (sessionTime - 100) / 90, position: 2 },
          22: { ...racing, progress: 3.4 + (sessionTime - 100) / 90, position: 3 },
          [PITTING]: { progress: 3 + pct, surface, onPitRoad, position: 4 },
        }),
        new Set(),
        777,
        1_800_000_000_000 + Math.round(sessionTime * 1000),
        ({ data }) => learned.push([data.landmark, Number(data.sample.key.split(":")[2]), data.sample.pct]),
      );
    }

    expect(learned).toEqual([
      ["approachStart", PITTING, expect.closeTo(0.3015, 5)],
      ["pitRoadStart", PITTING, expect.closeTo(0.3105, 5)],
      ["pitRoadEnd", PITTING, expect.closeTo(0.3505, 5)],
      ["blendEnd", PITTING, expect.closeTo(0.3605, 5)],
    ]);
  });
});
