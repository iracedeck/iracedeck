/**
 * Places gained or lost in the player's own pit visit (issue #1756, spec 2026-11-22
 * decisions 8 and 9): `pit-crew.position-pit-visit`.
 *
 * Drives the contract through the real scenario engine with the bundled
 * voice's real `callouts.json` narrowed to the entries a case needs, so the
 * `position.pitVisitChange` case, the live `positionReadout.number`, the
 * `where:`, the speak-time gate, the queue and the end all run the production
 * path. The cases that check what the line says, when it refuses, its wait,
 * its end and its opt-in register the whole catalog through `registerPitCrew`
 * (`setUpRegistered`), as the plugins do, so the catalog's own wiring of the
 * contract is what they run; the cases that swap in stand-ins or alter the
 * contract register it alone (`setUp`).
 *
 * Coverage (the spec's "Unit, audio" list):
 *   - one place and more, lost and gained, by the payload's car-by-car count
 *     (`placesLost`, decision 5a), singular and plural, in the overall and
 *     the class projection, whatever the two positions differ by
 *   - no change, spoken only when it is certain (issue #2027), at the event
 *     and again as it is spoken
 *   - silent with no settled position to say
 *   - refused on pit road, out of the car, under a caution and after the
 *     race finished — at the event and, for a fire waiting in the queue, at
 *     speak time
 *   - waits behind a still-waiting exit readback and tire-wear report
 *   - stamps the shared window with the number it says, even while another
 *     line holds it, so an overtake readout five seconds later is refused
 *   - dropped by `pitLane.entered` while waiting
 *   - the opt-in silences it
 */
import defaultScript from "@iracedeck/audio-assets/voice/default/callouts.json" with { type: "json" };
import shawnScript from "@iracedeck/audio-assets/voice/shawn/callouts.json" with { type: "json" };
import { AudioBus, AudioChannel } from "@iracedeck/audio-service";
import { createFakeAudio, type FakeAudio } from "@iracedeck/audio-service/testing";
import { type CalloutScript } from "@iracedeck/callout-script";
import { LAP_TIME_CALLOUTS, POSITION_CALLOUTS } from "@iracedeck/callout-settings";
import type { IEventBus, SimEventName, SimEventOf } from "@iracedeck/event-bus";
import { type TelemetryData, TrkLoc } from "@iracedeck/iracing-sdk";
import { classifySession } from "@iracedeck/sim-events-iracing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CUT_REPLAY, NO_FRAME, WEIGHT } from "../../dsl.js";
import type { ScenarioContext, ScenarioContract } from "../../dsl.js";
import type { AudioAssetsManifest, IScenarioEngine } from "../../interpreter.js";
import { _resetAudioScenarios, initializeAudioScenarios } from "../../interpreter.js";
import { familyGate } from "./callout-gate.test-util.js";
import { familyReferences, frameFragments } from "./family-references.test-util.js";
import { registerPitCrew } from "./index.js";
import { _resetLimiterCueEngine } from "./limiter-cue-engine.js";
import { PERMISSIVE_OVERTAKE_GATE } from "./overtake-gate.js";
import { _resetPitExitCueEngine } from "./pit-exit-cue-engine.js";
import { _resetPitSpeedingEngine } from "./pit-speeding-engine.js";
import {
  _resetPositionReadoutCooldown,
  buildOvertakeLostPositionContract,
  buildPositionReadoutSpeakGate,
  canAnnouncePosition,
  type LivePosition,
  POSITION_READOUT_ENDS_ON,
  POSITION_READOUT_PIT_ROAD_CLAUSE,
  readPositionReadoutDebugState,
  registerPositionReadoutVocabulary,
  stashSpokenPosition,
  tryClaimPositionAnnouncement,
} from "./position-readout.js";
import {
  buildPositionPitVisitContract,
  PIT_VISIT_CHANGE_KEYS,
  placesLostInPitVisit,
  POSITION_PIT_VISIT_ID,
  type PositionPitVisitDeps,
  registerPositionVocabulary,
  resolvePitVisitChange,
  SCENARIO_ID_TO_POSITION_ID,
} from "./position.js";
import { _resetRadarEngine } from "./radar-engine.js";
import { _resetSpotterEngine } from "./spotter-engine.js";

const mockLogger = {
  trace: vi.fn(),
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  createScope: vi.fn(),
  withLevel: vi.fn(),
};

function createMockBus(): IEventBus & {
  publishEvent: (name: SimEventName, data: Record<string, unknown>) => void;
} {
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
    publishEvent(name: SimEventName, data: Record<string, unknown>) {
      this.publish({
        event: name,
        timestamp: Date.now(),
        telemetry: null,
        data: data as never,
      } as SimEventOf<SimEventName>);
    },
  };
}

function flush(audio: FakeAudio, iterations = 20): void {
  for (let i = 0; i < iterations; i++) {
    audio._triggerChannelEnd(AudioChannel.Voice);
    audio._triggerChannelEnd(AudioChannel.SFX);
  }
}

const VOICE = "default";

