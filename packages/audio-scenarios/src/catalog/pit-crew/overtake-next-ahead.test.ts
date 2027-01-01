/**
 * Who is next ahead after a pass (issue #2239), heard in both bundled voices:
 * the real scripts over the real clips, registered as the plugins do.
 */
import manifestJson from "@iracedeck/audio-assets/manifest.json" with { type: "json" };
import defaultScript from "@iracedeck/audio-assets/voice/default/callouts.json" with { type: "json" };
import shawnScript from "@iracedeck/audio-assets/voice/shawn/callouts.json" with { type: "json" };
import { AudioBus, AudioChannel } from "@iracedeck/audio-service";
import { createFakeAudio, type FakeAudio } from "@iracedeck/audio-service/testing";
import type { CalloutScript } from "@iracedeck/callout-script";
import {
  _resetEventBus,
  type IEventBus,
  initializeEventBus,
  type SimEventMap,
  type SimEventName,
} from "@iracedeck/event-bus";
import { silentLogger } from "@iracedeck/logger";
import { classifySession } from "@iracedeck/sim-events-iracing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NO_FRAME, WEIGHT } from "../../dsl.js";
import {
  _resetAudioScenarios,
  type AudioAssetsManifest,
  getScenarioEngine,
  initializeAudioScenarios,
} from "../../interpreter.js";
import { _resetBriefings, type RacingClassNeighborsResolver } from "./briefing.js";
import { _resetGapCalloutCooldown, type LiveGapsResolver } from "./gaps.js";
import { registerPitCrew } from "./index.js";
import { _resetLimiterCueEngine } from "./limiter-cue-engine.js";
import type { CallDriversBy } from "./other-driver.js";
import { type OvertakeGate, PERMISSIVE_OVERTAKE_GATE } from "./overtake-gate.js";
import { _resetPitExitCueEngine } from "./pit-exit-cue-engine.js";
import { _resetPitSpeedingEngine } from "./pit-speeding-engine.js";
import { _resetPositionReadoutCooldown, _setReactionRandom } from "./position-readout.js";
import { _resetRadarEngine } from "./radar-engine.js";
import { _resetSaidAboutCars } from "./said-about-car.js";
import { _resetSpotterEngine } from "./spotter-engine.js";

const SCRIPTS = { default: defaultScript, shawn: shawnScript } as unknown as Record<string, CalloutScript>;
/** The word after the name or the number. */
const AHEAD: Record<string, string> = { default: "briefing/who-ahead", shawn: "briefing/number-ahead" };

const SAM = 3;
const TOMMY = 4;
const ZEBULON = 5;
const NAMES: Record<number, string> = { [SAM]: "Sam", [TOMMY]: "Tommy", [ZEBULON]: "Zebulon" };
const RATINGS = ["driver-rating/license-b", "safety-rating/32", "irating/15"];
const NICE_PASS = "position-overtake/nice-pass";
const POSITION = ["position-intro-worse/currently", "position-number/6"];

let bus: IEventBus;
let audio: FakeAudio;
let by: CallDriversBy;
let carNumber: string | null;
let neighbors: ReturnType<RacingClassNeighborsResolver>;
let gaps: ReturnType<LiveGapsResolver>;
let gate: OvertakeGate;
let isCaution: boolean;
let isFinished: boolean;
let isInPitLane: boolean;
let switchedOff: string[];

function publish<T extends SimEventName>(event: T, data: SimEventMap[T]["data"]): void {
  bus.publish({ event, timestamp: Date.now(), telemetry: null, data } as never);
}

