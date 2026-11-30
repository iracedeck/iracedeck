import type { IEventBus } from "@iracedeck/event-bus";
import type { TelemetryData } from "@iracedeck/iracing-sdk";
import type { ILogger } from "@iracedeck/logger";
import { classifySession } from "@iracedeck/sim-events-iracing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  _resetRadarEngine,
  getRadarVisualState,
  playRadarTest,
  type RadarDeps,
  readRadarDebugState,
  registerRadarEngine,
  setRadarEnabled,
  subscribeRadarVisualState,
} from "./radar-engine.js";

// ─── Hoisted mocks ─────────────────────────────────────────────────────────

const hoisted = await vi.hoisted(async () => {
  const { createFakeAudio } = await import("@iracedeck/audio-service/testing");
  const audio = createFakeAudio();
  const { playOnChannel, stopChannel, onChannelComplete } = audio;
  const getAudio = vi.fn(() => audio);

  const busHandlers = new Map<string, Set<(ev: unknown) => void>>();
  const subscribe = vi.fn((name: string, handler: (ev: unknown) => void) => {
    let set = busHandlers.get(name);

    if (!set) {
      set = new Set();
      busHandlers.set(name, set);
    }

    set.add(handler);

    return () => {
      set?.delete(handler);
    };
  });
  // Typed once so every `registerRadarEngine(hoisted.bus, radarDeps())` callsite
  // stays type-safe without a per-call `as never` escape hatch.
  const bus = { subscribe, unsubscribe: vi.fn(), publish: vi.fn() } as unknown as IEventBus;
  const publishRadar = (to: string, from = "clear"): void => {
    const set = busHandlers.get("radar.changed");

    if (!set) return;

    for (const h of Array.from(set)) h({ event: "radar.changed", data: { from, to } });
  };
  // `sim.pauseChanged` (issue #1759): `true` when the sim's clock stops.
  const publishPause = (to: boolean): void => {
    const set = busHandlers.get("sim.pauseChanged");

    if (!set) return;

    for (const h of Array.from(set)) h({ event: "sim.pauseChanged", data: { from: !to, to } });
  };

  const getLatestTelemetry = vi.fn<() => { OnPitRoad?: boolean } | null>();
  const rawSessionType = vi.fn<() => string>();

  return {
    audio,
    playOnChannel,
    stopChannel,
    onChannelComplete,
    getAudio,
    busHandlers,
    subscribe,
    bus,
    publishRadar,
    publishPause,
    getLatestTelemetry,
    rawSessionType,
  };
});

vi.mock("@iracedeck/audio-service", () => ({
  AudioChannel: { Ambient: 0, SFX: 1, Voice: 2, Radar: 3 },
  getAudio: hoisted.getAudio,
}));

/**
 * The engine's deps (#1378): the master on, and the two sim reads over the
 * hoisted stubs each case switches. `overrides` replaces any of them.
 */
function radarDeps(overrides: Partial<RadarDeps> = {}): RadarDeps {
  return {
    getMasterEnabled: () => true,
    getLatestTelemetry: () => hoisted.getLatestTelemetry() as TelemetryData | null,
    getSessionClass: () => classifySession(hoisted.rawSessionType()),
    ...overrides,
  };
}

const RADAR_CHANNEL = 3;

/**
 * Runs the microtasks queued so far: the resume's restart (issue #1759) runs
 * in one, once the publish that told it has finished. Fake timers leave
 * `queueMicrotask` real.
 */
const flushMicrotasks = (): Promise<void> => Promise.resolve();

beforeEach(() => {
  vi.useFakeTimers();
  hoisted.playOnChannel.mockClear();
  hoisted.stopChannel.mockClear();
  hoisted.onChannelComplete.mockClear();
  hoisted.subscribe.mockClear();
  hoisted.busHandlers.clear();
  hoisted.getLatestTelemetry.mockReset();
  hoisted.getLatestTelemetry.mockReturnValue({ OnPitRoad: false });
  hoisted.rawSessionType.mockReset();
  hoisted.rawSessionType.mockReturnValue("Race");
  // A case that takes the audio service down for its whole run sets its own
  // implementation; every other case gets the fake back.
  hoisted.getAudio.mockImplementation(() => hoisted.audio);
});

afterEach(() => {
  _resetRadarEngine();
  vi.useRealTimers();
});