const LEVEL = `voice/${VOICE}/position-pit-visit/no-positions-lost-01.mp3`;
const LOST_ONE = `voice/${VOICE}/position-pit-visit/lost-a-position-01.mp3`;
const LOST_MANY = `voice/${VOICE}/position-pit-visit/lost-positions-01.mp3`;
const GAINED_ONE = `voice/${VOICE}/position-pit-visit/gained-a-position-01.mp3`;
const GAINED_MANY = `voice/${VOICE}/position-pit-visit/gained-positions-01.mp3`;
const CURRENTLY = `voice/${VOICE}/position-intro-worse/currently-after-01.mp3`;
const BLOCKER = "test/blocker.mp3";
const READBACK = "test/readback-exit.mp3";
const TIRE_WEAR = "test/tire-wear-report.mp3";

function number(n: number): string {
  return `voice/${VOICE}/position-number/${n}.mp3`;
}

const manifest: AudioAssetsManifest = {
  clips: [
    "sfx/IRD-tick-open.mp3",
    "sfx/IRD-tick-close.mp3",
    "sfx/IRD-ambient-pit.mp3",
    LEVEL,
    LOST_ONE,
    LOST_MANY,
    GAINED_ONE,
    GAINED_MANY,
    CURRENTLY,
    ...Array.from({ length: 64 }, (_, i) => number(i + 1)),
    BLOCKER,
    READBACK,
    TIRE_WEAR,
  ],
  ambientLoop: "sfx/IRD-ambient-pit.mp3",
  ticks: { open: "sfx/IRD-tick-open.mp3", close: "sfx/IRD-tick-close.mp3" },
};

const SCRIPT = defaultScript as CalloutScript;

/** The bundled script narrowed to `ids` (F7-trap i): only their entries compile. */
function narrowed(ids: readonly string[]): CalloutScript {
  return {
    ...SCRIPT,
    scenarios: Object.fromEntries(ids.map((id) => [id, SCRIPT.scenarios[id]])),
    fragments: frameFragments(SCRIPT),
  };
}

/** The player's car out on track and driving. */
const ON_TRACK = { IsOnTrack: true, OnPitRoad: false, PlayerTrackSurface: TrkLoc.OnTrack } as TelemetryData;

type Settled = SimEventOf<"position.pitVisitSettled">["data"];

/** A payload without the two counts of the cars behind, which {@link visit} fills in. */
type Visit = Omit<Settled, "carsBehindCounted" | "carsBehindUncounted"> & Partial<Settled>;

/** The payload of a visit with every car behind followed, unless it says otherwise (issue #2027). */
function visit(data: Visit): Settled {
  return { carsBehindCounted: 4, carsBehindUncounted: 0, ...data };
}

let bus: ReturnType<typeof createMockBus>;
let audio: FakeAudio;
let engine: IScenarioEngine;
let raceFinished: boolean;
let underCaution: boolean;
let telemetry: TelemetryData | null;
let inPitLane: boolean | null;
/** The live position `positionReadout.number` speaks — the canonical order's, at speak time. */
let live: LivePosition | null;

const deps: PositionPitVisitDeps = {
  getRaceFinishedFired: () => raceFinished,
  getUnderFullCourseCaution: () => underCaution,
  getLatestTelemetry: () => telemetry,
  getPlayerInPitLane: () => inPitLane,
  getLivePosition: () => live,
};

/**
 * A fresh engine with the pit-stop line registered ALONE (its vocabulary and
 * the readout family's beside it) plus whatever `extra` registers, in the
 * production order: vocabulary, contracts, the script.
 */
function setUp(
  contract: ScenarioContract = buildPositionPitVisitContract(deps),
  extra: (e: IScenarioEngine) => readonly string[] = () => [],
): void {
  _resetAudioScenarios();
  bus = createMockBus();
  audio = createFakeAudio();
  engine = initializeAudioScenarios(bus, audio, manifest, mockLogger as never, () => VOICE);
  registerPositionVocabulary(
    engine,
    () => null,
    () => live,
  );
  registerPositionReadoutVocabulary(engine, () => live);
  engine.defineContract(contract);

  const extraIds = extra(engine);

  engine.setScripts(new Map([[VOICE, narrowed([POSITION_PIT_VISIT_ID, ...extraIds])]]));
}

/** Whether the pit-stop line's opt-in is on for {@link setUpRegistered}'s engine. */
let pitVisitEnabled = true;

/**
 * A fresh engine with the whole catalog registered through `registerPitCrew`
 * and the bundled script set after it, as the plugins do, the opt-in read
 * from {@link pitVisitEnabled}.
 */
function setUpRegistered(): void {
  _resetAudioScenarios();
  bus = createMockBus();
  audio = createFakeAudio();
  engine = initializeAudioScenarios(bus, audio, manifest, mockLogger as never, () => VOICE);
  registerPitCrew(bus, {
    logger: mockLogger as never,
    getSessionClass: () => classifySession("Race"),
    getStandingStart: () => false,
    isCalloutEnabled: (key) =>
      familyGate(LAP_TIME_CALLOUTS, () => false)(key) &&
      familyGate(POSITION_CALLOUTS, (id) => id !== "pit-visit" || pitVisitEnabled)(key),
    getRaceFinishedFired: () => raceFinished,
    getLivePosition: () => live,
    getUnderFullCourseCaution: () => underCaution,
    getLatestTelemetry: () => telemetry,
    getPlayerInPitLane: () => inPitLane,
  });
  engine.setScripts(new Map([[VOICE, SCRIPT]]));
}

