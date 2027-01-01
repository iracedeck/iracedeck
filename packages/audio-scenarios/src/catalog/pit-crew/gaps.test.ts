/**
 * Gap callout tests (issue #933; scripted since #1065).
 *
 * Pins:
 *   - resolveGapCooldownMs: clamping + fallback
 *   - tryClaimGapCallout: shared cooldown claim semantics
 *   - Var resolvers: side/direction pool selection from the FIRE'S OWN event
 *     (never a stash a dropped fire could repoint); the readout trio resolves
 *     all-or-nothing (never a partial "Gap is" without a number)
 *   - where: gating — race-finished latch, overtake gate, cooldown as the
 *     LAST gate
 *   - The full-course caution (issue #1171): refused in `where:` so a
 *     caution-time fire never enters the queue, and again in the speak-time
 *     gate — BEFORE the cooldown claim — for a fire queued under green
 *   - The car's number (issue #1172): the event's own car through the injected
 *     reader, and the numberless line where the session cannot spell it
 *   - The bundled script through the real engine: the line, then the
 *     `gap-readout` fragment both entries share, inlined at compile time
 */
import manifestJson from "@iracedeck/audio-assets/manifest.json" with { type: "json" };
import defaultScript from "@iracedeck/audio-assets/voice/default/callouts.json" with { type: "json" };
import { AudioBus, AudioChannel } from "@iracedeck/audio-service";
import { createFakeAudio, type FakeAudio } from "@iracedeck/audio-service/testing";
import { type CalloutScript } from "@iracedeck/callout-script";
import type { IEventBus, SimEventMap, SimEventName, SimEventOf } from "@iracedeck/event-bus";
import type { LiveGaps } from "@iracedeck/sim-events-iracing";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { CUT_REPLAY, NO_FRAME, WEIGHT } from "../../dsl.js";
import type { ScenarioContext, ScenarioContract } from "../../dsl.js";
import type { AudioAssetsManifest, IScenarioEngine } from "../../interpreter.js";
import { _resetAudioScenarios, initializeAudioScenarios, poolMemberPattern } from "../../interpreter.js";
import { descriptionNamesGroup } from "../../reference/pack-reference.js";
import { familyReferences, frameFragments } from "./family-references.test-util.js";
import {
  _resetGapCalloutCooldown,
  buildGapThresholdContract,
  buildGapTrendContract,
  canClaimGapCallout,
  type CarNumberResolver,
  GAP_CALLOUT_DEFAULT_COOLDOWN_MS,
  GAP_CLIP_SOURCES,
  GAP_SCENARIO_IDS,
  registerGapVocabulary,
  resolveGapCooldownMs,
  SCENARIO_ID_TO_GAP_ID,
  tryClaimGapCallout,
} from "./gaps.js";
import { registerPitCrew } from "./index.js";
import { _resetLimiterCueEngine } from "./limiter-cue-engine.js";
import { PERMISSIVE_OVERTAKE_GATE } from "./overtake-gate.js";
import { _resetPitExitCueEngine } from "./pit-exit-cue-engine.js";
import { _resetPitSpeedingEngine } from "./pit-speeding-engine.js";
import { _resetRadarEngine } from "./radar-engine.js";
import { _resetSaidAboutCars, lastSaid } from "./said-about-car.js";
import { _resetSpotterEngine } from "./spotter-engine.js";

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
      for (const handler of Array.from(handlers.get(event.event as SimEventName) ?? [])) handler(event);
    },
    publishEvent<T extends SimEventName>(name: T, data: SimEventMap[T]["data"]) {
      this.publish({
        event: name,
        timestamp: Date.now(),
        telemetry: {},
        data: data as never,
      } as SimEventOf<SimEventName>);
    },
  };
}

function flush(audio: FakeAudio, iterations = 20): void {
  for (let i = 0; i < iterations; i++) {
    audio._triggerChannelEnd(AudioChannel.Voice);
    audio._triggerChannelEnd(AudioChannel.SFX);
  }
}

const VOICE = "luca";

/** The gap lines (one take each) plus the number groups the readout reuses. */
const manifest: AudioAssetsManifest = {
  clips: [
    "sfx/IRD-tick-open.mp3",
    "sfx/IRD-tick-close.mp3",
    "sfx/IRD-ambient-pit.mp3",
    ...GAP_CLIP_SOURCES.map(({ group, base }) => `voice/${VOICE}/${group}/${base}-01.mp3`),
    ...["19", "8", "09", "9"].map((n) => `voice/${VOICE}/car-number/${n}.mp3`),
    ...Array.from({ length: 60 }, (_, i) => `voice/${VOICE}/lap-time-second/${i}.mp3`),
    ...Array.from({ length: 10 }, (_, i) => `voice/${VOICE}/lap-time-decimal/${i}.mp3`),
    // A line that holds the Voice bus at NORMAL, for the pending-replay test.
    "test/blocker.mp3",
  ],
  ambientLoop: "sfx/IRD-ambient-pit.mp3",
  ticks: { open: "sfx/IRD-tick-open.mp3", close: "sfx/IRD-tick-close.mp3" },
};

const SCRIPT = defaultScript as CalloutScript;

/**
 * The bundled script narrowed to this family's entries AND the fragments
 * they include (F7-trap i): `collectScriptReferences` walks every fragment it
 * is given, so another family's fragment would widen the reference set.
 */
const GAP_SCRIPT: CalloutScript = {
  ...SCRIPT,
  scenarios: Object.fromEntries(GAP_SCENARIO_IDS.map((id) => [id, SCRIPT.scenarios[id]])),
  fragments: {
    ...frameFragments(SCRIPT),
    "gap-readout": SCRIPT.fragments!["gap-readout"],
    "gap-trend-number": SCRIPT.fragments!["gap-trend-number"],
  },
};

const MANIFEST = manifestJson as AudioAssetsManifest;
const BUNDLED_VOICE = "default";

afterEach(() => {
  _resetGapCalloutCooldown();
});

type GapResolver = (ctx: ScenarioContext) => string | null;

type CapturedVocabulary = { vars: Map<string, GapResolver>; hasCarNumber: (ctx: ScenarioContext) => boolean };

/** Capture the family's resolvers and its one condition via a minimal engine stub. */
function captureVocabulary(
  getLiveGaps: () => LiveGaps | null,
  getCarNumber: CarNumberResolver = () => null,
): CapturedVocabulary {
  const vars = new Map<string, GapResolver>();
  const conds = new Map<string, (ctx: ScenarioContext) => boolean>();

  registerGapVocabulary(
    {
      defineVar: (name: string, resolver: GapResolver) => vars.set(name, resolver),
      defineCond: (name: string, predicate: (ctx: ScenarioContext) => boolean) => conds.set(name, predicate),
      defineCase: () => undefined,
    } as never,
    getLiveGaps,
    getCarNumber,
    { getCallDriversBy: () => "name", getDriverFirstName: () => null },
  );

  return { vars, hasCarNumber: conds.get("gap.hasCarNumber")! };
}