describe("registerRadarEngine", () => {
  it("subscribes to radar.changed and sim.pauseChanged exactly once each, even if called twice", () => {
    registerRadarEngine(hoisted.bus, radarDeps());
    registerRadarEngine(hoisted.bus, radarDeps());

    expect(hoisted.subscribe).toHaveBeenCalledTimes(2);
    expect(hoisted.subscribe).toHaveBeenCalledWith("radar.changed", expect.any(Function));
    expect(hoisted.subscribe).toHaveBeenCalledWith("sim.pauseChanged", expect.any(Function));
  });

  it("throws when re-registered with a different bus instance", () => {
    registerRadarEngine(hoisted.bus, radarDeps());
    const otherBus = { subscribe: vi.fn(), unsubscribe: vi.fn(), publish: vi.fn() } as unknown as IEventBus;

    expect(() => registerRadarEngine(otherBus, radarDeps())).toThrow(/different event bus/);
    expect(otherBus.subscribe).not.toHaveBeenCalled();
  });

  // The spotter engine's rule (#1378): a same-bus re-registration replaces the
  // deps the engine reads live; a rejected one leaves them as they were.
  it("a same-bus re-registration replaces the deps the engine reads", () => {
    registerRadarEngine(hoisted.bus, radarDeps({ getSessionClass: () => classifySession("Lone Qualify") }));
    setRadarEnabled(true);
    hoisted.publishRadar("left");

    expect(hoisted.playOnChannel).not.toHaveBeenCalled();

    registerRadarEngine(hoisted.bus, radarDeps({ getSessionClass: () => classifySession("Race") }));
    hoisted.publishRadar("left");

    expect(hoisted.playOnChannel).toHaveBeenCalledWith(RADAR_CHANNEL, "sfx/radar/IRD-radar-left.mp3");
    expect(hoisted.subscribe).toHaveBeenCalledTimes(2);
  });

  it("a rejected different-bus registration leaves the deps as they were", () => {
    registerRadarEngine(hoisted.bus, radarDeps({ getMasterEnabled: () => true }));
    const otherBus = { subscribe: vi.fn(), unsubscribe: vi.fn(), publish: vi.fn() } as unknown as IEventBus;

    expect(() => registerRadarEngine(otherBus, radarDeps({ getMasterEnabled: () => false }))).toThrow(
      /different event bus/,
    );

    setRadarEnabled(true);
    hoisted.publishRadar("left");

    expect(hoisted.playOnChannel).toHaveBeenCalledWith(RADAR_CHANNEL, "sfx/radar/IRD-radar-left.mp3");
  });

  it("reads the sim only through its deps: pit road comes from the injected telemetry read", () => {
    let onPitRoad = true;
    registerRadarEngine(
      hoisted.bus,
      radarDeps({ getLatestTelemetry: () => ({ OnPitRoad: onPitRoad }) as TelemetryData }),
    );
    setRadarEnabled(true);
    hoisted.publishRadar("left");

    expect(hoisted.playOnChannel).not.toHaveBeenCalled();

    onPitRoad = false;
    hoisted.publishRadar("left");

    expect(hoisted.playOnChannel).toHaveBeenCalledTimes(1);
  });
});

describe("radar.changed → tick loop", () => {
  it("does nothing when the master gate is disabled", () => {
    registerRadarEngine(hoisted.bus, radarDeps());
    hoisted.publishRadar("left");

    expect(hoisted.playOnChannel).not.toHaveBeenCalled();
    expect(getRadarVisualState()).toBe("clear");
  });

  it("starts ticking on the Radar channel when enabled and state goes non-clear", () => {
    registerRadarEngine(hoisted.bus, radarDeps());
    setRadarEnabled(true);

    hoisted.publishRadar("left");

    expect(hoisted.playOnChannel).toHaveBeenCalledTimes(1);
    expect(hoisted.playOnChannel).toHaveBeenCalledWith(RADAR_CHANNEL, expect.stringContaining("IRD-radar-left"));

    vi.advanceTimersByTime(250);
    expect(hoisted.playOnChannel).toHaveBeenCalledTimes(2);

    vi.advanceTimersByTime(250);
    expect(hoisted.playOnChannel).toHaveBeenCalledTimes(3);
  });

  it("uses the 180 ms cadence for two-cars-same-side states", () => {
    registerRadarEngine(hoisted.bus, radarDeps());
    setRadarEnabled(true);
    hoisted.publishRadar("two-left");

    expect(hoisted.playOnChannel).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(180);
    expect(hoisted.playOnChannel).toHaveBeenCalledTimes(2);
  });

  it("uses the 230 ms cadence for both-sides", () => {
    registerRadarEngine(hoisted.bus, radarDeps());
    setRadarEnabled(true);
    hoisted.publishRadar("both");

    expect(hoisted.playOnChannel).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(230);
    expect(hoisted.playOnChannel).toHaveBeenCalledTimes(2);
  });

  it("stops the tick loop and silences the channel when state returns to clear", () => {
    registerRadarEngine(hoisted.bus, radarDeps());
    setRadarEnabled(true);
    hoisted.publishRadar("left");
    const beforeClearCalls = hoisted.playOnChannel.mock.calls.length;

    hoisted.publishRadar("clear", "left");

    expect(hoisted.stopChannel).toHaveBeenCalledWith(RADAR_CHANNEL);

    // Advance time — no further ticks should fire.
    vi.advanceTimersByTime(1000);
    expect(hoisted.playOnChannel).toHaveBeenCalledTimes(beforeClearCalls);
  });

  it("switches interval when state transitions between active states", () => {
    registerRadarEngine(hoisted.bus, radarDeps());
    setRadarEnabled(true);
    hoisted.publishRadar("left");
    expect(hoisted.playOnChannel).toHaveBeenCalledTimes(1);

    hoisted.publishRadar("two-right", "left");
    // New tick fires immediately, then at 180 ms cadence.
    expect(hoisted.playOnChannel).toHaveBeenCalledTimes(2);
    expect(hoisted.playOnChannel.mock.calls.at(-1)?.[1]).toContain("IRD-radar-right");

    vi.advanceTimersByTime(180);
    expect(hoisted.playOnChannel).toHaveBeenCalledTimes(3);
  });

  it("ignores repeated transitions to the same state", () => {
    registerRadarEngine(hoisted.bus, radarDeps());
    setRadarEnabled(true);
    hoisted.publishRadar("left");
    expect(hoisted.playOnChannel).toHaveBeenCalledTimes(1);

    hoisted.publishRadar("left", "left");
    expect(hoisted.playOnChannel).toHaveBeenCalledTimes(1);
  });
});

