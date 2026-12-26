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
  type SimEventOf,
} from "@iracedeck/event-bus";
import { SessionState } from "@iracedeck/iracing-sdk";
import { silentLogger } from "@iracedeck/logger";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { _resetAudioScenarios, type AudioAssetsManifest, initializeAudioScenarios } from "../../interpreter.js";
import {
  _resetClosingCarIntroductions,
  buildClosingCarContracts,
  CLOSING_CAR_CLIP_SOURCES,
  CLOSING_CAR_DRAWS,
  CLOSING_CAR_MAX_QUEUE_WAIT_MS,
  CLOSING_CAR_SCENARIO_IDS,
  closingCarBand,
  type ClosingCarDeps,
  iratingClip,
  registerClosingCarVocabulary,
  type RoadNeighbors,
  safetyRatingClip,
} from "./closing-car.js";
import { _resetFasterClassCalls, FASTER_CLASS_CONTRACTS } from "./faster-class.js";
import { PERMISSIVE_OVERTAKE_GATE } from "./overtake-gate.js";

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
  fragments: Object.fromEntries(
    ["closing-car-identity", "closing-car-irating"].map((name) => [name, BUNDLED.fragments![name]]),
  ),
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
  driver: rating(),
  gapSeconds: 1.8,
  ...overrides,
});

const beside = (side: "ahead" | "behind", approachId = 3): RoadNeighbors => ({
  ahead: null,
  behind: null,
  [side]: { approachId },
});

describe("closingCarBand", () => {
  it.each([
    [499, "plain"],
    [250, "plain"],
    [249, "careful"],
    [200, "careful"],
    [199, "low"],
    [1, "low"],
  ])("judges %i hundredths as %s", (safetyRatingHundredths, band) => {
    expect(closingCarBand(rating({ safetyRatingHundredths }))).toBe(band);
  });
});

describe("safetyRatingClip", () => {
  it.each([
    [1, "0"],
    [60, "6"],
    [199, "19"],
    [249, "24"],
    [295, "29"],
    [300, "30"],
    [499, "49"],
    [500, null],
  ])("cuts %i hundredths to %s tenths", (safetyRatingHundredths, clip) => {
    expect(safetyRatingClip(rating({ safetyRatingHundredths }))).toBe(clip);
  });
});

