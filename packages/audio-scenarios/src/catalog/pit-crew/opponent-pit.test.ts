/**
 * Opponent-pit tests (issue #622; scripted since #1065).
 *
 * Five contracts fire off the single `opponentPit.entered` event and branch on
 * `relation`. None carries a `family`: the lines describe DIFFERENT cars, so
 * same-family preemption (which cuts regardless of `interrupt: false`) would
 * truncate a pit train's lines mid-sentence — they queue instead. The nearby
 * line's spoken number resolves from a module-scope stash written by the
 * nearby contract's own `where:` (the #922 shape), live-read-preferred with
 * the emit-time payload as fallback. What each line says is the bundled
 * script's, so the fire-through cases run the real `callouts.json` narrowed
 * to this family through the real engine.
 */
import manifestJson from "@iracedeck/audio-assets/manifest.json" with { type: "json" };
import defaultScript from "@iracedeck/audio-assets/voice/default/callouts.json" with { type: "json" };
import { AudioBus, AudioChannel } from "@iracedeck/audio-service";
import { createFakeAudio, type FakeAudio } from "@iracedeck/audio-service/testing";
import { type CalloutScript } from "@iracedeck/callout-script";
import type { IEventBus, OpponentPitRelation, SimEventMap, SimEventName, SimEventOf } from "@iracedeck/event-bus";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CUT_REPLAY, NO_FRAME, poolRef } from "../../dsl.js";
import type { ScenarioContract } from "../../dsl.js";
import type { AudioAssetsManifest, IScenarioEngine } from "../../interpreter.js";
import { _resetAudioScenarios, initializeAudioScenarios, poolMemberPattern } from "../../interpreter.js";
import { familyReferences, frameFragments } from "./family-references.test-util.js";
import {
  createOpponentPitContracts,
  OPPONENT_PIT_CLIP_SOURCES,
  OPPONENT_PIT_CONTRACTS,
  OPPONENT_PIT_SCENARIO_IDS,
  registerOpponentPitVocabulary,
  SCENARIO_ID_TO_OPPONENT_PIT_ID,
} from "./opponent-pit.js";
import type { LiveCarPositionQuery } from "./position-readout.js";

const ALL_RELATIONS: readonly OpponentPitRelation[] = ["leader", "ahead", "behind", "nearby", "others"];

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
        telemetry: null,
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

/** One variant per line so pool draws are deterministic, plus two numbers. */
const manifest: AudioAssetsManifest = {
  clips: [
    "sfx/IRD-tick-open.mp3",
    "sfx/IRD-tick-close.mp3",
    "sfx/IRD-ambient-pit.mp3",
    "test/blocker.mp3",
    ...OPPONENT_PIT_CLIP_SOURCES.map(({ group, base }) => `voice/${VOICE}/${group}/${base}-01.mp3`),
    `voice/${VOICE}/position-number/4.mp3`,
    `voice/${VOICE}/position-number/6.mp3`,
  ],
  ambientLoop: "sfx/IRD-ambient-pit.mp3",
  ticks: { open: "sfx/IRD-tick-open.mp3", close: "sfx/IRD-tick-close.mp3" },
};

const SCRIPT = defaultScript as CalloutScript;

/** The bundled script narrowed to this family's entries (F7-trap i). */
const OPPONENT_PIT_SCRIPT: CalloutScript = {
  ...SCRIPT,
  scenarios: Object.fromEntries(OPPONENT_PIT_SCENARIO_IDS.map((id) => [id, SCRIPT.scenarios[id]])),
  fragments: frameFragments(SCRIPT),
};

const MANIFEST = manifestJson as AudioAssetsManifest;
const BUNDLED_VOICE = "default";

let bus: ReturnType<typeof createMockBus>;
let audio: FakeAudio;
let engine: IScenarioEngine;
let livePosition: number | null;
let liveReads: LiveCarPositionQuery[];

function contract(id: string): ScenarioContract {
  const c = OPPONENT_PIT_CONTRACTS.find((x) => x.id === id);

  if (!c) throw new Error(`contract not found: ${id}`);

  return c;
}

function entered(
  relation: OpponentPitRelation,
  overrides: Partial<SimEventOf<"opponentPit.entered">["data"]> = {},
): SimEventOf<"opponentPit.entered"> {
  return {
    event: "opponentPit.entered",
    timestamp: 0,
    telemetry: null,
    data: relation === "others" ? { relation, ...overrides } : { relation, carIdx: 7, position: 4, ...overrides },
  };
}

