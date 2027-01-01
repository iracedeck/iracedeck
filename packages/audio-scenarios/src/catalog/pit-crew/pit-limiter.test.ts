/**
 * Pit-limiter contracts: their `where:` predicates, the speak-time gates the
 * bundled script wraps the two delayed warnings in, and the script itself
 * (issue #1051; scripted since #1065).
 *
 * Two contracts of behaviour live here.
 *
 * The equipment gate (issue #639): on a car with no pit limiter
 * (`dcPitSpeedLimiterToggle` absent ⇒ `hasPitLimiter` false), none of them fire.
 * Since #1051 that is not merely suppression — the no-limiter car gets its own
 * family instead, so the complementary half of this contract lives in
 * `no-limiter.test.ts`, which asserts the two partition the field rather than
 * leaving a gap.
 *
 * The telemetry SOURCE (issue #1051): `LIMITER_ON_TRACK` and `LIMITER_MISSING`
 * are `triggerDelay` contracts whose predicates read `getLatestTelemetry()`
 * rather than the event envelope, because the interpreter re-runs `where:`
 * after the delay with the ORIGINAL envelope — whose telemetry was captured
 * before the window. So the tests below drive the LIVE snapshot, and hand the
 * envelope a contradicting one wherever the two could be confused: a predicate
 * "simplified" back to `e.telemetry` fails them. The same predicates are the
 * `limiter.still*` conditions the script wraps each body in, so the
 * fire-through cases prove the gate holds at speak time too. The end-to-end
 * half with the real registration (opt-ins, the family split) lives in
 * `register-pit-crew.test.ts`.
 *
 * The engaged SIGNAL (issue #1548): "engaged" is the
 * `EngineWarnings.PitSpeedLimiter` bit the translator emits `limiter.missing`
 * from, never the `dcPitSpeedLimiterToggle` value. The fixtures below set both
 * in agreement, as a car normally reports them; the #1548 cases pull them
 * apart, so a gate that reads the toggle again fails them.
 */
import manifestJson from "@iracedeck/audio-assets/manifest.json" with { type: "json" };
import defaultScript from "@iracedeck/audio-assets/voice/default/callouts.json" with { type: "json" };
import { AudioBus, AudioChannel } from "@iracedeck/audio-service";
import { createFakeAudio, type FakeAudio } from "@iracedeck/audio-service/testing";
import { type CalloutScript } from "@iracedeck/callout-script";
import type { IEventBus, PitReadbackSnapshot, SimEventMap, SimEventName, SimEventOf } from "@iracedeck/event-bus";
import { EngineWarnings, type TelemetryData } from "@iracedeck/iracing-sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ScenarioContract } from "../../dsl.js";
import { WEIGHT } from "../../dsl.js";
import type { AudioAssetsManifest, IScenarioEngine } from "../../interpreter.js";
import { _resetAudioScenarios, initializeAudioScenarios, poolMemberPattern } from "../../interpreter.js";
import { familyReferences, frameFragments } from "./family-references.test-util.js";
import { PIT_ENTRY_ENDS_ON } from "./pit-entry-end.js";
import {
  buildPitLimiter,
  LIMITER_MISSING_DELAY_MS,
  LIMITER_ON_TRACK_DELAY_MS,
  LIMITER_SPEEDING,
  PIT_LIMITER_CLIP_SOURCES,
  PIT_LIMITER_SCENARIO_IDS,
} from "./pit-limiter.js";

// Live-telemetry feed for the two delayed predicates, mirroring how
// `flag-alerts.test.ts` drives its speak-time `Furled` gate. `null` (the
// default) is "no live signal", which every predicate here must read as "cannot
// see the car" and stay silent on.
const mockLatestTelemetry = vi.fn((): unknown => null);

// The family's one sim read (#1378), handed to the one build every test below
// inspects and registers — the stub above, switched per case.
// The translator's pit-stall answer (#1742): `null` (the default) is unknown.
const mockPlayerInPitStall = vi.fn((): boolean | null => null);

// The readback snapshot's two limiter fields, which the entry reminder reads
// (#2157): `null` (the default) is no snapshot yet.
let limiterSnapshot: Pick<PitReadbackSnapshot, "hasPitLimiter" | "limiterEngaged"> | null = null;

const PIT_LIMITER = buildPitLimiter({
  getLatestTelemetry: () => mockLatestTelemetry() as TelemetryData | null,
  getPlayerInPitStall: () => mockPlayerInPitStall(),
  getReadbackSnapshot: () => limiterSnapshot as PitReadbackSnapshot | null,
});
const PIT_LIMITER_CONTRACTS = PIT_LIMITER.contracts;

function limiterContract(id: string): ScenarioContract {
  const found = PIT_LIMITER_CONTRACTS.find((c) => c.id === id);

  if (!found) throw new Error(`no pit-limiter contract "${id}"`);

  return found;
}

const LIMITER_ON_TRACK = limiterContract("pit-crew.limiter-on-track");
const LIMITER_MISSING = limiterContract("pit-crew.limiter-missing");
const LIMITER_ENTRY = limiterContract("pit-crew.limiter-entry");
const LIMITER_DROPPED = limiterContract("pit-crew.limiter-dropped");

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
  publishEvent: <T extends SimEventName>(name: T, data: SimEventMap[T]["data"], telemetry?: unknown) => void;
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
    publishEvent<T extends SimEventName>(name: T, data: SimEventMap[T]["data"], telemetry: unknown = null) {
      this.publish({ event: name, timestamp: Date.now(), telemetry, data: data as never } as SimEventOf<SimEventName>);
    },
  };
}

function flush(audio: FakeAudio, iterations = 30): void {
  for (let i = 0; i < iterations; i++) {
    audio._triggerChannelEnd(AudioChannel.Voice);
    audio._triggerChannelEnd(AudioChannel.SFX);
  }
}

