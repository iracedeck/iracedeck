import manifestJson from "@iracedeck/audio-assets/manifest.json" with { type: "json" };
import defaultScript from "@iracedeck/audio-assets/voice/default/callouts.json" with { type: "json" };
import type { CalloutScript } from "@iracedeck/callout-script";
import type { TrafficFasterClassClosing } from "@iracedeck/event-bus";
import { beforeEach, describe, expect, it } from "vitest";

import type { ScenarioContext, VocabularyResolver } from "../../dsl.js";
import { WEIGHT } from "../../dsl.js";
import { poolMemberPattern } from "../../interpreter.js";
import { familyReferences } from "./family-references.test-util.js";
import {
  _resetFasterClassCalls,
  FASTER_CLASS_ARRIVAL_DRAWS,
  FASTER_CLASS_CLIP_SOURCES,
  FASTER_CLASS_CONTRACTS,
  FASTER_CLASS_SCENARIO_IDS,
  registerFasterClassVocabulary,
  wasFasterClassCalled,
} from "./faster-class.js";
import { _resetBlueFlagSpoken, buildFlagAlerts } from "./flag-alerts.js";

type Closing = TrafficFasterClassClosing;

const [FIRST, UPDATE, HELD_UP, LAST] = FASTER_CLASS_CONTRACTS;

/** A fire of the event, `waited` ms after it was published. */
function contextOf(data: Partial<Closing> | null, waited = 0): ScenarioContext {
  const full: Closing | null = data && {
    carIdx: 7,
    approachId: 3,
    call: "first",
    arrivalSeconds: 20,
    carsBetween: 0,
    followers: [],
    firstCallId: 1,
    ...data,
  };

  return {
    event: full && { event: "traffic.fasterClassClosing", timestamp: 1000, telemetry: null, data: full },
    data: full,
    telemetry: null,
    now: 1000 + waited,
    vars: {},
  } as unknown as ScenarioContext;
}

const vocabulary = new Map<string, VocabularyResolver<unknown>>();

registerFasterClassVocabulary({
  defineVar: (name, resolve) => void vocabulary.set(name, resolve),
  defineCase: (name, resolve) => void vocabulary.set(name, resolve),
  defineCond: (name, resolve) => void vocabulary.set(name, resolve),
});

const read = (name: string, data: Partial<Closing> | null, waited?: number): unknown =>
  vocabulary.get(`fasterClass.${name}`)!(contextOf(data, waited));

const admits = (contract: typeof FIRST, data: Partial<Closing>, waited?: number): boolean =>
  contract.speakGate!.admit(contextOf(data, waited));

beforeEach(() => {
  _resetFasterClassCalls();
  _resetBlueFlagSpoken();
});

describe("the faster-class contracts (issue #1119)", () => {
  it("each match their own call", () => {
    const matching = (call: Closing["call"]) =>
      FASTER_CLASS_CONTRACTS.filter((c) => c.when!.where!(contextOf({ call }).event as never)).map((c) => c.id);

    expect(matching("first")).toEqual(["pit-crew.faster-class-first"]);
    expect(matching("update")).toEqual(["pit-crew.faster-class-update"]);
    expect(matching("heldUp")).toEqual(["pit-crew.faster-class-held-up"]);
    expect(matching("last")).toEqual(["pit-crew.faster-class-last"]);
  });

  // An ordinary one-shot line often cannot wait, so a cut would lose it. With
  // a family, a second call would cut the first mid-sentence.
  it("cut the background lines only, and never each other", () => {
    for (const contract of FASTER_CLASS_CONTRACTS) {
      expect(contract).toMatchObject({ interrupt: true, weight: WEIGHT.NORMAL });
      expect(contract.family).toBeUndefined();
    }
  });

  it("wait briefly, are not replayed after a cut, and replace each other in the queue", () => {
    for (const contract of FASTER_CLASS_CONTRACTS) {
      expect(contract).toMatchObject({
        queueable: true,
        dropWhenCut: true,
        maxQueueWaitMs: 4000,
      });
    }

    // A first call about the next car must not take a waiting last call's place.
    expect(FASTER_CLASS_CONTRACTS.map((c) => c.supersedeGroup)).toEqual([
      "faster-class",
      "faster-class",
      "faster-class",
      "faster-class-last",
    ]);
  });

  it("say when a car arrives only with about ten seconds to go as it is heard", () => {
    // Heard five seconds into the line, or two: 7.5 s rounds to ten.
    expect(admits(FIRST, { arrivalSeconds: 15.5 }, 3000)).toBe(true);
    expect(admits(FIRST, { arrivalSeconds: 15.5 }, 3001)).toBe(false);
    expect(admits(HELD_UP, { call: "heldUp", arrivalSeconds: 12.5 }, 3000)).toBe(true);
    expect(admits(HELD_UP, { call: "heldUp", arrivalSeconds: 12.5 }, 3001)).toBe(false);
  });

  it("make an update and a held-up line only after a first call heard to its end", () => {
    const update = { call: "update", carsBetween: 1 } as const;
    const heldUp = { call: "heldUp" } as const;

    expect(admits(UPDATE, update)).toBe(false);
    expect(admits(HELD_UP, heldUp)).toBe(false);

    admits(FIRST, {});
    expect(admits(UPDATE, update)).toBe(true);
    expect(admits(HELD_UP, heldUp)).toBe(true);
    // Of the same car, but called again since.
    expect(admits(UPDATE, { ...update, firstCallId: 2 })).toBe(false);

    FIRST.speakGate!.release!(contextOf({}).event);
    expect(admits(UPDATE, update)).toBe(false);
    expect(admits(HELD_UP, heldUp)).toBe(false);
  });

  it("do not take a first call that came too late for one heard", () => {
    admits(FIRST, { arrivalSeconds: 9 });
    expect(admits(UPDATE, { call: "update", carsBetween: 1 })).toBe(false);
  });

  it("say that nobody is in between only with ten seconds to go", () => {
    admits(FIRST, {});
    expect(admits(UPDATE, { call: "update", carsBetween: 0, arrivalSeconds: 10 })).toBe(true);
    expect(admits(UPDATE, { call: "update", carsBetween: 0, arrivalSeconds: 10 }, 1)).toBe(false);
    expect(admits(UPDATE, { call: "update", carsBetween: 1, arrivalSeconds: 8 })).toBe(true);
  });

  it("make the last call with or without a first one, but not for five seconds after the blue-flag line", () => {
    const blue = buildFlagAlerts({
      getLatestTelemetry: () => null,
      getSessionClass: () => null,
      getStandingStart: () => false,
    }).contracts.find((c) => c.id === "pit-crew.flag-blue")!;
    const last = { call: "last", arrivalSeconds: 10, firstCallId: null } as const;

    expect(admits(LAST, last)).toBe(true);
    expect(blue.speakGate!.admit(contextOf(null, 1000))).toBe(true);
    expect(admits(LAST, last, 1000)).toBe(false);
    expect(admits(LAST, last, 5999)).toBe(false);
    expect(admits(LAST, last, 6000)).toBe(true);
    // The first call says more than the flag does.
    expect(admits(FIRST, {}, 1000)).toBe(true);
  });
});

