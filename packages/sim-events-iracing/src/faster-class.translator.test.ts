/**
 * The faster-class calls through the real tick (issue #1119): the detection
 * reads the measurement of the same tick, in a race and in practice, and stays
 * quiet under a full-course caution, in the lap after it, over a replay glance
 * and from the player's own finish.
 */
import { _resetEventBus, getEventBus, initializeEventBus, type TrafficFasterClassClosing } from "@iracedeck/event-bus";
import {
  CarLeftRight,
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

import { _resetSimEventsIracing, initializeSimEventsIracing, type SimEventsIracingOptions } from "./translator.js";

/** The player's class laps in 100 s, the faster one in 80 s: a second gained in four driven. */
const SLOW = 1 / 100;
const FAST = 1 / 80;

function start(sessionType: string, options: Partial<SimEventsIracingOptions> = {}) {
  const subscribers = new Map<string, TelemetryCallback>();
  const sessionInfo = {
    SessionInfo: { Sessions: [{ SessionNum: 0, SessionType: sessionType }] },
    WeekendInfo: { TrackLength: "5.00 km" },
    DriverInfo: {
      DriverCarIdx: 0,
      Drivers: [0, 1, 2].map((CarIdx) => ({
        CarIdx,
        UserID: 10 + CarIdx,
        CarClassID: CarIdx === 1 ? 7 : 8,
        CarClassEstLapTime: CarIdx === 1 ? 80 : 100,
      })),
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
  const calls: TrafficFasterClassClosing[] = [];

  initializeSimEventsIracing(getEventBus(), controller, silentLogger, { onStepError: "rethrow", ...options });
  getEventBus().subscribe("traffic.fasterClassClosing", (e) => calls.push(e.data));

  /**
   * Ticks from `from` to `to`. By default the faster car starts 25 s of the
   * player's pace behind and catches them; `positions` gives each car's own
   * distance in laps instead.
   */
  function drive(
    from: number,
    to: number,
    extra: Partial<TelemetryData> = {},
    positions: (t: number) => number[] = (t) => [0.5 + SLOW * t, 0.25 + FAST * t, 0.47 + SLOW * t],
  ): void {
    for (let t = from; t < to; t += 0.25) {
      vi.advanceTimersByTime(250);

      const pos = positions(t);
      const telemetry = {
        SessionTime: t,
        SessionNum: 0,
        SessionState: SessionState.Racing,
        SessionFlags: 0,
        SessionLapsRemainEx: 20,
        SessionTimeRemain: 1800,
        IsOnTrack: true,
        OnPitRoad: false,
        PlayerCarInPitStall: false,
        PlayerTrackSurface: TrkLoc.OnTrack,
        Speed: 50,
        CarLeftRight: CarLeftRight.Off,
        Lap: 6,
        LapCompleted: 5,
        LapDistPct: pos[0]! % 1,
        CarIdxLapCompleted: pos.map((p) => 5 + Math.floor(p)),
        CarIdxLapDistPct: pos.map((p) => p % 1),
        CarIdxTrackSurface: pos.map(() => TrkLoc.OnTrack),
        CarIdxOnPitRoad: pos.map(() => false),
        CarIdxClass: [8, 7, 8],
        CarIdxLastLapTime: [100, 80, 100],
        ...extra,
      } as TelemetryData;

      replayState.step(telemetry, sessionInfo as never, Date.now());

      for (const cb of [...subscribers.values()]) cb(telemetry, true);
    }
  }

  return { drive, calls };
}

describe("traffic.fasterClassClosing through handleTick (issue #1119)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    initializeEventBus(silentLogger);
  });

  afterEach(() => {
    _resetSimEventsIracing();
    _resetEventBus();
    vi.useRealTimers();
  });

  it.each(["Race", "Practice"])(
    "calls the faster car from twenty seconds away until it is there in a %s",
    (sessionType) => {
      const { drive, calls } = start(sessionType);

      drive(0, 100);
      expect(calls).toMatchObject([
        { carIdx: 1, call: "first", carsBetween: 1, followers: [], firstCallId: 1 },
        { carIdx: 1, call: "update", carsBetween: 0, followers: [], firstCallId: 1 },
        { carIdx: 1, call: "last", carsBetween: 0, followers: [], firstCallId: 1 },
      ]);
      // Alongside at 100 s: the first call at 80, 5 s behind and with the third car in between.
      expect(calls[0]!.arrivalSeconds).toBeCloseTo(20, 0);
      // About six, a moment later: it must stay due for a fifth of a second.
      expect(calls[2]!.arrivalSeconds).toBeGreaterThan(5);
      expect(calls[2]!.arrivalSeconds).toBeLessThanOrEqual(6);
    },
  );

  it("calls at the wired window", () => {
    const { drive, calls } = start("Race", { getFasterClassNoticeSeconds: () => 25 });

    drive(0, 72);
    expect(calls).toMatchObject([{ carIdx: 1, call: "first" }]);
    expect(calls[0]!.arrivalSeconds).toBeCloseTo(30, 0);
  });

  it("does not call a car again after a replay glance", () => {
    const { drive, calls } = start("Race");

    drive(0, 85);
    expect(calls).toHaveLength(1);
    drive(85, 87, { IsReplayPlaying: true, IsOnTrack: false });
    drive(87, 93);
    expect(calls).toHaveLength(1);
  });

  it("is silent under a full-course caution", () => {
    const { drive, calls } = start("Race");

    drive(0, 40);
    drive(40, 110, { SessionFlags: Flags.Caution });
    expect(calls).toEqual([]);
  });

  it("does not call a car that only follows the player up to speed at a restart", () => {
    const { drive, calls } = start("Race");
    const GREEN = 60;
    // Pace speed is a 250 s lap. From the green the whole field speeds up to a
    // 100 s lap in 20 s: a car 0.08 laps back all along is 20 s behind, then 8.
    const distance = (t: number): number => {
      const since = Math.max(0, t - GREEN);
      const speedingUp = Math.min(since, 20);

      return t / 250 + (0.006 * speedingUp ** 2) / 40 + 0.006 * (since - speedingUp);
    };
    const field = (t: number): number[] => [0.5, 0.42, 0.45].map((grid) => grid + distance(t));

    drive(0, GREEN, { SessionFlags: Flags.Caution }, field);
    drive(GREEN, GREEN + 60, {}, field);
    expect(calls).toEqual([]);
  });

  it("goes on calling between the leader's finish and the player's own", () => {
    const { drive, calls } = start("Race");

    drive(0, 40);
    drive(40, 85, { SessionState: SessionState.Checkered });
    expect(calls).toMatchObject([{ carIdx: 1, call: "first" }]);
  });

  it("is silent once the player has finished", () => {
    const { drive, calls } = start("Race");
    const flag = { SessionState: SessionState.Checkered, SessionFlags: Flags.Checkered };
    const finished = { ...flag, Lap: 7, LapCompleted: 6, LapLastLapTime: 100, PlayerCarPosition: 3 };

    drive(0, 40);
    drive(40, 50, { ...flag, LapLastLapTime: 101 });
    drive(50, 110, finished);
    expect(calls).toEqual([]);
  });

  it("is silent in the cool-down", () => {
    const { drive, calls } = start("Race");

    drive(0, 40);
    drive(40, 110, { SessionState: SessionState.CoolDown });
    expect(calls).toEqual([]);
  });
});