describe("pit-road suppression", () => {
  it("forces the visual state to clear and silences the channel while on pit road", () => {
    registerRadarEngine(hoisted.bus, radarDeps());
    setRadarEnabled(true);
    hoisted.publishRadar("left");
    expect(getRadarVisualState()).toBe("left");

    hoisted.getLatestTelemetry.mockReturnValue({ OnPitRoad: true });
    hoisted.publishRadar("both", "left");

    expect(getRadarVisualState()).toBe("clear");
    expect(hoisted.stopChannel).toHaveBeenCalledWith(RADAR_CHANNEL);
  });

  it("is a no-op when telemetry is missing", () => {
    registerRadarEngine(hoisted.bus, radarDeps());
    setRadarEnabled(true);
    hoisted.getLatestTelemetry.mockReturnValue(null);

    hoisted.publishRadar("left");

    expect(hoisted.playOnChannel).toHaveBeenCalledTimes(1);
    expect(getRadarVisualState()).toBe("left");
  });
});

// Issue #515: a plugin-supplied `getMasterEnabled` closure provides
// defense-in-depth alongside the imperative `enabled` flag. The engine
// reads it live on every `radar.changed` arrival AND on every scheduled
// tick, so the radar can't audibly fire when the plugin-wide master
// toggle is off — even if `setRadarEnabled(true)` was called.
describe("Race Engineer master gate (issue #515)", () => {
  it("does not fire ticks on radar.changed when the master gate is off", () => {
    let masterOn = false;
    registerRadarEngine(hoisted.bus, radarDeps({ getMasterEnabled: () => masterOn }));
    setRadarEnabled(true);

    hoisted.publishRadar("left");

    expect(hoisted.playOnChannel).not.toHaveBeenCalled();
  });

  it("fires normally when both `enabled` and the master gate are on", () => {
    let masterOn = true;
    registerRadarEngine(hoisted.bus, radarDeps({ getMasterEnabled: () => masterOn }));
    setRadarEnabled(true);

    hoisted.publishRadar("left");

    expect(hoisted.playOnChannel).toHaveBeenCalledTimes(1);
  });

  it("stops scheduled ticks mid-loop when the master gate flips off", () => {
    let masterOn = true;
    registerRadarEngine(hoisted.bus, radarDeps({ getMasterEnabled: () => masterOn }));
    setRadarEnabled(true);
    hoisted.publishRadar("left");
    expect(hoisted.playOnChannel).toHaveBeenCalledTimes(1);

    // Master gate flips off (e.g. user un-checks the global setting via PI).
    masterOn = false;

    // The next scheduled tick lands but the master-gate check inside
    // `fire()` aborts before `playOnChannel` is invoked.
    vi.advanceTimersByTime(250);
    expect(hoisted.playOnChannel).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(1000);
    expect(hoisted.playOnChannel).toHaveBeenCalledTimes(1);
  });

  it("re-firing radar.changed while master is off still suppresses the engine", () => {
    let masterOn = false;
    registerRadarEngine(hoisted.bus, radarDeps({ getMasterEnabled: () => masterOn }));
    setRadarEnabled(true);

    hoisted.publishRadar("left");
    hoisted.publishRadar("right", "left");
    hoisted.publishRadar("both", "right");

    expect(hoisted.playOnChannel).not.toHaveBeenCalled();
  });

  it("flipping the master gate back on lets the next radar.changed fire ticks", () => {
    let masterOn = false;
    registerRadarEngine(hoisted.bus, radarDeps({ getMasterEnabled: () => masterOn }));
    setRadarEnabled(true);

    hoisted.publishRadar("left");
    expect(hoisted.playOnChannel).not.toHaveBeenCalled();

    masterOn = true;
    hoisted.publishRadar("right", "left");
    expect(hoisted.playOnChannel).toHaveBeenCalledTimes(1);
    expect(hoisted.playOnChannel.mock.calls.at(-1)?.[1]).toContain("IRD-radar-right");
  });

  // Defense-in-depth: when the master gate aborts the tick, the icon
  // shouldn't stay "occupied" indefinitely. Without this, a failed
  // `setRadarEnabled(false)` (the failure mode this gate exists for)
  // would leave subscribers latched on the last non-clear state.
  it("clears latched visualState when the master gate aborts a scheduled tick", () => {
    let masterOn = true;
    registerRadarEngine(hoisted.bus, radarDeps({ getMasterEnabled: () => masterOn }));
    setRadarEnabled(true);
    hoisted.publishRadar("left");
    expect(getRadarVisualState()).toBe("left");

    masterOn = false;
    vi.advanceTimersByTime(250);

    expect(getRadarVisualState()).toBe("clear");
  });

  it("clears latched visualState when the master gate suppresses a radar.changed event", () => {
    let masterOn = true;
    registerRadarEngine(hoisted.bus, radarDeps({ getMasterEnabled: () => masterOn }));
    setRadarEnabled(true);
    hoisted.publishRadar("left");
    expect(getRadarVisualState()).toBe("left");

    // Master flips off, then a fresh transition arrives. The handler
    // aborts at the master-gate check before processing `to`, but
    // clears the stale latched state so subscribers don't keep
    // showing the previous "occupied" icon.
    masterOn = false;
    hoisted.publishRadar("right", "left");

    expect(getRadarVisualState()).toBe("clear");
  });
});