function settled(data: Visit): void {
  bus.publishEvent("position.pitVisitSettled", visit(data) as unknown as Record<string, unknown>);
}

function voicePaths(): string[] {
  return audio._played.filter((p) => p.channel === AudioChannel.Voice).map((p) => p.path);
}

/** A line on the Voice bus that holds it above everything here, so a fire waits in the queue. */
function holdTheBus(): void {
  engine.defineScenario({
    id: "test.blocker",
    channel: AudioChannel.Voice,
    bus: AudioBus.Voice,
    weight: WEIGHT.CRITICAL,
    frame: NO_FRAME,
    sequence: [BLOCKER],
  });
  engine.fire("test.blocker");
}

beforeEach(() => {
  pitVisitEnabled = true;
  raceFinished = false;
  underCaution = false;
  telemetry = ON_TRACK;
  inPitLane = false;
  live = { position: 8, classPosition: 8, isMultiClass: false };
  _resetPositionReadoutCooldown();
  setUp();
});

afterEach(() => {
  _resetRadarEngine();
  _resetSpotterEngine();
  _resetPitSpeedingEngine();
  _resetPitExitCueEngine();
  _resetLimiterCueEngine();
  _resetAudioScenarios();
  _resetPositionReadoutCooldown();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("placesLostInPitVisit — the payload's car-by-car count (decision 5a)", () => {
  it("reads placesLost: a loss, no change and a gain", () => {
    expect(placesLostInPitVisit(visit({ placesLost: 3, previousPosition: 5, position: 8 }))).toBe(3);
    expect(placesLostInPitVisit(visit({ placesLost: 0, previousPosition: 5, position: 5 }))).toBe(0);
    expect(placesLostInPitVisit(visit({ placesLost: -1, previousPosition: 6, position: 5 }))).toBe(-1);
  });

  it("never subtracts the positions: a car that joined, left or was left out moves them without counting", () => {
    // Three places down by the positions, one car by car.
    expect(placesLostInPitVisit(visit({ placesLost: 1, previousPosition: 5, position: 8 }))).toBe(1);
    // Two places down by the positions, none car by car.
    expect(placesLostInPitVisit(visit({ placesLost: 0, previousPosition: 5, position: 7 }))).toBe(0);
    // Up a place by the positions, yet two cars passed.
    expect(placesLostInPitVisit(visit({ placesLost: 2, previousPosition: 6, position: 5 }))).toBe(2);
  });

  it("reads the count in a multi-class race as the translator gave it, whatever either order did", () => {
    expect(
      placesLostInPitVisit(
        visit({
          placesLost: 1,
          previousPosition: 10,
          position: 14,
          previousClassPosition: 3,
          classPosition: 6,
          isMultiClass: true,
        }),
      ),
    ).toBe(1);
  });

  it("is null when the settled position the readout speaks in is missing or not a real position", () => {
    expect(
      placesLostInPitVisit(visit({ placesLost: 2, previousPosition: 5, position: 8, isMultiClass: true })),
    ).toBeNull();
    expect(
      placesLostInPitVisit(
        visit({ placesLost: 2, previousPosition: 5, position: 8, classPosition: 0, isMultiClass: true }),
      ),
    ).toBeNull();
    expect(placesLostInPitVisit(visit({ placesLost: 2, previousPosition: 5, position: 0 }))).toBeNull();
  });

  it("is null when the count is not a whole number", () => {
    for (const placesLost of [Number.NaN, 1.5, Number.POSITIVE_INFINITY, undefined, "2"]) {
      expect(
        placesLostInPitVisit({ placesLost, previousPosition: 5, position: 8 } as unknown as Settled),
        String(placesLost),
      ).toBeNull();
    }
  });
});

describe("position.pitVisitChange — resolved from the fire's own payload", () => {
  function ctx(event: string | null, data: unknown): Pick<ScenarioContext, "event" | "data"> {
    return {
      event: event === null ? null : ({ event, timestamp: 0, telemetry: null, data } as never),
      data: data as never,
    };
  }

  function stop(placesLost: number, previousPosition = 5, position = 8): Pick<ScenarioContext, "event" | "data"> {
    return ctx("position.pitVisitSettled", visit({ placesLost, previousPosition, position }));
  }

  it("says which way, and one or several, from the count, whatever the positions say", () => {
    expect(resolvePitVisitChange(stop(1, 5, 6))).toBe("lost-one");
    expect(resolvePitVisitChange(stop(1, 5, 8))).toBe("lost-one");
    expect(resolvePitVisitChange(stop(3, 5, 8))).toBe("lost-several");
    expect(resolvePitVisitChange(stop(2, 5, 6))).toBe("lost-several");
    expect(resolvePitVisitChange(stop(-1, 6, 5))).toBe("gained-one");
    // Down by the positions, one gained car by car.
    expect(resolvePitVisitChange(stop(-1, 5, 6))).toBe("gained-one");
    expect(resolvePitVisitChange(stop(-2, 7, 5))).toBe("gained-several");
    expect(resolvePitVisitChange(stop(-4, 9, 8))).toBe("gained-several");
  });

  it("is level for a visit that changed nothing, when that is certain", () => {
    expect(resolvePitVisitChange(stop(0, 5, 5))).toBe("level");
    // A car ahead left the race: up a place, with no pass.
    expect(resolvePitVisitChange(stop(0, 5, 4))).toBe("level");
  });

  it("is null for an unsure no change, an unknown settled position, another event and an imperative fire", () => {
    // P5 → P8 by the positions.
    expect(resolvePitVisitChange(stop(0))).toBeNull();
    expect(resolvePitVisitChange(stop(-2, 5, 0))).toBeNull();
    expect(resolvePitVisitChange(stop(2, 5, 0))).toBeNull();
    expect(
      resolvePitVisitChange(
        ctx("position.pitVisitSettled", { placesLost: 2, previousPosition: 5, position: 8, isMultiClass: true }),
      ),
    ).toBeNull();
    expect(resolvePitVisitChange(ctx("lap.completed", { placesLost: 2, previousPosition: 5, position: 8 }))).toBeNull();
    expect(resolvePitVisitChange(ctx(null, null))).toBeNull();
  });

  it("returns only declared keys, and publishes the case with a description for a pack author", () => {
    const reachable = new Set<string>();

    for (let placesLost = -3; placesLost <= 6; placesLost++) {
      const key = resolvePitVisitChange(stop(placesLost, 5, 5));

      if (key !== null) reachable.add(key);
    }

    expect([...reachable].sort()).toEqual(Object.keys(PIT_VISIT_CHANGE_KEYS).sort());

    const declared = engine.vocabulary().cases.find((c) => c.name === "position.pitVisitChange");

    expect(declared?.keys).toEqual(PIT_VISIT_CHANGE_KEYS);
    expect(declared?.description).toMatch(/pit stop or a drive-through/);
  });
});

describe("the contract's scheduling (spec decision 8)", () => {
  const c = buildPositionPitVisitContract(deps);

  it("fires on position.pitVisitSettled at chatter weight, queueable for up to twenty seconds", () => {
    expect(c.id).toBe("pit-crew.position-pit-visit");
    expect(c.when?.event).toBe("position.pitVisitSettled");
    expect(c.weight).toBe(WEIGHT.CHATTER);
    expect(c.queueable).toBe(true);
    expect(c.maxQueueWaitMs).toBe(20_000);
  });

  it("waits behind the stop's own lines, with no family and its own supersede group", () => {
    expect(c.queueBehind).toEqual(["pit-crew.pit-readback-exit", "pit-crew.tire-wear-report"]);
    expect(c.family).toBeUndefined();
    expect(c.supersedeGroup).toBeUndefined();
  });

  it("is ended at pit entry with the shared end, and re-checks pit road and the caution at speak time", () => {
    expect(c.endsOn).toBe(POSITION_READOUT_ENDS_ON);
    expect(c.speakGate?.description.startsWith(POSITION_READOUT_PIT_ROAD_CLAUSE)).toBe(true);
    expect(c.speakGate?.description).toContain("full-course caution");
    expect(c.speakGate?.description).toContain("race is not over");
  });

  it("maps to the position family's pit-visit opt-in", () => {
    expect(SCENARIO_ID_TO_POSITION_ID[POSITION_PIT_VISIT_ID]).toBe("pit-visit");
    expect(POSITION_CALLOUTS.callouts["pit-visit"].key).toBe("calloutEnabledPositionPitVisit");
  });
});

describe("what it says", () => {
  beforeEach(() => setUpRegistered());

  it("one place lost: the singular line, then We're currently and the live position", () => {
    settled({ placesLost: 1, previousPosition: 7, position: 8, isMultiClass: false });
    flush(audio);

    expect(voicePaths()).toEqual([LOST_ONE, CURRENTLY, number(8)]);
  });

  it("three places lost: the plural line", () => {
    settled({ placesLost: 3, previousPosition: 5, position: 8, isMultiClass: false });
    flush(audio);

    expect(voicePaths()).toEqual([LOST_MANY, CURRENTLY, number(8)]);
  });

  it("in a multi-class race counts class places — one in class though three overall is the singular line", () => {
    live = { position: 14, classPosition: 4, isMultiClass: true };
    settled({
      placesLost: 1,
      previousPosition: 11,
      position: 14,
      previousClassPosition: 3,
      classPosition: 4,
      isMultiClass: true,
    });
    flush(audio);

    expect(voicePaths()).toEqual([LOST_ONE, CURRENTLY, number(4)]);
  });

  it("in a multi-class race counts class places — three in class though one overall is the plural line", () => {
    live = { position: 12, classPosition: 6, isMultiClass: true };
    settled({
      placesLost: 3,
      previousPosition: 11,
      position: 12,
      previousClassPosition: 3,
      classPosition: 6,
      isMultiClass: true,
    });
    flush(audio);

    expect(voicePaths()).toEqual([LOST_MANY, CURRENTLY, number(6)]);
  });

  it("one place gained: the singular gain line, then We're currently and the live position", () => {
    live = { position: 5, classPosition: 5, isMultiClass: false };
    settled({ placesLost: -1, previousPosition: 6, position: 5, isMultiClass: false });
    flush(audio);

    expect(voicePaths()).toEqual([GAINED_ONE, CURRENTLY, number(5)]);
  });

  it("two places gained: the plural gain line", () => {
    live = { position: 5, classPosition: 5, isMultiClass: false };
    settled({ placesLost: -2, previousPosition: 7, position: 5, isMultiClass: false });
    flush(audio);

    expect(voicePaths()).toEqual([GAINED_MANY, CURRENTLY, number(5)]);
  });

  it("in a multi-class race speaks a gain in class though three places down overall", () => {
    live = { position: 14, classPosition: 3, isMultiClass: true };
    settled({
      placesLost: -1,
      previousPosition: 11,
      position: 14,
      previousClassPosition: 4,
      classPosition: 3,
      isMultiClass: true,
    });
    flush(audio);

    expect(voicePaths()).toEqual([GAINED_ONE, CURRENTLY, number(3)]);
  });

  it("is silent when the visit left no settled position to say, or a worse one with nobody counted past", () => {
    // A gain by the count, but a multi-class payload with no class position.
    settled({ placesLost: -2, previousPosition: 14, position: 11, isMultiClass: true });
    // A loss by the count, but a multi-class payload with no class position.
    settled({ placesLost: 3, previousPosition: 11, position: 14, isMultiClass: true });
    // Three down by the positions, none car by car (a car that left, or one a replay wipe left out).
    settled({ placesLost: 0, previousPosition: 5, position: 8, isMultiClass: false });
    flush(audio);

    expect(voicePaths()).toEqual([]);
  });

  it("says what the count says, not the positions: one car by car though three by the positions is the singular line", () => {
    settled({ placesLost: 1, previousPosition: 5, position: 8, isMultiClass: false });
    flush(audio);

    expect(voicePaths()).toEqual([LOST_ONE, CURRENTLY, number(8)]);
  });

  it("is silent with no live position to say — the number is required", () => {
    live = null;
    settled({ placesLost: 3, previousPosition: 5, position: 8, isMultiClass: false });
    flush(audio);

    expect(voicePaths()).toEqual([]);
  });
});

describe("no places lost (issue #2027)", () => {
  const LEVEL_VISIT: Visit = { placesLost: 0, previousPosition: 5, position: 5, isMultiClass: false };
  const LEVEL_IN_CLASS: Visit = {
    placesLost: 0,
    previousPosition: 11,
    position: 14,
    previousClassPosition: 3,
    classPosition: 3,
    isMultiClass: true,
  };

  beforeEach(() => {
    setUpRegistered();
    live = { position: 5, classPosition: 5, isMultiClass: false };
  });

  it("says so, then We're currently and the live position", () => {
    settled(LEVEL_VISIT);
    flush(audio);

    expect(voicePaths()).toEqual([LEVEL, CURRENTLY, number(5)]);
  });

  it("says so in class though three places down overall", () => {
    live = { position: 14, classPosition: 3, isMultiClass: true };
    settled(LEVEL_IN_CLASS);
    flush(audio);

    expect(voicePaths()).toEqual([LEVEL, CURRENTLY, number(3)]);
  });

  it.each<[string, Visit]>([
    ["a car behind could not be compared", { ...LEVEL_VISIT, carsBehindUncounted: 1 }],
    ["nobody was behind", { ...LEVEL_VISIT, carsBehindCounted: 0 }],
    ["the settled position is worse than the one before", { ...LEVEL_VISIT, position: 6 }],
    ["the settled class position is worse than the one before", { ...LEVEL_IN_CLASS, classPosition: 4 }],
    ["a multi-class race gave no class position before", { ...LEVEL_IN_CLASS, previousClassPosition: undefined }],
  ])("is silent when %s", (_why, data) => {
    live = { position: 5, classPosition: 3, isMultiClass: data.isMultiClass === true };
    settled(data);
    flush(audio);

    expect(voicePaths()).toEqual([]);
    expect(canAnnouncePosition()).toBe(true);
  });

  it.each([
    [1, LOST_ONE],
    [-1, GAINED_ONE],
  ])("leaves a count of %i alone: it speaks with a car uncounted, nobody behind and a worse position", (n, line) => {
    settled({
      placesLost: n,
      carsBehindCounted: 0,
      carsBehindUncounted: 2,
      previousPosition: 4,
      position: 5,
      isMultiClass: false,
    });
    flush(audio);

    expect(voicePaths()).toEqual([line, CURRENTLY, number(5)]);
  });

  it("is dropped when a place is lost while it waits, without stamping the window", () => {
    holdTheBus();
    settled(LEVEL_VISIT);
    live = { position: 6, classPosition: 6, isMultiClass: false };
    flush(audio);

    expect(voicePaths()).toEqual([BLOCKER]);
    expect(canAnnouncePosition()).toBe(true);
  });

  it.each([
    ["nothing changes", 5],
    ["a place is gained", 4],
  ])("still speaks when %s while it waits", (_, position) => {
    holdTheBus();
    settled(LEVEL_VISIT);
    live = { position, classPosition: position, isMultiClass: false };
    flush(audio);

    expect(voicePaths()).toEqual([BLOCKER, LEVEL, CURRENTLY, number(position)]);
  });

  it.each([
    [1, LOST_ONE],
    [-1, GAINED_ONE],
  ])("leaves a count of %i alone when a place is lost while it waits", (n, line) => {
    holdTheBus();
    settled({ placesLost: n, previousPosition: 5, position: 5, isMultiClass: false });
    live = { position: 9, classPosition: 9, isMultiClass: false };
    flush(audio);

    expect(voicePaths()).toEqual([BLOCKER, line, CURRENTLY, number(9)]);
  });

  it.each([
    ["is not said again when a place is lost while it is cut", 6, []],
    ["is said again when no place is lost while it is cut", 5, [LEVEL, CURRENTLY, number(5)]],
  ])("%s", (_, position, after) => {
    vi.useFakeTimers();
    settled(LEVEL_VISIT);
    // Past the opening click and into the line.
    audio._triggerChannelEnd(AudioChannel.SFX);
    expect(voicePaths()).toEqual([LEVEL]);

    engine.defineScenario({
      id: "test.blocker",
      channel: AudioChannel.Voice,
      bus: AudioBus.Voice,
      weight: WEIGHT.CRITICAL,
      interrupt: true,
      frame: NO_FRAME,
      sequence: [BLOCKER],
    });
    engine.fire("test.blocker");
    live = { position, classPosition: position, isMultiClass: false };
    flush(audio);
    vi.advanceTimersByTime(CUT_REPLAY.quietMs); // a cut line comes back after a quiet moment (issue #1995)
    flush(audio);

    expect(voicePaths()).toEqual([LEVEL, BLOCKER, ...after]);
    // A line dropped unheard gives the window back to the readout of the place lost.
    expect(canAnnouncePosition()).toBe(after.length === 0);
  });

  it.each<[string, Visit]>([
    ["no places lost", LEVEL_VISIT],
    ["a place lost", { ...LEVEL_VISIT, placesLost: 1, previousPosition: 4 }],
  ])("is not said again when only its closing click was cut: %s", (_, visit) => {
    settled(visit);
    audio._triggerChannelEnd(AudioChannel.SFX);

    for (let clip = 0; clip < 3; clip++) audio._triggerChannelEnd(AudioChannel.Voice);

    const heard = voicePaths();

    expect(heard).toHaveLength(3);

    engine.defineScenario({
      id: "test.blocker",
      channel: AudioChannel.Voice,
      bus: AudioBus.Voice,
      weight: WEIGHT.CRITICAL,
      interrupt: true,
      frame: NO_FRAME,
      sequence: [BLOCKER],
    });
    engine.fire("test.blocker");
    flush(audio);

    expect(voicePaths()).toEqual([...heard, BLOCKER]);
    // The number was heard, so its window stands.
    expect(canAnnouncePosition()).toBe(false);
  });

  it("leaves the window to another line that started it while this one was cut", () => {
    vi.useFakeTimers();
    settled(LEVEL_VISIT);
    audio._triggerChannelEnd(AudioChannel.SFX);
    engine.defineScenario({
      id: "test.blocker",
      channel: AudioChannel.Voice,
      bus: AudioBus.Voice,
      weight: WEIGHT.CRITICAL,
      interrupt: true,
      frame: NO_FRAME,
      sequence: [BLOCKER],
    });
    engine.fire("test.blocker");
    // Another position line is admitted, through its own gate as every one is.
    const other = { event: { data: {} }, now: Date.now(), vars: {} } as unknown as ScenarioContext;

    stashSpokenPosition(other, 6);
    buildPositionReadoutSpeakGate(
      () => telemetry,
      () => inPitLane,
      { description: "test", window: () => "stamp" },
    ).admit(other);
    live = { position: 6, classPosition: 6, isMultiClass: false };
    flush(audio);
    vi.advanceTimersByTime(CUT_REPLAY.quietMs); // a cut line comes back after a quiet moment (issue #1995)
    flush(audio);

    expect(voicePaths()).toEqual([LEVEL, BLOCKER]);
    expect(canAnnouncePosition()).toBe(false);
  });

  it("is silent with the opt-in off", () => {
    pitVisitEnabled = false;
    settled(LEVEL_VISIT);
    flush(audio);
    pitVisitEnabled = true;

    expect(voicePaths()).toEqual([]);
  });

  it("with a script that has no level line says the readout alone", () => {
    const script = structuredClone(SCRIPT) as CalloutScript;
    const [change] = script.scenarios[POSITION_PIT_VISIT_ID].sequence as unknown as [{ of: Record<string, unknown> }];

    delete change.of.level;
    engine.setScripts(new Map([[VOICE, script]]));
    settled(LEVEL_VISIT);
    flush(audio);

    expect(voicePaths()).toEqual([CURRENTLY, number(5)]);
  });
});

describe("when it refuses", () => {
  beforeEach(() => setUpRegistered());

  const LOSS: Visit = { placesLost: 3, previousPosition: 5, position: 8, isMultiClass: false };

  it.each([
    ["on pit road", () => void (inPitLane = true)],
    ["out of the car", () => void (telemetry = { ...ON_TRACK, IsOnTrack: false })],
    ["with the car out of the world", () => void (telemetry = { ...ON_TRACK, PlayerTrackSurface: TrkLoc.NotInWorld })],
    ["under a full-course caution", () => void (underCaution = true)],
    ["after the race finished for the player", () => void (raceFinished = true)],
  ])("refuses the event %s, a loss, a gain or neither", (_, arrange) => {
    arrange();
    live = { position: 5, classPosition: 5, isMultiClass: false };
    settled({ placesLost: 0, previousPosition: 5, position: 5, isMultiClass: false });
    settled(LOSS);
    settled({ placesLost: -2, previousPosition: 7, position: 5, isMultiClass: false });
    flush(audio);

    expect(voicePaths()).toEqual([]);
  });

  it("plays the same event on track, under green, mid-race — the positive control", () => {
    settled(LOSS);
    flush(audio);

    expect(voicePaths()).toEqual([LOST_MANY, CURRENTLY, number(8)]);
  });

  it.each([
    ["the car reaches pit road", () => void (inPitLane = true)],
    ["the driver leaves the car", () => void (telemetry = { ...ON_TRACK, IsOnTrack: false })],
    ["a full-course caution comes out", () => void (underCaution = true)],
    ["the race finishes for the player", () => void (raceFinished = true)],
  ])("drops a fire waiting in the queue when %s before it speaks, without stamping the window", (_, arrange) => {
    holdTheBus();
    settled(LOSS);
    arrange();
    flush(audio);

    expect(voicePaths()).toEqual([BLOCKER]);
    expect(canAnnouncePosition()).toBe(true);
  });

  it("a waiting fire speaks when nothing changed while it waited — the positive control", () => {
    holdTheBus();
    settled(LOSS);
    flush(audio);

    expect(voicePaths()).toEqual([BLOCKER, LOST_MANY, CURRENTLY, number(8)]);
  });
});

describe("waits behind the stop's own lines (queueBehind)", () => {
  /**
   * Stand-ins for the exit readback and the tire-wear report under their real
   * ids — `queueBehind` matches by id — at a weight BELOW this line's, so the
   * queue's own order (heaviest first) would play this line ahead of them;
   * only `queueBehind` puts it after.
   */
  function standIns(e: IScenarioEngine): readonly string[] {
    for (const [id, clip] of [
      ["pit-crew.pit-readback-exit", READBACK],
      ["pit-crew.tire-wear-report", TIRE_WEAR],
    ] as const) {
      e.defineScenario({
        id,
        channel: AudioChannel.Voice,
        bus: AudioBus.Voice,
        weight: WEIGHT.TRANSIENT,
        queueable: true,
        frame: NO_FRAME,
        sequence: [clip],
      });
    }

    return [];
  }

  function run(): string[] {
    holdTheBus();
    engine.fire("pit-crew.pit-readback-exit");
    engine.fire("pit-crew.tire-wear-report");
    settled({ placesLost: 3, previousPosition: 5, position: 8, isMultiClass: false });
    flush(audio);

    return voicePaths();
  }

  it("plays after a waiting exit readback and tire-wear report", () => {
    setUp(buildPositionPitVisitContract(deps), standIns);

    expect(run()).toEqual([BLOCKER, READBACK, TIRE_WEAR, LOST_MANY, CURRENTLY, number(8)]);
  });

  it("would play ahead of them with no queueBehind — the positive control", () => {
    setUp({ ...buildPositionPitVisitContract(deps), queueBehind: undefined }, standIns);

    expect(run()).toEqual([BLOCKER, LOST_MANY, CURRENTLY, number(8), READBACK, TIRE_WEAR]);
  });

  it("a waiting exit readback alone still goes first", () => {
    setUp(buildPositionPitVisitContract(deps), standIns);
    holdTheBus();
    engine.fire("pit-crew.pit-readback-exit");
    settled({ placesLost: 1, previousPosition: 5, position: 6, isMultiClass: false });
    flush(audio);

    expect(voicePaths()).toEqual([BLOCKER, READBACK, LOST_ONE, CURRENTLY, number(8)]);
  });
});

describe("the twenty-second wait (maxQueueWaitMs)", () => {
  const NOW = 5_000_000;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    setUpRegistered();
  });

  it("still speaks after fifteen seconds in the queue, past the engine's default", () => {
    holdTheBus();
    settled({ placesLost: 3, previousPosition: 5, position: 8, isMultiClass: false });
    vi.setSystemTime(NOW + 15_000);
    flush(audio);

    expect(voicePaths()).toEqual([BLOCKER, LOST_MANY, CURRENTLY, number(8)]);
  });

  it("is dropped once it has waited more than twenty seconds", () => {
    holdTheBus();
    settled({ placesLost: 3, previousPosition: 5, position: 8, isMultiClass: false });
    vi.setSystemTime(NOW + 20_001);
    flush(audio);

    expect(voicePaths()).toEqual([BLOCKER]);
  });
});

