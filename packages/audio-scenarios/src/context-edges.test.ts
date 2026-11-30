/**
 * The context edges (issue #1759): `session.changed`, `sim.liveViewChanged`
 * and `sim.pauseChanged` routed to the scheduler, first on their event — and
 * what the whole engine does at each, driven through the bus as the plugin
 * drives it: a pause cuts every sound the engine owns and refuses every fire
 * until the resume; a live-view exit drops what was waiting except a kept
 * fire and lets the playing line finish.
 */
import { AudioBus, AudioChannel } from "@iracedeck/audio-service";
import { createFakeAudio, type FakeAudio } from "@iracedeck/audio-service/testing";
import type { CalloutScript } from "@iracedeck/callout-script";
import type { IEventBus, SimEventName, SimEventOf } from "@iracedeck/event-bus";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type ContextEdgesScheduler, subscribeContextEdges } from "./context-edges.js";
import type { ScenarioContract } from "./dsl.js";
import { WEIGHT } from "./dsl.js";
import type { AudioAssetsManifest, IScenarioEngine } from "./interpreter.js";
import { _resetAudioScenarios, initializeAudioScenarios } from "./interpreter.js";

// ─── Fixtures ────────────────────────────────────────────────────────────────

const mockLogger = {
  trace: vi.fn(),
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  createScope: vi.fn(),
  withLevel: vi.fn(),
};

type MockBus = IEventBus & {
  publishEvent: (name: SimEventName, data?: unknown) => void;
  handlerCount: (name: SimEventName) => number;
};

function createMockBus(): MockBus {
  const handlers = new Map<SimEventName, Set<(e: SimEventOf<SimEventName>) => void>>();

  return {
    subscribe: <T extends SimEventName>(name: T, handler: (e: SimEventOf<T>) => void) => {
      let set = handlers.get(name);

      if (!set) {
        set = new Set();
        handlers.set(name, set);
      }

      set.add(handler as (e: SimEventOf<SimEventName>) => void);

      return () => {
        handlers.get(name)?.delete(handler as (e: SimEventOf<SimEventName>) => void);
      };
    },
    unsubscribe: <T extends SimEventName>(name: T, handler: (e: SimEventOf<T>) => void) => {
      handlers.get(name)?.delete(handler as (e: SimEventOf<SimEventName>) => void);
    },
    publish: (event: SimEventOf<SimEventName>) => {
      for (const handler of Array.from(handlers.get(event.event as SimEventName) ?? [])) handler(event);
    },
    publishEvent(name, data = {}) {
      this.publish({ event: name, timestamp: Date.now(), telemetry: null, data } as SimEventOf<SimEventName>);
    },
    handlerCount: (name) => handlers.get(name)?.size ?? 0,
  };
}

const TICK_OPEN = "sfx/IRD-tick-open.mp3";
const TICK_CLOSE = "sfx/IRD-tick-close.mp3";
const AMBIENT = "sfx/IRD-ambient-pit.mp3";
const LINE = "voice/default/other/line-01.mp3";
const LAP = "voice/default/other/lap-01.mp3";
const RESULT = "voice/default/other/result-01.mp3";
const POSITION = "voice/default/other/position-01.mp3";
const BRIEF = "voice/default/other/brief-01.mp3";
const ACK = "voice/default/other/ack-01.mp3";

const manifest: AudioAssetsManifest = {
  clips: [TICK_OPEN, TICK_CLOSE, AMBIENT, LINE, LAP, RESULT, POSITION, BRIEF, ACK],
  ambientLoop: AMBIENT,
  ticks: { open: TICK_OPEN, close: TICK_CLOSE },
};

const script: CalloutScript = {
  schema: 1,
  scenarios: {
    "test.line": { sequence: [LINE] },
    "test.lap": { sequence: [LAP] },
    "test.result": { sequence: [RESULT] },
    "test.position": { sequence: [POSITION] },
    "test.brief": { sequence: [BRIEF] },
    "test.on-pause": { sequence: [LINE] },
    "test.on-leave": { sequence: [BRIEF] },
    "test.readout": { sequence: [ACK] },
  },
  frames: {
    radio: { open: [TICK_OPEN, { ambient: "start" }], close: [{ ambient: "stop" }, TICK_CLOSE] },
  },
  pools: {},
};

function contract(id: string, event: SimEventName, overrides: Partial<ScenarioContract> = {}): ScenarioContract {
  return { id, channel: AudioChannel.Voice, bus: AudioBus.Voice, when: { event }, ...overrides };
}

let bus: MockBus;
let audio: FakeAudio;
let engine: IScenarioEngine;

function start(contracts: ScenarioContract[]): void {
  for (const c of contracts) engine.defineContract(c);

  engine.setScripts(new Map([["default", script]]));
}