const WITH_LIMITER: Partial<TelemetryData> = { dcPitSpeedLimiterToggle: false };
const NO_LIMITER: Partial<TelemetryData> = {};

// Live snapshots for the two delayed contracts. `hasPitLimiter` tests for the
// PRESENCE of `dcPitSpeedLimiterToggle`, never its value, so all of these are
// equipped cars. Engaged is the `EngineWarnings` bit (issue #1548); the toggle
// agrees with it here, as it does when a car reports both.
const ENGAGED = { EngineWarnings: EngineWarnings.PitSpeedLimiter, dcPitSpeedLimiterToggle: true } as const;
const DISENGAGED = { EngineWarnings: 0, dcPitSpeedLimiterToggle: false } as const;
const ENGAGED_OFF_PIT_ROAD: Partial<TelemetryData> = { ...ENGAGED, OnPitRoad: false };
const DISENGAGED_OFF_PIT_ROAD: Partial<TelemetryData> = { ...DISENGAGED, OnPitRoad: false };
const ENGAGED_ON_PIT_ROAD: Partial<TelemetryData> = { ...ENGAGED, OnPitRoad: true };
const DISENGAGED_ON_PIT_ROAD: Partial<TelemetryData> = { ...DISENGAGED, OnPitRoad: true };

// The two signals pulled apart (issue #1548). TOGGLE_ONLY: the driver control
// reads on while the limiter is not limiting — the state that fired "turn it
// off" after a pit exit with the limiter never engaged. BIT_ONLY: the limiter
// is limiting while the control reads off, as when iRacing's pit-limiter
// helper engages it on its own.
const TOGGLE_ONLY = { EngineWarnings: 0, dcPitSpeedLimiterToggle: true } as const;
const BIT_ONLY = { EngineWarnings: EngineWarnings.PitSpeedLimiter, dcPitSpeedLimiterToggle: false } as const;
const TOGGLE_ONLY_OFF_PIT_ROAD: Partial<TelemetryData> = { ...TOGGLE_ONLY, OnPitRoad: false };
const BIT_ONLY_OFF_PIT_ROAD: Partial<TelemetryData> = { ...BIT_ONLY, OnPitRoad: false };
const TOGGLE_ONLY_ON_PIT_ROAD: Partial<TelemetryData> = { ...TOGGLE_ONLY, OnPitRoad: true };
const BIT_ONLY_ON_PIT_ROAD: Partial<TelemetryData> = { ...BIT_ONLY, OnPitRoad: true };

function envelope(event: string, data: unknown, telemetry: Partial<TelemetryData> | null): SimEventOf<SimEventName> {
  return { event, timestamp: 0, telemetry, data } as unknown as SimEventOf<SimEventName>;
}

function fires(contract: ScenarioContract, env: SimEventOf<SimEventName>): boolean {
  const where = contract.when?.where;

  if (!where) throw new Error(`${contract.id} is expected to have a where predicate`);

  return where(env);
}

/**
 * Evaluate a delayed predicate against a live snapshot.
 *
 * The envelope deliberately carries a snapshot the predicate must IGNORE:
 * `null` telemetry, which every predicate here treats as "cannot see the car,
 * stay silent". So an `e.telemetry`-reading predicate can only ever return
 * false through this helper, and each `toBe(true)` below is an assertion about
 * the source as much as about the condition.
 */
function firesLive(contract: ScenarioContract, event: string, live: Partial<TelemetryData> | null): boolean {
  mockLatestTelemetry.mockReturnValue(live);

  return fires(contract, envelope(event, {}, null));
}

/** Whether the contract's speak-time gate lets it speak, on this live snapshot. */
function admits(contract: ScenarioContract, live: Partial<TelemetryData> | null): boolean {
  const gate = contract.speakGate;

  if (!gate) throw new Error(`${contract.id} is expected to have a speakGate`);

  mockLatestTelemetry.mockReturnValue(live);

  return gate.admit({} as never);
}

const VOICE = "luca";

/**
 * One clip per source for the test voice, so a pool draw is deterministic and
 * a played path names its pool — plus one clip for the test-only blocker line
 * the deferral cases hold the bus with.
 */
const manifest: AudioAssetsManifest = {
  clips: [
    "sfx/IRD-tick-open.mp3",
    "sfx/IRD-tick-close.mp3",
    "sfx/IRD-ambient-pit.mp3",
    ...PIT_LIMITER_CLIP_SOURCES.map(({ group, base }) => `voice/${VOICE}/${group}/${base}-01.mp3`),
    `voice/${VOICE}/blocker/line-01.mp3`,
    // The bundled `radio` frame's cut tail (issue #1407) draws from this pool.
    `voice/${VOICE}/radio/never-mind-01.mp3`,
  ],
  ambientLoop: "sfx/IRD-ambient-pit.mp3",
  ticks: { open: "sfx/IRD-tick-open.mp3", close: "sfx/IRD-tick-close.mp3" },
};

/** The bundled voice's script, verbatim. The JSON import types `schema` as `number`, hence the cast. */
const SCRIPT = defaultScript as CalloutScript;

/**
 * The bundled script narrowed to the family's own entries (and to no
 * fragments — none of them includes one). The engine here registers the
 * pit-limiter family ALONE, and an entry for a contract it does not hold
 * would be a `no contract` warn.
 */
const PIT_LIMITER_SCRIPT: CalloutScript = {
  ...SCRIPT,
  scenarios: Object.fromEntries(PIT_LIMITER_SCENARIO_IDS.map((id) => [id, SCRIPT.scenarios[id]])),
  fragments: frameFragments(SCRIPT),
};

/** The bundled manifest, for the clip-existence half of the sources check. */
const MANIFEST = manifestJson as AudioAssetsManifest;
const BUNDLED_VOICE = "default";

