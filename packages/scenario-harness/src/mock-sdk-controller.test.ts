import { _resetEventBus, getEventBus, initializeEventBus } from "@iracedeck/event-bus";
import {
  EngineWarnings,
  REPLAY_EXIT_GRACE_MS,
  SIM_PAUSE_THRESHOLD_MS,
  type TelemetryData,
} from "@iracedeck/iracing-sdk";
import { _resetBoundaryObservers, type ILogger, observeBoundaryReports, silentLogger } from "@iracedeck/logger";
import {
  _resetSimEventsIracing,
  initializeSimEventsIracing,
  type TranslatorController,
} from "@iracedeck/sim-events-iracing";
import { afterEach, describe, expect, it, vi } from "vitest";

import { isBitsPatch, MockSDKController, type TelemetryPatch } from "./mock-sdk-controller.js";

describe("MockSDKController", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  describe("subscribe / unsubscribe", () => {
    it("immediately invokes the callback with current state on subscribe", () => {
      const controller = new MockSDKController();
      const callback = vi.fn();

      controller.subscribe("test", callback);

      expect(callback).toHaveBeenCalledTimes(1);
      // Default state is disconnected, so telemetry is null.
      expect(callback).toHaveBeenCalledWith(null, false);
    });

    it("delivers the current telemetry when already connected", () => {
      const controller = new MockSDKController();
      controller.setConnected(true);

      const callback = vi.fn();
      controller.subscribe("test", callback);

      const args = callback.mock.calls[0];
      expect(args?.[1]).toBe(true);
      expect(args?.[0]).toBeTruthy();
    });

    it("stops receiving ticks after unsubscribe", () => {
      const controller = new MockSDKController();
      const callback = vi.fn();
      controller.subscribe("test", callback);
      callback.mockClear();
      controller.unsubscribe("test");

      controller.setConnected(true);
      controller.tickOnce();

      expect(callback).not.toHaveBeenCalled();
    });
  });

  describe("connection state", () => {
    it("notifies subscribers when toggling connected", () => {
      const controller = new MockSDKController();
      const callback = vi.fn();
      controller.subscribe("test", callback);
      callback.mockClear();

      controller.setConnected(true);

      expect(callback).toHaveBeenCalledTimes(1);
      const args = callback.mock.calls[0]!;
      expect(args[1]).toBe(true);
      expect(args[0]).not.toBeNull();
    });

    it("delivers null telemetry on disconnect", () => {
      const controller = new MockSDKController();
      controller.setConnected(true);
      const callback = vi.fn();
      controller.subscribe("test", callback);
      callback.mockClear();

      controller.setConnected(false);

      const args = callback.mock.calls[0];
      expect(args).toEqual([null, false]);
    });

    it("is a no-op when toggling to the current state", () => {
      const controller = new MockSDKController();
      const callback = vi.fn();
      controller.subscribe("test", callback);
      callback.mockClear();

      controller.setConnected(false);

      expect(callback).not.toHaveBeenCalled();
    });
  });

  describe("telemetry mutation", () => {
    it("setTelemetry replaces the snapshot", () => {
      const controller = new MockSDKController();
      controller.setConnected(true);

      const newTelemetry = { OnPitRoad: true } as unknown as TelemetryData;
      controller.setTelemetry(newTelemetry);

      controller.tickOnce();
      const callback = vi.fn();
      controller.subscribe("test", callback);

      expect(callback).toHaveBeenCalledWith(newTelemetry, true);
    });

    it("mutateTelemetry merges a partial snapshot", () => {
      const controller = new MockSDKController();
      controller.setConnected(true);

      controller.mutateTelemetry({ OnPitRoad: true } as Partial<TelemetryData>);

      const callback = vi.fn();
      controller.subscribe("test", callback);

      const tick = callback.mock.calls[0]![0] as TelemetryData;
      expect(tick.OnPitRoad).toBe(true);
      // Untouched defaults remain.
      expect(tick.IsOnTrack).toBe(false);
    });

    // Issue #1548: a shortcut flips the pit limiter's bit and nothing else.
    describe("a bits patch", () => {
      const OTHERS = EngineWarnings.WaterTempWarning | EngineWarnings.MandRepNeeded;

      function warningsAfter(start: Record<string, unknown>, patch: TelemetryPatch): unknown {
        const controller = new MockSDKController();

        controller.mutateTelemetry(start as TelemetryPatch);
        controller.mutateTelemetry(patch);

        return (controller.getState().telemetry as Record<string, unknown>).EngineWarnings;
      }

      it("sets its bits and keeps every other bit", () => {
        expect(
          warningsAfter({ EngineWarnings: OTHERS }, { EngineWarnings: { setBits: EngineWarnings.PitSpeedLimiter } }),
        ).toBe(OTHERS | EngineWarnings.PitSpeedLimiter);
      });

      it("clears its bits and keeps every other bit", () => {
        expect(
          warningsAfter(
            { EngineWarnings: OTHERS | EngineWarnings.PitSpeedLimiter },
            { EngineWarnings: { clearBits: EngineWarnings.PitSpeedLimiter } },
          ),
        ).toBe(OTHERS);
      });

      it("treats an absent field as 0", () => {
        expect(
          warningsAfter({ EngineWarnings: null }, { EngineWarnings: { setBits: EngineWarnings.PitSpeedLimiter } }),
        ).toBe(EngineWarnings.PitSpeedLimiter);
      });

      it("clears before it sets, so a bit named in both ends up set", () => {
        const bit = EngineWarnings.PitSpeedLimiter;

        expect(warningsAfter({ EngineWarnings: 0 }, { EngineWarnings: { setBits: bit, clearBits: bit } })).toBe(bit);
      });

      it("a whole number still replaces the field", () => {
        expect(warningsAfter({ EngineWarnings: OTHERS }, { EngineWarnings: EngineWarnings.PitSpeedLimiter })).toBe(
          EngineWarnings.PitSpeedLimiter,
        );
      });

      // Bit 31 (`SessionFlags`' StartGo) must not turn the stored value negative.
      it("keeps the result unsigned when bit 31 is set", () => {
        expect(warningsAfter({ EngineWarnings: 0x80000000 }, { EngineWarnings: { setBits: 1 } })).toBe(0x80000001);
        expect(warningsAfter({ EngineWarnings: 0 }, { EngineWarnings: { setBits: 0x80000000 } })).toBe(0x80000000);
      });
    });

    // On a boolean or an array the patch would store a number where readers
    // expect something else; refused, naming the key, before anything is written.
    it.each([
      { key: "OnPitRoad", start: true },
      { key: "CarIdxLapDistPct", start: [0.1] },
    ])("refuses a bits patch on the non-numeric $key, writing nothing", ({ key, start }) => {
      const controller = new MockSDKController();

      controller.mutateTelemetry({ [key]: start } as TelemetryPatch);

      expect(() =>
        controller.mutateTelemetry({ Speed: 40, [key]: { setBits: 1 } } as unknown as TelemetryPatch),
      ).toThrow(new RegExp(`"${key}"`));
      expect(controller.getState().telemetry).toMatchObject({ Speed: 0, [key]: start });
    });

    // A plain object that is not a bits patch would otherwise be stored where
    // a number belongs; it is refused, naming the key, before anything is written.
    it.each([
      { name: "an unknown key", value: { mask: 16 } },
      { name: "an empty object", value: {} },
      { name: "a negative mask", value: { setBits: -1 } },
      { name: "a string mask", value: { clearBits: "16" } },
    ])("refuses a malformed bits patch with $name, writing nothing", ({ value }) => {
      const controller = new MockSDKController();

      controller.mutateTelemetry({ EngineWarnings: EngineWarnings.WaterTempWarning });

      expect(() =>
        controller.mutateTelemetry({ Speed: 40, EngineWarnings: value } as unknown as TelemetryPatch),
      ).toThrow(/"EngineWarnings"/);
      expect(controller.getState().telemetry).toMatchObject({
        Speed: 0,
        EngineWarnings: EngineWarnings.WaterTempWarning,
      });
    });

    it("still assigns arrays whole", () => {
      const controller = new MockSDKController();

      controller.mutateTelemetry({ CarIdxLapDistPct: [0.1, 0.2] });

      expect(controller.getState().telemetry).toMatchObject({ CarIdxLapDistPct: [0.1, 0.2] });
    });

    describe("isBitsPatch", () => {
      it.each([
        { value: { setBits: 16 } },
        { value: { clearBits: 16 } },
        { value: { setBits: 1, clearBits: 16 } },
      ])("accepts $value", ({ value }) => {
        expect(isBitsPatch(value)).toBe(true);
      });

      it.each([
        { name: "a number", value: 16 },
        { name: "null", value: null },
        { name: "an array", value: [16] },
        { name: "an empty object", value: {} },
        { name: "another key", value: { setBits: 16, mask: 1 } },
        { name: "a negative mask", value: { setBits: -1 } },
        { name: "a fractional mask", value: { clearBits: 1.5 } },
        { name: "a string mask", value: { setBits: "16" } },
        { name: "a mask wider than 32 bits", value: { setBits: 2 ** 32 } },
      ])("refuses $name", ({ value }) => {
        expect(isBitsPatch(value)).toBe(false);
      });
    });
  });

  describe("session info", () => {
    it("returns null by default", () => {
      const controller = new MockSDKController();
      expect(controller.getSessionInfo()).toBeNull();
    });

    it("returns the value set via setSessionInfo", () => {
      const controller = new MockSDKController();
      const info = { SessionInfo: { Sessions: [{ SessionType: "Race" }] } };
      controller.setSessionInfo(info as never);

      expect(controller.getSessionInfo()).toEqual(info);
    });
  });

  describe("tick loop", () => {
    it("fans out to all subscribers on tickOnce", () => {
      const controller = new MockSDKController();
      controller.setConnected(true);
      const a = vi.fn();
      const b = vi.fn();
      controller.subscribe("a", a);
      controller.subscribe("b", b);
      a.mockClear();
      b.mockClear();

      controller.tickOnce();

      expect(a).toHaveBeenCalledTimes(1);
      expect(b).toHaveBeenCalledTimes(1);
    });

    it("auto-ticks at the configured interval after start", () => {
      vi.useFakeTimers();
      const controller = new MockSDKController({ tickIntervalMs: 100 });
      controller.setConnected(true);
      const callback = vi.fn();
      controller.subscribe("test", callback);
      callback.mockClear();

      controller.start();
      vi.advanceTimersByTime(350);

      expect(callback.mock.calls.length).toBeGreaterThanOrEqual(3);
    });

    it("stops ticking after stop()", () => {
      vi.useFakeTimers();
      const controller = new MockSDKController({ tickIntervalMs: 100 });
      controller.setConnected(true);
      const callback = vi.fn();
      controller.subscribe("test", callback);
      controller.start();
      vi.advanceTimersByTime(150);
      callback.mockClear();

      controller.stop();
      vi.advanceTimersByTime(500);

      expect(callback).not.toHaveBeenCalled();
    });

    it("setTickInterval restarts the timer with the new cadence", () => {
      vi.useFakeTimers();
      const controller = new MockSDKController({ tickIntervalMs: 1000 });
      controller.setConnected(true);
      controller.start();

      const callback = vi.fn();
      controller.subscribe("test", callback);
      callback.mockClear();

      controller.setTickInterval(50);
      vi.advanceTimersByTime(160);

      expect(callback.mock.calls.length).toBeGreaterThanOrEqual(2);
    });

    it("start(intervalMs) while already running updates the running cadence", () => {
      vi.useFakeTimers();
      const controller = new MockSDKController({ tickIntervalMs: 1000 });
      controller.setConnected(true);
      controller.start();
      const callback = vi.fn();
      controller.subscribe("test", callback);
      callback.mockClear();

      // Pre-fix: this only updated the recorded interval; the timer kept
      // firing at 1000 ms. Post-fix: routed through setTickInterval and
      // the timer rearms at 50 ms.
      controller.start(50);
      vi.advanceTimersByTime(160);

      expect(callback.mock.calls.length).toBeGreaterThanOrEqual(2);
      expect(controller.getState().tickIntervalMs).toBe(50);
    });
  });

  describe("state listener", () => {
    it("fires on connection / mutation / start-stop", () => {
      const controller = new MockSDKController();
      const listener = vi.fn();
      controller.onStateChange(listener);

      controller.setConnected(true);
      controller.mutateTelemetry({ OnPitRoad: true } as Partial<TelemetryData>);
      controller.start(100);
      controller.stop();

      expect(listener).toHaveBeenCalledTimes(4);
    });

    it("isolates listener errors", () => {
      const controller = new MockSDKController();
      controller.onStateChange(() => {
        throw new Error("listener boom");
      });

      expect(() => controller.setConnected(true)).not.toThrow();
    });

    it("returns an unsubscribe function", () => {
      const controller = new MockSDKController();
      const listener = vi.fn();
      const unsubscribe = controller.onStateChange(listener);
      controller.setConnected(true);
      listener.mockClear();
      unsubscribe();
      controller.setConnected(false);

      expect(listener).not.toHaveBeenCalled();
    });
  });

  describe("translator interop shape", () => {
    it("is the TranslatorController initializeSimEventsIracing takes", () => {
      // The binding is the check: it compiles only while the mock has every
      // member the translator calls, with its signature (#1862), so the
      // harness hands the mock over without a cast. The expectations confirm
      // the members are real methods at runtime, not only declared.
      const controller: TranslatorController = new MockSDKController();
      expect(typeof controller.subscribe).toBe("function");
      expect(typeof controller.unsubscribe).toBe("function");
      expect(typeof controller.getSessionInfo).toBe("function");
      expect(typeof controller.getReplayState).toBe("function");
      expect(typeof controller.onPauseChange).toBe("function");
      expect(typeof controller.getPauseState).toBe("function");
    });
  });

  // The translator publishes `sim.pauseChanged` from this (#1759), so the
  // mock runs the SDK's own rule on its own ticks, in the real controller's
  // order, and the harness's Pause control (frozen `SessionTick`) is decided
  // by that rule rather than by a flag of the mock's.
  describe("pause state (issue #1759)", () => {
    type Entry = string;

    /** A connected mock at `SessionTick` 1, with a pause listener and a subscriber logging into one list. */
    function connected(options: ConstructorParameters<typeof MockSDKController>[0] = {}): {
      controller: MockSDKController;
      log: Entry[];
      remove: () => void;
    } {
      vi.useFakeTimers();
      const controller = new MockSDKController(options);
      const log: Entry[] = [];

      controller.mutateTelemetry({ SessionTick: 1 } as Partial<TelemetryData>);
      const remove = controller.onPauseChange((paused) => log.push(paused ? "paused" : "running"));
      controller.subscribe("sub", (telemetry, isConnected) =>
        log.push(isConnected ? `tick ${String(telemetry?.SessionTick)}` : "disconnected"),
      );
      controller.setConnected(true);
      log.length = 0;

      return { controller, log, remove };
    }

    /** Ticks every 100 ms for `ms`, `SessionTick` held where it is. */
    function holdFor(controller: MockSDKController, ms: number): void {
      for (let t = 0; t < ms; t += 100) {
        vi.advanceTimersByTime(100);
        controller.tickOnce();
      }
    }

    it("reads paused once SessionTick has stood still for the threshold, told once, before that tick's subscribers", () => {
      const { controller, log } = connected();

      holdFor(controller, SIM_PAUSE_THRESHOLD_MS - 100);
      expect(controller.getPauseState().paused).toBe(false);
      expect(log).not.toContain("paused");

      vi.advanceTimersByTime(100);
      controller.tickOnce();

      expect(controller.getPauseState().paused).toBe(true);
      expect(log.slice(-2)).toEqual(["paused", "tick 1"]);

      holdFor(controller, 1_000);
      expect(log.filter((e) => e === "paused")).toHaveLength(1);
    });

    it("tells the resume before the subscribers hear the advancing tick", () => {
      const { controller, log } = connected();

      holdFor(controller, SIM_PAUSE_THRESHOLD_MS);
      log.length = 0;

      controller.mutateTelemetry({ SessionTick: 2 } as Partial<TelemetryData>);
      controller.tickOnce();

      expect(log).toEqual(["running", "tick 2"]);
      expect(controller.getPauseState().paused).toBe(false);
    });

    it("never pauses on the default snapshot, which carries no SessionTick", () => {
      vi.useFakeTimers();
      const controller = new MockSDKController();
      const listener = vi.fn();

      controller.onPauseChange(listener);
      controller.setConnected(true);
      holdFor(controller, 5 * SIM_PAUSE_THRESHOLD_MS);

      expect(listener).not.toHaveBeenCalled();
      expect(controller.getPauseState().paused).toBe(false);
    });

    it("a disconnect while paused tells running before the subscribers hear null, and resets the state", () => {
      const { controller, log } = connected();

      holdFor(controller, SIM_PAUSE_THRESHOLD_MS);
      log.length = 0;

      controller.setConnected(false);

      expect(log).toEqual(["running", "disconnected"]);
      expect(controller.getPauseState()).toMatchObject({ paused: false, lastTick: null, lastAdvanceAt: null });

      // Reconnected at the same tick: the first read of a connection is an advance.
      controller.setConnected(true);
      holdFor(controller, SIM_PAUSE_THRESHOLD_MS - 100);
      expect(log.filter((e) => e === "paused")).toEqual([]);
    });

    it("the subscribe-time read decides and records nothing: the next tick reads the advance, as the real controller's poll processes an off-poll read", () => {
      const { controller, log } = connected();

      holdFor(controller, SIM_PAUSE_THRESHOLD_MS - 100);
      controller.mutateTelemetry({ SessionTick: 2 } as Partial<TelemetryData>);
      const before = controller.getPauseState();
      controller.subscribe("late", () => undefined);
      expect(controller.getPauseState()).toBe(before);
      log.length = 0;

      holdFor(controller, SIM_PAUSE_THRESHOLD_MS - 100);

      expect(controller.getPauseState()).toMatchObject({ lastTick: 2 });
      expect(log).not.toContain("paused");
    });

    it("a removed listener is told nothing", () => {
      const { controller, log, remove } = connected();

      remove();
      holdFor(controller, SIM_PAUSE_THRESHOLD_MS);

      expect(log).not.toContain("paused");
    });

    it("isolates a throwing listener under its own id: the subscribers still hear the tick", () => {
      const lines: string[] = [];
      const at = (message: string): void => {
        lines.push(message);
      };
      const logger = {
        trace: at,
        debug: at,
        info: at,
        warn: at,
        error: at,
        withLevel: () => logger,
        createScope: () => logger,
      } as unknown as ILogger;
      const { controller, log } = connected({ logger });

      controller.onPauseChange(() => {
        throw new Error("listener boom");
      });
      holdFor(controller, SIM_PAUSE_THRESHOLD_MS);

      expect(log.slice(-2)).toEqual(["paused", "tick 1"]);
      expect(lines.some((line) => line.startsWith("controller:pause:1 threw: Error: listener boom"))).toBe(true);
    });

    it("under the rethrow policy calls every subscriber, then throws the listener's error", () => {
      const { controller, log } = connected({ onSubscriberError: "rethrow" });
      const boom = new Error("listener boom");

      controller.onPauseChange(() => {
        throw boom;
      });
      holdFor(controller, SIM_PAUSE_THRESHOLD_MS - 100);
      vi.advanceTimersByTime(100);

      expect(() => controller.tickOnce()).toThrow(boom);
      expect(log.slice(-2)).toEqual(["paused", "tick 1"]);
    });

    describe("through the real translator", () => {
      afterEach(() => {
        _resetSimEventsIracing();
        _resetEventBus();
      });

      it("a frozen SessionTick reaches the bus as sim.pauseChanged, and an advance as the resume before that tick's events", () => {
        vi.useFakeTimers();
        initializeEventBus(silentLogger);
        const controller = new MockSDKController({ onSubscriberError: "rethrow" });
        const seen: string[] = [];

        initializeSimEventsIracing(getEventBus(), controller, silentLogger, { onStepError: "rethrow" });
        getEventBus().subscribe("sim.pauseChanged", (ev) => seen.push(`pause ${String(ev.data.to)}`));
        getEventBus().subscribe("radar.changed", (ev) => seen.push(`radar ${ev.data.to}`));
        controller.mutateTelemetry({ SessionTick: 1, IsOnTrack: true } as Partial<TelemetryData>);
        controller.setConnected(true);

        holdFor(controller, SIM_PAUSE_THRESHOLD_MS);
        expect(seen).toEqual(["pause true"]);

        // Unpaused with a car alongside: the resume comes before the radar's edge on that tick.
        controller.mutateTelemetry({ SessionTick: 2, CarLeftRight: 2 } as Partial<TelemetryData>);
        controller.tickOnce();

        expect(seen).toEqual(["pause true", "pause false", "radar left"]);
      });
    });
  });

  // The harness's Pause sim / Resume sim control (#1759): the mock is the
  // sim's clock, and the control holds it while the mock keeps ticking, so
  // the pause rule above decides, not a flag.
  describe("session clock (issue #1759)", () => {
    function clocked(): { controller: MockSDKController; log: string[] } {
      vi.useFakeTimers();
      const controller = new MockSDKController({ sessionClock: true });
      const log: string[] = [];

      controller.onPauseChange((paused) => log.push(paused ? "paused" : "running"));
      controller.subscribe("sub", (telemetry) => log.push(`tick ${String(telemetry?.SessionTick)}`));
      controller.setConnected(true);
      log.length = 0;

      return { controller, log };
    }

    /** Ticks every 100 ms for `ms`. */
    function tickFor(controller: MockSDKController, ms: number): void {
      for (let t = 0; t < ms; t += 100) {
        vi.advanceTimersByTime(100);
        controller.tickOnce();
      }
    }

    it("advances SessionTick by one on every connected tick, so the rule never reads a pause however long between ticks", () => {
      const { controller, log } = clocked();

      controller.tickOnce();
      vi.advanceTimersByTime(10 * SIM_PAUSE_THRESHOLD_MS);
      controller.tickOnce();

      expect(log).toEqual(["tick 2", "tick 3"]);
      expect(controller.getPauseState().paused).toBe(false);
    });

    it("Pause sim holds SessionTick while the mock keeps ticking: paused on the tick that crosses the threshold, and no subscriber hears a frozen tick", () => {
      const { controller, log } = clocked();

      controller.setSimClockPaused(true);
      tickFor(controller, SIM_PAUSE_THRESHOLD_MS - 100);

      // Every tick repeats SessionTick 1, which the subscribers already heard.
      expect(log).toEqual([]);
      expect(controller.getState()).toMatchObject({ simClockPaused: true, simPaused: false });

      tickFor(controller, 100);

      // The pause state steps before the dedupe, as on the real controller.
      expect(log).toEqual(["paused"]);
      expect(controller.getState()).toMatchObject({ simClockPaused: true, simPaused: true });

      tickFor(controller, 1_000);
      expect(log).toEqual(["paused"]);
    });

    it("a patch made while Pause sim holds the clock reaches no subscriber until the clock runs again", () => {
      const { controller, log } = clocked();
      const seen: string[] = [];

      controller.subscribe("watcher", (telemetry) =>
        seen.push(`${String(telemetry?.SessionTick)}:${String(telemetry?.PitSvFlags)}`),
      );
      seen.length = 0;
      controller.setSimClockPaused(true);
      tickFor(controller, SIM_PAUSE_THRESHOLD_MS);

      // An in-menu change while paused, a pit-service toggle.
      controller.mutateTelemetry({ PitSvFlags: 0x10 } as Partial<TelemetryData>);
      tickFor(controller, 1_000);

      expect(seen).toEqual([]);

      controller.setSimClockPaused(false);
      controller.tickOnce();

      expect(seen).toEqual(["2:16"]);
      expect(log).toEqual(["paused", "running", "tick 2"]);
    });

    it("Resume sim lets the next tick advance it, which the rule reads as the resume before that tick's subscribers", () => {
      const { controller, log } = clocked();

      controller.setSimClockPaused(true);
      tickFor(controller, SIM_PAUSE_THRESHOLD_MS);
      log.length = 0;

      controller.setSimClockPaused(false);

      // Nothing ticks on the call itself: the next tick decides.
      expect(log).toEqual([]);
      expect(controller.getPauseState().paused).toBe(true);

      controller.tickOnce();

      expect(log).toEqual(["running", "tick 2"]);
      expect(controller.getState()).toMatchObject({ simClockPaused: false, simPaused: false });
    });

    it("owns the field: a SessionTick a write leaves behind is overwritten before the rule reads the tick", () => {
      // The UI's telemetry box posts back the SessionTick it last showed. Held,
      // that stale value must not read as an advance; running, it must not
      // read as a stop.
      const { controller, log } = clocked();

      controller.setSimClockPaused(true);
      tickFor(controller, SIM_PAUSE_THRESHOLD_MS);
      controller.mutateTelemetry({ SessionTick: 99 } as Partial<TelemetryData>);
      controller.tickOnce();

      expect(controller.getState().telemetry.SessionTick).toBe(1);
      expect(controller.getPauseState().paused).toBe(true);
      expect(log).not.toContain("running");
    });

    it("keeps its count through a telemetry snapshot replaced wholesale, which carries none", () => {
      const { controller, log } = clocked();

      controller.setTelemetry({ IsOnTrack: true } as unknown as TelemetryData);
      controller.tickOnce();

      expect(log).toEqual(["tick 2"]);
    });

    it("writes nothing while disconnected, and a reconnect's first tick is an advance", () => {
      const { controller, log } = clocked();

      controller.setSimClockPaused(true);
      tickFor(controller, SIM_PAUSE_THRESHOLD_MS);
      controller.setConnected(false);
      tickFor(controller, 300);

      expect(controller.getPauseState().paused).toBe(false);

      controller.setConnected(true);

      expect(controller.getPauseState().paused).toBe(false);
      expect(controller.getState().telemetry.SessionTick).toBe(1);
      // Delivered although SessionTick 1 was heard before the disconnect: the
      // dedupe starts afresh with the connection, as the real controller's does.
      expect(log.at(-1)).toBe("tick 1");
    });

    // Amended 2026-11-30: a garage load stalled SessionTick past the threshold
    // and read as a pause. The mock steps the rule in the view its replay
    // state reads, as the real controller does.
    describe("out of the live view", () => {
      it("Pause sim with the replay view on decides no pause, however long it holds the clock", () => {
        const { controller, log } = clocked();

        controller.mutateTelemetry({ IsReplayPlaying: true });
        controller.tickOnce();
        controller.setSimClockPaused(true);
        tickFor(controller, 3 * SIM_PAUSE_THRESHOLD_MS);

        expect(log).not.toContain("paused");
        expect(controller.getState()).toMatchObject({ simClockPaused: true, simPaused: false });
      });

      it("a pause ends on a replay-view tick whose clock is still held, and the subscribers hear that frozen tick once, after it", () => {
        const { controller, log } = clocked();
        const flags: Array<boolean | undefined> = [];

        controller.subscribe("flags", (telemetry) => flags.push(telemetry?.IsReplayPlaying));
        controller.setSimClockPaused(true);
        tickFor(controller, SIM_PAUSE_THRESHOLD_MS);
        log.length = 0;
        flags.length = 0;

        controller.mutateTelemetry({ IsReplayPlaying: true });
        controller.tickOnce();

        // The real controller's dedupe bypass: the read that ends a pause by
        // leaving the view reaches the translator, so it can publish the leave.
        expect(log).toEqual(["running", "tick 1"]);
        expect(flags).toEqual([true]);
        expect(controller.getPauseState().paused).toBe(false);

        // Still held: the dedupe holds again.
        tickFor(controller, 1_000);
        expect(log).toEqual(["running", "tick 1"]);
      });

      it("a held-clock tick that leaves the view while running reaches the subscribers once, as on the real controller", () => {
        const { controller, log } = clocked();

        controller.setSimClockPaused(true);
        controller.mutateTelemetry({ IsReplayPlaying: true });
        controller.tickOnce();

        // The view changed on this tick: the translator must hear it now.
        expect(log).toEqual(["tick 1"]);

        // The same held tick in the same view is deduped again.
        tickFor(controller, 1_000);
        expect(log).toEqual(["tick 1"]);
      });

      it("a held-clock tick that returns to the live view reaches the subscribers once, after the exit grace", () => {
        const { controller, log } = clocked();

        controller.mutateTelemetry({ IsReplayPlaying: true });
        controller.tickOnce();
        controller.setSimClockPaused(true);
        tickFor(controller, 1_000);
        controller.mutateTelemetry({ IsReplayPlaying: false });
        log.length = 0;

        // Bounded, so a regressed exit fails here instead of spinning: the grace
        // ends within REPLAY_EXIT_GRACE_MS, twice that is the most this waits.
        for (let waited = 0; controller.getReplayState().inReplay && waited < 2 * REPLAY_EXIT_GRACE_MS; waited += 100) {
          tickFor(controller, 100);
        }

        expect(controller.getReplayState().inReplay).toBe(false);
        expect(log).toEqual(["tick 2"]);

        tickFor(controller, SIM_PAUSE_THRESHOLD_MS - 100);
        expect(log).toEqual(["tick 2"]);
      });

      it("control: a held-clock tick within one view reaches no subscriber", () => {
        const { controller, log } = clocked();

        controller.setSimClockPaused(true);
        tickFor(controller, SIM_PAUSE_THRESHOLD_MS - 100);

        expect(log).toEqual([]);
      });

      it("a subscribe-time read in the replay view decides nothing; the next tick steps the view and turns the rule off", () => {
        const { controller, log } = clocked();

        tickFor(controller, 200);
        controller.mutateTelemetry({ IsReplayPlaying: true });
        const before = controller.getPauseState();
        controller.subscribe("late", () => undefined);
        expect(controller.getPauseState()).toBe(before);

        controller.tickOnce();

        expect(controller.getPauseState()).toMatchObject({ paused: false, lastTick: null, lastAdvanceAt: null });
        expect(log).not.toContain("paused");
      });

      it("a subscribe-time read in the replay view while paused: the next tick tells running, then the subscribers hear it past the dedupe", () => {
        const { controller, log } = clocked();

        controller.setSimClockPaused(true);
        tickFor(controller, SIM_PAUSE_THRESHOLD_MS);
        expect(log).toEqual(["paused"]);
        log.length = 0;

        controller.mutateTelemetry({ IsReplayPlaying: true });
        controller.subscribe("late", () => undefined);
        expect(log).toEqual([]);
        expect(controller.getPauseState().paused).toBe(true);

        controller.tickOnce();

        expect(log).toEqual(["running", "tick 1"]);
        expect(controller.getReplayState().inReplay).toBe(true);
      });

      it("back in the live view, the clock still held, the pause comes half a second after the view returns", () => {
        const { controller, log } = clocked();

        controller.mutateTelemetry({ IsReplayPlaying: true });
        controller.tickOnce();
        controller.setSimClockPaused(true);
        tickFor(controller, 1_000);
        controller.mutateTelemetry({ IsReplayPlaying: false });

        // The replay state holds the view through its exit grace.
        tickFor(controller, REPLAY_EXIT_GRACE_MS);
        expect(controller.getReplayState().inReplay).toBe(false);
        expect(log).not.toContain("paused");

        tickFor(controller, SIM_PAUSE_THRESHOLD_MS - 100);
        expect(log).not.toContain("paused");

        tickFor(controller, 100);
        // The tick that returned to the live view was heard once more, past the dedupe.
        expect(log).toEqual(["tick 2", "tick 2", "paused"]);
      });
    });

    it("a subscribe-time read touches no pause state, so a snapshot a write left without the clock's SessionTick cannot delay the pause", () => {
      // A snapshot replaced wholesale carries no SessionTick until the next
      // tick writes the clock's; read by the rule as it stood, it would turn
      // the rule off and the first held tick would read as an advance.
      const { controller, log } = clocked();
      const connectedAt = Date.now();

      controller.setTelemetry({ IsOnTrack: true } as unknown as TelemetryData);
      controller.setSimClockPaused(true);
      const before = controller.getPauseState();
      controller.subscribe("late", () => undefined);

      expect(controller.getPauseState()).toBe(before);
      expect(controller.getPauseState()).toMatchObject({ lastTick: 1, lastAdvanceAt: connectedAt });

      tickFor(controller, SIM_PAUSE_THRESHOLD_MS);
      expect(log).toEqual(["paused"]);
    });

    it("control: without sessionClock the mock writes no SessionTick, and Pause sim refuses, naming why", () => {
      vi.useFakeTimers();
      const controller = new MockSDKController();

      controller.setConnected(true);
      controller.tickOnce();

      expect(controller.getState().telemetry.SessionTick).toBeUndefined();
      expect(controller.getState().sessionClock).toBe(false);
      expect(() => controller.setSimClockPaused(true)).toThrow(/no session clock/);
    });
  });

  // The translator's replay guard reads this (#1324), so the mock steps the
  // real rule on every tick it delivers — otherwise a harness sequence that
  // closes a replay-mode bracket would read as live a second earlier than
  // the sim, and the holds the shortcuts carry would be proving nothing.
  describe("replay state (issue #1324)", () => {
    function connected(): MockSDKController {
      vi.useFakeTimers();
      const controller = new MockSDKController();
      controller.setConnected(true);

      return controller;
    }

    it("starts live, enters a replay on the first IsReplayPlaying: true tick, and holds for the grace after the flag drops", () => {
      const controller = connected();

      expect(controller.getReplayState().inReplay).toBe(false);

      controller.mutateTelemetry({ IsReplayPlaying: true, ReplayFrameNum: 1200 });
      controller.tickOnce();
      expect(controller.getReplayState()).toMatchObject({ inReplay: true, frame: 1200 });

      // The post-seek blip: the flag reads false, the state does not follow it yet.
      controller.mutateTelemetry({ IsReplayPlaying: false });
      controller.tickOnce();
      expect(controller.getReplayState()).toMatchObject({ inReplay: true, frame: 1200 });

      vi.advanceTimersByTime(REPLAY_EXIT_GRACE_MS - 1);
      expect(controller.getReplayState().inReplay).toBe(true);

      vi.advanceTimersByTime(1);
      expect(controller.getReplayState().inReplay).toBe(false);
      controller.tickOnce();
      expect(controller.getReplayState().inReplay).toBe(false);
    });

    it("steps on the subscribe-time delivery too, so a translator subscribing mid-replay sees the replay", () => {
      const controller = connected();
      controller.mutateTelemetry({ IsReplayPlaying: true });

      controller.subscribe("test", vi.fn());

      expect(controller.getReplayState().inReplay).toBe(true);
    });

    it("holds a sighting through a seek of the plugin's own, by the real controller's rule (#1429)", () => {
      const controller = connected();
      controller.mutateTelemetry({ IsReplayPlaying: true, ReplayFrameNum: 1200 });
      controller.tickOnce();

      controller.noteReplaySeekHold({ remainingMs: 5_000, maxPastSightingMs: 10_000 });
      controller.mutateTelemetry({ IsReplayPlaying: false });
      vi.advanceTimersByTime(REPLAY_EXIT_GRACE_MS * 3);
      controller.tickOnce();

      expect(controller.getReplayState()).toMatchObject({ inReplay: true, frame: 1200 });

      controller.noteReplaySeekHold(null);
      vi.advanceTimersByTime(REPLAY_EXIT_GRACE_MS);

      expect(controller.getReplayState().inReplay).toBe(false);
    });

    it("takes a saved replay as a replay whatever the flag reads, and resets on a disconnect", () => {
      const controller = connected();
      controller.setSessionInfo({ WeekendInfo: { SimMode: "replay" } } as never);
      controller.mutateTelemetry({ IsReplayPlaying: false });
      controller.tickOnce();

      expect(controller.getReplayState()).toMatchObject({ inReplay: true, replayOnlySession: true });

      controller.setConnected(false);

      expect(controller.getReplayState()).toMatchObject({ inReplay: false, replayOnlySession: false });
    });
  });

  // The mock delivers through the same boundary as the real SDKController, so a
  // harness session sees what the plugin does when a subscriber has a bug.
  describe("subscriber errors (issue #1558)", () => {
    function recordingLogger(): ILogger & { lines: { level: string; message: string }[] } {
      const lines: { level: string; message: string }[] = [];
      const at = (level: string) => (message: string) => {
        lines.push({ level, message });
      };
      const logger = {
        lines,
        trace: at("trace"),
        debug: at("debug"),
        info: at("info"),
        warn: at("warn"),
        error: at("error"),
        withLevel: () => logger,
        createScope: () => logger,
      };

      return logger;
    }

    it("isolates a throwing subscriber: later subscribers still get the tick, the error is logged, nothing escapes", () => {
      const logger = recordingLogger();
      const controller = new MockSDKController({ logger });
      const order: string[] = [];
      const boom = new Error("subscriber boom");

      controller.subscribe("first", () => order.push("first"));
      expect(() =>
        controller.subscribe("throws", () => {
          order.push("throws");
          throw boom;
        }),
      ).not.toThrow();
      controller.subscribe("last", () => order.push("last"));
      order.length = 0;

      expect(() => controller.tickOnce()).not.toThrow();
      expect(() => controller.setConnected(true)).not.toThrow();

      expect(order).toEqual(["first", "throws", "last", "first", "throws", "last"]);

      // The subscribe-time throw is the first occurrence: one error line with the
      // stack. The two repeats inside the window are counted, not logged.
      const errors = logger.lines.filter((line) => line.level === "error");

      expect(errors).toHaveLength(1);
      expect(errors[0]!.message).toContain("throws threw: Error: subscriber boom");
      expect(logger.lines.filter((line) => line.level === "warn")).toEqual([]);

      // Unsubscribing flushes the unreported count, as the real controller does.
      controller.unsubscribe("throws");

      expect(logger.lines.at(-1)).toEqual({
        level: "warn",
        message: "throws forgotten with 2 times not yet reported (3 times in all)",
      });
    });

    it("forgets a replaced callback's error keys, so the new callback's first throw is logged in full", () => {
      const logger = recordingLogger();
      const controller = new MockSDKController({ logger });
      // One error object, so both callbacks throw from the same site.
      const boom = new Error("subscriber boom");
      const throwing = () => {
        throw boom;
      };

      controller.subscribe("same", throwing);
      controller.subscribe("same", throwing);

      expect(logger.lines.filter((line) => line.level === "error")).toHaveLength(2);
    });

    it("leaves no error keys behind for a subscriber that unsubscribes itself and then throws", () => {
      const logger = recordingLogger();
      const controller = new MockSDKController({ logger });
      // The reporter's shared cap holds 32 error sites; one key per thrower would fill it.
      const throwers = 32;
      let armed = false;
      const leaving = (id: string, always: boolean) => () => {
        if (!always && !armed) return;

        controller.unsubscribe(id);
        throw new Error(`${id} failed`);
      };

      // Half leave from the subscribe-time call, half from a tick's fan-out.
      for (let n = 0; n < throwers / 2; n++) controller.subscribe(`now-${n}`, leaving(`now-${n}`, true));

      for (let n = 0; n < throwers / 2; n++) controller.subscribe(`tick-${n}`, leaving(`tick-${n}`, false));

      controller.subscribe("live", () => {
        if (armed) throw new Error("live failed");
      });
      armed = true;

      expect(() => controller.tickOnce()).not.toThrow();

      expect(logger.lines.map((line) => line.level)).toEqual(Array<string>(throwers + 1).fill("error"));
      expect(logger.lines.at(-1)!.message).toMatch(/^live threw: Error: live failed\n/);
    });

    it("under the rethrow policy calls every subscriber, then throws the first error", () => {
      const controller = new MockSDKController({ onSubscriberError: "rethrow" });
      const order: string[] = [];
      const first = new Error("first boom");
      let armed = false;

      controller.subscribe("a", () => order.push("a"));
      controller.subscribe("b", () => {
        order.push("b");

        if (armed) throw first;
      });
      controller.subscribe("c", () => order.push("c"));
      controller.subscribe("d", () => {
        order.push("d");

        if (armed) throw new Error("second boom");
      });
      order.length = 0;
      armed = true;

      expect(() => controller.tickOnce()).toThrow(first);
      expect(order).toEqual(["a", "b", "c", "d"]);
    });

    it("reports a subscriber's throw to the boundary observers as harness-sdk-controller (#1814)", () => {
      const seen: Array<[string, string | undefined]> = [];
      observeBoundaryReports((name, subKey) => {
        seen.push([name, subKey]);
      });

      try {
        const controller = new MockSDKController({ logger: recordingLogger() });
        controller.subscribe("fine", () => {});
        expect(seen).toEqual([]);

        controller.subscribe("throws", () => {
          throw new Error("subscriber boom");
        });

        expect(seen).toEqual([["harness-sdk-controller", undefined]]);
      } finally {
        _resetBoundaryObservers();
      }
    });
  });
});