function fire(relation: OpponentPitRelation, overrides: Partial<SimEventOf<"opponentPit.entered">["data"]> = {}): void {
  bus.publishEvent("opponentPit.entered", entered(relation, overrides).data);
  flush(audio);
}

function voicePaths(): string[] {
  return audio._played.filter((p) => p.channel === AudioChannel.Voice).map((p) => p.path);
}

function makeVarEngine(): { engine: IScenarioEngine; vars: Map<string, (ctx: unknown) => unknown> } {
  const vars = new Map<string, (ctx: unknown) => unknown>();
  const stub = {
    defineVar: vi.fn((name: string, fn: (ctx: unknown) => unknown) => vars.set(name, fn)),
  } as unknown as IScenarioEngine;

  return { engine: stub, vars };
}

beforeEach(() => {
  livePosition = null;
  liveReads = [];
  bus = createMockBus();
  audio = createFakeAudio();
  engine = initializeAudioScenarios(bus, audio, manifest, mockLogger as never, () => VOICE);
  // The production order (`registerPitCrew`): vocabulary, contracts, script.
  // The family is registered ALONE, so only its own compile diagnostics appear.
  registerOpponentPitVocabulary(engine, (pending) => {
    liveReads.push(pending);

    return livePosition;
  });

  for (const c of OPPONENT_PIT_CONTRACTS) engine.defineContract(c);

  engine.setScripts(new Map([[VOICE, OPPONENT_PIT_SCRIPT]]));
});

afterEach(() => {
  _resetAudioScenarios();
  vi.clearAllMocks();
});

describe("OPPONENT_PIT_CONTRACTS", () => {
  it("exports the five contract ids in registration order", () => {
    expect(OPPONENT_PIT_SCENARIO_IDS).toEqual([
      "pit-crew.opponent-pit-leader",
      "pit-crew.opponent-pit-ahead",
      "pit-crew.opponent-pit-behind",
      "pit-crew.opponent-pit-nearby",
      "pit-crew.opponent-pit-others",
    ]);
  });

  it("carries no sequence — what each line says is the voice script's", () => {
    for (const c of OPPONENT_PIT_CONTRACTS) expect("sequence" in c).toBe(false);
  });

  it("carries no family — different cars queue, they never preempt each other", () => {
    for (const c of OPPONENT_PIT_CONTRACTS) {
      expect(c.family).toBeUndefined();
    }
  });

  it("never interrupts but stays queueable, weighted between normal and flags, and takes the engine's default frame", () => {
    for (const c of OPPONENT_PIT_CONTRACTS) {
      expect(c.when?.event).toBe("opponentPit.entered");
      expect(c.channel).toBe(AudioChannel.Voice);
      expect(c.bus).toBe(AudioBus.Voice);
      expect(c.base).toBe("voice/{voice}");
      expect(c.interrupt).toBe(false);
      expect(c.queueable).toBe(true);
      expect(c.weight).toBe(65);
      expect(c.frame).toBeUndefined();
    }
  });

  it("each contract fires only on its own relation", () => {
    for (const c of OPPONENT_PIT_CONTRACTS) {
      const own = c.id.replace("pit-crew.opponent-pit-", "") as OpponentPitRelation;

      for (const relation of ALL_RELATIONS) {
        expect(c.when?.where?.(entered(relation))).toBe(relation === own);
      }
    }
  });

  it("nearby rejects events without a usable car or position", () => {
    const where = contract("pit-crew.opponent-pit-nearby").when?.where;

    expect(where?.(entered("nearby", { carIdx: undefined }))).toBe(false);
    expect(where?.(entered("nearby", { position: undefined }))).toBe(false);
    expect(where?.(entered("nearby", { position: 0 }))).toBe(false);
    // Non-integer / negative values would build clip lookups with no clip
    // behind them (`position-number/4.5`) — reject them outright.
    expect(where?.(entered("nearby", { carIdx: -1 }))).toBe(false);
    expect(where?.(entered("nearby", { carIdx: 6.5 }))).toBe(false);
    expect(where?.(entered("nearby", { position: 4.5 }))).toBe(false);
  });
});

