/**
 * The start review (epic #623, issue #1925): the contract, its vocabulary and
 * the bundled script, heard through the real registration against a fixture
 * voice that carries every clip the script names. The spec's Testing → WI 2
 * list is the outline: every grade band, the speak-time re-grade, the tails,
 * the refusals at fire and at speak time, the position-window stamp, the end
 * at pit entry, the opt-in and the declared draws.
 */
import defaultScript from "@iracedeck/audio-assets/voice/default/callouts.json" with { type: "json" };
import shawnScript from "@iracedeck/audio-assets/voice/shawn/callouts.json" with { type: "json" };
import { AudioBus, AudioChannel } from "@iracedeck/audio-service";
import { createFakeAudio, type FakeAudio } from "@iracedeck/audio-service/testing";
import { type CalloutScript } from "@iracedeck/callout-script";
import { RACE_START_CALLOUTS } from "@iracedeck/callout-settings";
import type { IEventBus, SimEventName, SimEventOf } from "@iracedeck/event-bus";
import { SessionState, TrkLoc } from "@iracedeck/iracing-sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ScenarioContract } from "../../dsl.js";
import { NO_FRAME, WEIGHT } from "../../dsl.js";
import type { AudioAssetsManifest, IScenarioEngine } from "../../interpreter.js";
import { _resetAudioScenarios, getScenarioEngine, initializeAudioScenarios } from "../../interpreter.js";
import { familyGate } from "./callout-gate.test-util.js";
import { familyReferences } from "./family-references.test-util.js";
import { registerPitCrew } from "./index.js";
import { _resetLimiterCueEngine } from "./limiter-cue-engine.js";
import { _resetPitExitCueEngine } from "./pit-exit-cue-engine.js";
import { _resetPitSpeedingEngine } from "./pit-speeding-engine.js";
import {
  _resetPositionReadoutCooldown,
  canAnnouncePosition,
  type LivePosition,
  POSITION_READOUT_ENDS_ON,
  readPositionReadoutDebugState,
  tryClaimPositionAnnouncement,
} from "./position-readout.js";
import {
  buildRaceStartReviewContract,
  gradeStartReview,
  RACE_START_REVIEW_SCENARIO_ID,
  registerRaceStartVocabulary,
  resolveStartReviewGrade,
  resolveStartReviewRaceLeft,
  START_REVIEW_BANDS,
  START_REVIEW_COUNTED_LAPS_MAX,
  START_REVIEW_GRADE_KEYS,
  START_REVIEW_LAPS_TO_FIX_DRAWS,
  START_REVIEW_MAX_QUEUE_WAIT_MS,
  START_REVIEW_RACE_LEFT_KEYS,
  startReviewLapsToFixBase,
  startReviewNet,
  type StartSettledData,
} from "./race-start.js";
import { _resetRadarEngine } from "./radar-engine.js";
import { _resetSpotterEngine } from "./spotter-engine.js";

const VOICE = "luca";

const GRADE_BASES = [
  "gained-many",
  "gained-several",
  "gained-some",
  "held",
  "held-lead",
  "lost-some",
  "lost-many",
] as const;

/** A fixture voice with every clip the start review's bundled script can name. */
const manifest: AudioAssetsManifest = {
  clips: [
    "sfx/IRD-tick-open.mp3",
    "sfx/IRD-tick-close.mp3",
    "sfx/IRD-ambient-pit.mp3",
    `voice/${VOICE}/radio/never-mind-01.mp3`,
    `voice/${VOICE}/position-intro-worse/currently-01.mp3`,
    ...Array.from({ length: 40 }, (_, i) => `voice/${VOICE}/position-number/${i + 1}.mp3`),
    ...GRADE_BASES.map((base) => `voice/${VOICE}/start-review/${base}-01.mp3`),
    `voice/${VOICE}/start-review/plenty-left-01.mp3`,
    ...Array.from(
      { length: START_REVIEW_COUNTED_LAPS_MAX },
      (_, i) => `voice/${VOICE}/start-review/${startReviewLapsToFixBase(i + 1)}-01.mp3`,
    ),
  ],
  ambientLoop: "sfx/IRD-ambient-pit.mp3",
  ticks: { open: "sfx/IRD-tick-open.mp3", close: "sfx/IRD-tick-close.mp3" },
};

/** The JSON import types `schema` as `number`, hence the cast. */
const SCRIPT = defaultScript as CalloutScript;

/** The bundled script narrowed to the start review's entry; the review includes no fragment. */
const REVIEW_SCRIPT: CalloutScript = {
  ...SCRIPT,
  scenarios: { [RACE_START_REVIEW_SCENARIO_ID]: SCRIPT.scenarios[RACE_START_REVIEW_SCENARIO_ID] },
  fragments: {},
};

const ON_TRACK = { IsOnTrack: true, OnPitRoad: false, PlayerTrackSurface: TrkLoc.OnTrack };
const PRE_GREEN = {
  IsOnTrack: true,
  OnPitRoad: false,
  PlayerTrackSurface: TrkLoc.OnTrack,
  SessionState: SessionState.GetInCar,
};
const OUT_OF_CAR = { IsOnTrack: false, OnPitRoad: false, PlayerTrackSurface: TrkLoc.NotInWorld };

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

