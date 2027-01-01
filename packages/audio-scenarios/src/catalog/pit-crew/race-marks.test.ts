/**
 * Race-mark contract tests: the laps to go (issue #1975), the time to go
 * (issue #1976) and halfway (issue #1977). A fake bus, a fake
 * audio service and the bundled voice's REAL `callouts.json` narrowed to this
 * family, so every fire runs the compile and expansion production does.
 */
import manifestJson from "@iracedeck/audio-assets/manifest.json" with { type: "json" };
import defaultScript from "@iracedeck/audio-assets/voice/default/callouts.json" with { type: "json" };
import { AudioBus, AudioChannel } from "@iracedeck/audio-service";
import { createFakeAudio, type FakeAudio } from "@iracedeck/audio-service/testing";
import { type CalloutScript } from "@iracedeck/callout-script";
import {
  calloutDefault,
  calloutKey,
  RACE_HALFWAY_CALLOUTS,
  RACE_LAPS_LEFT_CALLOUTS,
  RACE_TIME_LEFT_CALLOUTS,
} from "@iracedeck/callout-settings";
import type { IEventBus, SessionClass, SimEventMap, SimEventName, SimEventOf } from "@iracedeck/event-bus";
import {
  RACE_LAPS_REMAINING_MARKS,
  RACE_TIME_REMAINING_MARKS,
  type RaceLapsRemainingMark,
  type RaceTimeRemainingMark,
} from "@iracedeck/event-bus";
import { SessionState, type TelemetryData, TrkLoc } from "@iracedeck/iracing-sdk";
import { classifySession } from "@iracedeck/sim-events-iracing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { WEIGHT } from "../../dsl.js";
import type { AudioAssetsManifest, IScenarioEngine } from "../../interpreter.js";
import { _resetAudioScenarios, initializeAudioScenarios, poolMemberPattern } from "../../interpreter.js";
import { familyGate } from "./callout-gate.test-util.js";
import { familyReferences, frameFragments } from "./family-references.test-util.js";
import { registerPitCrew } from "./index.js";
import { _resetLimiterCueEngine } from "./limiter-cue-engine.js";
import { _resetPitExitCueEngine } from "./pit-exit-cue-engine.js";
import { _resetPitSpeedingEngine } from "./pit-speeding-engine.js";
import {
  buildRaceHalfwayContract,
  buildRaceLapsLeftContracts,
  buildRaceTimeLeftContracts,
  HALFWAY_ABOUT_AMOUNTS,
  HALFWAY_EXACT_LAPS_MAX,
  halfwayAmountBase,
  RACE_HALFWAY_CLIP_DRAWS,
  RACE_HALFWAY_CLIP_SOURCE,
  RACE_HALFWAY_SCENARIO_ID,
  RACE_HOURS_CLIP_DRAWS,
  RACE_LAPS_LEFT_CLIP_SOURCES,
  RACE_LAPS_LEFT_SCENARIO_IDS,
  RACE_MARK_MAX_QUEUE_WAIT_MS,
  RACE_TIME_LEFT_CLIP_SOURCES,
  RACE_TIME_LEFT_SCENARIO_IDS,
  type RaceLapsLeftCalloutId,
  type RaceTimeLeftCalloutId,
  readRaceMarksDebugState,
  registerRaceMarksVocabulary,
} from "./race-marks.js";
import { _resetRadarEngine } from "./radar-engine.js";
import { _resetSpotterEngine } from "./spotter-engine.js";

/** The player live in the car, mid-race. */
const RACING = {
  IsOnTrack: true,
  IsReplayPlaying: false,
  SessionState: SessionState.Racing,
  PlayerTrackSurface: TrkLoc.OnTrack,
};

let telemetry: Record<string, unknown> = RACING;
let sessionType = "Race";
/** The reading the speak-time gate asks; `null` as with no sim. */
let live: TelemetryData | null = null;
/** Whether the halfway call speaks for a mark on the midpoint. */
let halfwayCalled = false;
const getSessionClass = (): SessionClass | null => classifySession(sessionType);
const deps = { getSessionClass, getLatestTelemetry: () => live, isHalfwayCalled: () => halfwayCalled };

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
  publishEvent: <T extends SimEventName>(name: T, data: SimEventMap[T]["data"]) => void;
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
      const set = handlers.get(event.event as SimEventName);

      if (!set) return;

      for (const handler of Array.from(set)) handler(event);
    },
    publishEvent<T extends SimEventName>(name: T, data: SimEventMap[T]["data"]) {
      this.publish({
        event: name,
        timestamp: Date.now(),
        telemetry: telemetry as never,
        data: data as never,
      } as SimEventOf<SimEventName>);
    },
  };
}