describe("what the rating readout asks (issue #1199)", () => {
  it.each([
    ["first", FIRST],
    ["last", LAST],
  ] as const)("remembers the car once the %s call is spoken, for that approach only", (call, contract) => {
    const ctx = contextOf({ call });

    contract.when!.where!(ctx.event as never);
    expect(wasFasterClassCalled(7, 3)).toBe(false);

    expect(contract.speakGate!.admit(ctx)).toBe(true);
    expect(wasFasterClassCalled(7, 3)).toBe(true);
    expect(wasFasterClassCalled(7, 4)).toBe(false);
    expect(wasFasterClassCalled(8, 3)).toBe(false);
  });

  it("remembers every car of a group, and forgets those not called since when the line is lost", () => {
    const follower = { carIdx: 8, approachId: 4 };
    const group = contextOf({ followers: [follower] });

    FIRST.speakGate!.admit(group);
    expect(wasFasterClassCalled(7, 3)).toBe(true);
    expect(wasFasterClassCalled(8, 4)).toBe(true);

    LAST.speakGate!.admit(contextOf({ ...follower, call: "last" }));
    FIRST.speakGate!.release!(group.event);
    expect(wasFasterClassCalled(7, 3)).toBe(false);
    expect(wasFasterClassCalled(8, 4)).toBe(true);
  });

  it("keeps a car whose first call was heard when the last one about it is cut", () => {
    const last = contextOf({ call: "last" });

    FIRST.speakGate!.admit(contextOf({}));
    LAST.speakGate!.admit(last);
    LAST.speakGate!.release!(last.event);
    expect(wasFasterClassCalled(7, 3)).toBe(true);
  });

  it("does not remember a call that was dropped", () => {
    expect(admits(FIRST, { arrivalSeconds: 9 })).toBe(false);
    expect(admits(UPDATE, { call: "update", carsBetween: 1 })).toBe(false);
    expect(wasFasterClassCalled(7, 3)).toBe(false);
  });
});