const pause = () => bus.publishEvent("sim.pauseChanged", { from: false, to: true });
const resume = () => bus.publishEvent("sim.pauseChanged", { from: true, to: false });
const leaveLiveView = () => bus.publishEvent("sim.liveViewChanged", { from: false, to: true });
const returnToLiveView = () => bus.publishEvent("sim.liveViewChanged", { from: true, to: false });

const played = (): string[] => audio._played.map((p) => p.path);
const debugLines = (): string[] => mockLogger.debug.mock.calls.map(([line]) => String(line));
const voiceBus = () => engine.describeState().buses.find((b) => b.bus === "Voice")!;

/** Run the playing fire's ops to their end: each clip in flight completes. */
function flush(iterations = 30): void {
  for (let i = 0; i < iterations; i++) {
    audio._triggerChannelEnd(AudioChannel.SFX);
    audio._triggerChannelEnd(AudioChannel.Voice);
  }
}

/** Fire `id` through its event and run it until its body clip is in flight. */
function startMidBody(event: SimEventName, body: string): void {
  bus.publishEvent(event);
  audio._triggerChannelEnd(AudioChannel.SFX);
  expect(played().at(-1)).toBe(body);
}

beforeEach(() => {
  _resetAudioScenarios();
  vi.clearAllMocks();
  bus = createMockBus();
  audio = createFakeAudio();
  engine = initializeAudioScenarios(bus, audio, manifest, mockLogger as never, () => "default");
});

afterEach(() => {
  _resetAudioScenarios();
  vi.useRealTimers();
});

// ─── The routing ─────────────────────────────────────────────────────────────

describe("subscribeContextEdges", () => {
  function fakeScheduler() {
    return {
      clearForContextChange: vi.fn<ContextEdgesScheduler["clearForContextChange"]>(),
      cutForPause: vi.fn<ContextEdgesScheduler["cutForPause"]>(),
      endPause: vi.fn<ContextEdgesScheduler["endPause"]>(),
    };
  }

  it("routes each edge to its scheduler call; a return to the live view calls nothing", () => {
    const edgesBus = createMockBus();
    const scheduler = fakeScheduler();
    subscribeContextEdges(edgesBus, scheduler);

    edgesBus.publishEvent("session.changed");
    edgesBus.publishEvent("sim.liveViewChanged", { from: false, to: true });
    edgesBus.publishEvent("sim.liveViewChanged", { from: true, to: false });
    edgesBus.publishEvent("sim.pauseChanged", { from: false, to: true });
    edgesBus.publishEvent("sim.pauseChanged", { from: true, to: false });

    expect(scheduler.clearForContextChange.mock.calls).toEqual([["session changed"], ["live view left"]]);
    expect(scheduler.cutForPause).toHaveBeenCalledTimes(1);
    expect(scheduler.endPause).toHaveBeenCalledTimes(1);
  });

  it("its one disposer unsubscribes all three: a later edge reaches nothing", () => {
    const edgesBus = createMockBus();
    const scheduler = fakeScheduler();
    const dispose = subscribeContextEdges(edgesBus, scheduler);

    dispose();
    edgesBus.publishEvent("session.changed");
    edgesBus.publishEvent("sim.liveViewChanged", { from: false, to: true });
    edgesBus.publishEvent("sim.pauseChanged", { from: false, to: true });

    expect(scheduler.clearForContextChange).not.toHaveBeenCalled();
    expect(scheduler.cutForPause).not.toHaveBeenCalled();
    expect(scheduler.endPause).not.toHaveBeenCalled();
    expect(
      ["session.changed", "sim.liveViewChanged", "sim.pauseChanged"].map((n) =>
        edgesBus.handlerCount(n as SimEventName),
      ),
    ).toEqual([0, 0, 0]);
  });

  it("the engine's dispose leaves no handler on any of the three", () => {
    expect(bus.handlerCount("sim.pauseChanged")).toBe(1);

    _resetAudioScenarios();

    expect(bus.handlerCount("sim.pauseChanged")).toBe(0);
    expect(bus.handlerCount("sim.liveViewChanged")).toBe(0);
    expect(bus.handlerCount("session.changed")).toBe(0);
  });
});

// ─── A pause ─────────────────────────────────────────────────────────────────