describe("Lone Qualify suppression", () => {
  it("ignores events during Lone Qualify", () => {
    registerRadarEngine(hoisted.bus, radarDeps());
    setRadarEnabled(true);
    hoisted.rawSessionType.mockReturnValue("Lone Qualify");

    hoisted.publishRadar("left");

    expect(hoisted.playOnChannel).not.toHaveBeenCalled();
    expect(getRadarVisualState()).toBe("clear");
  });

  it("tears down an already-running loop when the session flips to Lone Qualify", () => {
    registerRadarEngine(hoisted.bus, radarDeps());
    setRadarEnabled(true);
    hoisted.publishRadar("left");
    expect(getRadarVisualState()).toBe("left");

    hoisted.rawSessionType.mockReturnValue("Lone Qualify");
    hoisted.publishRadar("both", "left");

    expect(getRadarVisualState()).toBe("clear");
    expect(hoisted.stopChannel).toHaveBeenCalledWith(RADAR_CHANNEL);
  });
});

describe("setRadarEnabled", () => {
  it("clears visual state, stops the channel, and notifies listeners on disable", () => {
    registerRadarEngine(hoisted.bus, radarDeps());
    setRadarEnabled(true);
    hoisted.publishRadar("left");
    expect(getRadarVisualState()).toBe("left");

    const listener = vi.fn();
    subscribeRadarVisualState(listener);

    setRadarEnabled(false);

    expect(hoisted.stopChannel).toHaveBeenCalledWith(RADAR_CHANNEL);
    expect(getRadarVisualState()).toBe("clear");
    expect(listener).toHaveBeenCalledWith("clear");
  });

  it("is idempotent when re-enabled — waits for next event before playing", () => {
    registerRadarEngine(hoisted.bus, radarDeps());
    setRadarEnabled(true);
    setRadarEnabled(true);

    expect(hoisted.playOnChannel).not.toHaveBeenCalled();

    hoisted.publishRadar("left");
    expect(hoisted.playOnChannel).toHaveBeenCalledTimes(1);
  });
});