describe("stamps the shared position window with the number it says (#1861)", () => {
  const NOW = 7_000_000;

  /** The window's two values, as the Telemetry Snapshot reads them. */
  function windowState(): { at: number; position: number | null } {
    const state = readPositionReadoutDebugState();

    return { at: state.lastPositionAnnouncedAt, position: state.lastPositionAnnouncedPosition };
  }

  /** The overtake-lost readout beside the pit-stop line, as `registerPitCrew` registers it. */
  function withOvertakeReadout(e: IScenarioEngine): readonly string[] {
    e.defineContract(
      buildOvertakeLostPositionContract(
        () => live,
        () => raceFinished,
        () => PERMISSIVE_OVERTAKE_GATE,
        () => telemetry,
        () => inPitLane,
      ),
    );

    return ["pit-crew.overtake-lost-position"];
  }

  function overtakeLost(): void {
    bus.publishEvent("overtake.lost", { position: 8, previousPosition: 7, isMultiClass: false });
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    setUp(buildPositionPitVisitContract(deps), withOvertakeReadout);
  });

  it("records the time and the number it said", () => {
    settled({ placesLost: 3, previousPosition: 5, position: 8, isMultiClass: false });
    flush(audio);

    expect(voicePaths()).toEqual([LOST_MANY, CURRENTLY, number(8)]);
    expect(windowState()).toEqual({ at: NOW, position: 8 });
    expect(readPositionReadoutDebugState().pendingPosition).toBeNull();
  });

  it("speaks while another line holds the window, and restarts it with its own number", () => {
    expect(tryClaimPositionAnnouncement(NOW - 5000, 7)).toBe(true);

    settled({ placesLost: 3, previousPosition: 5, position: 8, isMultiClass: false });
    flush(audio);

    expect(voicePaths()).toEqual([LOST_MANY, CURRENTLY, number(8)]);
    expect(windowState()).toEqual({ at: NOW, position: 8 });
  });

  it("refuses an overtake readout five seconds later", () => {
    settled({ placesLost: 3, previousPosition: 5, position: 8, isMultiClass: false });
    flush(audio);
    audio._played.length = 0;

    vi.setSystemTime(NOW + 5000);
    overtakeLost();
    flush(audio);

    expect(voicePaths()).toEqual([]);
    expect(windowState()).toEqual({ at: NOW, position: 8 });
  });

  it("the same overtake readout speaks with no pit-stop line before it — the positive control", () => {
    vi.setSystemTime(NOW + 5000);
    overtakeLost();
    flush(audio);

    expect(voicePaths()).toContain(number(8));
  });

  it("a refused line stamps nothing", () => {
    underCaution = true;
    settled({ placesLost: 3, previousPosition: 5, position: 8, isMultiClass: false });
    flush(audio);

    expect(windowState()).toEqual({ at: 0, position: null });
  });
});

