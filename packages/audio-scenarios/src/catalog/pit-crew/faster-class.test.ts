import type { SimEventMap } from "@iracedeck/event-bus";
import { Flags } from "@iracedeck/iracing-sdk";
import type { TelemetryData } from "@iracedeck/sim-events-iracing";
import { describe, expect, it } from "vitest";

import type { ScenarioContext, VocabularyResolver } from "../../dsl.js";
import { WEIGHT } from "../../dsl.js";
import {
  buildFasterClassContracts,
  FASTER_CLASS_CONTRACTS,
  FASTER_CLASS_NOTICE_DRAWS,
  registerFasterClassVocabulary,
} from "./faster-class.js";
import { TRAFFIC_WARNING_WEIGHT } from "./traffic.js";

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
        c.when!.where!(contextOf({ carIdx: 7, call, seconds: 3 }).event as never),
      ).map((c) => c.id);

    expect(matching("notice")).toEqual(["pit-crew.faster-class-notice"]);
    expect(matching("followUp")).toEqual(["pit-crew.faster-class-follow-up"]);
  });

  it("cut an ordinary callout and never a flag, a caution or a traffic warning", () => {
    for (const contract of FASTER_CLASS_CONTRACTS) {
      expect(contract.interrupt).toBe(true);
      expect(contract.weight).toBeGreaterThan(WEIGHT.NORMAL);
      expect(contract.weight).toBeLessThan(WEIGHT.SAFETY);
      expect(contract.weight).toBeLessThan(TRAFFIC_WARNING_WEIGHT);
    }
  });

  it("wait briefly, are not replayed after a cut, and replace each other in the queue", () => {
    for (const contract of FASTER_CLASS_CONTRACTS) {
      expect(contract).toMatchObject({ queueable: true, dropWhenCut: true, maxQueueWaitMs: 2000 });
    }

    expect(NOTICE.supersedeGroup).toBe(FOLLOW_UP.supersedeGroup);
  });

  it.each([
    { flags: Flags.Green | Flags.Blue, blueCallout: true, spoken: false },
    { flags: Flags.Green | Flags.Blue, blueCallout: false, spoken: true },
    { flags: Flags.Green, blueCallout: true, spoken: true },
    { flags: null, blueCallout: true, spoken: true },
  ])("speak the second call $spoken with flags $flags and the blue-flag callout $blueCallout", (c) => {
    const contracts = buildFasterClassContracts({
      getLatestTelemetry: () => (c.flags === null ? null : ({ SessionFlags: c.flags } as TelemetryData)),
      getBlueFlagCalloutEnabled: () => c.blueCallout,
    });

    expect(contracts[1].speakGate!.admit(contextOf(null))).toBe(c.spoken);
    expect(contracts[0].speakGate).toBeUndefined();
  });
});

describe("fasterClass.notice", () => {
  it("draws one pool for every second the event can carry", () => {
    expect(FASTER_CLASS_NOTICE_DRAWS).toHaveLength(27);

    for (const { group, base } of FASTER_CLASS_NOTICE_DRAWS) {
      expect(noticeVar({ carIdx: 7, call: "notice", seconds: Number(base.split("-")[1]) })).toBe(
        `pool:${group}/${base}`,
      );
    }
  });

  it("says nothing on the second call or an imperative fire", () => {
    expect(noticeVar({ carIdx: 7, call: "followUp", seconds: 3 })).toBeNull();
    expect(noticeVar(null)).toBeNull();
  });
});
