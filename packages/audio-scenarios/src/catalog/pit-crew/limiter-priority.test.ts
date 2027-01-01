/**
 * The limiter lines beside everything else the engineer says at a pit stop
 * (issue #2157), through the real engine: every pit-crew contract registered
 * as a plugin registers them, against each first-party voice's script and
 * manifest, with clips that end on the fake clock. What is asserted is which
 * lines start, and in which order.
 */
import manifestJson from "@iracedeck/audio-assets/manifest.json" with { type: "json" };
import defaultScript from "@iracedeck/audio-assets/voice/default/callouts.json" with { type: "json" };
import shawnScript from "@iracedeck/audio-assets/voice/shawn/callouts.json" with { type: "json" };
import { AudioChannel } from "@iracedeck/audio-service";
import type { FakeAudio } from "@iracedeck/audio-service/testing";
import type { CalloutScript } from "@iracedeck/callout-script";
import type { IEventBus, PitReadbackSnapshot, SimEventName, SimEventOf } from "@iracedeck/event-bus";
import { silentLogger } from "@iracedeck/logger";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { AudioAssetsManifest } from "../../interpreter.js";
import { _resetAudioScenarios, getScenarioEngine, initializeAudioScenarios } from "../../interpreter.js";
import { _resetCallHoldEngine } from "./call-hold-engine.js";
import { registerPitCrew, stopRaceEngineerScenarios } from "./index.js";
import { _resetLimiterCueEngine } from "./limiter-cue-engine.js";
import { _resetPitExitCueEngine } from "./pit-exit-cue-engine.js";
import { isUrgentLimiterLine, LIMITER_MISSING_DELAY_MS, URGENT_LIMITER_LINE } from "./pit-limiter.js";
import { _resetPitSpeedingEngine } from "./pit-speeding-engine.js";
import { _resetRadarEngine } from "./radar-engine.js";
import { _resetSpotterEngine } from "./spotter-engine.js";
import { createTimedAudio } from "./timed-audio.test-util.js";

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

const SCRIPTS: Readonly<Record<string, CalloutScript>> = {
  default: defaultScript as CalloutScript,
  shawn: shawnScript as CalloutScript,
};

const VOICE_CLIP_MS = 1500;
const SFX_CLIP_MS = 290;
/** Long enough for everything a test sent to be said or dropped. */
const ALL_SAID_MS = 40_000;

const ENTRY = "pit-crew.limiter-entry";
const MISSING = "pit-crew.limiter-missing";
const DROPPED = "pit-crew.limiter-dropped";
const SPEEDING = "pit-crew.limiter-speeding";
const NO_LIMITER_ENTRY = "pit-crew.no-limiter-entry";
const NO_LIMITER_SPEEDING = "pit-crew.no-limiter-speeding";
const READBACK = "pit-crew.pit-readback-entry";
const AHEAD = "pit-crew.opponent-pit-ahead";
const NEARBY = "pit-crew.opponent-pit-nearby";
const RED = "pit-crew.flag-red";
const YELLOW = "pit-crew.flag-yellow-local";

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
let snapshot: PitReadbackSnapshot;
/** Off it, the spotter speaks. */
let onPitRoad: boolean;
/** The callout switches that are off. */
let switchedOff: ReadonlySet<string>;

/** The car's telemetry, out of its stall, on pit road, with its limiter off. */
const WITH_LIMITER = { dcPitSpeedLimiterToggle: false, OnPitRoad: true, EngineWarnings: 0 };
const WITHOUT_LIMITER = { OnPitRoad: true, EngineWarnings: 0 };

const logger = {
  ...silentLogger,
  info: (message: string) => {
    const id = /^(?:Playing|Resuming) scenario "(.+)"$/.exec(message)?.[1];

    if (id !== undefined) started.push(id);
  },
};

function boot(voice: string, script: CalloutScript): void {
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
  initializeAudioScenarios(bus, audio, manifestJson as AudioAssetsManifest, logger, () => voice);
  registerPitCrew(bus, {
    logger,
    getLatestTelemetry: () =>
      ({ ...(snapshot.hasPitLimiter ? WITH_LIMITER : WITHOUT_LIMITER), OnPitRoad: onPitRoad }) as never,
    getReadbackSnapshot: () => snapshot,
    isCalloutEnabled: (key) => !switchedOff.has(key),
  });
  getScenarioEngine().setScripts(new Map([[voice, script]]));
}