/**
 * Play out whatever is on the bus, two seconds in all: short steps, so a test
 * can read the position window the line stamped before its twenty seconds
 * run out.
 */
function drain(audio: FakeAudio, iterations = 40): void {
  for (let i = 0; i < iterations; i++) {
    audio._triggerChannelEnd(AudioChannel.Voice);
    audio._triggerChannelEnd(AudioChannel.SFX);
    vi.advanceTimersByTime(50);
  }
}

/** A start-settled payload: a single-class race, 15 laps after this one, unless overridden. */
function settled(overrides: Partial<StartSettledData> = {}): StartSettledData {
  return {
    places: 0,
    previousPosition: 8,
    position: 8,
    isMultiClass: false,
    lapsAfterThis: 15,
    ...overrides,
  };
}

let bus: ReturnType<typeof createMockBus>;
let audio: FakeAudio;
let engine: IScenarioEngine;
let latestTelemetry: Record<string, unknown> | null;
/** The translator's pit-lane answer (`PitCrewDeps.getPlayerInPitLane`, #1926). */
let inPitLane: boolean | null;
let live: LivePosition | null;
let underCaution: boolean;
let raceFinished: boolean;
let reviewEnabled: boolean;
let masterEnabled: boolean;

function voicePaths(): string[] {
  return audio._played.filter((p) => p.channel === AudioChannel.Voice).map((p) => p.path);
}

/** The voice clips played, as `<group>/<name>` without the voice root or the extension. */
function spoken(): string[] {
  return voicePaths().map((p) => p.replace(`voice/${VOICE}/`, "").replace(/\.mp3$/, ""));
}

/** Publish a settled start with the live position matching it, and play it out. */
function review(data: StartSettledData): void {
  live = live ?? { position: data.position, classPosition: data.classPosition ?? data.position, isMultiClass: false };
  bus.publishEvent("position.startSettled", data);
  drain(audio);
}

/** The contract as the registration handed it to the engine, wrappers and all. */
let defined: ScenarioContract[];

function registered(): ScenarioContract {
  const contract = defined.find((c) => c.id === RACE_START_REVIEW_SCENARIO_ID);

  expect(contract, "the start review is not registered").toBeDefined();

  return contract!;
}

beforeEach(() => {
  vi.useFakeTimers();
  latestTelemetry = ON_TRACK;
  inPitLane = false;
  live = null;
  underCaution = false;
  raceFinished = false;
  reviewEnabled = true;
  masterEnabled = true;
  bus = createMockBus();
  audio = createFakeAudio();
  initializeAudioScenarios(bus, audio, manifest, mockLogger as never, () => VOICE);
  engine = getScenarioEngine();
  defined = [];
  const define = engine.defineContract.bind(engine);
  vi.spyOn(engine, "defineContract").mockImplementation((c) => {
    defined.push(c);
    define(c);
  });
  registerPitCrew(bus, {
    logger: mockLogger as never,
    getRaceEngineerMasterEnabled: () => masterEnabled,
    isCalloutEnabled: familyGate(RACE_START_CALLOUTS, (id) => id !== "start-review" || reviewEnabled),
    getLatestTelemetry: () => latestTelemetry as never,
    getPlayerInPitLane: () => inPitLane,
    getLivePosition: () => live,
    getUnderFullCourseCaution: () => underCaution,
    getRaceFinishedFired: () => raceFinished,
  });
  engine.setScripts(new Map([[VOICE, REVIEW_SCRIPT]]));
});

afterEach(() => {
  _resetAudioScenarios();
  _resetRadarEngine();
  _resetSpotterEngine();
  _resetPitSpeedingEngine();
  _resetPitExitCueEngine();
  _resetLimiterCueEngine();
  _resetPositionReadoutCooldown();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.useRealTimers();
});