/** The var resolvers alone, for a test that names no car. */
function captureVars(getLiveGaps: () => LiveGaps | null): Map<string, GapResolver> {
  return captureVocabulary(getLiveGaps).vars;
}

/** The fire context a gap event produces — what every gap var reads. */
function fireOf(event: SimEventOf<"gap.trendChanged"> | SimEventOf<"gap.thresholdCrossed"> | null): ScenarioContext {
  return { event, telemetry: event?.telemetry ?? null, data: event?.data ?? null, now: 0, vars: {} };
}

function liveGaps(aheadGap: number | null, behindGap: number | null): LiveGaps {
  return {
    ahead: aheadGap === null ? null : { carIdx: 3, gapSeconds: aheadGap, lapDelta: 0, trend: null },
    behind: behindGap === null ? null : { carIdx: 5, gapSeconds: behindGap, lapDelta: 0, trend: null },
  };
}

function trendEvent(side: "ahead" | "behind", direction: "closing" | "opening"): SimEventOf<"gap.trendChanged"> {
  return {
    event: "gap.trendChanged",
    timestamp: 0,
    telemetry: {},
    data: { side, direction, gapSeconds: 1.8, ratePerLap: direction === "closing" ? -0.8 : 0.8, carIdx: 3 },
  };
}

function thresholdEvent(side: "ahead" | "behind"): SimEventOf<"gap.thresholdCrossed"> {
  return {
    event: "gap.thresholdCrossed",
    timestamp: 0,
    telemetry: {},
    data: { side, gapSeconds: 0.9, thresholdSeconds: 1.0, carIdx: 3 },
  };
}

function whereOf(c: ScenarioContract): (ev: SimEventOf<never>) => boolean {
  return c.when!.where! as never;
}

/**
 * The fire context the engine hands a speak-time gate (issue #1138): the
 * fire's own event, at the moment the expanded ops are about to take the bus.
 */
function gateCtx(event: SimEventOf<"gap.trendChanged"> | SimEventOf<"gap.thresholdCrossed">): ScenarioContext {
  return { ...fireOf(event), now: Date.now() };
}

function admitOf(c: ScenarioContract): (ctx: ScenarioContext) => boolean {
  return c.speakGate!.admit;
}

describe("resolveGapCooldownMs", () => {
  it("converts seconds to ms and clamps to 1–360 s", () => {
    expect(resolveGapCooldownMs(30)).toBe(30_000);
    expect(resolveGapCooldownMs("45")).toBe(45_000);
    expect(resolveGapCooldownMs(0)).toBe(1_000);
    expect(resolveGapCooldownMs(9999)).toBe(360_000);
  });

  it("falls back to the default on malformed input", () => {
    expect(resolveGapCooldownMs("junk")).toBe(GAP_CALLOUT_DEFAULT_COOLDOWN_MS);
    expect(resolveGapCooldownMs(undefined)).toBe(GAP_CALLOUT_DEFAULT_COOLDOWN_MS);
  });

  it("treats a cleared field as missing, not as a 1 s cooldown", () => {
    // `Number("")` and `Number(null)` are a finite 0, which the clamp would
    // turn into the 1 s minimum — a gap callout every second.
    expect(resolveGapCooldownMs("")).toBe(GAP_CALLOUT_DEFAULT_COOLDOWN_MS);
    expect(resolveGapCooldownMs(null)).toBe(GAP_CALLOUT_DEFAULT_COOLDOWN_MS);
  });
});

describe("tryClaimGapCallout", () => {
  it("claims once per cooldown window", () => {
    expect(tryClaimGapCallout(1000, 30_000)).toBe(true);
    expect(tryClaimGapCallout(15_000, 30_000)).toBe(false);
    expect(tryClaimGapCallout(31_500, 30_000)).toBe(true);
  });
});

describe("canClaimGapCallout", () => {
  it("answers the same question as the claim, and asking never moves the window (issue #1137)", () => {
    // The `where:` half: a pure cadence read, so a fire the script then fails
    // to expand leaves the window where it was.
    expect(canClaimGapCallout(1000, 30_000)).toBe(true);
    expect(canClaimGapCallout(1000, 30_000)).toBe(true);
    expect(canClaimGapCallout(31_500, 30_000)).toBe(true);

    expect(tryClaimGapCallout(1000, 30_000)).toBe(true);

    expect(canClaimGapCallout(15_000, 30_000)).toBe(false);
    expect(canClaimGapCallout(15_000, 30_000)).toBe(false);
    expect(canClaimGapCallout(31_000, 30_000)).toBe(true);
  });
});

