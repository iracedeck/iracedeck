/**
 * The pass that ran wide at Paul Ricard, replayed through the translator
 * (issue #2066, decisions 7 and 8): silent on lap 1, called on a later lap,
 * and never what marks the track as one whose racing line clips the zone.
 */
import { _resetEventBus, getEventBus, initializeEventBus } from "@iracedeck/event-bus";
import {
  CarLeftRight,
  ReplayStateTracker,
  type SDKController,
  SessionState,
  type TelemetryCallback,
  type TelemetryData,
  TrkLoc,
} from "@iracedeck/iracing-sdk";
import type { ILogger } from "@iracedeck/logger";
import { foldSample, PIT_LANE_SECTION_VERSION, type PitLaneSection } from "@iracedeck/track-data";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { _resetSimEventsIracing, initializeSimEventsIracing } from "../../translator.js";

/** `SessionTime`, `Lap`, `LapDistPct`, `Speed`, `PlayerTrackSurface`, `CarDistAhead`, `PlayerCarMyIncidentCount`. */
type Row = [number, number, number, number, number, number, number];

const ROWS = JSON.parse(
  readFileSync(new URL("./pit-entry-paul-ricard-20261227.json", import.meta.url), "utf8"),
) as Row[];
const TRACK_LENGTH = "3.78 km";
/** Where the recording enters the zone. */
const ZONE_PCT = 0.884;
/** The race's flags throughout the recording: green. */
const GREEN = 268697600;

const lapRows = (lap: number): Row[] => ROWS.filter((row) => row[1] === lap);

/** A logger whose scopes are itself, so a step writing through a scope (the traffic detectors') has one to write to. */
function createMockLogger(): ILogger {
  const logger = {
    trace: vi.fn(),
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    withLevel: vi.fn(),
    createScope: vi.fn(),
  } as unknown as ILogger;

  vi.mocked(logger.createScope).mockReturnValue(logger);

  return logger;
}

type MockController = SDKController & {
  __tick: (telemetry: TelemetryData) => void;
  __disconnect: () => void;
  sessionInfo: Record<string, unknown>;
};

function createMockController(): MockController {
  const subscribers = new Map<string, TelemetryCallback>();
  const replayState = new ReplayStateTracker();
  const controller = {
    sessionInfo: {
      SessionInfo: {
        Sessions: [
          { SessionNum: 0, SessionType: "Practice" },
          { SessionNum: 1, SessionType: "Race" },
        ],
      },
      WeekendInfo: {
        TrackID: 123,
        TrackName: "paulricard",
        TrackLength: "3.78 km",
        SubSessionID: 555,
        SimMode: "full",
      },
      DriverInfo: { DriverCarIdx: 0, PaceCarIdx: 5, Drivers: [{ CarIdx: 0, CarID: 171, CarNumber: "10" }] },
    },
    subscribe: (id: string, cb: TelemetryCallback) => {
      subscribers.set(id, cb);
      cb(null, false);
    },
    unsubscribe: (id: string) => {
      subscribers.delete(id);
    },
    getSessionInfo: () => controller.sessionInfo,
    getReplayState: (nowMs: number = Date.now()) => replayState.read(nowMs),
    // The translator's pause listener (#1759): registered, never told here.
    onPauseChange: () => () => undefined,
    getPauseState: () => ({ paused: false, sinceMs: null, lastTick: null, lastAdvanceAt: null }),
    getSessionInfoHealth: () => ({ repairedKeys: [], failed: null, legacyMode: false }),
  } as unknown as MockController;

  controller.__tick = (telemetry) => {
    replayState.step(telemetry, controller.sessionInfo, Date.now());

    for (const cb of [...subscribers.values()]) cb(telemetry, true);
  };
  controller.__disconnect = () => {
    // As the real controller does: the replay state is reset before the
    // subscribers hear of the disconnect.
    replayState.reset();

    for (const cb of [...subscribers.values()]) cb(null, false);
  };

  return controller;
}

/** The zone's start as two cars taught it in an earlier session. */
function learnedSection(): PitLaneSection {
  const at = new Date("2026-12-20T12:00:00Z");
  let record: ReturnType<typeof foldSample>["record"];

  for (const key of ["a", "b"]) {
    const sample = { pct: ZONE_PCT, estTime: 90, carClassId: 20, key, at: at.getTime() };

    record = foldSample(record, sample, at.toISOString(), 3780).record;
  }

  return { version: PIT_LANE_SECTION_VERSION, trackLength: TRACK_LENGTH, landmarks: { approachStart: record } };
}