beforeEach(() => {
  mockLatestTelemetry.mockReturnValue(null);
  mockPlayerInPitStall.mockReturnValue(null);
});

describe("pit-limiter where: predicates — no-limiter suppression (issue #639)", () => {
  describe("LIMITER_ON_TRACK (pitLane.exited, delayed)", () => {
    it("fires on a limiter-equipped car still holding the limiter out on track", () => {
      expect(firesLive(LIMITER_ON_TRACK, "pitLane.exited", ENGAGED_OFF_PIT_ROAD)).toBe(true);
    });

    it("does NOT fire on a car with no pit limiter", () => {
      expect(firesLive(LIMITER_ON_TRACK, "pitLane.exited", { ...NO_LIMITER, OnPitRoad: false })).toBe(false);
    });

    it("does NOT fire once the limiter is disengaged", () => {
      expect(firesLive(LIMITER_ON_TRACK, "pitLane.exited", DISENGAGED_OFF_PIT_ROAD)).toBe(false);
    });

    it("does NOT fire while still on pit road (expected behaviour, even with a limiter)", () => {
      expect(firesLive(LIMITER_ON_TRACK, "pitLane.exited", ENGAGED_ON_PIT_ROAD)).toBe(false);
    });

    it("does NOT fire when live telemetry is unknown", () => {
      expect(firesLive(LIMITER_ON_TRACK, "pitLane.exited", null)).toBe(false);
    });

    // The source assertion stated head-on: the envelope says everything the
    // callout wants to hear, while the live snapshot says the driver has
    // already switched the limiter off. Reading the envelope scolds that driver.
    it("reads the LIVE snapshot, not the envelope's stale one", () => {
      mockLatestTelemetry.mockReturnValue(DISENGAGED_OFF_PIT_ROAD);

      expect(fires(LIMITER_ON_TRACK, envelope("pitLane.exited", {}, ENGAGED_OFF_PIT_ROAD))).toBe(false);
    });
  });

  describe("LIMITER_MISSING (limiter.missing, delayed)", () => {
    it("fires on a limiter-equipped car still on pit road without it engaged", () => {
      expect(firesLive(LIMITER_MISSING, "limiter.missing", DISENGAGED_ON_PIT_ROAD)).toBe(true);
    });

    it("does NOT fire on a car with no pit limiter", () => {
      expect(firesLive(LIMITER_MISSING, "limiter.missing", { ...NO_LIMITER, OnPitRoad: true })).toBe(false);
    });

    it("does NOT fire once the limiter is engaged — the earlier nudge was heeded", () => {
      expect(firesLive(LIMITER_MISSING, "limiter.missing", ENGAGED_ON_PIT_ROAD)).toBe(false);
    });

    it("does NOT fire once the car has left pit road", () => {
      expect(firesLive(LIMITER_MISSING, "limiter.missing", DISENGAGED_OFF_PIT_ROAD)).toBe(false);
    });

    it("does NOT fire when live telemetry is unknown", () => {
      expect(firesLive(LIMITER_MISSING, "limiter.missing", null)).toBe(false);
    });

    // Mirror of the LIMITER_ON_TRACK case above: the envelope still shows the
    // limiter off on pit road, the live snapshot shows it engaged.
    it("reads the LIVE snapshot, not the envelope's stale one", () => {
      mockLatestTelemetry.mockReturnValue(ENGAGED_ON_PIT_ROAD);

      expect(fires(LIMITER_MISSING, envelope("limiter.missing", {}, DISENGAGED_ON_PIT_ROAD))).toBe(false);
    });
  });

  // The two undelayed contracts, which read the envelope and only the envelope.
  describe.each([
    ["LIMITER_DROPPED", LIMITER_DROPPED, "limiter.dropped"],
    ["LIMITER_SPEEDING", LIMITER_SPEEDING, "limiter.speeding"],
  ] as const)("%s (%s)", (_name, contract, event) => {
    it("fires on a limiter-equipped car", () => {
      expect(fires(contract, envelope(event, {}, WITH_LIMITER))).toBe(true);
    });

    it("does NOT fire on a car with no pit limiter", () => {
      expect(fires(contract, envelope(event, {}, NO_LIMITER))).toBe(false);
    });

    it("does NOT fire when telemetry is null", () => {
      expect(fires(contract, envelope(event, {}, null))).toBe(false);
    });
  });
});