const limiter = (engaged: boolean): void => {
  snapshot = { ...snapshot, limiterEngaged: engaged };
};
const carAheadPits = (): void => bus.send("opponentPit.entered", { relation: "ahead", carIdx: 11, position: 4 });
const carNearbyPits = (): void => bus.send("opponentPit.entered", { relation: "nearby", carIdx: 13, position: 7 });
/** The pit entry as the translator publishes it: the approach, then the readback, on one tick. */
function pitEntry(): void {
  bus.send("pitLane.approaching", {}, snapshot.hasPitLimiter ? WITH_LIMITER : WITHOUT_LIMITER);
  bus.send("pitService.readbackRequested", { reason: "entry" });
}
const wait = (ms: number): void => void vi.advanceTimersByTime(ms);

/** Each urgent line: what puts it on the air at once, and the car it is for. */
const URGENT: readonly { id: string; hasPitLimiter: boolean; say: () => void; waits: boolean }[] = [
  { id: ENTRY, hasPitLimiter: true, say: () => bus.send("pitLane.approaching", {}, WITH_LIMITER), waits: true },
  {
    id: MISSING,
    hasPitLimiter: true,
    say: () => {
      bus.send("limiter.missing", {}, WITH_LIMITER);
      wait(LIMITER_MISSING_DELAY_MS);
    },
    waits: true,
  },
  { id: DROPPED, hasPitLimiter: true, say: () => bus.send("limiter.dropped", {}, WITH_LIMITER), waits: true },
  { id: SPEEDING, hasPitLimiter: true, say: () => bus.send("limiter.speeding", {}, WITH_LIMITER), waits: false },
  {
    id: NO_LIMITER_ENTRY,
    hasPitLimiter: false,
    say: () => bus.send("pitLane.approaching", {}, WITHOUT_LIMITER),
    waits: true,
  },
  {
    id: NO_LIMITER_SPEEDING,
    hasPitLimiter: false,
    say: () => bus.send("limiter.speeding", {}, WITHOUT_LIMITER),
    waits: false,
  },
];

function resetInputs(): void {
  switchedOff = new Set();
  onPitRoad = true;
  snapshot = {
    fuel: { queued: true, auto: false },
    tires: { lf: false, rf: false, lr: false, rr: false },
    compoundChange: null,
    fastRepair: { queued: false, available: true },
    windshield: { queued: false, available: true },
    limiterEngaged: false,
    hasPitLimiter: true,
    hasDamage: false,
  };
}

function settle(): void {
  bus.send("radar.changed", { from: "left", to: "clear" });
  stopRaceEngineerScenarios();
  wait(60_000);
  stopRaceEngineerScenarios();
  started.length = 0;
  audio._played.length = 0;
  audio.stopChannel.mockClear();
}

beforeAll(() => {
  vi.useFakeTimers();
});
beforeEach(resetInputs);
afterAll(() => {
  _resetAudioScenarios();
  _resetCallHoldEngine();
  vi.useRealTimers();
});

