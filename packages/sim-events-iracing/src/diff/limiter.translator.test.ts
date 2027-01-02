/**
 * The "limiter off" reminder over a recorded race, through the real tick
 * (issue #1993): the stop where the driver heard nothing on the way out, and the
 * one before it with the limiter on. The rules are pinned in `limiter.test.ts`
 * and `race-model`'s `box-departure.test.ts`.
 */
import { _resetEventBus, getEventBus, initializeEventBus } from "@iracedeck/event-bus";
import {
  CarLeftRight,
  ReplayStateTracker,
  type SDKController,
  type TelemetryCallback,
  type TelemetryData,
} from "@iracedeck/iracing-sdk";
import { silentLogger } from "@iracedeck/logger";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { _resetSimEventsIracing, initializeSimEventsIracing } from "../translator.js";

type MockController = SDKController & { __tick: (telemetry: TelemetryData) => void };

function createMockController(): MockController {
  // Several subscribers, notified in subscription order as `SDKController`
  // does: the translator, then the replay recorder it starts (#1468).
  const subscribers = new Map<string, TelemetryCallback>();
  // The translator's replay guard reads the controller's debounced replay
  // state (#1324), stepped before each tick as the real controller does.
  const replayState = new ReplayStateTracker();

  const controller = {
    subscribe: (id: string, cb: TelemetryCallback) => {
      subscribers.set(id, cb);
      cb(null, false);
    },
    unsubscribe: (id: string) => {
      subscribers.delete(id);
    },
    getSessionInfo: () => null,
    getReplayState: (nowMs: number = Date.now()) => replayState.read(nowMs),
    // The translator's pause listener (#1759): registered, never told here.
    onPauseChange: () => () => undefined,
    getPauseState: () => ({ paused: false, sinceMs: null, lastTick: null, lastAdvanceAt: null }),
    getSessionInfoHealth: () => ({ repairedKeys: [], failed: null, legacyMode: false }),
    noteReplayLeftForLive: (nowMs: number = Date.now()) => replayState.noteLeftForLive(nowMs),
  } as unknown as MockController;

  controller.__tick = (telemetry) => {
    replayState.step(telemetry, null, Date.now());

    for (const cb of [...subscribers.values()]) cb(telemetry, true);
  };

  return controller;
}

type CaptureTick = Pick<
  TelemetryData,
  | "IsOnTrack"
  | "IsReplayPlaying"
  | "OnPitRoad"
  | "PlayerCarInPitStall"
  | "PlayerTrackSurface"
  | "EngineWarnings"
  | "Speed"
> & { t: number };

const CAPTURE = JSON.parse(
  readFileSync(new URL("./__fixtures__/pit-stops-limiter-20261223.json", import.meta.url), "utf-8"),
) as CaptureTick[];

/** The capture's fields on a tick the other diffs accept. */
function telemetry({ t, ...fields }: CaptureTick): TelemetryData {
  return {
    SessionTime: t,
    PlayerTrackSurfaceMaterial: 0,
    PitstopActive: false,
    PlayerCarMyIncidentCount: 0,
    PlayerIncidents: 0,
    SessionFlags: 0,
    SessionNum: 0,
    PitSvFlags: 0,
    PitSvTireCompound: 0,
    PlayerTireCompound: 0,
    CarLeftRight: CarLeftRight.Off,
    DRS_Status: 0,
    P2P_Status: false,
    RPM: 0,
    Lap: 0,
    LapDistPct: 0,
    FuelLevel: 10,
    ...fields,
  } as TelemetryData;
}

describe("limiter.missing over the two stops of 23 December (issue #1993)", () => {
  beforeEach(() => {
    initializeEventBus(silentLogger);
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    _resetSimEventsIracing();
    _resetEventBus();
  });

  /** The session times at which the reminder was raised. */
  function replay(ticks: CaptureTick[]): number[] {
    const controller = createMockController();
    const bus = getEventBus();
    const raisedAt: number[] = [];
    let t = 0;

    bus.subscribe("limiter.missing", () => raisedAt.push(t));
    vi.setSystemTime(0);
    initializeSimEventsIracing(bus, controller, silentLogger, { onStepError: "rethrow" });

    for (const tick of ticks) {
      t = tick.t;
      vi.setSystemTime(t * 1000);
      controller.__tick(telemetry(tick));
    }

    return raisedAt;
  }

  it("reminds on the way in, and again as the car gets going after the box, a replay watched there included", () => {
    expect(replay(CAPTURE.filter((tick) => tick.t > 550))).toEqual([552.07, 569.27]);
  });

  it("reminds a driver who pulls away within a second of closing the replay", () => {
    // The replay now runs until 567.85, so the car leaves its box (568.75)
    // before the replay state lets go (568.85).
    const ticks = CAPTURE.filter((tick) => tick.t > 550).map((tick) =>
      tick.t > 562.4 && tick.t < 568 ? { ...tick, IsOnTrack: false, IsReplayPlaying: true } : tick,
    );

    expect(replay(ticks)).toEqual([552.07, 569.27]);
  });

  it("stays silent through the stop driven with the limiter on", () => {
    expect(replay(CAPTURE.filter((tick) => tick.t < 550))).toEqual([]);
  });
});