describe("a car the player passed while its line waited (#1728)", () => {
  /** The other projection answers a place that turns the verdict round, so a read of the wrong one shows. */
  const admits = (id: string, car: number | null, own: number, isMultiClass = false): boolean | undefined => {
    const swapped = car !== null && car < own ? { car: 9, own: 1 } : { car: 1, own: 9 };
    const contract = createOpponentPitContracts(
      (query) => (query.isMultiClass === isMultiClass ? car : swapped.car),
      () => ({
        position: isMultiClass ? swapped.own : own,
        classPosition: isMultiClass ? own : swapped.own,
        isMultiClass,
      }),
    ).find((c) => c.id === id);
    const event = { event: "opponentPit.entered", data: { relation: "leader", carIdx: 7, position: 1, isMultiClass } };

    return contract?.speakGate?.admit({ event } as never);
  };

  it.each(["pit-crew.opponent-pit-leader", "pit-crew.opponent-pit-ahead"])("%s is refused at speak time", (id) => {
    expect(admits(id, 2, 1)).toBe(false);
    expect(admits(id, 2, 1, true)).toBe(false);
    expect(admits(id, 1, 2)).toBe(true);
    expect(admits(id, 2, 3, true)).toBe(true);
  });

  it("speaks when a position cannot be read", () => {
    expect(admits("pit-crew.opponent-pit-leader", null, 1)).toBe(true);
    expect(admits("pit-crew.opponent-pit-leader", 1, 0)).toBe(true);
  });

  it("speaks when fired without an event", () => {
    const gate = createOpponentPitContracts()[0].speakGate;

    expect(gate?.admit({ event: null } as never)).toBe(true);
  });

  it.each(["pit-crew.opponent-pit-behind", "pit-crew.opponent-pit-nearby"])("%s is said all the same", (id) => {
    expect(admits(id, 2, 1)).toBe(true);
  });
});

describe("a line that was cut (#1995)", () => {
  const readmits = (relation: OpponentPitRelation, inPits: boolean | null, car = 1): boolean | undefined => {
    const asked = vi.fn((_carIdx: number) => inPits);
    const c = createOpponentPitContracts(
      () => car,
      () => ({ position: 2, classPosition: 2, isMultiClass: false }),
      asked,
    ).find((x) => x.id === `pit-crew.opponent-pit-${relation}`);
    const answer = c?.speakGate?.readmit?.({ event: entered(relation) } as never, false);

    if (asked.mock.calls.length > 0) expect(asked).toHaveBeenCalledExactlyOnceWith(7);

    return answer;
  };

  it("comes back once, after two quiet seconds, every line of the family", () => {
    for (const c of OPPONENT_PIT_CONTRACTS) {
      expect(c.cutReplay, c.id).toEqual({ quietMs: 2000 });
      expect(c.dropWhenCut, c.id).toBeUndefined();
    }
  });

  it.each(["leader", "ahead", "behind", "nearby"] as const)(
    "%s comes back while its car is in the pits",
    (relation) => {
      expect(readmits(relation, true)).toBe(true);
      expect(readmits(relation, null), "not known").toBe(true);
      expect(readmits(relation, false)).toBe(false);
    },
  );

  it.each(["leader", "ahead"] as const)("%s does not come back once the player has passed the car", (relation) => {
    expect(readmits(relation, true, 3)).toBe(false);
  });

  it("the summary names no car, so it has nothing to ask", () => {
    expect(contract("pit-crew.opponent-pit-others").speakGate).toBeUndefined();
  });
});

describe("the log of 2026-12-23, 17:33:41 (#1995)", () => {
  const PIT_LINE = [
    `voice/${VOICE}/opponent-pit/car-in-01.mp3`,
    `voice/${VOICE}/position-number/4.mp3`,
    `voice/${VOICE}/opponent-pit/is-pitting-01.mp3`,
  ];

  beforeEach(() => {
    vi.useFakeTimers();

    for (const id of ["traffic", "merge"]) {
      engine.defineScenario({
        id,
        channel: AudioChannel.Voice,
        bus: AudioBus.Voice,
        weight: 85,
        interrupt: true,
        frame: "none",
        sequence: [`voice/${VOICE}/opponent-pit/leader-01.mp3`],
      });
    }
  });

  afterEach(() => vi.useRealTimers());

  /** The pit line begins: its frame's tick ends, and "The car in" plays. */
  const begin = (): void => {
    bus.publishEvent("opponentPit.entered", entered("nearby").data);
    audio._triggerChannelEnd(AudioChannel.SFX);
  };

  const pitPaths = (): string[] => voicePaths().filter((p) => PIT_LINE.includes(p));

  it("cut by the traffic call, the line waits through the merge call and is said once more, whole", () => {
    begin();
    vi.advanceTimersByTime(1000);
    engine.fire("traffic");
    vi.advanceTimersByTime(1500);
    flush(audio);
    vi.advanceTimersByTime(300);
    engine.fire("merge");
    vi.advanceTimersByTime(1000);
    flush(audio);

    expect(pitPaths(), "nothing but the first start so far").toEqual([PIT_LINE[0]]);

    vi.advanceTimersByTime(2000);
    flush(audio);
    expect(pitPaths()).toEqual([PIT_LINE[0], ...PIT_LINE]);
  });

  it("with no quiet moment within its eight seconds, it is dropped", () => {
    begin();

    for (let i = 0; i < 6; i++) {
      engine.fire("traffic");
      vi.advanceTimersByTime(1500);
      flush(audio);
    }

    vi.advanceTimersByTime(10_000);
    flush(audio);
    expect(pitPaths()).toEqual([PIT_LINE[0]]);
  });
});