// Issue #1548: the two delayed re-checks read the `EngineWarnings` bit — the
// signal the translator reads when it emits `limiter.missing` — not the
// `dcPitSpeedLimiterToggle` value. Each re-check is the `where:`, the
// contract's `speakGate` and a published condition, so all three are asserted.
describe("pit-limiter delayed re-checks read the engaged bit, not the toggle value (issue #1548)", () => {
  it("limiter-on-track: bit clear, toggle on, off pit road — does NOT fire and its gate refuses", () => {
    expect(firesLive(LIMITER_ON_TRACK, "pitLane.exited", TOGGLE_ONLY_OFF_PIT_ROAD)).toBe(false);
    expect(admits(LIMITER_ON_TRACK, TOGGLE_ONLY_OFF_PIT_ROAD)).toBe(false);
  });

  it("limiter-on-track: bit set, toggle off, off pit road — fires and its gate admits", () => {
    expect(firesLive(LIMITER_ON_TRACK, "pitLane.exited", BIT_ONLY_OFF_PIT_ROAD)).toBe(true);
    expect(admits(LIMITER_ON_TRACK, BIT_ONLY_OFF_PIT_ROAD)).toBe(true);
  });

  it("limiter-missing: bit clear, toggle on, on pit road — fires and its gate admits", () => {
    expect(firesLive(LIMITER_MISSING, "limiter.missing", TOGGLE_ONLY_ON_PIT_ROAD)).toBe(true);
    expect(admits(LIMITER_MISSING, TOGGLE_ONLY_ON_PIT_ROAD)).toBe(true);
  });

  it("limiter-missing: bit set, toggle off, on pit road — silent", () => {
    expect(firesLive(LIMITER_MISSING, "limiter.missing", BIT_ONLY_ON_PIT_ROAD)).toBe(false);
    expect(admits(LIMITER_MISSING, BIT_ONLY_ON_PIT_ROAD)).toBe(false);
  });

  // The translator's limiter diff says nothing in the pit stall; the gate
  // does not either, so a missing warning queued before the car stopped
  // cannot drain at a car sitting in its box.
  it("limiter-missing: bit clear in the pit stall — does NOT fire and its gate refuses", () => {
    // The fixture carries no `PlayerCarInPitStall`: the stall is the
    // translator's answer (#1742), so a gate reading the raw field instead
    // would admit here.
    expect(DISENGAGED_ON_PIT_ROAD).not.toHaveProperty("PlayerCarInPitStall");
    mockPlayerInPitStall.mockReturnValue(true);

    expect(firesLive(LIMITER_MISSING, "limiter.missing", DISENGAGED_ON_PIT_ROAD)).toBe(false);
    expect(admits(LIMITER_MISSING, DISENGAGED_ON_PIT_ROAD)).toBe(false);
  });

  it.each([false, null])(
    "limiter-missing: bit clear on pit road with the stall answer %s — fires and its gate admits",
    (answer) => {
      mockPlayerInPitStall.mockReturnValue(answer);

      expect(firesLive(LIMITER_MISSING, "limiter.missing", DISENGAGED_ON_PIT_ROAD)).toBe(true);
      expect(admits(LIMITER_MISSING, DISENGAGED_ON_PIT_ROAD)).toBe(true);
    },
  );

  it("the published conditions read the bit too", () => {
    const conds = new Map<string, () => boolean>();
    const defineCond = (name: string, fn: () => boolean): void => {
      conds.set(name, fn);
    };

    PIT_LIMITER.registerVocabulary({ defineCond } as never);

    mockLatestTelemetry.mockReturnValue(TOGGLE_ONLY_OFF_PIT_ROAD);
    expect(conds.get("limiter.stillEngagedOffPitRoad")?.()).toBe(false);
    mockLatestTelemetry.mockReturnValue(BIT_ONLY_OFF_PIT_ROAD);
    expect(conds.get("limiter.stillEngagedOffPitRoad")?.()).toBe(true);

    mockLatestTelemetry.mockReturnValue(TOGGLE_ONLY_ON_PIT_ROAD);
    expect(conds.get("limiter.stillMissingOnPitRoad")?.()).toBe(true);
    mockLatestTelemetry.mockReturnValue(BIT_ONLY_ON_PIT_ROAD);
    expect(conds.get("limiter.stillMissingOnPitRoad")?.()).toBe(false);
  });

  it("a car without a limiter stays silent whatever the bit says (issue #639)", () => {
    const engagedWithoutLimiter = { EngineWarnings: EngineWarnings.PitSpeedLimiter, OnPitRoad: false };
    const clearWithoutLimiter = { EngineWarnings: 0, OnPitRoad: true };

    expect(firesLive(LIMITER_ON_TRACK, "pitLane.exited", engagedWithoutLimiter)).toBe(false);
    expect(firesLive(LIMITER_MISSING, "limiter.missing", clearWithoutLimiter)).toBe(false);
  });
});

describe("limiter-entry reads the readback snapshot (issue #2157)", () => {
  afterEach(() => {
    limiterSnapshot = null;
  });

  it.each([
    { name: "a limiter that is off", snapshot: { hasPitLimiter: true, limiterEngaged: false }, due: true },
    { name: "a limiter that is on", snapshot: { hasPitLimiter: true, limiterEngaged: true }, due: false },
    { name: "a car without one", snapshot: { hasPitLimiter: false, limiterEngaged: false }, due: false },
    { name: "no snapshot yet", snapshot: null, due: false },
  ])("$name: due $due, and its gate says the same", ({ snapshot, due }) => {
    limiterSnapshot = snapshot;

    // The envelope's telemetry shows a limiter that is off, which must not decide it.
    expect(fires(LIMITER_ENTRY, envelope("pitLane.approaching", {}, DISENGAGED_OFF_PIT_ROAD))).toBe(due);
    expect(admits(LIMITER_ENTRY, DISENGAGED_OFF_PIT_ROAD)).toBe(due);
  });

  it("is not said to a car standing in its pit stall", () => {
    limiterSnapshot = { hasPitLimiter: true, limiterEngaged: false };
    mockPlayerInPitStall.mockReturnValue(true);

    expect(admits(LIMITER_ENTRY, DISENGAGED_OFF_PIT_ROAD)).toBe(false);
    mockPlayerInPitStall.mockReturnValue(null);
  });
});

describe("limiter-dropped is asked again when it speaks (issue #2157)", () => {
  afterEach(() => {
    mockPlayerInPitStall.mockReturnValue(null);
  });

  it.each([
    { name: "still off on pit road", live: DISENGAGED_ON_PIT_ROAD, said: true },
    { name: "back on", live: ENGAGED_ON_PIT_ROAD, said: false },
    { name: "off pit road", live: DISENGAGED_OFF_PIT_ROAD, said: false },
    { name: "no telemetry", live: null, said: false },
  ])("$name: said $said", ({ live, said }) => {
    expect(admits(LIMITER_DROPPED, live)).toBe(said);
  });

  it("is not said to a car in its stall", () => {
    mockPlayerInPitStall.mockReturnValue(true);
    expect(admits(LIMITER_DROPPED, DISENGAGED_ON_PIT_ROAD)).toBe(false);
  });
});