const VOICE = "luca";
const MANIFEST = manifestJson as AudioAssetsManifest;
const SCRIPT = defaultScript as CalloutScript;

const clip = (count: number): string => `voice/${VOICE}/race-marks/laps-${count}-01.mp3`;

const OPENING = `voice/${VOICE}/race-marks/halfway-01.mp3`;
const amountClip = (base: string): string => `voice/${VOICE}/race-halfway/${base}-01.mp3`;

const timeClip = (minutes: number): string =>
  minutes % 60 === 0
    ? `voice/${VOICE}/race-hours/hours-${minutes / 60}-01.mp3`
    : `voice/${VOICE}/race-marks/minutes-${minutes}-01.mp3`;

const manifest: AudioAssetsManifest = {
  clips: [
    "sfx/IRD-tick-open.mp3",
    "sfx/IRD-tick-close.mp3",
    "sfx/IRD-ambient-pit.mp3",
    `voice/${VOICE}/test/chatter-01.mp3`,
    ...RACE_LAPS_REMAINING_MARKS.map(clip),
    ...RACE_TIME_REMAINING_MARKS.map(timeClip),
    OPENING,
    ...RACE_HALFWAY_CLIP_DRAWS.map(({ base }) => amountClip(base)),
  ],
  ambientLoop: "sfx/IRD-ambient-pit.mp3",
  ticks: { open: "sfx/IRD-tick-open.mp3", close: "sfx/IRD-tick-close.mp3" },
};

/** The bundled script narrowed to this family's entries. */
const LAPS_SCRIPT: CalloutScript = {
  ...SCRIPT,
  scenarios: Object.fromEntries(RACE_LAPS_LEFT_SCENARIO_IDS.map((id) => [id, SCRIPT.scenarios[id]])),
  fragments: frameFragments(SCRIPT),
};

/** The bundled script narrowed to the time-to-go entries. */
const TIME_SCRIPT: CalloutScript = {
  ...SCRIPT,
  scenarios: Object.fromEntries(RACE_TIME_LEFT_SCENARIO_IDS.map((id) => [id, SCRIPT.scenarios[id]])),
  fragments: frameFragments(SCRIPT),
};

/** The bundled script narrowed to every race-distance entry. */
const ALL_SCRIPT: CalloutScript = {
  ...SCRIPT,
  scenarios: {
    ...LAPS_SCRIPT.scenarios,
    ...TIME_SCRIPT.scenarios,
    [RACE_HALFWAY_SCENARIO_ID]: SCRIPT.scenarios[RACE_HALFWAY_SCENARIO_ID],
  },
  fragments: frameFragments(TIME_SCRIPT),
};

function flush(audio: FakeAudio, iterations = 30): void {
  for (let i = 0; i < iterations; i++) {
    audio._triggerChannelEnd(AudioChannel.Voice);
    audio._triggerChannelEnd(AudioChannel.SFX);
  }
}

let bus: ReturnType<typeof createMockBus>;
let audio: FakeAudio;
let engine: IScenarioEngine;

beforeEach(() => {
  telemetry = RACING;
  sessionType = "Race";
  live = null;
  halfwayCalled = false;
  bus = createMockBus();
  audio = createFakeAudio();
  engine = initializeAudioScenarios(bus, audio, manifest, mockLogger as never, () => VOICE);
});

