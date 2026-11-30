import type { ILogger } from "@iracedeck/logger";
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest";

import { CameraCommand, endFocusAtContextBoundaries } from "./commands/CameraCommand.js";
import { CameraFocusMode } from "./commands/constants.js";
import type { INativeSDK } from "./interfaces.js";
import type { IRacingSDK } from "./IRacingSDK.js";
import { SDKController, type SimPauseSource, TELEMETRY_INTERVAL_MS, TelemetryCallback } from "./SDKController.js";
import { REPLAY_EXIT_GRACE_MS, SIM_PAUSE_THRESHOLD_MS } from "./telemetry-features.js";
import { TelemetryData } from "./types.js";

// Create mock SDK factory
function createMockSDK(): IRacingSDK {
  return {
    connect: vi.fn().mockReturnValue(true),
    disconnect: vi.fn(),
    isConnected: vi.fn().mockReturnValue(true),
    getTelemetry: vi.fn().mockReturnValue({ Speed: 100, Gear: 3 }),
    getSessionInfo: vi.fn().mockReturnValue(null),
    getVar: vi.fn(),
    getVarNames: vi.fn().mockReturnValue([]),
    getVarHeader: vi.fn().mockReturnValue(null),
    broadcast: vi.fn(),
  } as unknown as IRacingSDK;
}