describe("playRadarTest", () => {
  it("plays left → right → both in order with a 250 ms gap between clips", () => {
    registerRadarEngine(hoisted.bus, radarDeps());
    playRadarTest();

    expect(hoisted.playOnChannel).toHaveBeenCalledTimes(1);
    expect(hoisted.playOnChannel.mock.calls[0][1]).toContain("IRD-radar-left");

    // Simulate the first clip finishing.
    const firstCallback = hoisted.onChannelComplete.mock.calls.at(-1)?.[1] as () => void;
    firstCallback();
    vi.advanceTimersByTime(250);

    expect(hoisted.playOnChannel).toHaveBeenCalledTimes(2);
    expect(hoisted.playOnChannel.mock.calls[1][1]).toContain("IRD-radar-right");

    const secondCallback = hoisted.onChannelComplete.mock.calls.at(-1)?.[1] as () => void;
    secondCallback();
    vi.advanceTimersByTime(250);

    expect(hoisted.playOnChannel).toHaveBeenCalledTimes(3);
    expect(hoisted.playOnChannel.mock.calls[2][1]).toContain("IRD-radar-both");

    const thirdCallback = hoisted.onChannelComplete.mock.calls.at(-1)?.[1] as () => void;
    thirdCallback();
    vi.advanceTimersByTime(250);

    // No fourth clip.
    expect(hoisted.playOnChannel).toHaveBeenCalledTimes(3);
  });

  it("works regardless of the master gate", () => {
    registerRadarEngine(hoisted.bus, radarDeps());
    // enabled=false — test button still plays.
    playRadarTest();

    expect(hoisted.playOnChannel).toHaveBeenCalledTimes(1);
  });

  it("is a no-op if called while a sequence is already in flight", () => {
    registerRadarEngine(hoisted.bus, radarDeps());
    playRadarTest();
    expect(hoisted.playOnChannel).toHaveBeenCalledTimes(1);

    // Second press before the first sequence completes → ignored.
    playRadarTest();
    expect(hoisted.playOnChannel).toHaveBeenCalledTimes(1);
  });

  it("clears the in-flight guard when the audio engine refuses playback", () => {
    registerRadarEngine(hoisted.bus, radarDeps());
    hoisted.playOnChannel.mockReturnValueOnce(false);

    playRadarTest();
    expect(hoisted.playOnChannel).toHaveBeenCalledTimes(1);

    // Guard cleared synchronously so a later press can retry.
    hoisted.playOnChannel.mockReturnValue(true);
    playRadarTest();
    expect(hoisted.playOnChannel).toHaveBeenCalledTimes(2);
  });

  it("suspends the live tick loop while the preview is playing", () => {
    registerRadarEngine(hoisted.bus, radarDeps());
    setRadarEnabled(true);
    hoisted.publishRadar("left");
    const liveCalls = hoisted.playOnChannel.mock.calls.length;

    playRadarTest();
    // First test clip plays; no tick fires while test is in flight.
    vi.advanceTimersByTime(10_000);
    const callsDuringTest = hoisted.playOnChannel.mock.calls.length;

    // Only the 1 test-clip call (live loop's outstanding timer cleared).
    expect(callsDuringTest - liveCalls).toBe(1);
    expect(hoisted.playOnChannel.mock.calls[liveCalls][1]).toContain("IRD-radar-left");
  });

  it("ignores live radar events mid-preview but still updates visual state", () => {
    registerRadarEngine(hoisted.bus, radarDeps());
    setRadarEnabled(true);
    hoisted.publishRadar("left");
    const callsBeforeTest = hoisted.playOnChannel.mock.calls.length;

    playRadarTest();

    // Live transition during preview — visual flips, but no extra live playback.
    hoisted.publishRadar("both", "left");
    expect(getRadarVisualState()).toBe("both");
    // playRadarTest has fired 1 clip; live event added no playback on top.
    expect(hoisted.playOnChannel.mock.calls.length - callsBeforeTest).toBe(1);
  });

  it("resumes the live tick loop at the current state after the preview completes", () => {
    registerRadarEngine(hoisted.bus, radarDeps());
    setRadarEnabled(true);
    hoisted.publishRadar("left");
    playRadarTest();

    // Drive the 3-clip sequence to completion via the registered channel-complete callbacks.
    for (let i = 0; i < 3; i++) {
      const cb = hoisted.onChannelComplete.mock.calls.at(-1)?.[1] as () => void;
      cb();
      vi.advanceTimersByTime(250);
    }

    // After the preview, the live loop resumes using the current visual state.
    const lastCall = hoisted.playOnChannel.mock.calls.at(-1);
    expect(lastCall?.[1]).toContain("IRD-radar-left");
  });

  it("clears the in-flight guard when the master is disabled mid-preview", () => {
    registerRadarEngine(hoisted.bus, radarDeps());
    setRadarEnabled(true);
    playRadarTest();
    expect(hoisted.playOnChannel).toHaveBeenCalledTimes(1);

    // Master off during preview → guard cleared so the button works after re-enable.
    setRadarEnabled(false);
    setRadarEnabled(true);

    playRadarTest();
    expect(hoisted.playOnChannel).toHaveBeenCalledTimes(2);
  });
});