describe("the grade bands (spec decision 7)", () => {
  it("grades a net by START_REVIEW_BANDS, held and heldLead apart on the lead", () => {
    expect(START_REVIEW_BANDS).toEqual({ gainedMany: 5, gainedSeveral: 3, gainedSome: 1, lostSome: -1, lostMany: -3 });

    const cases: [number, boolean, string][] = [
      [9, false, "gainedMany"],
      [5, false, "gainedMany"],
      [4, false, "gainedSeveral"],
      [3, false, "gainedSeveral"],
      [2, false, "gainedSome"],
      [1, false, "gainedSome"],
      [0, false, "held"],
      [0, true, "heldLead"],
      [-1, false, "lostSome"],
      [-2, false, "lostSome"],
      [-3, false, "lostMany"],
      [-7, false, "lostMany"],
    ];

    for (const [net, leading, grade] of cases) expect(gradeStartReview(net, leading), `${net}`).toBe(grade);
  });

  it("declares exactly the grades the resolver can return", () => {
    const reachable = new Set<string>();

    for (let places = -10; places <= 10; places++) {
      for (const position of [1, 2, 8]) {
        reachable.add(
          resolveStartReviewGrade(settled({ places, position }), {
            position,
            classPosition: position,
            isMultiClass: false,
          }),
        );
      }
    }

    expect([...reachable].sort()).toEqual(Object.keys(START_REVIEW_GRADE_KEYS).sort());
  });

  it("reads the lead in the payload's projection: class leader in a multi-class race, overall otherwise", () => {
    const multiClass = settled({ isMultiClass: true, position: 14, classPosition: 1, previousClassPosition: 1 });

    // No live read, no lead: the grade never speaks "out front" on emit-time data.
    expect(resolveStartReviewGrade(multiClass, null)).toBe("held");
    expect(resolveStartReviewGrade(multiClass, { position: 14, classPosition: 1, isMultiClass: true })).toBe(
      "heldLead",
    );
    expect(
      resolveStartReviewGrade(settled({ position: 1, isMultiClass: false }), {
        position: 1,
        classPosition: 1,
        isMultiClass: false,
      }),
    ).toBe("heldLead");
    expect(resolveStartReviewGrade(settled({ position: 1, isMultiClass: false }), null)).toBe("held");
    expect(resolveStartReviewGrade(settled({ position: 2 }), null)).toBe("held");
  });

  // The number the review speaks is `selectLivePosition(live)`: the live
  // read's own projection. The grade follows the same one, so the two never
  // disagree, whatever projection the payload was emitted in.
  it.each([
    [
      "a single-class payload, a multi-class live read: the class lead",
      settled({ places: 0, previousPosition: 5, position: 5, classPosition: 1, previousClassPosition: 1 }),
      { position: 5, classPosition: 1, isMultiClass: true },
    ],
    [
      "a multi-class payload, a single-class live read: the overall lead",
      settled({
        isMultiClass: true,
        places: 0,
        previousPosition: 1,
        position: 1,
        previousClassPosition: 4,
        classPosition: 4,
      }),
      { position: 1, classPosition: 4, isMultiClass: false },
    ],
  ])("takes the lead from the live read's own projection: %s", (_label, data, liveRead) => {
    expect(resolveStartReviewGrade(data, liveRead)).toBe("heldLead");
    expect(resolveStartReviewGrade(data, null)).toBe("held");
  });
});

describe("the speak-time net (spec decision 7)", () => {
  it("takes the places the driver moved since the event off the payload's net", () => {
    const data = settled({ places: 1, position: 8 });

    expect(startReviewNet(data, { position: 8, classPosition: 8, isMultiClass: false })).toBe(1);
    expect(startReviewNet(data, { position: 10, classPosition: 10, isMultiClass: false })).toBe(-1);
    expect(startReviewNet(data, { position: 4, classPosition: 4, isMultiClass: false })).toBe(5);
  });

  it("compares class positions in a multi-class race, whatever the overall order did", () => {
    const data = settled({ places: 0, isMultiClass: true, position: 20, classPosition: 6 });

    expect(startReviewNet(data, { position: 12, classPosition: 6, isMultiClass: true })).toBe(0);
    expect(startReviewNet(data, { position: 20, classPosition: 8, isMultiClass: true })).toBe(-2);
  });

  it("grades on the payload's net when the multi-class reading flipped between the event and the speak", () => {
    // Counted overall at the event (two gained, overall P9); the live read is
    // now multi-class, class P5. A movement in class does not subtract from a
    // net counted overall, so the start is graded as counted.
    const overall = settled({ places: 2, position: 9, classPosition: 3 });

    expect(startReviewNet(overall, { position: 9, classPosition: 5, isMultiClass: true })).toBe(2);
    expect(startReviewNet(overall, { position: 12, classPosition: 7, isMultiClass: true })).toBe(2);

    // And the other way: counted in class at the event, read overall now.
    const inClass = settled({ places: 0, isMultiClass: true, position: 20, classPosition: 6 });

    expect(startReviewNet(inClass, { position: 24, classPosition: 6, isMultiClass: false })).toBe(0);
  });

  it("keeps the pole line for a pole start only, when the multi-class reading flipped", () => {
    // Held overall from P9 (second in class); first in class by the time it is
    // spoken. The net is the payload's 0, but that is no getaway from pole.
    const fromSecond = settled({
      places: 0,
      previousPosition: 9,
      position: 9,
      previousClassPosition: 2,
      classPosition: 2,
    });

    expect(resolveStartReviewGrade(fromSecond, { position: 9, classPosition: 1, isMultiClass: true })).toBe("held");

    // Fifth overall but from class pole, class P1 now: still the pole line.
    const fromPole = settled({
      places: 0,
      previousPosition: 5,
      position: 5,
      previousClassPosition: 1,
      classPosition: 1,
    });

    expect(resolveStartReviewGrade(fromPole, { position: 5, classPosition: 1, isMultiClass: true })).toBe("heldLead");
  });

  it("still moves the net when both readings are in the same projection", () => {
    // Positive control for the flip above: same payload, live read overall.
    const data = settled({ places: 2, position: 9, classPosition: 3 });

    expect(startReviewNet(data, { position: 11, classPosition: 5, isMultiClass: false })).toBe(0);
  });

  it("falls back on the payload's net when the live read, or the emitted position, is unknown", () => {
    expect(startReviewNet(settled({ places: 3 }), null)).toBe(3);
    expect(startReviewNet(settled({ places: 3 }), { position: 0, classPosition: 0, isMultiClass: false })).toBe(3);
    expect(
      startReviewNet(settled({ places: -2, isMultiClass: true, classPosition: undefined }), {
        position: 3,
        classPosition: 3,
        isMultiClass: true,
      }),
    ).toBe(-2);
  });
});