describe("SDKController", () => {
  let mockSdk: IRacingSDK;
  let controller: SDKController;

  beforeEach(() => {
    vi.useFakeTimers();
    mockSdk = createMockSDK();
    controller = new SDKController(mockSdk);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  describe("TELEMETRY_INTERVAL_MS", () => {
    it("polls at 100 Hz with enough headroom to absorb setInterval drift", () => {
      // Pinned literally so any future drift surfaces visibly. We poll at
      // 100 Hz (10 ms) — see the module-level docstring on
      // TELEMETRY_INTERVAL_MS for the rationale (issue #493 follow-up).
      expect(TELEMETRY_INTERVAL_MS).toBe(10);
      // Sanity: must be strictly faster than iRacing's 60 Hz write rate
      // (16.67 ms) for the dedupe approach to never miss a frame, with
      // enough headroom to absorb Windows scheduler jitter under load.
      expect(TELEMETRY_INTERVAL_MS).toBeLessThan(1000 / 60);
    });
  });

  describe("SessionTick dedupe", () => {
    it("notifies subscribers only when SessionTick advances", () => {
      const callback = vi.fn();
      const telemetry: TelemetryData = { Speed: 100, SessionTick: 1000 } as TelemetryData;
      vi.mocked(mockSdk.getTelemetry).mockReturnValue(telemetry);

      controller.subscribe("test", callback);
      // Prime: let the first poll establish lastSessionTick = 1000, then
      // ignore the bookkeeping notifications from subscribe()/first poll.
      vi.advanceTimersByTime(TELEMETRY_INTERVAL_MS);
      callback.mockClear();

      // Three more polls reading the SAME tick — dedupe should suppress all.
      vi.advanceTimersByTime(TELEMETRY_INTERVAL_MS * 3);
      expect(callback).not.toHaveBeenCalled();

      // Tick advances — next poll fires the callback exactly once.
      vi.mocked(mockSdk.getTelemetry).mockReturnValue({ Speed: 100, SessionTick: 1001 } as TelemetryData);
      vi.advanceTimersByTime(TELEMETRY_INTERVAL_MS);
      expect(callback).toHaveBeenCalledTimes(1);
    });

    it("notifies on every poll when SessionTick is undefined (legacy SDK builds)", () => {
      const callback = vi.fn();
      vi.mocked(mockSdk.getTelemetry).mockReturnValue({ Speed: 100 } as TelemetryData);

      controller.subscribe("test", callback);
      callback.mockClear();

      vi.advanceTimersByTime(TELEMETRY_INTERVAL_MS * 3);
      expect(callback).toHaveBeenCalledTimes(3);
    });
  });

  describe("subscribe", () => {
    it("should add subscriber and start updates on first subscription", () => {
      const callback = vi.fn();

      controller.subscribe("test", callback);

      // Should be called:
      // 1. From tryConnect -> notifySubscribers (connection state change)
      // 2. From subscribe() directly calling the callback
      expect(callback).toHaveBeenCalledTimes(2);
    });

    it("should immediately notify subscriber with current telemetry", () => {
      const telemetry: TelemetryData = { Speed: 100, Gear: 3 };
      vi.mocked(mockSdk.getTelemetry).mockReturnValue(telemetry);
      const callback = vi.fn();

      controller.subscribe("test", callback);

      expect(callback).toHaveBeenCalledWith(telemetry, expect.any(Boolean));
    });

    it("should support multiple subscribers", () => {
      const callback1 = vi.fn();
      const callback2 = vi.fn();

      controller.subscribe("test1", callback1);
      controller.subscribe("test2", callback2);

      expect(callback1).toHaveBeenCalled();
      expect(callback2).toHaveBeenCalled();
    });
  });

  describe("unsubscribe", () => {
    it("should remove subscriber", () => {
      const callback = vi.fn();
      controller.subscribe("test", callback);
      callback.mockClear();

      controller.unsubscribe("test");

      // Advance timers - callback should not be called
      vi.advanceTimersByTime(1000);
      expect(callback).not.toHaveBeenCalled();
    });

    it("should stop updates when last subscriber unsubscribes", () => {
      const callback = vi.fn();
      controller.subscribe("test", callback);

      controller.unsubscribe("test");

      expect(mockSdk.disconnect).toHaveBeenCalled();
    });
  });

  describe("getConnectionStatus", () => {
    it("should return false before subscribing", () => {
      expect(controller.getConnectionStatus()).toBe(false);
    });

    it("should return true after successful connection", () => {
      vi.mocked(mockSdk.connect).mockReturnValue(true);
      controller.subscribe("test", vi.fn());

      expect(controller.getConnectionStatus()).toBe(true);
    });

    it("should return false when connection fails", () => {
      vi.mocked(mockSdk.connect).mockReturnValue(false);
      controller.subscribe("test", vi.fn());

      expect(controller.getConnectionStatus()).toBe(false);
    });
  });

  describe("getCurrentTelemetry", () => {
    it("should return telemetry from SDK", () => {
      const telemetry: TelemetryData = { Speed: 50 };
      vi.mocked(mockSdk.getTelemetry).mockReturnValue(telemetry);

      const result = controller.getCurrentTelemetry();

      expect(result).toEqual(telemetry);
    });

    it("should return cached telemetry when SDK returns null", () => {
      const telemetry: TelemetryData = { Speed: 50 };
      vi.mocked(mockSdk.getTelemetry).mockReturnValueOnce(telemetry).mockReturnValueOnce(null);

      // First call caches telemetry
      controller.getCurrentTelemetry();

      // Second call should return cached
      const result = controller.getCurrentTelemetry();
      expect(result).toEqual(telemetry);
    });
  });

  describe("update loop", () => {
    it("should notify subscribers on telemetry update", () => {
      const callback = vi.fn();
      const telemetry: TelemetryData = { Speed: 100 };
      vi.mocked(mockSdk.getTelemetry).mockReturnValue(telemetry);
      vi.mocked(mockSdk.isConnected).mockReturnValue(true);

      controller.subscribe("test", callback);
      callback.mockClear();

      // Advance timer to trigger update
      vi.advanceTimersByTime(250);

      expect(callback).toHaveBeenCalledWith(telemetry, true);
    });

    it("should use cached telemetry when SDK returns null during update", () => {
      const callback = vi.fn();
      const telemetry: TelemetryData = { Speed: 100 };
      vi.mocked(mockSdk.connect).mockReturnValue(true);
      vi.mocked(mockSdk.isConnected).mockReturnValue(true);
      // First two calls return telemetry (for notifySubscribers and subscribe callback),
      // then one more for the update loop, then null
      vi.mocked(mockSdk.getTelemetry)
        .mockReturnValueOnce(telemetry)
        .mockReturnValueOnce(telemetry)
        .mockReturnValueOnce(telemetry)
        .mockReturnValue(null);

      controller.subscribe("test", callback);
      callback.mockClear();

      // First update should get telemetry normally
      vi.advanceTimersByTime(250);
      expect(callback).toHaveBeenCalledWith(telemetry, true);
      callback.mockClear();

      // Second update - getTelemetry returns null, should use cached
      vi.advanceTimersByTime(250);
      expect(callback).toHaveBeenCalledWith(telemetry, true);
    });
  });

  describe("getCurrentTemplateContext", () => {
    it("should return null when no telemetry available", () => {
      vi.mocked(mockSdk.getTelemetry).mockReturnValue(null);

      expect(controller.getCurrentTemplateContext()).toBeNull();
    });

    it("should return a template context when telemetry is available", () => {
      vi.mocked(mockSdk.getTelemetry).mockReturnValue({ Speed: 100, Gear: 3 });
      vi.mocked(mockSdk.getSessionInfo).mockReturnValue(null);

      const ctx = controller.getCurrentTemplateContext();

      expect(ctx).not.toBeNull();
      expect(ctx!.display("telemetry.Speed")).toBe("100");
    });

    it("should include raw values in the returned context", () => {
      vi.mocked(mockSdk.getTelemetry).mockReturnValue({ Speed: 156.789, Gear: 3 });
      vi.mocked(mockSdk.getSessionInfo).mockReturnValue(null);

      const ctx = controller.getCurrentTemplateContext();

      expect(ctx).not.toBeNull();
      expect(ctx!.raw("telemetry.Speed").value).toBe(156.789);
      expect(typeof ctx!.raw("telemetry.Speed").value).toBe("number");
    });

    it("should cache context within the same tick", () => {
      vi.mocked(mockSdk.getTelemetry).mockReturnValue({ Speed: 100, Gear: 3 });
      vi.mocked(mockSdk.getSessionInfo).mockReturnValue(null);

      const ctx1 = controller.getCurrentTemplateContext();
      const ctx2 = controller.getCurrentTemplateContext();

      expect(ctx1).toBe(ctx2); // Same object reference
    });

    it("should rebuild context after telemetry update", () => {
      vi.mocked(mockSdk.connect).mockReturnValue(true);
      vi.mocked(mockSdk.isConnected).mockReturnValue(true);
      vi.mocked(mockSdk.getTelemetry).mockReturnValue({ Speed: 100, Gear: 3 });
      vi.mocked(mockSdk.getSessionInfo).mockReturnValue(null);

      controller.subscribe("test", vi.fn());

      const ctx1 = controller.getCurrentTemplateContext();

      // Simulate new telemetry tick
      vi.mocked(mockSdk.getTelemetry).mockReturnValue({ Speed: 200, Gear: 4 });
      vi.advanceTimersByTime(250);

      const ctx2 = controller.getCurrentTemplateContext();

      expect(ctx2).not.toBe(ctx1);
      expect(ctx2!.display("telemetry.Speed")).toBe("200");
    });

    it("should return null when no telemetry has ever been received", () => {
      vi.mocked(mockSdk.getTelemetry).mockReturnValue(null);
      vi.mocked(mockSdk.getSessionInfo).mockReturnValue(null);

      expect(controller.getCurrentTemplateContext()).toBeNull();
    });

    it("should invalidate cached context on disconnect and rebuild on reconnect", () => {
      vi.mocked(mockSdk.connect).mockReturnValue(true);
      vi.mocked(mockSdk.isConnected).mockReturnValue(true);
      vi.mocked(mockSdk.getTelemetry).mockReturnValue({ Speed: 100 });
      vi.mocked(mockSdk.getSessionInfo).mockReturnValue(null);

      controller.subscribe("test", vi.fn());

      const ctxBefore = controller.getCurrentTemplateContext();
      expect(ctxBefore).not.toBeNull();
      expect(ctxBefore!.display("telemetry.Speed")).toBe("100");

      // After new telemetry, context should be rebuilt (not the same object)
      vi.mocked(mockSdk.getTelemetry).mockReturnValue({ Speed: 300 });
      vi.advanceTimersByTime(250);

      const ctxAfter = controller.getCurrentTemplateContext();
      expect(ctxAfter).not.toBe(ctxBefore);
      expect(ctxAfter!.display("telemetry.Speed")).toBe("300");
    });
  });

  describe("live race positions provider", () => {
    it("returns null when no provider is set", () => {
      expect(controller.getLiveRacePositions()).toBeNull();
    });

    it("delegates to the injected provider", () => {
      controller.setLivePositionsProvider(() => [1, 2, 3]);

      expect(controller.getLiveRacePositions()).toEqual([1, 2, 3]);
    });

    it("returns null again after the provider is cleared", () => {
      controller.setLivePositionsProvider(() => [1]);
      controller.setLivePositionsProvider(null);

      expect(controller.getLiveRacePositions()).toBeNull();
    });

    it("feeds the injected live order into the template context", () => {
      const sessionInfo = {
        DriverInfo: {
          DriverCarIdx: 0,
          Drivers: [
            {
              CarIdx: 0,
              UserName: "Player",
              AbbrevName: "P",
              CarNumber: "1",
              IRating: 3000,
              LicString: "A 4.99",
              IsSpectator: 0,
              CarIsPaceCar: 0,
            },
            {
              CarIdx: 1,
              UserName: "Other",
              AbbrevName: "O",
              CarNumber: "2",
              IRating: 3000,
              LicString: "A 4.99",
              IsSpectator: 0,
              CarIsPaceCar: 0,
            },
          ],
        },
        SessionInfo: { Sessions: [{ SessionType: "Race" }] },
      };
      vi.mocked(mockSdk.getTelemetry).mockReturnValue({
        SessionNum: 0,
        CarIdxPosition: [5, 6], // stale official standings — must be overridden
      } as unknown as TelemetryData);
      vi.mocked(mockSdk.getSessionInfo).mockReturnValue(sessionInfo as never);

      // Injected canonical order says the player is P1, the other car P2 —
      // overriding the stale official CarIdxPosition.
      controller.setLivePositionsProvider(() => [1, 2]);

      const ctx = controller.getCurrentTemplateContext();

      expect(ctx!.display("self.position")).toBe("1");
      expect(ctx!.display("race_behind.name")).toBe("Other");
    });

    it("asks the provider only when a driver variable is read, once per context (#1339)", () => {
      vi.mocked(mockSdk.getTelemetry).mockReturnValue({ Speed: 100, SessionNum: 0 } as unknown as TelemetryData);
      vi.mocked(mockSdk.getSessionInfo).mockReturnValue(null);
      const provider = vi.fn(() => [1]);
      controller.setLivePositionsProvider(provider);

      const ctx = controller.getCurrentTemplateContext();

      expect(ctx!.display("telemetry.Speed")).toBe("100");
      expect(provider).not.toHaveBeenCalled();

      ctx!.display("self.position");
      ctx!.display("race_ahead.name");

      expect(provider).toHaveBeenCalledTimes(1);
    });
  });

  describe("reconnection", () => {
    it("should attempt reconnection when disconnected", () => {
      vi.mocked(mockSdk.connect).mockReturnValue(false);
      vi.mocked(mockSdk.isConnected).mockReturnValue(false);

      controller.subscribe("test", vi.fn());

      // Advance to trigger reconnect (2 second interval)
      vi.advanceTimersByTime(2000);

      expect(mockSdk.connect).toHaveBeenCalledTimes(2); // Initial + reconnect
    });

    it("should notify subscribers on disconnect", () => {
      const callback = vi.fn<TelemetryCallback>();
      vi.mocked(mockSdk.connect).mockReturnValue(true);
      vi.mocked(mockSdk.isConnected).mockReturnValue(true);

      controller.subscribe("test", callback);
      callback.mockClear();

      // Simulate disconnect - both isConnected and connect return false
      vi.mocked(mockSdk.isConnected).mockReturnValue(false);
      vi.mocked(mockSdk.connect).mockReturnValue(false);

      // The reconnect interval (2000ms) will call tryConnect, which finds the
      // connection dropped and tells the subscribers with no telemetry, as
      // every other loss does.
      vi.advanceTimersByTime(2000);

      expect(callback).toHaveBeenCalledWith(null, false);
    });
  });

  describe("replay state (#1324)", () => {
    const replayTick = (tick: number, frame: number): TelemetryData =>
      ({ SessionTick: tick, IsReplayPlaying: true, ReplayFrameNum: frame, ReplayFrameNumEnd: 100 }) as TelemetryData;
    const liveTick = (tick: number, end: number): TelemetryData =>
      ({ SessionTick: tick, IsReplayPlaying: false, ReplayFrameNum: 0, ReplayFrameNumEnd: end }) as TelemetryData;

    /** Subscribes on a live tick and runs the first poll, so each test starts live with the bookkeeping notifications behind it. */
    function subscribeLive(callback?: TelemetryCallback): void {
      vi.mocked(mockSdk.getTelemetry).mockReturnValue(liveTick(1, 900));
      controller.subscribe("test", callback ?? vi.fn());
      vi.advanceTimersByTime(TELEMETRY_INTERVAL_MS);
    }

    it("starts live before any tick", () => {
      expect(controller.getReplayState()).toMatchObject({ inReplay: false, frame: null });
    });

    it("is updated before subscribers are notified, so a callback reads its own tick", () => {
      const seen: { inReplay: boolean; frame: number | null }[] = [];
      subscribeLive(() => {
        const { inReplay, frame } = controller.getReplayState();
        seen.push({ inReplay, frame });
      });
      seen.length = 0;

      vi.mocked(mockSdk.getTelemetry).mockReturnValue(replayTick(2, 500));
      vi.advanceTimersByTime(TELEMETRY_INTERVAL_MS);

      expect(seen).toEqual([{ inReplay: true, frame: 500 }]);
    });

    it("steps on a poll the SessionTick dedupe drops, so the flag's return on a repeated tick keeps a paused replay open", () => {
      const callback = vi.fn();
      subscribeLive(callback);
      vi.mocked(mockSdk.getTelemetry).mockReturnValue(replayTick(2, 500));
      vi.advanceTimersByTime(TELEMETRY_INTERVAL_MS);

      // The blip after a seek, then the flag back on the SAME SessionTick: a
      // paused replay does not advance the tick, so the dedupe drops the poll.
      vi.mocked(mockSdk.getTelemetry).mockReturnValue(liveTick(3, 900));
      vi.advanceTimersByTime(TELEMETRY_INTERVAL_MS);
      callback.mockClear();
      vi.mocked(mockSdk.getTelemetry).mockReturnValue(replayTick(3, 500));
      vi.advanceTimersByTime(TELEMETRY_INTERVAL_MS * 110);

      // Dropped by the dedupe: no subscriber heard it — yet the state read it.
      expect(callback).not.toHaveBeenCalled();
      expect(controller.getReplayState()).toMatchObject({ inReplay: true, frame: 500 });
    });

    it("does not step on the re-delivery of the last valid telemetry, so a null read cannot stretch the grace", () => {
      subscribeLive();
      vi.mocked(mockSdk.getTelemetry).mockReturnValue(replayTick(2, 500));
      vi.advanceTimersByTime(TELEMETRY_INTERVAL_MS);

      // The SDK reads null for longer than the grace; each poll re-delivers
      // the replay tick above. Stepping those would re-stamp its sighting.
      vi.mocked(mockSdk.getTelemetry).mockReturnValue(null);
      vi.advanceTimersByTime(TELEMETRY_INTERVAL_MS * 150);

      vi.mocked(mockSdk.getTelemetry).mockReturnValue(liveTick(3, 900));
      vi.advanceTimersByTime(TELEMETRY_INTERVAL_MS);

      expect(controller.getReplayState()).toMatchObject({ inReplay: false, frame: 900 });
    });

    it("holds the replay through the blip after a seek and lets a read between ticks see the grace expire", () => {
      subscribeLive();
      vi.mocked(mockSdk.getTelemetry).mockReturnValue(replayTick(2, 500));
      vi.advanceTimersByTime(TELEMETRY_INTERVAL_MS);
      const seenAt = Date.now();

      vi.mocked(mockSdk.getTelemetry).mockReturnValue(liveTick(3, 900));
      vi.advanceTimersByTime(TELEMETRY_INTERVAL_MS);

      expect(controller.getReplayState()).toMatchObject({ inReplay: true, frame: 500 });
      expect(controller.getReplayState(seenAt + 999)).toMatchObject({ inReplay: true, frame: 500 });
      expect(controller.getReplayState(seenAt + 1_000)).toMatchObject({ inReplay: false, frame: 900 });
    });

    it("reads the saved-replay discriminator from the SDK's session info", () => {
      vi.mocked(mockSdk.getSessionInfo).mockReturnValue({ WeekendInfo: { SimMode: "replay" } });
      subscribeLive();

      expect(controller.getReplayState().inReplay).toBe(true);
    });

    it("noteReplayLeftForLive drops the grace outside a saved replay", () => {
      subscribeLive();
      vi.mocked(mockSdk.getTelemetry).mockReturnValue(replayTick(2, 500));
      vi.advanceTimersByTime(TELEMETRY_INTERVAL_MS);

      controller.noteReplayLeftForLive();

      vi.mocked(mockSdk.getTelemetry).mockReturnValue(liveTick(3, 900));
      vi.advanceTimersByTime(TELEMETRY_INTERVAL_MS);

      expect(controller.getReplayState()).toMatchObject({ inReplay: false, frame: 900 });
    });

    it("noteReplayLeftForLive does nothing in a saved replay", () => {
      vi.mocked(mockSdk.getSessionInfo).mockReturnValue({ WeekendInfo: { SimMode: "replay" } });
      subscribeLive();
      vi.mocked(mockSdk.getTelemetry).mockReturnValue(replayTick(2, 500));
      vi.advanceTimersByTime(TELEMETRY_INTERVAL_MS);

      controller.noteReplayLeftForLive();

      vi.mocked(mockSdk.getTelemetry).mockReturnValue(liveTick(3, 900));
      vi.advanceTimersByTime(TELEMETRY_INTERVAL_MS);

      expect(controller.getReplayState()).toMatchObject({ inReplay: true, frame: 500 });
    });

    it("noteReplaySeekHold holds a sighting through a seek longer than the grace, and its release restarts the grace (#1429)", () => {
      subscribeLive();
      vi.mocked(mockSdk.getTelemetry).mockReturnValue(replayTick(2, 500));
      vi.advanceTimersByTime(TELEMETRY_INTERVAL_MS);

      controller.noteReplaySeekHold({ remainingMs: 10_000, maxPastSightingMs: 21_000 });

      vi.mocked(mockSdk.getTelemetry).mockReturnValue(liveTick(3, 900));
      vi.advanceTimersByTime(3_000);

      expect(controller.getReplayState()).toMatchObject({ inReplay: true, frame: 500 });

      const releasedAt = Date.now();

      controller.noteReplaySeekHold(null);

      expect(controller.getReplayState(releasedAt + 999)).toMatchObject({ inReplay: true, frame: 500 });
      expect(controller.getReplayState(releasedAt + 1_000)).toMatchObject({ inReplay: false, frame: 900 });
    });

    it("noteReplaySeekHold takes the caller's clock", () => {
      subscribeLive();
      vi.mocked(mockSdk.getTelemetry).mockReturnValue(replayTick(2, 500));
      vi.advanceTimersByTime(TELEMETRY_INTERVAL_MS);
      const now = Date.now();

      controller.noteReplaySeekHold({ remainingMs: 2_000, maxPastSightingMs: 3_000 }, now);

      expect(controller.getReplayState(now)).toMatchObject({
        seekHeldUntil: now + 2_000,
        seekHoldMaxPastSightingMs: 3_000,
      });
    });

    it("resets on a disconnect noticed by the reconnect poll, so no grace outlives the connection", () => {
      subscribeLive();
      vi.mocked(mockSdk.getTelemetry).mockReturnValue(replayTick(2, 500));
      vi.advanceTimersByTime(TELEMETRY_INTERVAL_MS);
      expect(controller.getReplayState().inReplay).toBe(true);

      // The update loop skips update() while the SDK reads disconnected; the
      // 2 s reconnect poll's tryConnect is what flips the controller.
      vi.mocked(mockSdk.isConnected).mockReturnValue(false);
      vi.mocked(mockSdk.connect).mockReturnValue(false);
      vi.mocked(mockSdk.getTelemetry).mockReturnValue(null);
      vi.advanceTimersByTime(2000);

      // Without the reset the last tick, a replay one, would still answer.
      expect(controller.getConnectionStatus()).toBe(false);
      expect(controller.getReplayState()).toMatchObject({ inReplay: false, frame: null });
    });

    it("resets on a disconnect seen inside update()", () => {
      subscribeLive();
      vi.mocked(mockSdk.getTelemetry).mockReturnValue(replayTick(2, 500));
      vi.advanceTimersByTime(TELEMETRY_INTERVAL_MS);

      // The loop's guard reads connected once more; update()'s own check then reads the drop.
      vi.mocked(mockSdk.isConnected).mockReturnValueOnce(true).mockReturnValue(false);
      vi.mocked(mockSdk.getTelemetry).mockReturnValue(null);
      vi.advanceTimersByTime(TELEMETRY_INTERVAL_MS);

      // Read at once: without the reset the sighting 10 ms ago would hold it.
      expect(controller.getConnectionStatus()).toBe(false);
      expect(controller.getReplayState()).toMatchObject({ inReplay: false, frame: null });
    });

    it("resets when reconnection is disabled (iRacing terminated)", () => {
      subscribeLive();
      vi.mocked(mockSdk.getTelemetry).mockReturnValue(replayTick(2, 500));
      vi.advanceTimersByTime(TELEMETRY_INTERVAL_MS);

      vi.mocked(mockSdk.getTelemetry).mockReturnValue(null);
      controller.setReconnectEnabled(false);

      expect(controller.getReplayState()).toMatchObject({ inReplay: false, frame: null });
    });

    it("resets when the last subscriber leaves and the loops stop", () => {
      subscribeLive();
      vi.mocked(mockSdk.getTelemetry).mockReturnValue(replayTick(2, 500));
      vi.advanceTimersByTime(TELEMETRY_INTERVAL_MS);

      controller.unsubscribe("test");

      expect(controller.getReplayState()).toMatchObject({ inReplay: false, frame: null });
    });

    it("starts live again after a reconnect", () => {
      subscribeLive();
      vi.mocked(mockSdk.getTelemetry).mockReturnValue(replayTick(2, 500));
      vi.advanceTimersByTime(TELEMETRY_INTERVAL_MS);

      vi.mocked(mockSdk.isConnected).mockReturnValueOnce(true).mockReturnValue(false);
      vi.mocked(mockSdk.getTelemetry).mockReturnValue(null);
      vi.advanceTimersByTime(TELEMETRY_INTERVAL_MS);
      expect(controller.getConnectionStatus()).toBe(false);

      vi.mocked(mockSdk.isConnected).mockReturnValue(true);
      vi.mocked(mockSdk.getTelemetry).mockReturnValue(liveTick(3, 950));
      vi.advanceTimersByTime(2000);

      expect(controller.getConnectionStatus()).toBe(true);
      expect(controller.getReplayState()).toMatchObject({ inReplay: false, frame: 950 });
    });
  });
});

interface LogLine {
  level: "trace" | "debug" | "info" | "warn" | "error";
  message: string;
}

/** A logger that records every line, so a test can assert what the reporter wrote. */
function createRecordingLogger(): { logger: ILogger; lines: LogLine[] } {
  const lines: LogLine[] = [];
  const record =
    (level: LogLine["level"]) =>
    (message: string): void => {
      lines.push({ level, message });
    };
  const logger: ILogger = {
    trace: record("trace"),
    debug: record("debug"),
    info: record("info"),
    warn: record("warn"),
    error: record("error"),
    withLevel: () => logger,
    createScope: () => logger,
  };

  return { logger, lines };
}

/** The reporter's lines: everything the controller's own `[SDKController]` status lines are not. */
function reporterLines(lines: LogLine[]): LogLine[] {
  return lines.filter((line) => !line.message.startsWith("[SDKController]"));
}

describe("SDKController subscriber isolation (#1558)", () => {
  let mockSdk: IRacingSDK;
  let lines: LogLine[];
  let controller: SDKController;
  /** The order subscribers were called in since the last clear. */
  let calls: string[];

  /** A subscriber that records its name, and throws while `throws()` says so. */
  function subscriber(name: string, throws: () => boolean = () => false) {
    return vi.fn<TelemetryCallback>(() => {
      calls.push(name);

      if (throws()) throw new Error(`${name} failed`);
    });
  }

  /** Subscribes `a`, `b` (always throwing) and `c`, then clears the record. */
  function subscribeThree(): { a: ReturnType<typeof subscriber>; c: ReturnType<typeof subscriber> } {
    const a = subscriber("a");
    const c = subscriber("c");
    controller.subscribe("a", a);
    controller.subscribe(
      "b",
      subscriber("b", () => true),
    );
    controller.subscribe("c", c);
    calls.length = 0;

    return { a, c };
  }

  /** Asserts `b`'s throw was reported once, under `b`, and never under a `controller:` id. */
  function expectReportedOnlyUnderB(): void {
    const reported = reporterLines(lines);

    expect(reported.filter((line) => line.level === "error")).toHaveLength(1);
    expect(reported[0]).toMatchObject({ level: "error" });
    expect(reported[0].message).toMatch(/^b threw: Error: b failed\n\s+at /);
    expect(reported.some((line) => line.message.startsWith("controller:"))).toBe(false);
  }

  beforeEach(() => {
    vi.useFakeTimers();
    mockSdk = createMockSDK();
    const recording = createRecordingLogger();
    lines = recording.lines;
    controller = new SDKController(mockSdk, recording.logger);
    calls = [];
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  describe("a throwing middle subscriber does not stop the others, on every entry point", () => {
    it("subscribe's immediate first notification: subscribing a throwing callback throws nothing, and later subscribers still subscribe", () => {
      const a = subscriber("a");
      const c = subscriber("c");
      controller.subscribe("a", a);

      expect(() =>
        controller.subscribe(
          "b",
          subscriber("b", () => true),
        ),
      ).not.toThrow();
      controller.subscribe("c", c);

      // b's own first notification ran (and threw), then c subscribed and got its own.
      expect(calls).toEqual(["a", "a", "b", "c"]);
      expect(c).toHaveBeenCalledTimes(1);
      expectReportedOnlyUnderB();
    });

    it("the connect from the reconnect interval", () => {
      vi.mocked(mockSdk.connect).mockReturnValue(false);
      vi.mocked(mockSdk.isConnected).mockReturnValue(false);
      const { a, c } = subscribeThree();

      vi.mocked(mockSdk.connect).mockReturnValue(true);
      expect(() => vi.advanceTimersByTime(2000)).not.toThrow();

      expect(calls).toEqual(["a", "b", "c"]);
      expect(a).toHaveBeenLastCalledWith(expect.anything(), true);
      expect(c).toHaveBeenLastCalledWith(expect.anything(), true);
      expectReportedOnlyUnderB();
    });

    it("the connect from setReconnectEnabled(true)", () => {
      vi.mocked(mockSdk.connect).mockReturnValue(false);
      vi.mocked(mockSdk.isConnected).mockReturnValue(false);
      const { c } = subscribeThree();
      controller.setReconnectEnabled(false);

      vi.mocked(mockSdk.connect).mockReturnValue(true);
      expect(() => controller.setReconnectEnabled(true)).not.toThrow();

      expect(calls).toEqual(["a", "b", "c"]);
      expect(c).toHaveBeenLastCalledWith(expect.anything(), true);
      expectReportedOnlyUnderB();
    });

    it("update()'s disconnect fan-out", () => {
      const { a, c } = subscribeThree();

      // The loop's guard reads connected once more; update()'s own check then reads the drop.
      vi.mocked(mockSdk.isConnected).mockReturnValueOnce(true).mockReturnValue(false);
      expect(() => vi.advanceTimersByTime(TELEMETRY_INTERVAL_MS)).not.toThrow();

      expect(calls).toEqual(["a", "b", "c"]);
      expect(a).toHaveBeenLastCalledWith(null, false);
      expect(c).toHaveBeenLastCalledWith(null, false);
      expectReportedOnlyUnderB();
    });

    it("the re-delivery of lastValidTelemetry", () => {
      const valid = { Speed: 100, SessionTick: 1 } as TelemetryData;
      vi.mocked(mockSdk.getTelemetry).mockReturnValue(valid);
      const { a, c } = subscribeThree();
      vi.advanceTimersByTime(TELEMETRY_INTERVAL_MS);
      calls.length = 0;

      vi.mocked(mockSdk.getTelemetry).mockReturnValue(null);
      expect(() => vi.advanceTimersByTime(TELEMETRY_INTERVAL_MS)).not.toThrow();

      expect(calls).toEqual(["a", "b", "c"]);
      expect(a).toHaveBeenLastCalledWith(valid, true);
      expect(c).toHaveBeenLastCalledWith(valid, true);
      expectReportedOnlyUnderB();
    });

    it("the normal tick", () => {
      vi.mocked(mockSdk.getTelemetry).mockReturnValue({ SessionTick: 1 } as TelemetryData);
      const { c } = subscribeThree();

      const tick = { Speed: 120, SessionTick: 2 } as TelemetryData;
      vi.mocked(mockSdk.getTelemetry).mockReturnValue(tick);
      expect(() => vi.advanceTimersByTime(TELEMETRY_INTERVAL_MS)).not.toThrow();

      expect(calls).toEqual(["a", "b", "c"]);
      expect(c).toHaveBeenLastCalledWith(tick, true);
      expectReportedOnlyUnderB();
    });

    it("setReconnectEnabled(false)'s disconnect fan-out", () => {
      const { a, c } = subscribeThree();

      expect(() => controller.setReconnectEnabled(false)).not.toThrow();

      expect(calls).toEqual(["a", "b", "c"]);
      expect(a).toHaveBeenLastCalledWith(null, false);
      expect(c).toHaveBeenLastCalledWith(null, false);
      expect(controller.getConnectionStatus()).toBe(false);
      expectReportedOnlyUnderB();
    });

    it("keeps calling the failing subscriber on later ticks: it stays subscribed", () => {
      vi.mocked(mockSdk.getTelemetry).mockReturnValue({ Speed: 100 } as TelemetryData);
      subscribeThree();

      vi.advanceTimersByTime(TELEMETRY_INTERVAL_MS * 3);

      expect(calls).toEqual(["a", "b", "c", "a", "b", "c", "a", "b", "c"]);
      // Repeats are counted, not logged: still the one error line.
      expectReportedOnlyUnderB();
    });
  });

  describe("start()", () => {
    it("creates both intervals even when the first subscriber throws on the connect-time delivery, and the next poll runs", () => {
      vi.mocked(mockSdk.getTelemetry).mockReturnValue({ SessionTick: 1 } as TelemetryData);
      let first = true;
      const callback = vi.fn<TelemetryCallback>(() => {
        if (first) {
          first = false;
          throw new Error("connect-time delivery failed");
        }
      });

      expect(() => controller.subscribe("first", callback)).not.toThrow();

      // The connect-time delivery (threw) and subscribe's own first notification.
      expect(callback).toHaveBeenCalledTimes(2);
      expect(vi.getTimerCount()).toBe(2);

      vi.mocked(mockSdk.getTelemetry).mockReturnValue({ SessionTick: 2 } as TelemetryData);
      vi.advanceTimersByTime(TELEMETRY_INTERVAL_MS);

      expect(callback).toHaveBeenCalledTimes(3);
      expect(reporterLines(lines)[0].message).toMatch(/^first threw: Error: connect-time delivery failed\n/);
    });

    it("leaves no interval running when the only subscriber unsubscribes during the connect-time delivery", () => {
      let left = false;
      controller.subscribe("leaver", () => {
        if (left) return;

        left = true;
        controller.unsubscribe("leaver");
      });

      // The intervals existed before the delivery, so the unsubscribe's stop()
      // cleared them. Created after it, they would poll with no subscriber.
      expect(vi.getTimerCount()).toBe(0);
      expect(mockSdk.disconnect).toHaveBeenCalledOnce();
    });

    it("reports a throwing first connect as controller:reconnect and lets the reconnect poll retry it", () => {
      vi.mocked(mockSdk.connect).mockImplementationOnce(() => {
        throw new Error("connect failed");
      });
      vi.mocked(mockSdk.isConnected).mockReturnValue(false);
      const callback = vi.fn<TelemetryCallback>();

      expect(() => controller.subscribe("test", callback)).not.toThrow();

      expect(vi.getTimerCount()).toBe(2);
      expect(callback).toHaveBeenCalledWith(expect.anything(), false);
      expect(reporterLines(lines)[0].message).toMatch(/^controller:reconnect threw: Error: connect failed\n/);

      vi.advanceTimersByTime(2000);

      expect(mockSdk.connect).toHaveBeenCalledTimes(2);
      expect(controller.getConnectionStatus()).toBe(true);
      expect(callback).toHaveBeenLastCalledWith(expect.anything(), true);
    });
  });

  describe("subscribing an id that is already subscribed", () => {
    it("does not start a second pair of intervals when the id is the sole subscriber", () => {
      controller.subscribe("only", vi.fn());
      controller.subscribe("only", vi.fn());

      expect(vi.getTimerCount()).toBe(2);
      expect(mockSdk.connect).toHaveBeenCalledOnce();

      controller.unsubscribe("only");

      expect(vi.getTimerCount()).toBe(0);
    });

    it("forgets the replaced callback's error keys, so the new callback's first throw is logged in full", () => {
      vi.mocked(mockSdk.getTelemetry).mockReturnValue({ Speed: 100 } as TelemetryData);
      controller.subscribe("keep", vi.fn());
      // Both callbacks come from the same helper, so they throw from one site.
      controller.subscribe(
        "bad",
        subscriber("bad", () => true),
      );
      controller.subscribe(
        "bad",
        subscriber("bad", () => true),
      );

      expect(reporterLines(lines)).toEqual([
        { level: "error", message: expect.stringMatching(/^bad threw: Error: bad failed\n/) },
        { level: "error", message: expect.stringMatching(/^bad threw: Error: bad failed\n/) },
      ]);
    });
  });

  describe("a subscriber that unsubscribes itself and then throws", () => {
    /** As many self-unsubscribing throwers as the reporter's shared cap of 32 error sites holds; `live` comes after. */
    const THROWERS = 32;

    /** A callback for `id` that, while `armed()` says so, unsubscribes its own id and then throws. */
    function leaving(id: string, armed: () => boolean = () => true): TelemetryCallback {
      return () => {
        if (!armed()) return;

        controller.unsubscribe(id);
        throw new Error(`${id} failed`);
      };
    }

    /** Every reporter line is an `error`, the last one `live`'s first: no thrower took a slot in the cap. */
    function expectLiveStillLoggedInFull(): void {
      const reported = reporterLines(lines);

      expect(reported.map((line) => line.level)).toEqual(Array<LogLine["level"]>(THROWERS + 1).fill("error"));
      expect(reported.at(-1)!.message).toMatch(/^live threw: Error: live failed\n/);
    }

    it("in subscribe's immediate call, leaves no error keys behind to fill the shared cap", () => {
      controller.subscribe("keep", vi.fn());

      for (let n = 0; n < THROWERS; n++) {
        expect(() => controller.subscribe(`gone-${n}`, leaving(`gone-${n}`))).not.toThrow();
      }

      controller.subscribe(
        "live",
        subscriber("live", () => true),
      );

      expectLiveStillLoggedInFull();
    });

    it("in a tick's delivery, leaves no error keys behind to fill the shared cap", () => {
      let tick = 0;
      vi.mocked(mockSdk.getTelemetry).mockImplementation(() => ({ SessionTick: ++tick }) as TelemetryData);
      let armed = false;
      controller.subscribe("keep", vi.fn());

      for (let n = 0; n < THROWERS; n++) {
        controller.subscribe(
          `gone-${n}`,
          leaving(`gone-${n}`, () => armed),
        );
      }

      controller.subscribe(
        "live",
        subscriber("live", () => armed),
      );
      armed = true;
      expect(() => vi.advanceTimersByTime(TELEMETRY_INTERVAL_MS)).not.toThrow();

      expectLiveStillLoggedInFull();
    });
  });

  describe("subscribe's immediate telemetry read", () => {
    it("reports a throwing read as controller:update, still notifies the subscriber, and returns normally", () => {
      controller.subscribe("a", vi.fn());
      vi.mocked(mockSdk.getTelemetry).mockImplementationOnce(() => {
        throw new Error("read failed");
      });
      const b = vi.fn<TelemetryCallback>();

      expect(() => controller.subscribe("b", b)).not.toThrow();

      expect(b).toHaveBeenCalledExactlyOnceWith(null, true);
      const reported = reporterLines(lines);
      expect(reported).toHaveLength(1);
      expect(reported[0].message).toMatch(/^controller:update threw: Error: read failed\n\s+at /);

      // Subscribed: the next tick reaches it.
      vi.mocked(mockSdk.getTelemetry).mockReturnValue({ SessionTick: 7 } as TelemetryData);
      vi.advanceTimersByTime(TELEMETRY_INTERVAL_MS);

      expect(b).toHaveBeenLastCalledWith({ SessionTick: 7 }, true);
    });
  });

  describe("the controller's own failures", () => {
    it("reports a throw from update() as controller:update, and the next interval still runs", () => {
      const callback = vi.fn<TelemetryCallback>();
      vi.mocked(mockSdk.getTelemetry).mockReturnValue({ SessionTick: 1 } as TelemetryData);
      controller.subscribe("test", callback);
      vi.advanceTimersByTime(TELEMETRY_INTERVAL_MS);
      callback.mockClear();

      vi.mocked(mockSdk.getTelemetry).mockImplementationOnce(() => {
        throw new Error("read failed");
      });
      expect(() => vi.advanceTimersByTime(TELEMETRY_INTERVAL_MS)).not.toThrow();

      const reported = reporterLines(lines);
      expect(reported).toHaveLength(1);
      expect(reported[0]).toMatchObject({ level: "error" });
      expect(reported[0].message).toMatch(/^controller:update threw: Error: read failed\n\s+at /);
      expect(callback).not.toHaveBeenCalled();

      vi.mocked(mockSdk.getTelemetry).mockReturnValue({ SessionTick: 2 } as TelemetryData);
      vi.advanceTimersByTime(TELEMETRY_INTERVAL_MS);

      expect(callback).toHaveBeenCalledTimes(1);
    });

    it("reports a throwing connect on setReconnectEnabled(true) as controller:reconnect, throwing nothing", () => {
      vi.mocked(mockSdk.connect).mockReturnValue(false);
      vi.mocked(mockSdk.isConnected).mockReturnValue(false);
      controller.subscribe("test", vi.fn());
      controller.setReconnectEnabled(false);

      vi.mocked(mockSdk.connect).mockImplementationOnce(() => {
        throw new Error("connect failed");
      });

      expect(() => controller.setReconnectEnabled(true)).not.toThrow();
      expect(reporterLines(lines)[0].message).toMatch(/^controller:reconnect threw: Error: connect failed\n/);
    });

    it("reports a throwing disconnect on setReconnectEnabled(false) as controller:disconnect, throwing nothing", () => {
      controller.subscribe("test", vi.fn());
      vi.mocked(mockSdk.disconnect).mockImplementationOnce(() => {
        throw new Error("disconnect failed");
      });

      expect(() => controller.setReconnectEnabled(false)).not.toThrow();
      expect(reporterLines(lines)[0].message).toMatch(/^controller:disconnect threw: Error: disconnect failed\n/);
    });

    it("still resets the connection and tells every subscriber when the disconnect on setReconnectEnabled(false) throws", () => {
      vi.mocked(mockSdk.getTelemetry).mockReturnValue({ SessionTick: 1 } as TelemetryData);
      const { a, c } = subscribeThree();
      vi.advanceTimersByTime(TELEMETRY_INTERVAL_MS);
      calls.length = 0;
      vi.mocked(mockSdk.disconnect).mockImplementationOnce(() => {
        throw new Error("disconnect failed");
      });

      expect(() => controller.setReconnectEnabled(false)).not.toThrow();

      expect(controller.getConnectionStatus()).toBe(false);
      expect(calls).toEqual(["a", "b", "c"]);
      expect(a).toHaveBeenLastCalledWith(null, false);
      expect(c).toHaveBeenLastCalledWith(null, false);
      // lastValidTelemetry was dropped: a null read finds nothing cached.
      vi.mocked(mockSdk.getTelemetry).mockReturnValue(null);
      expect(controller.getCurrentTelemetry()).toBeNull();

      const controllerLines = reporterLines(lines).filter((line) => line.message.startsWith("controller:"));
      expect(controllerLines).toHaveLength(1);
      expect(controllerLines[0].message).toMatch(/^controller:disconnect threw: Error: disconnect failed\n/);
    });

    it("still resets the connection and tells every subscriber when update()'s disconnect throws", () => {
      vi.mocked(mockSdk.getTelemetry).mockReturnValue({ SessionTick: 1 } as TelemetryData);
      const { a, c } = subscribeThree();
      vi.advanceTimersByTime(TELEMETRY_INTERVAL_MS);
      calls.length = 0;
      // The loop's guard reads connected once more; update()'s own check then reads the drop.
      vi.mocked(mockSdk.isConnected).mockReturnValueOnce(true).mockReturnValue(false);
      vi.mocked(mockSdk.disconnect).mockImplementationOnce(() => {
        throw new Error("disconnect failed");
      });

      expect(() => vi.advanceTimersByTime(TELEMETRY_INTERVAL_MS)).not.toThrow();

      expect(controller.getConnectionStatus()).toBe(false);
      expect(calls).toEqual(["a", "b", "c"]);
      expect(a).toHaveBeenLastCalledWith(null, false);
      expect(c).toHaveBeenLastCalledWith(null, false);
      vi.mocked(mockSdk.getTelemetry).mockReturnValue(null);
      expect(controller.getCurrentTelemetry()).toBeNull();

      const controllerLines = reporterLines(lines).filter((line) => line.message.startsWith("controller:"));
      expect(controllerLines).toHaveLength(1);
      expect(controllerLines[0].message).toMatch(/^controller:update threw: Error: disconnect failed\n/);
    });

    it("reports a throwing disconnect when the last subscriber leaves as controller:disconnect, and still resets", () => {
      vi.mocked(mockSdk.getTelemetry).mockReturnValue({ SessionTick: 1 } as TelemetryData);
      controller.subscribe("only", vi.fn());
      vi.advanceTimersByTime(TELEMETRY_INTERVAL_MS);
      expect(controller.getConnectionStatus()).toBe(true);
      vi.mocked(mockSdk.disconnect).mockImplementationOnce(() => {
        throw new Error("disconnect failed");
      });

      expect(() => controller.unsubscribe("only")).not.toThrow();

      expect(vi.getTimerCount()).toBe(0);
      expect(controller.getConnectionStatus()).toBe(false);
      const controllerLines = reporterLines(lines).filter((line) => line.message.startsWith("controller:"));
      expect(controllerLines).toHaveLength(1);
      expect(controllerLines[0].message).toMatch(/^controller:disconnect threw: Error: disconnect failed\n/);
    });
  });

  describe("unsubscribe", () => {
    it("flushes a failing id's unreported count as one warn line and drops its keys", () => {
      // No SessionTick: every poll delivers.
      vi.mocked(mockSdk.getTelemetry).mockReturnValue({ Speed: 100 } as TelemetryData);
      controller.subscribe("keep", vi.fn());
      controller.subscribe(
        "bad",
        subscriber("bad", () => true),
      );
      vi.advanceTimersByTime(TELEMETRY_INTERVAL_MS * 5);

      controller.unsubscribe("bad");

      // The first throw (subscribe's notification) logged; the five polls' were counted.
      expect(reporterLines(lines)).toEqual([
        { level: "error", message: expect.stringMatching(/^bad threw: Error: bad failed\n/) },
        { level: "warn", message: "bad forgotten with 5 times not yet reported (6 times in all)" },
      ]);

      // Dropped: the same id failing again is a first occurrence, logged in full.
      controller.subscribe(
        "bad",
        subscriber("bad", () => true),
      );

      expect(reporterLines(lines).filter((line) => line.level === "error")).toHaveLength(2);
    });
  });

  // The policy's own semantics (every callback reached, then the first error;
  // a held error passing through the controller's work unreported; the
  // controller's own throw held rather than reported) are tested once, on the
  // boundary, in @iracedeck/logger's error-boundary.test.ts. These pin the
  // controller's wiring of it to its entry points.
  describe("the error policy", () => {
    it('under "rethrow", calls every subscriber on a tick and then throws the first error', () => {
      const rethrowing = new SDKController(mockSdk, createRecordingLogger().logger, { onSubscriberError: "rethrow" });
      let failing = false;
      vi.mocked(mockSdk.getTelemetry).mockReturnValue({ Speed: 100 } as TelemetryData);
      rethrowing.subscribe("a", subscriber("a"));
      rethrowing.subscribe(
        "b",
        subscriber("b", () => failing),
      );
      rethrowing.subscribe("c", subscriber("c"));
      rethrowing.subscribe(
        "d",
        subscriber("d", () => failing),
      );
      calls.length = 0;
      failing = true;

      expect(() => vi.advanceTimersByTime(TELEMETRY_INTERVAL_MS)).toThrow("b failed");
      expect(calls).toEqual(["a", "b", "c", "d"]);
    });

    it('under "rethrow", throws a subscriber\'s error out of setReconnectEnabled(false) after every subscriber, and reports nothing', () => {
      const recording = createRecordingLogger();
      const rethrowing = new SDKController(mockSdk, recording.logger, { onSubscriberError: "rethrow" });
      let failing = false;
      rethrowing.subscribe("a", subscriber("a"));
      rethrowing.subscribe(
        "b",
        subscriber("b", () => failing),
      );
      rethrowing.subscribe("c", subscriber("c"));
      calls.length = 0;
      failing = true;

      expect(() => rethrowing.setReconnectEnabled(false)).toThrow("b failed");
      expect(calls).toEqual(["a", "b", "c"]);
      // Thrown, not reported, and never reported a second time as controller work.
      expect(reporterLines(recording.lines)).toEqual([]);
    });

    it('under "rethrow", throws out of subscribe after the new subscriber is in, and it stays subscribed', () => {
      const rethrowing = new SDKController(mockSdk, createRecordingLogger().logger, { onSubscriberError: "rethrow" });
      vi.mocked(mockSdk.getTelemetry).mockReturnValue({ Speed: 100 } as TelemetryData);
      const failing = subscriber("failing", () => true);

      expect(() => rethrowing.subscribe("failing", failing)).toThrow("failing failed");
      // The connect-time delivery and subscribe's own notification both ran.
      expect(failing).toHaveBeenCalledTimes(2);
      expect(vi.getTimerCount()).toBe(2);

      expect(() => vi.advanceTimersByTime(TELEMETRY_INTERVAL_MS)).toThrow("failing failed");
      expect(failing).toHaveBeenCalledTimes(3);
    });

    it('under "rethrow", a throwing disconnect on setReconnectEnabled(false) is thrown only after every subscriber heard of it', () => {
      const rethrowing = new SDKController(mockSdk, createRecordingLogger().logger, { onSubscriberError: "rethrow" });
      let failing = false;
      rethrowing.subscribe("a", subscriber("a"));
      rethrowing.subscribe(
        "b",
        subscriber("b", () => failing),
      );
      rethrowing.subscribe("c", subscriber("c"));
      calls.length = 0;
      failing = true;
      vi.mocked(mockSdk.disconnect).mockImplementationOnce(() => {
        throw new Error("disconnect failed");
      });

      // The disconnect's error first, though b threw too.
      expect(() => rethrowing.setReconnectEnabled(false)).toThrow("disconnect failed");
      expect(calls).toEqual(["a", "b", "c"]);
      expect(rethrowing.getConnectionStatus()).toBe(false);
    });

    it("under \"rethrow\", subscribe throws start's error first, then the read's, then the subscriber's, and always notifies", () => {
      const rethrowing = new SDKController(mockSdk, createRecordingLogger().logger, { onSubscriberError: "rethrow" });
      const failing = subscriber("failing", () => true);
      const readFails = () =>
        vi.mocked(mockSdk.getTelemetry).mockImplementationOnce(() => {
          throw new Error("read failed");
        });

      // start()'s connect throws before its own read, so the next read is subscribe's.
      vi.mocked(mockSdk.connect).mockImplementationOnce(() => {
        throw new Error("connect failed");
      });
      readFails();
      expect(() => rethrowing.subscribe("failing", failing)).toThrow("connect failed");
      expect(failing).toHaveBeenLastCalledWith(null, false);

      // Not the first subscriber: no start, so the read's error leads.
      readFails();
      expect(() => rethrowing.subscribe("second", failing)).toThrow("read failed");
      expect(failing).toHaveBeenCalledTimes(2);

      // A clean read: the subscriber's own error.
      expect(() => rethrowing.subscribe("third", failing)).toThrow("failing failed");
      expect(failing).toHaveBeenCalledTimes(3);
    });

    it('under "rethrow", a throwing disconnect in update() is thrown only after every subscriber heard of it', () => {
      const rethrowing = new SDKController(mockSdk, createRecordingLogger().logger, { onSubscriberError: "rethrow" });
      let failing = false;
      vi.mocked(mockSdk.getTelemetry).mockReturnValue({ SessionTick: 1 } as TelemetryData);
      rethrowing.subscribe("a", subscriber("a"));
      rethrowing.subscribe(
        "b",
        subscriber("b", () => failing),
      );
      rethrowing.subscribe("c", subscriber("c"));
      vi.advanceTimersByTime(TELEMETRY_INTERVAL_MS);
      calls.length = 0;
      failing = true;
      vi.mocked(mockSdk.isConnected).mockReturnValueOnce(true).mockReturnValue(false);
      vi.mocked(mockSdk.disconnect).mockImplementationOnce(() => {
        throw new Error("disconnect failed");
      });

      // The disconnect's error first, though b threw too.
      expect(() => vi.advanceTimersByTime(TELEMETRY_INTERVAL_MS)).toThrow("disconnect failed");
      expect(calls).toEqual(["a", "b", "c"]);
      expect(rethrowing.getConnectionStatus()).toBe(false);
    });

    it('under "rethrow", unsubscribe throws a failing disconnect only after the loops stopped and the state reset', () => {
      const rethrowing = new SDKController(mockSdk, createRecordingLogger().logger, { onSubscriberError: "rethrow" });
      rethrowing.subscribe("only", vi.fn());
      vi.mocked(mockSdk.disconnect).mockImplementationOnce(() => {
        throw new Error("disconnect failed");
      });

      expect(() => rethrowing.unsubscribe("only")).toThrow("disconnect failed");
      expect(vi.getTimerCount()).toBe(0);
      expect(rethrowing.getConnectionStatus()).toBe(false);
    });

    it("by default, throws nothing from any entry point", () => {
      vi.mocked(mockSdk.getTelemetry).mockReturnValue({ Speed: 100 } as TelemetryData);
      const failing = subscriber("failing", () => true);

      expect(() => controller.subscribe("failing", failing)).not.toThrow();
      expect(() => vi.advanceTimersByTime(TELEMETRY_INTERVAL_MS * 10)).not.toThrow();
      expect(() => controller.setReconnectEnabled(false)).not.toThrow();
      vi.mocked(mockSdk.isConnected).mockReturnValue(false);
      expect(() => controller.setReconnectEnabled(true)).not.toThrow();
      expect(() => vi.advanceTimersByTime(2000)).not.toThrow();
      expect(() => controller.unsubscribe("failing")).not.toThrow();
    });
  });

  describe("the log lines a throwing subscriber writes", () => {
    it("writes one error line, one warn summary a minute, and one info line on recovery", () => {
      // No SessionTick, so every 10 ms poll delivers: 100 deliveries a second.
      vi.mocked(mockSdk.getTelemetry).mockReturnValue({ Speed: 100 } as TelemetryData);
      let failing = true;
      controller.subscribe("broken-action", () => {
        if (failing) throw new RangeError(`index ${Math.floor(Date.now() % 64)} out of range`);
      });

      // Ninety seconds of failing on every poll, then seventy of clean ticks.
      // The first throw is the connect-time delivery at t=0, then subscribe's
      // own notification, then one per poll from t=10 ms.
      vi.advanceTimersByTime(90_000);
      failing = false;
      vi.advanceTimersByTime(70_000);

      const reported = reporterLines(lines);
      expect(reported.map((line) => line.level)).toEqual(["error", "warn", "info"]);
      expect(reported[0].message).toMatch(/^broken-action threw: RangeError: index \d+ out of range\n\s+at /);
      // At t=60 s: subscribe's notification plus 6000 polls since the error line.
      expect(reported[1].message).toMatch(
        /^broken-action threw 6001 more times in the last 60s, latest at (?!at )\S.*: RangeError: index \d+ out of range$/,
      );
      // At t=150 s, 60 s after the last throw: 2 + 9000 polls in all.
      expect(reported[2].message).toBe("broken-action recovered: no errors for 60s, after 9002 times in all");
    });
  });
});

describe("SDKController context boundaries (#1656)", () => {
  let mockSdk: IRacingSDK;
  let controller: SDKController;
  let seen: string[];
  let lines: LogLine[];

  const tick = (sessionTick: number, fields: Partial<TelemetryData> = {}): TelemetryData =>
    ({
      SessionTick: sessionTick,
      IsReplayPlaying: false,
      ReplayFrameNum: 0,
      ReplayFrameNumEnd: 1,
      ...fields,
    }) as TelemetryData;

  /** Records every boundary in `seen`. */
  function listen(): void {
    controller.onContextBoundary((boundary) => seen.push(boundary));
  }

  /** Records every subscriber delivery in `seen`, as `sub:tick` / `sub:null`, in one order with the boundaries. */
  function subscribe(): void {
    controller.subscribe("sub", (telemetry) => seen.push(telemetry === null ? "sub:null" : "sub:tick"));
  }

  /** Reads `t` on each of the next `polls` polls. */
  function poll(t: TelemetryData | null, polls = 1): void {
    vi.mocked(mockSdk.getTelemetry).mockReturnValue(t);
    vi.advanceTimersByTime(TELEMETRY_INTERVAL_MS * polls);
  }

  /** The boundaries alone, without the subscriber deliveries. */
  const boundaries = (): string[] => seen.filter((entry) => !entry.startsWith("sub:"));

  beforeEach(() => {
    vi.useFakeTimers();
    mockSdk = createMockSDK();
    const recording = createRecordingLogger();
    lines = recording.lines;
    controller = new SDKController(mockSdk, recording.logger);
    seen = [];
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it("a listener is not a subscriber: registering starts no poll and connects nothing", () => {
    listen();

    expect(vi.getTimerCount()).toBe(0);
    expect(mockSdk.connect).not.toHaveBeenCalled();
  });

  describe("the connection lost", () => {
    beforeEach(() => {
      vi.mocked(mockSdk.getTelemetry).mockReturnValue(tick(1, { SessionNum: 0 }));
      listen();
      subscribe();
      poll(tick(2, { SessionNum: 0 }));
      seen.length = 0;
    });

    it("is told when the poll notices the drop, before any subscriber hears of it", () => {
      // The loop's guard reads connected once more; update()'s own check then reads the drop.
      vi.mocked(mockSdk.isConnected).mockReturnValueOnce(true).mockReturnValue(false);
      poll(null);

      expect(seen).toEqual(["connection-lost", "sub:null"]);
    });

    it("is told when a connect attempt finds iRacing gone, before any subscriber hears of it", () => {
      vi.mocked(mockSdk.isConnected).mockReturnValue(false);
      vi.mocked(mockSdk.connect).mockReturnValue(false);
      vi.mocked(mockSdk.getTelemetry).mockReturnValue(null);
      vi.advanceTimersByTime(2000);

      expect(seen).toEqual(["connection-lost", "sub:null"]);
    });

    it("is told when the app monitor disables reconnecting (iRacing terminated)", () => {
      controller.setReconnectEnabled(false);

      expect(seen).toEqual(["connection-lost", "sub:null"]);
    });

    it("is told when the last subscriber leaves, and the listener stays registered for the next connection", () => {
      controller.unsubscribe("sub");
      expect(seen).toEqual(["connection-lost"]);

      seen.length = 0;
      subscribe();
      controller.unsubscribe("sub");
      expect(boundaries()).toEqual(["connection-lost"]);
    });

    it("is told when the reconnect poll finds the connection dropped though iRacing is back by its connect, before the new connection is used", () => {
      // iRacing dropped and returned between two reconnect polls: the SDK reads
      // the old connection gone, and the connect at once succeeds.
      vi.mocked(mockSdk.isConnected).mockReturnValue(false);
      vi.mocked(mockSdk.connect).mockReturnValue(true);
      vi.mocked(mockSdk.getTelemetry).mockReturnValue(tick(2, { SessionNum: 3 }));
      vi.advanceTimersByTime(2000);

      expect(seen).toEqual(["connection-lost", "sub:null", "sub:tick"]);
      expect(controller.getConnectionStatus()).toBe(true);
    });

    it("starts that new connection with nothing of the old one: no session change, and no tick deduped against the old one", () => {
      vi.mocked(mockSdk.isConnected).mockReturnValue(false);
      vi.mocked(mockSdk.connect).mockReturnValue(true);
      vi.mocked(mockSdk.getTelemetry).mockReturnValue(tick(2, { SessionNum: 3 }));
      vi.advanceTimersByTime(2000);
      vi.mocked(mockSdk.isConnected).mockReturnValue(true);
      seen.length = 0;

      // The same SessionTick as the old connection's last: a carried-over
      // dedupe would swallow it, and the old session (0) would read as changed.
      poll(tick(2, { SessionNum: 3 }));
      poll(tick(3, { SessionNum: 3 }));

      expect(seen).toEqual(["sub:tick", "sub:tick"]);
    });

    it("forgets the session, so the first session after a reconnect is no session change", () => {
      vi.mocked(mockSdk.isConnected).mockReturnValueOnce(true).mockReturnValue(false);
      poll(null);
      vi.mocked(mockSdk.isConnected).mockReturnValue(true);
      vi.mocked(mockSdk.getTelemetry).mockReturnValue(tick(1, { SessionNum: 3 }));
      vi.advanceTimersByTime(2000);
      poll(tick(2, { SessionNum: 3 }));

      expect(controller.getConnectionStatus()).toBe(true);
      expect(boundaries()).toEqual(["connection-lost"]);
    });
  });

  describe("a session change", () => {
    beforeEach(() => {
      vi.mocked(mockSdk.getTelemetry).mockReturnValue(tick(1, { SessionNum: 0 }));
      listen();
      subscribe();
    });

    it("is told on the first read in another session, once", () => {
      poll(tick(2, { SessionNum: 0 }));
      poll(tick(3, { SessionNum: 1 }));
      poll(tick(4, { SessionNum: 1 }), 5);

      expect(boundaries()).toEqual(["session-changed"]);
    });

    it("is told before the subscribers hear the tick", () => {
      poll(tick(2, { SessionNum: 0 }));
      seen.length = 0;
      poll(tick(3, { SessionNum: 1 }));

      expect(seen).toEqual(["session-changed", "sub:tick"]);
    });

    it("is told even on a poll the SessionTick dedupe drops", () => {
      poll(tick(2, { SessionNum: 0 }));
      seen.length = 0;
      poll(tick(2, { SessionNum: 1 }));

      expect(seen).toEqual(["session-changed"]);
    });

    it("is not one when a seek reads -1 and lands in the same session", () => {
      poll(tick(2, { SessionNum: 2 }));
      seen.length = 0;
      poll(tick(3, { SessionNum: -1 }));
      poll(tick(4, { SessionNum: 2 }));

      expect(boundaries()).toEqual([]);
    });

    it("is one when a seek reads -1 and lands in another session", () => {
      poll(tick(2, { SessionNum: 2 }));
      seen.length = 0;
      poll(tick(3, { SessionNum: -1 }));
      poll(tick(4, { SessionNum: 1 }));

      expect(boundaries()).toEqual(["session-changed"]);
    });

    it("is not one for the first session read, nor for reads without the field", () => {
      vi.mocked(mockSdk.getTelemetry).mockReturnValue(tick(1));
      controller.unsubscribe("sub");
      seen.length = 0;
      subscribe();

      poll(tick(2));
      poll(tick(3, { SessionNum: 0 }));
      poll(tick(4));
      poll(tick(5, { SessionNum: 0 }));

      expect(boundaries()).toEqual([]);
    });
  });

  describe("a replay entered or left", () => {
    const replay = (sessionTick: number, frame: number, fields: Partial<TelemetryData> = {}): TelemetryData =>
      tick(sessionTick, { IsReplayPlaying: true, ReplayFrameNum: frame, ReplayFrameNumEnd: 100, ...fields });

    beforeEach(() => {
      vi.mocked(mockSdk.getTelemetry).mockReturnValue(tick(1));
      listen();
      subscribe();
      poll(tick(2));
      seen.length = 0;
    });

    it("is told on the first replay tick, before the subscribers hear it", () => {
      poll(replay(3, 500));

      expect(seen).toEqual(["replay-entered", "sub:tick"]);
    });

    it("follows the debounced state: the blip after a seek is neither, the grace running out is the leave", () => {
      poll(replay(3, 500));
      seen.length = 0;

      // The ~300 ms blip after a seek, then the replay again.
      poll(tick(4), 30);
      poll(replay(5, 800));
      expect(boundaries()).toEqual([]);

      // Left for real: told once the grace has run out on a repeated tick, not before.
      poll(tick(6), 90);
      expect(boundaries()).toEqual([]);
      poll(tick(6), 20);
      expect(boundaries()).toEqual(["replay-left"]);
    });

    it("the plugin's own goToEnd is told as a leave once the first live tick shows it", () => {
      poll(replay(3, 500));
      seen.length = 0;

      controller.noteReplayLeftForLive();
      poll(replay(4, 500));
      expect(boundaries()).toEqual([]);
      poll(tick(5));

      expect(boundaries()).toEqual(["replay-left"]);
    });

    describe("the moment each is told with", () => {
      let moments: Array<[string, number]>;

      beforeEach(() => {
        moments = [];
        controller.onContextBoundary((boundary, passedAtMs) => moments.push([boundary, passedAtMs]));
      });

      /** The `replay-left` moments alone. */
      const leaves = (): Array<[string, number]> => moments.filter(([boundary]) => boundary === "replay-left");

      it("a leave as the grace runs out is told with the first read that no longer showed the replay (#1805)", () => {
        poll(replay(3, 500));
        const lastReplayTick = Date.now();
        poll(tick(4), 120);

        expect(moments).toEqual([
          ["replay-entered", lastReplayTick],
          ["replay-left", lastReplayTick + TELEMETRY_INTERVAL_MS],
        ]);
      });

      it("a blip that shows the replay again starts the interval over: the leave is dated after the last sighting", () => {
        poll(replay(3, 500));
        poll(tick(4), 30);
        poll(replay(5, 800));
        const lastReplayTick = Date.now();
        poll(tick(6), 120);

        expect(leaves()).toEqual([["replay-left", lastReplayTick + TELEMETRY_INTERVAL_MS]]);
      });

      it("a leave after a seek hold of the plugin's own is told with the first read after the hold's end", () => {
        poll(replay(3, 500));
        // Ends between two polls: the read 5 ms later is the first past it.
        controller.noteReplaySeekHold({ remainingMs: 2005, maxPastSightingMs: 10_000 });
        const firstReadAfterHold = Date.now() + 2010;
        poll(tick(4), 400);

        expect(leaves()).toEqual([["replay-left", firstReadAfterHold]]);
      });

      it("a hold set after a read already showed no replay moves the leave past that hold", () => {
        poll(replay(3, 500));
        poll(tick(4), 5);
        controller.noteReplaySeekHold({ remainingMs: 500, maxPastSightingMs: 10_000 });
        const holdEnd = Date.now() + 500;
        poll(tick(4), 200);

        expect(leaves()).toEqual([["replay-left", holdEnd]]);
      });

      it("the plugin's own goToEnd is told with the first read that shows it applied, not the time it was sent", () => {
        poll(replay(3, 500));
        poll(replay(4, 500));
        controller.noteReplayLeftForLive();
        poll(replay(5, 500));
        poll(tick(6));

        expect(leaves()).toEqual([["replay-left", Date.now()]]);
      });

      it("a saved replay left for a live session is told with the read that found the session changed", () => {
        vi.mocked(mockSdk.getSessionInfo).mockReturnValue({ WeekendInfo: { SimMode: "replay" } });
        poll(replay(3, 500));
        // Paused in the saved replay: the flag reads false for a long while.
        poll(tick(4), 300);
        expect(leaves()).toEqual([]);

        vi.mocked(mockSdk.getSessionInfo).mockReturnValue({ WeekendInfo: { SimMode: "full" } });
        poll(tick(5));

        expect(leaves()).toEqual([["replay-left", Date.now()]]);
      });

      it("an enter, a session change and a connection loss are told with the time they were seen", () => {
        poll(replay(3, 500));
        const enteredAt = Date.now();
        poll(replay(4, 500, { SessionNum: 0 }));
        poll(replay(5, 500, { SessionNum: 1 }));
        const changedAt = Date.now();
        vi.advanceTimersByTime(50);
        controller.setReconnectEnabled(false);

        expect(moments).toEqual([
          ["replay-entered", enteredAt],
          ["session-changed", changedAt],
          ["connection-lost", Date.now()],
        ]);
      });
    });

    describe("a boundary not told yet (#1805)", () => {
      it("is pending from the moment the grace runs out until the next fresh read tells the leave", () => {
        poll(replay(3, 500));
        expect(controller.replayBoundaryPending()).toBe(false);

        poll(tick(4), 50);
        expect(controller.replayBoundaryPending()).toBe(false);
        seen.length = 0;

        // The grace runs out on wall time, between two polls.
        vi.setSystemTime(Date.now() + 1000);
        expect(controller.getReplayState().inReplay).toBe(false);
        expect(boundaries()).toEqual([]);
        expect(controller.replayBoundaryPending()).toBe(true);

        poll(tick(4));
        expect(boundaries()).toEqual(["replay-left"]);
        expect(controller.replayBoundaryPending()).toBe(false);
      });

      it("is pending after the plugin's own exit to live drops a held replay, until the next read", () => {
        poll(replay(3, 500));
        poll(tick(4), 5);
        seen.length = 0;

        controller.noteReplayLeftForLive();
        expect(controller.getReplayState().inReplay).toBe(false);
        expect(controller.replayBoundaryPending()).toBe(true);

        poll(tick(4));
        expect(boundaries()).toEqual(["replay-left"]);
        expect(controller.replayBoundaryPending()).toBe(false);
      });

      it("is never pending live, nor after a connection loss", () => {
        expect(controller.replayBoundaryPending()).toBe(false);

        poll(replay(3, 500));
        controller.setReconnectEnabled(false);

        expect(controller.replayBoundaryPending()).toBe(false);
      });
    });

    describe("the director focus across an exit to live (#1805)", () => {
      let camera: CameraCommand;

      beforeEach(() => {
        const native: INativeSDK = {
          startup: vi.fn(),
          shutdown: vi.fn(),
          isConnected: vi.fn(),
          getHeader: vi.fn(),
          getData: vi.fn(),
          waitForData: vi.fn(),
          getSessionInfoStr: vi.fn(),
          getVarHeaderEntry: vi.fn(),
          varNameToIndex: vi.fn(),
          broadcastMsg: vi.fn(),
          sendChatMessage: vi.fn(),
        };

        camera = new CameraCommand(native);
        endFocusAtContextBoundaries(camera, controller);
        poll(replay(3, 500));
      });

      it("ends a focus sent between the last replay tick and the first read that shows the exit", () => {
        // Half a poll after the last replay tick: in the replay or live, nobody knows.
        vi.mocked(mockSdk.getTelemetry).mockReturnValue(tick(4));
        vi.advanceTimersByTime(TELEMETRY_INTERVAL_MS / 2);
        camera.focusOnLeader(1, 0);
        vi.advanceTimersByTime(TELEMETRY_INTERVAL_MS / 2);
        poll(tick(4), 120);

        expect(boundaries()).toContain("replay-left");
        expect(camera.focusModeInEffect()).toBeNull();
      });

      it("keeps a focus sent after a read showed the replay gone: a Focus key pressed live inside the grace", () => {
        poll(tick(4));
        vi.advanceTimersByTime(TELEMETRY_INTERVAL_MS / 2);
        camera.focusOnLeader(1, 0);
        vi.advanceTimersByTime(TELEMETRY_INTERVAL_MS / 2);
        poll(tick(4), 120);

        expect(boundaries()).toContain("replay-left");
        expect(camera.focusModeInEffect()).toBe(CameraFocusMode.FocusAtLeader);
      });

      it("a subscriber arriving once the grace has run out is handed a read whose leave is untold, and can tell", () => {
        camera.focusOnLeader(1, 0);
        poll(tick(4), 50);
        // The grace runs out between two polls, and a subscriber arrives first.
        vi.setSystemTime(Date.now() + 1000);
        vi.mocked(mockSdk.getTelemetry).mockReturnValue(tick(5));
        let atFirstRead: { focus: CameraFocusMode | null; pending: boolean } | undefined;

        controller.subscribe("late", () => {
          atFirstRead ??= { focus: camera.focusModeInEffect(), pending: controller.replayBoundaryPending() };
        });

        // Its read steps nothing (#1759): the focus stands, and the leave reads as pending.
        expect(atFirstRead).toEqual({ focus: CameraFocusMode.FocusAtLeader, pending: true });

        // The next poll tells the leave, whether it reads or not.
        poll(null);
        expect(camera.focusModeInEffect()).toBeNull();
        expect(controller.replayBoundaryPending()).toBe(false);
      });

      it("a null poll that commits the return after a seek hold no read outlasted tells it with its own time", () => {
        const moments: number[] = [];

        controller.onContextBoundary((boundary, passedAtMs) => {
          if (boundary === "replay-left") moments.push(passedAtMs);
        });
        // One read without the replay, then a hold of the plugin's own, then
        // nothing but null reads: no read came after the hold's end.
        poll(tick(4));
        controller.noteReplaySeekHold({ remainingMs: 500, maxPastSightingMs: 10_000 });
        vi.mocked(mockSdk.getTelemetry).mockReturnValue(null);
        vi.advanceTimersByTime(1000);
        camera.focusOnLeader(1, 0);
        poll(null, 60);

        // The grace ran out 1500 ms after the hold was set, on a null poll.
        expect(moments).toHaveLength(1);
        expect(moments[0]).toBeGreaterThan(Date.now() - 600);
        expect(camera.focusModeInEffect()).toBeNull();
      });
    });

    it("a replay open at a disconnect is no leave of its own: the connection loss covers it", () => {
      poll(replay(3, 500));
      seen.length = 0;

      controller.setReconnectEnabled(false);

      expect(boundaries()).toEqual(["connection-lost"]);
    });
  });

  describe("subscribe's own first read steps nothing (#1759), and the next poll tells what it crossed (#1805)", () => {
    beforeEach(() => {
      vi.mocked(mockSdk.getTelemetry).mockReturnValue(tick(1, { SessionNum: 0 }));
      listen();
      subscribe();
      poll(tick(2, { SessionNum: 0 }));
      seen.length = 0;
    });

    /** Subscribes a second subscriber, recorded as `late:tick` / `late:null`. */
    function subscribeLate(): void {
      controller.subscribe("late", (telemetry) => seen.push(telemetry === null ? "late:null" : "late:tick"));
    }

    it("a session change it shows is told on the next poll, which read nothing, before any subscriber hears that poll", () => {
      vi.mocked(mockSdk.getTelemetry).mockReturnValue(tick(3, { SessionNum: 1 }));
      subscribeLate();

      expect(seen).toEqual(["late:tick"]);

      // It took the buffer: the poll reads null and processes it as its own.
      poll(null);
      expect(seen).toEqual(["late:tick", "session-changed", "sub:tick", "late:tick"]);

      // The poll that reads the same session next tells it no second time.
      poll(tick(4, { SessionNum: 1 }));
      expect(seen.filter((entry) => entry === "session-changed")).toHaveLength(1);
    });

    it("a replay left whose grace ran out since the last poll is pending at that read, and told on the next poll", () => {
      poll(tick(3, { IsReplayPlaying: true, ReplayFrameNum: 500, ReplayFrameNumEnd: 100 }));
      poll(tick(4), 5);
      seen.length = 0;
      vi.setSystemTime(Date.now() + 1000);
      vi.mocked(mockSdk.getTelemetry).mockReturnValue(tick(5));

      subscribeLate();

      expect(seen).toEqual(["late:tick"]);
      expect(controller.replayBoundaryPending()).toBe(true);

      poll(null);

      expect(seen.slice(0, 2)).toEqual(["late:tick", "replay-left"]);
      expect(controller.replayBoundaryPending()).toBe(false);
    });

    it("is not stepped with no telemetry, nor before the controller holds a connection", () => {
      vi.mocked(mockSdk.getTelemetry).mockReturnValue(null);
      subscribeLate();
      expect(seen).toEqual(["late:null"]);

      // A fresh controller whose connect fails: the SDK still hands out a read.
      const offline = createMockSDK();
      vi.mocked(offline.connect).mockReturnValue(false);
      vi.mocked(offline.isConnected).mockReturnValue(false);
      vi.mocked(offline.getTelemetry).mockReturnValue(
        tick(1, { IsReplayPlaying: true, ReplayFrameNum: 500, ReplayFrameNumEnd: 100 }),
      );
      const unconnected = new SDKController(offline);
      const told: string[] = [];

      unconnected.onContextBoundary((boundary) => told.push(boundary));
      unconnected.subscribe("sub", () => {});

      expect(told).toEqual([]);
      expect(unconnected.getReplayState().inReplay).toBe(false);
      unconnected.unsubscribe("sub");
    });

    it('under "rethrow", a boundary listener cannot throw out of subscribe: that read tells no boundary', () => {
      const rethrowing = new SDKController(mockSdk, createRecordingLogger().logger, { onSubscriberError: "rethrow" });
      const heard = vi.fn();

      vi.mocked(mockSdk.getTelemetry).mockReturnValue(tick(1, { SessionNum: 0 }));
      rethrowing.subscribe("first", () => {});
      rethrowing.onContextBoundary(() => {
        throw new Error("listener failed");
      });
      vi.mocked(mockSdk.getTelemetry).mockReturnValue(tick(2, { SessionNum: 1 }));

      expect(() => rethrowing.subscribe("second", heard)).not.toThrow();
      expect(heard).toHaveBeenCalledTimes(1);
    });
  });

  it("the returned function removes the listener", () => {
    const listener = vi.fn();
    const remove = controller.onContextBoundary(listener);
    subscribe();

    remove();
    controller.unsubscribe("sub");

    expect(listener).not.toHaveBeenCalled();
  });

  it("a listener's throw is reported under its own id and stops neither another listener nor the subscribers", () => {
    vi.mocked(mockSdk.getTelemetry).mockReturnValue(tick(1));
    controller.onContextBoundary(() => {
      throw new Error("listener failed");
    });
    listen();
    subscribe();
    seen.length = 0;

    expect(() => controller.setReconnectEnabled(false)).not.toThrow();

    expect(seen).toEqual(["connection-lost", "sub:null"]);
    const reported = reporterLines(lines).filter((line) => line.level === "error");
    expect(reported).toHaveLength(1);
    expect(reported[0].message).toMatch(/^controller:context-boundary:0 threw: Error: listener failed\n/);
  });

  it("under rethrow, a listener's throw leaves the entry point once every subscriber heard of the change", () => {
    const rethrowing = new SDKController(mockSdk, undefined, { onSubscriberError: "rethrow" });
    vi.mocked(mockSdk.getTelemetry).mockReturnValue(tick(1));
    rethrowing.onContextBoundary(() => {
      throw new Error("listener failed");
    });
    const subscriber = vi.fn();
    rethrowing.subscribe("sub", subscriber);
    subscriber.mockClear();

    expect(() => rethrowing.setReconnectEnabled(false)).toThrow("listener failed");

    expect(subscriber).toHaveBeenCalledWith(null, false);
    expect(rethrowing.getConnectionStatus()).toBe(false);
  });
});

describe("SDKController pause state (#1759)", () => {
  let mockSdk: IRacingSDK;
  let controller: SDKController;
  /** Pause edges, boundaries and subscriber deliveries, in the one order they happened. */
  let seen: string[];
  let lines: LogLine[];

  /** Polls in the threshold: the 50th poll after an advance is the one 500 ms later. */
  const POLLS_TO_PAUSE = SIM_PAUSE_THRESHOLD_MS / TELEMETRY_INTERVAL_MS;

  const tick = (sessionTick: number, fields: Partial<TelemetryData> = {}): TelemetryData =>
    ({ SessionTick: sessionTick, ...fields }) as TelemetryData;

  /** Records every pause edge in `seen` as `pause:true` / `pause:false`. */
  function listen(): void {
    controller.onPauseChange((paused) => seen.push(`pause:${paused}`));
  }

  /** Records every boundary in `seen`. */
  function listenBoundaries(): void {
    controller.onContextBoundary((boundary) => seen.push(boundary));
  }

  /** Records every subscriber delivery in `seen`, as `sub:<SessionTick>` / `sub:null`. */
  function subscribe(): void {
    controller.subscribe("sub", (telemetry) =>
      seen.push(telemetry === null ? "sub:null" : `sub:${telemetry.SessionTick}`),
    );
  }

  /** Reads `t` on each of the next `polls` polls. */
  function poll(t: TelemetryData | null, polls = 1): void {
    vi.mocked(mockSdk.getTelemetry).mockReturnValue(t);
    vi.advanceTimersByTime(TELEMETRY_INTERVAL_MS * polls);
  }

  const pauses = (): string[] => seen.filter((entry) => entry.startsWith("pause:"));

  /** Connects reading tick 1, then reads tick 2 on the first poll, so a re-delivery has a read to deliver. */
  function connectRunning(): void {
    vi.mocked(mockSdk.getTelemetry).mockReturnValue(tick(1));
    subscribe();
    poll(tick(2));
  }

  /** From `connectRunning`: the sim stops at tick 2, and the poll 500 ms after its advance reads it paused. */
  function pauseOnFrozenTick(): void {
    poll(tick(2), POLLS_TO_PAUSE);
  }

  beforeEach(() => {
    vi.useFakeTimers();
    mockSdk = createMockSDK();
    const recording = createRecordingLogger();
    lines = recording.lines;
    controller = new SDKController(mockSdk, recording.logger);
    seen = [];
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it("satisfies SimPauseSource", () => {
    expectTypeOf<SDKController>().toExtend<SimPauseSource>();
  });

  it("a listener is not a subscriber: registering starts no poll and connects nothing", () => {
    listen();

    expect(vi.getTimerCount()).toBe(0);
    expect(mockSdk.connect).not.toHaveBeenCalled();
  });

  it("starts running, and getPauseState reports each change with the poll that decided it", () => {
    listen();
    connectRunning();
    const advancedAt = Date.now();
    expect(controller.getPauseState()).toEqual({
      paused: false,
      sinceMs: null,
      lastTick: 2,
      lastAdvanceAt: advancedAt,
    });

    poll(tick(2), POLLS_TO_PAUSE - 1);
    expect(controller.getPauseState().paused).toBe(false);

    poll(tick(2));
    expect(controller.getPauseState()).toEqual({
      paused: true,
      sinceMs: advancedAt + SIM_PAUSE_THRESHOLD_MS,
      lastTick: 2,
      lastAdvanceAt: advancedAt,
    });

    poll(tick(3));
    expect(controller.getPauseState()).toEqual({
      paused: false,
      sinceMs: Date.now(),
      lastTick: 3,
      lastAdvanceAt: Date.now(),
    });
  });

  it("tells each edge once, with the moment it was decided", () => {
    const moments: Array<[boolean, number]> = [];
    controller.onPauseChange((paused, atMs) => moments.push([paused, atMs]));
    connectRunning();

    pauseOnFrozenTick();
    const pausedAt = Date.now();
    poll(tick(2), 200);
    poll(null, 100);
    poll(tick(3));
    const resumedAt = Date.now();
    poll(tick(4), 10);

    expect(moments).toEqual([
      [true, pausedAt],
      [false, resumedAt],
    ]);
  });

  it("tells a pause on a frozen tick, which the dedupe delivers to nobody", () => {
    listen();
    connectRunning();
    poll(tick(2), POLLS_TO_PAUSE - 1);
    seen.length = 0;

    poll(tick(2));

    expect(seen).toEqual(["pause:true"]);
  });

  it("tells a pause before the re-delivery on the null read that crosses the threshold", () => {
    listen();
    connectRunning();
    poll(null, POLLS_TO_PAUSE - 1);
    seen.length = 0;

    poll(null);

    expect(seen).toEqual(["pause:true", "sub:2"]);
  });

  it("tells a resume before the subscribers hear the advancing tick", () => {
    listen();
    connectRunning();
    pauseOnFrozenTick();
    seen.length = 0;

    poll(tick(3));

    expect(seen).toEqual(["pause:false", "sub:3"]);
  });

  it("tells a resume before a context boundary the same read crosses", () => {
    listen();
    listenBoundaries();
    vi.mocked(mockSdk.getTelemetry).mockReturnValue(tick(1, { SessionNum: 0 }));
    subscribe();
    poll(tick(2, { SessionNum: 0 }), POLLS_TO_PAUSE + 1);
    expect(pauses()).toEqual(["pause:true"]);
    seen.length = 0;

    poll(tick(3, { SessionNum: 1 }));

    expect(seen).toEqual(["pause:false", "session-changed", "sub:3"]);
  });

  it("does not pause on a poll that comes 2 s late with an advanced read: a stall of the plugin's own thread", () => {
    listen();
    connectRunning();

    // No poll ran for 2 s; the sim kept going meanwhile.
    vi.setSystemTime(Date.now() + 2000);
    poll(tick(122));

    expect(pauses()).toEqual([]);
    expect(controller.getPauseState().paused).toBe(false);
  });

  it("never pauses on reads without SessionTick", () => {
    listen();
    vi.mocked(mockSdk.getTelemetry).mockReturnValue({ Speed: 1 } as TelemetryData);
    subscribe();
    poll({ Speed: 1 } as TelemetryData, 200);
    poll(null, 100);

    expect(pauses()).toEqual([]);
  });

  it("reads a sim already paused at the connect as paused half a second later: the first read is an advance", () => {
    listen();
    vi.mocked(mockSdk.getTelemetry).mockReturnValue(tick(500));
    subscribe();

    poll(tick(500), POLLS_TO_PAUSE - 1);
    expect(pauses()).toEqual([]);
    poll(tick(500));

    expect(pauses()).toEqual(["pause:true"]);
  });

  describe("a read made off the poll", () => {
    it("keeps a running sim running though it takes every buffer from the poll", () => {
      listen();
      connectRunning();

      // Keys reading telemetry between polls take each new buffer; the poll reads null.
      for (let sessionTick = 3; sessionTick < 200; sessionTick++) {
        vi.mocked(mockSdk.getTelemetry).mockReturnValueOnce(tick(sessionTick));
        controller.getCurrentTelemetry();
        poll(null);
      }

      expect(pauses()).toEqual([]);
    });

    it("ends a pause on the next poll, which tells it before its re-delivery of that read", () => {
      listen();
      connectRunning();
      pauseOnFrozenTick();
      seen.length = 0;

      vi.mocked(mockSdk.getTelemetry).mockReturnValueOnce(tick(3));
      controller.getCurrentTelemetry();
      expect(seen).toEqual([]);
      poll(null);

      expect(seen).toEqual(["pause:false", "sub:3"]);
    });

    it("tells the resume before the subscribers hear an advancing read it took, though no poll ran for 600 ms after it", () => {
      // #1759 review: the poll processes the read it missed, at the poll's own
      // time, so a stall between the two cannot measure the threshold from the
      // read and re-deliver the advance with the pause still standing.
      listen();
      connectRunning();
      pauseOnFrozenTick();
      seen.length = 0;

      vi.mocked(mockSdk.getTelemetry).mockReturnValueOnce(tick(3));
      controller.getCurrentTelemetry();
      // A main-thread stall: no poll runs for 600 ms after the read.
      vi.setSystemTime(Date.now() + 600);
      poll(null);

      expect(seen).toEqual(["pause:false", "sub:3"]);
      expect(controller.getPauseState()).toMatchObject({ paused: false, lastTick: 3, lastAdvanceAt: Date.now() });
    });

    it("tells the resume before the subscribers hear a new subscriber's advancing first read, though no poll ran for 600 ms after it", () => {
      listen();
      connectRunning();
      pauseOnFrozenTick();
      seen.length = 0;

      vi.mocked(mockSdk.getTelemetry).mockReturnValueOnce(tick(3));
      controller.subscribe("late", () => undefined);
      vi.setSystemTime(Date.now() + 600);
      poll(null);

      expect(seen).toEqual(["pause:false", "sub:3"]);
    });

    it("decides and records nothing itself: the pause state is as the last poll left it", () => {
      listen();
      connectRunning();
      const before = controller.getPauseState();

      vi.mocked(mockSdk.getTelemetry).mockReturnValueOnce(tick(3));
      controller.getCurrentTelemetry();

      expect(controller.getPauseState()).toBe(before);
    });

    it("control: is dropped when the poll reads a newer buffer, which alone is stepped and delivered", () => {
      listen();
      listenBoundaries();
      connectRunning();
      seen.length = 0;

      vi.mocked(mockSdk.getTelemetry).mockReturnValueOnce(tick(3, { IsReplayPlaying: true }));
      controller.getCurrentTelemetry();
      poll(tick(4));
      poll(null);

      expect(seen).toEqual(["sub:4", "sub:4"]);
      expect(controller.getReplayState().inReplay).toBe(false);
    });

    it("is forgotten with the connection: the poll after a reset does not process it", () => {
      listenBoundaries();
      connectRunning();

      vi.mocked(mockSdk.getTelemetry).mockReturnValueOnce(tick(3, { IsReplayPlaying: true }));
      controller.getCurrentTelemetry();
      controller.setReconnectEnabled(false);
      seen.length = 0;

      // The SDK still reads connected, so the poll runs and reads null.
      poll(null);

      expect(seen).toEqual([]);
      expect(controller.getReplayState().inReplay).toBe(false);
    });

    it("made while disconnected, is forgotten at the connect, whose own read is the one stepped", () => {
      vi.mocked(mockSdk.getTelemetry).mockReturnValue(tick(9));
      controller.getCurrentTelemetry();
      expect(controller.getPauseState()).toEqual({ paused: false, sinceMs: null, lastTick: null, lastAdvanceAt: null });

      // The connect reads tick 1; the subscribe-time read and the poll read null.
      vi.mocked(mockSdk.getTelemetry).mockReturnValueOnce(tick(1)).mockReturnValue(null);
      subscribe();
      poll(null);

      expect(controller.getPauseState()).toMatchObject({ lastTick: 1 });
    });
  });

  describe("a disconnect while paused", () => {
    beforeEach(() => {
      listen();
      listenBoundaries();
      connectRunning();
      pauseOnFrozenTick();
      seen.length = 0;
    });

    it("tells running before connection-lost and before the subscribers' null, when the poll notices the drop", () => {
      // The loop's guard reads connected once more; update()'s own check then reads the drop.
      vi.mocked(mockSdk.isConnected).mockReturnValueOnce(true).mockReturnValue(false);
      poll(null);

      expect(seen).toEqual(["pause:false", "connection-lost", "sub:null"]);
    });

    it("tells running before connection-lost when the app monitor disables reconnecting", () => {
      controller.setReconnectEnabled(false);

      expect(seen).toEqual(["pause:false", "connection-lost", "sub:null"]);
      expect(controller.getPauseState()).toEqual({
        paused: false,
        sinceMs: Date.now(),
        lastTick: null,
        lastAdvanceAt: null,
      });
    });

    it("tells running before connection-lost when a connect attempt finds iRacing gone", () => {
      vi.mocked(mockSdk.isConnected).mockReturnValue(false);
      vi.mocked(mockSdk.connect).mockReturnValue(false);
      vi.mocked(mockSdk.getTelemetry).mockReturnValue(null);
      vi.advanceTimersByTime(2000);

      expect(seen).toEqual(["pause:false", "connection-lost", "sub:null"]);
    });

    it("tells running before connection-lost when the last subscriber leaves", () => {
      controller.unsubscribe("sub");

      expect(seen).toEqual(["pause:false", "connection-lost"]);
    });
  });

  it("a disconnect while running tells no pause edge", () => {
    listen();
    listenBoundaries();
    connectRunning();
    seen.length = 0;

    controller.setReconnectEnabled(false);

    expect(seen).toEqual(["connection-lost", "sub:null"]);
  });

  // Amended 2026-11-30, from the test drive: getting out of the car loads the
  // garage view, whose load stalled SessionTick for about 0.9 s right after the
  // replay-entered boundary, which read as a pause and cut a fresh connect's
  // radio check. The rule now decides only while the debounced state reads live.
  describe("out of the live view (amended 2026-11-30)", () => {
    const live = (sessionTick: number): TelemetryData => tick(sessionTick, { IsReplayPlaying: false });
    const garage = (sessionTick: number): TelemetryData => tick(sessionTick, { IsReplayPlaying: true });

    /** Connects live at tick 1 and reads ticks 2 and 3 on the next polls, then forgets what was seen. */
    function connectLive(): void {
      vi.mocked(mockSdk.getTelemetry).mockReturnValue(live(1));
      subscribe();
      poll(live(2));
      poll(live(3));
      seen.length = 0;
    }

    beforeEach(() => {
      listen();
      listenBoundaries();
    });

    it("tells no pause for the garage load of the 2026-11-30 log: replay-entered, then SessionTick frozen for 900 ms", () => {
      connectLive();

      // Enter/Exit/Tow: the first garage read, then 900 ms of the same tick.
      poll(garage(4));
      poll(garage(4), 900 / TELEMETRY_INTERVAL_MS);
      // The garage view loaded: the clock runs again.
      poll(garage(5));

      expect(seen).toEqual(["replay-entered", "sub:4", "sub:5"]);
      expect(pauses()).toEqual([]);
      expect(controller.getPauseState().paused).toBe(false);
    });

    it("control: the same 900 ms stall in the live view, a pause by hand, is told at 500 ms", () => {
      connectLive();
      const frozenAt = Date.now();

      poll(live(3), POLLS_TO_PAUSE - 1);
      expect(pauses()).toEqual([]);

      poll(live(3));
      expect(seen).toEqual(["pause:true"]);
      expect(Date.now() - frozenAt).toBe(SIM_PAUSE_THRESHOLD_MS);

      poll(live(3), 400 / TELEMETRY_INTERVAL_MS);
      expect(pauses()).toEqual(["pause:true"]);
    });

    it("tells no pause on null reads in the garage: a null read decides with the view as last stepped", () => {
      connectLive();
      poll(garage(4));
      seen.length = 0;

      poll(null, 900 / TELEMETRY_INTERVAL_MS);

      expect(pauses()).toEqual([]);
      expect(seen.every((entry) => entry === "sub:4")).toBe(true);
    });

    it("tells no pause to a sim connected straight into the garage, however long its clock stands still", () => {
      vi.mocked(mockSdk.getTelemetry).mockReturnValue(garage(500));
      subscribe();

      poll(garage(500), 3 * POLLS_TO_PAUSE);

      expect(pauses()).toEqual([]);
      expect(seen.filter((entry) => !entry.startsWith("sub:"))).toEqual(["replay-entered"]);
    });

    describe("a pause, then the live view left", () => {
      beforeEach(() => {
        connectLive();
        poll(live(3), POLLS_TO_PAUSE);
        expect(seen).toEqual(["pause:true"]);
        seen.length = 0;
      });

      it("delivers the frozen-tick read that leaves the view, past the dedupe, after running and replay-entered", () => {
        // What the subscribers are handed, so the translator can see the view left.
        const flags: Array<boolean | undefined> = [];
        controller.subscribe("flags", (telemetry) => flags.push(telemetry?.IsReplayPlaying));
        flags.length = 0;

        poll(garage(3));

        expect(seen).toEqual(["pause:false", "replay-entered", "sub:3"]);
        expect(flags).toEqual([true]);
        expect(controller.getPauseState()).toMatchObject({ paused: false, sinceMs: Date.now() });

        // Still frozen in the garage: the dedupe holds again, nothing more.
        poll(garage(3), 3 * POLLS_TO_PAUSE);
        expect(seen).toEqual(["pause:false", "replay-entered", "sub:3"]);
        expect(flags).toEqual([true]);
      });

      it("re-delivers that read on a null poll after it, as any delivered read", () => {
        const flags: Array<boolean | undefined> = [];
        controller.subscribe("flags", (telemetry) => flags.push(telemetry?.IsReplayPlaying));
        poll(garage(3));
        flags.length = 0;

        poll(null);

        expect(flags).toEqual([true]);
      });

      it("tells running before the replay-entered boundary and before the subscribers hear the tick", () => {
        poll(garage(4));

        expect(seen).toEqual(["pause:false", "replay-entered", "sub:4"]);
      });
    });

    it("delivers a frozen-tick read that leaves the view while running, once, past the dedupe, after replay-entered", () => {
      // Nothing was paused, so nothing told the engines anything: only the
      // translator, hearing this read, can publish the leave and its teardown.
      connectLive();

      poll(garage(3));

      expect(seen).toEqual(["replay-entered", "sub:3"]);

      // Still frozen in the same view: the dedupe holds again.
      poll(garage(3), 3 * POLLS_TO_PAUSE);
      expect(seen).toEqual(["replay-entered", "sub:3"]);
    });

    it("delivers a frozen-tick read that returns to the live view, once, past the dedupe, after replay-left", () => {
      connectLive();
      poll(garage(4));
      poll(garage(4), 50);
      seen.length = 0;

      let polls = 0;

      while (!seen.includes("replay-left")) {
        poll(live(4));
        polls++;

        if (polls > 2 * (REPLAY_EXIT_GRACE_MS / TELEMETRY_INTERVAL_MS)) throw new Error("the replay was never left");
      }

      expect(seen).toEqual(["replay-left", "sub:4"]);

      // The same frozen tick in the same view is deduped again.
      poll(live(4), POLLS_TO_PAUSE - 1);
      expect(seen).toEqual(["replay-left", "sub:4"]);
    });

    it("control: a repeated tick within one view is deduped, in the live view and in the garage", () => {
      connectLive();
      poll(live(3), 10);
      expect(seen).toEqual([]);

      poll(garage(4));
      seen.length = 0;
      poll(garage(4), 10);
      expect(seen).toEqual([]);
    });

    describe("a read made off the poll in the garage (#1759 review)", () => {
      it("tells no pause when it took the first garage read and the clock then stands still: the next poll steps the view with it", () => {
        connectLive();

        // A key's read takes the first garage buffer; the load then stalls the
        // clock, so every poll reads null. The first of them processes the
        // read it missed, so the view is the garage's from then on.
        vi.mocked(mockSdk.getTelemetry).mockReturnValueOnce(garage(4));
        controller.getCurrentTelemetry();
        poll(null, 900 / TELEMETRY_INTERVAL_MS);

        expect(pauses()).toEqual([]);
        expect(controller.getReplayState().inReplay).toBe(true);
        expect(seen.filter((entry) => !entry.startsWith("sub:"))).toEqual(["replay-entered"]);
        expect(controller.getPauseState()).toMatchObject({ paused: false, lastTick: null, lastAdvanceAt: null });
      });

      it("tells no pause when a new subscriber's first read is the garage read, which the next poll steps", () => {
        connectLive();

        vi.mocked(mockSdk.getTelemetry).mockReturnValueOnce(garage(4));
        controller.subscribe("late", () => undefined);
        poll(null, 900 / TELEMETRY_INTERVAL_MS);

        expect(pauses()).toEqual([]);
        expect(controller.getReplayState().inReplay).toBe(true);
        expect(seen.filter((entry) => !entry.startsWith("sub:"))).toEqual(["replay-entered"]);
      });

      it("decides and tells nothing itself: the next poll steps it, telling running, then replay-entered, then the subscribers", () => {
        connectLive();
        poll(live(3), POLLS_TO_PAUSE);
        expect(pauses()).toEqual(["pause:true"]);
        seen.length = 0;

        vi.mocked(mockSdk.getTelemetry).mockReturnValueOnce(garage(3));
        controller.getCurrentTelemetry();
        expect(seen).toEqual([]);
        expect(controller.getPauseState().paused).toBe(true);
        expect(controller.getReplayState().inReplay).toBe(false);

        poll(null);
        expect(seen).toEqual(["pause:false", "replay-entered", "sub:3"]);
        expect(controller.getReplayState().inReplay).toBe(true);
      });

      it("a new subscriber's first read in the garage, frozen tick, a pause standing: the next poll tells running, then replay-entered, then the subscribers", () => {
        // #1759 review: the poll must step the replay state with the read it
        // missed, or the translator (which reads the debounced view, not the
        // read's own flag) publishes no live-view edge and no teardown, and the
        // radar's restart on the resume runs over the garage.
        connectLive();
        poll(live(3), POLLS_TO_PAUSE);
        expect(pauses()).toEqual(["pause:true"]);

        vi.mocked(mockSdk.getTelemetry).mockReturnValueOnce(garage(3));
        controller.subscribe("late", () => undefined);
        seen.length = 0;

        poll(null);

        expect(seen).toEqual(["pause:false", "replay-entered", "sub:3"]);
        expect(controller.getReplayState().inReplay).toBe(true);
      });

      it("caches a new subscriber's first read, so the null poll that ends a pause delivers that garage read, not the older live one", () => {
        connectLive();
        poll(live(3), POLLS_TO_PAUSE);
        expect(pauses()).toEqual(["pause:true"]);
        seen.length = 0;

        vi.mocked(mockSdk.getTelemetry).mockReturnValueOnce(garage(4));
        controller.subscribe("late", () => undefined);
        seen.length = 0;

        poll(null);
        expect(seen).toEqual(["pause:false", "replay-entered", "sub:4"]);
      });

      it("a later null poll re-delivers the processed read without stepping it again: no second boundary, no second replay step", () => {
        connectLive();
        vi.mocked(mockSdk.getTelemetry).mockReturnValueOnce(garage(4));
        controller.getCurrentTelemetry();
        poll(null);
        expect(seen).toEqual(["replay-entered", "sub:4"]);
        // Every replay step reads the session info once; a re-delivery reads none.
        const steps = vi.mocked(mockSdk.getSessionInfo).mock.calls.length;
        seen.length = 0;

        poll(null, 50);

        expect(seen).toEqual(Array.from({ length: 50 }, () => "sub:4"));
        expect(vi.mocked(mockSdk.getSessionInfo).mock.calls.length).toBe(steps);
      });

      it("control: back in the live view the rule counts from the next live advance", () => {
        connectLive();
        vi.mocked(mockSdk.getTelemetry).mockReturnValueOnce(garage(4));
        controller.getCurrentTelemetry();
        poll(null, 10);
        expect(controller.getReplayState().inReplay).toBe(true);

        // Back in the car at tick 5, the clock then standing still: the replay
        // state holds the garage view for its exit grace, and the read that
        // returns to the live view is the advance the half second counts from.
        let polls = 0;

        while (!seen.includes("replay-left")) {
          poll(live(5));
          polls++;

          if (polls > 2 * (REPLAY_EXIT_GRACE_MS / TELEMETRY_INTERVAL_MS)) throw new Error("the replay was never left");
        }

        const advancedAt = Date.now();
        expect(pauses()).toEqual([]);
        poll(live(5), POLLS_TO_PAUSE);

        expect(pauses()).toEqual(["pause:true"]);
        expect(controller.getPauseState().sinceMs).toBe(advancedAt + SIM_PAUSE_THRESHOLD_MS);
      });
    });

    it("counts the half second from the return to the live view, not from a stall begun in the garage", () => {
      connectLive();
      poll(garage(4));
      poll(garage(4), 50);
      seen.length = 0;

      // Back in the car with the clock still frozen: the replay state holds the
      // view for its exit grace, then reads live.
      let polls = 0;

      while (!seen.includes("replay-left")) {
        poll(live(4));
        polls++;

        if (polls > 2 * (REPLAY_EXIT_GRACE_MS / TELEMETRY_INTERVAL_MS)) throw new Error("the replay was never left");
      }

      const returnedAt = Date.now();

      // The read that returns to the view crosses a boundary, so it passes the dedupe.
      expect(seen).toEqual(["replay-left", "sub:4"]);

      poll(live(4), POLLS_TO_PAUSE - 1);
      expect(pauses()).toEqual([]);

      poll(live(4));
      expect(seen).toEqual(["replay-left", "sub:4", "pause:true"]);
      expect(Date.now() - returnedAt).toBe(SIM_PAUSE_THRESHOLD_MS);
    });

    describe("a return to the live view that only null polls see (#1759 review)", () => {
      /** Polls in the exit grace: the 100th poll after the last replay sighting is the one it runs out on. */
      const GRACE_POLLS = REPLAY_EXIT_GRACE_MS / TELEMETRY_INTERVAL_MS;
      let sightedAt: number;
      let moments: Array<[string, number]>;
      /** Each delivery's debounced view, read inside the delivery as the translator reads it. */
      let views: boolean[];

      const boundariesSeen = (): string[] =>
        seen.filter((entry) => !entry.startsWith("sub:") && !entry.startsWith("pause:"));

      /**
       * From `connectLive`: the garage at tick 4, then one fresh read back in
       * the car on the same frozen tick, which starts the exit grace from the
       * garage read. Every poll after it reads null until a case says
       * otherwise.
       */
      function returnFromTheGarage(): void {
        connectLive();
        controller.onContextBoundary((boundary, passedAtMs) => moments.push([boundary, passedAtMs]));
        controller.subscribe("views", () => views.push(controller.getReplayState().inReplay));
        poll(garage(4));
        sightedAt = Date.now();
        poll(live(4));
        vi.mocked(mockSdk.getTelemetry).mockReturnValue(null);
        seen.length = 0;
        moments.length = 0;
        views.length = 0;
      }

      beforeEach(() => {
        moments = [];
        views = [];
      });

      it("tells replay-left on the null poll the grace runs out on, then a pause 500 ms after that return, before the re-delivery", () => {
        returnFromTheGarage();

        poll(null, GRACE_POLLS - 2);
        expect(boundariesSeen()).toEqual([]);
        expect(views.every((inReplay) => inReplay)).toBe(true);
        seen.length = 0;
        views.length = 0;

        // The grace runs out on this poll: the return is committed here, for
        // the boundaries, the pause rule and the translator's read alike.
        poll(null);
        const returnedAt = Date.now();

        expect(returnedAt - sightedAt).toBe(REPLAY_EXIT_GRACE_MS);
        expect(seen).toEqual(["replay-left", "sub:4"]);
        // Dated at the first read that no longer showed the garage, the one
        // poll after the last that did (#1805), not at that sighting.
        expect(moments).toEqual([["replay-left", sightedAt + TELEMETRY_INTERVAL_MS]]);
        expect(views).toEqual([false]);
        expect(controller.getPauseState()).toEqual({
          paused: false,
          sinceMs: null,
          lastTick: 4,
          lastAdvanceAt: returnedAt,
        });

        poll(null, POLLS_TO_PAUSE - 1);
        expect(pauses()).toEqual([]);
        expect(views.every((inReplay) => !inReplay)).toBe(true);
        seen.length = 0;

        poll(null);

        expect(seen).toEqual(["pause:true", "sub:4"]);
        expect(Date.now() - returnedAt).toBe(SIM_PAUSE_THRESHOLD_MS);
        expect(views.every((inReplay) => !inReplay)).toBe(true);
      });

      it("a fresh read of the same frozen tick after that return is no advance: the pause still comes 500 ms after the return", () => {
        returnFromTheGarage();
        poll(null, GRACE_POLLS - 1);
        const returnedAt = Date.now();
        expect(moments).toEqual([["replay-left", sightedAt + TELEMETRY_INTERVAL_MS]]);

        poll(live(4), 20);
        poll(null, POLLS_TO_PAUSE - 21);
        expect(pauses()).toEqual([]);

        poll(null);

        expect(pauses()).toEqual(["pause:true"]);
        expect(Date.now() - returnedAt).toBe(SIM_PAUSE_THRESHOLD_MS);
        expect(moments).toEqual([["replay-left", sightedAt + TELEMETRY_INTERVAL_MS]]);
      });

      it("commits a return the plugin's own goToEnd made on the next null poll, told with the time it was sent", () => {
        returnFromTheGarage();
        controller.noteReplayLeftForLive();
        const sentAt = Date.now();

        poll(null);

        expect(seen).toEqual(["replay-left", "sub:4"]);
        expect(moments).toEqual([["replay-left", sentAt]]);
        expect(views).toEqual([false]);
      });

      it("a seek hold after that return revives no replay: the commit drops the sighting, as a step past the grace does", () => {
        returnFromTheGarage();
        poll(null, GRACE_POLLS - 1);
        expect(moments).toEqual([["replay-left", sightedAt + TELEMETRY_INTERVAL_MS]]);
        views.length = 0;

        controller.noteReplaySeekHold({ remainingMs: 2000, maxPastSightingMs: 60_000 });

        expect(controller.getReplayState().inReplay).toBe(false);
        poll(null);
        poll(live(4));
        expect(moments).toEqual([["replay-left", sightedAt + TELEMETRY_INTERVAL_MS]]);
        expect(views.every((inReplay) => !inReplay)).toBe(true);
      });

      it("a subscriber reads the view of its own poll, however long the delivery before it took", () => {
        returnFromTheGarage();
        let armed = false;
        const slowViews: boolean[] = [];
        controller.subscribe("slow", () => {
          if (!armed) return;

          armed = false;
          // The deliveries before this one took 20 ms, past the grace's end.
          vi.setSystemTime(Date.now() + 20);
          slowViews.push(controller.getReplayState().inReplay);
        });
        poll(null, GRACE_POLLS - 3);
        armed = true;

        // The poll 10 ms before the grace runs out decides the replay view.
        poll(null);

        expect(slowViews).toEqual([true]);
        expect(boundariesSeen()).toEqual([]);
      });

      it("control: the clock running again in the car tells no pause, through the grace and past it", () => {
        returnFromTheGarage();

        for (let i = 0; i < GRACE_POLLS + 3 * POLLS_TO_PAUSE; i++) poll(live(5 + i));

        expect(boundariesSeen()).toEqual(["replay-left"]);
        expect(pauses()).toEqual([]);
      });

      it("control: null polls through the grace, then the clock running in the car, tells no pause", () => {
        returnFromTheGarage();
        poll(null, GRACE_POLLS - 1);

        for (let i = 0; i < 3 * POLLS_TO_PAUSE; i++) poll(live(5 + i));

        expect(boundariesSeen()).toEqual(["replay-left"]);
        expect(pauses()).toEqual([]);
      });

      it("control: null reads in a replay the last read still showed commit nothing, however long they last", () => {
        connectLive();
        poll(garage(4));
        seen.length = 0;

        poll(null, 3 * GRACE_POLLS);

        expect(boundariesSeen()).toEqual([]);
        expect(pauses()).toEqual([]);
        expect(controller.getReplayState().inReplay).toBe(true);
      });

      it("control: null reads after a connect never pause, with no view to return to", () => {
        vi.mocked(mockSdk.getTelemetry).mockReturnValue(null);
        subscribe();

        poll(null, 3 * POLLS_TO_PAUSE);

        expect(pauses()).toEqual([]);
        expect(boundariesSeen()).toEqual([]);
        expect(controller.getPauseState()).toEqual({
          paused: false,
          sinceMs: null,
          lastTick: null,
          lastAdvanceAt: null,
        });
      });
    });
  });

  it("the returned function removes the listener", () => {
    const listener = vi.fn();
    const remove = controller.onPauseChange(listener);
    connectRunning();

    remove();
    pauseOnFrozenTick();

    expect(listener).not.toHaveBeenCalled();
  });

  it("a listener's throw is reported under its own id and stops neither another listener nor the subscribers", () => {
    controller.onPauseChange(() => {
      throw new Error("pause listener failed");
    });
    listen();
    connectRunning();
    poll(null, POLLS_TO_PAUSE - 1);
    seen.length = 0;

    expect(() => poll(null)).not.toThrow();

    expect(seen).toEqual(["pause:true", "sub:2"]);
    const reported = reporterLines(lines).filter((line) => line.level === "error");
    expect(reported).toHaveLength(1);
    expect(reported[0].message).toMatch(/^controller:pause:0 threw: Error: pause listener failed\n/);
  });

  it("under rethrow, a listener's throw leaves the entry point once every subscriber heard of the change", () => {
    const rethrowing = new SDKController(mockSdk, undefined, { onSubscriberError: "rethrow" });
    vi.mocked(mockSdk.getTelemetry).mockReturnValue(tick(1));
    const subscriber = vi.fn();
    rethrowing.subscribe("sub", subscriber);
    vi.mocked(mockSdk.getTelemetry).mockReturnValue(tick(2));
    vi.advanceTimersByTime(TELEMETRY_INTERVAL_MS * (POLLS_TO_PAUSE + 1));
    expect(rethrowing.getPauseState().paused).toBe(true);
    rethrowing.onPauseChange(() => {
      throw new Error("pause listener failed");
    });
    subscriber.mockClear();

    expect(() => rethrowing.setReconnectEnabled(false)).toThrow("pause listener failed");

    expect(subscriber).toHaveBeenCalledWith(null, false);
    expect(rethrowing.getConnectionStatus()).toBe(false);
  });

  it("logs each edge at info, with no parameters", () => {
    connectRunning();
    pauseOnFrozenTick();
    poll(tick(3));

    expect(lines.filter((line) => /Sim (paused|running)/.test(line.message))).toEqual([
      { level: "info", message: "[SDKController] Sim paused" },
      { level: "info", message: "[SDKController] Sim running again" },
    ]);
  });
});