describe("gap var resolvers", () => {
  it("selects the trend line pool by the firing event's side + direction", () => {
    const vars = captureVars(() => null);

    expect(vars.get("gap.line")!(fireOf(trendEvent("ahead", "closing")))).toBe("pool:gap/ahead-closing");
    expect(vars.get("gap.line")!(fireOf(trendEvent("behind", "opening")))).toBe("pool:gap/behind-opening");
    expect(vars.get("gap.thresholdLine")!(fireOf(thresholdEvent("behind")))).toBe("pool:gap/threshold-behind");
  });

  it("reads a threshold crossing as a closing gap on its side, whichever line is asked for", () => {
    const vars = captureVars(() => null);

    expect(vars.get("gap.line")!(fireOf(thresholdEvent("ahead")))).toBe("pool:gap/ahead-closing");
    expect(vars.get("gap.thresholdLine")!(fireOf(thresholdEvent("ahead")))).toBe("pool:gap/threshold-ahead");
  });

  it("resolves every var to null for a fire with no gap event behind it", () => {
    const vars = captureVars(() => liveGaps(1.55, null));

    expect(vars.size).toBe(9);

    for (const [name, resolve] of vars) expect(resolve(fireOf(null)), name).toBeNull();
  });

  it("selects the lead-in with the car number by side + direction (issue #1172)", () => {
    const vars = captureVars(() => null);

    for (const side of ["ahead", "behind"] as const) {
      for (const direction of ["closing", "opening"] as const) {
        expect(vars.get("gap.lineIntro")!(fireOf(trendEvent(side, direction)))).toBe(
          `pool:gap/${side}-${direction}-intro`,
        );
      }

      expect(vars.get("gap.thresholdIntro")!(fireOf(thresholdEvent(side)))).toBe(`pool:gap/threshold-${side}-intro`);
    }
  });

  it("names the event's own car, spelled as the session spells it (issue #1172)", () => {
    // Car 3 is the event's; the live neighbour ahead is by now another car.
    const numbers: Record<number, string> = { 3: "09", 5: "9" };
    const { vars, hasCarNumber } = captureVocabulary(
      () => ({ ahead: { carIdx: 5, gapSeconds: 1.2, lapDelta: 0, trend: null }, behind: null }),
      (carIdx) => numbers[carIdx] ?? null,
    );
    const carNumber = vars.get("gap.carNumber")!;
    const about = (carIdx: number) => {
      const ev = trendEvent("ahead", "closing");

      return fireOf({ ...ev, data: { ...ev.data, carIdx } });
    };

    expect(carNumber(about(3))).toBe("pool:car-number/09");
    expect(carNumber(about(5))).toBe("pool:car-number/9");
    expect(carNumber(fireOf(thresholdEvent("ahead")))).toBe("pool:car-number/09");
    expect(hasCarNumber(about(3))).toBe(true);
    expect(hasCarNumber(fireOf(thresholdEvent("ahead")))).toBe(true);
  });

  it("has no number, and says so through gap.hasCarNumber, when the session cannot spell it or no gap event fired (issue #1172)", () => {
    for (const number of [null, ""]) {
      const { vars, hasCarNumber } = captureVocabulary(
        () => null,
        () => number,
      );
      const ctx = fireOf(trendEvent("behind", "closing"));

      expect(vars.get("gap.carNumber")!(ctx)).toBeNull();
      expect(hasCarNumber(ctx)).toBe(false);
    }

    const named = captureVocabulary(
      () => null,
      () => "42",
    );

    expect(named.vars.get("gap.carNumber")!(fireOf(null))).toBeNull();
    expect(named.hasCarNumber(fireOf(null))).toBe(false);
  });

  it("resolves the readout trio from the live gap (1.55 s → 'one' + 'point six')", () => {
    const vars = captureVars(() => liveGaps(1.55, null));
    const ctx = fireOf(trendEvent("ahead", "closing"));

    expect(vars.get("gap.readoutIntro")!(ctx)).toBe("pool:gap/readout-intro");
    expect(vars.get("gap.second")!(ctx)).toBe("pool:lap-time-second/1");
    expect(vars.get("gap.decimal")!(ctx)).toBe("pool:lap-time-decimal/6");
  });

  it("resolves the whole trio to null when the gap is unavailable or ≥ 60 s", () => {
    for (const gaps of [null, liveGaps(null, null), liveGaps(61.2, null)]) {
      const vars = captureVars(() => gaps);
      const ctx = fireOf(trendEvent("ahead", "closing"));

      expect(vars.get("gap.readoutIntro")!(ctx)).toBeNull();
      expect(vars.get("gap.second")!(ctx)).toBeNull();
      expect(vars.get("gap.decimal")!(ctx)).toBeNull();
    }
  });

  it("skips the readout when the neighbor changed between claim and speak time", () => {
    // Queued "we've caught the car ahead" (car 3) drains after the pass —
    // the live ahead neighbor is now a different car, 6.4 s up the road.
    const vars = captureVars(() => ({
      ahead: { carIdx: 7, gapSeconds: 6.4, lapDelta: 0, trend: null },
      behind: null,
    }));
    const ctx = fireOf(trendEvent("ahead", "closing"));

    expect(vars.get("gap.readoutIntro")!(ctx)).toBeNull();
    expect(vars.get("gap.second")!(ctx)).toBeNull();
    expect(vars.get("gap.decimal")!(ctx)).toBeNull();
    // The line itself still plays — only the number clause is dropped.
    expect(vars.get("gap.line")!(ctx)).toBe("pool:gap/ahead-closing");
  });
});

describe("gap contract gating", () => {
  it("fires the trend contract through the permissive gate and claims nothing — the claim is the gate's (issue #1137)", () => {
    const c = buildGapTrendContract(
      () => false,
      () => PERMISSIVE_OVERTAKE_GATE,
      () => 30_000,
    );

    expect(whereOf(c)(trendEvent("ahead", "closing") as never)).toBe(true);
    // `where:` is the pure cadence half now, so a second event passes it too —
    // and neither has moved the shared window, so an expansion that aborts
    // after this point burns nothing.
    expect(whereOf(c)(trendEvent("behind", "opening") as never)).toBe(true);
    expect(canClaimGapCallout(Date.now(), 30_000)).toBe(true);
  });

  it("the speak-time gate claims the shared window, and the where: then drops the next event cheaply", () => {
    const c = buildGapTrendContract(
      () => false,
      () => PERMISSIVE_OVERTAKE_GATE,
      () => 30_000,
    );

    expect(admitOf(c)(gateCtx(trendEvent("ahead", "closing")))).toBe(true);
    expect(whereOf(c)(trendEvent("behind", "opening") as never)).toBe(false);
    // And a fire already past `where:` (deferred before the claim) is refused
    // at its own gate rather than doubling the callout up.
    expect(admitOf(c)(gateCtx(trendEvent("behind", "opening")))).toBe(false);
  });

  it("shares the cooldown across trend and threshold contracts", () => {
    const trend = buildGapTrendContract(
      () => false,
      () => PERMISSIVE_OVERTAKE_GATE,
      () => 30_000,
    );
    const threshold = buildGapThresholdContract(
      () => false,
      () => PERMISSIVE_OVERTAKE_GATE,
      () => 30_000,
    );

    expect(whereOf(threshold)(thresholdEvent("ahead") as never)).toBe(true);
    expect(admitOf(threshold)(gateCtx(thresholdEvent("ahead")))).toBe(true);
    expect(whereOf(trend)(trendEvent("ahead", "closing") as never)).toBe(false);
    expect(admitOf(trend)(gateCtx(trendEvent("ahead", "closing")))).toBe(false);
  });

  it("suppresses on the race-finished latch and on a failing overtake gate without claiming", () => {
    const finished = buildGapTrendContract(
      () => true,
      () => PERMISSIVE_OVERTAKE_GATE,
      () => 30_000,
    );

    expect(whereOf(finished)(trendEvent("ahead", "closing") as never)).toBe(false);

    const gated = buildGapThresholdContract(
      () => false,
      () => null, // telemetry unavailable → suppress
      () => 30_000,
    );

    expect(whereOf(gated)(thresholdEvent("behind") as never)).toBe(false);

    // Neither suppression claimed the cooldown — a clean fire still passes,
    // and the shared window is untouched for the gate that will claim it.
    const clean = buildGapTrendContract(
      () => false,
      () => PERMISSIVE_OVERTAKE_GATE,
      () => 30_000,
    );

    expect(whereOf(clean)(trendEvent("ahead", "closing") as never)).toBe(true);
    expect(canClaimGapCallout(Date.now(), 30_000)).toBe(true);
  });

  it("a suppressed event changes nothing about what an accepted fire will say — the vars read the fire's own payload", () => {
    // Both contracts are queueable, and a deferred fire re-resolves its vars
    // at drain time without re-running `where:` — from its OWN event, so a
    // later event this gate rejects (or accepts and the scheduler drops) has
    // nothing to repoint.
    const vars = captureVars(() => null);
    const trend = buildGapTrendContract(
      () => false,
      () => PERMISSIVE_OVERTAKE_GATE,
      () => 30_000,
    );
    const threshold = buildGapThresholdContract(
      () => false,
      () => PERMISSIVE_OVERTAKE_GATE,
      () => 30_000,
    );
    const accepted = trendEvent("ahead", "closing");

    expect(whereOf(trend)(accepted as never)).toBe(true);
    // The accepted fire claims the shared window at its speak-time gate
    // (issue #1137); the next event is then rejected in `where:` on that
    // window — and another on the race-finished latch.
    expect(admitOf(trend)(gateCtx(accepted))).toBe(true);
    expect(whereOf(threshold)(thresholdEvent("behind") as never)).toBe(false);
    expect(
      whereOf(
        buildGapThresholdContract(
          () => true,
          () => PERMISSIVE_OVERTAKE_GATE,
          () => 0,
        ),
      )(thresholdEvent("behind") as never),
    ).toBe(false);

    // The queued fire still speaks the accepted event's side + direction.
    expect(vars.get("gap.line")!(fireOf(accepted))).toBe("pool:gap/ahead-closing");
  });

  it("keeps every scheduling field verbatim and carries no sequence — what is said is the voice script's", () => {
    const trend = buildGapTrendContract();
    const threshold = buildGapThresholdContract();

    expect(trend.id).toBe("pit-crew.gap-trend");
    expect(trend.when?.event).toBe("gap.trendChanged");
    expect(trend.weight).toBe(WEIGHT.CHATTER);
    expect(threshold.id).toBe("pit-crew.gap-threshold");
    expect(threshold.when?.event).toBe("gap.thresholdCrossed");
    expect(threshold.weight).toBe(WEIGHT.NORMAL);

    for (const c of [trend, threshold]) {
      expect("sequence" in c).toBe(false);
      expect(c.channel).toBe(AudioChannel.Voice);
      expect(c.bus).toBe(AudioBus.Voice);
      expect(c.base).toBe("voice/{voice}");
      expect(c.queueable).toBe(true);
      expect(c.family).toBe("gap");
      expect(c.frame).toBeUndefined();
      // The shared-cooldown claim is a speak-time gate since #1137, described
      // for the pack author reading a callout that sometimes says nothing.
      expect(c.speakGate?.description).toContain("gap cooldown");
    }
  });
});