/** What was heard since the last call, as `<group>/<base>`, once the radio is quiet. */
function heard(): string[] {
  for (let i = 0; i < 20; i++) {
    audio._triggerChannelEnd(AudioChannel.Voice);
    audio._triggerChannelEnd(AudioChannel.SFX);
    vi.advanceTimersByTime(200);
  }

  const clips = audio._played
    .filter((p) => p.channel === AudioChannel.Voice)
    .map((p) => p.path.replace(/^voice\/[^/]+\//, "").replace(/(-\d\d)?\.mp3$/, ""));

  audio._played.length = 0;

  return clips;
}

function setAhead(carIdx: number, gapSeconds: number | null = 1.5, lapDelta = 0): void {
  neighbors = { ahead: { carIdx, trend: null }, behind: null };
  gaps = { ahead: { carIdx, gapSeconds, lapDelta, trend: null }, behind: null };
}

function publishPass(data: Partial<SimEventMap["overtake.completed"]["data"]> = {}): void {
  publish("overtake.completed", {
    carIdx: 0,
    sustained: 3000,
    position: 6,
    previousPosition: 7,
    isLeader: false,
    ...data,
  });
}

function pass(data: Partial<SimEventMap["overtake.completed"]["data"]> = {}): string[] {
  publishPass(data);

  return heard();
}

function publishBriefing(carIdx: number): void {
  publish("classNeighbor.offered", {
    side: "ahead",
    carIdx,
    reason: "lap",
    lapsCompleted: 5,
    driver: { licenseClass: "b", safetyRatingHundredths: 320, irating: 1500 },
    driverFirstName: NAMES[carIdx],
    approachId: null,
    gapSeconds: 1.5,
    trend: null,
  });
}

function briefing(carIdx: number): string[] {
  publishBriefing(carIdx);

  return heard();
}

/** Occupies the radio, so that what is published next waits for it. */
function blockRadio(weight: number = WEIGHT.NORMAL, interrupt = false): void {
  const id = `test.blocker-${weight}`;

  getScenarioEngine().defineScenario({
    id,
    channel: AudioChannel.Voice,
    bus: AudioBus.Voice,
    weight,
    interrupt,
    frame: NO_FRAME,
    sequence: ["voice/default/names/adam.mp3"],
  });
  getScenarioEngine().fire(id);
}

/** Moves the clock to `ms` after `since`. */
function waitUntil(since: number, ms: number): void {
  vi.advanceTimersByTime(since + ms - Date.now());
}

function start(voice: string): void {
  _resetEventBus();
  bus = initializeEventBus(silentLogger);
  audio = createFakeAudio();
  initializeAudioScenarios(bus, audio, manifestJson as AudioAssetsManifest, silentLogger, () => voice);
  registerPitCrew(bus, {
    logger: silentLogger,
    getSessionClass: () => classifySession("Race"),
    getGapCooldownMs: () => 0,
    getLiveGaps: () => gaps,
    getRacingClassNeighbors: () => neighbors,
    getOvertakeGate: () => gate,
    getUnderFullCourseCaution: () => isCaution,
    getRaceFinishedFired: () => isFinished,
    getPlayerInPitLane: () => isInPitLane,
    getLivePosition: () => ({ position: 6, classPosition: 6, isMultiClass: false }),
    getCallDriversBy: () => by,
    getDriverFirstName: (carIdx) => NAMES[carIdx] ?? null,
    getCarNumber: () => carNumber,
    isCalloutEnabled: (key) => !switchedOff.includes(key),
  });
  getScenarioEngine().setScripts(new Map([[voice, SCRIPTS[voice]]]));
}

beforeEach(() => {
  vi.useFakeTimers();
  by = "name";
  carNumber = "85";
  gate = PERMISSIVE_OVERTAKE_GATE;
  isCaution = false;
  isFinished = false;
  isInPitLane = false;
  // The position after a pass is only of interest where the order is tested.
  switchedOff = ["calloutEnabledOvertakeGained"];
  setAhead(SAM);
});

afterEach(() => {
  _resetAudioScenarios();
  _resetRadarEngine();
  _resetSpotterEngine();
  _resetPitSpeedingEngine();
  _resetPitExitCueEngine();
  _resetLimiterCueEngine();
  _resetGapCalloutCooldown();
  _resetPositionReadoutCooldown();
  _resetSaidAboutCars();
  _resetBriefings();
  vi.useRealTimers();
});

describe.each(["default", "shawn"])("the call after a pass in voice %s", (voice) => {
  const sam = ["names/sam", AHEAD[voice]];
  const numbered = ["car-number/85", AHEAD[voice]];

  beforeEach(() => start(voice));

  it("says who is ahead: the name, else the number, else nothing", () => {
    expect(pass()).toEqual(sam);

    setAhead(ZEBULON);
    expect(pass()).toEqual(numbered);

    setAhead(9);
    carNumber = null;
    expect(pass()).toEqual([]);
  });

  it("says the number when the user chose numbers", () => {
    by = "number";

    expect(pass()).toEqual(numbered);
  });

  it("comes after the reaction and before the position", () => {
    switchedOff = [];
    _setReactionRandom(() => 0);

    const line = pass();

    expect(line[0]).toContain(NICE_PASS);
    expect(line.slice(-4)).toEqual([...sam, ...POSITION]);
  });

  it("comes before the position when there is no reaction", () => {
    switchedOff = [];
    _setReactionRandom(() => 0.99);

    expect(pass()).toEqual([...sam, ...POSITION]);
  });
});

describe("the call after a pass", () => {
  const SAM_AHEAD = ["names/sam", "briefing/who-ahead"];
  const TOMMY_AHEAD = ["names/tommy", "briefing/who-ahead"];

  beforeEach(() => start("default"));

  it("counts as said only when the script says who it is", () => {
    const script = SCRIPTS.default;

    getScenarioEngine().setScripts(
      new Map([
        [
          "default",
          {
            ...script,
            scenarios: {
              ...script.scenarios,
              "pit-crew.overtake-next-ahead": { sequence: ["pool:briefing/who-ahead"] },
            },
          },
        ],
      ]),
    );
    expect(pass()).toEqual(["briefing/who-ahead"]);

    getScenarioEngine().setScripts(new Map([["default", script]]));
    expect(pass()).toEqual(SAM_AHEAD);
    expect(pass()).toEqual([]);
  });

  it("has a switch of its own", () => {
    switchedOff = ["calloutEnabledOvertakeNextAhead"];
    _setReactionRandom(() => 0.99);

    expect(pass()).toEqual(POSITION);
  });

  it.each([
    ["2.9 s ahead", 2.9, 0, SAM_AHEAD],
    ["3 s ahead", 3, 0, []],
    ["3.1 s ahead", 3.1, 0, []],
    ["with no readable gap", null, 0, []],
    ["a lap apart", null, 1, []],
    ["a lap apart with a gap", 1, -1, []],
  ])("a car %s", (_, gapSeconds, lapDelta, line) => {
    setAhead(SAM, gapSeconds, lapDelta);

    expect(pass()).toEqual(line);
  });

  it.each<[string, () => void]>([
    ["nobody is ahead", () => (neighbors = { ahead: null, behind: { carIdx: SAM, trend: null } })],
    ["the field is not racing yet, as on the first lap", () => (neighbors = null)],
    ["nobody can say", () => (neighbors = undefined)],
    ["there are no gaps", () => (gaps = null)],
    ["the gap is to another car", () => (neighbors = { ahead: { carIdx: TOMMY, trend: null }, behind: null })],
    ["a caution is out", () => (isCaution = true)],
    ["the race is over for you", () => (isFinished = true)],
    ["a car is alongside", () => (gate = { ...gate, carsAlongside: true })],
    ["you are off the track", () => (gate = { ...gate, onTrack: false })],
    ["you are crawling", () => (gate = { ...gate, speedKmh: 30 })],
    ["you just had an incident", () => (gate = { ...gate, msSinceIncident: 4000 })],
  ])("is not said when %s", (_, given) => {
    given();

    expect(pass()).toEqual([]);
  });

  it("is not said for a place gained on a retired car", () => {
    expect(pass({ fromRetirement: true })).toEqual([]);
  });

  describe("while it waits for the radio", () => {
    beforeEach(() => {
      blockRadio();
      publishPass();
    });

    it("follows the order: the car that is ahead when it is spoken", () => {
      setAhead(TOMMY);

      expect(heard()).toEqual(["names/adam", ...TOMMY_AHEAD]);
    });

    it.each<[string, () => void]>([
      ["the car ahead pits", () => (neighbors = { ahead: null, behind: null })],
      ["you have an incident", () => (gate = { ...gate, msSinceIncident: 0 })],
      ["a caution comes out", () => (isCaution = true)],
    ])("is dropped when %s", (_, given) => {
      given();

      expect(heard()).toEqual(["names/adam"]);
    });
  });

  it("names the same car again only after two minutes, and another one at once", () => {
    const at = Date.now();

    expect(pass()).toEqual(SAM_AHEAD);

    setAhead(TOMMY);
    expect(pass()).toEqual(TOMMY_AHEAD);

    setAhead(SAM);
    waitUntil(at, 119_000);
    expect(pass()).toEqual([]);
    waitUntil(at, 125_000);
    expect(pass()).toEqual(SAM_AHEAD);
  });

  it("a cut line is not finished later, and doesn't count as said", () => {
    publishPass();
    audio._triggerChannelEnd(AudioChannel.SFX);
    expect(audio._played.at(-1)?.path).toContain("names/sam");
    blockRadio(WEIGHT.CRITICAL, true);

    expect(heard().slice(-1)).toEqual(["names/adam"]);
    expect(pass()).toEqual(SAM_AHEAD);
  });

  describe("after another line about the car ahead", () => {
    const trend = (side: "ahead" | "behind"): void =>
      publish("gap.trendChanged", { side, direction: "closing", gapSeconds: 1.5, ratePerLap: -0.5, carIdx: SAM });

    it.each<[string, () => void]>([
      ["a briefing", () => publishBriefing(SAM)],
      ["a gap call", () => trend("ahead")],
      [
        "a threshold call",
        () => publish("gap.thresholdCrossed", { side: "ahead", gapSeconds: 0.9, thresholdSeconds: 1, carIdx: SAM }),
      ],
      [
        "a gap call by number",
        () => {
          by = "number";
          trend("ahead");
        },
      ],
    ])("is silent when %s named it", (_, line) => {
      line();
      expect(heard()).not.toEqual([]);

      expect(pass()).toEqual([]);
    });

    it("is said when a gap call or a briefing said only the car ahead", () => {
      const names = { ...NAMES };

      delete NAMES[SAM];
      carNumber = null;
      trend("ahead");
      expect(heard()).toContain("gap/ahead-closing");
      expect(briefing(SAM)).not.toContain("names/sam");
      Object.assign(NAMES, names);

      expect(pass()).toEqual(SAM_AHEAD);
    });

    it("is said when the car was named while it was behind", () => {
      gaps = { ahead: null, behind: { carIdx: SAM, gapSeconds: 1.5, lapDelta: 0, trend: null } };
      trend("behind");
      expect(heard()).toContain("names/sam");
      setAhead(SAM);

      expect(pass()).toEqual(SAM_AHEAD);
    });
  });

  describe("what follows it", () => {
    it("the briefing on the car waits thirty seconds, and then gives its ratings", () => {
      const at = Date.now();

      expect(pass()).toEqual(SAM_AHEAD);
      waitUntil(at, 29_000);
      expect(briefing(SAM)).toEqual([]);
      waitUntil(at, 35_000);
      expect(briefing(SAM)).toEqual(expect.arrayContaining(["names/sam", ...RATINGS]));
    });

    it("a briefing already waiting for the radio waits too", () => {
      blockRadio();
      publishPass();
      publishBriefing(SAM);

      expect(heard()).toEqual(["names/adam", ...SAM_AHEAD]);
    });

    it("a briefing cut before it waits too, and comes back whole at a later offer", () => {
      const name = NAMES[SAM];

      NAMES[SAM] = "Zebulon";
      publishBriefing(SAM);
      audio._triggerChannelEnd(AudioChannel.SFX);
      blockRadio(WEIGHT.CRITICAL, true);
      publishPass();
      audio._played.length = 0;

      const at = Date.now();

      expect(heard()).toEqual(["car-number/85", "briefing/who-ahead"]);
      waitUntil(at, 40_000);
      expect(briefing(SAM)).toEqual(expect.arrayContaining(RATINGS));
      NAMES[SAM] = name;
    });

    it("a briefing on another car ahead doesn't wait", () => {
      pass();
      setAhead(TOMMY);

      expect(briefing(TOMMY)).toContain("names/tommy");
    });

    it("the gap calls don't wait", () => {
      pass();
      publish("gap.thresholdCrossed", { side: "ahead", gapSeconds: 0.9, thresholdSeconds: 1, carIdx: SAM });
      expect(heard()).toEqual(["names/sam", "briefing/is-right-in-front"]);

      publish("gap.trendChanged", {
        side: "ahead",
        direction: "closing",
        gapSeconds: 1.5,
        ratePerLap: -0.5,
        carIdx: SAM,
      });
      expect(heard()).toContain("briefing/is-ahead-catching");
    });
  });
});
