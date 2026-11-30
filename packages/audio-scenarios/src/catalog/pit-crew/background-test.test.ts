import type { IEventBus, SimEventOf } from "@iracedeck/event-bus";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  _resetBackgroundTest,
  isBackgroundTestInFlight,
  playBackgroundTest,
  readBackgroundTestDebugState,
  registerBackgroundTestPauseStop,
} from "./background-test.js";

const hoisted = await vi.hoisted(async () => {
  const { createFakeAudio } = await import("@iracedeck/audio-service/testing");
  const audio = createFakeAudio();
  const { playOnChannel, stopChannel } = audio;
  const getAudio = vi.fn(() => audio);

  return { audio, playOnChannel, stopChannel, getAudio };
});

vi.mock("@iracedeck/audio-service", () => ({
  AudioChannel: { Ambient: 0, SFX: 1, Voice: 2, Radar: 3 },
  getAudio: hoisted.getAudio,
}));

const engine = vi.hoisted(() => {
  const playFramePreview = vi.fn<(frameName: string, holdMs: number, onComplete?: () => void) => string>(
    () => "no-frame",
  );
  const initialized = { value: false };

  return { playFramePreview, initialized };
});

vi.mock("../../interpreter.js", () => ({
  isAudioScenariosInitialized: () => engine.initialized.value,
  getScenarioEngine: () => ({ playFramePreview: engine.playFramePreview }),
}));

const AMBIENT = 0;
const SFX = 1;
const TICK_OPEN = "sfx/IRD-tick-open.mp3";
const TICK_CLOSE = "sfx/IRD-tick-close.mp3";
const AMBIENT_LOOP = "sfx/IRD-ambient-pit.mp3";
const TEST_DURATION_MS = 2500;

beforeEach(() => {
  vi.useFakeTimers();
  hoisted.playOnChannel.mockClear();
  hoisted.stopChannel.mockClear();
  hoisted.getAudio.mockClear();
  hoisted.getAudio.mockImplementation(() => hoisted.audio);
  engine.playFramePreview.mockReset().mockReturnValue("no-frame");
  engine.initialized.value = false;
});

afterEach(() => {
  _resetBackgroundTest();
  vi.useRealTimers();
});

