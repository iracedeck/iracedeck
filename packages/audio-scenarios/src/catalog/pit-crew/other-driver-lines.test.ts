/**
 * The gap, sector, fastest-lap (issue #2230) and penalty flag lines (#2231)
 * about another driver, heard whole in both bundled voices: the real scripts over the real clips,
 * registered as the plugins do.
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
  OpponentPenaltyFlag,
  type SimEventMap,
  type SimEventName,
} from "@iracedeck/event-bus";
import { classifySession, type LiveGaps } from "@iracedeck/sim-events-iracing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NO_FRAME, WEIGHT } from "../../dsl.js";
import type { AudioAssetsManifest } from "../../interpreter.js";
import { _resetAudioScenarios, getScenarioEngine, initializeAudioScenarios } from "../../interpreter.js";
import { forgetBriefings } from "./briefing.js";
import { _resetGapCalloutCooldown } from "./gaps.js";
import { registerPitCrew } from "./index.js";
import { _resetLimiterCueEngine } from "./limiter-cue-engine.js";
import type { CallDriversBy } from "./other-driver.js";
import { _resetPitExitCueEngine } from "./pit-exit-cue-engine.js";
import { _resetPitSpeedingEngine } from "./pit-speeding-engine.js";
import { _resetRadarEngine } from "./radar-engine.js";
import { _resetSaidAboutCars } from "./said-about-car.js";
import { resetSectorComparison, type SectorComparisonInput } from "./sector-comparison.js";
import { _resetSpotterEngine } from "./spotter-engine.js";

const logger = { trace: vi.fn(), debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
const SCRIPTS = { default: defaultScript, shawn: shawnScript } as unknown as Record<string, CalloutScript>;
const CAR = 3;

let voice: string;
let bus: IEventBus;
let audio: FakeAudio;
let by: CallDriversBy;
let firstName: string | null;
let carNumber: string | null;
let gaps: LiveGaps | null;
let sectors: SectorComparisonInput | null;

function publish<T extends SimEventName>(event: T, data: SimEventMap[T]["data"]): void {
  bus.publish({ event, timestamp: Date.now(), telemetry: {}, data } as never);
}

function flush(): void {
  for (let i = 0; i < 14; i++) {
    audio._triggerChannelEnd(AudioChannel.Voice);
    audio._triggerChannelEnd(AudioChannel.SFX);
    vi.advanceTimersByTime(500);
  }
}

/** The clips heard since the last call, as `<group>/<base>`. */
function heard(): string[] {
  flush();

  const clips = audio._played
    .filter((p) => p.channel === AudioChannel.Voice)
    .map((p) => p.path.replace(/^voice\/[^/]+\//, "").replace(/(-\d\d)?\.mp3$/, ""));

  audio._played.length = 0;

  return clips;
}

function start(voiceId: string): void {
  voice = voiceId;
  _resetEventBus();
  bus = initializeEventBus(logger as never);
  audio = createFakeAudio();
  initializeAudioScenarios(bus, audio, manifestJson as AudioAssetsManifest, logger as never, () => voice);
  registerPitCrew(bus, {
    logger: logger as never,
    getSessionClass: () => classifySession("Race"),
    getGapCooldownMs: () => 0,
    getLiveGaps: () => gaps,
    getRacingClassNeighbors: () => ({ ahead: { carIdx: CAR, trend: null }, behind: null }),
    getSectorComparison: () => sectors,
    getLapCompletedSnapshot: () => null,
    getCallDriversBy: () => by,
    getDriverFirstName: (carIdx) => (carIdx === CAR ? firstName : "Adam"),
    getCarNumber: (carIdx) => (carIdx === CAR ? carNumber : "8"),
    isCalloutEnabled: (key) => !key.startsWith("calloutEnabledLapTime"),
  });
  getScenarioEngine().setScripts(new Map([[voice, SCRIPTS[voice]]]));
}

function trend(side: "ahead" | "behind", direction: "closing" | "opening"): string[] {
  publish("gap.trendChanged", { side, direction, gapSeconds: 2.4, ratePerLap: -0.5, carIdx: CAR });

  return heard();
}

function threshold(side: "ahead" | "behind"): string[] {
  publish("gap.thresholdCrossed", { side, gapSeconds: 0.9, thresholdSeconds: 1, carIdx: CAR });

  return heard();
}

function sector(side: "ahead" | "behind"): string[] {
  const car = (carIdx: number, times: number[], gapSeconds: number | null) => ({
    carIdx,
    carNumber: carIdx === CAR ? carNumber : "1",
    gapSeconds,
    lapsCompleted: 5,
    recentLaps: [2, 3, 4, 5].map((lap) => ({ lap, sectorTimes: times, clean: true })),
  });

  resetSectorComparison();
  sectors = {
    sectorCount: 2,
    classPosition: 2,
    player: car(0, [30, 40], null),
    leader: null,
    ahead: null,
    behind: null,
  };
  sectors = { ...sectors, [side]: car(CAR, side === "ahead" ? [30, 41] : [30, 39], 1) };
  publish("lap.completed", { lap: 5, lapTime: 70, isBest: false, isFirstValid: false, sessionType: "race" } as never);

  return heard();
}

function fastestLap(tookYours: boolean): string[] {
  publish("fastestLap.set", {
    carIdx: CAR,
    isPlayer: false,
    lap: 5,
    lapTime: 83.456,
    ...(carNumber === null ? {} : { carNumber }),
    position: 7,
    playerPosition: 4,
    playerLapsCompleted: 5,
    ...(tookYours ? { previous: { isPlayer: true, lapTime: 84, carIdx: 0 } } : {}),
  } as never);

  return heard();
}

const FLAGS = [
  ["furled", OpponentPenaltyFlag.Furled],
  ["black", OpponentPenaltyFlag.Black],
  ["meatball", OpponentPenaltyFlag.Repair],
  ["disqualify", OpponentPenaltyFlag.Disqualify],
] as const;

function penalty(relation: "ahead" | "behind" | "others", flag: OpponentPenaltyFlag): string[] {
  publish("opponentFlag.flagged", {
    relation,
    ...(relation === "others"
      ? {}
      : { carIdx: CAR, flag, trigger: "raised", position: 5, carNumber: carNumber ?? undefined }),
  } as never);

  return heard();
}

/** The eight penalty lines, in the order of {@link FLAGS}, ahead before behind. */
const penalties = () =>
  FLAGS.flatMap(([, flag]) => (["ahead", "behind"] as const).map((relation) => penalty(relation, flag)));

const PENALTY_TAILS = FLAGS.flatMap(([subject]) => [
  `opponent-flags/${subject}-ahead-tail`,
  `opponent-flags/${subject}-behind-tail`,
]);

const near = (gapSeconds: number | null, carIdx = CAR) => ({ carIdx, gapSeconds, lapDelta: 0, trend: null });

beforeEach(() => {
  vi.useFakeTimers();
  by = "name";
  firstName = "Chris";
  carNumber = "19";
  gaps = { ahead: near(2.4), behind: near(2.4) } as LiveGaps;
  sectors = null;
});

afterEach(() => {
  _resetAudioScenarios();
  _resetRadarEngine();
  _resetSpotterEngine();
  _resetPitSpeedingEngine();
  _resetPitExitCueEngine();
  _resetLimiterCueEngine();
  _resetGapCalloutCooldown();
  _resetSaidAboutCars();
  forgetBriefings();
  resetSectorComparison();
  vi.useRealTimers();
});

const GAP = ["lap-time-second/2", "lap-time-decimal/4"];
const TIME = ["lap-time-clock/1m23", "lap-time-thousandths/456"];

describe("the lines with a name", () => {
  it("the default voice", () => {
    start("default");

    expect(trend("ahead", "closing")).toEqual([
      "names/chris",
      "briefing/is-ahead-catching",
      "gap/readout-intro",
      ...GAP,
    ]);
    expect(trend("ahead", "opening")).toEqual(["names/chris", "briefing/is-pulling-away", "gap/readout-intro", ...GAP]);
    expect(trend("behind", "closing")).toEqual(["names/chris", "briefing/is-catching", "gap/readout-intro", ...GAP]);
    expect(trend("behind", "opening")).toEqual([
      "names/chris",
      "briefing/is-behind-pulling-away",
      "gap/readout-intro",
      ...GAP,
    ]);
    expect(threshold("ahead")).toEqual(["names/chris", "briefing/is-right-in-front"]);
    expect(threshold("behind")).toEqual(["names/chris", "briefing/is-right-behind"]);
    expect(sector("ahead")).toEqual([
      "names/chris",
      "sector-comparison/ahead-slower",
      "sector-comparison-sector/2",
      "sector-comparison/sector-worth",
      "lap-time-second/1",
      "lap-time-decimal/0",
    ]);
    expect(sector("behind")).toEqual([
      "names/chris",
      "sector-comparison/behind-quicker",
      "sector-comparison-sector/2",
      "sector-comparison/sector-worth",
      "lap-time-second/1",
      "lap-time-decimal/0",
    ]);
    expect(fastestLap(false)).toEqual([
      "names/chris",
      "fastest-lap/in",
      "position-number/7",
      "fastest-lap/other",
      ...TIME,
    ]);
    expect(fastestLap(true)).toEqual(["names/chris", "fastest-lap/taken-from-you", ...TIME]);
  });

  it("the short voice", () => {
    start("shawn");

    expect(trend("ahead", "closing")).toEqual(["names/chris", "briefing/is-ahead", ...GAP, "briefing/ahead-closing"]);
    expect(trend("ahead", "opening")).toEqual(["names/chris", "briefing/is-pulling-away", ...GAP]);
    expect(trend("behind", "closing")).toEqual(["names/chris", "briefing/is-catching", ...GAP]);
    expect(trend("behind", "opening")).toEqual([
      "names/chris",
      "briefing/is-behind",
      ...GAP,
      "briefing/behind-opening",
    ]);
    expect(threshold("ahead")).toEqual(["names/chris", "briefing/is-right-ahead"]);
    expect(threshold("behind")).toEqual(["names/chris", "briefing/right-behind-us"]);
    expect(sector("ahead")).toEqual([
      "names/chris",
      "sector-comparison/ahead-slower",
      "sector-comparison-sector/2",
      "lap-time-second/1",
      "lap-time-decimal/0",
    ]);
    expect(sector("behind")).toEqual([
      "names/chris",
      "sector-comparison/behind-quicker",
      "sector-comparison-sector/2",
      "lap-time-second/1",
      "lap-time-decimal/0",
    ]);
    expect(fastestLap(false)).toEqual(["names/chris", "fastest-lap/has-it", ...TIME]);
    expect(fastestLap(true)).toEqual(["names/chris", "fastest-lap/took-yours", ...TIME]);
  });
});

describe.each(["default", "shawn"])("who the lines of voice %s are about", (voiceId) => {
  beforeEach(() => start(voiceId));

  const all = () => [
    trend("ahead", "closing"),
    trend("behind", "opening"),
    threshold("ahead"),
    sector("ahead"),
    sector("behind"),
    fastestLap(false),
    fastestLap(true),
    ...penalties(),
  ];

  it("the penalty flag lines: the name or the number, then the same words", () => {
    expect(penalties()).toEqual(PENALTY_TAILS.map((tail) => ["names/chris", tail]));

    by = "number";
    expect(penalties()).toEqual(PENALTY_TAILS.map((tail) => ["car-number/19", tail]));
    expect(penalty("others", OpponentPenaltyFlag.Black)).toEqual(["opponent-flags/others"]);
  });

  it.each([
    ["sounds the same", "Geoff", "names/jeff"],
    ["is close", "Tomi", "names/tommy"],
    ["has an accent", "André", "names/andre"],
  ])("a name that %s is said by its clip", (_, spelling, clip) => {
    firstName = spelling;

    for (const line of all()) expect(line[0]).toBe(clip);
  });

  it.each([
    ["the voice doesn't record the name", () => (firstName = "Xqz")],
    ["the session has no name", () => (firstName = null)],
    ["the user chose car numbers", () => (by = "number")],
  ])("%s: every line says the car number", (_, given) => {
    given();

    for (const line of all()) {
      expect(line).toContain("car-number/19");
      expect(line.filter((clip) => clip.startsWith("names/"))).toEqual([]);
    }
  });

  it("neither a name nor a number: the gap lines name no car, the others are not said", () => {
    firstName = null;
    carNumber = null;

    expect(trend("ahead", "closing")).toEqual(["gap/ahead-closing", "gap/readout-intro", ...GAP]);
    expect(threshold("behind")).toEqual(["gap/threshold-behind"]);
    expect(sector("ahead")).toEqual([]);
    expect(fastestLap(false)).toEqual([]);
    expect(penalties()).toEqual(PENALTY_TAILS.map(() => []));
  });

  it("follows the setting from one call to the next", () => {
    expect(threshold("ahead")[0]).toBe("names/chris");
    by = "number";
    expect(threshold("ahead")).toContain("car-number/19");
  });

  it("a call that waited is dropped once its car has left that side", () => {
    getScenarioEngine().defineScenario({
      id: "test.blocker",
      channel: AudioChannel.Voice,
      bus: AudioBus.Voice,
      weight: WEIGHT.NORMAL,
      frame: NO_FRAME,
      sequence: [`voice/${voice}/names/adam.mp3`],
    });
    getScenarioEngine().fire("test.blocker");
    publish("gap.thresholdCrossed", { side: "ahead", gapSeconds: 0.9, thresholdSeconds: 1, carIdx: CAR });
    gaps = { ahead: near(0.8, 9), behind: near(0.4, CAR) } as LiveGaps;

    expect(heard()).toEqual(["names/adam"]);
  });
});

describe("a gap that can't be read", () => {
  beforeEach(() => (gaps = null));

  it("is left out in the default voice", () => {
    start("default");

    expect(trend("ahead", "closing")).toEqual(["names/chris", "briefing/is-ahead-catching"]);
  });

  it("sends the short voice to the number where its words need the gap in their middle", () => {
    start("shawn");

    expect(trend("ahead", "closing")).toEqual(["gap/ahead-closing-intro", "car-number/19"]);
    expect(trend("behind", "opening")).toEqual(["gap/behind-opening-intro", "car-number/19"]);
    expect(trend("ahead", "opening")).toEqual(["names/chris", "briefing/is-pulling-away"]);
  });
});

describe("the briefing after a threshold call (issue #2240)", () => {
  const RATINGS = ["driver-rating/license-b", "safety-rating/32", "irating/15"];

  /** What the first briefing on the car says, so long after the threshold call was made. */
  function briefingAfter(ms: number): string[] {
    const at = Date.now();

    threshold("ahead");
    vi.advanceTimersByTime(at + ms - Date.now());
    publish("classNeighbor.offered", {
      side: "ahead",
      carIdx: CAR,
      reason: "lap",
      lapsCompleted: 5,
      driver: { licenseClass: "b", safetyRatingHundredths: 320, irating: 1500 },
      driverFirstName: "Chris",
      approachId: 3,
      gapSeconds: 2.4,
      trend: "closing",
    });

    return heard();
  }

  it.each([
    ["default", 29_000, []],
    ["default", 31_000, GAP],
    ["shawn", 29_000, []],
    ["shawn", 31_000, GAP],
  ])("%s, after %i ms", (voiceId, ms, gap) => {
    start(voiceId);

    const line = briefingAfter(ms);

    expect(line.filter((clip) => clip.startsWith("lap-time-"))).toEqual(gap);
    expect(line.slice(-3)).toEqual(RATINGS);
  });
});

describe("a voice pack scripted for 3.13", () => {
  it("still says the number, and the gap after a threshold call", () => {
    start("default");

    const readout = { optional: ["{{gap.readoutIntro}}", "{{gap.second}}", "{{gap.decimal}}"] };
    const pack = {
      ...SCRIPTS.default,
      scenarios: {
        "pit-crew.gap-trend": {
          sequence: [
            { if: "gap.hasCarNumber", then: ["{{gap.lineIntro}}", "{{gap.carNumber}}"], else: ["{{gap.line}}"] },
            readout,
          ],
        },
        "pit-crew.gap-threshold": {
          sequence: [
            {
              if: "gap.hasCarNumber",
              then: ["{{gap.thresholdIntro}}", "{{gap.carNumber}}"],
              else: ["{{gap.thresholdLine}}"],
            },
            readout,
          ],
        },
      },
    } as unknown as CalloutScript;

    getScenarioEngine().setScripts(new Map([[voice, pack]]));

    expect(trend("ahead", "closing")).toEqual([
      "gap/ahead-closing-intro",
      "car-number/19",
      "gap/readout-intro",
      ...GAP,
    ]);
    expect(threshold("ahead")).toEqual(["gap/threshold-ahead-intro", "car-number/19", "gap/readout-intro", ...GAP]);
  });
});