describe("ended at pit entry (POSITION_READOUT_ENDS_ON)", () => {
  beforeEach(() => setUpRegistered());

  it("a fire waiting for the bus is dropped by pitLane.entered", () => {
    holdTheBus();
    settled({ placesLost: 3, previousPosition: 5, position: 8, isMultiClass: false });
    bus.publishEvent("pitLane.entered", {});
    flush(audio);

    expect(voicePaths()).toEqual([BLOCKER]);
  });

  it("the same wait with no pit entry speaks — the positive control", () => {
    holdTheBus();
    settled({ placesLost: 3, previousPosition: 5, position: 8, isMultiClass: false });
    flush(audio);

    expect(voicePaths()).toEqual([BLOCKER, LOST_MANY, CURRENTLY, number(8)]);
  });
});

// The catalog's per-callout opt-in wrapper is `registerPitCrew`'s, so this
// case registers the whole catalog, as the plugins do.
describe("the opt-in (spec decision 9)", () => {
  beforeEach(() => {
    pitVisitEnabled = true;
    setUpRegistered();
  });

  it("speaks through the real registration with the opt-in on", () => {
    settled({ placesLost: 3, previousPosition: 5, position: 8, isMultiClass: false });
    flush(audio);

    expect(voicePaths()).toEqual([LOST_MANY, CURRENTLY, number(8)]);
  });

  it("is silent with the opt-in off, and stamps nothing", () => {
    pitVisitEnabled = false;
    settled({ placesLost: 3, previousPosition: 5, position: 8, isMultiClass: false });
    flush(audio);

    expect(voicePaths()).toEqual([]);
    expect(canAnnouncePosition()).toBe(true);
  });
});

