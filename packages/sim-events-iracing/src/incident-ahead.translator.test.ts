/**
 * The stopped cars ahead through the real tick (issue #1978): the speeds come
 * from the approaching-traffic step, the caution from the caution step and the
 * place from the track's corner data, and an incident outlives a replay glance.
 */
import { _resetEventBus, getEventBus, type IncidentAhead, initializeEventBus } from "@iracedeck/event-bus";
import {
  Flags,
  ReplayStateTracker,
  type SDKController,
  SessionState,
  type TelemetryCallback,
  type TelemetryData,
  TrkLoc,
} from "@iracedeck/iracing-sdk";
import { silentLogger } from "@iracedeck/logger";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { _resetSimEventsIracing, initializeSimEventsIracing } from "./translator.js";

const TRACK_M = 6210;
const DT = 0.25;

type Harness = {
  published: IncidentAhead[];
  /** Runs the sim between two times, in seconds. */
  drive: (from: number, to: number, extra?: Partial<TelemetryData>) => void;
};

/** The player at 30 m/s, 900 m or so before Bathurst's Hell Corner, where car 1 stands. */
function start(sessionType = "Race"): Harness {
  const subscribers = new Map<string, TelemetryCallback>();
  const sessionInfo = {
    SessionInfo: { Sessions: [{ SessionNum: 0, SessionType: sessionType }] },
    WeekendInfo: { TrackID: 1, TrackName: "bathurst", TrackLength: `${TRACK_M / 1000} km` },
    DriverInfo: {
      DriverCarIdx: 0,
      Drivers: [0, 1].map((CarIdx) => ({ CarIdx, UserID: 10 + CarIdx, CarClassID: 8, CarClassEstLapTime: 130 })),
    },
  };
  const replayState = new ReplayStateTracker();
  const controller = {
    subscribe: (id: string, cb: TelemetryCallback) => {
      subscribers.set(id, cb);
      cb(null, false);
    },
    unsubscribe: (id: string) => subscribers.delete(id),
    getSessionInfo: () => sessionInfo,
    getReplayState: (nowMs: number = Date.now()) => replayState.read(nowMs),
    onPauseChange: () => () => undefined,
    getPauseState: () => ({ paused: false, sinceMs: null, lastTick: null, lastAdvanceAt: null }),
  } as unknown as SDKController;
  const published: IncidentAhead[] = [];

  initializeSimEventsIracing(getEventBus(), controller, silentLogger, { onStepError: "rethrow" });
  getEventBus().subscribe("incidentAhead.raised", ({ data }) => published.push(data));

  return {
    published,
    drive: (from, to, extra = {}) => {
      for (let t = from; t < to; t += DT) {
        const pos = [5.9 + (30 * t) / TRACK_M, 6.05];
        const telemetry = {
          SessionTime: 1000 + t,
          SessionNum: 0,
          SessionState: SessionState.Racing,
          SessionFlags: 0,
          SessionLapsRemainEx: 20,
          SessionTimeRemain: 1800,
          IsOnTrack: true,
          OnPitRoad: false,
          PlayerCarInPitStall: false,
          PlayerCarIdx: 0,
          PlayerTrackSurface: TrkLoc.OnTrack,
          Speed: 30,
          Lap: Math.floor(pos[0]!) + 1,
          LapCompleted: Math.floor(pos[0]!),
          LapDistPct: pos[0]! % 1,
          CarIdxLapCompleted: pos.map(Math.floor),
          CarIdxLapDistPct: pos.map((p) => p % 1),
          CarIdxTrackSurface: [TrkLoc.OnTrack, TrkLoc.OffTrack],
          CarIdxOnPitRoad: [false, false],
          CarIdxClass: [8, 8],
          CarIdxLastLapTime: [130, 130],
          CarIdxEstTime: [0, 0],
          ...extra,
        } as TelemetryData;

        vi.advanceTimersByTime(DT * 1000);
        replayState.step(telemetry, sessionInfo, Date.now());

        for (const cb of [...subscribers.values()]) cb(telemetry, true);
      }
    },
  };
}

describe("incidentAhead.raised through handleTick (issue #1978)", () => {
  beforeEach(() => {
    // The replay state is debounced on the clock.
    vi.useFakeTimers();
    initializeEventBus(silentLogger);
  });

  afterEach(() => {
    _resetSimEventsIracing();
    _resetEventBus();
    vi.useRealTimers();
  });

  it.each(["Race", "Practice", "Open Qualify"])("is published once in a %s, with the corner's name", (sessionType) => {
    const { drive, published } = start(sessionType);

    drive(0, 16);

    expect(published).toEqual([
      {
        carIdx: 1,
        carCount: 1,
        distanceMeters: expect.any(Number),
        cornersAhead: 2,
        corner: { name: "Hell Corner", slug: "hell-corner", startPct: expect.any(Number) },
        trigger: "entered-range",
      },
    ]);
  });

  it.each(["Lone Qualify", "Lone Practice"])("is not published in a %s", (sessionType) => {
    const { drive, published } = start(sessionType);

    drive(0, 16);

    expect(published).toEqual([]);
  });

  it("is not published under a full-course caution", () => {
    const { drive, published } = start();

    drive(0, 16, { SessionFlags: Flags.Caution | Flags.CautionWaving });

    expect(published).toEqual([]);
  });

  it("is not published in a replay, nor a second time after a replay glance", () => {
    const { drive, published } = start();

    drive(0, 4, { IsReplayPlaying: true, IsOnTrack: false });
    expect(published).toEqual([]);

    drive(4, 12);
    expect(published).toHaveLength(1);

    drive(12, 14, { IsReplayPlaying: true, IsOnTrack: false });
    drive(14, 24);
    expect(published).toHaveLength(1);
  });
});