describe("iratingClip", () => {
  it.each([
    [49, null],
    [50, "1"],
    [600, "6"],
    [949, "9"],
    [950, "10"],
    [999, "10"],
    [1000, "10"],
    [1100, "11"],
    [4001, "40"],
    [4049, "40"],
    [4050, "41"],
    [4051, "41"],
    [10049, "100"],
    [10050, "over-100"],
  ])("says %i as %s", (irating, clip) => {
    expect(iratingClip(irating)).toBe(clip);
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
  let isIratingEnabled: boolean;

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

  /** The faster-class notice about the car is spoken. */
  function announceAsFasterClass(carIdx: number, approachId: number): SimEventOf<"traffic.fasterClassClosing"> {
    const data = { carIdx, approachId, call: "notice", seconds: 10, followers: [] };
    const event = { event: "traffic.fasterClassClosing", timestamp: 0, telemetry: null, data };

    FASTER_CLASS_CONTRACTS[0].speakGate!.admit({ event, data, telemetry: null, now: 0, vars: {} } as never);

    return event as never;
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
    isIratingEnabled = true;
    audio = createFakeAudio();
    bus = initializeEventBus(silentLogger);

    const engine = initializeAudioScenarios(bus, audio, manifest, silentLogger, () => VOICE);
    const deps: ClosingCarDeps = {
      getRoadNeighbors: () => neighbors,
      getSessionClass: () => ({ category: isRace ? "race" : "practice", soloQualifying: false, testing: false }),
      getRaceFinishedFired: () => isRaceFinished,
      getUnderFullCourseCaution: () => isUnderCaution,
      getOvertakeGate: () => gate,
      getIratingEnabled: () => isIratingEnabled,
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
  });

  let fire: (id: string) => void;
  let stopAll: () => void;

  afterEach(() => {
    vi.useRealTimers();
    _resetAudioScenarios();
    _resetEventBus();
    _resetClosingCarIntroductions();
    _resetFasterClassCalls();
  });

  it("reads out the side, the license, the rating and the iRating", () => {
    expect(say(offer())).toEqual([
      "driver-rating/car-behind",
      "driver-rating/license-b",
      "safety-rating/31",
      "driver-rating/irating",
      "irating/44",
    ]);
  });

  it("puts the warning before the iRating", () => {
    expect(say(offer({ side: "ahead", driver: rating({ safetyRatingHundredths: 230, irating: 600 }) }))).toEqual([
      "driver-rating/car-ahead",
      "driver-rating/license-b",
      "safety-rating/23",
      "closing-car/careful",
      "driver-rating/irating",
      "irating/6",
    ]);
    expect(say(offer({ approachId: 4, driver: rating({ safetyRatingHundredths: 199 }) }))).toContain("closing-car/low");
  });

  it("leaves out an unknown license and keeps the rest", () => {
    expect(say(offer({ driver: rating({ licenseClass: null }) })).slice(0, 2)).toEqual([
      "driver-rating/car-behind",
      "safety-rating/31",
    ]);
  });

  it("leaves out the whole iRating clause without a figure, or with it switched off", () => {
    expect(say(offer({ driver: rating({ irating: null }) })).at(-1)).toBe("safety-rating/31");

    isIratingEnabled = false;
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
        "driver-rating/irating",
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
      expect(say(offer())).toHaveLength(5);
    });

    it("introduces a cut car afresh after the Race Engineer was switched off and on", () => {
      publish(offer());
      startSpeaking();
      stopAll();
      heard();
      expect(say(offer())).toHaveLength(5);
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
      expect(heard()).toHaveLength(7);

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
      expect(heard()).toHaveLength(7);
      expect(say(offer())).toContain("driver-rating/car-behind");

      // And the other way round: it is offered while the cut line waits.
      publish(offer({ approachId: 6 }));
      startSpeaking();
      fire("test.spotter");
      publish({ ...other, approachId: 7 });
      expect(heard()).toHaveLength(7);
      expect(say(offer({ approachId: 6 }))).toContain("driver-rating/car-behind");
      expect(say(offer({ approachId: 6 }))).toEqual([]);
    });

    it("gives way to a faster-class call, which could not wait, and is said after it", () => {
      publish(offer({ driver: rating({ safetyRatingHundredths: 160 }) }));
      startSpeaking();
      fire("test.fasterClass");

      const said = heard();

      expect(said.slice(0, 3)).toEqual(["driver-rating/car-behind", "test/faster-class", "driver-rating/car-behind"]);
      expect(said).toContain("closing-car/low");
      expect(CLOSING_CAR_MAX_QUEUE_WAIT_MS).toBeGreaterThan(20_000);
    });
  });

  describe("a car announced as a faster class (epic #1973)", () => {
    let notice: ReturnType<typeof announceAsFasterClass>;

    beforeEach(() => {
      notice = announceAsFasterClass(7, 3);
    });

    it("gets no readout while it is behind, and does once it has passed", () => {
      expect(say(offer())).toEqual([]);
      expect(say(offer({ side: "ahead" }))).not.toEqual([]);
    });

    it("still gets the warning", () => {
      expect(say(offer({ driver: rating({ safetyRatingHundredths: 160 }) }))).toContain("closing-car/low");
    });

    it("gets the readout after all when the call was cut short, unless another call followed", () => {
      const release = FASTER_CLASS_CONTRACTS[0].speakGate!.release!;
      const second = announceAsFasterClass(7, 3);

      release(notice);
      expect(say(offer())).toEqual([]);

      release(second);
      expect(say(offer())).not.toEqual([]);
    });

    it("gets the readout in its next approach", () => {
      expect(say(offer({ approachId: 4 }))).not.toEqual([]);
    });
  });

  it("does not bring a readout back that the faster-class call about its car cut", () => {
    publish(offer());
    startSpeaking();
    announceAsFasterClass(7, 3);
    fire("test.fasterClass");

    expect(heard()).toEqual(["driver-rating/car-behind", "test/faster-class"]);
  });

  it("drops a readout that was waiting when the faster-class call was made", () => {
    fire("test.blocker");
    publish(offer());
    announceAsFasterClass(7, 3);

    expect(heard()).toEqual(["test/blocker"]);
  });
});