describe.each(Object.keys(SCRIPTS))("the limiter lines in the %s voice (issue #2157)", (voice) => {
  // Registering the whole catalog takes seconds under load, so one stack serves the voice.
  beforeAll(() => {
    resetInputs();
    boot(voice, SCRIPTS[voice]);
  });
  afterEach(settle);

  describe("a pit entry with the limiter off", () => {
    it("the logged stop: a pit call waits for the radio, and the reminder goes ahead of it", () => {
      carNearbyPits(); // the line on the air
      wait(200);
      carAheadPits(); // waits for it
      wait(800);
      pitEntry();
      wait(ALL_SAID_MS);

      expect(started.slice(0, 2)).toEqual([NEARBY, ENTRY]);
      expect(started.indexOf(AHEAD)).toBeGreaterThan(1);
      expect(started.at(-1)).toBe(READBACK);
    });

    it("the pit call already playing is cut, and not said again", () => {
      carAheadPits();
      wait(800);
      pitEntry();
      expect(started).toEqual([AHEAD, ENTRY]);

      wait(ALL_SAID_MS);
      expect(started).toEqual([AHEAD, ENTRY, READBACK]);
    });

    it("an autofuel switch during the reminder is said after it, and before the readback", () => {
      pitEntry();
      snapshot = { ...snapshot, fuel: { queued: false, auto: true } };
      wait(300);
      bus.send("pitService.autoFuelSwitched", { on: true, refuel: false });
      wait(ALL_SAID_MS);

      expect(started).toEqual([ENTRY, "pit-crew.auto-fuel-on-no-refuel", READBACK]);
    });

    it("with a car alongside, the reminder is said at once", () => {
      onPitRoad = false;
      bus.send("radar.changed", { from: "clear", to: "left" });
      wait(2500); // "Car left." is over
      carAheadPits();
      expect(started).toEqual(["pit-crew.spotter-call"]); // which holds a routine line back

      pitEntry();
      expect(started).toEqual(["pit-crew.spotter-call", ENTRY]);

      // "Still there" is due every three seconds, the first time mid-reminder.
      wait(12_000);
      expect(started.filter((id) => id === ENTRY)).toHaveLength(1);
      expect(started).toContain("pit-crew.spotter-info");
    });

    it("an autofuel line the later warning cuts comes back after it", () => {
      pitEntry();
      snapshot = { ...snapshot, fuel: { queued: false, auto: true } };
      bus.send("limiter.missing", {}, WITH_LIMITER);
      wait(300);
      bus.send("pitService.autoFuelSwitched", { on: true, refuel: false });
      wait(ALL_SAID_MS);

      const autoFuel = "pit-crew.auto-fuel-on-no-refuel";

      expect(started).toEqual([ENTRY, autoFuel, MISSING, autoFuel, READBACK]);
    });
  });

  it("no other line has their weight, so none makes them wait at an equal one", () => {
    const sameWeight = getScenarioEngine()
      .contracts()
      .filter(({ weight }) => weight === URGENT_LIMITER_LINE.weight)
      .map(({ id }) => id);

    expect(sameWeight.sort()).toEqual(URGENT.map(({ id }) => id).sort());
    expect(sameWeight.every(isUrgentLimiterLine)).toBe(true);
  });

  it("with the limiter on, nothing is cut and there is no reminder", () => {
    limiter(true);
    carAheadPits();
    wait(800);
    audio.stopChannel.mockClear();
    pitEntry();

    expect(audio.stopChannel).not.toHaveBeenCalledWith(AudioChannel.Voice);
    wait(ALL_SAID_MS);
    expect(started).toEqual([AHEAD, READBACK]);
  });

  it("the readback before a race has no reminder", () => {
    bus.send("pitService.readbackRequested", { reason: "entry" });
    wait(ALL_SAID_MS);

    expect(started).toEqual([READBACK]);
    expect(audio._played.some(({ path }) => path.includes("opener-entry-limiter"))).toBe(false);
  });

  describe("the limiter switched on before the reminder could be said", () => {
    it("while it waits behind a flag: silent", () => {
      bus.send("flag.red.raised");
      wait(200);
      bus.send("pitLane.approaching", {}, WITH_LIMITER);
      limiter(true);
      wait(ALL_SAID_MS);

      expect(started).toEqual([RED]);
    });

    it("after the spotter cut it: silent, where a limiter still off brings it back", () => {
      const cutByTheSpotter = (): void => {
        bus.send("pitLane.approaching", {}, WITH_LIMITER);
        wait(800);
        bus.send("radar.changed", { from: "clear", to: "left" });
        expect(audio.stopChannel).toHaveBeenCalledWith(AudioChannel.Voice);
      };

      onPitRoad = false;
      cutByTheSpotter();
      limiter(true);
      bus.send("radar.changed", { from: "left", to: "clear" });
      wait(ALL_SAID_MS);
      expect(started.filter((id) => id === ENTRY)).toHaveLength(1);

      settle();
      limiter(false);
      cutByTheSpotter();
      wait(ALL_SAID_MS);
      bus.send("radar.changed", { from: "left", to: "clear" });
      wait(ALL_SAID_MS);
      expect(started.filter((id) => id === ENTRY)).toHaveLength(2);
    });
  });

  it("the later warning due while the reminder still waits: only the warning is said", () => {
    bus.send("flag.red.raised");
    wait(200);
    // The wait is stretched by a second flag, so the warning comes due inside it.
    bus.send("limiter.missing", {}, WITH_LIMITER);
    wait(LIMITER_MISSING_DELAY_MS - 1200);
    bus.send("flag.red.raised");
    bus.send("pitLane.approaching", {}, WITH_LIMITER);
    expect(started).toEqual([RED, RED]);

    wait(ALL_SAID_MS);
    expect(started).toEqual([RED, RED, MISSING]);
  });

  it("the limiter dropped and still missing, both behind a flag: one line", () => {
    bus.send("limiter.missing", {}, WITH_LIMITER);
    wait(LIMITER_MISSING_DELAY_MS - 1000);
    bus.send("flag.red.raised");
    bus.send("limiter.dropped", {}, WITH_LIMITER);
    wait(ALL_SAID_MS);

    expect(started).toEqual([RED, MISSING]);
  });

  describe.each(URGENT)("$id", ({ id, hasPitLimiter, say, waits }) => {
    beforeEach(() => {
      snapshot = { ...snapshot, hasPitLimiter };
    });

    it("cuts another car's pit call, which comes back once after a quiet moment (issue #1995)", () => {
      // Sent so that the call is mid-sentence when the line is due.
      if (id === MISSING) {
        bus.send("limiter.missing", {}, WITH_LIMITER);
        wait(LIMITER_MISSING_DELAY_MS - 800);
        carAheadPits();
        wait(800);
      } else {
        carAheadPits();
        wait(800);
        say();
      }

      expect(started).toEqual([AHEAD, id]);
      wait(ALL_SAID_MS);
      expect(started).toEqual([AHEAD, id, AHEAD]);
    });

    it(waits ? "waits for a flag that is playing" : "is left out while a flag is playing", () => {
      if (id === MISSING) {
        bus.send("limiter.missing", {}, WITH_LIMITER);
        wait(LIMITER_MISSING_DELAY_MS - 500);
        bus.send("flag.red.raised");
        wait(500);
      } else {
        bus.send("flag.red.raised");
        wait(500);
        say();
      }

      expect(started).toEqual([RED]);
      wait(ALL_SAID_MS);
      expect(started).toEqual(waits ? [RED, id] : [RED]);
    });

    it.each([
      { flag: RED, raise: () => bus.send("flag.red.raised") },
      { flag: YELLOW, raise: () => bus.send("flag.yellow.raised", { scope: "local" }) },
    ])("$flag raised while it plays is said after it", ({ flag, raise }) => {
      say();
      wait(500);
      raise();

      expect(started).toEqual([id]);
      wait(ALL_SAID_MS);
      expect(started).toEqual([id, flag]);
    });
  });

  it.each([
    { off: "calloutEnabledLimiterEntry", silent: ENTRY },
    { off: "calloutEnabledLimiterMissing", silent: MISSING },
    { off: "calloutEnabledLimiterDropped", silent: DROPPED },
    { off: "calloutEnabledLimiterSpeeding", silent: SPEEDING },
    { off: "calloutEnabledPitReadbackEntry", silent: READBACK },
  ])("$off turns off $silent and nothing else", ({ off, silent }) => {
    switchedOff = new Set([off]);

    for (const { id, hasPitLimiter, say } of URGENT) {
      snapshot = { ...snapshot, hasPitLimiter };
      say();
      wait(ALL_SAID_MS);
      expect(started.includes(id), id).toBe(id !== silent);
    }

    bus.send("pitService.readbackRequested", { reason: "entry" });
    wait(ALL_SAID_MS);
    expect(started.includes(READBACK)).toBe(silent !== READBACK);
  });
});

describe("a script without the reminder's own entry (issue #2157)", () => {
  afterEach(settle);

  it("keeps the reminder in the readback, and a pit entry cuts nothing", () => {
    const { [ENTRY]: _reminder, ...scenarios } = SCRIPTS.default.scenarios;
    const readback = scenarios[READBACK];

    boot("default", {
      ...SCRIPTS.default,
      scenarios: {
        ...scenarios,
        [READBACK]: {
          ...readback,
          sequence: [
            { if: "readback.limiterReminderDue", then: ["pool:pit-readback/opener-entry-limiter"] },
            ...(readback.sequence ?? []),
          ],
        },
      },
    });

    carAheadPits();
    wait(800);
    audio.stopChannel.mockClear();
    pitEntry();
    expect(audio.stopChannel).not.toHaveBeenCalledWith(AudioChannel.Voice);

    wait(ALL_SAID_MS);
    expect(started).toEqual([AHEAD, READBACK]);
    expect(audio._played.filter(({ path }) => path.includes("opener-entry-limiter"))).toHaveLength(1);
  });
});
