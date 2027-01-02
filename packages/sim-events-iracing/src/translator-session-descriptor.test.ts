/**
 * The translator's session read-outs for usage data (issue #1814):
 * `getSessionDescriptor()` wraps `resolveSessionDescriptor` over the latest
 * tick and the controller's session info, memoised on both, and
 * `isPlayerOnTrack()` says whether the player is driving their own car now.
 * Every test runs the `"rethrow"` step policy, so a diff the fixtures make
 * throw fails the suite.
 */
import { _resetEventBus, getEventBus, initializeEventBus } from "@iracedeck/event-bus";
import {
  CarLeftRight,
  REPLAY_EXIT_GRACE_MS,
  ReplayStateTracker,
  type SDKController,
  type TelemetryCallback,
  type TelemetryData,
  TrkLoc,
} from "@iracedeck/iracing-sdk";
import type { ILogger } from "@iracedeck/logger";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resolveSessionDescriptor } from "./session-descriptor.js";
import {
  _resetSimEventsIracing,
  getSessionDescriptor,
  getSessionKind,
  initializeSimEventsIracing,
  isPlayerOnTrack,
} from "./translator.js";

function createMockLogger(): ILogger {
  return {
    trace: vi.fn(),
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    withLevel: vi.fn(),
    createScope: vi.fn(),
  } as unknown as ILogger;
}

/** A committed session-descriptor fixture's session info (see `__fixtures__/session-descriptor/README.md`). */
function fixtureSessionInfo(name: string): Record<string, unknown> {
  const url = new URL(`./__fixtures__/session-descriptor/${name}.json`, import.meta.url);

  return (JSON.parse(readFileSync(url, "utf-8")) as { sessionInfo: Record<string, unknown> }).sessionInfo;
}

type MockController = SDKController & {
  __tick: (telemetry: TelemetryData | null, isConnected?: boolean) => void;
  /** Hand the subscribers a different session-info object from the next read on. */
  __setSessionInfo: (sessionInfo: Record<string, unknown>) => void;
};

/**
 * A controller that, like the real one, calls a new subscriber back at once
 * with the offline `(null, false)` state, notifies its subscribers in
 * subscription order and steps the replay state before each tick.
 */
function createMockController(initial: Record<string, unknown>): MockController {
  const subscribers = new Map<string, TelemetryCallback>();
  let sessionInfo = initial;
  const replayState = new ReplayStateTracker();

  const controller = {
    subscribe: (id: string, cb: TelemetryCallback) => {
      subscribers.set(id, cb);
      cb(null, false);
    },
    unsubscribe: (id: string) => {
      subscribers.delete(id);
    },
    getSessionInfo: () => sessionInfo,
    getReplayState: (nowMs: number = Date.now()) => replayState.read(nowMs),
    // The translator's pause listener (#1759): registered, never told here.
    onPauseChange: () => () => undefined,
    getPauseState: () => ({ paused: false, sinceMs: null, lastTick: null, lastAdvanceAt: null }),
    getSessionInfoHealth: () => ({ repairedKeys: [], failed: null, legacyMode: false }),
    noteReplayLeftForLive: (nowMs: number = Date.now()) => replayState.noteLeftForLive(nowMs),
  } as unknown as MockController;

  controller.__tick = (telemetry, isConnected = true) => {
    if (telemetry) {
      replayState.step(telemetry, sessionInfo, Date.now());
    } else {
      replayState.reset();
    }

    for (const cb of [...subscribers.values()]) cb(telemetry, isConnected);
  };
  controller.__setSessionInfo = (next) => {
    sessionInfo = next;
  };

  return controller;
}

function telemetry(overrides: Partial<TelemetryData> = {}): TelemetryData {
  return {
    OnPitRoad: false,
    PlayerCarInPitStall: false,
    IsOnTrack: true,
    IsReplayPlaying: false,
    PlayerTrackSurface: TrkLoc.OnTrack,
    PlayerTrackSurfaceMaterial: 0,
    PlayerCarMyIncidentCount: 0,
    PlayerIncidents: 0,
    SessionFlags: 0,
    SessionNum: 2,
    PitSvFlags: 0,
    PitSvTireCompound: 0,
    PlayerTireCompound: 0,
    EngineWarnings: 0,
    Speed: 0,
    CarLeftRight: CarLeftRight.Off,
    DRS_Status: 0,
    P2P_Status: false,
    RPM: 0,
    Lap: 0,
    LapDistPct: 0,
    FuelLevel: 10,
    ...overrides,
  } as TelemetryData;
}

function start(sessionInfo: Record<string, unknown>): MockController {
  const controller = createMockController(sessionInfo);
  initializeSimEventsIracing(getEventBus(), controller, createMockLogger(), { onStepError: "rethrow" });

  return controller;
}