describe("the race left to fix a poor start in", () => {
  it("counts up to the constant, calls a longer race long and a timed one open, and says nothing with no lap after this one", () => {
    expect(START_REVIEW_COUNTED_LAPS_MAX).toBe(20);
    expect(resolveStartReviewRaceLeft(1)).toBe("counted");
    expect(resolveStartReviewRaceLeft(19)).toBe("counted");
    expect(resolveStartReviewRaceLeft(START_REVIEW_COUNTED_LAPS_MAX)).toBe("counted");
    expect(resolveStartReviewRaceLeft(START_REVIEW_COUNTED_LAPS_MAX + 1)).toBe("long");
    expect(resolveStartReviewRaceLeft(40)).toBe("long");
    expect(resolveStartReviewRaceLeft(null)).toBe("open");
    expect(resolveStartReviewRaceLeft(0)).toBeNull();
    expect(resolveStartReviewRaceLeft(2.5)).toBeNull();
  });

  it("declares exactly the keys the resolver can return", () => {
    const reachable = new Set<string>();

    for (const laps of [null, 0, 1, 7, 20, 21, 60]) {
      const key = resolveStartReviewRaceLeft(laps);

      if (key !== null) reachable.add(key);
    }

    expect([...reachable].sort()).toEqual(Object.keys(START_REVIEW_RACE_LEFT_KEYS).sort());
  });
});

describe("the vocabulary (spec decision 7)", () => {
  it("publishes the two cases, the laps var and the three conditions, each described for a pack author", () => {
    const { vars, conds, cases } = engine.vocabulary();
    const ours = (name: string) => name.startsWith("startReview.");

    expect(vars.filter((v) => ours(v.name)).map((v) => v.name)).toEqual(["startReview.lapsToFix"]);
    expect(
      cases
        .filter((c) => ours(c.name))
        .map((c) => c.name)
        .sort(),
    ).toEqual(["startReview.grade", "startReview.raceLeft"]);
    expect(
      conds
        .filter((c) => ours(c.name))
        .map((c) => c.name)
        .sort(),
    ).toEqual(["startReview.fromPole", "startReview.gained", "startReview.lost"]);

    for (const entry of [...vars, ...cases, ...conds].filter((e) => ours(e.name))) {
      expect(entry.description.length, entry.name).toBeGreaterThan(0);
    }

    expect(vars.find((v) => v.name === "startReview.lapsToFix")?.description).toContain("start-review clip group");
  });

  it("declares as startReview.lapsToFix's draws exactly the laps-to-fix line for every count up to the constant (#1718)", () => {
    const draws = engine.vocabulary().vars.find((v) => v.name === "startReview.lapsToFix")?.draws;

    expect(draws).toEqual(START_REVIEW_LAPS_TO_FIX_DRAWS);
    expect(draws?.map((d) => `${d.group}/${d.base}`)).toEqual(
      Array.from({ length: START_REVIEW_COUNTED_LAPS_MAX }, (_, i) => `start-review/laps-to-fix-${i + 1}`),
    );
  });

  it("decides the three conditions from the fire's own payload, the directions re-read against the live position", () => {
    const captured = new Map<string, (ctx: never) => boolean>();
    const fake = {
      defineVar: vi.fn(),
      defineCase: vi.fn(),
      recordedBases: vi.fn(),
      defineCond: (name: string, predicate: (ctx: never) => boolean) => captured.set(name, predicate),
    };
    let current: LivePosition | null = null;

    const ctxOf = (data: StartSettledData | null) =>
      ({
        event: data === null ? null : { event: "position.startSettled", data, telemetry: null, timestamp: 0 },
        data,
        telemetry: null,
        now: 0,
        vars: {},
      }) as never;

    registerRaceStartVocabulary(
      fake as never,
      () => null,
      () => false,
      () => current,
    );

    const gained = captured.get("startReview.gained")!;
    const lost = captured.get("startReview.lost")!;
    const fromPole = captured.get("startReview.fromPole")!;

    expect(gained(ctxOf(settled({ places: 2, position: 6 })))).toBe(true);
    expect(lost(ctxOf(settled({ places: 2, position: 6 })))).toBe(false);

    // Two places gained at the event, three lost since: a net loss now.
    current = { position: 9, classPosition: 9, isMultiClass: false };
    expect(gained(ctxOf(settled({ places: 2, position: 6 })))).toBe(false);
    expect(lost(ctxOf(settled({ places: 2, position: 6 })))).toBe(true);

    expect(fromPole(ctxOf(settled({ previousPosition: 1 })))).toBe(true);
    expect(fromPole(ctxOf(settled({ previousPosition: 2 })))).toBe(false);
    expect(
      fromPole(ctxOf(settled({ isMultiClass: true, previousPosition: 9, previousClassPosition: 1, classPosition: 1 }))),
    ).toBe(true);

    for (const cond of [gained, lost, fromPole]) expect(cond(ctxOf(null))).toBe(false);
  });
});

