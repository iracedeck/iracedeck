/**
 * The pit-exit hold (issue #1999) through the real engine: every pit-crew
 * contract registered as a plugin registers them, against the bundled voice's
 * script and manifest, with clips that end on the fake clock. What is
 * asserted is which lines start, and when.
 */
import manifestJson from "@iracedeck/audio-assets/manifest.json" with { type: "json" };
import defaultScript from "@iracedeck/audio-assets/voice/default/callouts.json" with { type: "json" };
import { AudioBus, AudioChannel } from "@iracedeck/audio-service";
import type { FakeAudio } from "@iracedeck/audio-service/testing";
import type { CalloutScript } from "@iracedeck/callout-script";
import type { IEventBus, SimEventName, SimEventOf } from "@iracedeck/event-bus";
import { EngineWarnings } from "@iracedeck/iracing-sdk";
import { silentLogger } from "@iracedeck/logger";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { HOLDS_FOR_A_COMING_CALL } from "../../bus-holds.js";
import { WEIGHT } from "../../dsl.js";
import type { AudioAssetsManifest } from "../../interpreter.js";
import { _resetAudioScenarios, getScenarioEngine, initializeAudioScenarios } from "../../interpreter.js";
import {
  _resetCallHoldEngine,
  PIT_EXIT_HOLD,
  PIT_EXIT_HOLD_LIMIT_MS,
  readCallHoldDebugState,
  registerCallHoldEngine,
} from "./call-hold-engine.js";
import { type PitCrewDeps, registerPitCrew, stopRaceEngineerScenarios } from "./index.js";
import { _resetLimiterCueEngine } from "./limiter-cue-engine.js";
import { _resetPitExitCueEngine } from "./pit-exit-cue-engine.js";
import { _resetPitSpeedingEngine } from "./pit-speeding-engine.js";
import { _resetRadarEngine } from "./radar-engine.js";
import { _resetSpotterEngine } from "./spotter-engine.js";
import { createTimedAudio } from "./timed-audio.test-util.js";
import { buildAutoFuelContracts, TOGGLE_CONFIRMATION_CONTRACTS } from "./toggle-confirmations.js";

// The imperative engines reach the mixer through `getAudio()` rather than the
// engine's injected audio, so it hands back the same timed fake.
const mixer = vi.hoisted(() => ({ current: null as unknown }));

vi.mock("@iracedeck/audio-service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@iracedeck/audio-service")>()),
  getAudio: () => {
    if (mixer.current === null) throw new Error("Audio service not initialized");

    return mixer.current;
  },
}));

const VOICE = "default";
const SCRIPT = defaultScript as CalloutScript;
/** The bundled script with only the lines `keep` answers for. */
const scriptOf = (keep: (id: string) => boolean): CalloutScript => ({
  ...SCRIPT,
  scenarios: Object.fromEntries(Object.entries(SCRIPT.scenarios).filter(([id]) => keep(id))),
});
const isExitLine = (id: string): boolean => id.startsWith("pit-crew.traffic-pit-exit");
const VOICE_CLIP_MS = 2000;
const SFX_CLIP_MS = 290;

/** The routine line of the logged exit: queueable, below the hold's floor, good for 8 s. */
const OPPONENT = "pit-crew.opponent-pit-nearby";
const CALL = "pit-crew.traffic-pit-exit-traffic";

type TestBus = IEventBus & { send: (event: SimEventName, data?: unknown, telemetry?: unknown) => void };

function createBus(): TestBus {
  const handlers = new Map<string, Set<(e: SimEventOf<SimEventName>) => void>>();
  const bus = {
    subscribe: (name: string, handler: (e: SimEventOf<SimEventName>) => void) => {
      const set = handlers.get(name) ?? new Set();

      handlers.set(name, set);
      set.add(handler);

      return () => set.delete(handler);
    },
    unsubscribe: (name: string, handler: (e: SimEventOf<SimEventName>) => void) => handlers.get(name)?.delete(handler),
    publish: (e: SimEventOf<SimEventName>) => {
      for (const handler of Array.from(handlers.get(e.event) ?? [])) handler(e);
    },
    send: (event: SimEventName, data: unknown = {}, telemetry: unknown = null) =>
      bus.publish({ event, timestamp: Date.now(), telemetry, data } as SimEventOf<SimEventName>),
  };

  return bus as unknown as TestBus;
}