describe("playBackgroundTest — the built-in fallback", () => {
  it("plays tick-open + ambient loop immediately, then stops ambient + plays tick-close after the test window", () => {
    playBackgroundTest();

    expect(hoisted.playOnChannel).toHaveBeenCalledWith(SFX, TICK_OPEN);
    expect(hoisted.playOnChannel).toHaveBeenCalledWith(AMBIENT, AMBIENT_LOOP, true);
    expect(hoisted.stopChannel).not.toHaveBeenCalled();

    vi.advanceTimersByTime(TEST_DURATION_MS);

    expect(hoisted.stopChannel).toHaveBeenCalledWith(AMBIENT);
    expect(hoisted.playOnChannel).toHaveBeenCalledWith(SFX, TICK_CLOSE);
  });

  it("invokes onComplete after the close-tick fires (lets caller restore bus volumes)", () => {
    const onComplete = vi.fn();
    playBackgroundTest(onComplete);

    expect(onComplete).not.toHaveBeenCalled();

    vi.advanceTimersByTime(TEST_DURATION_MS);

    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it("is idempotent against double-press while a sequence is in flight", () => {
    playBackgroundTest();
    hoisted.playOnChannel.mockClear();

    playBackgroundTest();

    expect(hoisted.playOnChannel).not.toHaveBeenCalled();

    vi.advanceTimersByTime(TEST_DURATION_MS);
    hoisted.playOnChannel.mockClear();

    // After the in-flight test finishes, a fresh press starts a new sequence.
    playBackgroundTest();
    expect(hoisted.playOnChannel).toHaveBeenCalledWith(SFX, TICK_OPEN);
  });

  it("beeps off: plays the ambient loop alone and never a tick (issue #1064)", () => {
    const onComplete = vi.fn();
    playBackgroundTest(onComplete, { beeps: false, ambience: true });

    expect(hoisted.playOnChannel).toHaveBeenCalledTimes(1);
    expect(hoisted.playOnChannel).toHaveBeenCalledWith(AMBIENT, AMBIENT_LOOP, true);

    vi.advanceTimersByTime(TEST_DURATION_MS);

    expect(hoisted.stopChannel).toHaveBeenCalledWith(AMBIENT);
    expect(hoisted.playOnChannel).toHaveBeenCalledTimes(1);
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it("ambience off: plays the two ticks and never touches the Ambient channel (issue #1064)", () => {
    const onComplete = vi.fn();
    playBackgroundTest(onComplete, { beeps: true, ambience: false });

    expect(hoisted.playOnChannel).toHaveBeenCalledTimes(1);
    expect(hoisted.playOnChannel).toHaveBeenCalledWith(SFX, TICK_OPEN);

    vi.advanceTimersByTime(TEST_DURATION_MS);

    expect(hoisted.stopChannel).not.toHaveBeenCalled();
    expect(hoisted.playOnChannel).toHaveBeenCalledTimes(2);
    expect(hoisted.playOnChannel).toHaveBeenLastCalledWith(SFX, TICK_CLOSE);
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it("both off: plays nothing, completes on the spot, and holds no in-flight flag (issue #1064)", () => {
    const onComplete = vi.fn();
    playBackgroundTest(onComplete, { beeps: false, ambience: false });

    expect(hoisted.playOnChannel).not.toHaveBeenCalled();
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(isBackgroundTestInFlight()).toBe(false);

    // Not idempotent-blocked either: a press with the switches back on plays.
    playBackgroundTest();
    expect(hoisted.playOnChannel).toHaveBeenCalledWith(SFX, TICK_OPEN);

    vi.advanceTimersByTime(TEST_DURATION_MS);
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it("clears the pending close-tick timer when reset (no post-reset side effects)", () => {
    const onComplete = vi.fn();
    playBackgroundTest(onComplete);
    hoisted.playOnChannel.mockClear();
    hoisted.stopChannel.mockClear();

    _resetBackgroundTest();
    vi.advanceTimersByTime(TEST_DURATION_MS * 2);

    // After reset, the queued close-tick / ambient stop / onComplete must NOT
    // fire — otherwise mocked audio calls leak across tests.
    expect(hoisted.playOnChannel).not.toHaveBeenCalled();
    expect(hoisted.stopChannel).not.toHaveBeenCalled();
    expect(onComplete).not.toHaveBeenCalled();

    // The flag is also cleared so a fresh playBackgroundTest can start.
    playBackgroundTest();
    expect(hoisted.playOnChannel).toHaveBeenCalledWith(SFX, TICK_OPEN);
  });
});

describe("playBackgroundTest — the active voice's frame (issue #1124)", () => {
  beforeEach(() => {
    engine.initialized.value = true;
  });

  it("asks the engine for the voice's radio frame around the hold, and plays nothing itself", () => {
    engine.playFramePreview.mockReturnValue("playing");

    expect(playBackgroundTest()).toBe("voice-frame");
    expect(engine.playFramePreview).toHaveBeenCalledWith("radio", TEST_DURATION_MS, expect.any(Function));
    expect(hoisted.playOnChannel).not.toHaveBeenCalled();

    vi.advanceTimersByTime(TEST_DURATION_MS);
    expect(hoisted.playOnChannel).not.toHaveBeenCalled();
    expect(hoisted.stopChannel).not.toHaveBeenCalled();
  });

  it("stays in flight until the engine reports the preview over, then runs onComplete", () => {
    engine.playFramePreview.mockReturnValue("playing");
    const onComplete = vi.fn();
    playBackgroundTest(onComplete);

    expect(isBackgroundTestInFlight()).toBe(true);
    expect(playBackgroundTest()).toBe("in-flight");
    expect(engine.playFramePreview).toHaveBeenCalledTimes(1);

    const done = engine.playFramePreview.mock.calls[0][2];
    done?.();

    expect(isBackgroundTestInFlight()).toBe(false);
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it("a preview the engine completes inside the call (both switches off) leaves nothing in flight", () => {
    engine.playFramePreview.mockImplementation((_frame, _hold, done) => {
      done?.();

      return "playing";
    });
    const onComplete = vi.fn();

    expect(playBackgroundTest(onComplete)).toBe("voice-frame");
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(isBackgroundTestInFlight()).toBe(false);
  });

  it("falls back to the built-in clips when the voice has no frame to offer", () => {
    engine.playFramePreview.mockReturnValue("no-frame");
    const onComplete = vi.fn();

    expect(playBackgroundTest(onComplete)).toBe("built-in");
    expect(hoisted.playOnChannel).toHaveBeenCalledWith(SFX, TICK_OPEN);

    vi.advanceTimersByTime(TEST_DURATION_MS);
    expect(hoisted.playOnChannel).toHaveBeenLastCalledWith(SFX, TICK_CLOSE);
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it("plays nothing while the engineer holds the radio — not even the fallback — and releases at once", () => {
    engine.playFramePreview.mockReturnValue("bus-busy");
    const onComplete = vi.fn();

    expect(playBackgroundTest(onComplete)).toBe("busy");
    expect(hoisted.playOnChannel).not.toHaveBeenCalled();
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(isBackgroundTestInFlight()).toBe(false);
  });

  it("an engine that throws leaves no in-flight flag behind", () => {
    engine.playFramePreview.mockImplementation(() => {
      throw new Error("boom");
    });

    expect(() => playBackgroundTest()).toThrow("boom");
    expect(isBackgroundTestInFlight()).toBe(false);
  });

  it("falls back without asking when the engine is not initialised", () => {
    engine.initialized.value = false;

    expect(playBackgroundTest()).toBe("built-in");
    expect(engine.playFramePreview).not.toHaveBeenCalled();
    expect(hoisted.playOnChannel).toHaveBeenCalledWith(SFX, TICK_OPEN);
  });
});

/** A recording bus: `sim.pauseChanged` handlers, called directly. */
function makeBus(): IEventBus & { pause: (to: boolean) => void; handlerCount: () => number } {
  const handlers = new Set<(ev: SimEventOf<"sim.pauseChanged">) => void>();
  const subscribe = vi.fn((name: string, handler: (ev: SimEventOf<"sim.pauseChanged">) => void) => {
    if (name === "sim.pauseChanged") handlers.add(handler);

    return () => {
      handlers.delete(handler);
    };
  });

  return {
    subscribe,
    unsubscribe: vi.fn(),
    publish: vi.fn(),
    pause(to: boolean) {
      const ev = { event: "sim.pauseChanged", timestamp: 0, telemetry: null, data: { from: !to, to } };

      for (const h of Array.from(handlers)) h(ev as SimEventOf<"sim.pauseChanged">);
    },
    handlerCount: () => handlers.size,
  } as unknown as IEventBus & { pause: (to: boolean) => void; handlerCount: () => number };
}

// Issue #1759: the built-in frame plays outside the engine, so it ends itself
// at the pause edge; the voice's own frame is the scheduler's to cut.
describe("a paused sim", () => {
  let bus: ReturnType<typeof makeBus>;

  beforeEach(() => {
    bus = makeBus();
    registerBackgroundTestPauseStop(bus);
  });

  it("ends the built-in frame: the bed and the tick stop, no closing tick, the flag clears, onComplete once", () => {
    const onComplete = vi.fn();
    expect(playBackgroundTest(onComplete)).toBe("built-in");
    hoisted.playOnChannel.mockClear();

    vi.advanceTimersByTime(800);
    bus.pause(true);

    expect(hoisted.stopChannel).toHaveBeenCalledWith(AMBIENT);
    expect(hoisted.stopChannel).toHaveBeenCalledWith(SFX);
    expect(isBackgroundTestInFlight()).toBe(false);
    expect(readBackgroundTestDebugState()).toMatchObject({ testInFlight: false, builtInFramePlaying: false });
    expect(onComplete).toHaveBeenCalledTimes(1);

    // The timer is gone: no closing tick and no second completion later.
    vi.advanceTimersByTime(TEST_DURATION_MS * 2);
    expect(hoisted.playOnChannel).not.toHaveBeenCalled();
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it("with ambience off, stops only the tick channel", () => {
    playBackgroundTest(undefined, { beeps: true, ambience: false });

    bus.pause(true);

    expect(hoisted.stopChannel).toHaveBeenCalledExactlyOnceWith(SFX);
  });

  it("with beeps off, stops only the bed", () => {
    playBackgroundTest(undefined, { beeps: false, ambience: true });

    bus.pause(true);

    expect(hoisted.stopChannel).toHaveBeenCalledExactlyOnceWith(AMBIENT);
  });

  it("a press after the pause plays, and a later pause ends it too", () => {
    bus.pause(true);
    const onComplete = vi.fn();

    expect(playBackgroundTest(onComplete)).toBe("built-in");
    expect(hoisted.playOnChannel).toHaveBeenCalledWith(SFX, TICK_OPEN);

    // The paused sim's next edge is a resume, which ends nothing.
    bus.pause(false);
    expect(onComplete).not.toHaveBeenCalled();

    bus.pause(true);
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it("does nothing with no preview playing", () => {
    bus.pause(true);

    expect(hoisted.stopChannel).not.toHaveBeenCalled();
    expect(hoisted.playOnChannel).not.toHaveBeenCalled();
  });

  it("leaves a voice-frame preview to the engine, which cuts it as a Voice-bus fire", () => {
    engine.initialized.value = true;
    engine.playFramePreview.mockReturnValue("playing");
    const onComplete = vi.fn();
    playBackgroundTest(onComplete);

    bus.pause(true);

    expect(hoisted.stopChannel).not.toHaveBeenCalled();
    expect(onComplete).not.toHaveBeenCalled();
    expect(isBackgroundTestInFlight()).toBe(true);
  });

  it("completes the press even when the audio layer throws on the stop", () => {
    const onComplete = vi.fn();
    playBackgroundTest(onComplete);
    hoisted.getAudio.mockImplementationOnce(() => {
      throw new Error("Audio service not initialized");
    });

    expect(() => bus.pause(true)).toThrow("Audio service not initialized");
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(isBackgroundTestInFlight()).toBe(false);
  });

  it("subscribes once per bus, moves to a different bus, and a reset unsubscribes", () => {
    registerBackgroundTestPauseStop(bus);

    expect(bus.subscribe).toHaveBeenCalledTimes(1);
    expect(bus.handlerCount()).toBe(1);
    expect(readBackgroundTestDebugState().pauseStopRegistered).toBe(true);

    const other = makeBus();
    registerBackgroundTestPauseStop(other);

    expect(bus.handlerCount()).toBe(0);
    expect(other.handlerCount()).toBe(1);

    const onComplete = vi.fn();
    playBackgroundTest(onComplete);
    other.pause(true);
    expect(onComplete).toHaveBeenCalledTimes(1);

    _resetBackgroundTest();

    expect(other.handlerCount()).toBe(0);
    expect(readBackgroundTestDebugState().pauseStopRegistered).toBe(false);
  });
});