describe("two lines of one wave on a busy radio (#1995)", () => {
  const BLOCKER = "test/blocker.mp3";

  const blocker = (interrupt: boolean): void => {
    engine.defineScenario({
      id: "test.blocker",
      channel: AudioChannel.Voice,
      bus: AudioBus.Voice,
      weight: 120,
      interrupt,
      frame: NO_FRAME,
      sequence: [BLOCKER],
    });
    engine.fire("test.blocker");
  };
  const publish = (...args: Parameters<typeof entered>): void =>
    void bus.publishEvent("opponentPit.entered", entered(...args).data);

  it("the cars two places ahead and two behind are both called", () => {
    blocker(false);
    publish("nearby", { carIdx: 4, position: 4 });
    publish("nearby", { carIdx: 6, position: 6 });
    flush(audio);

    expect(voicePaths().filter((p) => p.includes("position-number"))).toEqual([
      `voice/${VOICE}/position-number/4.mp3`,
      `voice/${VOICE}/position-number/6.mp3`,
    ]);
  });

  it('"other cars as well" waits for the line it follows, also when that one was cut', () => {
    vi.useFakeTimers();

    try {
      publish("ahead");
      publish("others");
      blocker(true);
      flush(audio);

      expect(voicePaths().at(-1)).toBe(BLOCKER);

      vi.advanceTimersByTime(CUT_REPLAY.quietMs);
      flush(audio);

      const after = voicePaths().slice(voicePaths().indexOf(BLOCKER) + 1);

      expect(after).toEqual([
        `voice/${VOICE}/opponent-pit/ahead-01.mp3`,
        `voice/${VOICE}/opponent-pit/others-01.mp3`,
      ]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("the opponent-pit lines through the real script", () => {
  it.each([
    ["leader", "leader"],
    ["ahead", "ahead"],
    ["behind", "behind"],
    ["others", "others"],
  ] as const)("%s plays its single line inside the radio frame", (relation, base) => {
    fire(relation);

    expect(voicePaths()).toEqual([`voice/${VOICE}/opponent-pit/${base}-01.mp3`]);
    expect(audio._played.map((p) => p.path)).toContain("sfx/IRD-tick-open.mp3");
  });

  it("nearby composes car-in + the number + is-pitting, the number from the payload when no live read is wired", () => {
    fire("nearby", { position: 4 });

    expect(voicePaths()).toEqual([
      `voice/${VOICE}/opponent-pit/car-in-01.mp3`,
      `voice/${VOICE}/position-number/4.mp3`,
      `voice/${VOICE}/opponent-pit/is-pitting-01.mp3`,
    ]);
  });

  it("nearby speaks the LIVE position when the resolver answers, in the stashed projection", () => {
    livePosition = 6;
    fire("nearby", { carIdx: 12, position: 4, isMultiClass: true });

    expect(voicePaths()).toContain(`voice/${VOICE}/position-number/6.mp3`);
    expect(voicePaths()).not.toContain(`voice/${VOICE}/position-number/4.mp3`);
    expect(liveReads).toEqual([{ carIdx: 12, position: 4, isMultiClass: true }]);
  });

  it("nearby stays silent as a whole when the number has no clip — never car-in with a gap (issue #835)", () => {
    fire("nearby", { position: 9 });

    expect(voicePaths()).toEqual([]);
  });

  it("a relation's line does not fire for another relation's event", () => {
    fire("leader");

    expect(voicePaths().some((p) => p.includes("/opponent-pit/ahead-"))).toBe(false);
    expect(voicePaths().some((p) => p.includes("/opponent-pit/car-in-"))).toBe(false);
  });
});

describe("the opponentPit.number var", () => {
  const numberOf = (data: SimEventOf<"opponentPit.entered">["data"] | null, live?: () => number | null): unknown => {
    const { engine: stub, vars } = makeVarEngine();

    registerOpponentPitVocabulary(stub, live);

    return vars.get("opponentPit.number")!({ event: data && { data } });
  };

  it("is the position the fire's own event carries when there is no live read", () => {
    expect(numberOf(entered("nearby", { position: 4 }).data)).toEqual(poolRef("position-number", "4"));
    expect(numberOf(entered("nearby", { position: 4 }).data, () => null)).toEqual(poolRef("position-number", "4"));
  });

  it("is nothing for a fire that names no car", () => {
    expect(numberOf(null)).toBeNull();
    expect(numberOf(entered("others").data)).toBeNull();
  });

  it("prefers the live read", () => {
    expect(numberOf(entered("nearby", { position: 4 }).data, () => 6)).toEqual(poolRef("position-number", "6"));
  });

  it("publishes the number var with a description naming the position-number group, and nothing else", () => {
    const { vars, conds, cases } = engine.vocabulary();
    const number = vars.find((v) => v.name === "opponentPit.number");

    expect(number).toBeDefined();
    expect(number?.description).toContain("position-number");
    expect(vars.filter((v) => v.name.startsWith("opponentPit."))).toHaveLength(1);
    expect(conds.filter((c) => c.name.startsWith("opponentPit."))).toEqual([]);
    expect(cases.filter((c) => c.name.startsWith("opponentPit."))).toEqual([]);
  });
});

describe("the bundled script's opponent-pit entries (issue #1065)", () => {
  it("scripts every contract with a comment, an Opponent Pit harness route and a sequence", () => {
    for (const id of OPPONENT_PIT_SCENARIO_IDS) {
      const entry = SCRIPT.scenarios[id];

      expect(entry, `no script entry for ${id}`).toBeDefined();
      expect(entry.comment?.length ?? 0, `${id}: comment`).toBeGreaterThan(0);
      expect(entry.test, `${id}: test`).toMatch(/^Harness → Opponent Pit → /);
      expect(entry.skip).toBeUndefined();
      expect(entry.sequence?.length ?? 0, `${id}: sequence`).toBeGreaterThan(0);
    }
  });

  it("the nearby entry splices the number var between car-in and is-pitting as a required step, never optional", () => {
    expect(SCRIPT.scenarios["pit-crew.opponent-pit-nearby"].sequence).toEqual([
      "pool:opponent-pit/car-in",
      "{{opponentPit.number}}",
      "pool:opponent-pit/is-pitting",
    ]);
  });

  it("references only the var this family registers, no condition, case, fragment or frame", () => {
    const refs = familyReferences(OPPONENT_PIT_SCRIPT);

    expect(refs.vars).toEqual(["opponentPit.number"]);
    expect(refs.conds).toEqual([]);
    expect(refs.cases).toEqual([]);
    expect(refs.includes).toEqual([]);
    expect(refs.frames).toEqual([]);
    expect(engine.vocabulary().vars.map((v) => v.name)).toContain("opponentPit.number");
  });

  it("addresses exactly the published clip sources — the slashed form throughout — and every one has a clip in the bundled voice", () => {
    const sources = [
      "opponent-pit/ahead",
      "opponent-pit/behind",
      "opponent-pit/car-in",
      "opponent-pit/is-pitting",
      "opponent-pit/leader",
      "opponent-pit/others",
    ];

    expect([...familyReferences(OPPONENT_PIT_SCRIPT).pools].sort()).toEqual(sources);
    expect(OPPONENT_PIT_CLIP_SOURCES.map(({ group, base }) => `${group}/${base}`).sort()).toEqual(sources);

    for (const { group, base } of OPPONENT_PIT_CLIP_SOURCES) {
      const pattern = poolMemberPattern(group, base);

      expect(
        MANIFEST.clips.some((clip) => pattern.exec(clip)?.[1] === BUNDLED_VOICE),
        `no voice/${BUNDLED_VOICE}/${group}/${base}(-NN).mp3 in manifest.json`,
      ).toBe(true);
    }
  });

  it("compiles for the test voice with nothing skipped", () => {
    expect(mockLogger.warn).not.toHaveBeenCalled();
    expect(mockLogger.error).not.toHaveBeenCalled();
  });
});

describe("family wiring", () => {
  it("maps leader to the leader opt-in and everything else to nearby", () => {
    expect(SCENARIO_ID_TO_OPPONENT_PIT_ID["pit-crew.opponent-pit-leader"]).toBe("leader");

    for (const id of OPPONENT_PIT_SCENARIO_IDS.filter((x) => x !== "pit-crew.opponent-pit-leader")) {
      expect(SCENARIO_ID_TO_OPPONENT_PIT_ID[id]).toBe("nearby");
    }
  });
});