/**
 * The two gap contracts, each with one event it fires on and the line that
 * event speaks — the caution cases below are run against both (issue #1171).
 */
const GAP_CONTRACT_CASES = [
  {
    id: "pit-crew.gap-trend",
    build: buildGapTrendContract,
    event: () => trendEvent("ahead", "closing"),
    line: `voice/${VOICE}/gap/ahead-closing-01.mp3`,
  },
  {
    id: "pit-crew.gap-threshold",
    build: buildGapThresholdContract,
    event: () => thresholdEvent("ahead"),
    line: `voice/${VOICE}/gap/threshold-ahead-01.mp3`,
  },
] as const;

describe.each(GAP_CONTRACT_CASES)("$id under a full-course caution (issue #1171)", ({ build, event }) => {
  let underCaution: boolean;
  let contract: ScenarioContract;

  beforeEach(() => {
    underCaution = false;
    contract = build(
      () => false,
      () => PERMISSIVE_OVERTAKE_GATE,
      () => 30_000,
      () => underCaution,
    );
  });

  it("where: refuses the event while the caution is out, and takes it again after the green", () => {
    underCaution = true;
    expect(whereOf(contract)(event() as never)).toBe(false);

    underCaution = false;
    expect(whereOf(contract)(event() as never)).toBe(true);
  });

  it("the speak-time gate refuses while the caution is out WITHOUT claiming the shared cooldown — the caution is asked first", () => {
    // The fire the `where:` cannot reach: accepted under green, waiting in
    // the bus's queue, and coming to speak behind the pace car. Asking the
    // caution after the claim would burn the window for a call nobody heard.
    underCaution = true;
    expect(admitOf(contract)(gateCtx(event()))).toBe(false);
    expect(canClaimGapCallout(Date.now(), 30_000)).toBe(true);

    // So the first call after the green speaks, and it is the one that
    // starts the window.
    underCaution = false;
    expect(whereOf(contract)(event() as never)).toBe(true);
    expect(admitOf(contract)(gateCtx(event()))).toBe(true);
    expect(canClaimGapCallout(Date.now(), 30_000)).toBe(false);
  });

  it("a line that was cut is not said again under the caution (issue #1995)", () => {
    const readmit = (caution: boolean): boolean | undefined =>
      build(
        () => false,
        () => null,
        () => 30_000,
        () => caution,
      ).speakGate?.readmit?.({ event: null, telemetry: null, data: null, now: Date.now(), vars: {} }, false);

    expect(readmit(false)).toBe(true);
    expect(readmit(true)).toBe(false);
  });

  it.each([
    ["threshold", { side: "ahead", thresholdSeconds: 1, gapSeconds: 0.9 }, 1.4, 1.6],
    ["closing", { side: "ahead", direction: "closing", gapSeconds: 3 }, 2, 3.6],
    ["opening", { side: "behind", direction: "opening", gapSeconds: 3 }, 4, 2.4],
  ] as const)("a %s line that was cut is said again only while the gap is what it says (issue #1995)", (...row) => {
    const [kind, said, holds, turned] = row;
    const event = kind === "threshold" ? "gap.thresholdCrossed" : "gap.trendChanged";
    const build = kind === "threshold" ? buildGapThresholdContract : buildGapTrendContract;
    const readmit = (gapSeconds: number | null): boolean | undefined => {
      const gaps = { ahead: null, behind: null, [said.side]: { carIdx: 7, gapSeconds, lapDelta: 0 } };
      const data = { ...said, carIdx: 7 };

      return build(undefined, undefined, undefined, undefined, () => gaps as never).speakGate?.readmit?.(
        { event: { event, timestamp: 0, telemetry: null, data }, telemetry: null, data, now: 0, vars: {} } as never,
        false,
      );
    };

    expect(readmit(holds)).toBe(true);
    expect(readmit(null), "not known").toBe(true);
    expect(readmit(turned)).toBe(false);
  });

  it("takes no caution resolver for a caution that is never out — the builder's default", () => {
    const plain = build(
      () => false,
      () => PERMISSIVE_OVERTAKE_GATE,
      () => 30_000,
    );

    expect(whereOf(plain)(event() as never)).toBe(true);
    expect(admitOf(plain)(gateCtx(event()))).toBe(true);
  });

  it("says in both published sentences that a caution silences it", () => {
    expect(contract.description).toContain("caution");
    expect(contract.speakGate?.description).toContain("caution");
  });
});