let bus: TestBus;
let audio: FakeAudio;
/** The scenarios that started playing, in order. */
let started: string[];
/** What the speak gates read as the live telemetry. */
let telemetryNow: unknown = null;

const logger = {
  ...silentLogger,
  info: (message: string) => {
    const id = /^Playing scenario "(.+)"$/.exec(message)?.[1];

    if (id !== undefined) started.push(id);
  },
};

function boot(deps: Partial<PitCrewDeps> = {}, script: CalloutScript = SCRIPT): void {
  _resetAudioScenarios();
  _resetRadarEngine();
  _resetSpotterEngine();
  _resetPitSpeedingEngine();
  _resetPitExitCueEngine();
  _resetLimiterCueEngine();
  _resetCallHoldEngine();
  started = [];
  bus = createBus();
  audio = createTimedAudio((channel) => (channel === AudioChannel.SFX ? SFX_CLIP_MS : VOICE_CLIP_MS));
  mixer.current = audio;
  initializeAudioScenarios(bus, audio, manifestJson as AudioAssetsManifest, logger, () => VOICE);
  registerPitCrew(bus, { logger, getLatestTelemetry: () => telemetryNow as never, ...deps });
  getScenarioEngine().setScripts(new Map([[VOICE, script]]));
}

const approach = (): void => bus.send("traffic.pitExitApproaching");
/** The end of the exit, and the microtask that lifts the hold. */
async function endOfExit(): Promise<void> {
  bus.send("traffic.pitExitEnded");
  await Promise.resolve();
}
/** P17 pits: the line that started 0.3 s before the call at 17:33:41. */
const opponentPits = (): void => bus.send("opponentPit.entered", { relation: "nearby", carIdx: 13, position: 17 });
/** The holds on the Voice bus, as the snapshot shows them. */
const holds = (): unknown =>
  getScenarioEngine()
    .describeState()
    .buses.find((b) => b.bus === "Voice")?.holds;

// Registering the whole catalog takes seconds under load, so one stack serves
// every test that does not change what it is wired with.
beforeAll(() => {
  vi.useFakeTimers();
  boot();
});

afterEach(() => {
  bus.send("sim.pauseChanged", { from: true, to: false });
  bus.send("traffic.pitExitEnded");
  bus.send("session.changed", {});
  stopRaceEngineerScenarios();
  vi.advanceTimersByTime(60_000);
  stopRaceEngineerScenarios();
  audio.stopChannel.mockClear();
  started.length = 0;
  telemetryNow = null;
});

afterAll(() => {
  _resetAudioScenarios();
  _resetCallHoldEngine();
  vi.useRealTimers();
});

