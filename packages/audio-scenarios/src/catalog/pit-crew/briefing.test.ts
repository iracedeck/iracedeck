/**
 * The briefing on the class neighbors (issue #1117): when a line is due, what it
 * tells, and the bundled script heard through the real engine.
 */
import defaultScript from "@iracedeck/audio-assets/voice/default/callouts.json" with { type: "json" };
import terseScript from "@iracedeck/audio-assets/voice/shawn/callouts.json" with { type: "json" };
import { AudioChannel } from "@iracedeck/audio-service";
import { createFakeAudio, type FakeAudio } from "@iracedeck/audio-service/testing";
import type { CalloutScript } from "@iracedeck/callout-script";
import {
  _resetEventBus,
  type ClassNeighborOffered,
  type DriverRating,
  type GapSide,
  type IEventBus,
  initializeEventBus,
} from "@iracedeck/event-bus";
import { silentLogger } from "@iracedeck/logger";
import type { GapTrendDirection } from "@iracedeck/race-model";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { WEIGHT } from "../../dsl.js";
import { _resetAudioScenarios, type AudioAssetsManifest, initializeAudioScenarios } from "../../interpreter.js";
import {
  _resetBriefings,
  BRIEFING_CLIP_SOURCES,
  BRIEFING_COOLDOWN_MS,
  BRIEFING_DRAWS,
  BRIEFING_MAX_QUEUE_WAIT_MS,
  BRIEFING_SCENARIO_IDS,
  BRIEFING_WEIGHT,
  type BriefingDeps,
  buildBriefingContracts,
  type CallDriversBy,
  firstNameSlug,
  forgetBriefings,
  type RacingClassNeighborsResolver,
  readBriefingDebugState,
  registerBriefingVocabulary,
  resolveBriefingLaps,
} from "./briefing.js";
import type { LiveGapsResolver } from "./gaps.js";
import { PERMISSIVE_OVERTAKE_GATE } from "./overtake-gate.js";
import { _resetSaidAboutCars, lastSaid, recordSaid } from "./said-about-car.js";

const VOICE = "luca";
const TERSE_VOICE = "terse";

const voiceClips = (voice: string): string[] => [
  ...[...BRIEFING_CLIP_SOURCES, ...BRIEFING_DRAWS].map(
    ({ group, base }) => `voice/${voice}/${group}/${base}${group === "irating" ? "" : "-01"}.mp3`,
  ),
  ...Array.from({ length: 60 }, (_, i) => `voice/${voice}/lap-time-second/${i}.mp3`),
  ...Array.from({ length: 10 }, (_, i) => `voice/${voice}/lap-time-decimal/${i}.mp3`),
  `voice/${voice}/names/andre.mp3`,
  `voice/${voice}/names/tommy.mp3`,
  `voice/${voice}/car-number/85.mp3`,
  `voice/${voice}/car-number/09.mp3`,
];

const manifest: AudioAssetsManifest = {
  clips: [
    ...voiceClips(VOICE),
    ...voiceClips(TERSE_VOICE),
    ...Array.from({ length: 10 }, (_, i) => `voice/${TERSE_VOICE}/lap-time-thousandths/${i}00.mp3`),
    "sfx/IRD-tick-open.mp3",
    "sfx/IRD-tick-close.mp3",
    "sfx/IRD-ambient-pit.mp3",
    "test/blocker.mp3",
    "test/spotter.mp3",
    "test/lap-time.mp3",
  ],
  ambientLoop: "sfx/IRD-ambient-pit.mp3",
  ticks: { open: "sfx/IRD-tick-open.mp3", close: "sfx/IRD-tick-close.mp3" },
};

/** The two briefing entries of a bundled script, with the fragments they include. */
function briefingScript(bundled: CalloutScript): CalloutScript {
  return {
    ...bundled,
    scenarios: Object.fromEntries(BRIEFING_SCENARIO_IDS.map((id) => [id, bundled.scenarios[id]])),
    fragments: Object.fromEntries(Object.entries(bundled.fragments ?? {}).filter(([id]) => id.startsWith("briefing-"))),
  };
}

const rating = (overrides: Partial<DriverRating> = {}): DriverRating => ({
  licenseClass: "b",
  safetyRatingHundredths: 320,
  irating: 1500,
  ...overrides,
});