describe("the contract (spec decision 7)", () => {
  it("is scheduled as the spec decides: NORMAL, queueable for twenty seconds, dropped when cut, in the race-start family, ended at pit entry", () => {
    const c = buildRaceStartReviewContract({
      getLatestTelemetry: () => null,
      getPlayerInPitLane: () => null,
      getRaceFinishedFired: () => false,
      getUnderFullCourseCaution: () => false,
    });

    expect(c.id).toBe("pit-crew.race-start-review");
    expect(c.when?.event).toBe("position.startSettled");
    expect(c.weight).toBe(WEIGHT.NORMAL);
    expect(c.queueable).toBe(true);
    expect(c.maxQueueWaitMs).toBe(START_REVIEW_MAX_QUEUE_WAIT_MS);
    expect(START_REVIEW_MAX_QUEUE_WAIT_MS).toBe(20_000);
    expect(c.dropWhenCut).toBe(true);
    expect(c.resumable).toBeUndefined();
    expect(c.family).toBe("race-start");
    expect(c.endsOn).toBe(POSITION_READOUT_ENDS_ON);
    expect(c.cooldown).toBeUndefined();
    expect(c.supersedeGroup).toBeUndefined();
    expect(c.channel).toBe(AudioChannel.Voice);
    expect(c.bus).toBe(AudioBus.Voice);
    expect("sequence" in c).toBe(false);
  });

  it("is registered by registerPitCrew with the same end, and its gate reads the registration's pit-lane answer and caution", () => {
    const c = registered();

    expect(c.endsOn).toBe(POSITION_READOUT_ENDS_ON);

    inPitLane = true;
    expect(c.when?.where?.({ event: "position.startSettled", data: settled() } as never)).toBe(false);

    inPitLane = false;
    underCaution = true;
    expect(c.when?.where?.({ event: "position.startSettled", data: settled() } as never)).toBe(false);

    underCaution = false;
    expect(c.when?.where?.({ event: "position.startSettled", data: settled() } as never)).toBe(true);
  });
});

