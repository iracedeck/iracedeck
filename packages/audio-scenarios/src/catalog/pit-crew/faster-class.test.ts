import type { SimEventMap } from "@iracedeck/event-bus";
import { afterEach, describe, expect, it } from "vitest";

import type { ScenarioContext, VocabularyResolver } from "../../dsl.js";
import { WEIGHT } from "../../dsl.js";
import {
  _resetFasterClassCalls,
  FASTER_CLASS_CONTRACTS,
  FASTER_CLASS_NOTICE_DRAWS,
  registerFasterClassVocabulary,
  wasFasterClassCalled,
} from "./faster-class.js";
import { _resetBlueFlagSpoken, buildFlagAlerts } from "./flag-alerts.js";

type Closing = SimEventMap["traffic.fasterClassClosing"]["data"];

const [NOTICE, FOLLOW_UP] = FASTER_CLASS_CONTRACTS;

function contextOf(data: Closing | null): ScenarioContext {
  return {
    event: data && { event: "traffic.fasterClassClosing", timestamp: 0, telemetry: null, data },
    data,
    telemetry: null,
    now: 0,
  } as unknown as ScenarioContext;
}

function noticeVar(data: Closing | null): string | null {
  let resolver: VocabularyResolver<string | null> | undefined;

  registerFasterClassVocabulary({ defineVar: (_name, resolve) => void (resolver = resolve) });

  return resolver!(contextOf(data));
}

