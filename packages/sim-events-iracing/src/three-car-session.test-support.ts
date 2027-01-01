/**
 * A three-car session through the real tick, for the calls about a car
 * arriving (issues #1119, #1199): the player in car 0, a car of a faster class
 * coming up behind in car 1 and one of the player's own class in car 2.
 */
import { getEventBus, type SimEventMap } from "@iracedeck/event-bus";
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
import { vi } from "vitest";

import { initializeSimEventsIracing, type SimEventsIracingOptions } from "./translator.js";

/** The player's class laps in 100 s, the faster one in 80 s: a second gained in four driven. */
const SLOW = 1 / 100;
const FAST = 1 / 80;

/** Starts the translator in such a session and collects `event`. Fake timers and an event bus must be up. */
export function startThreeCarSession<E extends keyof SimEventMap>(
  event: E,
  sessionType: string,
  options: Partial<SimEventsIracingOptions> = {},
  driverFields: Record<string, unknown> = {},
) {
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
        ...driverFields,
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
  const calls: SimEventMap[E]["data"][] = [];

  initializeSimEventsIracing(getEventBus(), controller, silentLogger, { onStepError: "rethrow", ...options });
  getEventBus().subscribe(event, (e) => calls.push((e as SimEventMap[E]).data));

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