describe("the pass that ran wide at Paul Ricard (issue #2066)", () => {
  let controller: MockController;
  let called: number[];
  let seconds: number;

  beforeEach(() => {
    vi.useFakeTimers();
    initializeEventBus(createMockLogger());
    controller = createMockController();
    initializeSimEventsIracing(getEventBus(), controller, createMockLogger(), {
      onStepError: "rethrow",
      loadPitLaneLandmarks: () => learnedSection(),
    });
    called = [];
    seconds = 0;
    getEventBus().subscribe("pitLane.approaching", () => called.push(Math.round(seconds * 100) / 100));
  });

  afterEach(() => {
    _resetSimEventsIracing();
    _resetEventBus();
    vi.useRealTimers();
  });

  /** Drive `rows`, as lap `asLap` and `laterS` after they were recorded. */
  function drive(rows: readonly Row[], { asLap = 0, laterS = 0 } = {}, more: Partial<TelemetryData> = {}): void {
    for (const [time, recordedLap, pct, mps, surface, ahead, incidents] of rows) {
      const lap = asLap === 0 ? recordedLap : asLap;
      const at = time + laterS;

      if (seconds > 0) vi.advanceTimersByTime(Math.max(0, at - seconds) * 1000);

      seconds = at;
      controller.__tick({
        SessionTime: at,
        SessionNum: 1,
        SessionState: SessionState.Racing,
        SessionFlags: GREEN,
        OnPitRoad: false,
        PlayerCarInPitStall: false,
        IsOnTrack: true,
        IsReplayPlaying: false,
        PlayerTrackSurface: surface,
        PlayerCarMyIncidentCount: incidents,
        CarLeftRight: CarLeftRight.Off,
        CarDistAhead: ahead,
        Speed: mps,
        Lap: lap,
        LapCompleted: lap - 1,
        LapDistPct: pct,
        CarIdxLapCompleted: [lap - 1],
        CarIdxLap: [lap],
        CarIdxLapDistPct: [pct],
        CarIdxTrackSurface: [surface],
        CarIdxOnPitRoad: [more.OnPitRoad === true],
        CarIdxClass: [20],
        CarIdxEstTime: [pct * 105],
        ...more,
      } as TelemetryData);
    }
  }

  const ENTERED_AT = 459.97;

  it("is the pass the fixture holds: a second in the zone on lap 1, and no other lap in it", () => {
    const inZone = ROWS.filter((row) => row[4] === TrkLoc.AproachingPits);

    expect(new Set(inZone.map((row) => row[1]))).toEqual(new Set([1]));
    expect(inZone[0]?.[0]).toBe(ENTERED_AT);
  });

  it("says nothing on lap 1, nor on the laps after", () => {
    drive(ROWS);

    expect(called).toEqual([]);
  });

  it("does not settle the track on lap 1: the next arrival is called at the edge", () => {
    drive([...lapRows(1), ...lapRows(2)]);
    drive(lapRows(1), { asLap: 3, laterS: 220 });

    expect(called).toEqual([ENTERED_AT + 220]);
  });

  it("is called on a later lap, and does not settle the track once the usual speed is known", () => {
    drive(ROWS);
    drive(lapRows(1), { asLap: 6, laterS: 500 });
    expect(called).toEqual([ENTERED_AT + 500]);

    drive(lapRows(1), { asLap: 7, laterS: 600 });
    expect(called).toEqual([ENTERED_AT + 500, ENTERED_AT + 600]);
  });

  it("control: while the usual speed is unknown it does settle the track", () => {
    drive([...lapRows(1), ...lapRows(2)]);
    drive(lapRows(1), { asLap: 3, laterS: 220 });
    drive(lapRows(1), { asLap: 4, laterS: 320 });

    expect(called).toEqual([ENTERED_AT + 220]);
  });

  it("a stop at the end of lap 1 is called at the pit-road line", () => {
    const untilTheZone = lapRows(1).filter((row) => row[0] < ENTERED_AT + 0.5);
    const last = untilTheZone.at(-1)!;

    drive(untilTheZone);
    expect(called).toEqual([]);

    const line: Row = [last[0] + 0.1, 1, last[2] + 0.0005, last[3], TrkLoc.AproachingPits, last[5], last[6]];

    drive([line], {}, { OnPitRoad: true });
    expect(called).toEqual([Math.round(line[0] * 100) / 100]);
  });
});
