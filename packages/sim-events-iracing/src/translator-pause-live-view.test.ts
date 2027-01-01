/**
 * The translator's two sim-state edges (issue #1759): `sim.pauseChanged`,
 * published from the controller's pause listener, and `sim.liveViewChanged`,
 * published on the replay guard's two edges — the leave first in its tick,
 * before the pre-guard events and the entry teardown, the return at the exit
 * wipe ahead of the live batch.
 *
 * The controller here is the `translator.test.ts` double: the SDK's own
 * `ReplayStateTracker` stepped before each tick, so the guard reads the real
 * debounced state, plus the pause listeners the real controller keeps, told
 * by hand (`pause`), since the pause rule itself is `iracing-sdk`'s and is
 * tested there.
 */
import { _resetEventBus, getEventBus, initializeEventBus, type SimEventName } from "@iracedeck/event-bus";
import {
  CarLeftRight,
  initialPauseState,
  type PauseState,
  REPLAY_EXIT_GRACE_MS,
  type ReplaySeekHold,
  ReplayStateTracker,
  type SessionInfo,
  SessionState,
  type TelemetryCallback,
  type TelemetryData,
  TrkLoc,
} from "@iracedeck/iracing-sdk";
import { silentLogger } from "@iracedeck/logger";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { TranslatorController } from "./translator-controller.js";
import { _resetSimEventsIracing, initializeSimEventsIracing, readSimState } from "./translator.js";

type PauseListener = (paused: boolean, atMs: number) => void;

/** A `TranslatorController` double, held to the type without a cast. */
class FakeController implements TranslatorController {
  readonly pauseListeners = new Set<PauseListener>();
  pauseState: PauseState = initialPauseState();
  private readonly subscribers = new Map<string, TelemetryCallback>();
  private readonly replayState = new ReplayStateTracker();
  private sessionInfo: SessionInfo | null = null;

  subscribe(id: string, callback: TelemetryCallback): void {
    this.subscribers.set(id, callback);
    // The real controller starts offline with no telemetry.
    callback(null, false);
  }

  unsubscribe(id: string): void {
    this.subscribers.delete(id);
  }

  getSessionInfo(): SessionInfo | null {
    return this.sessionInfo;
  }

  getReplayState(nowMs: number = Date.now()): ReturnType<ReplayStateTracker["read"]> {
    return this.replayState.read(nowMs);
  }

  onPauseChange(listener: PauseListener): () => void {
    this.pauseListeners.add(listener);

    return () => {
      this.pauseListeners.delete(listener);
    };
  }

  getSessionInfoHealth(): ReturnType<TranslatorController["getSessionInfoHealth"]> {
    return { repairedKeys: [], failed: null, legacyMode: false };
  }

  getPauseState(): PauseState {
    return this.pauseState;
  }

  setSessionInfo(info: SessionInfo | null): void {
    this.sessionInfo = info;
  }

  /** The plugin's own replay seek (#1429), held as the real controller holds it. */
  holdForSeek(hold: ReplaySeekHold | null): void {
    this.replayState.holdForSeek(hold, Date.now());
  }

  /** One poll: the replay state steps (or resets on a disconnect) before every subscriber hears it. */
  tick(telemetry: TelemetryData | null, isConnected = true): void {
    if (telemetry) this.replayState.step(telemetry, this.sessionInfo, Date.now());
    else this.replayState.reset();

    for (const cb of [...this.subscribers.values()]) cb(telemetry, isConnected);
  }

  /** The controller's pause edge, told to every listener as `notifyPause` does. */
  pause(paused: boolean, atMs: number): void {
    for (const listener of [...this.pauseListeners]) listener(paused, atMs);
  }
}

function telemetry(overrides: Partial<TelemetryData> = {}): TelemetryData {
  return {
    OnPitRoad: false,
    PlayerCarInPitStall: false,
    IsOnTrack: true,
    IsReplayPlaying: false,
    PlayerTrackSurface: TrkLoc.OnTrack,
    PlayerCarMyIncidentCount: 0,
    SessionFlags: 0,
    SessionNum: 0,
    PitSvFlags: 0,
    EngineWarnings: 0,
    Speed: 0,
    CarLeftRight: CarLeftRight.Off,
    RPM: 0,
    Lap: 0,
    LapDistPct: 0,
    FuelLevel: 10,
    ...overrides,
  } as TelemetryData;
}

