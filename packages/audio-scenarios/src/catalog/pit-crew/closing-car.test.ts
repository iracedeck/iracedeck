/**
 * The driver of a car closing on you (issue #1199): who the line is about, when
 * it is said, and the bundled script heard through the real engine.
 */
import defaultScript from "@iracedeck/audio-assets/voice/default/callouts.json" with { type: "json" };
import { AudioChannel } from "@iracedeck/audio-service";
import { createFakeAudio, type FakeAudio } from "@iracedeck/audio-service/testing";
import type { CalloutScript } from "@iracedeck/callout-script";
import {
  _resetEventBus,
  type ClosingCarEntered,
  type DriverRating,
  type IEventBus,
  initializeEventBus,
} from "@iracedeck/event-bus";
import { SessionState } from "@iracedeck/iracing-sdk";
import { silentLogger } from "@iracedeck/logger";
import { type GapTrendDirection } from "@iracedeck/race-model";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { _resetAudioScenarios, type AudioAssetsManifest, initializeAudioScenarios } from "../../interpreter.js";
import {
  _resetClosingCarIntroductions,
  buildClosingCarContracts,
  CLOSING_CAR_CLIP_SOURCES,
  CLOSING_CAR_DRAWS,
  CLOSING_CAR_MAX_QUEUE_WAIT_MS,
  CLOSING_CAR_SCENARIO_IDS,
  type ClosingCarCalloutId,
  type ClosingCarDeps,
  isWarnedAbout,
  registerClosingCarVocabulary,
  type RoadNeighbors,
} from "./closing-car.js";
import { frameFragments } from "./family-references.test-util.js";
import { FASTER_CLASS_CONTRACTS } from "./faster-class.js";
import { PERMISSIVE_OVERTAKE_GATE } from "./overtake-gate.js";
import { _resetSaidAboutCars, lastSaid, recordSaid, takeBackSaid } from "./said-about-car.js";

const VOICE = "luca";

const manifest: AudioAssetsManifest = {
  clips: [
    ...[...CLOSING_CAR_CLIP_SOURCES, ...CLOSING_CAR_DRAWS].map(
      ({ group, base }) => `voice/${VOICE}/${group}/${base}${group === "irating" ? "" : "-01"}.mp3`,
    ),
    ...Array.from({ length: 5 }, (_, i) => `voice/${VOICE}/lap-time-second/${i}.mp3`),
    ...Array.from({ length: 10 }, (_, i) => `voice/${VOICE}/lap-time-tenths/${i}.mp3`),
    "sfx/IRD-tick-open.mp3",
    "sfx/IRD-tick-close.mp3",
    "sfx/IRD-ambient-pit.mp3",
    "test/blocker.mp3",
    "test/spotter.mp3",
    "test/faster-class.mp3",
  ],
  ambientLoop: "sfx/IRD-ambient-pit.mp3",
  ticks: { open: "sfx/IRD-tick-open.mp3", close: "sfx/IRD-tick-close.mp3" },
};

const BUNDLED = defaultScript as CalloutScript;
const SCRIPT: CalloutScript = {
  ...BUNDLED,
  scenarios: Object.fromEntries(CLOSING_CAR_SCENARIO_IDS.map((id) => [id, BUNDLED.scenarios[id]])),
  fragments: {
    ...frameFragments(BUNDLED),
    ...Object.fromEntries(
      ["closing-car-identity", "closing-car-irating"].map((name) => [name, BUNDLED.fragments![name]]),
    ),
  },
};

const rating = (overrides: Partial<DriverRating> = {}): DriverRating => ({
  licenseClass: "b",
  safetyRatingHundredths: 310,
  irating: 4400,
  ...overrides,
});

const offer = (overrides: Partial<ClosingCarEntered> = {}): ClosingCarEntered => ({
  side: "behind",
  carIdx: 7,
  approachId: 3,
  isOwnClass: true,
  classPace: "same",
  isClosing: true,
  driver: rating(),
  gapSeconds: 1.8,
  ...overrides,
});