describe("the hold on the way out of the pits (issue #1999)", () => {
  it("the logged exit of 17:33:41: the pit line does not start until the player is on the circuit", async () => {
    approach();
    vi.advanceTimersByTime(3700);
    opponentPits();
    vi.advanceTimersByTime(300);
    bus.send("traffic.pitExit", { verdict: "traffic", seconds: 1 });

    // The call takes a free radio, and the routine line is still waiting once it is over.
    vi.advanceTimersByTime(3000);
    expect(started).toEqual([CALL]);

    await endOfExit();
    expect(started).toEqual([CALL, OPPONENT]);
  });

  it("control: without the announcement the same line starts, and the call cuts it", () => {
    vi.advanceTimersByTime(3700);
    opponentPits();
    vi.advanceTimersByTime(300);
    bus.send("traffic.pitExit", { verdict: "traffic", seconds: 1 });

    expect(started).toEqual([OPPONENT, CALL]);
  });

  it("a line already playing goes on", () => {
    opponentPits();
    vi.advanceTimersByTime(500);
    approach();

    expect(audio.stopChannel).not.toHaveBeenCalledWith(AudioChannel.Voice);
    expect(
      getScenarioEngine()
        .describeState()
        .buses.find((b) => b.bus === "Voice")?.active?.id,
    ).toBe(OPPONENT);
  });

  it("a line that waited past its own limit is dropped, not said late", async () => {
    approach();
    opponentPits();
    vi.advanceTimersByTime(9000);
    await endOfExit();
    vi.advanceTimersByTime(5000);

    expect(started).toEqual([]);
  });

  describe("ends", () => {
    it(`after ${PIT_EXIT_HOLD_LIMIT_MS / 1000} s, for a car stopped in the exit lane`, () => {
      approach();
      vi.advanceTimersByTime(PIT_EXIT_HOLD_LIMIT_MS - 1);
      opponentPits();
      expect(started).toEqual([]);

      vi.advanceTimersByTime(1);
      expect(started).toEqual([OPPONENT]);
      expect(readCallHoldDebugState().limitRunning).toBe(false);
    });

    it("with the exit, and the next exit has a full limit of its own", async () => {
      approach();
      vi.advanceTimersByTime(PIT_EXIT_HOLD_LIMIT_MS - 1000);
      await endOfExit();
      expect(readCallHoldDebugState().limitRunning).toBe(false);

      approach();
      vi.advanceTimersByTime(5000);
      expect(holds()).toEqual([PIT_EXIT_HOLD]);
    });

    it("a second announcement before the first exit ended starts the limit again", () => {
      approach();
      vi.advanceTimersByTime(PIT_EXIT_HOLD_LIMIT_MS - 1000);
      approach();
      vi.advanceTimersByTime(5000);

      expect(holds()).toEqual([PIT_EXIT_HOLD]);
    });

    it.each<[string, () => void]>([
      ["a pause", () => bus.send("sim.pauseChanged", { from: false, to: true })],
      ["leaving the live view", () => bus.send("sim.liveViewChanged", { from: false, to: true })],
      ["a session change", () => bus.send("session.changed", {})],
      ["the engineer being switched off", stopRaceEngineerScenarios],
    ])("on %s", (_name, edge) => {
      approach();
      expect(holds()).toEqual([PIT_EXIT_HOLD]);

      edge();
      expect(holds()).toEqual([]);
    });

    it("without starting a line about the old session: the teardown ends the exit just before the session changes", async () => {
      approach();
      opponentPits();
      bus.send("traffic.pitExitEnded");
      bus.send("session.changed", {});
      await Promise.resolve();

      expect(holds()).toEqual([]);
      expect(started).toEqual([]);
    });

    it("not when the next exit is announced in the run that ended the last", async () => {
      approach();
      bus.send("traffic.pitExitEnded");
      approach();
      await Promise.resolve();

      expect(holds()).toEqual([PIT_EXIT_HOLD]);
    });

    it("on a pause for good: it is not taken again when the sim runs on", () => {
      approach();
      bus.send("sim.pauseChanged", { from: false, to: true });
      bus.send("sim.pauseChanged", { from: true, to: false });
      opponentPits();

      expect(holds()).toEqual([]);
      expect(started).toEqual([OPPONENT]);
    });
  });

  describe("is not taken for a call that cannot come", () => {
    afterAll(() => boot());

    it.each<[string, Partial<PitCrewDeps>]>([
      ["the callout off", { isCalloutEnabled: (key) => key !== "calloutEnabledTrafficPitExit" }],
      ["the Race Engineer off", { getRaceEngineerMasterEnabled: () => false }],
    ])("with %s", (_name, deps) => {
      boot(deps);
      approach();

      expect(holds()).toEqual([]);
      expect(readCallHoldDebugState().limitRunning).toBe(false);
    });

    it("with none of its lines in the voice", () => {
      boot(
        {},
        scriptOf((id) => !isExitLine(id)),
      );
      approach();

      expect(holds()).toEqual([]);
    });

    it("but is with one of them there", () => {
      boot(
        {},
        scriptOf((id) => !isExitLine(id) || id === CALL),
      );
      approach();

      expect(holds()).toEqual([PIT_EXIT_HOLD]);
    });
  });

  describe("what is heard all the same", () => {
    const WITH_LIMITER = { dcPitSpeedLimiterToggle: false, OnPitRoad: true, EngineWarnings: 0 };
    const WITHOUT_LIMITER = { OnPitRoad: true, EngineWarnings: 0 };
    const STILL_ENGAGED = { ...WITH_LIMITER, OnPitRoad: false, EngineWarnings: EngineWarnings.PitSpeedLimiter };
    const FUEL = { kind: "fuel-last-lap", value: 2.4, unit: "liters", laps: null };

    it.each<[string, SimEventName, unknown, unknown]>([
      ["pit-crew.limiter-speeding", "limiter.speeding", {}, WITH_LIMITER],
      ["pit-crew.limiter-dropped", "limiter.dropped", {}, WITH_LIMITER],
      ["pit-crew.limiter-missing", "limiter.missing", {}, WITH_LIMITER],
      ["pit-crew.limiter-on-track", "pitLane.exited", {}, STILL_ENGAGED],
      ["pit-crew.toggle-fuel-on", "pitService.toggled", { service: "fuel", on: true }, null],
      ["pit-crew.no-limiter-speeding", "limiter.speeding", {}, WITHOUT_LIMITER],
      ["pit-crew.no-limiter-entry", "pitLane.approaching", {}, WITHOUT_LIMITER],
      ["pit-crew.readout-fuel-last-lap", "telemetryReadout.requested", FUEL, null],
      ["pit-crew.flag-black", "flag.black.raised", {}, null],
    ])("%s", (id, event, data, telemetry) => {
      telemetryNow = telemetry;
      approach();
      bus.send(event, data, telemetry);
      // `limiter-missing` checks again after its delay.
      vi.advanceTimersByTime(3000);

      expect(started).toContain(id);
    });

    it("a key ack, but not over a car alongside", () => {
      const ack = (): string =>
        getScenarioEngine().playClips("toggle.test", ["voice/default/toggle/corner-names-off-01.mp3"], {
          weight: WEIGHT.NORMAL,
          whenBusy: "interrupt",
          passes: HOLDS_FOR_A_COMING_CALL,
        });

      approach();
      getScenarioEngine().acquireFocus(AudioBus.Voice, "spotter", WEIGHT.SAFETY);
      expect(ack()).toBe("bus-busy");

      getScenarioEngine().releaseFocus(AudioBus.Voice, "spotter");
      expect(ack()).toBe("playing");
    });
  });
});

