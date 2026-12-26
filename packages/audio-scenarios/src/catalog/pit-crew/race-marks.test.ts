/**
 * Race-mark contract tests: the laps to go (issue #1975) and the time to go
 * (issue #1976). A fake bus, a fake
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
import { familyReferences } from "./family-references.test-util.js";
import { registerPitCrew } from "./index.js";
import { _resetLimiterCueEngine } from "./limiter-cue-engine.js";
import { _resetPitExitCueEngine } from "./pit-exit-cue-engine.js";
import { _resetPitSpeedingEngine } from "./pit-speeding-engine.js";
import {
  buildRaceLapsLeftContracts,
  buildRaceTimeLeftContracts,
  RACE_HOURS_CLIP_DRAWS,
  RACE_LAPS_LEFT_CLIP_SOURCES,
  RACE_LAPS_LEFT_SCENARIO_IDS,
  RACE_TIME_LEFT_CLIP_SOURCES,
  RACE_TIME_LEFT_SCENARIO_IDS,
  type RaceLapsLeftCalloutId,
  type RaceTimeLeftCalloutId,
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
const getSessionClass = (): SessionClass | null => classifySession(sessionType);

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
  ],
  ambientLoop: "sfx/IRD-ambient-pit.mp3",
  ticks: { open: "sfx/IRD-tick-open.mp3", close: "sfx/IRD-tick-close.mp3" },
};

/** The bundled script narrowed to this family's entries. */
const LAPS_SCRIPT: CalloutScript = {
  ...SCRIPT,
  scenarios: Object.fromEntries(RACE_LAPS_LEFT_SCENARIO_IDS.map((id) => [id, SCRIPT.scenarios[id]])),
  fragments: {},
};

/** The bundled script narrowed to the time-to-go entries. */
const TIME_SCRIPT: CalloutScript = {
  ...SCRIPT,
  scenarios: Object.fromEntries(RACE_TIME_LEFT_SCENARIO_IDS.map((id) => [id, SCRIPT.scenarios[id]])),
  fragments: {},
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
  for (const c of buildRaceLapsLeftContracts({ getSessionClass, getLatestTelemetry: () => live }))
    engine.defineContract(c);

  engine.setScripts(new Map([[VOICE, LAPS_SCRIPT]]));
}

describe("laps-to-go contracts (issue #1975)", () => {
  beforeEach(defineContracts);

  it("has one contract per mark, all scheduled alike: ordinary weight, waiting its turn, one family and group", () => {
    const contracts = buildRaceLapsLeftContracts({ getSessionClass, getLatestTelemetry: () => live });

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

  it("calls a mark that falls on the race's midpoint too", () => {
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
    registerRaceMarksVocabulary(engine);

    for (const c of buildRaceTimeLeftContracts({ getSessionClass, getLatestTelemetry: () => live })) {
      engine.defineContract(c);
    }

    engine.setScripts(new Map([[VOICE, TIME_SCRIPT]]));
  }

  it("has one contract for the full hours and one per minute mark, scheduled with the laps", () => {
    const deps = { getSessionClass, getLatestTelemetry: () => live };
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

    it("calls a mark on the race's midpoint too", () => {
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
