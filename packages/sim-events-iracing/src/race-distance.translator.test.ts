/**
 * The race distance events through the translator (issue #1974): which limit
 * ends the race (`raceBindingLimit`), and the diff's wiring in `handleTick`.
 */
import { _resetEventBus, getEventBus, initializeEventBus, type SimEventName } from "@iracedeck/event-bus";
import {
  IRSDK_UNLIMITED_LAPS,
  IRSDK_UNLIMITED_TIME,
  ReplayStateTracker,
  type SDKController,
  SessionState,
  type TelemetryCallback,
  type TelemetryData,
  TrkLoc,
} from "@iracedeck/iracing-sdk";
import { silentLogger } from "@iracedeck/logger";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { _resetSimEventsIracing, initializeSimEventsIracing, raceBindingLimit } from "./translator.js";

// car1 leads, car0 (the player) is second.
const ORDER = [2, 1];

/** A race tick with the leader (car1) on a 90 s lap, a quarter of the way round. */
function raceTick(overrides: Partial<TelemetryData>): TelemetryData {
  return {
    SessionNum: 0,
    SessionState: SessionState.Racing,
    SessionFlags: 0,
    IsOnTrack: true,
    OnPitRoad: false,
    PlayerTrackSurface: TrkLoc.OnTrack,
    CarIdxTrackSurface: [TrkLoc.OnTrack, TrkLoc.OnTrack],
    CarIdxClass: [0, 0],
    CarIdxLastLapTime: [91, 90],
    CarIdxLapCompleted: [5, 5],
    CarIdxLapDistPct: [0.1, 0.25],
    Lap: 6,
    LapCompleted: 5,
    LapDistPct: 0.1,
    ...overrides,
  } as TelemetryData;
}

describe("raceBindingLimit", () => {
  const verdict = (lapsLeft: number, clock: number, overrides: Partial<TelemetryData> = {}) =>
    raceBindingLimit(raceTick({ SessionLapsRemainEx: lapsLeft, SessionTimeRemain: clock, ...overrides }), ORDER);
  const noLapTimes = { CarIdxLastLapTime: [-1, -1], CarIdxBestLapTime: [-1, -1] };

  it("is the only limit a race has, with or without a leader's lap time", () => {
    for (const overrides of [{}, noLapTimes]) {
      expect(verdict(20, IRSDK_UNLIMITED_TIME, overrides)).toBe("laps");
      expect(verdict(IRSDK_UNLIMITED_LAPS, 1800, overrides)).toBe("time");
      expect(verdict(IRSDK_UNLIMITED_LAPS, IRSDK_UNLIMITED_TIME, overrides)).toBe("none");
    }
  });

  it("is laps in the 2026-08-08 race: 10 laps, with a clock of 85,464 s", () => {
    expect(verdict(10, 85464)).toBe("laps");
  });

  it("cannot be told in a race with both before the leader's first racing lap time is in", () => {
    // Lap one, the parade lap as the last; the line just crossed, that time still standing; then settled.
    const parade = { CarIdxLastLapTime: [150, 150] };
    const settled = { CarIdxLapCompleted: [1, 1] };

    expect(verdict(26, 2700, { ...parade, CarIdxLapCompleted: [0, 0] })).toBeNull();
    expect(verdict(25, 2640, { ...parade, ...settled, CarIdxLapDistPct: [0, 0.01] })).toBeNull();
    expect(verdict(25, 2640, { ...settled, CarIdxLapDistPct: [0, 0.1] })).toBe("laps");
    expect(verdict(10, 85464, noLapTimes)).toBeNull();
  });

  it("is not moved to the clock by the leader's caution or pit lap", () => {
    expect(verdict(10, 1100, { CarIdxLastLapTime: [150, 150], CarIdxBestLapTime: [90, 90] })).toBe("laps");
  });

  it("is the one that ends the race sooner when both can", () => {
    expect(verdict(100, 1200)).toBe("time");
    expect(verdict(5, 1200)).toBe("laps");
  });
});