describe("what the driver hears (spec decision 7, the bundled script)", () => {
  it.each([
    [6, 12, 6, "gained-many"],
    [3, 10, 7, "gained-several"],
    [1, 9, 8, "gained-some"],
    [0, 8, 8, "held"],
    [-1, 7, 8, "lost-some"],
    [-4, 6, 10, "lost-many"],
  ])("a net of %i (P%i to P%i) opens with %s, then the live position", (places, from, to, base) => {
    review(settled({ places, previousPosition: from, position: to, lapsAfterThis: 40 }));

    const expected = [`start-review/${base}-01`, "position-intro-worse/currently-01", `position-number/${to}`];

    if (places < 0) expected.push("start-review/plenty-left-01");

    expect(spoken()).toEqual(expected);
  });

  it("a held pole says the driver still leads, with no number", () => {
    review(settled({ places: 0, previousPosition: 1, position: 1 }));

    expect(spoken()).toEqual(["start-review/held-lead-01"]);
  });

  it("re-grades a review that waited for the bus against the position the readout then says", () => {
    engine.acquireFocus(AudioBus.Voice, "spotter", WEIGHT.SAFETY);
    live = { position: 8, classPosition: 8, isMultiClass: false };
    bus.publishEvent("position.startSettled", settled({ places: 1, previousPosition: 9, position: 8 }));
    drain(audio);

    expect(spoken()).toEqual([]);

    // Two places lost while it waited: one gained at the event is one lost now.
    live = { position: 10, classPosition: 10, isMultiClass: false };
    engine.releaseFocus(AudioBus.Voice, "spotter");
    drain(audio);

    expect(spoken()).toEqual([
      "start-review/lost-some-01",
      "position-intro-worse/currently-01",
      "position-number/10",
      "start-review/laps-to-fix-15-01",
    ]);
  });

  it("grades on the projection of the number it speaks, so a class lead reads as the lead and says no number", () => {
    // The payload was emitted single-class, the live read is multi-class and
    // the driver leads the class: the readout would say "P1", so the review
    // says "still out front" rather than a held grade followed by a P1.
    live = { position: 5, classPosition: 1, isMultiClass: true };
    review(settled({ places: 0, previousPosition: 5, position: 5, classPosition: 1, previousClassPosition: 1 }));

    expect(spoken()).toEqual(["start-review/held-lead-01"]);
  });

  it("never grades the lead on emit-time data: pole held at the event with no live read says nothing and stamps nothing", () => {
    live = null;
    bus.publishEvent("position.startSettled", settled({ places: 0, previousPosition: 1, position: 1 }));
    drain(audio);

    expect(spoken()).toEqual([]);
    expect(canAnnouncePosition()).toBe(true);
    expect(resolveStartReviewGrade(settled({ places: 0, previousPosition: 1, position: 1 }), null)).toBe("held");
  });

  it("grades on the payload's net when the live position cannot be read, and then has no number to say", () => {
    live = null;
    bus.publishEvent("position.startSettled", settled({ places: 3, previousPosition: 10, position: 7 }));
    drain(audio);

    // The grade case resolved without the live read; the readout's number
    // is required, so the line is not spoken half.
    expect(spoken()).toEqual([]);

    expect(resolveStartReviewGrade(settled({ places: 3, previousPosition: 10, position: 7 }), null)).toBe(
      "gainedSeveral",
    );
  });

  describe("the poor-start tail", () => {
    it("counts the laps left in a short lap race", () => {
      review(settled({ places: -2, previousPosition: 5, position: 7, lapsAfterThis: 19 }));

      expect(spoken()).toEqual([
        "start-review/lost-some-01",
        "position-intro-worse/currently-01",
        "position-number/7",
        "start-review/laps-to-fix-19-01",
      ]);
    });

    it("says there is plenty of racing left in a long race", () => {
      review(settled({ places: -4, previousPosition: 6, position: 10, lapsAfterThis: 40 }));

      expect(spoken().at(-1)).toBe("start-review/plenty-left-01");
    });

    it("says there is plenty of racing left in a timed race", () => {
      review(settled({ places: -3, previousPosition: 4, position: 7, lapsAfterThis: null }));

      expect(spoken()).toEqual([
        "start-review/lost-many-01",
        "position-intro-worse/currently-01",
        "position-number/7",
        "start-review/plenty-left-01",
      ]);
    });

    it("says nothing after the position in a one-lap race", () => {
      review(settled({ places: -1, previousPosition: 7, position: 8, lapsAfterThis: 0 }));

      expect(spoken()).toEqual(["start-review/lost-some-01", "position-intro-worse/currently-01", "position-number/8"]);
    });

    it("drops only the tail when the voice lacks the count's line", () => {
      engine.setManifest({
        ...manifest,
        clips: manifest.clips.filter((clip) => !clip.includes("/laps-to-fix-19-")),
      });
      review(settled({ places: -2, previousPosition: 5, position: 7, lapsAfterThis: 19 }));

      expect(spoken()).toEqual(["start-review/lost-some-01", "position-intro-worse/currently-01", "position-number/7"]);
    });

    it("is never said on a good start", () => {
      review(settled({ places: 2, previousPosition: 10, position: 8, lapsAfterThis: 5 }));

      expect(spoken().some((clip) => clip.includes("laps-to-fix") || clip.includes("plenty-left"))).toBe(false);
    });
  });
});

describe("refused at fire time (spec decision 7)", () => {
  // A condition that stays set through the drain would be refused by the
  // speak-time gate too, so the test could not tell the `where:` refused. Each
  // case holds the spotter's floor so an admitted review would have to wait,
  // sets the condition at the fire, and clears it before the floor lifts: the
  // gate would then let a queued review play, and nothing heard means the
  // fire itself was refused (the same flow plays the review with nothing set,
  // see "plays a review that waited when nothing changed").
  it.each([
    ["on pit road", () => (inPitLane = true), () => (inPitLane = false)],
    ["out of the car", () => (latestTelemetry = OUT_OF_CAR), () => (latestTelemetry = ON_TRACK)],
    ["under a full-course caution", () => (underCaution = true), () => (underCaution = false)],
    ["after the race finished", () => (raceFinished = true), () => (raceFinished = false)],
  ])("%s: refused rather than queued, so nothing plays once it clears", (_label, set, clear) => {
    engine.acquireFocus(AudioBus.Voice, "spotter", WEIGHT.SAFETY);
    live = { position: 6, classPosition: 6, isMultiClass: false };
    set();
    bus.publishEvent("position.startSettled", settled({ places: 2, position: 6 }));
    drain(audio);

    clear();
    engine.releaseFocus(AudioBus.Voice, "spotter");
    drain(audio);

    expect(spoken()).toEqual([]);
    expect(canAnnouncePosition()).toBe(true);
  });

  it("logs the outcome at info without values, the reason or the numbers at debug", () => {
    mockLogger.info.mockClear();
    mockLogger.debug.mockClear();
    underCaution = true;
    bus.publishEvent("position.startSettled", settled({ places: 2, position: 6 }));

    expect(mockLogger.info).toHaveBeenCalledWith("Start review refused");
    expect(mockLogger.debug).toHaveBeenCalledWith("Refused because a full-course caution is out");

    underCaution = false;
    bus.publishEvent("position.startSettled", settled({ places: 2, position: 6 }));

    expect(mockLogger.info).toHaveBeenCalledWith("Start review due");
    expect(mockLogger.debug).toHaveBeenCalledWith(expect.stringMatching(/^places=2, from P\d+ to P6, lapsAfterThis=/));
  });
});

