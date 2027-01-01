/**
 * The cars around the player through the real tick (issue #1981): in a race on
 * the race's traces, in practice on the track-order gaps' store, with approach
 * ids that outlive a replay glance and are never used twice.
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
import { silentLogger } from "@iracedeck/logger";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { _resetSimEventsIracing, getRoadCars, initializeSimEventsIracing } from "./translator.js";

/** A 90 s lap. */
const V = 1 / 90;

type Harness = { tick: (telemetry: TelemetryData | null) => void };

function start(sessionType: string): Harness {
  const subscribers = new Map<string, TelemetryCallback>();
  const sessionInfo = {
    SessionInfo: {
      Sessions: [
        { SessionNum: 0, SessionType: sessionType },
        { SessionNum: 1, SessionType: sessionType },
      ],
    },
    WeekendInfo: { TrackLength: "4.00 km" },
    DriverInfo: {
      DriverCarIdx: 0,
      Drivers: [0, 1, 2].map((CarIdx) => ({
        CarIdx,
        UserID: 10 + CarIdx,
        CarClassID: CarIdx === 2 ? 7 : 8,
        CarClassEstLapTime: CarIdx === 2 ? 80 : 90,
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
    getSessionInfoHealth: () => ({ repairedKeys: [], failed: null, legacyMode: false }),
  } as unknown as SDKController;

  initializeSimEventsIracing(getEventBus(), controller, silentLogger, { onStepError: "rethrow" });

  return {
    tick: (telemetry) => {
      if (telemetry) replayState.step(telemetry, sessionInfo, Date.now());
      else replayState.reset();

      for (const cb of [...subscribers.values()]) cb(telemetry, telemetry !== null);
    },
  };
}

/** The player (car 0) with car 1 0.05 lap ahead and car 2, a faster class, 0.08 lap behind, all at one pace. */
function telemetryAt(t: number, extra: Partial<TelemetryData> = {}): TelemetryData {
  const pos = [0.3 + V * t, 0.35 + V * t, 0.22 + V * t];

  return {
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
    Speed: 44,
    CarLeftRight: CarLeftRight.Off,
    Lap: 6,
    LapCompleted: 5,
    LapDistPct: pos[0]! % 1,
    CarIdxLapCompleted: pos.map((p) => 5 + Math.floor(p)),
    CarIdxLapDistPct: pos.map((p) => p % 1),
    CarIdxTrackSurface: pos.map(() => TrkLoc.OnTrack),
    CarIdxOnPitRoad: pos.map(() => false),
    CarIdxClass: [8, 8, 7],
    CarIdxLastLapTime: [90, 90, 90],
    ...extra,
  } as TelemetryData;
}

function drive(harness: Harness, from: number, to: number, extra?: Partial<TelemetryData>): void {
  for (let t = from; t <= to; t += 0.25) {
    vi.advanceTimersByTime(250);
    harness.tick(telemetryAt(t, extra));
  }
}

const approaches = (): (number | undefined)[] => [getRoadCars()?.ahead?.approachId, getRoadCars()?.behind?.approachId];

describe("getRoadCars through handleTick (issue #1981)", () => {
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

  it.each(["Race", "Practice"])("answers in a %s", (sessionType) => {
    drive(start(sessionType), 0, 20);

    const live = getRoadCars();

    expect(live?.ahead).toMatchObject({ carIdx: 1, gapSeconds: expect.closeTo(4.5, 3) });
    expect(live?.behind).toMatchObject({ carIdx: 2, gapSeconds: expect.closeTo(7.2, 3) });
    expect(live?.fasterBehind).toMatchObject([live!.behind!]);
  });

  it.each([
    ["the faster car", 2],
    ["the player", 0],
  ])("keeps a faster car's approach and gap in practice while %s clips the pit approach (#2079)", (_name, clipping) => {
    const harness = start("Practice");

    drive(harness, 0, 20);

    const before = getRoadCars()!.fasterBehind[0]!;

    expect(before).toMatchObject({ carIdx: 2, gapSeconds: expect.closeTo(7.2, 3) });

    for (let t = 20.25; t <= 26; t += 0.25) {
      const inZone = t < 22;
      const surfaces = [0, 1, 2].map((i) => (inZone && i === clipping ? TrkLoc.AproachingPits : TrkLoc.OnTrack));

      drive(harness, t, t, { CarIdxTrackSurface: surfaces, PlayerTrackSurface: surfaces[0] });
      expect(getRoadCars()?.fasterBehind).toMatchObject([
        { carIdx: 2, approachId: before.approachId, gapSeconds: expect.closeTo(7.2, 3) },
      ]);
    }
  });

  it("answers nothing in a Lone Qualify, before the translator starts and after a disconnect", () => {
    expect(getRoadCars()).toBeNull();

    const harness = start("Lone Qualify");

    drive(harness, 0, 20);
    expect(getRoadCars()).toBeNull();
    harness.tick(null);
    expect(getRoadCars()).toBeNull();
  });

  it("keeps the approaches over a replay glance, and starts new ones in a new session and after a reconnect", () => {
    const harness = start("Race");

    drive(harness, 0, 20);

    const first = approaches();

    expect(first.every((id) => id !== undefined)).toBe(true);
    drive(harness, 20.25, 22, { IsReplayPlaying: true, IsOnTrack: false });
    drive(harness, 22.25, 40);
    expect(approaches()).toEqual(first);

    drive(harness, 40.25, 60, { SessionNum: 1 });

    const second = approaches();

    harness.tick(null);
    drive(harness, 60.25, 80, { SessionNum: 1 });

    const used = [...first, ...second, ...approaches()];

    expect(used.every((id) => id !== undefined)).toBe(true);
    expect(new Set(used).size).toBe(used.length);
  });
});