describe("a limiter line that was cut and comes back (issue #2157)", () => {
  it.each([LIMITER_ENTRY, LIMITER_MISSING, LIMITER_DROPPED])(
    "$id: only while it is still true, and never once heard in full",
    (contract) => {
      const readmit = contract.speakGate?.readmit;

      if (!readmit) throw new Error(`${contract.id} is expected to have a readmit`);

      const ctx = { telemetry: null } as unknown as Parameters<typeof readmit>[0];

      limiterSnapshot = { hasPitLimiter: true, limiterEngaged: false };
      mockLatestTelemetry.mockReturnValue(DISENGAGED_ON_PIT_ROAD);
      expect(readmit(ctx, false)).toBe(true);
      expect(readmit(ctx, true)).toBe(false);

      limiterSnapshot = { hasPitLimiter: true, limiterEngaged: true };
      mockLatestTelemetry.mockReturnValue(ENGAGED_ON_PIT_ROAD);
      expect(readmit(ctx, false)).toBe(false);

      limiterSnapshot = null;
    },
  );
});

describe("PIT_LIMITER_CONTRACTS structure (issue #1065)", () => {
  it("defines the five contracts, in the published order", () => {
    expect(PIT_LIMITER_SCENARIO_IDS).toEqual([
      "pit-crew.limiter-on-track",
      "pit-crew.limiter-entry",
      "pit-crew.limiter-missing",
      "pit-crew.limiter-dropped",
      "pit-crew.limiter-speeding",
    ]);
    expect(PIT_LIMITER_CONTRACTS.map((c) => c.id)).toEqual(PIT_LIMITER_SCENARIO_IDS);
  });

  it("keeps every scheduling field verbatim — the legacy `pit-crew` base included — and carries no sequence", () => {
    for (const c of PIT_LIMITER_CONTRACTS) {
      expect(c.channel).toBe(AudioChannel.Voice);
      expect(c.bus).toBe(AudioBus.Voice);
      expect(c.base).toBe("pit-crew");
      expect(c.family).toBe("limiter");
      expect(c.frame).toBeUndefined();
      expect("sequence" in c).toBe(false);
    }

    // Every line but the one after the exit is urgent: just below the flags,
    // cutting in, and past the spotter's hold (issue #2157).
    for (const c of [LIMITER_ENTRY, LIMITER_MISSING, LIMITER_DROPPED, LIMITER_SPEEDING]) {
      expect(c.weight, c.id).toBe(WEIGHT.SAFETY - 1);
      expect(c.interrupt, c.id).toBe(true);
      expect(c.passes, c.id).toEqual(["focus", "pit-exit"]);
    }

    expect(LIMITER_ON_TRACK.weight).toBeUndefined();
    expect(LIMITER_ON_TRACK.interrupt).toBeUndefined();

    expect(LIMITER_ENTRY.triggerDelay).toBeUndefined();
    expect(LIMITER_ENTRY.queueable).toBe(true);
    // The later warning replaces a reminder still waiting.
    expect(LIMITER_ENTRY.supersedeGroup).toBe("limiter-off");
    expect(LIMITER_MISSING.supersedeGroup).toBe("limiter-off");
    expect(LIMITER_ON_TRACK.triggerDelay).toBe(LIMITER_ON_TRACK_DELAY_MS);
    expect(LIMITER_ON_TRACK.queueable).toBe(true);
    expect(LIMITER_MISSING.triggerDelay).toBe(LIMITER_MISSING_DELAY_MS);
    expect(LIMITER_MISSING.queueable).toBe(true);
    expect(LIMITER_DROPPED.triggerDelay).toBeUndefined();
    expect(LIMITER_DROPPED.queueable).toBe(true);
    expect(LIMITER_SPEEDING.triggerDelay).toBeUndefined();
    expect(LIMITER_SPEEDING.queueable).toBeUndefined();
  });

  it("limiter-dropped and limiter-missing carry endsOn pitLane.exited, the entry reminder ends when the driver stays out, the others never (issues #1407, #1993, #2034)", () => {
    for (const contract of [LIMITER_DROPPED, LIMITER_MISSING]) {
      expect(contract.endsOn?.event, contract.id).toBe("pitLane.exited");
      expect(contract.endsOn?.description, contract.id).toBeTruthy();
    }

    // Scoped to the lines that ask for the limiter. `limiter-on-track` is
    // TRIGGERED by `pitLane.exited`, so ending it there would silence it for
    // good; the speeding one is left as it is (#1407's spec, Out of scope).
    expect(LIMITER_ON_TRACK.endsOn).toBeUndefined();
    expect(LIMITER_SPEEDING.endsOn).toBeUndefined();
    // It waits at most the usual eight seconds, short of any pit exit (#2157).
    expect(LIMITER_ENTRY.endsOn).toBe(PIT_ENTRY_ENDS_ON);
  });
});