/** A replay opened mid-session: the car is still on track, the screen shows the replay. */
const REPLAY_OPENED: Partial<TelemetryData> = { IsReplayPlaying: true };
/** The driver out of the car, in the garage: iRacing reports it through `IsReplayPlaying` too. */
const OUT_OF_CAR: Partial<TelemetryData> = {
  IsReplayPlaying: true,
  IsOnTrack: false,
  IsInGarage: true,
  PlayerTrackSurface: TrkLoc.NotInWorld,
};

/** A session whose pit speed limit the speeding diff reads: 80 kph, 22.2 m/s. */
const PIT_LIMIT_SESSION = {
  SessionInfo: { Sessions: [{ SessionType: "Race" }] },
  WeekendInfo: { TrackID: 42, TrackPitSpeedLimit: "80.00 kph" },
} as unknown as SessionInfo;
const SPEEDING = 30;

/** A standing-start race, so the pre-start countdown (#829) runs. */
const STANDING_START_RACE = {
  SessionInfo: { Sessions: [{ SessionType: "Race" }] },
  WeekendInfo: { WeekendOptions: { StandingStart: 1 } },
} as unknown as SessionInfo;

type Published = { event: string; data: unknown; telemetry: unknown; timestamp: number };

describe("the translator's sim-state edges (issue #1759)", () => {
  let controller: FakeController;
  let published: Published[];

  /** Every event this file is about, plus the ones it orders them against. */
  const WATCHED: readonly SimEventName[] = [
    "sim.pauseChanged",
    "sim.liveViewChanged",
    "radar.changed",
    "pitSpeeding.started",
    "pitSpeeding.ended",
    "session.changed",
    "startLight.countdown.raised",
  ];

  const events = (): string[] => published.map((p) => p.event);
  const liveView = (): unknown[] => published.filter((p) => p.event === "sim.liveViewChanged").map((p) => p.data);

  beforeEach(() => {
    vi.useFakeTimers();
    initializeEventBus(silentLogger);
    published = [];

    for (const name of WATCHED) {
      getEventBus().subscribe(name, (ev) => {
        published.push({ event: ev.event, data: ev.data, telemetry: ev.telemetry, timestamp: ev.timestamp });
      });
    }

    controller = new FakeController();
    initializeSimEventsIracing(getEventBus(), controller, silentLogger, { onStepError: "rethrow" });
  });

  afterEach(() => {
    _resetSimEventsIracing();
    _resetEventBus();
    vi.useRealTimers();
  });

  /** Lets the replay grace (#1324) run out, so the next live tick is the first the guard takes as live. */
  function elapseReplayGrace(): void {
    vi.advanceTimersByTime(REPLAY_EXIT_GRACE_MS);
  }

  describe("sim.pauseChanged follows the controller's pause listener", () => {
    it("registers exactly one listener for the translator's life", () => {
      expect(controller.pauseListeners.size).toBe(1);
    });

    it("publishes each edge once, with the edge's time and the latest tick's telemetry", () => {
      const live = telemetry({ SessionTick: 100 } as Partial<TelemetryData>);

      controller.tick(live);
      controller.pause(true, 5_000);
      controller.pause(true, 5_010);
      controller.pause(false, 9_000);

      const pauses = published.filter((p) => p.event === "sim.pauseChanged");
      expect(pauses.map((p) => p.data)).toEqual([
        { from: false, to: true },
        { from: true, to: false },
      ]);
      expect(pauses.map((p) => p.timestamp)).toEqual([5_000, 9_000]);
      expect(pauses.every((p) => p.telemetry === live)).toBe(true);
    });

    it("never repeats an edge the controller repeats, nor publishes a running sim as resumed", () => {
      controller.pause(false, 1_000);

      expect(events()).toEqual([]);
    });

    it("publishes an edge told before any tick, with no telemetry, rather than dropping it", () => {
      controller.pause(true, 1_000);

      expect(published).toEqual([
        { event: "sim.pauseChanged", data: { from: false, to: true }, telemetry: null, timestamp: 1_000 },
      ]);
    });

    it("publishes the resume a disconnect tells before the subscribers hear it, with the last tick's telemetry", () => {
      const live = telemetry();

      controller.tick(live);
      controller.pause(true, 1_000);
      // The real controller's order on a lost connection: pause listeners first, then `(null, false)`.
      controller.pause(false, 2_000);
      controller.tick(null, false);

      const pauses = published.filter((p) => p.event === "sim.pauseChanged");
      expect(pauses.map((p) => p.data)).toEqual([
        { from: false, to: true },
        { from: true, to: false },
      ]);
      expect(pauses[1]?.telemetry).toBe(live);
    });

    it("is published between ticks, never from one: a tick while paused publishes no pause event", () => {
      controller.tick(telemetry());
      controller.pause(true, 1_000);
      published.length = 0;

      controller.tick(telemetry());

      expect(events()).not.toContain("sim.pauseChanged");
    });

    it("removes its listener when the translator is reset, so a later edge publishes nothing", () => {
      _resetSimEventsIracing();

      expect(controller.pauseListeners.size).toBe(0);

      controller.pause(true, 1_000);

      expect(events()).toEqual([]);
    });
  });

  describe("sim.liveViewChanged → true, before the entry teardown", () => {
    it("a replay opened mid-session: the leave comes before the radar's closing radar.changed", () => {
      controller.tick(telemetry({ CarLeftRight: CarLeftRight.CarLeft }));
      expect(events()).toEqual(["radar.changed"]);
      published.length = 0;

      controller.tick(telemetry({ CarLeftRight: CarLeftRight.CarLeft, ...REPLAY_OPENED }));

      expect(published.map((p) => [p.event, p.data])).toEqual([
        ["sim.liveViewChanged", { from: false, to: true }],
        ["radar.changed", { from: "left", to: "clear" }],
      ]);
    });

    it("the driver out of the car: the leave comes before the speeding cue's pitSpeeding.ended", () => {
      controller.setSessionInfo(PIT_LIMIT_SESSION);
      controller.tick(telemetry({ OnPitRoad: true, Speed: SPEEDING }));
      expect(events()).toEqual(["pitSpeeding.started"]);
      published.length = 0;

      controller.tick(telemetry({ OnPitRoad: false, Speed: 0, ...OUT_OF_CAR }));

      expect(events()).toEqual(["sim.liveViewChanged", "pitSpeeding.ended"]);
      expect(liveView()).toEqual([{ from: false, to: true }]);
    });

    it("is published once per leave, not on every tick out of the live view", () => {
      controller.tick(telemetry());
      controller.tick(telemetry(OUT_OF_CAR));
      controller.tick(telemetry(OUT_OF_CAR));
      vi.advanceTimersByTime(5_000);
      controller.tick(telemetry(OUT_OF_CAR));

      expect(liveView()).toEqual([{ from: false, to: true }]);
    });

    it("is published on the first tick of a translator that starts out of the live view, which starts out live", () => {
      controller.tick(telemetry(OUT_OF_CAR));

      expect(liveView()).toEqual([{ from: false, to: true }]);
    });
  });

  // The leave is the first event of its tick (#1759, amended 2026-11-30): a
  // line the pre-guard events fire on that tick then queues after the scenario
  // engine's live-view clear and plays, as it would anywhere outside the car.
  describe("sim.liveViewChanged → true, first in its tick", () => {
    it("comes before a start-countdown mark raised on the same tick", () => {
      controller.setSessionInfo(STANDING_START_RACE);
      // The countdown's silent observation, then its ceiling, then the 90 s mark
      // crossed on the very tick the driver climbs out.
      controller.tick(telemetry({ SessionState: SessionState.GetInCar, SessionTimeRemain: 120 }));
      controller.tick(telemetry({ SessionState: SessionState.GetInCar, SessionTimeRemain: 100 }));
      published.length = 0;

      controller.tick(telemetry({ SessionState: SessionState.GetInCar, SessionTimeRemain: 85, ...OUT_OF_CAR }));

      expect(published.map((p) => [p.event, p.data])).toEqual([
        ["sim.liveViewChanged", { from: false, to: true }],
        ["startLight.countdown.raised", { seconds: 90 }],
      ]);
    });

    it("comes before a same-tick session change, and before that change's own teardown", () => {
      controller.tick(telemetry({ CarLeftRight: CarLeftRight.CarLeft }));
      published.length = 0;

      controller.tick(telemetry({ CarLeftRight: CarLeftRight.CarLeft, SessionNum: 1, ...OUT_OF_CAR }));

      expect(published.map((p) => [p.event, p.data])).toEqual([
        ["sim.liveViewChanged", { from: false, to: true }],
        ["radar.changed", { from: "left", to: "clear" }],
        ["session.changed", { from: 0, to: 1 }],
      ]);
    });

    it("a tick whose frame throws after the leave publishes it once; the next tick runs the entry teardown without repeating it", () => {
      controller.tick(telemetry({ CarLeftRight: CarLeftRight.CarLeft }));
      published.length = 0;
      const getSessionInfo = controller.getSessionInfo.bind(controller);

      controller.getSessionInfo = () => {
        throw new Error("session info broke");
      };

      expect(() => controller.tick(telemetry({ CarLeftRight: CarLeftRight.CarLeft, ...OUT_OF_CAR }))).toThrow(
        "session info broke",
      );
      expect(published.map((p) => [p.event, p.data])).toEqual([["sim.liveViewChanged", { from: false, to: true }]]);

      controller.getSessionInfo = getSessionInfo;
      controller.tick(telemetry({ CarLeftRight: CarLeftRight.CarLeft, ...OUT_OF_CAR }));

      expect(published.map((p) => [p.event, p.data])).toEqual([
        ["sim.liveViewChanged", { from: false, to: true }],
        ["radar.changed", { from: "left", to: "clear" }],
      ]);
    });

    it("a leave whose tick threw before the guard is still answered by the return when the next tick is live", () => {
      controller.tick(telemetry());
      const getSessionInfo = controller.getSessionInfo.bind(controller);

      controller.getSessionInfo = () => {
        throw new Error("session info broke");
      };

      expect(() => controller.tick(telemetry(OUT_OF_CAR))).toThrow("session info broke");

      controller.getSessionInfo = getSessionInfo;
      // The connection drops and comes back straight into the car: the guard
      // never ran its entry, yet the bus was told the view was left.
      controller.tick(null, false);
      controller.tick(telemetry());
      controller.tick(telemetry());

      expect(liveView()).toEqual([
        { from: false, to: true },
        { from: true, to: false },
      ]);
    });
  });

  describe("sim.liveViewChanged → false, at the exit wipe", () => {
    it("is published on the first live tick, before that tick's live events", () => {
      controller.tick(telemetry());
      controller.tick(telemetry(OUT_OF_CAR));
      elapseReplayGrace();
      published.length = 0;

      controller.tick(telemetry({ CarLeftRight: CarLeftRight.CarRight }));

      expect(published.map((p) => [p.event, p.data])).toEqual([
        ["sim.liveViewChanged", { from: true, to: false }],
        ["radar.changed", { from: "clear", to: "right" }],
      ]);
    });

    it("is not published while the exit grace still holds, and only once after it", () => {
      controller.tick(telemetry());
      controller.tick(telemetry(REPLAY_OPENED));
      vi.advanceTimersByTime(REPLAY_EXIT_GRACE_MS / 2);
      controller.tick(telemetry());
      expect(liveView()).toEqual([{ from: false, to: true }]);

      vi.advanceTimersByTime(REPLAY_EXIT_GRACE_MS);
      controller.tick(telemetry());
      controller.tick(telemetry());

      expect(liveView()).toEqual([
        { from: false, to: true },
        { from: true, to: false },
      ]);
    });
  });

  describe("across a disconnect", () => {
    it("a disconnect out of the live view publishes neither edge; the first live tick after the reconnect publishes the return", () => {
      controller.tick(telemetry());
      controller.tick(telemetry(OUT_OF_CAR));
      published.length = 0;

      controller.tick(null, false);
      expect(liveView()).toEqual([]);

      // Reconnected, straight into the car: the controller's replay state starts live.
      controller.tick(telemetry({ CarLeftRight: CarLeftRight.CarLeft }));

      expect(published.map((p) => [p.event, p.data])).toEqual([
        ["sim.liveViewChanged", { from: true, to: false }],
        ["radar.changed", { from: "clear", to: "left" }],
      ]);
    });

    it("a reconnect straight back into a view without the live car publishes nothing", () => {
      controller.tick(telemetry());
      controller.tick(telemetry(OUT_OF_CAR));
      published.length = 0;

      controller.tick(null, false);
      controller.tick(telemetry(OUT_OF_CAR));
      controller.tick(telemetry(OUT_OF_CAR));

      expect(liveView()).toEqual([]);
      expect(readSimState()).toMatchObject({ raw: { instance: { lastTickInReplay: true, liveViewLeft: true } } });
    });

    it("a disconnect while live publishes nothing, and a reconnect into the live view publishes nothing", () => {
      controller.tick(telemetry());
      controller.tick(null, false);
      controller.tick(telemetry());

      expect(liveView()).toEqual([]);
    });
  });

  describe("a seek the controller's debounced state holds is no edge", () => {
    it("the plugin's own seek, held past the grace, publishes neither edge", () => {
      controller.tick(telemetry());
      controller.tick(telemetry(REPLAY_OPENED));
      published.length = 0;

      // The plugin seeks: the controller holds the replay sighting while
      // `IsReplayPlaying` reads false for longer than the grace alone covers.
      controller.holdForSeek({ remainingMs: 3 * REPLAY_EXIT_GRACE_MS, maxPastSightingMs: 4 * REPLAY_EXIT_GRACE_MS });

      for (let t = 0; t <= 2 * REPLAY_EXIT_GRACE_MS; t += 250) {
        controller.tick(telemetry());
        vi.advanceTimersByTime(250);
      }

      controller.tick(telemetry(REPLAY_OPENED));

      expect(liveView()).toEqual([]);
    });

    it("the blip after a seek, inside the grace, publishes neither edge", () => {
      controller.tick(telemetry());
      controller.tick(telemetry(REPLAY_OPENED));
      published.length = 0;

      controller.tick(telemetry());
      vi.advanceTimersByTime(300);
      controller.tick(telemetry());
      controller.tick(telemetry(REPLAY_OPENED));

      expect(liveView()).toEqual([]);
    });
  });

  describe("the Telemetry Snapshot", () => {
    it("reports the controller's pause state beside its replay state, and the translator's last published pause", () => {
      controller.tick(telemetry());
      controller.pauseState = { paused: true, sinceMs: 1_500, lastTick: 7, lastAdvanceAt: 1_000 };
      controller.pause(true, 1_500);

      const state = readSimState();

      if (!state.initialized || "curatedError" in state) throw new Error("expected the full shape");

      expect(state.raw.pause).toEqual({ paused: true, sinceMs: 1_500, lastTick: 7, lastAdvanceAt: 1_000 });
      expect(state.raw.instance.simPaused).toBe(true);
    });

    it("keeps the replay state and drops only the pause state in the degraded shape when the pause read throws", () => {
      controller.tick(telemetry());
      controller.getPauseState = () => {
        throw new Error("pause read broke");
      };

      const state = readSimState();

      if (!state.initialized || !("curatedError" in state)) throw new Error("expected the degraded shape");

      expect(state.curatedError).toBe("pause read broke");
      expect(state.raw.replay).not.toBeNull();
      expect(state.raw.pause).toBeNull();
    });
  });
});