describe("the faster-class contracts (issue #1119)", () => {
  it("each match their own call", () => {
    const matching = (call: Closing["call"]) =>
      FASTER_CLASS_CONTRACTS.filter((c) =>
        c.when!.where!(contextOf({ carIdx: 7, approachId: 3, call, seconds: 3, followers: [] }).event as never),
      ).map((c) => c.id);

    expect(matching("notice")).toEqual(["pit-crew.faster-class-notice"]);
    expect(matching("followUp")).toEqual(["pit-crew.faster-class-follow-up"]);
  });

  // An ordinary one-shot line often cannot wait, so a cut would lose it.
  it("cut the background lines only", () => {
    for (const contract of FASTER_CLASS_CONTRACTS) {
      expect(contract).toMatchObject({ interrupt: true, weight: WEIGHT.NORMAL });
    }
  });

  it("wait briefly, are not replayed after a cut, and replace each other in the queue", () => {
    expect(NOTICE).toMatchObject({ queueable: true, dropWhenCut: true, maxQueueWaitMs: 4000 });
    expect(FOLLOW_UP).toMatchObject({ queueable: true, dropWhenCut: true, maxQueueWaitMs: 2000 });
    expect(NOTICE.supersedeGroup).toBe(FOLLOW_UP.supersedeGroup);
  });

  describe("the hand-off to the blue flag", () => {
    afterEach(_resetBlueFlagSpoken);

    const blue = buildFlagAlerts({
      getLatestTelemetry: () => null,
      getSessionClass: () => null,
      getStandingStart: () => false,
    }).contracts.find((c) => c.id === "pit-crew.flag-blue")!;
    const at = (now: number): ScenarioContext => ({ ...contextOf(null), now });

    it("drops the second call for five seconds after the blue-flag line was spoken", () => {
      expect(FOLLOW_UP.speakGate!.admit(at(1000))).toBe(true);
      expect(blue.speakGate!.admit(at(2000))).toBe(true);
      expect(FOLLOW_UP.speakGate!.admit(at(2000))).toBe(false);
      expect(FOLLOW_UP.speakGate!.admit(at(6999))).toBe(false);
      expect(FOLLOW_UP.speakGate!.admit(at(7000))).toBe(true);
    });

    it("lets the second call through when the blue-flag line was cut, unless a newer one is speaking", () => {
      const cut = { ...at(2000), event: { event: "flag.blue.raised" } } as unknown as ScenarioContext;
      const newer = { ...at(2500), event: { event: "flag.blue.raised" } } as unknown as ScenarioContext;

      blue.speakGate!.admit(cut);
      blue.speakGate!.release!(cut.event);
      expect(FOLLOW_UP.speakGate!.admit(at(2100))).toBe(true);

      blue.speakGate!.admit(cut);
      blue.speakGate!.admit(newer);
      blue.speakGate!.release!(cut.event);
      expect(FOLLOW_UP.speakGate!.admit(at(2600))).toBe(false);
    });

    it("still counts a blue-flag line that was heard when a second one is cut", () => {
      const second = { ...at(2500), event: { event: "flag.blue.raised" } } as unknown as ScenarioContext;

      blue.speakGate!.admit({ ...at(2000), event: { event: "flag.blue.raised" } } as unknown as ScenarioContext);
      blue.speakGate!.admit(second);
      blue.speakGate!.release!(second.event);
      expect(FOLLOW_UP.speakGate!.admit(at(6999))).toBe(false);
      expect(FOLLOW_UP.speakGate!.admit(at(7000))).toBe(true);
    });

    it("never drops the first call", () => {
      expect(blue.speakGate!.admit(at(2000))).toBe(true);
      expect(NOTICE.speakGate!.admit(at(2000))).toBe(true);
    });
  });

  describe("what the rating readout asks (issue #1199)", () => {
    afterEach(() => {
      _resetBlueFlagSpoken();
      _resetFasterClassCalls();
    });

    it.each([
      ["notice", NOTICE],
      ["followUp", FOLLOW_UP],
    ] as const)("remembers the car once the %s is spoken, for that approach only", (call, contract) => {
      const ctx = contextOf({ carIdx: 7, approachId: 3, call, seconds: 3, followers: [] });

      contract.when!.where!(ctx.event as never);
      expect(wasFasterClassCalled(7, 3)).toBe(false);

      expect(contract.speakGate!.admit(ctx)).toBe(true);
      expect(wasFasterClassCalled(7, 3)).toBe(true);
      expect(wasFasterClassCalled(7, 4)).toBe(false);
      expect(wasFasterClassCalled(8, 3)).toBe(false);
    });

    it("remembers every car of a group, and forgets those not called since when the line is lost", () => {
      const follower = { carIdx: 8, approachId: 4 };
      const group = contextOf({ carIdx: 7, approachId: 3, call: "notice", seconds: 10, followers: [follower] });

      NOTICE.speakGate!.admit(group);
      expect(wasFasterClassCalled(7, 3)).toBe(true);
      expect(wasFasterClassCalled(8, 4)).toBe(true);

      FOLLOW_UP.speakGate!.admit(contextOf({ ...follower, call: "followUp", seconds: 3, followers: [] }));
      NOTICE.speakGate!.release!(group.event);
      expect(wasFasterClassCalled(7, 3)).toBe(false);
      expect(wasFasterClassCalled(8, 4)).toBe(true);
    });

    it("keeps a car whose notice was heard when the second call about it is cut", () => {
      const car = { carIdx: 7, approachId: 3, followers: [] };
      const second = contextOf({ ...car, call: "followUp", seconds: 3 });

      NOTICE.speakGate!.admit(contextOf({ ...car, call: "notice", seconds: 10 }));
      FOLLOW_UP.speakGate!.admit(second);
      FOLLOW_UP.speakGate!.release!(second.event);
      expect(wasFasterClassCalled(7, 3)).toBe(true);
    });

    it("does not remember a second call the blue flag dropped", () => {
      const ctx = contextOf({ carIdx: 7, approachId: 3, call: "followUp", seconds: 3, followers: [] });
      const blue = buildFlagAlerts({
        getLatestTelemetry: () => null,
        getSessionClass: () => null,
        getStandingStart: () => false,
      }).contracts.find((c) => c.id === "pit-crew.flag-blue")!;

      blue.speakGate!.admit(contextOf(null));
      expect(FOLLOW_UP.speakGate!.admit(ctx)).toBe(false);
      expect(wasFasterClassCalled(7, 3)).toBe(false);
    });
  });
});

describe("fasterClass.notice", () => {
  it("draws one pool for every second the event can carry, for one car and for a group", () => {
    const seconds = Array.from({ length: 27 }, (_, i) => i + 4);
    const drawn = (followers: Closing["followers"]) =>
      seconds.map((s) => noticeVar({ carIdx: 7, approachId: 3, call: "notice", seconds: s, followers }));

    expect(drawn([])).toEqual(seconds.map((s) => `pool:faster-class/notice-${s}`));
    expect(
      drawn([
        { carIdx: 8, approachId: 4 },
        { carIdx: 9, approachId: 5 },
      ]),
    ).toEqual(seconds.map((s) => `pool:faster-class/notice-group-${s}`));
    expect(FASTER_CLASS_NOTICE_DRAWS.map(({ group, base }) => `pool:${group}/${base}`)).toEqual([
      ...drawn([]),
      ...drawn([{ carIdx: 8, approachId: 4 }]),
    ]);
  });

  it("says nothing on the second call or an imperative fire", () => {
    expect(noticeVar({ carIdx: 7, approachId: 3, call: "followUp", seconds: 3, followers: [] })).toBeNull();
    expect(noticeVar(null)).toBeNull();
  });
});