describe("pit-limiter through the engine and the bundled script (issue #1065)", () => {
  let bus: ReturnType<typeof createMockBus>;
  let audio: FakeAudio;
  let engine: IScenarioEngine;

  beforeEach(() => {
    vi.useFakeTimers();
    bus = createMockBus();
    audio = createFakeAudio();
    engine = initializeAudioScenarios(bus, audio, manifest, mockLogger as never, () => VOICE);
    // The production order (`registerPitCrew`): vocabulary, contracts, then the script.
    PIT_LIMITER.registerVocabulary(engine);

    for (const c of PIT_LIMITER_CONTRACTS) engine.defineContract(c);

    engine.setScripts(new Map([[VOICE, PIT_LIMITER_SCRIPT]]));
  });

  afterEach(() => {
    _resetAudioScenarios();
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  function voiceClipsPlayed(): string[] {
    return audio._played.filter((p) => p.channel === AudioChannel.Voice).map((p) => p.path);
  }

  describe("the pit-limiter vocabulary", () => {
    it("publishes the two delayed re-checks as conditions, each with a description for a pack author, and nothing else", () => {
      const { vars, conds, cases } = engine.vocabulary();

      expect(vars).toEqual([]);
      expect(cases).toEqual([]);
      expect(conds.map((c) => c.name)).toEqual(["limiter.stillEngagedOffPitRoad", "limiter.stillMissingOnPitRoad"]);

      for (const c of conds) expect(c.description.length, c.name).toBeGreaterThan(0);
    });
  });

  describe("fires", () => {
    it("the on-track warning plays after its delay while the limiter is still engaged off pit road", () => {
      mockLatestTelemetry.mockReturnValue(ENGAGED_OFF_PIT_ROAD);
      bus.publishEvent("pitLane.exited", {} as never);
      flush(audio);

      // Nothing before the window closes.
      expect(audio._played).toEqual([]);

      vi.advanceTimersByTime(LIMITER_ON_TRACK_DELAY_MS);
      flush(audio);

      expect(voiceClipsPlayed()).toEqual([`voice/${VOICE}/pit-limiter/on-track-01.mp3`]);
      expect(audio._played[0]?.path).toBe("sfx/IRD-tick-open.mp3");
      expect(audio._played.at(-1)?.path).toBe("sfx/IRD-tick-close.mp3");
    });

    it("the missing warning plays after its delay while the limiter is still off on pit road", () => {
      mockLatestTelemetry.mockReturnValue(DISENGAGED_ON_PIT_ROAD);
      bus.publishEvent("limiter.missing", {} as never);
      vi.advanceTimersByTime(LIMITER_MISSING_DELAY_MS);
      flush(audio);

      expect(voiceClipsPlayed()).toEqual([`voice/${VOICE}/pit-limiter/missing-01.mp3`]);
    });

    // Issue #1548, through the engine: the gates read the bit, so the
    // toggle-only state is silent off pit road, and on pit road the missing
    // warning the translator emitted for it is heard.
    it("the on-track warning is silent when only the toggle reads on (issue #1548)", () => {
      mockLatestTelemetry.mockReturnValue(TOGGLE_ONLY_OFF_PIT_ROAD);
      bus.publishEvent("pitLane.exited", {} as never);
      vi.advanceTimersByTime(LIMITER_ON_TRACK_DELAY_MS);
      flush(audio);

      expect(audio._played).toEqual([]);
    });

    it("the on-track warning plays when the limiter is engaged with the toggle off (issue #1548)", () => {
      mockLatestTelemetry.mockReturnValue(BIT_ONLY_OFF_PIT_ROAD);
      bus.publishEvent("pitLane.exited", {} as never);
      vi.advanceTimersByTime(LIMITER_ON_TRACK_DELAY_MS);
      flush(audio);

      expect(voiceClipsPlayed()).toEqual([`voice/${VOICE}/pit-limiter/on-track-01.mp3`]);
    });

    it("the missing warning plays when only the toggle reads on, on pit road (issue #1548)", () => {
      mockLatestTelemetry.mockReturnValue(TOGGLE_ONLY_ON_PIT_ROAD);
      bus.publishEvent("limiter.missing", {} as never);
      vi.advanceTimersByTime(LIMITER_MISSING_DELAY_MS);
      flush(audio);

      expect(voiceClipsPlayed()).toEqual([`voice/${VOICE}/pit-limiter/missing-01.mp3`]);
    });

    it("the missing warning is silent when the limiter is engaged with the toggle off (issue #1548)", () => {
      mockLatestTelemetry.mockReturnValue(BIT_ONLY_ON_PIT_ROAD);
      bus.publishEvent("limiter.missing", {} as never);
      vi.advanceTimersByTime(LIMITER_MISSING_DELAY_MS);
      flush(audio);

      expect(audio._played).toEqual([]);
    });

    it.each([
      { id: "dropped", event: "limiter.dropped" as const },
      { id: "speeding", event: "limiter.speeding" as const },
    ])("the $id warning plays at once on a limiter-equipped car", ({ id, event }) => {
      mockLatestTelemetry.mockReturnValue(DISENGAGED_ON_PIT_ROAD);
      bus.publishEvent(event, {} as never, WITH_LIMITER);
      flush(audio);

      expect(voiceClipsPlayed()).toEqual([`voice/${VOICE}/pit-limiter/${id}-01.mp3`]);
    });

    it("a voice with no script is silent — the contract alone says nothing", () => {
      engine.setScripts(new Map());

      bus.publishEvent("limiter.dropped", {} as never, WITH_LIMITER);
      flush(audio);

      expect(audio._played).toEqual([]);
    });
  });

  // `endsOn` (issue #1407), through the bundled voice's own `radio` frame and
  // its `cut` tail. The engine's state-by-state behaviour is pinned in
  // `interpreter-ends-on.test.ts` against a test frame; what only shows here is
  // that the shipped contract and the shipped frame meet: the warning cannot be
  // heard out on the track.
  describe("the dropped warning ends when the car leaves pit road", () => {
    const NEVER_MIND = `voice/${VOICE}/radio/never-mind-01.mp3`;
    const DROPPED = `voice/${VOICE}/pit-limiter/dropped-01.mp3`;

    beforeEach(() => {
      mockLatestTelemetry.mockReturnValue(DISENGAGED_ON_PIT_ROAD);
    });

    it("cut mid-line: the warning stops, then the never-mind and the close tick", () => {
      bus.publishEvent("limiter.dropped", {} as never, WITH_LIMITER);
      // The open tick finishes, so the warning itself is what is playing.
      audio._triggerChannelEnd(AudioChannel.SFX);
      expect(voiceClipsPlayed()).toEqual([DROPPED]);

      bus.publishEvent("pitLane.exited", {} as never);
      flush(audio);

      expect(audio._played.map((p) => p.path)).toEqual([
        "sfx/IRD-tick-open.mp3",
        "sfx/IRD-ambient-pit.mp3",
        DROPPED,
        NEVER_MIND,
        "sfx/IRD-tick-close.mp3",
      ]);
      // The never-mind is the engineer speaking, at voice volume like the
      // warning; only the cut tail's tick is a sound effect (issue #1407).
      expect(voiceClipsPlayed()).toEqual([DROPPED, NEVER_MIND]);
      expect(audio.stopChannel).toHaveBeenCalledWith(AudioChannel.Voice);
    });

    it("cut before any word: a pit exit during the open tick is silence — no never-mind, no close tick", () => {
      bus.publishEvent("limiter.dropped", {} as never, WITH_LIMITER);
      expect(audio._played.map((p) => p.path)).toEqual(["sfx/IRD-tick-open.mp3"]);

      bus.publishEvent("pitLane.exited", {} as never);
      flush(audio);

      expect(audio._played.map((p) => p.path)).toEqual(["sfx/IRD-tick-open.mp3"]);
    });

    it("a pit exit with no dropped warning anywhere plays nothing of it", () => {
      bus.publishEvent("pitLane.exited", {} as never);
      flush(audio);

      expect(audio._played).toEqual([]);
    });
  });

  // The same end on the reminder (issue #1993). Out of a box near the end of
  // pit road it comes due within a second of the exit, so it starts on pit road,
  // where its gate admits it, and the exit lands while it is being spoken.
  describe("the limiter-off reminder ends when the car leaves pit road", () => {
    const NEVER_MIND = `voice/${VOICE}/radio/never-mind-01.mp3`;
    const MISSING = `voice/${VOICE}/pit-limiter/missing-01.mp3`;

    it("cut mid-line: the reminder stops, then the never-mind", () => {
      mockLatestTelemetry.mockReturnValue(DISENGAGED_ON_PIT_ROAD);
      bus.publishEvent("limiter.missing", {} as never, WITH_LIMITER);
      vi.advanceTimersByTime(LIMITER_MISSING_DELAY_MS);
      audio._triggerChannelEnd(AudioChannel.SFX);
      expect(voiceClipsPlayed()).toEqual([MISSING]);

      mockLatestTelemetry.mockReturnValue(DISENGAGED_OFF_PIT_ROAD);
      bus.publishEvent("pitLane.exited", {} as never);
      flush(audio);

      expect(voiceClipsPlayed()).toEqual([MISSING, NEVER_MIND]);
      expect(audio.stopChannel).toHaveBeenCalledWith(AudioChannel.Voice);
    });

    it("an exit during the wait is silence, even if the car is back on pit road when it comes due", () => {
      mockLatestTelemetry.mockReturnValue(DISENGAGED_ON_PIT_ROAD);
      bus.publishEvent("limiter.missing", {} as never, WITH_LIMITER);
      vi.advanceTimersByTime(LIMITER_MISSING_DELAY_MS - 500);
      bus.publishEvent("pitLane.exited", {} as never);
      vi.advanceTimersByTime(500);
      flush(audio);

      expect(audio._played).toEqual([]);
    });
  });

  // The contract's `speakGate` (issue #1138) is the SAME predicate as `where:`,
  // asked again when the fire comes to speak. Observable here by flipping the
  // live snapshot between the fire decision and the expansion: a fire that was
  // allowed and then queued behind a busier line would otherwise speak a stale
  // warning. It was a script `if` until #1138, which meant it held only for a
  // pack that kept the `if`; the entries the bundled voice ships now are the
  // clip alone, so these two tests exercise the contract gate and nothing else.
  describe("the speak-time gate on the contract", () => {
    it("the on-track warning is dropped — no tick either — once the limiter is off by the time it speaks", () => {
      // A busy bus: a HEAVIER, family-less line on an unrelated event holds
      // the Voice channel when the on-track window closes, so the delayed
      // fire is deferred (`queueable: true`) rather than played or dropped,
      // and replays — re-expanding the script — once the blocker finishes.
      engine.defineContract({
        id: "test.blocker",
        when: { event: "flag.red.raised" },
        channel: AudioChannel.Voice,
        bus: AudioBus.Voice,
        base: "voice/{voice}",
        weight: 70,
      });
      engine.setScripts(
        new Map([
          [
            VOICE,
            {
              ...PIT_LIMITER_SCRIPT,
              scenarios: { ...PIT_LIMITER_SCRIPT.scenarios, "test.blocker": { sequence: ["pool:blocker/line"] } },
            },
          ],
        ]),
      );

      mockLatestTelemetry.mockReturnValue(ENGAGED_OFF_PIT_ROAD);
      bus.publishEvent("pitLane.exited", {} as never);
      bus.publishEvent("flag.red.raised", {} as never);
      // Let the blocker's open tick finish so its voice clip is the thing
      // playing — and leave it playing.
      audio._triggerChannelEnd(AudioChannel.SFX);
      expect(voiceClipsPlayed()).toEqual([`voice/${VOICE}/blocker/line-01.mp3`]);

      vi.advanceTimersByTime(LIMITER_ON_TRACK_DELAY_MS);

      // The driver switches the limiter off while the warning waits.
      mockLatestTelemetry.mockReturnValue(DISENGAGED_OFF_PIT_ROAD);
      flush(audio);

      expect(voiceClipsPlayed()).toEqual([`voice/${VOICE}/blocker/line-01.mp3`]);
      // Only the blocker's own frame played: an empty body gets no ticks.
      expect(audio._played.filter((p) => p.channel === AudioChannel.SFX)).toHaveLength(2);
    });

    it("the same deferral replays the warning when the limiter is STILL on — the gate is the only thing that silenced it above", () => {
      engine.defineContract({
        id: "test.blocker",
        when: { event: "flag.red.raised" },
        channel: AudioChannel.Voice,
        bus: AudioBus.Voice,
        base: "voice/{voice}",
        weight: 70,
      });
      engine.setScripts(
        new Map([
          [
            VOICE,
            {
              ...PIT_LIMITER_SCRIPT,
              scenarios: { ...PIT_LIMITER_SCRIPT.scenarios, "test.blocker": { sequence: ["pool:blocker/line"] } },
            },
          ],
        ]),
      );

      mockLatestTelemetry.mockReturnValue(ENGAGED_OFF_PIT_ROAD);
      bus.publishEvent("pitLane.exited", {} as never);
      bus.publishEvent("flag.red.raised", {} as never);
      audio._triggerChannelEnd(AudioChannel.SFX);
      vi.advanceTimersByTime(LIMITER_ON_TRACK_DELAY_MS);
      flush(audio);

      expect(voiceClipsPlayed()).toEqual([
        `voice/${VOICE}/blocker/line-01.mp3`,
        `voice/${VOICE}/pit-limiter/on-track-01.mp3`,
      ]);
    });
  });

  describe("the bundled script's pit-limiter entries", () => {
    it("scripts every contract with a comment, a Pit Limiter harness route and a sequence", () => {
      for (const id of PIT_LIMITER_SCENARIO_IDS) {
        const entry = SCRIPT.scenarios[id];

        expect(entry, `no script entry for ${id}`).toBeDefined();
        expect(entry.comment?.length ?? 0, `${id}: comment`).toBeGreaterThan(0);
        expect(entry.test, `${id}: test`).toMatch(/^Harness → Pit Limiter → /);
        expect(entry.skip).toBeUndefined();
        // The entry reminder is taken back in words about the pit stop (#2034).
        expect(entry.frame).toBe(id === "pit-crew.limiter-entry" ? "pit-entry" : undefined);
        expect(entry.sequence?.length ?? 0, `${id}: sequence`).toBeGreaterThan(0);
      }
    });

    it("plays all five plain — a line's re-check is its contract's gate (issue #1138)", () => {
      // Both halves together: the entry says only what is SAID, and the
      // re-check is on the contract. Asserting the bare sequence alone would
      // also pass for a warning whose gate had been dropped entirely.
      expect(SCRIPT.scenarios["pit-crew.limiter-on-track"].sequence).toEqual(["pool:pit-limiter/on-track"]);
      expect(SCRIPT.scenarios["pit-crew.limiter-entry"].sequence).toEqual(["pool:pit-readback/opener-entry-limiter"]);
      expect(SCRIPT.scenarios["pit-crew.limiter-missing"].sequence).toEqual(["pool:pit-limiter/missing"]);
      expect(SCRIPT.scenarios["pit-crew.limiter-dropped"].sequence).toEqual(["pool:pit-limiter/dropped"]);
      expect(SCRIPT.scenarios["pit-crew.limiter-speeding"].sequence).toEqual(["pool:pit-limiter/speeding"]);

      expect(LIMITER_ON_TRACK.speakGate?.description).toBeTruthy();
      expect(LIMITER_MISSING.speakGate?.description).toBeTruthy();
      expect(LIMITER_ENTRY.speakGate?.description).toBeTruthy();
      expect(LIMITER_DROPPED.speakGate?.description).toBeTruthy();
      // …and not the speeding one, which never waits: `where:` decides it.
      expect(LIMITER_SPEEDING.speakGate).toBeUndefined();
    });

    it("references no condition at all — the two the family registers are published, not used (issue #1138)", () => {
      const refs = familyReferences(PIT_LIMITER_SCRIPT);
      const vocabulary = engine.vocabulary();

      expect(refs.vars).toEqual([]);
      expect(refs.cases).toEqual([]);
      expect(refs.includes).toEqual([]);
      expect(refs.frames).toEqual(["pit-entry"]);
      expect(refs.conds).toEqual([]);

      // Still published, so a pack CAN write the belt-and-braces `if`.
      expect(vocabulary.conds.map((c) => c.name)).toEqual([
        "limiter.stillEngagedOffPitRoad",
        "limiter.stillMissingOnPitRoad",
      ]);
    });

    it("addresses exactly the published clip sources — the slashed form, no named pool — and every one has a clip in the bundled voice", () => {
      const sources = [
        "pit-limiter/dropped",
        "pit-limiter/missing",
        "pit-limiter/on-track",
        "pit-limiter/speeding",
        "pit-readback/opener-entry-limiter",
      ];

      expect([...familyReferences(PIT_LIMITER_SCRIPT).pools].sort()).toEqual(sources);
      expect(PIT_LIMITER_CLIP_SOURCES.map(({ group, base }) => `${group}/${base}`).sort()).toEqual(sources);
      expect(Object.keys(SCRIPT.pools ?? {})).toEqual([]);

      for (const { group, base } of PIT_LIMITER_CLIP_SOURCES) {
        const pattern = poolMemberPattern(group, base);

        expect(
          MANIFEST.clips.some((clip) => pattern.exec(clip)?.[1] === BUNDLED_VOICE),
          `no voice/${BUNDLED_VOICE}/${group}/${base}(-NN).mp3 in manifest.json`,
        ).toBe(true);
        expect(
          manifest.clips.some((clip) => pattern.exec(clip)?.[1] === VOICE),
          `fixture manifest carries no ${group}/${base} for the test voice`,
        ).toBe(true);
      }
    });

    it("compiles for the test voice with nothing skipped — no unknown pool, condition, case key or fragment", () => {
      expect(mockLogger.warn).not.toHaveBeenCalled();
      expect(mockLogger.error).not.toHaveBeenCalled();
    });
  });
});