const offer = (overrides: Partial<ClassNeighborOffered> = {}): ClassNeighborOffered => ({
  side: "ahead",
  carIdx: 7,
  reason: "lap",
  lapsCompleted: 5,
  driver: rating(),
  driverFirstName: "Zebulon",
  approachId: 3,
  gapSeconds: 2.4,
  trend: "closing",
  ...overrides,
});

const FIGURE = ["lap-time-second/2", "lap-time-decimal/4"];
/** The gap after a sentence that says which way it moves, and after a bare "Car ahead,". */
const GAP = ["briefing/the-gap-is", ...FIGURE];
const GAP_ALONE = ["briefing/gap-is", ...FIGURE];
const CATCHING = "briefing/catching-car-ahead";
const RATINGS = ["driver-rating/license-b", "safety-rating/32", "irating/15"];

/** A line about a named driver as it is said with car numbers chosen. */
const byNumber = (named: string[]): string[] => ["car-number/85", ...named.slice(1)];

describe("resolveBriefingLaps", () => {
  it.each([
    [3, 3],
    ["5", 5],
    [0, 1],
    [99, 20],
    ["", 3],
    ["junk", 3],
    [undefined, 3],
    [Number.NaN, 3],
  ])("reads %j as %i", (raw, laps) => {
    expect(resolveBriefingLaps(raw)).toBe(laps);
  });
});

describe("firstNameSlug", () => {
  it.each([
    ["André", "andre"],
    ["ADAM", "adam"],
    ["Jørgen", "jorgen"],
    ["Łukasz", "lukasz"],
    ["ĐORĐE", "dorde"],
    ["Weiß", "weiss"],
    ["Bjærke", "bjaerke"],
    ["Jean-Luc", null],
    ["", null],
    [null, null],
  ])("files %j as %j", (name, slug) => {
    expect(firstNameSlug(name)).toBe(slug);
  });
});