describe("subscribeRadarVisualState", () => {
  it("notifies on transitions and stops after unsubscribe", () => {
    registerRadarEngine(hoisted.bus, radarDeps());
    setRadarEnabled(true);

    const listener = vi.fn();
    const unsubscribe = subscribeRadarVisualState(listener);

    hoisted.publishRadar("left");
    expect(listener).toHaveBeenCalledWith("left");

    unsubscribe();

    hoisted.publishRadar("both", "left");
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("does not fire when transitioning between identical states", () => {
    registerRadarEngine(hoisted.bus, radarDeps());
    setRadarEnabled(true);

    const listener = vi.fn();
    subscribeRadarVisualState(listener);

    hoisted.publishRadar("left");
    hoisted.publishRadar("left", "left");

    expect(listener).toHaveBeenCalledTimes(1);
  });
});

// Issue #1759: the sim's clock stopped. The pause silences the loop and any
// test preview, the frozen state stays on the key, and the resume brings the
// loop back for a state a fresh `radar.changed` would still sound.
describe("sim.pauseChanged", () => {
  it("a pause stops the loop and the channel and keeps visualState", () => {
    registerRadarEngine(hoisted.bus, radarDeps());
    setRadarEnabled(true);
    hoisted.publishRadar("left");
    const listener = vi.fn();
    subscribeRadarVisualState(listener);

    hoisted.publishPause(true);

    expect(hoisted.stopChannel).toHaveBeenCalledWith(RADAR_CHANNEL);
    expect(getRadarVisualState()).toBe("left");
    expect(listener).not.toHaveBeenCalled();
    expect(readRadarDebugState()).toMatchObject({ ticking: false, simPaused: true, visualState: "left" });

    hoisted.playOnChannel.mockClear();
    vi.advanceTimersByTime(5000);
    expect(hoisted.playOnChannel).not.toHaveBeenCalled();
  });

  it("a pause before the audio service is up stops the loop and sets the flag, logging the failed stop at debug", () => {
    const debug = vi.fn();
    const logger = { debug } as unknown as ILogger;
    registerRadarEngine(hoisted.bus, radarDeps({ logger }));
    setRadarEnabled(true);
    hoisted.publishRadar("left");
    expect(readRadarDebugState().ticking).toBe(true);
    hoisted.getAudio.mockImplementationOnce(() => {
      throw new Error("audio service not initialised");
    });

    expect(() => hoisted.publishPause(true)).not.toThrow();

    expect(readRadarDebugState()).toMatchObject({ ticking: false, simPaused: true, visualState: "left" });
    expect(debug).toHaveBeenCalledWith("Radar stop on pause failed: Error: audio service not initialised");
    hoisted.playOnChannel.mockClear();
    vi.advanceTimersByTime(2000);
    expect(hoisted.playOnChannel).not.toHaveBeenCalled();
  });

  it("a pause with the radar disabled still stops the channel and sets the flag", () => {
    registerRadarEngine(hoisted.bus, radarDeps());

    hoisted.publishPause(true);

    expect(hoisted.stopChannel).toHaveBeenCalledWith(RADAR_CHANNEL);
    expect(readRadarDebugState()).toMatchObject({ enabled: false, simPaused: true });
  });

  it("a pause aborts a running test preview, as a disable does", () => {
    registerRadarEngine(hoisted.bus, radarDeps());
    playRadarTest();
    expect(hoisted.playOnChannel).toHaveBeenCalledTimes(1);
    const firstClipDone = hoisted.onChannelComplete.mock.calls.at(-1)?.[1] as () => void;
    const generation = readRadarDebugState().testSequenceGeneration;

    hoisted.publishPause(true);

    expect(hoisted.stopChannel).toHaveBeenCalledWith(RADAR_CHANNEL);
    expect(readRadarDebugState()).toMatchObject({
      testSequenceInFlight: false,
      testSequenceGeneration: generation + 1,
    });

    // The aborted preview's completion is inert: no next clip.
    firstClipDone();
    vi.advanceTimersByTime(1000);
    expect(hoisted.playOnChannel).toHaveBeenCalledTimes(1);
  });

  it("a Test press while paused plays, and its end does not restart the live loop", () => {
    registerRadarEngine(hoisted.bus, radarDeps());
    setRadarEnabled(true);
    hoisted.publishRadar("left");
    hoisted.publishPause(true);
    hoisted.playOnChannel.mockClear();

    playRadarTest();
    expect(hoisted.playOnChannel).toHaveBeenCalledTimes(1);

    for (let i = 0; i < 3; i++) {
      const cb = hoisted.onChannelComplete.mock.calls.at(-1)?.[1] as () => void;
      cb();
      vi.advanceTimersByTime(250);
    }

    // The three preview clips, and no live tick after them.
    expect(hoisted.playOnChannel).toHaveBeenCalledTimes(3);
    vi.advanceTimersByTime(2000);
    expect(hoisted.playOnChannel).toHaveBeenCalledTimes(3);
  });

  it("a radar.changed while paused updates the state and plays nothing", () => {
    registerRadarEngine(hoisted.bus, radarDeps());
    setRadarEnabled(true);
    hoisted.publishPause(true);

    hoisted.publishRadar("right");

    expect(getRadarVisualState()).toBe("right");
    vi.advanceTimersByTime(2000);
    expect(hoisted.playOnChannel).not.toHaveBeenCalled();
  });

  it("the resume restarts the loop for a non-clear state, once the publish has finished", async () => {
    registerRadarEngine(hoisted.bus, radarDeps());
    setRadarEnabled(true);
    hoisted.publishRadar("two-left");
    hoisted.publishPause(true);
    vi.advanceTimersByTime(3000);
    hoisted.playOnChannel.mockClear();

    hoisted.publishPause(false);
    await flushMicrotasks();

    expect(hoisted.playOnChannel).toHaveBeenCalledTimes(1);
    expect(hoisted.playOnChannel).toHaveBeenCalledWith(RADAR_CHANNEL, "sfx/radar/IRD-radar-left.mp3");
    vi.advanceTimersByTime(180);
    expect(hoisted.playOnChannel).toHaveBeenCalledTimes(2);
    expect(readRadarDebugState()).toMatchObject({ ticking: true, simPaused: false });
  });

  it("a disconnect while paused plays nothing: the teardown's clear in the same run wins over the resume", async () => {
    // The controller tells "running" before `connection-lost`, and the
    // translator's disconnect teardown then publishes `radar.changed → clear`,
    // all in one synchronous run.
    registerRadarEngine(hoisted.bus, radarDeps());
    setRadarEnabled(true);
    hoisted.publishRadar("left");
    hoisted.publishPause(true);
    hoisted.playOnChannel.mockClear();

    hoisted.publishPause(false);
    hoisted.publishRadar("clear", "left");
    await flushMicrotasks();
    vi.advanceTimersByTime(2000);

    expect(hoisted.playOnChannel).not.toHaveBeenCalled();
    expect(getRadarVisualState()).toBe("clear");
    expect(readRadarDebugState()).toMatchObject({ ticking: false, simPaused: false });
  });

  it("a resume whose tick moves the car plays the new state once, not twice", async () => {
    // The advancing tick's `radar.changed` comes after the resume, in the same
    // run, and starts the loop itself.
    registerRadarEngine(hoisted.bus, radarDeps());
    setRadarEnabled(true);
    hoisted.publishRadar("left");
    hoisted.publishPause(true);
    hoisted.playOnChannel.mockClear();

    hoisted.publishPause(false);
    hoisted.publishRadar("right", "left");
    await flushMicrotasks();

    expect(hoisted.playOnChannel.mock.calls).toEqual([[RADAR_CHANNEL, "sfx/radar/IRD-radar-right.mp3"]]);
    vi.advanceTimersByTime(250);
    expect(hoisted.playOnChannel).toHaveBeenCalledTimes(2);
  });

  it("a pause again in the same run leaves the resume's restart inert", async () => {
    registerRadarEngine(hoisted.bus, radarDeps());
    setRadarEnabled(true);
    hoisted.publishRadar("left");
    hoisted.publishPause(true);
    hoisted.playOnChannel.mockClear();

    hoisted.publishPause(false);
    hoisted.publishPause(true);
    await flushMicrotasks();
    vi.advanceTimersByTime(2000);

    expect(hoisted.playOnChannel).not.toHaveBeenCalled();
    expect(readRadarDebugState()).toMatchObject({ ticking: false, simPaused: true });
  });

  it("a restart that fails before the audio service is up is caught and logged at debug", async () => {
    const debug = vi.fn();
    registerRadarEngine(hoisted.bus, radarDeps({ logger: { debug } as unknown as ILogger }));
    setRadarEnabled(true);
    hoisted.publishRadar("left");
    hoisted.publishPause(true);
    hoisted.getAudio.mockImplementationOnce(() => {
      throw new Error("audio service not initialised");
    });

    hoisted.publishPause(false);
    await flushMicrotasks();

    expect(debug).toHaveBeenCalledWith("Radar restart on resume failed: Error: audio service not initialised");
    expect(readRadarDebugState()).toMatchObject({ ticking: false, simPaused: false });
  });

  it("the resume starts the loop for a state that arrived during the pause", async () => {
    registerRadarEngine(hoisted.bus, radarDeps());
    setRadarEnabled(true);
    hoisted.publishPause(true);
    hoisted.publishRadar("both");

    hoisted.publishPause(false);
    await flushMicrotasks();

    expect(hoisted.playOnChannel).toHaveBeenCalledWith(RADAR_CHANNEL, "sfx/radar/IRD-radar-both.mp3");
  });

  it("the resume plays nothing for a clear state", async () => {
    registerRadarEngine(hoisted.bus, radarDeps());
    setRadarEnabled(true);
    hoisted.publishPause(true);

    hoisted.publishPause(false);
    await flushMicrotasks();
    vi.advanceTimersByTime(2000);

    expect(hoisted.playOnChannel).not.toHaveBeenCalled();
  });

  it("the resume does not restart the loop on pit road, and clears the state as a fresh radar.changed would", async () => {
    registerRadarEngine(hoisted.bus, radarDeps());
    setRadarEnabled(true);
    hoisted.publishRadar("left");
    hoisted.publishPause(true);
    hoisted.playOnChannel.mockClear();

    hoisted.getLatestTelemetry.mockReturnValue({ OnPitRoad: true });
    hoisted.publishPause(false);
    await flushMicrotasks();
    vi.advanceTimersByTime(2000);

    expect(hoisted.playOnChannel).not.toHaveBeenCalled();
    expect(getRadarVisualState()).toBe("clear");
  });

  it("the resume does not restart the loop with the master off", async () => {
    let masterOn = true;
    registerRadarEngine(hoisted.bus, radarDeps({ getMasterEnabled: () => masterOn }));
    setRadarEnabled(true);
    hoisted.publishRadar("left");
    hoisted.publishPause(true);
    hoisted.playOnChannel.mockClear();

    masterOn = false;
    hoisted.publishPause(false);
    await flushMicrotasks();
    vi.advanceTimersByTime(2000);

    expect(hoisted.playOnChannel).not.toHaveBeenCalled();
    expect(getRadarVisualState()).toBe("clear");
  });

  it("the resume does not restart the loop in Lone Qualify", async () => {
    registerRadarEngine(hoisted.bus, radarDeps());
    setRadarEnabled(true);
    hoisted.publishRadar("left");
    hoisted.publishPause(true);
    hoisted.playOnChannel.mockClear();

    hoisted.rawSessionType.mockReturnValue("Lone Qualify");
    hoisted.publishPause(false);
    await flushMicrotasks();
    vi.advanceTimersByTime(2000);

    expect(hoisted.playOnChannel).not.toHaveBeenCalled();
  });

  it("the resume does not start a loop for a radar disabled during the pause", async () => {
    registerRadarEngine(hoisted.bus, radarDeps());
    setRadarEnabled(true);
    hoisted.publishRadar("left");
    hoisted.publishPause(true);
    setRadarEnabled(false);
    hoisted.playOnChannel.mockClear();

    hoisted.publishPause(false);
    await flushMicrotasks();
    vi.advanceTimersByTime(2000);

    expect(hoisted.playOnChannel).not.toHaveBeenCalled();
  });

  it("a resume while a Test preview plays leaves the live loop to the preview's end", async () => {
    registerRadarEngine(hoisted.bus, radarDeps());
    setRadarEnabled(true);
    hoisted.publishRadar("right");
    hoisted.publishPause(true);
    playRadarTest();
    hoisted.playOnChannel.mockClear();

    hoisted.publishPause(false);
    await flushMicrotasks();
    // No live tick on top of the preview clip.
    expect(hoisted.playOnChannel).not.toHaveBeenCalled();
    expect(readRadarDebugState().ticking).toBe(false);

    for (let i = 0; i < 3; i++) {
      const cb = hoisted.onChannelComplete.mock.calls.at(-1)?.[1] as () => void;
      cb();
      vi.advanceTimersByTime(250);
    }

    // The preview's own second and third clips, then the live `right` its end
    // restarts. The preview's `right` alone would not prove the restart.
    expect(hoisted.playOnChannel.mock.calls).toEqual([
      [RADAR_CHANNEL, "sfx/radar/IRD-radar-right.mp3"],
      [RADAR_CHANNEL, "sfx/radar/IRD-radar-both.mp3"],
      [RADAR_CHANNEL, "sfx/radar/IRD-radar-right.mp3"],
    ]);
    expect(readRadarDebugState()).toMatchObject({ ticking: true, testSequenceInFlight: false, visualState: "right" });
    vi.advanceTimersByTime(250);
    expect(hoisted.playOnChannel).toHaveBeenCalledTimes(4);
  });

  /** Where the car is when the sim resumes; `master` is the master gate the case's deps read. */
  type ResumeWhere = { where: string; leave: (master: { on: boolean }) => void };

  it.each<ResumeWhere>([
    { where: "on pit road", leave: () => hoisted.getLatestTelemetry.mockReturnValue({ OnPitRoad: true }) },
    { where: "in Lone Qualify", leave: () => hoisted.rawSessionType.mockReturnValue("Lone Qualify") },
    {
      where: "with the master off",
      leave: (master) => {
        master.on = false;
      },
    },
  ])("a Test preview that ends after a resume $where plays no live loop and clears the state", async ({ leave }) => {
    const master = { on: true };
    registerRadarEngine(hoisted.bus, radarDeps({ getMasterEnabled: () => master.on }));
    setRadarEnabled(true);
    hoisted.publishRadar("left");
    hoisted.publishPause(true);
    playRadarTest();
    hoisted.playOnChannel.mockClear();

    leave(master);
    hoisted.publishPause(false);
    await flushMicrotasks();

    for (let i = 0; i < 3; i++) {
      const cb = hoisted.onChannelComplete.mock.calls.at(-1)?.[1] as () => void;
      cb();
      vi.advanceTimersByTime(250);
    }

    // Only the preview's own second and third clips: its end runs the live
    // checks the resume could not, while the preview held the channel.
    expect(hoisted.playOnChannel.mock.calls).toEqual([
      [RADAR_CHANNEL, "sfx/radar/IRD-radar-right.mp3"],
      [RADAR_CHANNEL, "sfx/radar/IRD-radar-both.mp3"],
    ]);
    vi.advanceTimersByTime(2000);
    expect(hoisted.playOnChannel).toHaveBeenCalledTimes(2);
    expect(readRadarDebugState()).toMatchObject({ ticking: false, testSequenceInFlight: false, visualState: "clear" });
  });

  it("a resume on pit road before the audio service is up still clears a state latched while paused", async () => {
    const debug = vi.fn();
    registerRadarEngine(hoisted.bus, radarDeps({ logger: { debug } as unknown as ILogger }));
    setRadarEnabled(true);
    const listener = vi.fn();
    subscribeRadarVisualState(listener);
    hoisted.getAudio.mockImplementation(() => {
      throw new Error("audio service not initialised");
    });

    hoisted.publishPause(true);
    hoisted.publishRadar("left");
    expect(getRadarVisualState()).toBe("left");

    hoisted.getLatestTelemetry.mockReturnValue({ OnPitRoad: true });
    hoisted.publishPause(false);
    await flushMicrotasks();

    expect(getRadarVisualState()).toBe("clear");
    expect(listener).toHaveBeenLastCalledWith("clear");
    expect(debug).toHaveBeenCalledWith("Radar stop on clear failed: Error: audio service not initialised");
    expect(debug).not.toHaveBeenCalledWith(expect.stringContaining("Radar restart on resume failed"));
    expect(readRadarDebugState()).toMatchObject({ ticking: false, simPaused: false });
  });

  it("a repeated edge is ignored, and a reset clears the flag", () => {
    registerRadarEngine(hoisted.bus, radarDeps());
    hoisted.publishPause(true);
    hoisted.publishPause(true);

    expect(hoisted.stopChannel).toHaveBeenCalledTimes(1);

    _resetRadarEngine();
    expect(readRadarDebugState().simPaused).toBe(false);
  });
});