describe("the gap lines through the real script", () => {
  let bus: ReturnType<typeof createMockBus>;
  let audio: FakeAudio;
  let engine: IScenarioEngine;
  let currentGaps: LiveGaps | null;
  let cooldownMs: number;
  let underCaution: boolean;
  /** What the session spells for each `carIdx`; empty = every line numberless. */
  let carNumbers: Record<number, string>;

  function voicePaths(): string[] {
    return audio._played.filter((p) => p.channel === AudioChannel.Voice).map((p) => p.path);
  }

  beforeEach(() => {
    currentGaps = null;
    cooldownMs = 30_000;
    underCaution = false;
    carNumbers = {};
    bus = createMockBus();
    audio = createFakeAudio();
    engine = initializeAudioScenarios(bus, audio, manifest, mockLogger as never, () => VOICE);
    // The production order (`registerPitCrew`): vocabulary, contracts, script.
    registerGapVocabulary(
      engine,
      () => currentGaps,
      (carIdx) => carNumbers[carIdx] ?? null,
      { getCallDriversBy: () => "name", getDriverFirstName: () => null },
    );
    engine.defineContract(
      buildGapTrendContract(
        () => false,
        () => PERMISSIVE_OVERTAKE_GATE,
        () => cooldownMs,
        () => underCaution,
        () => currentGaps,
      ),
    );
    engine.defineContract(
      buildGapThresholdContract(
        () => false,
        () => PERMISSIVE_OVERTAKE_GATE,
        () => cooldownMs,
        () => underCaution,
        () => currentGaps,
      ),
    );
    engine.setScripts(new Map([[VOICE, GAP_SCRIPT]]));
  });

  afterEach(() => {
    _resetAudioScenarios();
    _resetSaidAboutCars();
    vi.clearAllMocks();
  });

  it("a trend flip plays the side/direction line and the live readout — 'Gap is' + 'one' + 'point six'", () => {
    currentGaps = liveGaps(1.55, null);
    bus.publishEvent("gap.trendChanged", trendEvent("ahead", "closing").data);
    flush(audio);

    expect(voicePaths()).toEqual([
      `voice/${VOICE}/gap/ahead-closing-01.mp3`,
      `voice/${VOICE}/gap/readout-intro-01.mp3`,
      `voice/${VOICE}/lap-time-second/1.mp3`,
      `voice/${VOICE}/lap-time-decimal/6.mp3`,
    ]);
  });

  describe("the shared record of what was said (issue #2110)", () => {
    const ahead = (): SimEventOf<"gap.trendChanged">["data"] => trendEvent("ahead", "closing").data;

    it("gets the gap the line said, for the car it named", () => {
      currentGaps = liveGaps(1.55, null);
      bus.publishEvent("gap.trendChanged", ahead());
      expect(lastSaid(3, "gap")?.value).toBe(1.6);

      flush(audio);
      expect(lastSaid(3, "gap")?.value).toBe(1.6);
      expect(lastSaid(5, "gap")).toBeNull();
    });

    it("gets nothing from a line without its readout: no readable gap, or no clip for the figure", () => {
      cooldownMs = 0;
      bus.publishEvent("gap.trendChanged", ahead());
      flush(audio);
      expect(lastSaid(3, "gap")).toBeNull();

      engine.setManifest({ ...manifest, clips: manifest.clips.filter((c) => !c.includes("lap-time-decimal/")) });
      currentGaps = liveGaps(1.55, null);
      bus.publishEvent("gap.trendChanged", ahead());
      flush(audio);
      expect(voicePaths()).toEqual(Array(2).fill(`voice/${VOICE}/gap/ahead-closing-01.mp3`));
      expect(lastSaid(3, "gap")).toBeNull();
    });

    it("takes the gap back from a line that was cut for good, and gets the new one from a line said again", () => {
      vi.useFakeTimers();
      onTestFinished(() => void vi.useRealTimers());

      const cut = (): void => {
        engine.fire("test.cut");
      };

      engine.defineScenario({
        id: "test.cut",
        channel: AudioChannel.Voice,
        bus: AudioBus.Voice,
        weight: WEIGHT.PROXIMITY,
        interrupt: true,
        frame: NO_FRAME,
        sequence: ["test/blocker.mp3"],
      });
      currentGaps = liveGaps(1.55, null);
      bus.publishEvent("gap.trendChanged", ahead());
      cut();
      currentGaps = liveGaps(1.2, null);
      flush(audio);
      vi.advanceTimersByTime(CUT_REPLAY.quietMs);
      flush(audio);
      expect(lastSaid(3, "gap")?.value).toBe(1.2);

      cooldownMs = 0;
      currentGaps = liveGaps(0.8, null);
      bus.publishEvent("gap.trendChanged", ahead());
      expect(lastSaid(3, "gap")?.value).toBe(0.8);
      engine.stopAll();
      expect(lastSaid(3, "gap")?.value).toBe(1.2);
    });
  });

  it("a line cut after its last clip was heard: it does not come back, and the gap it said stands (issue #1995)", () => {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());

    engine.defineScenario({
      id: "test.cut",
      channel: AudioChannel.Voice,
      bus: AudioBus.Voice,
      weight: WEIGHT.PROXIMITY,
      interrupt: true,
      frame: NO_FRAME,
      sequence: ["test/blocker.mp3"],
    });

    const clipsSaid = (): number => voicePaths().length;

    currentGaps = liveGaps(1.55, null);
    bus.publishEvent("gap.trendChanged", trendEvent("ahead", "closing").data);

    // To the closing tick: the line's four clips and the end of the last.
    for (let i = 0; clipsSaid() < 4 && i < 8; i++) {
      audio._triggerChannelEnd(clipsSaid() === 0 ? AudioChannel.SFX : AudioChannel.Voice);
    }

    expect(clipsSaid()).toBe(4);

    audio._triggerChannelEnd(AudioChannel.Voice);
    engine.fire("test.cut");
    flush(audio);
    vi.advanceTimersByTime(CUT_REPLAY.quietMs);
    flush(audio);

    expect(clipsSaid()).toBe(5);
    expect(lastSaid(3, "gap")?.value).toBe(1.6);
  });

  it("a threshold crossing plays the side's threshold line and says no gap (issue #2240)", () => {
    currentGaps = liveGaps(null, 0.9);
    bus.publishEvent("gap.thresholdCrossed", { ...thresholdEvent("behind").data, carIdx: 5 });
    flush(audio);

    expect(lastSaid(5, "gap")?.value, "it still counts as told").toBe(0.9);
    expect(voicePaths()).toEqual([
      `voice/${VOICE}/gap/threshold-behind-01.mp3`,
    ]);
  });

  it("names the car where the session can spell it: the lead-in, the number, then the readout of a trend line (issue #1172)", () => {
    carNumbers = { 3: "19", 5: "09" };
    cooldownMs = 0;
    currentGaps = liveGaps(1.55, 0.9);
    bus.publishEvent("gap.trendChanged", trendEvent("ahead", "closing").data);
    flush(audio);
    bus.publishEvent("gap.thresholdCrossed", { ...thresholdEvent("behind").data, carIdx: 5 });
    flush(audio);

    expect(voicePaths()).toEqual([
      `voice/${VOICE}/gap/ahead-closing-intro-01.mp3`,
      `voice/${VOICE}/car-number/19.mp3`,
      `voice/${VOICE}/gap/readout-intro-01.mp3`,
      `voice/${VOICE}/lap-time-second/1.mp3`,
      `voice/${VOICE}/lap-time-decimal/6.mp3`,
      `voice/${VOICE}/gap/threshold-behind-intro-01.mp3`,
      `voice/${VOICE}/car-number/09.mp3`,
    ]);
  });

  it("names the car and drops only the readout when the gap is not readable (issue #1172)", () => {
    carNumbers = { 3: "19" };
    bus.publishEvent("gap.trendChanged", trendEvent("ahead", "opening").data);
    flush(audio);

    expect(voicePaths()).toEqual([
      `voice/${VOICE}/gap/ahead-opening-intro-01.mp3`,
      `voice/${VOICE}/car-number/19.mp3`,
    ]);
  });

  it("a queued call is dropped when its car has left that side, and leaves the window free (issue #2230)", () => {
    carNumbers = { 3: "19", 5: "8" };
    currentGaps = liveGaps(0.9, null);
    engine.defineScenario({
      id: "test.blocker",
      channel: AudioChannel.Voice,
      bus: AudioBus.Voice,
      weight: WEIGHT.NORMAL,
      frame: NO_FRAME,
      sequence: ["test/blocker.mp3"],
    });
    engine.fire("test.blocker");
    bus.publishEvent("gap.thresholdCrossed", thresholdEvent("ahead").data);

    // Car 3 is passed while the line waits: car 5 is the one ahead now.
    currentGaps = { ahead: { carIdx: 5, gapSeconds: 6.4, lapDelta: 0, trend: null }, behind: null };
    flush(audio);

    expect(voicePaths()).toEqual(["test/blocker.mp3"]);
    expect(canClaimGapCallout(Date.now(), cooldownMs)).toBe(true);
  });

  it("a queued call is dropped when its car is on the other side and nobody took its place (issue #2230)", () => {
    carNumbers = { 3: "19" };
    currentGaps = liveGaps(0.9, null);
    engine.defineScenario({
      id: "test.blocker",
      channel: AudioChannel.Voice,
      bus: AudioBus.Voice,
      weight: WEIGHT.NORMAL,
      frame: NO_FRAME,
      sequence: ["test/blocker.mp3"],
    });
    engine.fire("test.blocker");
    bus.publishEvent("gap.thresholdCrossed", thresholdEvent("ahead").data);
    currentGaps = { ahead: null, behind: { carIdx: 3, gapSeconds: 0.5, lapDelta: 0, trend: null } };
    flush(audio);

    expect(voicePaths()).toEqual(["test/blocker.mp3"]);
  });

  it("skips the whole call for a number the voice has no clip for, never a readout without its line (issue #1172)", () => {
    carNumbers = { 3: "777" };
    currentGaps = liveGaps(1.55, null);
    bus.publishEvent("gap.trendChanged", trendEvent("ahead", "closing").data);
    flush(audio);

    expect(voicePaths()).toEqual([]);
    expect(canClaimGapCallout(Date.now(), cooldownMs)).toBe(true);
  });

  it("drops the whole readout clause and keeps the line when the gap is not readable — never 'Gap is' alone", () => {
    currentGaps = null;
    bus.publishEvent("gap.trendChanged", trendEvent("behind", "opening").data);
    flush(audio);

    expect(voicePaths()).toEqual([`voice/${VOICE}/gap/behind-opening-01.mp3`]);
  });

  // Both contracts are queueable and carry different weights. A threshold
  // fire (NORMAL) that could not take the bus waits in the bus's queue with
  // its own event; a trend fire (CHATTER) for the other side arrives
  // meanwhile and waits behind it — its `where:` ran after the threshold's.
  // A resolver reading a module-scope stash the `where:` wrote would speak
  // the later fire's side and car in BOTH lines; each fire's own `ctx.data`
  // cannot be repointed by another fire. (The shared cooldown is zeroed so
  // both are said; with it, the trend's gate would refuse the second.)
  it("two queued gap calls each speak their own side and car, the heavier first (issue #1185)", () => {
    cooldownMs = 0;
    currentGaps = {
      ahead: { carIdx: 3, gapSeconds: 0.9, lapDelta: 0, trend: null },
      behind: { carIdx: 5, gapSeconds: 1.2, lapDelta: 0, trend: null },
    };
    engine.defineScenario({
      id: "test.blocker",
      channel: AudioChannel.Voice,
      bus: AudioBus.Voice,
      weight: WEIGHT.NORMAL,
      frame: NO_FRAME,
      sequence: ["test/blocker.mp3"],
    });
    engine.fire("test.blocker");

    // Car A ahead crosses the threshold: equal weight, no interrupt — waits.
    bus.publishEvent("gap.thresholdCrossed", thresholdEvent("ahead").data);
    // Car B behind opens up: CHATTER, lighter — waits behind it.
    bus.publishEvent("gap.trendChanged", { ...trendEvent("behind", "opening").data, carIdx: 5 });
    flush(audio);

    expect(voicePaths()).toEqual([
      "test/blocker.mp3",
      `voice/${VOICE}/gap/threshold-ahead-01.mp3`,
      `voice/${VOICE}/gap/behind-opening-01.mp3`,
      `voice/${VOICE}/gap/readout-intro-01.mp3`,
      `voice/${VOICE}/lap-time-second/1.mp3`,
      `voice/${VOICE}/lap-time-decimal/2.mp3`,
    ]);
  });

  it("an aborted expansion leaves the shared cooldown unclaimed — the next genuine callout still speaks (issue #1137)", () => {
    // A script whose only step is a required readout var that resolves to
    // nothing: `where:` passes, the expansion then aborts. Before #1137 the
    // `where:` had already claimed the shared window and the next gap event
    // went unsaid for the whole cooldown.
    engine.setScripts(
      new Map([[VOICE, { ...GAP_SCRIPT, scenarios: { "pit-crew.gap-trend": { sequence: ["{{gap.second}}"] } } }]]),
    );
    currentGaps = null;
    bus.publishEvent("gap.trendChanged", trendEvent("ahead", "closing").data);
    flush(audio);

    expect(voicePaths()).toEqual([]);
    expect(canClaimGapCallout(Date.now(), cooldownMs)).toBe(true);

    // The callout a burned window would have silenced.
    engine.setScripts(new Map([[VOICE, GAP_SCRIPT]]));
    currentGaps = liveGaps(1.55, null);
    bus.publishEvent("gap.trendChanged", trendEvent("ahead", "closing").data);
    flush(audio);

    expect(voicePaths()).toEqual([
      `voice/${VOICE}/gap/ahead-closing-01.mp3`,
      `voice/${VOICE}/gap/readout-intro-01.mp3`,
      `voice/${VOICE}/lap-time-second/1.mp3`,
      `voice/${VOICE}/lap-time-decimal/6.mp3`,
    ]);
  });

  it("a deferred gap callout claims the shared window only when it finally speaks (issue #1137)", () => {
    currentGaps = liveGaps(1.55, null);
    engine.defineScenario({
      id: "test.blocker",
      channel: AudioChannel.Voice,
      bus: AudioBus.Voice,
      weight: WEIGHT.NORMAL,
      frame: NO_FRAME,
      sequence: ["test/blocker.mp3"],
    });
    engine.fire("test.blocker");

    // CHATTER behind a NORMAL line: `where:` passed, the fire waits — and the
    // window is still free, because only a fire that speaks claims it.
    bus.publishEvent("gap.trendChanged", trendEvent("ahead", "closing").data);
    expect(canClaimGapCallout(Date.now(), cooldownMs)).toBe(true);

    flush(audio);

    expect(voicePaths()).toEqual([
      "test/blocker.mp3",
      `voice/${VOICE}/gap/ahead-closing-01.mp3`,
      `voice/${VOICE}/gap/readout-intro-01.mp3`,
      `voice/${VOICE}/lap-time-second/1.mp3`,
      `voice/${VOICE}/lap-time-decimal/6.mp3`,
    ]);
    expect(canClaimGapCallout(Date.now(), cooldownMs)).toBe(false);
  });

  // Both checks, each proven by the fire only it can stop (issue #1171).
  describe.each(GAP_CONTRACT_CASES)("$id under a full-course caution (issue #1171)", ({ event, line }) => {
    /** Publish the contract's event, as the translator would. */
    function publish(): void {
      const ev = event();

      if (ev.event === "gap.trendChanged") bus.publishEvent("gap.trendChanged", ev.data);
      else bus.publishEvent("gap.thresholdCrossed", ev.data);
    }

    /** A NORMAL line that holds the Voice bus, so a gap fire has to wait in the queue. */
    function holdBus(): void {
      engine.defineScenario({
        id: "test.blocker",
        channel: AudioChannel.Voice,
        bus: AudioBus.Voice,
        weight: WEIGHT.NORMAL,
        frame: NO_FRAME,
        sequence: ["test/blocker.mp3"],
      });
      engine.fire("test.blocker");
    }

    it("speaks when no caution is out", () => {
      publish();
      flush(audio);

      expect(voicePaths()).toEqual([line]);
    });

    it("is silent while the caution is out and claims nothing — the first call after the green speaks", () => {
      underCaution = true;
      publish();
      flush(audio);

      expect(voicePaths()).toEqual([]);
      expect(canClaimGapCallout(Date.now(), cooldownMs)).toBe(true);

      underCaution = false;
      publish();
      flush(audio);

      expect(voicePaths()).toEqual([line]);
    });

    it("a fire arriving under the caution never enters the queue — it does not replay once the green is out", () => {
      // What the `where:` is for, and the gate cannot do: the fire is
      // refused at arrival, so it takes no place in the bus's queue. Had it
      // been queued, it would meet an open gate here and speak a gap that
      // was measured behind the pace car.
      holdBus();
      underCaution = true;
      publish();

      underCaution = false;
      flush(audio);

      expect(voicePaths()).toEqual(["test/blocker.mp3"]);
      expect(canClaimGapCallout(Date.now(), cooldownMs)).toBe(true);
    });

    it("a fire queued before the caution and replayed while it is out is refused by the gate, the cooldown unclaimed", () => {
      // What the gate is for, and the `where:` cannot do: the fire passed
      // its `where:` under green and waits behind a busy bus; the caution is
      // thrown before the bus idles, and a queued fire re-expands and meets
      // its gate, never its `where:`.
      holdBus();
      publish();

      underCaution = true;
      flush(audio);

      expect(voicePaths()).toEqual(["test/blocker.mp3"]);
      expect(canClaimGapCallout(Date.now(), cooldownMs)).toBe(true);

      // The call a burned window would have silenced: the first one after
      // the green.
      underCaution = false;
      publish();
      flush(audio);

      expect(voicePaths()).toEqual(["test/blocker.mp3", line]);
      expect(canClaimGapCallout(Date.now(), cooldownMs)).toBe(false);
    });

    it("a fire queued before the caution that replays after the green speaks — the gate reads the caution live", () => {
      holdBus();
      publish();

      // The caution comes and goes while the fire waits.
      underCaution = true;
      underCaution = false;
      flush(audio);

      expect(voicePaths()).toEqual(["test/blocker.mp3", line]);
      expect(canClaimGapCallout(Date.now(), cooldownMs)).toBe(false);
    });
  });

  it("plays inside the radio frame", () => {
    bus.publishEvent("gap.trendChanged", trendEvent("ahead", "opening").data);
    flush(audio);

    const all = audio._played.map((p) => p.path);

    expect(all[0]).toBe("sfx/IRD-tick-open.mp3");
    expect(all.at(-1)).toBe("sfx/IRD-tick-close.mp3");
    expect(voicePaths()).toEqual([`voice/${VOICE}/gap/ahead-opening-01.mp3`]);
  });

  it("publishes the nine vars, the three conditions and the one case with descriptions naming their groups, and nothing else", () => {
    const { vars, conds, cases } = engine.vocabulary();
    const gapVars = vars.filter((v) => v.name.startsWith("gap."));

    expect(gapVars.map((v) => v.name)).toEqual([
      "gap.carNumber",
      "gap.decimal",
      "gap.driverName",
      "gap.line",
      "gap.lineIntro",
      "gap.readoutIntro",
      "gap.second",
      "gap.thresholdIntro",
      "gap.thresholdLine",
    ]);
    expect(descriptionNamesGroup(gapVars.find((v) => v.name === "gap.carNumber")!.description, "car-number")).toBe(
      true,
    );
    // The lead-ins are a closed set, declared for `lint:pack` (#1718): exactly
    // the published `-intro` sources, less the readout's own.
    expect(gapVars.flatMap((v) => v.draws ?? [])).toEqual(
      GAP_CLIP_SOURCES.filter(({ base }) => base.endsWith("-intro") && base !== "readout-intro"),
    );
    expect(gapVars.find((v) => v.name === "gap.second")?.description).toContain("lap-time-second");
    expect(gapVars.find((v) => v.name === "gap.decimal")?.description).toContain("lap-time-decimal");

    for (const v of gapVars) expect(v.description.length, v.name).toBeGreaterThan(0);

    const gapConds = conds.filter((c) => c.name.startsWith("gap."));

    expect(gapConds.map((c) => c.name)).toEqual(["gap.hasCarNumber", "gap.hasDriverName", "gap.hasGap"]);
    expect(gapConds[0].description).toContain("gap.carNumber");

    const gapCases = cases.filter((c) => c.name.startsWith("gap."));

    expect(gapCases.map((c) => c.name)).toEqual(["gap.change"]);
    expect(Object.keys(gapCases[0].keys)).toEqual([
      "ahead-closing",
      "ahead-opening",
      "behind-closing",
      "behind-opening",
    ]);
  });

  it("compiles for the test voice with nothing skipped — the fragment resolves within the script", () => {
    expect(mockLogger.warn).not.toHaveBeenCalled();
    expect(mockLogger.error).not.toHaveBeenCalled();
  });
});