describe("a pause (issue #1759)", () => {
  it("cuts the playing line at once — its voice, its walkie ticks and its ambient bed — with no closing tail", () => {
    start([contract("test.line", "flag.green.raised", { queueable: true, resumable: true })]);
    startMidBody("flag.green.raised", LINE);
    audio._stopped.length = 0;
    const before = played().length;

    pause();

    expect(new Set(audio._stopped)).toEqual(new Set([AudioChannel.SFX, AudioChannel.Ambient, AudioChannel.Voice]));
    flush();
    expect(played().slice(before)).toEqual([]);
    expect(voiceBus()).toMatchObject({ active: null, waiting: [] });
    expect(engine.describeState().context).toEqual({
      paused: true,
      contextGeneration: 1,
      lastContextChange: "sim paused",
    });
  });

  it("clears what waits, kept fires included, and nothing of it plays after the resume", () => {
    start([
      contract("test.line", "flag.green.raised"),
      contract("test.result", "race.finished", { weight: WEIGHT.CHATTER, queueable: true, keepOnLiveViewExit: true }),
    ]);
    startMidBody("flag.green.raised", LINE);
    bus.publishEvent("race.finished");
    expect(voiceBus().waiting.map((w) => w.id)).toEqual(["test.result"]);

    pause();
    resume();
    flush();

    expect(played()).not.toContain(RESULT);
    expect(debugLines()).toContain('Scenario "test.result" dropped — sim paused');
  });

  it("runs before a contract triggered by the pause itself, which is refused", () => {
    start([contract("test.on-pause", "sim.pauseChanged")]);

    pause();

    expect(played()).toEqual([]);
    expect(debugLines()).toContain('Scenario "test.on-pause" refused — sim paused');
  });

  it("refuses a bus-triggered fire, an imperative fire() and a triggerDelay coming due, and queues none", () => {
    vi.useFakeTimers();
    start([
      contract("test.line", "flag.green.raised", { queueable: true }),
      contract("test.brief", "session.changed", { triggerDelay: 3000, queueable: true }),
    ]);
    bus.publishEvent("session.changed");
    pause();

    bus.publishEvent("flag.green.raised");
    engine.fire("test.line");
    vi.advanceTimersByTime(3000);

    expect(played()).toEqual([]);
    expect(voiceBus().waiting).toEqual([]);
    expect(debugLines().filter((l) => l.endsWith("refused — sim paused"))).toEqual([
      'Scenario "test.line" refused — sim paused',
      'Scenario "test.line" refused — sim paused',
      'Scenario "test.brief" refused — sim paused',
    ]);
  });

  it("does not cancel an armed triggerDelay: one coming due after the resume plays", () => {
    vi.useFakeTimers();
    start([contract("test.brief", "session.changed", { triggerDelay: 3000 })]);
    bus.publishEvent("session.changed");
    pause();
    vi.advanceTimersByTime(1000);
    resume();

    vi.advanceTimersByTime(2000);

    expect(played()).toEqual([TICK_OPEN]);
    audio._triggerChannelEnd(AudioChannel.SFX);
    expect(played()).toEqual([TICK_OPEN, AMBIENT, BRIEF]);
  });

  it("still plays a clip list and the frame preview while paused", () => {
    start([]);
    pause();

    expect(engine.playClips("pit-crew.ack", [ACK], { weight: WEIGHT.NORMAL, whenBusy: "interrupt" })).toBe("playing");
    expect(played()).toEqual([ACK]);

    audio._triggerChannelEnd(AudioChannel.Voice);

    expect(engine.playFramePreview("radio", 500)).toBe("playing");
    expect(played()).toEqual([ACK, TICK_OPEN]);
  });

  it("plays a playsWhilePaused readout the driver asks for while paused, refusing the line published with it", () => {
    start([
      contract("test.readout", "telemetryReadout.requested", {
        weight: WEIGHT.NORMAL - 10,
        queueable: true,
        playsWhilePaused: true,
      }),
      contract("test.line", "flag.green.raised", { queueable: true }),
    ]);
    pause();

    bus.publishEvent("flag.green.raised");
    bus.publishEvent("telemetryReadout.requested");
    audio._triggerChannelEnd(AudioChannel.SFX);

    expect(played()).toEqual([TICK_OPEN, AMBIENT, ACK]);
    expect(debugLines()).toContain('Scenario "test.line" refused — sim paused');
    expect(debugLines()).not.toContain('Scenario "test.readout" refused — sim paused');
  });

  it("cuts a playsWhilePaused readout playing at the pause edge", () => {
    start([
      contract("test.readout", "telemetryReadout.requested", {
        weight: WEIGHT.NORMAL - 10,
        queueable: true,
        playsWhilePaused: true,
      }),
    ]);
    startMidBody("telemetryReadout.requested", ACK);
    audio._stopped.length = 0;
    const before = played().length;

    pause();
    flush();

    expect(new Set(audio._stopped)).toEqual(new Set([AudioChannel.SFX, AudioChannel.Ambient, AudioChannel.Voice]));
    expect(played().slice(before)).toEqual([]);
    expect(voiceBus()).toMatchObject({ active: null, waiting: [] });
  });

  it("after the resume nothing replays, and the next fire plays", () => {
    start([contract("test.line", "flag.green.raised", { queueable: true }), contract("test.lap", "lap.completed")]);
    startMidBody("flag.green.raised", LINE);
    pause();
    const before = played().length;

    resume();
    flush();

    expect(played().slice(before)).toEqual([]);
    expect(engine.describeState().context.paused).toBe(false);

    bus.publishEvent("lap.completed");

    expect(played().at(-1)).toBe(TICK_OPEN);
    audio._triggerChannelEnd(AudioChannel.SFX);
    expect(played().at(-1)).toBe(LAP);
  });
});