describe("getSessionDescriptor and isPlayerOnTrack (#1814)", () => {
  beforeEach(() => {
    initializeEventBus(createMockLogger());
  });

  afterEach(() => {
    _resetSimEventsIracing();
    _resetEventBus();
  });

  it("answers null with no translator", () => {
    expect(getSessionDescriptor()).toBeNull();
    expect(isPlayerOnTrack()).toBeNull();
  });

  it("answers null before the first tick", () => {
    start(fixtureSessionInfo("offline-ai-race"));

    expect(getSessionDescriptor()).toBeNull();
    expect(isPlayerOnTrack()).toBeNull();
  });

  it("describes the session the latest tick is in, with the kind getSessionKind answers", () => {
    const sessionInfo = fixtureSessionInfo("hosted-ai");
    const controller = start(sessionInfo);
    const tick = telemetry({ SessionNum: 1 });

    controller.__tick(tick);

    expect(getSessionDescriptor()).toEqual(resolveSessionDescriptor(sessionInfo, tick));
    expect(getSessionDescriptor()).toMatchObject({ kind: "race", eventType: "hosted", scheduledSeconds: 3300 });
    expect(getSessionDescriptor()?.kind).toBe(getSessionKind());
  });

  it("hands back the same object while the session info and the session number are unchanged", () => {
    const controller = start(fixtureSessionInfo("offline-ai-race"));

    controller.__tick(telemetry({ SessionNum: 2 }));
    const first = getSessionDescriptor();
    controller.__tick(telemetry({ SessionNum: 2, Lap: 1 }));

    expect(getSessionDescriptor()).toBe(first);
  });

  it("describes again when the session number changes", () => {
    const controller = start(fixtureSessionInfo("offline-ai-race"));

    controller.__tick(telemetry({ SessionNum: 1 }));
    const qualifying = getSessionDescriptor();
    controller.__tick(telemetry({ SessionNum: 2 }));

    expect(qualifying?.kind).toBe("qualifying");
    expect(getSessionDescriptor()?.kind).toBe("race");
  });

  it("describes again when the session info changes", () => {
    const controller = start(fixtureSessionInfo("offline-ai-race"));

    controller.__tick(telemetry({ SessionNum: 2 }));
    expect(getSessionDescriptor()?.eventType).toBe("ai");

    controller.__setSessionInfo(fixtureSessionInfo("league"));
    controller.__tick(telemetry({ SessionNum: 2 }));

    expect(getSessionDescriptor()?.eventType).toBe("league");
  });

  it("answers null again after a disconnect", () => {
    const controller = start(fixtureSessionInfo("offline-ai-race"));

    controller.__tick(telemetry());
    controller.__tick(null, false);

    expect(getSessionDescriptor()).toBeNull();
    expect(isPlayerOnTrack()).toBeNull();
  });

  describe("on track, on the translator's clock", () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(1_000_000);
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it("says the player is on track only while live in the car", () => {
      const controller = start(fixtureSessionInfo("offline-ai-race"));
      const seen: Array<boolean | null> = [];

      for (const tick of [
        telemetry({ IsOnTrack: true }),
        telemetry({ IsOnTrack: false, PlayerTrackSurface: TrkLoc.NotInWorld }),
        telemetry({ IsOnTrack: true, IsReplayPlaying: true }),
      ]) {
        controller.__tick(tick);
        seen.push(isPlayerOnTrack());
      }

      // Past the replay's exit grace, the car is live again.
      vi.advanceTimersByTime(REPLAY_EXIT_GRACE_MS + 100);
      controller.__tick(telemetry({ IsOnTrack: true }));
      seen.push(isPlayerOnTrack());

      expect(seen).toEqual([true, false, false, true]);
    });

    it("stays off track through the IsReplayPlaying blip after a replay seek, as the translator's own gate does", () => {
      const controller = start(fixtureSessionInfo("offline-ai-race"));

      controller.__tick(telemetry({ IsOnTrack: true, IsReplayPlaying: true }));
      expect(isPlayerOnTrack()).toBe(false);

      // A seek drops IsReplayPlaying for ~300 ms while IsOnTrack reads true.
      vi.advanceTimersByTime(16);
      controller.__tick(telemetry({ IsOnTrack: true, IsReplayPlaying: false }));
      expect(isPlayerOnTrack()).toBe(false);

      vi.advanceTimersByTime(300);
      controller.__tick(telemetry({ IsOnTrack: true, IsReplayPlaying: false }));
      expect(isPlayerOnTrack()).toBe(false);

      vi.advanceTimersByTime(16);
      controller.__tick(telemetry({ IsOnTrack: true, IsReplayPlaying: true }));
      expect(isPlayerOnTrack()).toBe(false);
    });
  });

  it("says the player is not on track in a saved replay, whatever IsOnTrack reads", () => {
    const controller = start(fixtureSessionInfo("replay"));

    controller.__tick(telemetry({ IsOnTrack: true, IsReplayPlaying: false }));

    expect(isPlayerOnTrack()).toBe(false);
    expect(getSessionDescriptor()?.kind).toBe("replay");
  });
});