describe("the race distance events on the bus", () => {
  let events: Array<{ event: string; data: unknown }>;
  let send: (overrides: Partial<TelemetryData>) => void;

  let failReads: boolean;

  function start(sessionType: string): void {
    failReads = false;
    const sessionInfo = {
      SessionInfo: { Sessions: [{ SessionNum: 0, SessionType: sessionType }] },
      DriverInfo: { DriverCarIdx: 0 },
    };
    const subscribers: TelemetryCallback[] = [];
    const replayState = new ReplayStateTracker();
    // Stepped by hand, past the tracker's debounce, so a replay view is one at once.
    let nowMs = 0;
    const controller = {
      subscribe: (_id: string, cb: TelemetryCallback) => subscribers.push(cb),
      unsubscribe: () => undefined,
      getSessionInfo: () => (failReads ? null : sessionInfo),
      getReplayState: () => replayState.read(nowMs),
      onPauseChange: () => () => undefined,
      getPauseState: () => ({ paused: false, sinceMs: null, lastTick: null, lastAdvanceAt: null }),
      getSessionInfoHealth: () => ({ repairedKeys: [], failed: null, legacyMode: false }),
    } as unknown as SDKController;

    events = [];
    initializeEventBus(silentLogger);

    const names: SimEventName[] = [
      "race.lapsRemaining.crossed",
      "race.timeRemaining.crossed",
      "race.halfway.crossed",
      "flag.white-leader.raised",
    ];

    for (const name of names) getEventBus().subscribe(name, ({ event, data }) => void events.push({ event, data }));

    initializeSimEventsIracing(getEventBus(), controller, silentLogger, { onStepError: "rethrow" });
    send = (overrides) => {
      nowMs += 1000;
      const telemetry = raceTick(overrides);
      replayState.step(telemetry, sessionInfo, nowMs);

      for (const cb of subscribers) cb(telemetry, true);
    };
  }

  beforeEach(() => start("Race"));

  afterEach(() => {
    _resetSimEventsIracing();
    _resetEventBus();
  });

  const lapsLeft = (left: number, overrides: Partial<TelemetryData> = {}) =>
    send({
      SessionLapsRemainEx: left,
      SessionLapsTotal: 10,
      SessionTimeRemain: 85464 - (10 - left) * 90,
      SessionTimeTotal: 86400,
      CarIdxLapCompleted: [10 - left, 10 - left],
      ...overrides,
    });

  it("calls the 10-lap race in laps to the end, the last lap by the leader's white flag alone", () => {
    for (let left = 10; left >= 1; left--) lapsLeft(left);

    expect(events).toEqual([
      { event: "race.halfway.crossed", data: { unit: "laps", remaining: 5 } },
      { event: "race.lapsRemaining.crossed", data: { count: 5, atHalfway: true } },
      { event: "race.lapsRemaining.crossed", data: { count: 3, atHalfway: false } },
      { event: "race.lapsRemaining.crossed", data: { count: 2, atHalfway: false } },
      { event: "flag.white-leader.raised", data: {} },
    ]);
  });

  it("calls a timed race in minutes, from the first lap on", () => {
    const clock = (left: number) =>
      send({
        SessionLapsRemainEx: IRSDK_UNLIMITED_LAPS,
        SessionTimeRemain: left,
        SessionTimeTotal: 1230,
        CarIdxLastLapTime: [-1, -1],
        CarIdxLapCompleted: [0, 0],
      });

    clock(-1);
    clock(1230);
    clock(1199);

    expect(events).toEqual([{ event: "race.timeRemaining.crossed", data: { minutes: 20, atHalfway: false } }]);
  });

  it("neither calls late nor repeats a mark after a replay view", () => {
    const replay = { IsReplayPlaying: true, IsOnTrack: false };

    lapsLeft(7);
    lapsLeft(5);
    expect(events).toHaveLength(2);

    events.length = 0;
    lapsLeft(5, replay);
    lapsLeft(5);
    lapsLeft(5, replay);
    lapsLeft(2, replay);
    lapsLeft(2);
    expect(events).toEqual([]);
  });

  it("calls a mark reached on a tick whose session info could not be read, one tick later", () => {
    lapsLeft(4);
    failReads = true;
    lapsLeft(3);
    expect(events).toEqual([]);

    failReads = false;
    lapsLeft(3);
    expect(events).toEqual([{ event: "race.lapsRemaining.crossed", data: { count: 3, atHalfway: false } }]);
  });

  it("says nothing in practice", () => {
    _resetSimEventsIracing();
    _resetEventBus();
    start("Practice");

    for (let left = 10; left >= 1; left--) lapsLeft(left);

    expect(events).toEqual([]);
  });
});