// The caution resolver reaches the two builders through `registerPitCrew`,
// not through the family — so this one case registers the whole catalog, as
// the plugins do, and drives it with the dep the plugins wire.
describe("the gap contracts through the catalog's registration (issue #1171)", () => {
  let bus: ReturnType<typeof createMockBus>;
  let audio: FakeAudio;
  let underCaution: boolean;
  let carNumber: string | null;

  function voicePaths(): string[] {
    return audio._played.filter((p) => p.channel === AudioChannel.Voice).map((p) => p.path);
  }

  beforeEach(() => {
    underCaution = false;
    carNumber = null;
    bus = createMockBus();
    audio = createFakeAudio();

    const engine = initializeAudioScenarios(bus, audio, manifest, mockLogger as never, () => VOICE);

    registerPitCrew(bus, {
      logger: mockLogger as never,
      // Zeroed so the two contracts can be heard back to back.
      getGapCooldownMs: () => 0,
      getUnderFullCourseCaution: () => underCaution,
      getCarNumber: () => carNumber,
    });
    engine.setScripts(new Map([[VOICE, GAP_SCRIPT]]));
  });

  afterEach(() => {
    _resetAudioScenarios();
    _resetRadarEngine();
    _resetSpotterEngine();
    _resetPitSpeedingEngine();
    _resetPitExitCueEngine();
    _resetLimiterCueEngine();
    vi.clearAllMocks();
  });

  it("both name the car the plugin's car-number reader spells (issue #1172)", () => {
    carNumber = "8";
    bus.publishEvent("gap.trendChanged", trendEvent("behind", "closing").data);
    flush(audio);
    bus.publishEvent("gap.thresholdCrossed", thresholdEvent("behind").data);
    flush(audio);

    expect(voicePaths()).toEqual([
      `voice/${VOICE}/gap/behind-closing-intro-01.mp3`,
      `voice/${VOICE}/car-number/8.mp3`,
      `voice/${VOICE}/gap/threshold-behind-intro-01.mp3`,
      `voice/${VOICE}/car-number/8.mp3`,
    ]);
  });

  it("both are silent while the plugin's caution resolver says one is out, and speak once it does not", () => {
    underCaution = true;
    bus.publishEvent("gap.trendChanged", trendEvent("ahead", "closing").data);
    flush(audio);
    bus.publishEvent("gap.thresholdCrossed", thresholdEvent("ahead").data);
    flush(audio);

    expect(voicePaths()).toEqual([]);

    underCaution = false;
    bus.publishEvent("gap.trendChanged", trendEvent("ahead", "closing").data);
    flush(audio);
    bus.publishEvent("gap.thresholdCrossed", thresholdEvent("ahead").data);
    flush(audio);

    expect(voicePaths()).toEqual([
      `voice/${VOICE}/gap/ahead-closing-01.mp3`,
      `voice/${VOICE}/gap/threshold-ahead-01.mp3`,
    ]);
  });
});