describe("refused at speak time (spec decision 7)", () => {
  /** Queue a review behind the spotter's floor, change the world, then let it try to play. */
  function waitThen(change: () => void): void {
    engine.acquireFocus(AudioBus.Voice, "spotter", WEIGHT.SAFETY);
    live = { position: 6, classPosition: 6, isMultiClass: false };
    bus.publishEvent("position.startSettled", settled({ places: 2, previousPosition: 8, position: 6 }));
    drain(audio);
    expect(spoken()).toEqual([]);

    change();
    engine.releaseFocus(AudioBus.Voice, "spotter");
    drain(audio);
  }

  it.each([
    ["on pit road", () => (inPitLane = true)],
    ["out of the car", () => (latestTelemetry = OUT_OF_CAR)],
    ["under a full-course caution", () => (underCaution = true)],
    ["after the race finished", () => (raceFinished = true)],
    ["after an admin restart put the session back before the green", () => (latestTelemetry = PRE_GREEN)],
  ])("%s, and records nothing in the position window", (_label, change) => {
    waitThen(change);

    expect(spoken()).toEqual([]);
    expect(canAnnouncePosition()).toBe(true);
  });

  it("plays a review that waited when nothing changed", () => {
    waitThen(() => {});

    expect(spoken()[0]).toBe("start-review/gained-some-01");
  });

  it("is dropped by pit entry while it waits", () => {
    waitThen(() => {
      bus.publishEvent("pitLane.entered", {});
      // The car is back on track when the floor lifts: only the end drops it.
      latestTelemetry = ON_TRACK;
    });

    expect(spoken()).toEqual([]);
  });

  it("is dropped once it has waited longer than its max wait", () => {
    waitThen(() => vi.advanceTimersByTime(START_REVIEW_MAX_QUEUE_WAIT_MS + 1000));

    expect(spoken()).toEqual([]);
  });
});

// A review cut mid-line is dropped, never replayed (`dropWhenCut`, #1681): a
// verdict on the start that was half heard would restart from its first word
// seconds later. The same cut with the flag off replays it, the positive
// control, so the assertion on the registered contract can only pass because
// of the flag.
describe("a cut review is dropped, never replayed (#1681)", () => {
  const INTERRUPTER_ID = "test.interrupter";
  const INTERRUPTER_STEP = "blocker/line-01.mp3";
  const FIRST_WORDS = "start-review/gained-some-01";

  /**
   * Play the review until its first words are on air, cut it with a CRITICAL
   * line that interrupts, and play everything out; the clips heard, in order.
   * `contract` replaces the registered review when a variant is under test.
   */
  function cutMidLine(contract?: ScenarioContract): string[] {
    engine.setManifest({ ...manifest, clips: [...manifest.clips, `voice/${VOICE}/${INTERRUPTER_STEP}`] });

    if (contract) engine.defineContract(contract);

    engine.defineScenario({
      id: INTERRUPTER_ID,
      channel: AudioChannel.Voice,
      bus: AudioBus.Voice,
      base: "voice/{voice}",
      weight: WEIGHT.CRITICAL,
      interrupt: true,
      frame: NO_FRAME,
      sequence: [INTERRUPTER_STEP],
    });

    live = { position: 6, classPosition: 6, isMultiClass: false };
    bus.publishEvent("position.startSettled", settled({ places: 2, previousPosition: 8, position: 6 }));
    audio._triggerChannelEnd(AudioChannel.SFX); // the frame's open tick, then the line's words
    expect(spoken()).toEqual([FIRST_WORDS]);

    engine.fire(INTERRUPTER_ID);
    drain(audio);

    return spoken();
  }

  it("is cut mid-line, dropped at the cut and never heard again", () => {
    expect(cutMidLine()).toEqual([FIRST_WORDS, "blocker/line-01"]);
    expect(mockLogger.debug).toHaveBeenCalledWith(`Scenario "${RACE_START_REVIEW_SCENARIO_ID}" dropped — cut`);
  });

  it("without the flag the same cut replays it from its first word (positive control)", () => {
    const replaying = { ...registered(), dropWhenCut: undefined };
    const heard = cutMidLine(replaying);

    expect(heard.slice(0, 2)).toEqual([FIRST_WORDS, "blocker/line-01"]);
    expect(heard.filter((clip) => clip === FIRST_WORDS)).toHaveLength(2);
  });
});