afterEach(() => {
  _resetAudioScenarios();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

function voiceClipsPlayed(): string[] {
  return audio._played.filter((p) => p.channel === AudioChannel.Voice).map((p) => p.path);
}

function reach(count: RaceLapsRemainingMark, atHalfway = false): void {
  bus.publishEvent("race.lapsRemaining.crossed", { count, atHalfway });
}

/** The contracts and the script, without the opt-ins `registerPitCrew` adds. */
function defineContracts(): void {
  for (const c of buildRaceLapsLeftContracts(deps)) engine.defineContract(c);

  engine.setScripts(new Map([[VOICE, LAPS_SCRIPT]]));
}

describe("laps-to-go contracts (issue #1975)", () => {
  beforeEach(defineContracts);

  it("has one contract per mark, all scheduled alike: ordinary weight, waiting its turn, one family and group", () => {
    const contracts = buildRaceLapsLeftContracts(deps);

    expect(contracts.map((c) => c.id)).toEqual(RACE_LAPS_REMAINING_MARKS.map((n) => `pit-crew.race-laps-left-${n}`));

    for (const c of contracts) {
      expect(c).toMatchObject({
        channel: AudioChannel.Voice,
        bus: AudioBus.Voice,
        base: "voice/{voice}",
        weight: WEIGHT.NORMAL,
        queueable: true,
        dropWhenCut: true,
        family: "race-marks",
        supersedeGroup: "race-marks",
      });
      expect(c.interrupt).toBeUndefined();
    }
  });

  it.each(RACE_LAPS_REMAINING_MARKS)("says %i laps to go and nothing else", (count) => {
    reach(count);
    flush(audio);

    expect(voiceClipsPlayed()).toEqual([clip(count)]);
    expect(mockLogger.warn).not.toHaveBeenCalled();
  });

  it("leaves a mark on the race's midpoint to the halfway call, and still says the others", () => {
    halfwayCalled = true;
    reach(10, true);
    flush(audio);
    expect(voiceClipsPlayed()).toEqual([]);

    reach(5);
    flush(audio);
    expect(voiceClipsPlayed()).toEqual([clip(5)]);
  });

  it("calls a mark on the race's midpoint when the halfway call is not made", () => {
    reach(10, true);
    flush(audio);

    expect(voiceClipsPlayed()).toEqual([clip(10)]);
  });

  it.each(["Practice", "Lone Qualify"])("stays quiet in %s", (type) => {
    sessionType = type;
    reach(10);
    flush(audio);

    expect(audio._played).toEqual([]);
  });

  it.each([
    ["the driver is out of the car", { ...RACING, IsOnTrack: false }],
    ["a replay is on screen", { ...RACING, IsReplayPlaying: true }],
    ["the race is over", { ...RACING, SessionState: SessionState.Checkered }],
  ])("stays quiet while %s", (_label, state) => {
    telemetry = state;
    reach(10);
    flush(audio);

    expect(audio._played).toEqual([]);
  });

  it("replaces a mark still playing with a newer one", () => {
    reach(3);
    reach(2);
    flush(audio);

    expect(voiceClipsPlayed().at(-1)).toBe(clip(2));
    expect(voiceClipsPlayed()).not.toContain(clip(3));
  });

  /** A line above the marks holds the radio, as the spotter does with a car alongside. */
  function holdTheRadio(): void {
    engine.defineScenario({
      id: "test.chatter",
      channel: AudioChannel.Voice,
      bus: AudioBus.Voice,
      base: "voice/{voice}",
      weight: WEIGHT.SAFETY,
      sequence: [{ clip: "test/chatter-01.mp3" }],
    });
    engine.fire("test.chatter");
  }

  it.each([
    ["says a mark that waited 29 s", 29_000, [clip(10)]],
    ["drops a mark that waited 31 s", 31_000, []],
  ])("%s", (_label, waited, said) => {
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
    live = { SessionLapsRemainEx: 10 } as TelemetryData;
    holdTheRadio();
    reach(10);
    now.mockReturnValue(1_000_000 + waited);
    flush(audio);

    expect(voiceClipsPlayed().slice(1)).toEqual(said);
  });

  it("does not repeat a mark an interrupt cut, since the count is not asked again", () => {
    engine.defineScenario({
      id: "test.alongside",
      channel: AudioChannel.Voice,
      bus: AudioBus.Voice,
      base: "voice/{voice}",
      weight: WEIGHT.PROXIMITY,
      interrupt: true,
      sequence: [{ clip: "test/chatter-01.mp3" }],
    });
    reach(10);
    audio._triggerChannelEnd(AudioChannel.SFX); // the open tick; the mark itself is now playing
    expect(voiceClipsPlayed()).toEqual([clip(10)]);

    engine.fire("test.alongside");
    flush(audio);

    expect(voiceClipsPlayed()).toEqual([clip(10), `voice/${VOICE}/test/chatter-01.mp3`]);
  });

  it("drops a waiting mark once the lap count has moved on", () => {
    holdTheRadio();
    reach(3);
    live = { SessionLapsRemainEx: 2 } as TelemetryData;
    flush(audio);

    expect(voiceClipsPlayed()).toEqual([`voice/${VOICE}/test/chatter-01.mp3`]);
  });

  it("waits for a heavier line, and only the newest waiting mark is said", () => {
    holdTheRadio();
    reach(3);
    reach(2);
    flush(audio);

    expect(voiceClipsPlayed()).toEqual([`voice/${VOICE}/test/chatter-01.mp3`, clip(2)]);
  });
});

describe("laps-to-go opt-ins", () => {
  let enabled: (id: RaceLapsLeftCalloutId) => boolean;

  beforeEach(() => {
    registerPitCrew(bus, {
      logger: mockLogger as never,
      getSessionClass,
      getStandingStart: () => false,
      getLatestTelemetry: () => null,
      isCalloutEnabled: familyGate(RACE_LAPS_LEFT_CALLOUTS, (id) => enabled(id)),
    });
    engine.setScripts(new Map([[VOICE, LAPS_SCRIPT]]));
  });

  afterEach(() => {
    _resetRadarEngine();
    _resetSpotterEngine();
    _resetPitSpeedingEngine();
    _resetPitExitCueEngine();
    _resetLimiterCueEngine();
  });

  it("says each mark only while its own switch is on, read live", () => {
    enabled = (id) => id !== "laps-left-5";
    reach(5);
    flush(audio);
    expect(voiceClipsPlayed()).toEqual([]);

    reach(3);
    flush(audio);
    expect(voiceClipsPlayed()).toEqual([clip(3)]);

    enabled = () => true;
    reach(5);
    flush(audio);
    expect(voiceClipsPlayed()).toEqual([clip(3), clip(5)]);
  });

  it("ships with ten and five on, and nothing else", () => {
    const on = RACE_LAPS_REMAINING_MARKS.filter((count) =>
      calloutDefault(calloutKey(RACE_LAPS_LEFT_CALLOUTS, `laps-left-${count}`)),
    );

    expect(on).toEqual([10, 5]);
  });
});

describe("the bundled script's laps-to-go entries", () => {
  it("addresses exactly the published clip sources, with nothing but a direct pool step", () => {
    const refs = familyReferences(LAPS_SCRIPT);
    const sources = RACE_LAPS_REMAINING_MARKS.map((count) => `race-marks/laps-${count}`).sort();

    expect(RACE_LAPS_LEFT_CLIP_SOURCES.map(({ group, base }) => `${group}/${base}`).sort()).toEqual(sources);
    expect([...refs.pools].sort()).toEqual(sources);
    expect([refs.vars, refs.conds, refs.cases, refs.frames, refs.includes]).toEqual([[], [], [], [], []]);
  });

  it.each(["default", "shawn"])("has a clip for every mark in the %s voice", (voice) => {
    for (const { group, base } of RACE_LAPS_LEFT_CLIP_SOURCES) {
      const pattern = poolMemberPattern(group, base);

      expect(
        MANIFEST.clips.some((path) => pattern.exec(path)?.[1] === voice),
        `no voice/${voice}/${group}/${base}(-NN).mp3 in manifest.json`,
      ).toBe(true);
    }
  });
});

describe("time-to-go contracts (issue #1976)", () => {
  function reachTime(minutes: RaceTimeRemainingMark, atHalfway = false): void {
    bus.publishEvent("race.timeRemaining.crossed", { minutes, atHalfway });
  }

  const clock = (seconds: number): TelemetryData => ({ SessionTimeRemain: seconds }) as TelemetryData;

  function defineTimeContracts(): void {
    registerRaceMarksVocabulary(engine, () => live);

    for (const c of buildRaceTimeLeftContracts(deps)) {
      engine.defineContract(c);
    }

    engine.setScripts(new Map([[VOICE, TIME_SCRIPT]]));
  }

  it("has one contract for the full hours and one per minute mark, scheduled with the laps", () => {
    const [lapMark] = buildRaceLapsLeftContracts(deps);
    const contracts = buildRaceTimeLeftContracts(deps);

    expect(contracts.map((c) => c.id)).toEqual([
      "pit-crew.race-time-left-hourly",
      ...[50, 40, 30, 20, 15, 10, 5].map((n) => `pit-crew.race-time-left-${n}`),
    ]);

    for (const { family, supersedeGroup, weight, queueable, dropWhenCut, maxQueueWaitMs } of contracts) {
      expect(lapMark).toMatchObject({ family, supersedeGroup, weight, queueable, dropWhenCut, maxQueueWaitMs });
    }
  });

  describe("spoken", () => {
    beforeEach(defineTimeContracts);

    it.each(RACE_TIME_REMAINING_MARKS)("says the %i-minute mark's own line and nothing else", (minutes) => {
      live = clock(minutes * 60 - 1);
      reachTime(minutes);
      flush(audio);

      expect(voiceClipsPlayed()).toEqual([timeClip(minutes)]);
      expect(mockLogger.warn).not.toHaveBeenCalled();
    });

    it("leaves a mark on the race's midpoint to the halfway call", () => {
      halfwayCalled = true;
      reachTime(30, true);
      flush(audio);
      expect(voiceClipsPlayed()).toEqual([]);

      reachTime(20);
      flush(audio);
      expect(voiceClipsPlayed()).toEqual([timeClip(20)]);
    });

    it("calls a mark on the race's midpoint when the halfway call is not made", () => {
      reachTime(30, true);
      flush(audio);

      expect(voiceClipsPlayed()).toEqual([timeClip(30)]);
    });

    it("stays quiet outside a race and out of the car", () => {
      sessionType = "Practice";
      reachTime(30);
      sessionType = "Race";
      telemetry = { ...RACING, IsOnTrack: false };
      reachTime(60);
      flush(audio);

      expect(audio._played).toEqual([]);
    });

    it.each([
      ["is said on the mark", 1800, true],
      ["is said 29 s past it", 1771, true],
      ["is dropped 30 s past it", 1770, false],
      ["is dropped when time was added", 2400, false],
      ["is said when the clock can't be read", null, true],
    ])("%s", (_label, seconds, said) => {
      live = seconds === null ? null : clock(seconds);
      reachTime(30);
      flush(audio);

      expect(voiceClipsPlayed()).toEqual(said ? [timeClip(30)] : []);
    });
  });

  it("switches every full hour with one setting and each minute mark with its own", () => {
    let off: RaceTimeLeftCalloutId = "time-left-hourly";

    registerPitCrew(bus, {
      logger: mockLogger as never,
      getSessionClass,
      getStandingStart: () => false,
      getLatestTelemetry: () => null,
      isCalloutEnabled: familyGate(RACE_TIME_LEFT_CALLOUTS, (id) => id !== off),
    });
    engine.setScripts(new Map([[VOICE, TIME_SCRIPT]]));

    for (const minutes of [180, 60, 30] as const) {
      reachTime(minutes);
      flush(audio);
    }

    expect(voiceClipsPlayed()).toEqual([timeClip(30)]);

    off = "time-left-30";
    reachTime(60);
    flush(audio);
    reachTime(30);
    flush(audio);

    expect(voiceClipsPlayed()).toEqual([timeClip(30), timeClip(60)]);

    _resetRadarEngine();
    _resetSpotterEngine();
    _resetPitSpeedingEngine();
    _resetPitExitCueEngine();
    _resetLimiterCueEngine();
  });

  it("ships with every hour, 30, 10 and 5 minutes on", () => {
    const ids = Object.keys(RACE_TIME_LEFT_CALLOUTS.callouts) as RaceTimeLeftCalloutId[];

    expect(ids.filter((id) => calloutDefault(calloutKey(RACE_TIME_LEFT_CALLOUTS, id)))).toEqual([
      "time-left-hourly",
      "time-left-30",
      "time-left-10",
      "time-left-5",
    ]);
  });

  it("scripts the minute marks' published clips, and the hours through their var", () => {
    const refs = familyReferences(TIME_SCRIPT);

    expect([...refs.pools].sort()).toEqual(
      RACE_TIME_LEFT_CLIP_SOURCES.map(({ group, base }) => `${group}/${base}`).sort(),
    );
    expect(refs.vars).toEqual(["raceMarks.hoursToGo"]);
    expect(RACE_HOURS_CLIP_DRAWS.map(({ base }) => base)).toEqual(
      Array.from({ length: 23 }, (_, i) => `hours-${23 - i}`),
    );
  });

  it.each(["default", "shawn"])("has a clip for every time mark in the %s voice", (voice) => {
    for (const { group, base } of [...RACE_TIME_LEFT_CLIP_SOURCES, ...RACE_HOURS_CLIP_DRAWS]) {
      const pattern = poolMemberPattern(group, base);

      expect(
        MANIFEST.clips.some((path) => pattern.exec(path)?.[1] === voice),
        `no voice/${voice}/${group}/${base}(-NN).mp3 in manifest.json`,
      ).toBe(true);
    }
  });
});

describe("halfway contract (issue #1977)", () => {
  type Halfway = SimEventMap["race.halfway.crossed"]["data"];

  const halfway = (unit: Halfway["unit"], remaining: number): void =>
    bus.publishEvent("race.halfway.crossed", { unit, remaining });

  const lapsLeft = (laps: number): TelemetryData => ({ SessionLapsRemainEx: laps }) as TelemetryData;
  const timeLeft = (seconds: number): TelemetryData => ({ SessionTimeRemain: seconds }) as TelemetryData;

  it("waits its turn like a mark, but in a family of its own, longer, and back after a cut", () => {
    const [lapMark] = buildRaceLapsLeftContracts(deps);
    const contract = buildRaceHalfwayContract(deps);

    expect(contract).toMatchObject({
      id: RACE_HALFWAY_SCENARIO_ID,
      weight: lapMark.weight,
      queueable: true,
      dropWhenCut: false,
      family: "race-halfway",
      supersedeGroup: "race-halfway",
    });
    // A time mark left to this call comes up to 30 s after it.
    expect(contract.maxQueueWaitMs).toBe(RACE_MARK_MAX_QUEUE_WAIT_MS + 30_000);
  });

  describe("spoken", () => {
    beforeEach(() => {
      registerRaceMarksVocabulary(engine, () => live);
      engine.defineContract(buildRaceHalfwayContract(deps));
      engine.setScripts(
        new Map([
          [
            VOICE,
            {
              ...ALL_SCRIPT,
              scenarios: { [RACE_HALFWAY_SCENARIO_ID]: ALL_SCRIPT.scenarios[RACE_HALFWAY_SCENARIO_ID] },
            },
          ],
        ]),
      );
    });

    it.each([
      ["laps", 15, "laps-15"],
      ["minutes", 15, "about-minutes-15"],
      ["minutes", 720, "about-minutes-720"],
    ] as const)("says halfway, then what is left: %s, %i", (unit, remaining, base) => {
      halfway(unit, remaining);
      flush(audio);

      expect(voiceClipsPlayed()).toEqual([OPENING, amountClip(base)]);
    });

    it("is said again after an interrupt cut it, since a mark may have been left to it", () => {
      engine.defineScenario({
        id: "test.alongside",
        channel: AudioChannel.Voice,
        bus: AudioBus.Voice,
        base: "voice/{voice}",
        weight: WEIGHT.PROXIMITY,
        interrupt: true,
        sequence: [{ clip: "test/chatter-01.mp3" }],
      });
      live = lapsLeft(15);
      halfway("laps", 15);
      audio._triggerChannelEnd(AudioChannel.SFX); // the open tick; the opening line is now playing
      engine.fire("test.alongside");
      live = lapsLeft(14);
      flush(audio);

      expect(voiceClipsPlayed()).toEqual([
        OPENING,
        `voice/${VOICE}/test/chatter-01.mp3`,
        OPENING,
        amountClip("laps-14"),
      ]);
    });

    it("says the laps left as it is spoken, not as it was published", () => {
      live = lapsLeft(14);
      halfway("laps", 15);
      flush(audio);

      expect(voiceClipsPlayed()).toEqual([OPENING, amountClip("laps-14")]);
    });

    it("says the time left as it is spoken after a cut, though time was added meanwhile", () => {
      engine.defineScenario({
        id: "test.alongside",
        channel: AudioChannel.Voice,
        bus: AudioBus.Voice,
        base: "voice/{voice}",
        weight: WEIGHT.PROXIMITY,
        interrupt: true,
        sequence: [{ clip: "test/chatter-01.mp3" }],
      });
      live = timeLeft(900);
      halfway("minutes", 15);
      audio._triggerChannelEnd(AudioChannel.SFX);
      engine.fire("test.alongside");
      live = timeLeft(1500);
      flush(audio);

      expect(voiceClipsPlayed().at(-1)).toBe(amountClip("about-minutes-25"));
    });

    it("says the opening line alone when there is no line for the amount", () => {
      halfway("minutes", 3);
      flush(audio);

      expect(voiceClipsPlayed()).toEqual([OPENING]);
      expect(mockLogger.warn).not.toHaveBeenCalled();
    });

    it("stays quiet outside a race and out of the car", () => {
      sessionType = "Practice";
      halfway("laps", 15);
      sessionType = "Race";
      telemetry = { ...RACING, IsOnTrack: false };
      halfway("laps", 15);
      flush(audio);

      expect(audio._played).toEqual([]);
    });

    it.each([
      ["is said a lap later in a longer race", "laps", 15, lapsLeft(14), true],
      ["is dropped a lap later in a short race", "laps", 5, lapsLeft(4), false],
      ["is dropped when laps were added", "laps", 15, lapsLeft(25), false],
      ["is said half a minute later", "minutes", 15, timeLeft(870), true],
      ["is dropped when time was added", "minutes", 15, timeLeft(1500), false],
      ["is dropped when time was taken off", "minutes", 15, timeLeft(300), false],
      ["is said when what is left can't be read", "minutes", 15, null, true],
    ] as const)("%s", (_label, unit, remaining, reading, said) => {
      live = reading;
      halfway(unit, remaining);
      flush(audio);

      expect(voiceClipsPlayed()).toHaveLength(said ? 2 : 0);
    });
  });

  describe("with a mark on the same number, through registerPitCrew", () => {
    let halfwayOn: boolean;

    function register(on: boolean, script: CalloutScript): void {
      halfwayOn = on;
      registerPitCrew(bus, {
        logger: mockLogger as never,
        getSessionClass,
        getStandingStart: () => false,
        getLatestTelemetry: () => null,
        isCalloutEnabled: familyGate(RACE_HALFWAY_CALLOUTS, () => halfwayOn),
      });
      engine.setScripts(new Map([[VOICE, script]]));
    }

    /** The order the translator publishes the two in; `between` is what happens before the mark follows. */
    function reachMidpoint(between: () => void = () => undefined): void {
      halfway("minutes", 30);
      between();
      bus.publishEvent("race.timeRemaining.crossed", { minutes: 30, atHalfway: true });
      flush(audio);
    }

    afterEach(() => {
      _resetRadarEngine();
      _resetSpotterEngine();
      _resetPitSpeedingEngine();
      _resetPitExitCueEngine();
      _resetLimiterCueEngine();
    });

    it("plays only the halfway line while its switch is on, which it ships as", () => {
      expect(calloutDefault(calloutKey(RACE_HALFWAY_CALLOUTS, "race-halfway"))).toBe(true);

      register(true, ALL_SCRIPT);
      reachMidpoint();

      expect(voiceClipsPlayed()).toEqual([OPENING, amountClip("about-minutes-30")]);
    });

    it("is not replaced by the mark a lap later", () => {
      register(true, ALL_SCRIPT);
      halfway("laps", 11);
      reach(10);
      flush(audio);

      expect(voiceClipsPlayed()).toEqual([OPENING, amountClip("laps-11"), clip(10)]);
    });

    it("plays only the mark while its switch is off", () => {
      register(false, ALL_SCRIPT);
      reachMidpoint();

      expect(voiceClipsPlayed()).toEqual([timeClip(30)]);
    });

    it("plays the mark when the halfway call was off, though switched on before the mark", () => {
      register(false, ALL_SCRIPT);
      reachMidpoint(() => {
        halfwayOn = true;
      });

      expect(voiceClipsPlayed()).toEqual([timeClip(30)]);
    });

    it("plays only the halfway line when it was called, though switched off before the mark", () => {
      register(true, ALL_SCRIPT);
      reachMidpoint(() => {
        halfwayOn = false;
      });

      expect(voiceClipsPlayed()).toEqual([OPENING, amountClip("about-minutes-30")]);
    });

    it("plays the mark when the driver was out of the car at halfway and is back for the mark", () => {
      register(true, ALL_SCRIPT);
      telemetry = { ...RACING, IsOnTrack: false };
      reachMidpoint(() => {
        telemetry = RACING;
      });

      expect(voiceClipsPlayed()).toEqual([timeClip(30)]);
    });

    it("goes by the latest halfway event, not one from an earlier race", () => {
      register(true, ALL_SCRIPT);
      reachMidpoint();
      expect(readRaceMarksDebugState()).toEqual({ halfwayCalled: true });
      halfwayOn = false;
      reachMidpoint();

      expect(voiceClipsPlayed()).toEqual([OPENING, amountClip("about-minutes-30"), timeClip(30)]);
      expect(readRaceMarksDebugState()).toEqual({ halfwayCalled: false });
    });

    it("plays the mark for a voice that skips the halfway call", () => {
      register(true, {
        ...ALL_SCRIPT,
        scenarios: {
          ...ALL_SCRIPT.scenarios,
          [RACE_HALFWAY_SCENARIO_ID]: { skip: true, comment: "Not in this voice." },
        },
      });
      reachMidpoint();

      expect(voiceClipsPlayed()).toEqual([timeClip(30)]);
    });
  });

  it.each([
    ["laps", 2, "laps-2"],
    ["laps", 1, null],
    ["laps", 30, "laps-30"],
    ["laps", 31, "about-laps-30"],
    ["laps", 32, "about-laps-30"],
    ["laps", 33, "about-laps-35"],
    ["laps", 55, "about-laps-50"],
    ["laps", 220, "about-laps-200"],
    ["laps", 240, null],
    ["laps", 440, "about-laps-400"],
    ["laps", 450, null],
    ["minutes", 4, null],
    ["minutes", 5, "about-minutes-5"],
    ["minutes", 58, "about-minutes-60"],
    ["minutes", 105, "about-minutes-105"],
    ["minutes", 135, null],
    ["minutes", 719, "about-minutes-720"],
  ] as const)("picks the nearest recorded amount: %s, %i", (unit, remaining, base) => {
    expect(halfwayAmountBase({ unit, remaining })).toBe(base);
  });

  it("has a line for the very number of every mark that can fall on the middle of a race", () => {
    const longestHalf = 12 * 60;

    for (const count of RACE_LAPS_REMAINING_MARKS) {
      expect(halfwayAmountBase({ unit: "laps", remaining: count })).toBe(
        count > HALFWAY_EXACT_LAPS_MAX ? `about-laps-${count}` : `laps-${count}`,
      );
    }

    for (const minutes of RACE_TIME_REMAINING_MARKS.filter((mark) => mark <= longestHalf)) {
      expect(halfwayAmountBase({ unit: "minutes", remaining: minutes })).toBe(`about-minutes-${minutes}`);
    }
  });

  it("lists its amounts in ascending order, which the nearest pick's tie rests on", () => {
    for (const amounts of Object.values(HALFWAY_ABOUT_AMOUNTS)) {
      expect(amounts).toEqual([...amounts].sort((a, b) => a - b));
    }
  });

  it.each(["default", "shawn"])("has a clip for the opening line and every amount in the %s voice", (voice) => {
    const missing = [RACE_HALFWAY_CLIP_SOURCE, ...RACE_HALFWAY_CLIP_DRAWS].filter(({ group, base }) => {
      const pattern = poolMemberPattern(group, base);

      return !MANIFEST.clips.some((path) => pattern.exec(path)?.[1] === voice);
    });

    expect(missing).toEqual([]);
  });
});