const beside = (side: "ahead" | "behind", approachId = 3, trend: GapTrendDirection | null = null): RoadNeighbors => ({
  ahead: null,
  behind: null,
  [side]: { approachId, trend },
});

describe("isWarnedAbout", () => {
  it.each([
    [499, false],
    [195, false],
    [194, true],
    [1, true],
  ])("judges %i hundredths as %s", (safetyRatingHundredths, warned) => {
    expect(isWarnedAbout(rating({ safetyRatingHundredths }))).toBe(warned);
  });
});

describe("the closing-car lines", () => {
  let audio: FakeAudio;
  let bus: IEventBus;
  let neighbors: RoadNeighbors | null | undefined;
  let gate: ReturnType<ClosingCarDeps["getOvertakeGate"]>;
  let isUnderCaution: boolean;
  let isRaceFinished: boolean;
  let isRace: boolean;
  let switchedOff: Set<ClosingCarCalloutId>;

  /** Everything spoken since the last call, as `group/clip`, once the voice has finished. */
  function heard(): string[] {
    for (let i = 0; i < 30; i++) {
      vi.advanceTimersByTime(150);
      audio._triggerChannelEnd(AudioChannel.Voice);
      audio._triggerChannelEnd(AudioChannel.SFX);
    }

    const said = audio._played.filter((p) => p.channel === AudioChannel.Voice).map((p) => p.path);

    audio._played.length = 0;

    return said.map((path) => path.replace(`voice/${VOICE}/`, "").replace(/(-01)?\.mp3$/, ""));
  }

  function publish(data: ClosingCarEntered): void {
    bus.publish({ event: "closingCar.entered", timestamp: 0, telemetry: { IsOnTrack: true } as never, data });
  }

  function say(data: ClosingCarEntered): string[] {
    publish(data);

    return heard();
  }

  /** The radio frame's opening tick ends and the line's first clip starts. */
  function startSpeaking(): void {
    audio._triggerChannelEnd(AudioChannel.SFX);
  }

  beforeEach(() => {
    vi.useFakeTimers();
    neighbors = undefined;
    gate = PERMISSIVE_OVERTAKE_GATE;
    isUnderCaution = false;
    isRaceFinished = false;
    isRace = true;
    switchedOff = new Set();
    audio = createFakeAudio();
    bus = initializeEventBus(silentLogger);

    const engine = initializeAudioScenarios(bus, audio, manifest, silentLogger, () => VOICE);
    const deps: ClosingCarDeps = {
      getRoadNeighbors: () => neighbors,
      getSessionClass: () => ({ category: isRace ? "race" : "practice", soloQualifying: false, testing: false }),
      getRaceFinishedFired: () => isRaceFinished,
      getUnderFullCourseCaution: () => isUnderCaution,
      getOvertakeGate: () => gate,
      getCalloutEnabled: (id) => !switchedOff.has(id),
      isScripted: (id) => engine.isScripted(id),
    };

    registerClosingCarVocabulary(engine, deps);

    for (const contract of buildClosingCarContracts(deps)) engine.defineContract(contract);

    // Two stand-ins: an ordinary line holding the radio, and the spotter's cut.
    const other = { channel: AudioChannel.Voice, bus: buildClosingCarContracts(deps)[0].bus, base: "", frame: null };

    engine.defineScenario({ ...other, id: "test.blocker", sequence: [{ clip: "test/blocker.mp3" }] } as never);
    engine.defineScenario({
      ...other,
      id: "test.spotter",
      weight: 120,
      interrupt: true,
      sequence: [{ clip: "test/spotter.mp3" }],
    } as never);
    engine.defineScenario({
      ...other,
      id: "test.fasterClass",
      weight: FASTER_CLASS_CONTRACTS[0].weight,
      interrupt: FASTER_CLASS_CONTRACTS[0].interrupt,
      sequence: [{ clip: "test/faster-class.mp3" }],
    } as never);
    engine.setScripts(new Map([[VOICE, SCRIPT]]));
    fire = (id) => engine.fire(id);
    stopAll = () => engine.stopAll();
    useScript = (script) => engine.setScripts(new Map([[VOICE, script]]));
    dropClip = (name) =>
      engine.setManifest({ ...manifest, clips: manifest.clips.filter((clip) => !clip.includes(name)) });
  });

  let fire: (id: string) => void;
  let stopAll: () => void;
  let dropClip: (name: string) => void;
  let useScript: (script: CalloutScript) => void;

  afterEach(() => {
    vi.useRealTimers();
    _resetAudioScenarios();
    _resetEventBus();
    _resetClosingCarIntroductions();
    _resetSaidAboutCars();
  });

  it("reads out the side, the license, the rating and the iRating", () => {
    expect(say(offer())).toEqual([
      "driver-rating/car-behind",
      "driver-rating/license-b",
      "safety-rating/31",
      "irating/44",
    ]);
  });

  it("puts the warning before the iRating", () => {
    expect(say(offer({ side: "ahead", driver: rating({ safetyRatingHundredths: 194, irating: 600 }) }))).toEqual([
      "driver-rating/car-ahead",
      "driver-rating/license-b",
      "safety-rating/19",
      "closing-car/careful",
      "irating/6",
    ]);
    expect(say(offer({ approachId: 4, driver: rating({ safetyRatingHundredths: 195 }) }))).not.toContain(
      "closing-car/careful",
    );
  });

  it("leaves out an unknown license and keeps the rest", () => {
    expect(say(offer({ driver: rating({ licenseClass: null }) })).slice(0, 2)).toEqual([
      "driver-rating/car-behind",
      "safety-rating/31",
    ]);
  });

  it("leaves out the whole iRating clause without a figure, or with it switched off", () => {
    expect(say(offer({ driver: rating({ irating: null }) })).at(-1)).toBe("safety-rating/31");

    switchedOff.add("irating");
    expect(say(offer({ approachId: 4 })).at(-1)).toBe("safety-rating/31");
  });

  it("says nothing about a car whose rating is unknown", () => {
    expect(say(offer({ driver: null }))).toEqual([]);
  });

  it("introduces a car once per approach, on either side, and again on the next", () => {
    expect(say(offer())).not.toEqual([]);
    expect(say(offer())).toEqual([]);
    expect(say(offer({ side: "ahead" }))).toEqual([]);
    expect(say(offer({ approachId: 4 }))).not.toEqual([]);
    expect(say(offer({ carIdx: 8, approachId: 5 }))).not.toEqual([]);
  });

  it.each<[string, () => void, () => void]>([
    ["outside a race", () => (isRace = false), () => (isRace = true)],
    ["after the flag", () => (isRaceFinished = true), () => (isRaceFinished = false)],
    ["under a caution", () => (isUnderCaution = true), () => (isUnderCaution = false)],
    [
      "off the road",
      () => (gate = { ...PERMISSIVE_OVERTAKE_GATE, onTrack: false }),
      () => (gate = PERMISSIVE_OVERTAKE_GATE),
    ],
    ["once the car has gone", () => (neighbors = beside("behind", 99)), () => (neighbors = beside("behind"))],
    ["while the player is off the road", () => (neighbors = null), () => (neighbors = beside("behind"))],
  ])("is silent %s, and says it at the next offer", (_name, refuse, allow) => {
    refuse();
    expect(say(offer())).toEqual([]);
    allow();
    expect(say(offer())).not.toEqual([]);
  });

  it("goes on after the leader's finish, while the player still races", () => {
    bus.publish({
      event: "closingCar.entered",
      timestamp: 0,
      telemetry: { IsOnTrack: true, SessionState: SessionState.Checkered } as never,
      data: offer(),
    });
    expect(heard()).not.toEqual([]);
  });

  it("is said with a car alongside: the spotter holds it back by itself", () => {
    gate = { ...PERMISSIVE_OVERTAKE_GATE, carsAlongside: true };
    expect(say(offer())).not.toEqual([]);
  });

  describe("waiting for the radio", () => {
    it("names the side the car is on when it is said", () => {
      neighbors = beside("behind");
      fire("test.blocker");
      publish(offer());
      neighbors = beside("ahead");

      expect(heard().slice(0, 2)).toEqual(["test/blocker", "driver-rating/car-ahead"]);
    });

    it("drops the line, unsaid, when a caution comes out meanwhile", () => {
      fire("test.blocker");
      publish(offer());
      isUnderCaution = true;
      expect(heard()).toEqual(["test/blocker"]);

      isUnderCaution = false;
      expect(say(offer())).not.toEqual([]);
    });

    it("says it whole again after the spotter cut it, and not once the car has gone", () => {
      neighbors = beside("behind");
      publish(offer());
      startSpeaking();
      fire("test.spotter");
      expect(heard()).toEqual([
        "driver-rating/car-behind",
        "test/spotter",
        "driver-rating/car-behind",
        "driver-rating/license-b",
        "safety-rating/31",
        "irating/44",
      ]);

      neighbors = beside("behind", 4);
      publish(offer({ approachId: 4 }));
      startSpeaking();
      fire("test.spotter");
      neighbors = beside("behind", 99);
      expect(heard()).toEqual(["driver-rating/car-behind", "test/spotter"]);

      // The driver heard it begin, so it is not introduced again in this approach.
      neighbors = beside("behind", 4);
      expect(say(offer({ approachId: 4 }))).toEqual([]);
    });

    it.each<[string, () => void, () => void]>([
      ["a caution", () => (isUnderCaution = true), () => (isUnderCaution = false)],
      ["the player's incident", () => (gate = null), () => (gate = PERMISSIVE_OVERTAKE_GATE)],
      ["a moment off the road", () => (neighbors = null), () => (neighbors = beside("behind"))],
    ])("introduces a cut car afresh when %s kept the line from coming back", (_, begin, end) => {
      neighbors = beside("behind");
      publish(offer());
      startSpeaking();
      fire("test.spotter");
      begin();
      expect(heard()).toEqual(["driver-rating/car-behind", "test/spotter"]);

      end();
      expect(say(offer())).toHaveLength(4);
    });

    it("introduces a cut car afresh after the Race Engineer was switched off and on", () => {
      publish(offer());
      startSpeaking();
      stopAll();
      heard();
      expect(say(offer())).toHaveLength(4);
    });

    it("drops a line that waited past the player's finish or an incident", () => {
      fire("test.blocker");
      publish(offer());
      isRaceFinished = true;
      expect(heard()).toEqual(["test/blocker"]);

      isRaceFinished = false;
      fire("test.blocker");
      publish(offer());
      gate = null;
      expect(heard()).toEqual(["test/blocker"]);

      // A cut one does not come back either.
      gate = PERMISSIVE_OVERTAKE_GATE;
      publish(offer());
      startSpeaking();
      fire("test.spotter");
      isRaceFinished = true;
      expect(heard()).toEqual(["driver-rating/car-behind", "test/spotter"]);
    });

    it("comes back after a car alongside for twenty seconds, and not under a caution", () => {
      publish(offer());
      startSpeaking();
      fire("test.spotter");
      vi.advanceTimersByTime(20_000);
      expect(heard()).toHaveLength(6);

      publish(offer({ approachId: 4 }));
      startSpeaking();
      fire("test.spotter");
      isUnderCaution = true;
      expect(heard()).toEqual(["driver-rating/car-behind", "test/spotter"]);
    });

    it("keeps a cut car for its next offer when the car on the other side takes its place", () => {
      const other = offer({ side: "ahead", carIdx: 8, approachId: 5 });

      // The other car waits before the cut.
      publish(offer());
      startSpeaking();
      publish(other);
      fire("test.spotter");
      expect(heard()).toHaveLength(6);
      expect(say(offer())).toContain("driver-rating/car-behind");

      // And the other way round: it is offered while the cut line waits.
      publish(offer({ approachId: 6 }));
      startSpeaking();
      fire("test.spotter");
      publish({ ...other, approachId: 7 });
      expect(heard()).toHaveLength(6);
      expect(say(offer({ approachId: 6 }))).toContain("driver-rating/car-behind");
      expect(say(offer({ approachId: 6 }))).toEqual([]);
    });

    it("gives way to a faster-class call, which could not wait, and is said after it", () => {
      publish(offer({ driver: rating({ safetyRatingHundredths: 160 }) }));
      startSpeaking();
      fire("test.fasterClass");

      const said = heard();

      expect(said.slice(0, 3)).toEqual(["driver-rating/car-behind", "test/faster-class", "driver-rating/car-behind"]);
      expect(said).toContain("closing-car/careful");
      expect(CLOSING_CAR_MAX_QUEUE_WAIT_MS).toBeGreaterThan(20_000);
    });
  });

  describe("a car of another class (epic #1973)", () => {
    const other = (overrides: Partial<ClosingCarEntered> = {}): ClosingCarEntered =>
      offer({ isOwnClass: false, side: "ahead", ...overrides });
    const LOW = rating({ safetyRatingHundredths: 160 });

    it.each([
      ["behind, closing", { side: "behind", isClosing: true }],
      ["behind, not closing", { side: "behind", isClosing: false }],
      ["ahead, not being caught", { isClosing: false }],
    ] as const)("gets neither line %s", (_name, where) => {
      expect(say(other(where))).toEqual([]);
      expect(say(other({ ...where, driver: LOW }))).toEqual([]);
    });

    it("gets both ahead, while the player is catching it", () => {
      expect(say(other())).toContain("driver-rating/car-ahead");
      expect(say(other({ approachId: 4, driver: LOW }))).toContain("closing-car/careful");
    });

    it("is judged where it is when the line is said, and offered again if that was too early", () => {
      const sayAfterWaiting = (now: RoadNeighbors): string[] => {
        neighbors = beside("ahead", 3, "closing");
        fire("test.blocker");
        publish(other());
        neighbors = now;

        return heard().slice(1);
      };

      expect(sayAfterWaiting(beside("behind", 3, "closing"))).toEqual([]);
      expect(sayAfterWaiting(beside("ahead", 3, "opening"))).toEqual([]);
      expect(sayAfterWaiting(beside("ahead", 3, "closing"))).toHaveLength(4);
    });

    it("comes back after a cut while it is ahead and not pulling away", () => {
      const sayCut = (approachId: number, side: "ahead" | "behind", trend: GapTrendDirection = "steady"): string[] => {
        neighbors = beside("ahead", approachId, "closing");
        publish(other({ approachId }));
        startSpeaking();
        fire("test.spotter");
        neighbors = beside(side, approachId, trend);

        return heard().slice(2);
      };

      expect(sayCut(3, "ahead")).toHaveLength(4);
      expect(sayCut(4, "behind")).toEqual([]);
      expect(sayCut(5, "ahead", "opening")).toEqual([]);
    });
  });

  describe("the class of a car being caught (issue #2064)", () => {
    const LOW = rating({ safetyRatingHundredths: 160 });
    const caught = (overrides: Partial<ClosingCarEntered> = {}): ClosingCarEntered =>
      offer({ isOwnClass: false, classPace: "slower", side: "ahead", ...overrides });
    const alone = (pace: "slower" | "faster"): string[] => [`driver-rating/${pace}-car-ahead-alone`];

    it.each(["slower", "faster"] as const)("introduces a car of a %s class as one", (classPace) => {
      expect(say(caught({ classPace }))).toEqual([
        `driver-rating/${classPace}-car-ahead`,
        "driver-rating/license-b",
        "safety-rating/31",
        "irating/44",
      ]);
      expect(say(caught({ classPace, approachId: 4, driver: LOW }))).toEqual([
        `driver-rating/${classPace}-car-ahead`,
        "driver-rating/license-b",
        "safety-rating/16",
        "closing-car/careful",
        "irating/44",
      ]);
      expect(lastSaid(7, "class")?.value).toBe(classPace);
    });

    it.each(["slower", "faster"] as const)(
      "says a %s class by itself of a driver without a rating, once",
      (classPace) => {
        expect(say(caught({ classPace, driver: null }))).toEqual(alone(classPace));
        expect(lastSaid(7, "class")?.value).toBe(classPace);
        expect(lastSaid(7, "license")).toBeNull();
        expect(say(caught({ classPace, driver: null }))).toEqual([]);
        expect(say(caught({ classPace, driver: null, approachId: 4 }))).toEqual(alone(classPace));
      },
    );

    it.each([
      ["behind", { side: "behind" }],
      ["not being caught", { isClosing: false }],
      ["of an equal class", { classPace: "same" }],
      ["of an unknown class", { classPace: null }],
    ] as const)("says nothing of an unrated car %s", (_name, where) => {
      expect(say(caught({ driver: null, ...where }))).toEqual([]);
    });

    it("says it by itself while the introduction for that rating is switched off, and only then", () => {
      switchedOff.add("readout");
      expect(say(caught())).toEqual(alone("slower"));
      expect(say(caught({ approachId: 4, driver: LOW }))).toContain("closing-car/careful");

      switchedOff = new Set(["warning"]);
      expect(say(caught({ approachId: 5, driver: LOW }))).toEqual(alone("slower"));
      expect(say(caught({ approachId: 6 }))).toContain("safety-rating/31");
    });

    it.each([
      ["readout", rating(), { skip: true, comment: "Not in this voice." }],
      ["readout", rating(), undefined],
      ["warning", rating({ safetyRatingHundredths: 120 }), { skip: true, comment: "Not in this voice." }],
    ])("says it by itself in a voice that leaves out the %s", (line, driver, entry) => {
      const { [`pit-crew.closing-car-${line}`]: _dropped, ...scenarios } = SCRIPT.scenarios;

      useScript({
        ...SCRIPT,
        scenarios: { ...scenarios, ...(entry && { [`pit-crew.closing-car-${line}`]: entry }) },
      } as CalloutScript);

      const slower = offer({ side: "ahead", isOwnClass: false, classPace: "slower", driver });

      neighbors = beside("ahead", 3, "closing");

      expect(say(slower)).toEqual(["driver-rating/slower-car-ahead-alone"]);
      expect(say({ ...slower })).toEqual([]);
    });

    it("says it no second time in an introduction switched on afterwards", () => {
      switchedOff.add("readout");
      say(caught());
      switchedOff.clear();
      expect(say(caught())[0]).toBe("driver-rating/car-ahead");
      expect(say(caught())).toEqual([]);
    });

    it("leaves the lines as they were with its own switch off", () => {
      switchedOff.add("classAhead");
      expect(say(caught())[0]).toBe("driver-rating/car-ahead");
      expect(lastSaid(7, "class")).toBeNull();
      expect(say(caught({ approachId: 4, driver: null }))).toEqual([]);
    });

    it("says nothing of a faster car that has just gone by", () => {
      neighbors = beside("ahead", 3, "opening");
      expect(say(caught({ classPace: "faster", isClosing: false }))).toEqual([]);
      expect(say(caught({ classPace: "faster", isClosing: false, driver: null }))).toEqual([]);
    });

    it("drops the line when the gap stops shrinking while it waits, and says it at the next offer", () => {
      neighbors = beside("ahead", 3, "closing");
      fire("test.blocker");
      publish(caught({ driver: null }));
      neighbors = beside("ahead", 3, "steady");
      expect(heard()).toEqual(["test/blocker"]);

      neighbors = beside("ahead", 3, "closing");
      expect(say(caught({ driver: null }))).toEqual(alone("slower"));
    });

    it("follows once after a cut introduction came back without it", () => {
      neighbors = beside("ahead", 3, "closing");
      publish(caught());
      startSpeaking();
      fire("test.spotter");
      neighbors = beside("ahead", 3, "steady");
      expect(heard().slice(0, 3)).toEqual([
        "driver-rating/slower-car-ahead",
        "test/spotter",
        "driver-rating/car-ahead",
      ]);
      expect(lastSaid(7, "class")).toBeNull();
      expect(lastSaid(7, "license")).not.toBeNull();
      expect(say(caught({ isClosing: false }))).toEqual([]);

      neighbors = beside("ahead", 3, "closing");
      expect(say(caught())).toEqual(alone("slower"));
      expect(say(caught())).toEqual([]);
    });

    it("does not follow a cut introduction that came back with it", () => {
      neighbors = beside("ahead", 3, "closing");
      publish(caught());
      startSpeaking();
      fire("test.spotter");
      publish(caught());
      expect(heard()).toEqual([
        "driver-rating/slower-car-ahead",
        "test/spotter",
        "driver-rating/slower-car-ahead",
        "driver-rating/license-b",
        "safety-rating/31",
        "irating/44",
      ]);
      expect(say(caught())).toEqual([]);
    });

    it("comes back by itself after a cut only while the car is still being caught", () => {
      const sayCut = (trend: GapTrendDirection): string[] => {
        neighbors = beside("ahead", 3, "closing");
        publish(caught({ driver: null }));
        startSpeaking();
        fire("test.spotter");
        neighbors = beside("ahead", 3, trend);

        return heard().slice(2);
      };

      expect(sayCut("steady")).toEqual([]);
      expect(lastSaid(7, "class")).toBeNull();
      expect(sayCut("closing")).toEqual(alone("slower"));
      expect(lastSaid(7, "class")?.value).toBe("slower");
    });

    it("keeps an introduction when the line about the class is cut for good", () => {
      switchedOff.add("classAhead");
      say(caught());
      switchedOff.clear();
      publish(caught());
      startSpeaking();
      fire("test.spotter");
      isUnderCaution = true;
      heard();
      isUnderCaution = false;
      expect(say(caught())).toEqual(alone("slower"));
    });

    it("leaves a voice pack that does not use it as it was", () => {
      const { "pit-crew.closing-car-class": _dropped, ...scenarios } = SCRIPT.scenarios;
      const identity = SCRIPT.fragments!["closing-car-identity"];

      useScript({
        ...SCRIPT,
        scenarios,
        fragments: {
          ...SCRIPT.fragments,
          "closing-car-identity": { ...identity, sequence: ["{{closingCar.side}}", ...identity.sequence.slice(1)] },
        },
      });
      expect(say(caught())[0]).toBe("driver-rating/car-ahead");
      expect(lastSaid(7, "class")).toBeNull();
      expect(say(caught())).toEqual([]);
      expect(say(caught({ approachId: 4, driver: null }))).toEqual([]);
    });
  });

  describe("a driver whose ratings the briefing has told (issue #1117)", () => {
    const BRIEFING = { event: "classNeighbor.offered", timestamp: 0, telemetry: null, data: {} } as never;
    const brief = (safetyRatingHundredths = 310, approachId: number | null = 3): void =>
      recordSaid(BRIEFING, 7, { license: { licenseClass: "b", safetyRatingHundredths, approachId } }, Date.now());

    it("is not read out in the same approach, and is in the next", () => {
      brief();
      expect(say(offer())).toEqual([]);
      expect(say(offer({ carIdx: 8, approachId: 5 }))).not.toEqual([]);
      expect(say(offer({ approachId: 4 }))).not.toEqual([]);
    });

    it("is not read out when the briefing came while the line waited", () => {
      fire("test.blocker");
      publish(offer());
      brief();
      expect(heard()).toEqual(["test/blocker"]);
    });

    it("is still warned about below 1.95", () => {
      brief(194);
      expect(say(offer({ driver: rating({ safetyRatingHundredths: 194 }) }))).toContain("closing-car/careful");
    });

    it("is read out when the briefing went unheard, or its car was not followed", () => {
      brief();
      takeBackSaid(BRIEFING);
      expect(say(offer())).not.toEqual([]);

      brief(310, null);
      expect(say(offer({ approachId: 4 }))).not.toEqual([]);
    });
  });

  describe("the shared record of what was said (issue #2110)", () => {
    const LICENSE = { licenseClass: "b", safetyRatingHundredths: 310, approachId: 3 };

    it("gets the ratings as the line takes the radio, not while it waits", () => {
      fire("test.blocker");
      publish(offer());
      expect(lastSaid(7, "license")).toBeNull();

      heard();
      expect(lastSaid(7, "license")?.value).toEqual(LICENSE);
      expect(lastSaid(7, "irating")?.value).toBe(4400);
      expect(lastSaid(8, "license")).toBeNull();
    });

    it("gets no iRating the line left out", () => {
      switchedOff.add("irating");
      say(offer());
      expect(lastSaid(7, "license")?.value).toEqual(LICENSE);
      expect(lastSaid(7, "irating")).toBeNull();
    });

    it("falls back to the older entry when the line is dropped before it was heard", () => {
      neighbors = beside("behind");
      say(offer({ driver: rating({ irating: 2000 }) }));

      const before = lastSaid(7, "irating");

      neighbors = beside("behind", 4);
      publish(offer({ approachId: 4 }));
      startSpeaking();
      expect(lastSaid(7, "irating")?.value).toBe(4400);

      fire("test.spotter");
      isUnderCaution = true;
      heard();
      expect(before?.value).toBe(2000);
      expect(lastSaid(7, "irating")).toEqual(before);
    });

    it("takes a cut line's ratings back when the car has gone, though it stays introduced", () => {
      neighbors = beside("behind");
      publish(offer());
      startSpeaking();
      fire("test.spotter");
      neighbors = beside("behind", 99);
      heard();
      expect(lastSaid(7, "license")).toBeNull();
      expect(lastSaid(7, "irating")).toBeNull();

      neighbors = beside("behind");
      expect(say(offer())).toEqual([]);
    });

    it("gets no license when the voice has no clip for it and the line left it out", () => {
      dropClip("driver-rating/license-b");
      expect(say(offer())).toEqual(["driver-rating/car-behind", "safety-rating/31", "irating/44"]);
      expect(lastSaid(7, "license")).toBeNull();
      expect(lastSaid(7, "irating")?.value).toBe(4400);
    });

    it("gets the rating of a driver whose license is none of the known ones", () => {
      say(offer({ driver: rating({ licenseClass: null }) }));
      expect(lastSaid(7, "license")?.value).toEqual({ ...LICENSE, licenseClass: null });
    });

    it("dates a line that came back from when it was said again", () => {
      publish(offer());

      const first = lastSaid(7, "license")!.at;

      startSpeaking();
      fire("test.spotter");
      vi.advanceTimersByTime(5000);
      heard();
      expect(lastSaid(7, "license")!.at).toBeGreaterThanOrEqual(first + 5000);
    });
  });

  it("introduces a car of the player's own class whether or not it is closing", () => {
    expect(say(offer({ isClosing: false }))).not.toEqual([]);
    expect(say(offer({ side: "ahead", approachId: 4, isClosing: false }))).not.toEqual([]);
  });
});