describe("the shared position window (issue #1861, spec 'How the review shares lap one')", () => {
  it("stamps the window with the number it said, so a readout five seconds later is refused", () => {
    review(settled({ places: 3, previousPosition: 10, position: 7 }));

    expect(spoken()).toContain("position-number/7");
    expect(readPositionReadoutDebugState().lastPositionAnnouncedPosition).toBe(7);

    const stampedAt = readPositionReadoutDebugState().lastPositionAnnouncedAt;

    expect(canAnnouncePosition(stampedAt + 5000)).toBe(false);
  });

  it("is not refused by a readout spoken five seconds before it, and takes the window over", () => {
    expect(tryClaimPositionAnnouncement(Date.now(), 9)).toBe(true);
    vi.advanceTimersByTime(5000);

    review(settled({ places: 1, previousPosition: 9, position: 8 }));

    expect(spoken()[0]).toBe("start-review/gained-some-01");
    expect(readPositionReadoutDebugState().lastPositionAnnouncedPosition).toBe(8);
  });

  it("a held pole stamps 1, so a readout five seconds later is refused", () => {
    review(settled({ places: 0, previousPosition: 1, position: 1 }));

    expect(spoken()).toEqual(["start-review/held-lead-01"]);
    expect(readPositionReadoutDebugState().lastPositionAnnouncedPosition).toBe(1);
    expect(canAnnouncePosition(readPositionReadoutDebugState().lastPositionAnnouncedAt + 5000)).toBe(false);
  });

  it("leaves no stash behind for the next position line", () => {
    review(settled({ places: 0, previousPosition: 1, position: 1 }));

    expect(readPositionReadoutDebugState().pendingPosition).toBeNull();
  });
});

describe("the opt-in (spec decision 10)", () => {
  it("silences the review when it is switched off, and only the review", () => {
    reviewEnabled = false;
    review(settled({ places: 3, previousPosition: 10, position: 7 }));

    expect(spoken()).toEqual([]);
    expect(RACE_START_CALLOUTS.callouts["start-review"].key).toBe("calloutEnabledRaceStartReview");
    // Ships on: the entry declares no default.
    expect("default" in RACE_START_CALLOUTS.callouts["start-review"]).toBe(false);
  });

  it("is silent with the Race Engineer master off", () => {
    masterEnabled = false;
    review(settled({ places: 3, previousPosition: 10, position: 7 }));

    expect(spoken()).toEqual([]);
  });
});

describe("the bundled scripts' start-review entry", () => {
  it.each([
    ["default", defaultScript as CalloutScript],
    ["shawn", shawnScript as CalloutScript],
  ])("%s scripts it with a comment, a Race harness route and the spec's sequence and tail", (_voice, script) => {
    const entry = script.scenarios[RACE_START_REVIEW_SCENARIO_ID];

    expect(entry).toBeDefined();
    expect(entry.comment?.length ?? 0).toBeGreaterThan(0);
    expect(entry.test).toMatch(/^Harness → Scenario Shortcuts → Race → Start review: gained many/);
    expect(entry.sequence).toEqual([
      {
        case: "startReview.grade",
        of: {
          gainedMany: [
            "pool:start-review/gained-many",
            "pool:position-intro-worse/currently",
            "{{positionReadout.number}}",
          ],
          gainedSeveral: [
            "pool:start-review/gained-several",
            "pool:position-intro-worse/currently",
            "{{positionReadout.number}}",
          ],
          gainedSome: [
            "pool:start-review/gained-some",
            "pool:position-intro-worse/currently",
            "{{positionReadout.number}}",
          ],
          held: ["pool:start-review/held", "pool:position-intro-worse/currently", "{{positionReadout.number}}"],
          heldLead: ["pool:start-review/held-lead"],
          lostSome: [
            "pool:start-review/lost-some",
            "pool:position-intro-worse/currently",
            "{{positionReadout.number}}",
            {
              optional: [
                {
                  case: "startReview.raceLeft",
                  of: {
                    counted: ["{{startReview.lapsToFix}}"],
                    long: ["pool:start-review/plenty-left"],
                    open: ["pool:start-review/plenty-left"],
                  },
                },
              ],
            },
          ],
          lostMany: [
            "pool:start-review/lost-many",
            "pool:position-intro-worse/currently",
            "{{positionReadout.number}}",
            {
              optional: [
                {
                  case: "startReview.raceLeft",
                  of: {
                    counted: ["{{startReview.lapsToFix}}"],
                    long: ["pool:start-review/plenty-left"],
                    open: ["pool:start-review/plenty-left"],
                  },
                },
              ],
            },
          ],
        },
      },
    ]);
    // One scenario, so the shared tail is written in both branches, never a fragment (a fragment is shared between scenarios).
    expect(script.fragments?.["start-review-tail"]).toBeUndefined();
  });

  it("names only vocabulary the registration defines, with the declared case keys", () => {
    const refs = familyReferences(REVIEW_SCRIPT);
    const vocabulary = engine.vocabulary();

    expect(refs.vars).toEqual(["positionReadout.number", "startReview.lapsToFix"]);
    expect(refs.includes).toEqual([]);

    for (const v of refs.vars) expect(vocabulary.vars.map((x) => x.name)).toContain(v);

    for (const c of refs.cases) {
      const declared = vocabulary.cases.find((v) => v.name === c.name);

      expect(declared, c.name).toBeDefined();
      expect(Object.keys(declared?.keys ?? {}).sort()).toEqual([...c.keys].sort());
    }
  });

  it("compiles for the fixture voice with nothing skipped", () => {
    const warnings = mockLogger.warn.mock.calls
      .map(([message]) => String(message))
      .filter((message) => message.includes("start-review"));

    expect(warnings).toEqual([]);
  });
});