describe("the briefing lines", () => {
  let audio: FakeAudio;
  let bus: IEventBus;
  let gaps: ReturnType<LiveGapsResolver>;
  let racing: ReturnType<RacingClassNeighborsResolver>;
  let gate: ReturnType<BriefingDeps["getOvertakeGate"]>;
  let isUnderCaution: boolean;
  let isRaceFinished: boolean;
  let isRace: boolean;
  let laps: number;
  let callDriversBy: CallDriversBy;
  let carNumber: string | null;
  let voice: string;
  let fire: (id: string) => void;
  let dropClip: (name: string) => void;

  /** Everything spoken since the last call, as `group/clip`, once the voice has finished. */
  function heard(): string[] {
    for (let i = 0; i < 30; i++) {
      vi.advanceTimersByTime(150);
      audio._triggerChannelEnd(AudioChannel.Voice);
      audio._triggerChannelEnd(AudioChannel.SFX);
    }

    const said = audio._played.filter((p) => p.channel === AudioChannel.Voice).map((p) => p.path);

    audio._played.length = 0;

    return said.map((path) => path.replace(`voice/${voice}/`, "").replace(/(-01)?\.mp3$/, ""));
  }

  function publish(data: ClassNeighborOffered): void {
    bus.publish({ event: "classNeighbor.offered", timestamp: 0, telemetry: null, data });
  }

  function say(data: ClassNeighborOffered): string[] {
    publish(data);

    return heard();
  }

  const wait = (ms: number): unknown => vi.advanceTimersByTime(ms);

  beforeEach(() => {
    vi.useFakeTimers();
    gaps = null;
    racing = undefined;
    gate = PERMISSIVE_OVERTAKE_GATE;
    isUnderCaution = false;
    isRaceFinished = false;
    isRace = true;
    laps = 3;
    callDriversBy = "name";
    carNumber = "85";
    voice = VOICE;
    audio = createFakeAudio();
    bus = initializeEventBus(silentLogger);

    const engine = initializeAudioScenarios(bus, audio, manifest, silentLogger, () => voice);
    const deps: BriefingDeps = {
      getRacingClassNeighbors: () => racing,
      getLiveGaps: () => gaps,
      getSessionClass: () => ({ category: isRace ? "race" : "practice", soloQualifying: false, testing: false }),
      getRaceFinishedFired: () => isRaceFinished,
      getUnderFullCourseCaution: () => isUnderCaution,
      getOvertakeGate: () => gate,
      getBriefingLaps: () => laps,
      getCallDriversBy: () => callDriversBy,
      getCarNumber: () => carNumber,
      getGapAlertThresholdSeconds: () => 1,
    };

    registerBriefingVocabulary(engine, deps);

    const contracts = buildBriefingContracts(deps);

    for (const contract of contracts) engine.defineContract(contract);

    const other = { channel: AudioChannel.Voice, bus: contracts[0].bus, base: "", frame: null };

    engine.defineScenario({ ...other, id: "test.blocker", sequence: [{ clip: "test/blocker.mp3" }] } as never);
    engine.defineScenario({
      ...other,
      id: "test.lapTime",
      weight: WEIGHT.CHATTER,
      queueable: true,
      sequence: [{ clip: "test/lap-time.mp3" }],
    } as never);
    engine.defineScenario({
      ...other,
      id: "test.spotter",
      weight: 120,
      interrupt: true,
      sequence: [{ clip: "test/spotter.mp3" }],
    } as never);
    engine.setScripts(
      new Map([
        [VOICE, briefingScript(defaultScript as CalloutScript)],
        [TERSE_VOICE, briefingScript(terseScript as CalloutScript)],
      ]),
    );
    fire = (id) => engine.fire(id);
    dropClip = (name) =>
      engine.setManifest({ ...manifest, clips: manifest.clips.filter((clip) => !clip.includes(name)) });
  });

  afterEach(() => {
    vi.useRealTimers();
    _resetAudioScenarios();
    _resetEventBus();
    _resetBriefings();
    _resetSaidAboutCars();
  });

  describe("what a line tells", () => {
    it("gives the gap, the trend and the ratings the first time, and only the gap and trend later", () => {
      expect(say(offer())).toEqual([CATCHING, ...GAP, ...RATINGS]);

      wait(60_000);

      expect(say(offer({ lapsCompleted: 8 }))).toEqual([CATCHING, ...GAP]);
    });

    it("speaks a later line that holds nothing but the gap", () => {
      say(offer());
      wait(60_000);

      expect(say(offer({ lapsCompleted: 8, trend: "steady" }))).toEqual(["driver-rating/car-ahead", ...GAP_ALONE]);
    });

    it("words the car behind and its trend for that side", () => {
      expect(say(offer({ side: "behind", trend: "opening" })).filter((c) => !RATINGS.includes(c))).toEqual([
        "briefing/pulling-away-from-car-behind",
        ...GAP,
      ]);
    });

    it("gives the ratings again for a new driver in the same car", () => {
      say(offer());
      wait(60_000);

      expect(say(offer({ lapsCompleted: 8, driver: rating({ licenseClass: "a", irating: 2000 }) }))).toEqual(
        expect.arrayContaining(["driver-rating/license-a", "irating/20"]),
      );
    });

    it("leaves out ratings another line has given, and records its own for the others", () => {
      const other = { event: "closingCar.entered", timestamp: 0, telemetry: null, data: {} } as never;

      recordSaid(
        other,
        7,
        { license: { licenseClass: "b", safetyRatingHundredths: 320, approachId: 3 }, irating: 1500 },
        Date.now(),
      );

      expect(say(offer())).toEqual([CATCHING, ...GAP]);
      expect(say(offer({ side: "behind", carIdx: 8 }))).toEqual(expect.arrayContaining(RATINGS));
      expect(lastSaid(8, "irating")?.value).toBe(1500);
      expect(lastSaid(8, "license")?.value).toEqual({ licenseClass: "b", safetyRatingHundredths: 320, approachId: 3 });
      expect(lastSaid(8, "gap")?.value).toBeCloseTo(2.4);
    });

    it("says only the gap of a car with no ratings, and nothing at all of one with no gap either", () => {
      expect(say(offer({ driver: null, trend: null }))).toEqual(["driver-rating/car-ahead", ...GAP_ALONE]);
      expect(say(offer({ side: "behind", carIdx: 8, driver: null, gapSeconds: null }))).toEqual([]);
      expect(readBriefingDebugState().behind).toBeNull();
    });

    // The lines as Niklas approved them (2026-12-29): with a name, and without.
    it.each<[GapSide, GapTrendDirection | null, string[], string[]]>([
      ["ahead", "closing", ["names/andre", "briefing/is-ahead-catching", ...GAP], [CATCHING, ...GAP]],
      [
        "ahead",
        "opening",
        ["names/andre", "briefing/is-pulling-away", ...GAP],
        ["briefing/car-ahead-pulling-away", ...GAP],
      ],
      [
        "ahead",
        "steady",
        ["names/andre", "briefing/is-ahead", ...GAP],
        ["driver-rating/car-ahead", ...GAP_ALONE],
      ],
      [
        "behind",
        "closing",
        ["names/andre", "briefing/is-catching", ...GAP],
        ["briefing/car-behind-catching", ...GAP],
      ],
      [
        "behind",
        "opening",
        ["names/andre", "briefing/is-behind-pulling-away", ...GAP],
        ["briefing/pulling-away-from-car-behind", ...GAP],
      ],
      ["behind", null, ["names/andre", "briefing/is-behind", ...GAP], ["driver-rating/car-behind", ...GAP_ALONE]],
    ])("words the car %s, %s", (side, trend, named, generic) => {
      expect(say(offer({ side, trend, driver: null, driverFirstName: "André" }))).toEqual(named);
      wait(60_000);
      expect(say(offer({ side, trend, driver: null, carIdx: 9 }))).toEqual(generic);
      wait(60_000);
      callDriversBy = "number";
      expect(say(offer({ side, trend, driver: null, carIdx: 10, driverFirstName: "André" }))).toEqual(byNumber(named));
    });

    it.each<[GapSide, GapTrendDirection | null, string[], string[]]>([
      [
        "ahead",
        "closing",
        ["names/andre", "briefing/is-ahead", ...FIGURE, "briefing/ahead-closing"],
        ["briefing/number-ahead", "briefing/ahead-closing"],
      ],
      [
        "ahead",
        "opening",
        ["names/andre", "briefing/is-pulling-away", ...FIGURE],
        ["briefing/number-ahead", "briefing/ahead-opening"],
      ],
      ["ahead", null, ["names/andre", "briefing/is-ahead", ...FIGURE], ["briefing/number-ahead"]],
      [
        "behind",
        "closing",
        ["names/andre", "briefing/is-catching", ...FIGURE],
        ["briefing/number-behind", "briefing/behind-closing"],
      ],
      [
        "behind",
        "opening",
        ["names/andre", "briefing/is-behind", ...FIGURE, "briefing/behind-opening"],
        ["briefing/number-behind", "briefing/behind-opening"],
      ],
      ["behind", "steady", ["names/andre", "briefing/is-behind", ...FIGURE], ["briefing/number-behind"]],
    ])("words the car %s, %s, in the terse voice", (side, trend, named, generic) => {
      voice = TERSE_VOICE;

      expect(say(offer({ side, trend, driver: null, driverFirstName: "André" }))).toEqual(named);
      wait(60_000);
      expect(say(offer({ side, trend, driver: null, carIdx: 9 }))).toEqual([
        "lap-time-second/2",
        "lap-time-thousandths/400",
        ...generic,
      ]);
      wait(60_000);
      callDriversBy = "number";
      expect(say(offer({ side, trend, driver: null, carIdx: 10, driverFirstName: "André" }))).toEqual(byNumber(named));
    });

    it("tells a new car close by without the gap or its direction, in both voices", () => {
      const close = { reason: "new", gapSeconds: 0.9 } as const;

      expect(say(offer({ ...close, driverFirstName: "André" }))).toEqual([
        "names/andre",
        "briefing/is-ahead",
        ...RATINGS,
      ]);
      voice = TERSE_VOICE;
      expect(say(offer({ ...close, side: "behind", carIdx: 8 }))).toEqual(["driver-rating/car-behind", ...RATINGS]);
    });

    it("calls a driver by a close name the voice records (#2178)", () => {
      expect(say(offer({ driverFirstName: "Tomi" }))[0]).toBe("names/tommy");
    });

    it("spells a car number as the session does, leading zero included (#2248)", () => {
      callDriversBy = "number";
      carNumber = "09";

      expect(say(offer())[0]).toBe("car-number/09");
    });

    it.each([null, "", "123"])("speaks of the car when its number is %j: unreadable, or not recorded", (number) => {
      callDriversBy = "number";
      carNumber = number;

      expect(say(offer({ driverFirstName: "André" }))[0]).toBe(CATCHING);
    });

    it("does not say the number for a name the voice has not recorded", () => {
      expect(say(offer({ driverFirstName: "Zebulon" }))[0]).toBe(CATCHING);
    });

    it("leaves the gap to a new car out within the gap alert threshold, and gives it above", () => {
      expect(say(offer({ reason: "new", gapSeconds: 0.9 }))).toEqual(["driver-rating/car-ahead", ...RATINGS]);
      expect(say(offer({ side: "behind", carIdx: 8, reason: "new", gapSeconds: 2.4 }))).toEqual(
        expect.arrayContaining(GAP),
      );
    });

    it("gives the gap within the threshold on a lap", () => {
      expect(say(offer({ gapSeconds: 0.9 }))).toEqual(
        expect.arrayContaining(["briefing/the-gap-is", "lap-time-second/0"]),
      );
    });

    it("reads the gap as the line is spoken", () => {
      gaps = { ahead: { carIdx: 7, gapSeconds: 3.4, lapDelta: 0, trend: null }, behind: null } as never;

      expect(say(offer())).toEqual(expect.arrayContaining(["lap-time-second/3"]));
    });

    it("does not repeat a gap another line has just told", () => {
      recordSaid({ event: "gap.trendChanged" } as never, 7, { gap: 2.5 }, Date.now());

      expect(say(offer())).toEqual(["driver-rating/car-ahead", ...RATINGS]);
    });

    it("does not count a rating the voice has no clip for as told", () => {
      dropClip("irating/15.mp3");

      expect(say(offer())).not.toContain("irating/15");
      expect(lastSaid(7, "irating")).toBeNull();
    });
  });

  it.each([
    ["license", "safety-rating/32"],
    ["safety-rating", "driver-rating/license-b"],
  ])("does not repeat the one rating of a voice without the %s clips", (missing, only) => {
    dropClip(missing === "license" ? "license-" : "safety-rating/");
    expect(say(offer())).toContain(only);
    wait(60_000);
    expect(say(offer({ lapsCompleted: 8 }))).not.toContain(only);
  });

  describe("when a line is due", () => {
    it("comes back about the same car after the laps set, not before", () => {
      say(offer());
      wait(600_000);

      expect(say(offer({ lapsCompleted: 6 }))).toEqual([]);
      expect(say(offer({ lapsCompleted: 7 }))).toEqual([]);
      expect(say(offer({ lapsCompleted: 8 }))).not.toEqual([]);

      laps = 1;
      wait(60_000);
      expect(say(offer({ lapsCompleted: 9 }))).not.toEqual([]);
    });

    it("keeps thirty seconds between two cars on one side, and then picks the second up", () => {
      say(offer());

      expect(say(offer({ carIdx: 9, reason: "new" }))).toEqual([]);

      wait(BRIEFING_COOLDOWN_MS);
      expect(say(offer({ carIdx: 9, reason: "new" }))).not.toEqual([]);
    });

    it("counts the laps per car, so two cars trading the place are not briefed at every swap", () => {
      say(offer());
      wait(60_000);
      expect(say(offer({ carIdx: 9, lapsCompleted: 6 }))).not.toEqual([]);
      wait(60_000);
      expect(say(offer({ reason: "new", lapsCompleted: 7 }))).toEqual([]);
      expect(say(offer({ reason: "new", lapsCompleted: 8 }))).not.toEqual([]);
    });

    it("doesn't wait for the laps when the car has a new driver", () => {
      say(offer());
      wait(60_000);

      expect(say(offer({ lapsCompleted: 6 }))).toEqual([]);
      expect(say(offer({ lapsCompleted: 6, driver: null }))).toEqual([]);
      expect(say(offer({ lapsCompleted: 6, driver: rating({ irating: 2000 }) }))).toContain("irating/20");
    });

    it("makes up for a line an incident or a slow corner held back at the next offer", () => {
      gate = { ...PERMISSIVE_OVERTAKE_GATE, msSinceIncident: 6000 };
      expect(say(offer({ reason: "new" }))).toEqual([]);
      gate = { ...PERMISSIVE_OVERTAKE_GATE, speedKmh: 45 };
      expect(say(offer({ reason: "new" }))).toEqual([]);
      gate = PERMISSIVE_OVERTAKE_GATE;
      expect(say(offer({ reason: "new" }))).not.toEqual([]);
    });

    it("keeps the two sides apart", () => {
      expect(say(offer())[0]).toBe(CATCHING);
      expect(say(offer({ side: "behind", carIdx: 8 }))[0]).toBe("briefing/car-behind-catching");
    });

    it("starts over in a new race, whose lap count is lower", () => {
      say(offer({ lapsCompleted: 20 }));
      wait(60_000);

      expect(say(offer({ lapsCompleted: 1 }))).not.toEqual([]);
    });

    it("starts over when the cars are forgotten", () => {
      say(offer());
      wait(60_000);
      forgetBriefings();

      expect(say(offer())).not.toEqual([]);
    });

    it.each<[string, () => void]>([
      ["outside a race", () => (isRace = false)],
      ["after the finish", () => (isRaceFinished = true)],
      ["under a caution", () => (isUnderCaution = true)],
      ["off the road", () => (gate = { ...PERMISSIVE_OVERTAKE_GATE, onTrack: false })],
    ])("says nothing %s", (_name, arrange) => {
      arrange();

      expect(say(offer())).toEqual([]);
    });
  });

  describe("behind another line", () => {
    it("waits for the radio, and is dropped once the car is no longer the neighbor or not racing", () => {
      fire("test.blocker");
      publish(offer());
      expect(heard()).toEqual(expect.arrayContaining(["test/blocker", CATCHING]));

      fire("test.blocker");
      publish(offer({ side: "behind", carIdx: 8 }));
      racing = { ahead: null, behind: { carIdx: 9, trend: null } };
      expect(heard()).toEqual(["test/blocker"]);

      fire("test.blocker");
      publish(offer({ side: "behind", carIdx: 8 }));
      racing = { ahead: null, behind: null };
      expect(heard()).toEqual(["test/blocker"]);

      fire("test.blocker");
      publish(offer({ side: "behind", carIdx: 8 }));
      racing = null;
      expect(heard()).toEqual(["test/blocker"]);
      expect(readBriefingDebugState().behind).toBeNull();
    });

    it("tells which way the gap moves by the time it is spoken", () => {
      fire("test.blocker");
      publish(offer({ trend: "closing" }));
      racing = { ahead: { carIdx: 7, trend: "opening" }, behind: null };

      const said = heard();

      expect(said).toContain("briefing/car-ahead-pulling-away");
      expect(said).not.toContain(CATCHING);
    });

    it("lets the other background lines go first", () => {
      fire("test.blocker");
      publish(offer());
      fire("test.lapTime");

      const said = heard();

      expect(said.slice(0, 3)).toEqual(["test/blocker", "test/lap-time", CATCHING]);
      expect(BRIEFING_WEIGHT).toBeLessThan(WEIGHT.CHATTER);
    });

    it("is dropped when it waited too long", () => {
      fire("test.blocker");
      publish(offer());
      wait(BRIEFING_MAX_QUEUE_WAIT_MS + 1000);

      expect(heard()).toEqual(["test/blocker"]);
    });

    it("tells the same again after a cut, its own record notwithstanding", () => {
      publish(offer());
      audio._triggerChannelEnd(AudioChannel.SFX);
      fire("test.spotter");

      expect(heard()).toEqual(
        expect.arrayContaining([
          "test/spotter",
          CATCHING,
          ...GAP,
          ...RATINGS,
        ]),
      );
    });

    it("counts a line cut for good as never said", () => {
      publish(offer());
      audio._triggerChannelEnd(AudioChannel.SFX);
      fire("test.spotter");
      isUnderCaution = true;
      heard();
      isUnderCaution = false;

      expect(readBriefingDebugState().ahead).toBeNull();
      expect(lastSaid(7, "license")).toBeNull();
      expect(say(offer({ lapsCompleted: 6 }))).toEqual(expect.arrayContaining(RATINGS));
    });
  });
});