describe("the last call (issue #1119)", () => {
  const blue = buildFlagAlerts({
    getLatestTelemetry: () => null,
    getSessionClass: () => null,
    getStandingStart: () => false,
  }).contracts.find((c) => c.id === "pit-crew.flag-blue")!;
  const raised = (now: number) =>
    ({ ...contextOf(null, now), event: { event: "flag.blue.raised" } }) as unknown as ScenarioContext;
  const last = { call: "last", arrivalSeconds: 10 } as const;

  it("is made when the blue-flag line was cut, unless a newer one is speaking", () => {
    const cut = raised(1000);

    blue.speakGate!.admit(cut);
    blue.speakGate!.release!(cut.event);
    expect(admits(LAST, last, 1100)).toBe(true);

    blue.speakGate!.admit(cut);
    blue.speakGate!.admit(raised(1500));
    blue.speakGate!.release!(cut.event);
    expect(admits(LAST, last, 1600)).toBe(false);
  });

  it("still counts a blue-flag line that was heard when a second one is cut", () => {
    const second = raised(1500);

    blue.speakGate!.admit(raised(1000));
    blue.speakGate!.admit(second);
    blue.speakGate!.release!(second.event);
    expect(admits(LAST, last, 5999)).toBe(false);
    expect(admits(LAST, last, 6000)).toBe(true);
  });

  it("still counts it when two more are cut, the later one admitted before the earlier is released", () => {
    const [second, third] = [raised(1500), raised(2000)];

    blue.speakGate!.admit(raised(1000));
    blue.speakGate!.admit(second);
    blue.speakGate!.admit(third);
    blue.speakGate!.release!(second.event);
    blue.speakGate!.release!(third.event);
    expect(admits(LAST, last, 5999)).toBe(false);
    expect(admits(LAST, last, 6000)).toBe(true);
  });

  it("still counts it when both were fired without an event", () => {
    blue.speakGate!.admit(contextOf(null, 0));
    blue.speakGate!.admit(contextOf(null, 500));
    blue.speakGate!.release!(null);
    expect(admits(LAST, last, 4999)).toBe(false);
    expect(admits(LAST, last, 5000)).toBe(true);
  });

  it("is dropped once the car would be beside the driver as it is said", () => {
    const last = { call: "last", arrivalSeconds: 3 } as const;

    expect(admits(LAST, last, 2000)).toBe(true);
    expect(admits(LAST, last, 2001)).toBe(false);
  });
});

/** The faster-class part of the bundled script. */
const SCRIPT: CalloutScript = {
  ...(defaultScript as unknown as CalloutScript),
  fragments: {},
  scenarios: Object.fromEntries(
    Object.entries((defaultScript as unknown as CalloutScript).scenarios).filter(([id]) =>
      FASTER_CLASS_SCENARIO_IDS.includes(id),
    ),
  ),
};

describe("the bundled script", () => {
  it("addresses exactly the published clip sources, and every one has a clip", () => {
    const sources = FASTER_CLASS_CLIP_SOURCES.map(({ group, base }) => `${group}/${base}`).sort();

    expect([...familyReferences(SCRIPT).pools].sort()).toEqual(sources);

    for (const { group, base } of FASTER_CLASS_CLIP_SOURCES) {
      const pattern = poolMemberPattern(group, base);

      expect(
        manifestJson.clips.some((clip) => pattern.exec(clip)?.[1] === "default"),
        `${group}/${base}`,
      ).toBe(true);
    }
  });
});

describe("the faster-class vocabulary", () => {
  it("names the arrival for the moment it is heard, in fives from ten to thirty", () => {
    const arrival = (call: Closing["call"], arrivalSeconds: number, waited = 0) =>
      read("arrival", { call, arrivalSeconds }, waited);

    expect(arrival("first", 20)).toBe("pool:faster-class/arrival-15");
    expect(arrival("first", 20, 3000)).toBe("pool:faster-class/arrival-10");
    expect(arrival("first", 12.5)).toBe("pool:faster-class/arrival-10");
    expect(arrival("first", 12.4)).toBeNull();
    expect(arrival("first", 35)).toBe("pool:faster-class/arrival-30");
    expect(arrival("heldUp", 22)).toBe("pool:faster-class/arrival-20");
    expect(arrival("heldUp", 40)).toBe("pool:faster-class/arrival-30");
    expect(arrival("update", 20)).toBeNull();
    expect(arrival("last", 6)).toBeNull();
    expect(read("arrival", null)).toBeNull();
  });

  it("declares every pool the arrival can draw", () => {
    const drawn = Array.from({ length: 40 }, (_, i) => read("arrival", { arrivalSeconds: 13 + i }));

    expect(FASTER_CLASS_ARRIVAL_DRAWS.map(({ group, base }) => `pool:${group}/${base}`)).toEqual([...new Set(drawn)]);
  });

  it("tells one car from a group, and how many cars are in between", () => {
    expect([[], [{ carIdx: 8, approachId: 4 }]].map((followers) => read("cars", { followers }))).toEqual([
      "one",
      "several",
    ]);
    expect([0, 1, 2, 3, 4, 9].map((carsBetween) => read("carsBetween", { carsBetween }))).toEqual([
      "none",
      "one",
      "two",
      "three",
      "several",
      "several",
    ]);
    expect(read("cars", null)).toBeNull();
    expect(read("carsBetween", null)).toBeNull();
  });

  it("knows whether the first call was heard, without claiming anything", () => {
    expect(read("firstCallHeard", { call: "last" })).toBe(false);
    admits(FIRST, {});
    expect(read("firstCallHeard", { call: "last" })).toBe(true);
    expect(read("firstCallHeard", { call: "last", firstCallId: null })).toBe(false);
    expect(read("firstCallHeard", null)).toBe(false);
  });
});