// ─── Leaving the live view ───────────────────────────────────────────────────

describe("leaving the live view (issue #1759)", () => {
  it("drops a line queued 2 s earlier (the #1702 case), logged `live view left`; the playing line finishes, its frame with it", () => {
    vi.useFakeTimers();
    start([
      contract("test.line", "flag.green.raised"),
      contract("test.position", "position.changed", { queueable: true }),
    ]);
    startMidBody("flag.green.raised", LINE);
    bus.publishEvent("position.changed");
    expect(voiceBus().waiting.map((w) => w.id)).toEqual(["test.position"]);
    vi.advanceTimersByTime(2000);

    leaveLiveView();

    expect(voiceBus().waiting).toEqual([]);
    expect(debugLines()).toContain('Scenario "test.position" dropped — live view left');

    flush();

    expect(played()).toEqual([TICK_OPEN, AMBIENT, LINE, TICK_CLOSE]);
    expect(played()).not.toContain(POSITION);
  });

  it("drops the playing line unstashed when a key ack cuts it after the edge", () => {
    start([contract("test.line", "flag.green.raised", { queueable: true, resumable: true })]);
    startMidBody("flag.green.raised", LINE);
    leaveLiveView();

    engine.playClips("pit-crew.ack", [ACK], { weight: WEIGHT.NORMAL, whenBusy: "interrupt" });
    flush();

    expect(played().filter((p) => p === LINE)).toHaveLength(1);
    expect(debugLines()).toContain('Scenario "test.line" dropped — live view left');
  });

  it("leaves an armed triggerDelay to fire", () => {
    vi.useFakeTimers();
    start([contract("test.brief", "session.changed", { triggerDelay: 3000 })]);
    bus.publishEvent("session.changed");
    leaveLiveView();

    vi.advanceTimersByTime(3000);
    audio._triggerChannelEnd(AudioChannel.SFX);

    expect(played()).toEqual([TICK_OPEN, AMBIENT, BRIEF]);
  });

  it("with a lap-time line playing and the race result waiting behind it, the result survives and plays when the lap time finishes", () => {
    start([
      contract("test.lap", "lap.completed", { queueable: true, keepOnLiveViewExit: true }),
      contract("test.result", "race.finished", { weight: WEIGHT.CHATTER, queueable: true, keepOnLiveViewExit: true }),
      contract("test.position", "position.changed", { weight: WEIGHT.CHATTER, queueable: true }),
    ]);
    startMidBody("lap.completed", LAP);
    bus.publishEvent("race.finished");
    bus.publishEvent("position.changed");

    leaveLiveView();

    expect(voiceBus().waiting.map((w) => w.id)).toEqual(["test.result"]);

    flush();

    expect(played()).toEqual([TICK_OPEN, AMBIENT, LAP, TICK_CLOSE, TICK_OPEN, AMBIENT, RESULT, TICK_CLOSE]);
  });

  it("runs before a contract triggered by the edge itself, whose fire waits behind the playing line and plays", () => {
    start([
      contract("test.line", "flag.green.raised"),
      contract("test.on-leave", "sim.liveViewChanged", { queueable: true }),
    ]);
    startMidBody("flag.green.raised", LINE);

    leaveLiveView();

    expect(voiceBus().waiting.map((w) => w.id)).toEqual(["test.on-leave"]);
    flush();
    expect(played()).toContain(BRIEF);
  });

  it("is not a hold: a line fired outside the live view plays, and a return to it clears nothing", () => {
    start([
      contract("test.brief", "session.changed"),
      contract("test.line", "flag.green.raised"),
      contract("test.position", "position.changed", { queueable: true }),
    ]);
    leaveLiveView();

    bus.publishEvent("session.changed");
    expect(played()).toEqual([TICK_OPEN]);

    bus.publishEvent("position.changed");
    returnToLiveView();

    expect(voiceBus().waiting.map((w) => w.id)).toEqual(["test.position"]);
    expect(engine.describeState().context).toEqual({
      paused: false,
      contextGeneration: 2,
      lastContextChange: "session changed",
    });
  });
});