describe("the bundled script's gap entries (issue #1065)", () => {
  it("scripts both contracts with a comment, a Gaps harness route and a sequence", () => {
    for (const id of GAP_SCENARIO_IDS) {
      const entry = SCRIPT.scenarios[id];

      expect(entry, `no script entry for ${id}`).toBeDefined();
      expect(entry.comment?.length ?? 0, `${id}: comment`).toBeGreaterThan(0);
      expect(entry.test, `${id}: test`).toMatch(/^Harness → Gaps → /);
      expect(entry.skip).toBeUndefined();
      expect(entry.sequence?.length ?? 0, `${id}: sequence`).toBeGreaterThan(0);
    }
  });

  it("both entries fall back from the name to the number and the numberless line; the trend line then says the gap as ONE optional clause", () => {
    const [trend] = SCRIPT.scenarios["pit-crew.gap-trend"].sequence as { else: unknown[] }[];
    const [threshold] = SCRIPT.scenarios["pit-crew.gap-threshold"].sequence as { else: unknown[] }[];

    expect(trend.else).toEqual(["@gap-trend-number"]);
    expect(SCRIPT.fragments?.["gap-trend-number"].sequence).toEqual([
      { if: "gap.hasCarNumber", then: ["{{gap.lineIntro}}", "{{gap.carNumber}}"], else: ["{{gap.line}}"] },
      "@gap-readout",
    ]);
    expect(threshold.else).toEqual([
      {
        if: "gap.hasCarNumber",
        then: ["{{gap.thresholdIntro}}", "{{gap.carNumber}}"],
        else: ["{{gap.thresholdLine}}"],
      },
    ]);

    const fragment = SCRIPT.fragments?.["gap-readout"];

    expect(fragment?.comment?.length ?? 0).toBeGreaterThan(0);
    expect(fragment?.sequence).toEqual([
      { optional: ["{{gap.readoutIntro}}", "{{gap.second}}", "{{gap.decimal}}"] },
    ]);
  });

  it("references only the names this family registers, its two fragments, and by pool only the words after a name", () => {
    const refs = familyReferences(GAP_SCRIPT);

    expect(refs.vars).toEqual([
      "gap.carNumber",
      "gap.decimal",
      "gap.driverName",
      "gap.line",
      "gap.lineIntro",
      "gap.readoutIntro",
      "gap.second",
      "gap.thresholdIntro",
      "gap.thresholdLine",
    ]);
    expect(refs.pools).toEqual([
      "briefing/is-ahead-catching",
      "briefing/is-behind-pulling-away",
      "briefing/is-catching",
      "briefing/is-pulling-away",
      "briefing/is-right-behind",
      "briefing/is-right-in-front",
    ]);
    expect(refs.conds).toEqual(["gap.hasCarNumber", "gap.hasDriverName"]);
    expect(refs.cases.map((c) => (typeof c === "string" ? c : (c as { name: string }).name))).toContain("gap.change");
    expect(refs.includes).toEqual(["gap-readout", "gap-trend-number"]);
    expect(refs.fragments).toEqual(["gap-readout", "gap-trend-number"]);
    expect(refs.frames).toEqual([]);
  });

  it("the published clip sources are the gap group's thirteen bases, and every one has a clip in the bundled voice", () => {
    expect(GAP_CLIP_SOURCES.map(({ group, base }) => `${group}/${base}`).sort()).toEqual([
      "gap/ahead-closing",
      "gap/ahead-closing-intro",
      "gap/ahead-opening",
      "gap/ahead-opening-intro",
      "gap/behind-closing",
      "gap/behind-closing-intro",
      "gap/behind-opening",
      "gap/behind-opening-intro",
      "gap/readout-intro",
      "gap/threshold-ahead",
      "gap/threshold-ahead-intro",
      "gap/threshold-behind",
      "gap/threshold-behind-intro",
    ]);

    for (const { group, base } of GAP_CLIP_SOURCES) {
      const pattern = poolMemberPattern(group, base);

      expect(
        MANIFEST.clips.some((clip) => pattern.exec(clip)?.[1] === BUNDLED_VOICE),
        `no voice/${BUNDLED_VOICE}/${group}/${base}(-NN).mp3 in manifest.json`,
      ).toBe(true);
    }
  });
});

describe("catalog wiring", () => {
  it("maps every contract id to a callout id", () => {
    expect(SCENARIO_ID_TO_GAP_ID["pit-crew.gap-trend"]).toBe("trend");
    expect(SCENARIO_ID_TO_GAP_ID["pit-crew.gap-threshold"]).toBe("threshold");
  });
});