it("every toggle confirmation passes the hold, and the autofuel lines, which nobody asked for, do not", () => {
  for (const contract of TOGGLE_CONFIRMATION_CONTRACTS) {
    expect(contract.passes, contract.id).toBe(HOLDS_FOR_A_COMING_CALL);
  }

  for (const contract of buildAutoFuelContracts({} as never)) expect(contract.passes, contract.id).toBeUndefined();
});

describe("registering the engine", () => {
  afterEach(() => boot());

  const ON = { getMasterEnabled: () => true, getPitExitCallEnabled: () => true };

  it("again on the same bus listens once, on the new settings", () => {
    registerCallHoldEngine(bus, { ...ON, getPitExitCallEnabled: () => false });
    approach();

    expect(holds()).toEqual([]);
  });

  it("on another bus leaves the first, and its limit", () => {
    approach();

    const next = createBus();

    registerCallHoldEngine(next, ON);
    expect(readCallHoldDebugState()).toEqual({ registered: true, limitRunning: false });

    approach();
    expect(readCallHoldDebugState().limitRunning).toBe(false);

    next.send("traffic.pitExitApproaching");
    expect(readCallHoldDebugState().limitRunning).toBe(true);
  });

  it("a limit that runs out after the scenario engine is gone does nothing", () => {
    approach();
    _resetAudioScenarios();

    expect(() => vi.advanceTimersByTime(PIT_EXIT_HOLD_LIMIT_MS)).not.toThrow();
    expect(readCallHoldDebugState().limitRunning).toBe(false);
  });
});