describe("the bundled scripts' entry (spec decision 8)", () => {
  const SEQUENCE = [
    {
      case: "position.pitVisitChange",
      of: {
        "lost-one": ["pool:position-pit-visit/lost-a-position"],
        "lost-several": ["pool:position-pit-visit/lost-positions"],
        "gained-one": ["pool:position-pit-visit/gained-a-position"],
        "gained-several": ["pool:position-pit-visit/gained-positions"],
        level: ["pool:position-pit-visit/no-positions-lost"],
      },
    },
    "pool:position-intro-worse/currently-after",
    "{{positionReadout.number}}",
  ];

  it.each([
    ["default", defaultScript as CalloutScript],
    ["shawn", shawnScript as CalloutScript],
  ])("voice %s: the case over the five openers, then the We're currently clip and the live number", (_, script) => {
    const entry = script.scenarios[POSITION_PIT_VISIT_ID];

    expect(entry, "no script entry").toBeDefined();
    expect(entry.comment?.length ?? 0).toBeGreaterThan(0);
    expect(entry.test).toMatch(/^Harness → Position → /);
    expect(entry.skip).toBeUndefined();
    expect(entry.frame).toBeUndefined();
    expect(entry.sequence).toEqual(SEQUENCE);
  });

  it("references the declared case keys and the readout's number, and compiles with nothing skipped", () => {
    const refs = familyReferences(narrowed([POSITION_PIT_VISIT_ID]));

    expect(refs.cases.map(({ name, keys }) => ({ name, keys: [...keys].sort() }))).toEqual([
      { name: "position.pitVisitChange", keys: ["gained-one", "gained-several", "level", "lost-one", "lost-several"] },
    ]);
    expect(refs.vars).toEqual(["positionReadout.number"]);
    expect(refs.conds).toEqual([]);
    expect(mockLogger.warn).not.toHaveBeenCalled();
    expect(mockLogger.error).not.toHaveBeenCalled();
  });
});
