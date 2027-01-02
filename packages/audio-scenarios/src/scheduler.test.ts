/**
 * The scheduler on its own (issue #1514): arbitration over a real `BusTable`
 * and real `PendingQueue`s, with a fake expansion that hands back whatever
 * ops a test names (or `null`) and a fake playback that only records the
 * bus take, the step and the cut — "arbitration without expanding frames or
 * playing clips". The order of what the scheduler asks of the two fakes is
 * what most cases pin: expand, gate, commit, cut, take.
 */
import { AudioBus, AudioChannel } from "@iracedeck/audio-service";
import type { SimEventName, SimEventOf } from "@iracedeck/event-bus";
import type { ILogger } from "@iracedeck/logger";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type BusHold, HOLD_KINDS, type HoldKind, type HoldRules } from "./bus-holds.js";
import type { ScenarioContract } from "./dsl.js";
import { DEFAULT_FRAME, WEIGHT } from "./dsl.js";
import {
  type ActiveFire,
  BusTable,
  type CompiledScenario,
  type ExecOp,
  fireContext,
  FRAME_PREVIEW_ID,
  type WaitingFire,
} from "./engine-types.js";
import type { PreparedCallout, PreparedFramePreview } from "./expansion.js";
import { PendingQueue } from "./pending-queue.js";
import type { FireStart } from "./playback.js";
import { Scheduler, type SchedulerDeps } from "./scheduler.js";
import type { CompiledVoiceScript } from "./script-compiler.js";

const logger = {
  trace: vi.fn(),
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  createScope: vi.fn(),
  withLevel: vi.fn(),
} as unknown as ILogger;

const logged = (level: "debug" | "info" | "warn" | "error"): string[] =>
  vi.mocked(logger[level]).mock.calls.map(([line]) => String(line));

const play = (path: string, frame?: ExecOp["frame"]): ExecOp => ({
  kind: "play",
  channel: AudioChannel.Voice,
  path,
  frame,
});
const sfx = (path: string, frame?: ExecOp["frame"]): ExecOp => ({
  kind: "play",
  channel: AudioChannel.SFX,
  path,
  frame,
});
const pause = (ms: number): ExecOp => ({ kind: "pause", ms });

/** What the scheduler asked of the fakes, in order. */
type Call =
  | ["prepare", string]
  | ["gate", string]
  | ["commit", string]
  | ["restoreHead", number]
  | ["prepareFrame", string]
  | ["ensureCompiled"]
  | ["takeBus", string]
  | ["stepNext", AudioBus]
  | ["cancel", string];

type Harness = {
  scheduler: Scheduler;
  buses: BusTable;
  calls: Call[];
  /** The last `takeBus` argument, for the fields the fire was started with. */
  starts: FireStart[];
  contracts: Map<string, CompiledScenario>;
  /** Ids whose `prepare` returns `null`, as an abort or a missing script would. */
  silent: Set<string>;
  /** Contracts the active voice has no line for. */
  unscripted: Set<string>;
  /** What `prepare` expands an id to; one body clip named after the id by default. */
  opsFor: Map<string, ExecOp[]>;
  /** What `prepareFrame` returns, or `null` for a frame that aborted. */
  previewFrame: { open: ExecOp[]; close: ExecOp[] } | null;
  /** How long the playing line still needs (issue #1998), and the user's limit; off by default. */
  timeLeft: number | null;
  letLineFinishMs: number;
  /** Whether the driver has heard most of the playing line (issue #1995). */
  heardMost: boolean;
  /** The playing line says its last words: playback moves onto its close and reports it. */
  lastWords(): void;
  voice: string | null;
  generation: number;
  /** The frames the active voice's compiled script defines, for the preview. */
  frames: Set<string>;
  /** Register a contract on the Voice bus; the entry is what the scheduler is handed. */
  define(c: Omit<ScenarioContract, "bus" | "channel"> & Partial<Pick<ScenarioContract, "bus">>): CompiledScenario;
  /** Fire a contract by id, as the facade's `fire` and the triggers do. */
  fire(id: string, event?: SimEventOf<SimEventName> | null): void;
  active(bus?: AudioBus): ActiveFire | null;
  waiting(bus?: AudioBus): string[];
  /** End the playing fire as playback would: idle the bus, then `fireFinished`. */
  finish(bus?: AudioBus): void;
  /** Only the kinds named, in order — the order assertions read better without the rest. */
  only(...kinds: Call[0][]): Call[];
};

function harness(holdRules?: HoldRules): Harness {
  const calls: Call[] = [];
  const starts: FireStart[] = [];
  const contracts = new Map<string, CompiledScenario>();
  const buses = new BusTable(
    () =>
      new PendingQueue<WaitingFire>((follower, leader) =>
        (contracts.get(follower)?.raw.queueBehind ?? []).includes(leader),
      ),
  );
  const h: Harness = {
    scheduler: undefined as unknown as Scheduler,
    buses,
    calls,
    starts,
    contracts,
    silent: new Set(),
    unscripted: new Set(),
    opsFor: new Map(),
    previewFrame: { open: [sfx("tick-open.mp3", "open")], close: [sfx("tick-close.mp3", "close")] },
    timeLeft: null,
    letLineFinishMs: 0,
    heardMost: false,
    lastWords() {
      const fire = h.active();

      if (!fire) throw new Error("nothing playing");

      fire.index = fire.ops.length;
      h.scheduler.lineHeard(AudioBus.Voice);
    },
    voice: "v1",
    generation: 0,
    frames: new Set(["radio"]),
    define(c) {
      const raw: ScenarioContract = { bus: AudioBus.Voice, channel: AudioChannel.Voice, ...c };
      const entry: CompiledScenario = {
        raw,
        resolvedSequence: null,
        frame: raw.frame ?? DEFAULT_FRAME,
        enabled: true,
        unsubscribe: null,
        lastFireAt: 0,
        pendingTriggerTimer: null,
      };
      contracts.set(raw.id, entry);

      return entry;
    },
    fire(id, event = null) {
      const entry = contracts.get(id);

      if (!entry) throw new Error(`no contract ${id}`);

      h.scheduler.attemptFire(entry, event);
    },
    active: (bus = AudioBus.Voice) => buses.peek(bus)?.transport.active ?? null,
    waiting: (bus = AudioBus.Voice) => (buses.peek(bus)?.schedule.queue.ordered() ?? []).map((e) => e.id),
    finish(bus = AudioBus.Voice) {
      const state = buses.get(bus);
      const fire = state.transport.active;

      if (!fire) throw new Error("nothing playing");

      state.transport.active = null;
      state.transport.idleSince = Date.now();
      h.scheduler.fireFinished(bus, fire);
    },
    only: (...kinds) => calls.filter((c) => kinds.includes(c[0])),
  };
  const deps: SchedulerDeps = {
    contracts: { get: (id) => contracts.get(id) },
    scripts: {
      get generation() {
        return h.generation;
      },
      ensureCompiled: () => {
        calls.push(["ensureCompiled"]);
      },
      isScripted: (id) => !h.unscripted.has(id),
      compiled: (voice) =>
        voice === h.voice && h.frames.size > 0
          ? ({ frames: new Map([...h.frames].map((f) => [f, {}])) } as unknown as CompiledVoiceScript)
          : undefined,
    },
    pools: {
      currentManifest: () => ({
        clips: [],
        ambientLoop: "loop.mp3",
        ticks: { open: "tick-open.mp3", close: "tick-close.mp3" },
      }),
      restoreHeadPoolIndices: (head) => {
        calls.push(["restoreHead", head.length]);
      },
    },
    expansion: {
      prepare: (entry, event): PreparedCallout | null => {
        const id = entry.raw.id;
        calls.push(["prepare", id]);

        if (h.silent.has(id)) return null;

        const ops = h.opsFor.get(id) ?? [play(`${id}.mp3`)];

        return {
          fire: { ops, cutTail: [] },
          ctx: fireContext(event),
          commit: () => {
            calls.push(["commit", id]);
          },
        };
      },
      prepareFrame: (frameName): PreparedFramePreview | null => {
        calls.push(["prepareFrame", frameName]);

        if (h.previewFrame === null) return null;

        return {
          frame: { ...h.previewFrame, cut: [] },
          commit: () => {
            calls.push(["commit", FRAME_PREVIEW_ID]);
          },
        };
      },
    },
    playback: {
      takeBus: (start) => {
        // As `Playback.takeBus` does: the listener first, then the fire.
        h.scheduler.busTaken(start.bus);
        buses.get(start.bus).transport.active = {
          ...start,
          index: 0,
          cancelled: false,
          pauseTimer: null,
          pauseEndsAt: 0,
          usedChannels: new Set(),
        };
        calls.push(["takeBus", start.id]);
        starts.push(start);
      },
      stepNext: (bus) => {
        calls.push(["stepNext", bus]);
      },
      timeLeftMs: (_bus, limitMs) => (h.timeLeft !== null && h.timeLeft <= limitMs ? h.timeLeft : null),
      heardMost: () => h.heardMost,
      cancelActiveFire: (bus) => {
        const state = buses.peek(bus);
        const fire = state?.transport.active;

        if (!state || !fire) return;

        fire.cancelled = true;
        state.transport.active = null;
        state.transport.idleSince = Date.now();
        calls.push(["cancel", fire.id]);
        fire.onSettled?.();
      },
    },
    letLineFinishMs: () => h.letLineFinishMs,
  };
  h.scheduler = new Scheduler(logger, () => h.voice, buses, deps, holdRules);

  return h;
}

/** A gate that answers `answer` and records being asked. */
function gate(h: Harness, id: string, answer: boolean | Error): ScenarioContract["speakGate"] {
  return {
    description: `gate of ${id}`,
    admit: () => {
      h.calls.push(["gate", id]);

      if (answer instanceof Error) throw answer;

      return answer;
    },
  };
}

/**
 * Make the fake playback settle a cut fire, as `Playback.cancelActiveFire`
 * does: the bus is released first, then the fire's `onSettled` runs.
 */
function settleOnCancel(h: Harness): void {
  const deps = (h.scheduler as unknown as { deps: SchedulerDeps }).deps;
  const cancel = deps.playback.cancelActiveFire;
  deps.playback.cancelActiveFire = (bus: AudioBus) => {
    const settled = h.buses.peek(bus)?.transport.active?.onSettled;
    cancel(bus);
    settled?.();
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
});

afterEach(() => {
  vi.useRealTimers();
});

// ─── weight and interrupt ────────────────────────────────────────────────────

describe("weight and interrupt", () => {
  it("takes an idle bus: expand, commit, take, log, step — and stamps the cooldown", () => {
    const h = harness();
    const a = h.define({ id: "a", cooldown: 1000 });
    vi.setSystemTime(5000);

    h.fire("a");

    expect(h.calls).toEqual([
      ["prepare", "a"],
      ["commit", "a"],
      ["takeBus", "a"],
      ["stepNext", AudioBus.Voice],
    ]);
    expect(h.active()?.id).toBe("a");
    expect(a.lastFireAt).toBe(5000);
    expect(logged("info")).toEqual(['Playing scenario "a"']);
    expect(logged("debug")).toEqual([`Ops (1): play[${AudioChannel.Voice}] a.mp3`]);
  });

  it("drops a fire inside its cooldown before it expands", () => {
    const h = harness();
    h.define({ id: "a", cooldown: 1000 });
    vi.setSystemTime(5000);
    h.fire("a");
    h.finish();
    h.calls.length = 0;

    vi.setSystemTime(5500);
    h.fire("a");
    expect(h.calls).toEqual([]);

    vi.setSystemTime(6000);
    h.fire("a");
    expect(h.only("takeBus")).toEqual([["takeBus", "a"]]);
  });

  it("a heavier `interrupt` arrival expands BEFORE it cuts the line, stashes a queueable line, and takes the bus", () => {
    const h = harness();
    h.define({ id: "a", weight: 10, queueable: true });
    h.define({ id: "b", weight: 20, interrupt: true });
    h.fire("a");
    h.calls.length = 0;

    h.fire("b");

    expect(h.calls).toEqual([
      ["prepare", "b"],
      ["commit", "b"],
      ["cancel", "a"],
      ["takeBus", "b"],
      ["stepNext", AudioBus.Voice],
    ]);
    expect(h.active()?.id).toBe("b");
    expect(h.waiting()).toEqual(["a"]);
    // The stash already passed its gate.
    expect(h.buses.get(AudioBus.Voice).schedule.queue.ordered()[0]?.fire.admitted).toBe(true);
    expect(logged("debug")).toContain('Scenario "a" pending (1 of 1) — stashed (preempted)');
  });

  it("a fire carries its due time onto the bus and back into the queue when an interrupt cuts it (issue #1681)", () => {
    const h = harness();
    h.define({ id: "hold", weight: 10 });
    h.define({ id: "a", weight: 10, queueable: true });
    h.define({ id: "b", weight: 20, interrupt: true });
    const queue = (): readonly { id: string; dueAt: number; fire: WaitingFire }[] =>
      h.buses.get(AudioBus.Voice).schedule.queue.ordered();

    vi.setSystemTime(1000);
    h.fire("hold");
    expect(h.starts.at(-1)?.dueAt).toBe(1000);

    vi.setSystemTime(2000);
    h.fire("a"); // deferred: due now
    expect(queue().map((e) => [e.id, e.dueAt, e.fire.dueAt])).toEqual([["a", 2000, 2000]]);

    vi.setSystemTime(3000);
    h.finish(); // the replay takes the bus with the due time it waited with
    expect(h.starts.at(-1)).toMatchObject({ id: "a", dueAt: 2000 });

    vi.setSystemTime(4000);
    h.fire("b"); // cuts it: the stash keeps 2000, not the cut's 4000
    expect(h.starts.at(-1)).toMatchObject({ id: "b", dueAt: 4000 });
    expect(queue().map((e) => [e.id, e.dueAt, e.fire.dueAt])).toEqual([["a", 2000, 2000]]);
  });

  it("a heavier `interrupt` arrival that expands to nothing leaves the line playing", () => {
    const h = harness();
    h.define({ id: "a", weight: 10, queueable: true });
    h.define({ id: "b", weight: 20, interrupt: true });
    h.fire("a");
    h.calls.length = 0;
    h.silent.add("b");

    h.fire("b");

    expect(h.calls).toEqual([["prepare", "b"]]);
    expect(h.active()?.id).toBe("a");
    expect(h.waiting()).toEqual([]);
  });

  it("a heavier arrival without `interrupt` waits for the line to finish, queueable or not", () => {
    const h = harness();
    h.define({ id: "a", weight: 10 });
    h.define({ id: "b", weight: 20 });
    h.fire("a");
    h.calls.length = 0;

    h.fire("b");

    expect(h.calls).toEqual([]);
    expect(h.active()?.id).toBe("a");
    expect(h.waiting()).toEqual(["b"]);
    expect(logged("debug")).toContain('Scenario "b" pending (1 of 1) — waiting for bus (higher weight, no interrupt)');

    h.finish();
    expect(h.only("takeBus")).toEqual([["takeBus", "b"]]);
  });

  it("a same-family arrival replaces the line whatever the weights, and never stashes it", () => {
    const h = harness();
    h.define({ id: "a", weight: 50, family: "tires", queueable: true });
    h.define({ id: "b", weight: 10, family: "tires" });
    h.fire("a");
    h.calls.length = 0;

    h.fire("b");

    expect(h.calls).toEqual([
      ["prepare", "b"],
      ["commit", "b"],
      ["cancel", "a"],
      ["takeBus", "b"],
      ["stepNext", AudioBus.Voice],
    ]);
    expect(h.waiting()).toEqual([]);
  });

  it("a fire that is not stashed as a resume replays whole, and a resumable one continues from the cut with its head's takes put back", () => {
    const h = harness();
    const ops = [sfx("tick-open.mp3", "open"), play("one.mp3"), play("two.mp3"), play("three.mp3")];
    h.define({ id: "a", weight: 10, queueable: true, resumable: true });
    h.define({ id: "b", weight: 20, interrupt: true });
    h.opsFor.set("a", ops);
    h.fire("a");
    // The third op is in flight: `index` points one past it.
    h.active()!.index = 3;
    h.fire("b");
    h.calls.length = 0;

    h.finish();

    // Commit comes before the put-back of the head's takes (item 13).
    expect(h.only("prepare", "commit", "restoreHead", "takeBus")).toEqual([
      ["prepare", "a"],
      ["commit", "a"],
      ["restoreHead", 2],
      ["takeBus", "a"],
    ]);
    const start = h.starts.at(-1)!;
    expect(start.sourceStart).toBe(2);
    expect(start.prerollCount).toBe(1);
    expect(start.ops).toEqual([ops[0], ops[2], ops[3]]);
    expect(logged("info")).toContain('Resuming scenario "a"');
    expect(logged("debug")).toContain("Resumed at op 2/4");
  });

  it("replays whole, saying why, when the expansion changed while stashed", () => {
    const h = harness();
    h.define({ id: "a", weight: 10, queueable: true, resumable: true });
    h.define({ id: "b", weight: 20, interrupt: true });
    h.opsFor.set("a", [play("one.mp3"), play("two.mp3"), play("three.mp3")]);
    h.fire("a");
    h.active()!.index = 2;
    h.fire("b");
    h.opsFor.set("a", [play("one.mp3"), play("other.mp3"), play("three.mp3")]);
    h.calls.length = 0;

    h.finish();

    expect(h.only("restoreHead")).toEqual([]);
    expect(h.starts.at(-1)?.sourceStart).toBe(0);
    expect(logged("debug")).toContain('Scenario "a" replays whole — the expansion changed while stashed');
  });
});

// ─── queue or drop ───────────────────────────────────────────────────────────

describe("queue or drop", () => {
  it("defers a queueable fire of equal weight behind the line, and drops one that is not", () => {
    const h = harness();
    h.define({ id: "a" });
    h.define({ id: "queued", queueable: true });
    h.define({ id: "dropped" });
    h.fire("a");
    h.calls.length = 0;
    vi.mocked(logger.debug).mockClear();

    h.fire("queued");
    h.fire("dropped");

    // Neither reached the expansion.
    expect(h.calls).toEqual([]);
    expect(h.waiting()).toEqual(["queued"]);
    expect(logged("debug")).toEqual([
      'Scenario "queued" pending (1 of 1) — deferred (bus busy)',
      'Scenario "dropped" dropped (bus busy)',
    ]);
  });

  it("drains the queue as the bus idles, and a replay that takes nothing hands the bus to the next at once", () => {
    const h = harness();
    h.define({ id: "a" });
    h.define({ id: "b", queueable: true, weight: 60 });
    h.define({ id: "c", queueable: true, weight: 40 });
    h.fire("a");
    h.fire("c");
    h.fire("b");
    h.silent.add("b");
    h.calls.length = 0;

    h.finish();

    expect(h.only("prepare", "takeBus")).toEqual([
      ["prepare", "b"],
      ["prepare", "c"],
      ["takeBus", "c"],
    ]);
    expect(h.waiting()).toEqual([]);
    expect(logged("debug")).toEqual(
      expect.arrayContaining(['Replaying pending scenario "b"', 'Replaying pending scenario "c"']),
    );
  });

  it("drops a waiting fire whose contract was disabled meanwhile", () => {
    const h = harness();
    h.define({ id: "a" });
    const b = h.define({ id: "b", queueable: true });
    h.fire("a");
    h.fire("b");
    b.enabled = false;
    h.calls.length = 0;

    h.finish();

    expect(h.only("prepare")).toEqual([]);
    expect(logged("debug")).toContain('Scenario "b" dropped — disabled');
  });

  it("a newer fire of a group supersedes the older one still waiting", () => {
    const h = harness();
    h.define({ id: "a", pendingHoldMs: 300 });
    h.define({ id: "old", queueable: true, supersedeGroup: "fuel" });
    h.define({ id: "new", queueable: true, supersedeGroup: "fuel" });
    h.fire("a");
    h.fire("old");
    // The hold keeps `old` waiting on an idle bus.
    h.finish();
    h.calls.length = 0;

    h.fire("new");

    expect(h.waiting()).toEqual([]);
    expect(h.active()?.id).toBe("new");
    expect(logged("debug")).toContain('Scenario "old" dropped — superseded by "new"');
  });

  it("fires of a contract with a null group all wait and play in turn, and a disable drops every one", () => {
    const h = harness();
    h.define({ id: "a" });
    const line = h.define({ id: "line", queueable: true, supersedeGroup: null });
    h.fire("a");
    h.fire("line");
    h.fire("line");
    expect(h.waiting()).toHaveLength(2);

    h.finish();
    expect(h.active()?.id).toBe("line");
    expect(h.waiting()).toHaveLength(1);

    h.fire("line");
    expect(h.waiting()).toHaveLength(2);

    line.enabled = false;
    h.scheduler.cancelDisabled("line");
    expect(h.waiting()).toHaveLength(0);
  });

  it("refused fires of a contract with a null group don't stop the drain before what waits behind them", () => {
    const h = harness();
    h.define({ id: "a" });
    h.define({ id: "line", queueable: true, supersedeGroup: null });
    h.define({ id: "other", queueable: true });
    h.fire("a");
    h.fire("line");
    h.fire("line");
    h.fire("other");
    h.silent.add("line");

    h.finish();

    expect(h.active()?.id).toBe("other");
    expect(h.waiting()).toHaveLength(0);
  });

  it("an end drops every waiting fire of a contract with a null group", () => {
    const h = harness();
    h.define({ id: "a" });
    h.define({ id: "line", queueable: true, supersedeGroup: null });
    h.fire("a");
    h.fire("line");
    h.fire("line");

    expect(h.scheduler.dropWaiting(AudioBus.Voice, "line", { kind: "ended" })).toBe(true);
    expect(h.waiting()).toHaveLength(0);
    expect(h.scheduler.dropWaiting(AudioBus.Voice, "line", { kind: "ended" })).toBe(false);
  });

  it("a follower waits behind its pending leader even on an idle bus", () => {
    const h = harness();
    h.define({ id: "a", pendingHoldMs: 300 });
    h.define({ id: "leader", queueable: true });
    h.define({ id: "follower", queueBehind: ["leader"] });
    h.fire("a");
    h.fire("leader");
    h.finish();
    h.calls.length = 0;

    h.fire("follower");

    expect(h.calls).toEqual([]);
    expect(h.waiting()).toEqual(["leader", "follower"]);
    expect(logged("debug")).toContain(
      'Scenario "follower" pending (2 of 2) behind "leader" — the fire it waits behind is pending',
    );

    vi.advanceTimersByTime(300);
    expect(h.only("takeBus")).toEqual([["takeBus", "leader"]]);
    h.finish();
    expect(h.only("takeBus")).toEqual([
      ["takeBus", "leader"],
      ["takeBus", "follower"],
    ]);
  });

  it("`dropWaiting` removes and logs a waiting fire and says whether there was one; `drain` replays what waits", () => {
    const h = harness();
    h.define({ id: "a" });
    h.define({ id: "b", queueable: true });
    h.define({ id: "c", queueable: true });
    h.fire("a");
    h.fire("b");
    h.fire("c");

    expect(h.scheduler.dropWaiting(AudioBus.Voice, "b", { kind: "ended" })).toBe(true);
    expect(h.scheduler.dropWaiting(AudioBus.Voice, "b", { kind: "ended" })).toBe(false);
    expect(h.scheduler.dropWaiting(AudioBus.Background, "b", { kind: "ended" })).toBe(false);
    expect(h.waiting()).toEqual(["c"]);
    expect(logged("debug")).toContain('Scenario "b" dropped — ended');

    // A silent stop: the caller cuts through playback, then drains.
    h.buses.get(AudioBus.Voice).transport.active = null;
    h.calls.length = 0;
    h.scheduler.drain(AudioBus.Voice);

    expect(h.only("takeBus")).toEqual([["takeBus", "c"]]);
  });

  it("`cancelDisabled` cuts the line, drops the waiting entry and drains the bus", () => {
    const h = harness();
    h.define({ id: "a" });
    h.define({ id: "b", queueable: true });
    h.define({ id: "c", queueable: true });
    h.fire("a");
    h.fire("b");
    h.fire("c");
    h.calls.length = 0;

    h.scheduler.cancelDisabled("a");

    expect(h.only("cancel", "takeBus")).toEqual([
      ["cancel", "a"],
      ["takeBus", "b"],
    ]);
    h.calls.length = 0;
    vi.mocked(logger.debug).mockClear();

    h.scheduler.cancelDisabled("c");

    expect(h.calls).toEqual([]);
    expect(h.waiting()).toEqual([]);
    expect(logged("debug")).toEqual(['Scenario "c" dropped — disabled']);
  });
});

// ─── the focus floor ─────────────────────────────────────────────────────────

describe("the focus floor", () => {
  it("holds back a non-owner below the floor, lets the owner's own and anything at or above it through", () => {
    const h = harness();
    h.define({ id: "chatter", weight: 20, queueable: true });
    h.define({ id: "dropped", weight: 20 });
    h.define({ id: "own", weight: 10, focusOwner: "spotter" });
    h.define({ id: "safety", weight: 50 });
    h.scheduler.acquireFocus(AudioBus.Voice, "spotter", 50);

    h.fire("chatter");
    h.fire("dropped");
    expect(h.calls).toEqual([]);
    expect(h.waiting()).toEqual(["chatter"]);
    expect(logged("debug")).toEqual([
      'Focus acquired on bus 0 by "spotter" (floor 50)',
      'Scenario "chatter" pending (1 of 1) — deferred (below focus floor (spotter))',
      'Scenario "dropped" dropped (below focus floor (spotter))',
    ]);

    h.fire("own");
    expect(h.active()?.id).toBe("own");
    h.finish();
    // The drain leaves `chatter` parked below the floor.
    expect(h.waiting()).toEqual(["chatter"]);

    h.fire("safety");
    expect(h.active()?.id).toBe("safety");
  });

  it("releasing the floor drains what it parked; another owner's release is a no-op", () => {
    const h = harness();
    h.define({ id: "chatter", weight: 20, queueable: true });
    h.scheduler.acquireFocus(AudioBus.Voice, "spotter", 50);
    h.fire("chatter");

    h.scheduler.releaseFocus(AudioBus.Voice, "someone-else");
    expect(h.waiting()).toEqual(["chatter"]);
    expect(h.buses.get(AudioBus.Voice).schedule.holds).toEqual([{ owner: "spotter", kind: "focus", floor: 50 }]);

    h.scheduler.releaseFocus(AudioBus.Voice, "spotter");
    expect(h.buses.get(AudioBus.Voice).schedule.holds).toEqual([]);
    expect(h.only("takeBus")).toEqual([["takeBus", "chatter"]]);
    expect(logged("debug")).toContain('Focus released on bus 0 by "spotter"');
  });

  it("the drain skips, in place, what is still below a held floor", () => {
    const h = harness();
    h.define({ id: "a", weight: 50 });
    h.define({ id: "low", weight: 20, queueable: true });
    h.define({ id: "high", weight: 60, queueable: true });
    h.scheduler.acquireFocus(AudioBus.Voice, "spotter", 50);
    h.fire("a");
    h.fire("low");
    h.fire("high");
    h.calls.length = 0;

    h.finish();

    expect(h.only("takeBus")).toEqual([["takeBus", "high"]]);
    expect(h.waiting()).toEqual(["low"]);
  });
});

// ─── the quiet window ────────────────────────────────────────────────────────

describe("the quiet window (issue #1996)", () => {
  const V = AudioBus.Voice;
  const MS = 5000;
  const ROUTINE = { id: "routine", weight: 50, queueable: true };
  const FLAG = { id: "flag", weight: WEIGHT.SAFETY };
  const SPOTTER = {
    id: "spotter",
    weight: 120,
    interrupt: true,
    passes: ["quiet"],
  } satisfies Partial<ScenarioContract>;
  const open = (h: Harness, ms = MS): void => h.scheduler.openQuietWindow(V, ms);
  const quiet = (h: Harness): boolean => h.buses.get(V).schedule.holds.some(({ kind }) => kind === "quiet");

  it("cuts the playing line, which comes back when the time is up", () => {
    const h = harness();
    h.define(ROUTINE);
    h.fire("routine");

    open(h);
    expect(h.active()).toBeNull();
    expect(h.waiting()).toEqual(["routine"]);

    vi.advanceTimersByTime(MS - 1);
    expect(h.active()).toBeNull();
    vi.advanceTimersByTime(1);
    expect(h.active()?.id).toBe("routine");
    expect(quiet(h)).toBe(false);
  });

  it("ends a line the other voice tells itself, playing or waiting, and keeps the rest", () => {
    const release = vi.fn();
    const h = harness();
    h.define({ id: "told", queueable: true, speakGate: { description: "d", admit: () => true, release } });
    h.define({ ...ROUTINE, weight: 40 });
    h.fire("told");
    h.fire("routine");

    h.scheduler.openQuietWindow(V, MS, ["told"]);
    expect(h.waiting()).toEqual(["routine"]);
    expect(release).toHaveBeenCalledTimes(1);

    h.fire("told");
    expect(h.waiting()).toContain("told");
    h.scheduler.openQuietWindow(V, MS, ["told"]);
    expect(h.waiting()).toEqual(["routine"]);

    vi.advanceTimersByTime(MS);
    expect(h.active()?.id).toBe("routine");
  });

  it("leaves a playing line alone that passes it", () => {
    const h = harness();
    h.define(SPOTTER);
    h.fire("spotter");

    open(h);

    expect(h.active()?.id).toBe("spotter");
  });

  it("lets a passing line start, and plays nothing else, whatever its weight", () => {
    const h = harness();
    h.define(SPOTTER);
    h.define({ id: "critical", weight: 100, interrupt: true, queueable: true });
    open(h);

    h.fire("critical");
    expect(h.active()).toBeNull();
    h.fire("spotter");
    expect(h.active()?.id).toBe("spotter");
    h.finish();

    expect(h.active()).toBeNull();
    expect(h.waiting()).toEqual(["critical"]);
  });

  it("a passing line that waited behind the cut one plays at once", () => {
    const h = harness();
    h.define({ id: "critical", weight: 100 });
    h.define({ id: "light", weight: 10, queueable: true, passes: ["quiet"] });
    h.fire("critical");
    h.fire("light");

    open(h);

    expect(h.active()?.id).toBe("light");
  });

  it("a flag waits though it is not queueable; a lighter line that is not is dropped", () => {
    const h = harness();
    h.define(FLAG);
    h.define({ id: "nag", weight: 50 });
    open(h);

    h.fire("flag");
    h.fire("nag");
    expect(h.waiting()).toEqual(["flag"]);
    expect(logged("debug")).toContain('Scenario "nag" dropped (below quiet floor (quiet-window))');

    vi.advanceTimersByTime(MS);
    expect(h.active()?.id).toBe("flag");
  });

  it("a flag it cuts comes back; a lighter line that is not queueable doesn't", () => {
    for (const [line, waits] of [
      [FLAG, ["flag"]],
      [{ id: "nag", weight: 50 }, []],
    ] as const) {
      const h = harness();
      h.define(line);
      h.fire(line.id);
      open(h);

      expect(h.active()).toBeNull();
      expect(h.waiting()).toEqual(waits);
    }
  });

  it.each([FLAG, ROUTINE])("$id heard in full, cut in its frame's close, does not come back", (line) => {
    const h = harness();
    h.define(line);
    h.opsFor.set(line.id, [play("one.mp3"), sfx("tick-close.mp3", "close")]);
    h.fire(line.id);
    Object.assign(h.active()!, { index: 2 });

    open(h);

    expect(h.active()).toBeNull();
    expect(h.waiting()).toEqual([]);
  });

  it("drops a line that has waited past its max wait by the time it ends", () => {
    const h = harness();
    h.define({ ...ROUTINE, maxQueueWaitMs: 2000 });
    open(h);
    h.fire("routine");

    vi.advanceTimersByTime(MS);

    expect(h.active()).toBeNull();
    expect(h.waiting()).toEqual([]);
  });

  it("opening it again starts the time again", () => {
    const h = harness();
    h.define(ROUTINE);
    open(h);
    h.fire("routine");
    vi.advanceTimersByTime(3000);
    open(h);

    vi.advanceTimersByTime(MS - 1);
    expect(h.active()).toBeNull();
    vi.advanceTimersByTime(1);
    expect(h.active()?.id).toBe("routine");
  });

  it("a spotter floor raised and lowered inside it does not end it", () => {
    const h = harness();
    h.define(ROUTINE);
    open(h);
    h.fire("routine");

    h.scheduler.acquireFocus(V, "spotter", WEIGHT.SAFETY);
    h.scheduler.releaseFocus(V, "spotter");

    expect(h.active()).toBeNull();
    expect(h.waiting()).toEqual(["routine"]);
  });

  it("holds back the clip of a key press, a `skip` clip list and the frame preview", () => {
    const h = harness();
    open(h);

    expect(h.scheduler.playClips("ack", ["a.mp3"], { weight: 50, whenBusy: "interrupt", passes: ["pit-exit"] })).toBe(
      "bus-busy",
    );
    expect(h.scheduler.playClips("check", ["a.mp3"], { weight: 50, whenBusy: "skip", passes: ["pit-exit"] })).toBe(
      "bus-busy",
    );
    expect(h.scheduler.playFramePreview("radio", 100)).toBe("bus-busy");
  });

  it("a completion the cut runs cannot start a line into the silence", () => {
    const h = harness();
    settleOnCancel(h);
    h.define(ROUTINE);
    h.scheduler.playClips("ack", ["a.mp3"], { weight: 50, whenBusy: "skip", onComplete: () => h.fire("routine") });

    open(h);

    expect(h.active()).toBeNull();
    expect(h.waiting()).toEqual(["routine"]);
  });

  it.each([
    ["a session change", (h: Harness) => h.scheduler.clearForContextChange("session changed"), false],
    ["a pause", (h: Harness) => h.scheduler.cutForPause(), false],
    ["`stopAll`", (h: Harness) => h.scheduler.stopAll(), false],
    ["leaving the live view", (h: Harness) => h.scheduler.clearForContextChange("live view left"), true],
  ])("after %s", (_name, edge, stays) => {
    const h = harness();
    open(h);

    edge(h);

    expect(quiet(h)).toBe(stays);
  });

  it("the timer of a window an edge ended does not cut the next one short", () => {
    const h = harness();
    open(h);
    vi.advanceTimersByTime(4000);
    h.scheduler.clearForContextChange("session changed");
    open(h);

    vi.advanceTimersByTime(MS - 1);

    expect(quiet(h)).toBe(true);
  });

  it("`clearHolds` stops the timer", () => {
    const h = harness();
    open(h);

    h.scheduler.clearHolds();

    expect(vi.getTimerCount()).toBe(0);
  });
});

// ─── holds of several kinds ──────────────────────────────────────────────────

describe("a cut line that comes back after a quiet moment (issue #1995)", () => {
  const V = AudioBus.Voice;
  const QUIET = 2000;
  const NEWS = {
    id: "news",
    weight: 65,
    queueable: true,
    cutReplay: { quietMs: QUIET },
  } satisfies Partial<ScenarioContract>;
  const SPOTTER = { id: "spotter", weight: 120, interrupt: true };

  /** The news plays and the spotter cuts it. */
  const cutNews = (raw: Partial<ScenarioContract> = {}): Harness => {
    const h = harness();
    h.define({ ...NEWS, ...raw });
    h.define(SPOTTER);
    h.fire("news");
    h.fire("spotter");

    return h;
  };
  const timesStarted = (h: Harness): number => h.only("takeBus").filter(([, id]) => id === "news").length;

  it("waits until the bus has been idle for the quiet time, then plays whole", () => {
    const h = cutNews();
    vi.advanceTimersByTime(QUIET);
    h.finish();

    vi.advanceTimersByTime(QUIET - 1);
    expect(h.active()).toBeNull();
    vi.advanceTimersByTime(1);
    expect(h.active()?.id).toBe("news");
  });

  it("starts the wait again when another line takes the bus", () => {
    const h = cutNews();
    h.finish();
    vi.advanceTimersByTime(QUIET - 500);
    h.fire("spotter");
    vi.advanceTimersByTime(1000);
    h.finish();

    vi.advanceTimersByTime(QUIET - 1);
    expect(h.active()).toBeNull();
    vi.advanceTimersByTime(1);
    expect(h.active()?.id).toBe("news");
  });

  it("counts no time under a hold whose floor is lowered", () => {
    const h = cutNews();
    h.finish();
    h.scheduler.acquireFocus(V, "spotter-floor", 100);
    vi.advanceTimersByTime(QUIET - 500);
    h.scheduler.acquireFocus(V, "spotter-floor", 25);

    vi.advanceTimersByTime(QUIET - 1);
    expect(h.active()).toBeNull();
    vi.advanceTimersByTime(1);
    expect(h.active()?.id).toBe("news");
  });

  it("leaves the radio free for what the driver asks for meanwhile", () => {
    const h = cutNews();
    expect(h.scheduler.playFramePreview("radio", 100)).toBe("bus-busy");
    h.finish();

    expect(h.scheduler.playFramePreview("radio", 100)).toBe("playing");
  });

  it.each([true, false])("keeps what its gate claimed only when it was mostly heard (%s)", (heard) => {
    const release = vi.fn();
    const h = harness();
    h.define({ ...NEWS, speakGate: { description: "d", admit: () => true, release } });
    h.fire("news");
    h.heardMost = heard;
    h.scheduler.stopAll();

    expect(release).toHaveBeenCalledTimes(heard ? 0 : 1);
  });

  it("lets a lighter waiting line past", () => {
    const h = cutNews();
    h.define({ id: "chatter", weight: 25, queueable: true });
    h.fire("chatter");
    h.finish();
    expect(h.active()?.id).toBe("chatter");

    h.finish();
    expect(h.active()).toBeNull();
    vi.advanceTimersByTime(QUIET);
    expect(h.active()?.id).toBe("news");
  });

  it("does not count the time under a hold", () => {
    const h = cutNews();
    h.scheduler.acquireFocus(V, "spotter-floor", 100);
    h.finish();
    vi.advanceTimersByTime(QUIET + 500);
    expect(h.active()).toBeNull();

    h.scheduler.releaseFocus(V, "spotter-floor");
    vi.advanceTimersByTime(QUIET - 1);
    expect(h.active()).toBeNull();
    vi.advanceTimersByTime(1);
    expect(h.active()?.id).toBe("news");
  });

  it("is asked its gate again, and its claim is given up when that refuses", () => {
    const release = vi.fn();
    const h = cutNews({ speakGate: { description: "still true", admit: () => true, readmit: () => false, release } });
    h.finish();
    vi.advanceTimersByTime(QUIET);

    expect(h.active()).toBeNull();
    expect(h.waiting()).toEqual([]);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("is dropped by a second cut, and gives its claim up", () => {
    const release = vi.fn();
    const h = cutNews({ speakGate: { description: "once", admit: () => true, release } });
    h.finish();
    vi.advanceTimersByTime(QUIET);
    h.fire("spotter");

    expect(h.waiting()).toEqual([]);
    expect(release).toHaveBeenCalledTimes(1);
    expect(logged("debug")).toContain('Scenario "news" dropped — cut twice');

    h.finish();
    vi.advanceTimersByTime(QUIET * 2);
    expect(timesStarted(h)).toBe(2);
  });

  it("does not come back when most of it was heard, and keeps its claim", () => {
    const release = vi.fn();
    const h = harness();
    h.define({ ...NEWS, speakGate: { description: "once", admit: () => true, release } });
    h.define(SPOTTER);
    h.fire("news");
    h.heardMost = true;
    h.fire("spotter");

    expect(h.waiting()).toEqual([]);
    expect(release).not.toHaveBeenCalled();
    expect(logged("debug")).toContain('Scenario "news" dropped — mostly heard');
  });

  it("is dropped when no quiet moment comes within its max wait", () => {
    const h = cutNews({ maxQueueWaitMs: 3000 });
    vi.advanceTimersByTime(1500);
    h.finish();
    vi.advanceTimersByTime(QUIET);

    expect(h.active()).toBeNull();
    expect(h.waiting()).toEqual([]);
    expect(timesStarted(h)).toBe(1);
  });

  it("only a cut line waits: one that never played takes the idle bus at once", () => {
    const h = harness();
    h.define(NEWS);
    h.define(SPOTTER);
    h.fire("spotter");
    h.fire("news");
    h.finish();

    expect(h.active()?.id).toBe("news");
  });

  it("leaves no timer behind when everything is stopped", () => {
    const h = cutNews();
    h.finish();
    expect(vi.getTimerCount()).toBe(1);

    h.scheduler.stopAll();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("holds of several kinds (issue #2109)", () => {
  // The scheduler ships with one kind; these stand in for the ones to come.
  const LASTING = "lasting" as HoldKind;
  const BRIEF = "brief" as HoldKind;
  const RULES: HoldRules = {
    ...HOLD_KINDS,
    ...{
      lasting: { endsOn: { "session changed": false, "live view left": false, "sim paused": false, "stop all": true } },
      brief: { endsOn: { "session changed": true, "live view left": true, "sim paused": true, "stop all": true } },
    },
  };
  const lasting = { owner: "exit", kind: LASTING, floor: 70 };
  const brief = { owner: "report", kind: BRIEF, floor: 70 };
  const V = AudioBus.Voice;
  const CLIPS = ["ack.mp3"];
  const holds = (h: Harness) => h.buses.get(V).schedule.holds;

  it.each([
    ["the first placed", lasting, brief],
    ["the last placed", brief, lasting],
  ])("two holds of different owners: lifting %s first leaves the other in the way", (_name, first, second) => {
    const h = harness(RULES);
    h.define({ id: "line", weight: 50, queueable: true });
    h.scheduler.placeHold(V, lasting);
    h.scheduler.placeHold(V, brief);
    h.fire("line");

    h.scheduler.liftHold(V, first);
    expect(holds(h)).toEqual([second]);
    expect(h.active()).toBeNull();
    expect(h.waiting()).toEqual(["line"]);

    h.scheduler.liftHold(V, second);
    expect(h.active()?.id).toBe("line");
  });

  it("one owner can have two holds of different kinds, and lifts each on its own", () => {
    const h = harness(RULES);
    h.scheduler.acquireFocus(V, "spotter", 70);
    h.scheduler.placeHold(V, { ...lasting, owner: "spotter" });

    h.scheduler.releaseFocus(V, "spotter");

    expect(holds(h)).toEqual([{ ...lasting, owner: "spotter" }]);
  });

  it("the owner's own line passes its hold and waits under another's", () => {
    const h = harness(RULES);
    h.define({ id: "own", weight: 10, focusOwner: "spotter", queueable: true });
    h.scheduler.acquireFocus(V, "spotter", 70);
    h.scheduler.placeHold(V, lasting);

    h.fire("own");
    expect(h.waiting()).toEqual(["own"]);
    expect(logged("debug")).toContain('Scenario "own" pending (1 of 1) — deferred (below lasting floor (exit))');

    h.scheduler.liftHold(V, lasting);
    expect(h.active()?.id).toBe("own");
  });

  describe.each([
    ["a kind it passes", LASTING, true],
    ["a kind it does not pass", BRIEF, false],
  ])("under %s", (_name, kind, passes) => {
    const hold = { owner: "someone", kind, floor: 70 };
    const line = { id: "line", weight: 50, queueable: true, passes: [LASTING] };

    it("a fire", () => {
      const h = harness(RULES);
      h.define(line);
      h.scheduler.placeHold(V, hold);
      h.fire("line");

      expect(h.active()?.id).toBe(passes ? "line" : undefined);
      expect(h.waiting()).toEqual(passes ? [] : ["line"]);
    });

    it("a waiting line, asked by the drain", () => {
      const h = harness(RULES);
      h.define({ id: "running", weight: 100 });
      h.define(line);
      h.fire("running");
      h.fire("line");
      h.scheduler.placeHold(V, hold);
      h.finish();

      expect(h.active()?.id).toBe(passes ? "line" : undefined);
      expect(h.waiting()).toEqual(passes ? [] : ["line"]);
    });

    it("a key press", () => {
      const h = harness(RULES);
      h.scheduler.placeHold(V, hold);

      expect(h.scheduler.playClips("ack", CLIPS, { weight: 50, whenBusy: "interrupt", passes: [LASTING] })).toBe(
        passes ? "playing" : "bus-busy",
      );
    });

    it("a `skip` clip list is refused by any hold it does not pass, and the preview by every one", () => {
      const h = harness(RULES);
      h.scheduler.placeHold(V, { ...hold, floor: 1 });

      expect(h.scheduler.playFramePreview("radio", 100)).toBe("bus-busy");
      expect(h.scheduler.playClips("check", CLIPS, { weight: 50, whenBusy: "skip", passes: [LASTING] })).toBe(
        passes ? "playing" : "bus-busy",
      );
    });
  });

  it("the preview, which the driver asks for, plays under the hold before a coming call", () => {
    const h = harness();
    h.scheduler.placeHold(V, { owner: "exit", kind: "pit-exit", floor: 70 });

    expect(h.scheduler.playFramePreview("radio", 100)).toBe("playing");
  });

  it("a `skip` clip list still finds the bus busy while a line waits for a hold it passes", () => {
    const h = harness(RULES);
    h.define({ id: "line", weight: 50, queueable: true });
    h.scheduler.placeHold(V, lasting);
    h.fire("line");

    expect(h.scheduler.playClips("check", CLIPS, { weight: 50, whenBusy: "skip", passes: [LASTING] })).toBe("bus-busy");
  });

  it("a fire and the drain agree on every hold", () => {
    const lines = [
      { id: "plain", weight: 50 },
      { id: "at-the-floor", weight: 70 },
      { id: "own", weight: 50, focusOwner: "spotter" },
      { id: "passing", weight: 50, passes: [LASTING] },
    ];
    const lists: BusHold[][] = [
      [],
      [{ owner: "spotter", kind: "focus", floor: 70 }],
      [lasting],
      [brief],
      [{ owner: "spotter", kind: "focus", floor: 70 }, lasting],
      [lasting, brief],
    ];

    for (const list of lists) {
      for (const line of lines) {
        const offered = harness(RULES);
        offered.define({ ...line, queueable: true });
        list.forEach((hold) => offered.scheduler.placeHold(V, hold));
        offered.fire(line.id);

        const drained = harness(RULES);
        drained.define({ id: "running", weight: 100 });
        drained.define({ ...line, queueable: true });
        drained.fire("running");
        drained.fire(line.id);
        list.forEach((hold) => drained.scheduler.placeHold(V, hold));
        drained.finish();

        expect(drained.active()?.id, `${line.id} under ${JSON.stringify(list)}`).toBe(offered.active()?.id);
        expect(drained.waiting()).toEqual(offered.waiting());
      }
    }
  });

  it("each event ends the holds whose kind says so, and the focus floor only at `stopAll`", () => {
    const focus: BusHold = { owner: "spotter", kind: "focus", floor: 70 };
    const placed = (): Harness => {
      const h = harness(RULES);
      [focus, lasting, brief].forEach((hold) => h.scheduler.placeHold(V, hold));

      return h;
    };

    const session = placed();
    session.scheduler.clearForContextChange("session changed");
    expect(holds(session)).toEqual([focus, lasting]);
    expect(logged("debug")).toContain('Brief of "report" ended on bus 0 — session changed');

    const pause = placed();
    pause.scheduler.cutForPause();
    expect(holds(pause)).toEqual([focus, lasting]);

    const stopped = placed();
    stopped.scheduler.stopAll();
    expect(holds(stopped)).toEqual([]);
  });

  it("a kept fire plays at a live-view exit that ended the hold in its way", () => {
    const h = harness(RULES);
    h.define({ id: "result", weight: 50, queueable: true, keepOnLiveViewExit: true });
    h.scheduler.placeHold(V, brief);
    h.fire("result");

    h.scheduler.clearForContextChange("live view left");

    expect(h.active()?.id).toBe("result");
  });

  it("a pause: a clip and the preview play on a free bus, a hold still bars a clip, a readout passes every hold", () => {
    const h = harness(RULES);
    h.define({ id: "readout", weight: 10, playsWhilePaused: true });
    h.scheduler.cutForPause();

    expect(h.scheduler.playFramePreview("radio", 100)).toBe("playing");
    expect(h.scheduler.playClips("ack", CLIPS, { weight: 50, whenBusy: "interrupt" })).toBe("playing");
    h.finish();

    h.scheduler.placeHold(V, lasting);
    expect(h.scheduler.playClips("ack", CLIPS, { weight: 50, whenBusy: "interrupt" })).toBe("bus-busy");
    h.fire("readout");
    expect(h.active()?.id).toBe("readout");
  });

  it("on a tie with the running line a clip cuts and an `interrupt` contract waits", () => {
    const byClip = harness();
    byClip.define({ id: "running", weight: 50 });
    byClip.fire("running");
    byClip.scheduler.playClips("ack", CLIPS, { weight: 50, whenBusy: "interrupt" });
    expect(byClip.active()?.id).toBe("ack");

    const byContract = harness();
    byContract.define({ id: "running", weight: 50 });
    byContract.define({ id: "equal", weight: 50, interrupt: true, queueable: true });
    byContract.fire("running");
    byContract.fire("equal");
    expect(byContract.active()?.id).toBe("running");
    expect(byContract.waiting()).toEqual(["equal"]);
  });
});

// ─── the hold ────────────────────────────────────────────────────────────────

describe("the hold", () => {
  it("a finishing fire with `pendingHoldMs` and something waiting holds the drain for its window", () => {
    const h = harness();
    h.define({ id: "mark", pendingHoldMs: 300 });
    h.define({ id: "line", queueable: true });
    h.fire("mark");
    h.fire("line");
    h.calls.length = 0;

    h.finish();

    expect(h.calls).toEqual([]);
    expect(h.buses.get(AudioBus.Voice).schedule.holdTimer).not.toBeNull();
    expect(logged("debug")).toContain('Pending drain held for 300 ms after "mark"');

    vi.advanceTimersByTime(299);
    expect(h.calls).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(h.only("takeBus")).toEqual([["takeBus", "line"]]);
    expect(h.buses.get(AudioBus.Voice).schedule.holdTimer).toBeNull();
  });

  it("arms no hold when nothing waits", () => {
    const h = harness();
    h.define({ id: "mark", pendingHoldMs: 300 });
    h.fire("mark");

    h.finish();

    expect(h.buses.get(AudioBus.Voice).schedule.holdTimer).toBeNull();
    expect(logged("debug")).not.toContain('Pending drain held for 300 ms after "mark"');
  });

  it("a bus take during the hold clears it (`busTaken`), and it re-arms at that fire's finish", () => {
    const h = harness();
    h.define({ id: "mark", pendingHoldMs: 300 });
    h.define({ id: "line", queueable: true, weight: 10 });
    h.define({ id: "next-mark", pendingHoldMs: 300, weight: 60 });
    h.fire("mark");
    h.fire("line");
    h.finish();
    expect(h.buses.get(AudioBus.Voice).schedule.holdTimer).not.toBeNull();

    h.fire("next-mark");
    expect(h.active()?.id).toBe("next-mark");
    expect(h.buses.get(AudioBus.Voice).schedule.holdTimer).toBeNull();

    vi.advanceTimersByTime(300);
    // The first hold's timer was cancelled: `line` is still waiting.
    expect(h.waiting()).toEqual(["line"]);

    h.finish();
    expect(h.buses.get(AudioBus.Voice).schedule.holdTimer).not.toBeNull();
  });

  it("`clearHolds` cancels every armed hold without draining", () => {
    const h = harness();
    h.define({ id: "mark", pendingHoldMs: 300 });
    h.define({ id: "line", queueable: true });
    h.fire("mark");
    h.fire("line");
    h.finish();

    h.scheduler.clearHolds();
    vi.advanceTimersByTime(300);

    expect(h.buses.get(AudioBus.Voice).schedule.holdTimer).toBeNull();
    expect(h.waiting()).toEqual(["line"]);
    expect(h.only("takeBus")).toEqual([["takeBus", "mark"]]);
  });

  it("`stopAll` cuts the line, clears the queue, the hold and the floor on every bus, unlogged", () => {
    const h = harness();
    h.define({ id: "a" });
    h.define({ id: "b", queueable: true });
    h.define({ id: "bg", bus: AudioBus.Background });
    h.define({ id: "mark", pendingHoldMs: 300, bus: AudioBus.Background });
    h.define({ id: "line", queueable: true, bus: AudioBus.Background });
    h.scheduler.acquireFocus(AudioBus.Voice, "spotter", 50);
    h.fire("a");
    h.fire("b");
    h.fire("mark");
    h.fire("line");
    h.finish(AudioBus.Background);
    h.calls.length = 0;
    vi.mocked(logger.debug).mockClear();

    h.scheduler.stopAll();

    expect(h.calls).toEqual([["cancel", "a"]]);
    expect(h.waiting()).toEqual([]);
    expect(h.waiting(AudioBus.Background)).toEqual([]);
    expect(h.buses.get(AudioBus.Voice).schedule.holds).toEqual([]);
    expect(h.buses.get(AudioBus.Background).schedule.holdTimer).toBeNull();
    expect(logged("debug")).toEqual([]);
  });
});

// ─── a session change and the stash ──────────────────────────────────────────

describe("a session change", () => {
  it("clears every bus's queue, logging each fire, and cancels an armed hold", () => {
    const h = harness();
    h.define({ id: "mark", pendingHoldMs: 300 });
    h.define({ id: "line", queueable: true });
    h.define({ id: "bg", bus: AudioBus.Background });
    h.define({ id: "bg-line", queueable: true, bus: AudioBus.Background });
    h.fire("mark");
    h.fire("line");
    h.fire("bg");
    h.fire("bg-line");
    h.finish();
    vi.mocked(logger.debug).mockClear();

    h.scheduler.clearForContextChange("session changed");

    expect(h.waiting()).toEqual([]);
    expect(h.waiting(AudioBus.Background)).toEqual([]);
    expect(h.buses.get(AudioBus.Voice).schedule.holdTimer).toBeNull();
    expect(logged("debug")).toEqual([
      'Scenario "line" dropped — session changed',
      'Scenario "bg-line" dropped — session changed',
    ]);
    // The line still playing on the Background bus is untouched.
    expect(h.active(AudioBus.Background)?.id).toBe("bg");
  });

  it("a line still playing from the old session is dropped, not stashed, when an interrupt cuts it", () => {
    const h = harness();
    h.define({ id: "a", weight: 10, queueable: true, resumable: true });
    h.define({ id: "b", weight: 20, interrupt: true });
    h.fire("a");
    expect(h.starts.at(-1)?.contextGeneration).toBe(0);
    h.scheduler.clearForContextChange("session changed");
    h.calls.length = 0;

    h.fire("b");

    expect(h.only("cancel", "takeBus")).toEqual([
      ["cancel", "a"],
      ["takeBus", "b"],
    ]);
    expect(h.waiting()).toEqual([]);
    expect(h.starts.at(-1)?.contextGeneration).toBe(1);
    expect(logged("debug")).toContain('Scenario "a" dropped — session changed');
  });

  it("an ended fire's cut tail is never stashed", () => {
    const h = harness();
    h.define({ id: "a", weight: 10, queueable: true });
    h.define({ id: "b", weight: 20, interrupt: true });
    h.fire("a");
    h.active()!.ended = true;

    h.fire("b");

    expect(h.waiting()).toEqual([]);
    expect(h.active()?.id).toBe("b");
  });
});

// ─── gate then commit ────────────────────────────────────────────────────────

describe("the speak-time gate", () => {
  it("is asked after the expansion and before the commit; an admitted fire commits and plays", () => {
    const h = harness();
    h.define({ id: "a", speakGate: gate(h, "a", true) });

    h.fire("a");

    expect(h.only("prepare", "gate", "commit", "takeBus")).toEqual([
      ["prepare", "a"],
      ["gate", "a"],
      ["commit", "a"],
      ["takeBus", "a"],
    ]);
  });

  it("a refusal commits nothing, takes no bus, stamps no cooldown and cuts nothing in flight", () => {
    const h = harness();
    h.define({ id: "line", weight: 10 });
    const a = h.define({ id: "a", weight: 20, interrupt: true, cooldown: 1000, speakGate: gate(h, "a", false) });
    h.fire("line");
    h.calls.length = 0;

    h.fire("a");

    expect(h.calls).toEqual([
      ["prepare", "a"],
      ["gate", "a"],
    ]);
    expect(h.active()?.id).toBe("line");
    expect(a.lastFireAt).toBe(0);
    expect(logged("debug")).toContain('Scenario "a" skipped — speak-time gate: gate of a');
  });

  it("a gate that throws is logged at error and read as a refusal", () => {
    const h = harness();
    h.define({ id: "a", speakGate: gate(h, "a", new Error("boom")) });

    h.fire("a");

    expect(h.only("commit", "takeBus")).toEqual([]);
    expect(logged("error")).toEqual(['Scenario "a" speak-time gate failed: boom']);
    expect(logged("debug")).toContain('Scenario "a" skipped — speak-time gate: gate of a');
  });

  it("is not asked again of a fire an interrupt cut: the stash replays admitted", () => {
    const h = harness();
    h.define({ id: "a", weight: 10, queueable: true, speakGate: gate(h, "a", true) });
    h.define({ id: "b", weight: 20, interrupt: true });
    h.fire("a");
    h.fire("b");
    h.finish();

    expect(h.only("gate")).toEqual([["gate", "a"]]);
    expect(h.only("takeBus")).toEqual([
      ["takeBus", "a"],
      ["takeBus", "b"],
      ["takeBus", "a"],
    ]);
  });

  it("is told when a line it admitted was cut and will not come back, and never of one still unheard (#1199)", () => {
    const h = harness();
    const released = vi.fn();
    h.define({
      id: "a",
      weight: 10,
      queueable: true,
      supersedeGroup: "g",
      speakGate: { ...gate(h, "a", true)!, release: released },
    });
    h.define({ id: "newer", weight: 10, queueable: true, supersedeGroup: "g" });
    h.define({ id: "cutter", weight: 20, interrupt: true });

    // Waiting unheard, and replaced: there is nothing to take back.
    h.fire("cutter");
    h.fire("a");
    h.fire("newer");
    expect(released).not.toHaveBeenCalled();
    h.finish();
    h.finish();

    // Cut, waiting to come back, and replaced.
    h.fire("a");
    h.fire("cutter");
    expect(released).not.toHaveBeenCalled();
    h.fire("newer");
    expect(released).toHaveBeenCalledTimes(1);
  });

  it.each<[string, Partial<ScenarioContract>, (h: ReturnType<typeof harness>) => void]>([
    ["cut by a line it does not come back after", { dropWhenCut: true }, (h) => h.fire("cutter")],
    ["replaced by its own family", { family: "f" }, (h) => h.fire("sibling")],
    ["stopped with the engine", {}, (h) => h.scheduler.stopAll()],
    ["waiting to come back as the engine stops", {}, (h) => (h.fire("cutter"), h.scheduler.stopAll())],
    ["cut by a pause", {}, (h) => h.scheduler.cutForPause()],
    ["switched off", {}, (h) => h.scheduler.cancelDisabled("a")],
    ["switched off while waiting to come back", {}, (h) => (h.fire("cutter"), h.scheduler.cancelDisabled("a"))],
  ])("is told once of a line %s (#1199)", (_, more, lose) => {
    const h = harness();
    const released = vi.fn();
    h.define({
      id: "a",
      weight: 10,
      queueable: true,
      ...more,
      speakGate: { ...gate(h, "a", true)!, release: released },
    });
    h.define({ id: "sibling", weight: 10, family: "f" });
    h.define({ id: "cutter", weight: 20, interrupt: true });

    h.fire("a");
    lose(h);
    expect(released).toHaveBeenCalledTimes(1);
  });

  it("is not told of a line cut in its close, which was heard, though it never comes back (#1199)", () => {
    const h = harness();
    const released = vi.fn();
    h.define({ id: "a", weight: 10, queueable: true, speakGate: { ...gate(h, "a", true)!, release: released } });
    h.define({ id: "cutter", weight: 20, interrupt: true });
    h.opsFor.set("a", [play("one.mp3"), sfx("tick-close.mp3", "close")]);

    for (const lose of [() => h.scheduler.stopAll(), () => (h.silent.add("a"), h.finish())]) {
      h.silent.delete("a");
      h.fire("a");
      h.active()!.index = 2;
      h.fire("cutter");
      expect(h.waiting()).toEqual(["a"]);
      lose();
      expect(h.waiting()).toEqual([]);
    }

    expect(released).not.toHaveBeenCalled();
  });

  it("is told of a finished line with a clip that did not start, before the next one's gate asks (#1119)", () => {
    const h = harness();
    const order: string[] = [];
    h.define({
      id: "a",
      weight: 10,
      speakGate: { ...gate(h, "a", true)!, release: () => void order.push("released") },
    });
    h.define({
      id: "next",
      weight: 10,
      queueable: true,
      speakGate: { description: "asks", admit: () => order.push("asked") > 0 },
    });

    h.fire("a");
    h.fire("next");
    h.active()!.bodyRefused = true;
    h.finish();
    expect(order).toEqual(["released", "asked"]);
  });

  it("is told of a line that resumes after a clip that did not start, and not of one that replays whole (#1119)", () => {
    const h = harness();
    const released = vi.fn();
    h.define({
      id: "a",
      weight: 10,
      queueable: true,
      resumable: true,
      speakGate: { ...gate(h, "a", true)!, release: released },
    });
    h.define({ id: "cutter", weight: 20, interrupt: true });
    h.opsFor.set("a", [play("one.mp3"), play("two.mp3")]);

    for (const generation of [1, 0]) {
      h.fire("a");
      // The second clip is in flight.
      Object.assign(h.active()!, { index: 2, bodyRefused: true });
      h.fire("cutter");
      // A changed pack makes the first line replay whole.
      h.generation += generation;
      h.finish();
      expect(h.active()!.sourceStart).toBe(generation === 1 ? 0 : 1);
      h.finish();
      expect(released).toHaveBeenCalledTimes(generation === 1 ? 0 : 1);
    }
  });

  it("is told of a line cut in its close when one of its clips did not start (#1119)", () => {
    const h = harness();
    const released = vi.fn();
    h.define({ id: "a", weight: 10, speakGate: { ...gate(h, "a", true)!, release: released } });
    h.opsFor.set("a", [play("one.mp3"), sfx("tick-close.mp3", "close")]);

    h.fire("a");
    Object.assign(h.active()!, { index: 2, bodyRefused: true });
    h.scheduler.stopAll();
    expect(released).toHaveBeenCalledTimes(1);
  });

  it("is not told of a line heard once whose replay is cut (#1199)", () => {
    const h = harness();
    const released = vi.fn();
    h.define({ id: "a", weight: 10, queueable: true, speakGate: { ...gate(h, "a", true)!, release: released } });
    h.define({ id: "cutter", weight: 20, interrupt: true });
    h.opsFor.set("a", [play("one.mp3"), sfx("tick-close.mp3", "close")]);

    // Cut in its close, then twice more in the replay: by a line it comes back after, and for good.
    h.fire("a");
    h.active()!.index = 2;
    h.fire("cutter");
    h.finish();
    h.fire("cutter");
    h.finish();
    h.scheduler.stopAll();

    expect(h.only("takeBus").filter(([, id]) => id === "a")).toHaveLength(3);
    expect(released).not.toHaveBeenCalled();
  });

  it("asks readmit, not admit, of a cut line that comes back, and gives its claim up on a no (#1199)", () => {
    const h = harness();
    const released = vi.fn();
    let isStillTrue = true;
    const speakGate = { ...gate(h, "a", true)!, readmit: () => isStillTrue, release: released };
    h.define({ id: "a", weight: 10, queueable: true, speakGate });
    h.define({ id: "cutter", weight: 20, interrupt: true });

    h.fire("a");
    h.fire("cutter");
    h.finish();
    expect(h.only("gate")).toEqual([["gate", "a"]]);
    expect(h.only("takeBus")).toHaveLength(3);
    expect(released).not.toHaveBeenCalled();

    isStillTrue = false;
    h.fire("cutter");
    h.finish();
    expect(h.only("takeBus")).toHaveLength(4);
    expect(released).toHaveBeenCalledTimes(1);
  });

  it("survives a release that throws, logging it", () => {
    const h = harness();
    const release = (): void => {
      throw new Error("boom");
    };
    h.define({
      id: "a",
      weight: 10,
      queueable: true,
      supersedeGroup: "g",
      speakGate: { ...gate(h, "a", true)!, release },
    });
    h.define({ id: "newer", weight: 10, queueable: true, supersedeGroup: "g" });
    h.define({ id: "cutter", weight: 20, interrupt: true });

    h.fire("a");
    h.fire("cutter");
    h.fire("newer");

    expect(h.waiting()).toEqual(["newer"]);
    expect(logged("error")).toEqual(['Scenario "a" speak-time gate release failed: boom']);
  });

  it("is asked, for the first time, of a fire deferred before it expanded", () => {
    const h = harness();
    h.define({ id: "line" });
    h.define({ id: "a", queueable: true, speakGate: gate(h, "a", true) });
    h.fire("line");
    h.fire("a");
    expect(h.only("gate")).toEqual([]);

    h.finish();

    expect(h.only("prepare", "gate", "commit", "takeBus").slice(-4)).toEqual([
      ["prepare", "a"],
      ["gate", "a"],
      ["commit", "a"],
      ["takeBus", "a"],
    ]);
  });
});

// ─── the frame preview ───────────────────────────────────────────────────────

describe("the frame preview", () => {
  it("compiles first, then answers `no-frame` for no voice or a frame the voice does not define", () => {
    const h = harness();
    const onComplete = vi.fn();

    h.voice = null;
    expect(h.scheduler.playFramePreview("radio", 500, onComplete)).toBe("no-frame");
    h.voice = "v1";
    expect(h.scheduler.playFramePreview("other", 500, onComplete)).toBe("no-frame");

    expect(h.calls).toEqual([["ensureCompiled"], ["ensureCompiled"]]);
    expect(onComplete).not.toHaveBeenCalled();
    expect(logged("debug")).toEqual([
      'Frame preview "radio" unavailable for voice "(none)"',
      'Frame preview "other" unavailable for voice "v1"',
    ]);
  });

  it("answers `bus-busy` when the Voice bus plays, holds a waiting fire or a focus floor, before anything expands", () => {
    const h = harness();
    h.define({ id: "a" });
    h.define({ id: "b", queueable: true });

    h.fire("a");
    expect(h.scheduler.playFramePreview("radio", 500)).toBe("bus-busy");
    h.fire("b");
    h.scheduler.clearForContextChange("session changed");
    h.finish();
    expect(h.active()).toBeNull();
    h.scheduler.acquireFocus(AudioBus.Voice, "spotter", 50);
    expect(h.scheduler.playFramePreview("radio", 500)).toBe("bus-busy");
    h.scheduler.releaseFocus(AudioBus.Voice, "spotter");
    h.define({ id: "mark", pendingHoldMs: 300 });
    h.define({ id: "line", queueable: true });
    h.fire("mark");
    h.fire("line");
    h.finish();
    expect(h.scheduler.playFramePreview("radio", 500)).toBe("bus-busy");

    expect(h.only("prepareFrame")).toEqual([]);
    expect(logged("debug").filter((l) => l.startsWith("Frame preview"))).toEqual([
      'Frame preview "radio" skipped — the Voice bus is in use',
      'Frame preview "radio" skipped — the Voice bus is in use',
      'Frame preview "radio" skipped — the Voice bus is in use',
    ]);
  });

  it("answers `no-frame` when the frame aborts", () => {
    const h = harness();
    h.previewFrame = null;

    expect(h.scheduler.playFramePreview("radio", 500)).toBe("no-frame");
    expect(h.calls).toEqual([["ensureCompiled"], ["prepareFrame", "radio"]]);
  });

  it("commits at once, then completes on the spot when both halves are empty", () => {
    const h = harness();
    const onComplete = vi.fn();
    h.previewFrame = { open: [], close: [] };

    expect(h.scheduler.playFramePreview("radio", 500, onComplete)).toBe("playing");

    expect(h.calls).toEqual([["ensureCompiled"], ["prepareFrame", "radio"], ["commit", FRAME_PREVIEW_ID]]);
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(h.active()).toBeNull();
  });

  it("plays the open, the hold and the close under the preview id, with `onComplete` as the fire's `onSettled`", () => {
    const h = harness();
    const onComplete = vi.fn();

    expect(h.scheduler.playFramePreview("radio", 500, onComplete)).toBe("playing");

    expect(h.only("commit", "takeBus", "stepNext")).toEqual([
      ["commit", FRAME_PREVIEW_ID],
      ["takeBus", FRAME_PREVIEW_ID],
      ["stepNext", AudioBus.Voice],
    ]);
    const start = h.starts.at(-1)!;
    expect(start.ops).toEqual([sfx("tick-open.mp3", "open"), pause(500), sfx("tick-close.mp3", "close")]);
    expect(start.weight).toBe(0);
    expect(start.onSettled).toBe(onComplete);
    expect(onComplete).not.toHaveBeenCalled();
    expect(logged("info")).toEqual(['Playing frame preview "radio" for voice "v1"']);
    expect(logged("debug")).toEqual([
      `Ops (3): open:play[${AudioChannel.SFX}] tick-open.mp3 | pause:500 | close:play[${AudioChannel.SFX}] tick-close.mp3`,
    ]);
  });

  it("yields to a callout: the arriving fire treats the bus as idle and cuts the preview only once it has expanded", () => {
    const h = harness();
    h.define({ id: "a", queueable: true });
    h.define({ id: "aborts", queueable: true });
    h.silent.add("aborts");
    h.scheduler.playFramePreview("radio", 500);
    h.calls.length = 0;

    h.fire("aborts");
    expect(h.calls).toEqual([["prepare", "aborts"]]);
    expect(h.active()?.id).toBe(FRAME_PREVIEW_ID);

    h.fire("a");
    expect(h.calls.slice(1)).toEqual([
      ["prepare", "a"],
      ["commit", "a"],
      ["cancel", FRAME_PREVIEW_ID],
      ["takeBus", "a"],
      ["stepNext", AudioBus.Voice],
    ]);
    // Nothing of the preview was stashed.
    expect(h.waiting()).toEqual([]);
  });
});

// ─── a clip fire (issue #1696) ───────────────────────────────────────────────

describe("a clip fire", () => {
  const CLIPS = ["voice/v1/names/niklas.mp3", "voice/v1/toggle/radio-check-01.mp3"];
  const SKIP = { weight: 50, whenBusy: "skip" } as const;

  it("takes an idle bus with the clips as play ops on Voice — no frame, no cut tail, no event — and logs the id", () => {
    const h = harness();
    h.scheduler.clearForContextChange("session changed");
    vi.setSystemTime(7000);

    expect(h.scheduler.playClips("clips", CLIPS, SKIP)).toBe("playing");

    expect(h.calls).toEqual([
      ["takeBus", "clips"],
      ["stepNext", AudioBus.Voice],
    ]);
    const start = h.starts.at(-1)!;
    expect(start).toEqual({
      id: "clips",
      bus: AudioBus.Voice,
      weight: 50,
      ops: [play(CLIPS[0]), play(CLIPS[1])],
      sourceOps: start.ops,
      sourceStart: 0,
      prerollCount: 0,
      event: null,
      contextGeneration: 1,
      // Its own start (issue #1681): never stashed, so never read.
      dueAt: 7000,
      cutTail: [],
      ended: false,
      onSettled: undefined,
    });
    expect(start.sourceOps).toBe(start.ops);
    expect(start.ops.every((op) => op.frame === undefined)).toBe(true);
    expect(logged("info")).toEqual(['Playing clips "clips"']);
    expect(logged("debug")).toEqual([
      `Ops (2): play[${AudioChannel.Voice}] ${CLIPS[0]} | play[${AudioChannel.Voice}] ${CLIPS[1]}`,
    ]);
  });

  it("answers `bus-busy` and plays nothing when a fire plays, a fire waits or a focus floor is held — naming why", () => {
    const h = harness();
    h.define({ id: "a" });
    h.define({ id: "b", queueable: true });

    h.fire("a");
    expect(h.scheduler.playClips("clips", CLIPS, SKIP)).toBe("bus-busy");
    h.fire("b");
    h.finish();
    h.finish();
    h.scheduler.acquireFocus(AudioBus.Voice, "spotter", 50);
    expect(h.scheduler.playClips("clips", CLIPS, SKIP)).toBe("bus-busy");
    h.scheduler.releaseFocus(AudioBus.Voice, "spotter");
    h.define({ id: "mark", pendingHoldMs: 300 });
    h.define({ id: "line", queueable: true });
    h.fire("mark");
    h.fire("line");
    h.finish();
    expect(h.active()).toBeNull();
    expect(h.scheduler.playClips("clips", CLIPS, SKIP)).toBe("bus-busy");

    expect(h.only("takeBus").filter(([, id]) => id === "clips")).toEqual([]);
    expect(logged("debug").filter((l) => l.startsWith("Clips"))).toEqual([
      'Clips "clips" skipped — the Voice bus is in use ("a" is playing)',
      'Clips "clips" skipped — the Voice bus is in use (focus floor held by "spotter")',
      'Clips "clips" skipped — the Voice bus is in use ("line" is waiting)',
    ]);
    expect(logged("info").filter((l) => l.startsWith("Playing clips"))).toEqual([]);
  });

  it("cuts a running frame preview and plays, as a callout does", () => {
    const h = harness();
    const onComplete = vi.fn();
    h.scheduler.playFramePreview("radio", 500, onComplete);
    h.calls.length = 0;

    expect(h.scheduler.playClips("clips", CLIPS, SKIP)).toBe("playing");

    expect(h.calls).toEqual([
      ["cancel", FRAME_PREVIEW_ID],
      ["takeBus", "clips"],
      ["stepNext", AudioBus.Voice],
    ]);
  });

  it("the frame preview does not yield to another preview: a running preview still answers it `bus-busy`", () => {
    const h = harness();
    h.scheduler.playFramePreview("radio", 500);

    expect(h.scheduler.playFramePreview("radio", 500)).toBe("bus-busy");
    expect(h.only("cancel")).toEqual([]);
  });

  it("holds the bus at its weight: an equal one drops when not queueable, waits when queueable; nothing stashes it", () => {
    const h = harness();
    h.define({ id: "drops", weight: 50 });
    h.define({ id: "waits", weight: 50, queueable: true });
    h.define({ id: "lighter", weight: 25, queueable: true });
    h.scheduler.playClips("clips", CLIPS, SKIP);

    h.fire("drops");
    h.fire("waits");
    h.fire("lighter");

    expect(h.active()?.id).toBe("clips");
    expect(h.waiting()).toEqual(["waits", "lighter"]);
    expect(logged("debug")).toContain('Scenario "drops" dropped (bus busy)');

    // It finishes like any fire: no contract names it, so no hold — the queue drains.
    h.finish();
    expect(h.active()?.id).toBe("waits");
    expect(h.waiting()).toEqual(["lighter"]);
  });

  it("a heavier fire without interrupt waits for it, queueable or not", () => {
    const h = harness();
    h.define({ id: "heavier", weight: 75 });
    h.scheduler.playClips("clips", CLIPS, SKIP);

    h.fire("heavier");

    expect(h.active()?.id).toBe("clips");
    expect(h.waiting()).toEqual(["heavier"]);
    h.finish();
    expect(h.active()?.id).toBe("heavier");
  });

  it("a heavier `interrupt` fire cuts it, and the cut clip fire is never stashed", () => {
    const h = harness();
    h.define({ id: "safety", weight: 75, interrupt: true });
    h.scheduler.playClips("clips", CLIPS, SKIP);
    h.calls.length = 0;

    h.fire("safety");

    expect(h.only("cancel", "takeBus")).toEqual([
      ["cancel", "clips"],
      ["takeBus", "safety"],
    ]);
    expect(h.waiting()).toEqual([]);
    h.finish();
    expect(h.active()).toBeNull();
    expect(h.only("takeBus")).toEqual([["takeBus", "safety"]]);
  });

  it("an equal `interrupt` fire does not cut it", () => {
    const h = harness();
    h.define({ id: "same", weight: 50, interrupt: true, queueable: true });
    h.scheduler.playClips("clips", CLIPS, SKIP);

    h.fire("same");

    expect(h.active()?.id).toBe("clips");
    expect(h.waiting()).toEqual(["same"]);
  });

  it("stopAll clears it", () => {
    const h = harness();
    h.define({ id: "next" });
    h.scheduler.playClips("clips", CLIPS, SKIP);

    h.scheduler.stopAll();

    expect(h.active()).toBeNull();
    h.fire("next");
    expect(h.active()?.id).toBe("next");
  });

  it("refuses an id that names a registered contract, or the frame preview's, whatever the bus holds", () => {
    const h = harness();
    h.define({ id: "pit-crew.session-start" });

    expect(() => h.scheduler.playClips("pit-crew.session-start", CLIPS, SKIP)).toThrow(
      /"pit-crew\.session-start" names a registered contract/,
    );
    expect(() => h.scheduler.playClips(FRAME_PREVIEW_ID, CLIPS, SKIP)).toThrow(/is the frame preview's id/);
    h.fire("pit-crew.session-start");
    expect(() => h.scheduler.playClips("pit-crew.session-start", CLIPS, SKIP)).toThrow(/names a registered contract/);
    expect(h.only("takeBus")).toEqual([["takeBus", "pit-crew.session-start"]]);
  });

  it("refuses an empty clip list rather than answer as if it had played or skipped", () => {
    const h = harness();

    expect(() => h.scheduler.playClips("clips", [], SKIP)).toThrow(/no clips to play/);
    expect(h.calls).toEqual([]);
    expect(h.active()).toBeNull();
  });
});

// ─── a clip fire that interrupts (issue #1698) ───────────────────────────────

describe("a clip fire that interrupts", () => {
  const CLIPS = ["voice/v1/pit-crew/track-calls-on.mp3"];
  const ACK = { weight: 50, whenBusy: "interrupt" } as const;

  it("on an idle bus does exactly what `skip` does", () => {
    const skipped = harness();
    const interrupting = harness();

    expect(skipped.scheduler.playClips("ack", CLIPS, { weight: 50, whenBusy: "skip" })).toBe("playing");
    expect(interrupting.scheduler.playClips("ack", CLIPS, ACK)).toBe("playing");

    expect(interrupting.calls).toEqual(skipped.calls);
    expect(interrupting.starts).toEqual(skipped.starts);
  });

  it("cuts a running fire of equal weight and stashes it when queueable — resumable, so with its position", () => {
    const h = harness();
    h.define({ id: "line", weight: 50, queueable: true, resumable: true });
    h.fire("line");
    h.calls.length = 0;
    vi.clearAllMocks();

    expect(h.scheduler.playClips("ack", CLIPS, ACK)).toBe("playing");

    // Stash, cut, then take — the order an interrupt contract takes.
    expect(h.calls).toEqual([
      ["cancel", "line"],
      ["takeBus", "ack"],
      ["stepNext", AudioBus.Voice],
    ]);
    expect(h.active()?.id).toBe("ack");
    expect(h.waiting()).toEqual(["line"]);
    const stash = h.buses.get(AudioBus.Voice).schedule.queue.ordered()[0].fire;
    expect(stash).toMatchObject({ id: "line", admitted: true });
    expect(stash.resume).toBeDefined();
    expect(logged("debug")).toContain('Clips "ack" cut "line" (weight 50)');
    expect(logged("info")).toEqual(['Playing clips "ack"']);

    // The ack finishes like any fire: the stash comes back, as the resume.
    h.finish();
    expect(h.active()?.id).toBe("line");
    expect(h.waiting()).toEqual([]);
  });

  it("replays a cut queueable, non-resumable fire whole even inside its cooldown", () => {
    const h = harness();
    h.define({ id: "line", weight: 50, queueable: true, cooldown: 60_000 });
    h.fire("line");

    expect(h.scheduler.playClips("ack", CLIPS, ACK)).toBe("playing");
    expect(h.waiting()).toEqual(["line"]);

    // The stash started playing and stamped its own cooldown: the replay must not be held to it.
    h.finish();
    expect(h.active()?.id).toBe("line");
    expect(h.waiting()).toEqual([]);
  });

  it("cuts a lighter non-queueable fire and stashes nothing", () => {
    const h = harness();
    h.define({ id: "chatter", weight: 10 });
    h.fire("chatter");

    expect(h.scheduler.playClips("ack", CLIPS, ACK)).toBe("playing");

    expect(h.only("cancel", "takeBus")).toEqual([
      ["takeBus", "chatter"],
      ["cancel", "chatter"],
      ["takeBus", "ack"],
    ]);
    expect(h.waiting()).toEqual([]);
  });

  it("answers `bus-busy` and leaves a heavier running fire alone, naming why", () => {
    const h = harness();
    h.define({ id: "safety", weight: 70, queueable: true });
    h.fire("safety");
    h.calls.length = 0;
    vi.clearAllMocks();

    expect(h.scheduler.playClips("ack", CLIPS, ACK)).toBe("bus-busy");

    expect(h.calls).toEqual([]);
    expect(h.active()?.id).toBe("safety");
    expect(h.active()?.cancelled).toBe(false);
    expect(h.waiting()).toEqual([]);
    expect(logged("debug")).toEqual(['Clips "ack" skipped — "safety" is playing at weight 70, above 50']);
    expect(logged("info")).toEqual([]);
  });

  it("answers `bus-busy` under a focus floor above its weight, and plays under one at or below it", () => {
    const h = harness();
    h.scheduler.acquireFocus(AudioBus.Voice, "spotter", 70);
    vi.clearAllMocks();

    expect(h.scheduler.playClips("ack", CLIPS, ACK)).toBe("bus-busy");
    expect(h.calls).toEqual([]);
    expect(logged("debug")).toEqual(['Clips "ack" skipped — focus floor held by "spotter" at 70, above 50']);

    h.scheduler.acquireFocus(AudioBus.Voice, "spotter", 50);
    expect(h.scheduler.playClips("ack", CLIPS, ACK)).toBe("playing");
    expect(h.active()?.id).toBe("ack");
  });

  it("a floor the running fire's own owner holds still bars it when the floor is above its weight", () => {
    const h = harness();
    h.define({ id: "spotter.clear", weight: 50, focusOwner: "spotter" });
    h.scheduler.acquireFocus(AudioBus.Voice, "spotter", 70);
    h.fire("spotter.clear");

    expect(h.scheduler.playClips("ack", CLIPS, ACK)).toBe("bus-busy");
    expect(h.active()?.id).toBe("spotter.clear");
  });

  it("cuts a running clip fire and never stashes it", () => {
    const h = harness();
    h.scheduler.playClips("radio-check", CLIPS, { weight: 50, whenBusy: "skip" });

    expect(h.scheduler.playClips("ack", CLIPS, ACK)).toBe("playing");

    expect(h.only("cancel", "takeBus")).toEqual([
      ["takeBus", "radio-check"],
      ["cancel", "radio-check"],
      ["takeBus", "ack"],
    ]);
    expect(h.waiting()).toEqual([]);
  });

  it("cuts an ended fire's cut tail and never stashes it, queueable or not", () => {
    const h = harness();
    h.define({ id: "line", weight: 50, queueable: true, resumable: true });
    h.fire("line");
    h.active()!.ended = true;

    expect(h.scheduler.playClips("ack", CLIPS, ACK)).toBe("playing");

    expect(h.only("cancel")).toEqual([["cancel", "line"]]);
    expect(h.active()?.id).toBe("ack");
    expect(h.waiting()).toEqual([]);
  });

  it("drops rather than stashes a line still playing from the session that ended", () => {
    const h = harness();
    h.define({ id: "line", weight: 50, queueable: true });
    h.fire("line");
    h.scheduler.clearForContextChange("session changed");

    expect(h.scheduler.playClips("ack", CLIPS, ACK)).toBe("playing");

    expect(h.waiting()).toEqual([]);
    expect(logged("debug")).toContain('Scenario "line" dropped — session changed');
  });

  it("cuts a running frame preview as `skip` does", () => {
    const h = harness();
    h.scheduler.playFramePreview("radio", 500);
    h.calls.length = 0;

    expect(h.scheduler.playClips("ack", CLIPS, ACK)).toBe("playing");

    expect(h.calls).toEqual([
      ["cancel", FRAME_PREVIEW_ID],
      ["takeBus", "ack"],
      ["stepNext", AudioBus.Voice],
    ]);
  });

  it("plays ahead of a fire waiting for the idle bus (a pending hold), which then plays after it", () => {
    const h = harness();
    h.define({ id: "mark", pendingHoldMs: 300 });
    h.define({ id: "line", queueable: true });
    h.fire("mark");
    h.fire("line");
    h.finish();
    expect(h.active()).toBeNull();
    expect(h.waiting()).toEqual(["line"]);

    expect(h.scheduler.playClips("ack", CLIPS, ACK)).toBe("playing");
    expect(h.active()?.id).toBe("ack");
    expect(h.waiting()).toEqual(["line"]);

    // The hold the mark armed is obsolete once the ack holds the bus.
    vi.advanceTimersByTime(300);
    expect(h.active()?.id).toBe("ack");

    h.finish();
    expect(h.active()?.id).toBe("line");
  });

  it("hands its `onComplete` to playback as the fire's `onSettled`, under either `whenBusy`", () => {
    const h = harness();
    const onComplete = vi.fn();

    h.scheduler.playClips("ack", CLIPS, { ...ACK, onComplete });
    expect(h.starts.at(-1)?.onSettled).toBe(onComplete);

    h.finish();
    h.scheduler.playClips("radio-check", CLIPS, { weight: 50, whenBusy: "skip", onComplete });
    expect(h.starts.at(-1)?.onSettled).toBe(onComplete);
    expect(onComplete).not.toHaveBeenCalled();
  });
});

// ─── the context edges: a pause and a live-view exit (issue #1759) ──────────

describe("a pause (issue #1759)", () => {
  const ACK = { weight: 50, whenBusy: "interrupt" } as const;

  it("cuts the playing fire on every bus, never stashing it, and plays nothing after the cut", () => {
    const h = harness();
    h.define({ id: "line", queueable: true, resumable: true });
    h.define({ id: "bg", bus: AudioBus.Background });
    h.fire("line");
    h.fire("bg");
    h.calls.length = 0;
    vi.mocked(logger.debug).mockClear();

    h.scheduler.cutForPause();

    // Cancelled — playback's cut stops every channel the fire used and plays
    // no tail — and nothing takes either bus afterwards.
    expect(h.calls).toEqual([
      ["cancel", "line"],
      ["cancel", "bg"],
    ]);
    expect(h.active()).toBeNull();
    expect(h.active(AudioBus.Background)).toBeNull();
    expect(h.waiting()).toEqual([]);
    expect(logged("debug")).toEqual(['Scenario "line" cut — sim paused', 'Scenario "bg" cut — sim paused']);
  });

  it("clears every queue and stash, kept fires included, each logged `sim paused`, and cancels an armed hold", () => {
    const h = harness();
    h.define({ id: "mark", pendingHoldMs: 300 });
    h.define({ id: "lap", queueable: true, keepOnLiveViewExit: true });
    h.define({ id: "chatter", weight: 10, queueable: true });
    h.define({ id: "bg-line", queueable: true, bus: AudioBus.Background });
    h.define({ id: "bg", bus: AudioBus.Background });
    h.fire("mark");
    h.fire("lap");
    h.fire("chatter");
    h.fire("bg");
    h.fire("bg-line");
    h.finish();
    expect(h.buses.get(AudioBus.Voice).schedule.holdTimer).not.toBeNull();
    vi.mocked(logger.debug).mockClear();

    h.scheduler.cutForPause();

    expect(h.waiting()).toEqual([]);
    expect(h.waiting(AudioBus.Background)).toEqual([]);
    expect(h.buses.get(AudioBus.Voice).schedule.holdTimer).toBeNull();
    // The waiting fires are dropped before the playing one is cut, so no
    // completion the cut runs can drain one onto the bus.
    expect(logged("debug")).toEqual([
      'Scenario "lap" dropped — sim paused',
      'Scenario "chatter" dropped — sim paused',
      'Scenario "bg-line" dropped — sim paused',
      'Scenario "bg" cut — sim paused',
    ]);
  });

  it("keeps a held focus floor", () => {
    const h = harness();
    h.scheduler.acquireFocus(AudioBus.Voice, "spotter", 70);

    h.scheduler.cutForPause();

    expect(h.buses.get(AudioBus.Voice).schedule.holds).toEqual([{ owner: "spotter", kind: "focus", floor: 70 }]);
  });

  it("refuses every fire while paused and queues none — a fresh fire, a queueable one and a heavy interrupt alike", () => {
    const h = harness();
    h.define({ id: "line", queueable: true });
    h.define({ id: "meatball", weight: 100, interrupt: true });
    h.scheduler.cutForPause();
    h.calls.length = 0;
    vi.mocked(logger.debug).mockClear();

    h.fire("line");
    h.fire("meatball");

    expect(h.calls).toEqual([]);
    expect(h.active()).toBeNull();
    expect(h.waiting()).toEqual([]);
    expect(logged("debug")).toEqual([
      'Scenario "line" refused — sim paused',
      'Scenario "meatball" refused — sim paused',
    ]);
  });

  it("refuses before anything else is decided: no expansion, no gate, no cooldown stamp", () => {
    const h = harness();
    const entry = h.define({ id: "a", cooldown: 1000, speakGate: gate(h, "a", true) });
    h.scheduler.cutForPause();

    h.fire("a");

    expect(h.calls).toEqual([]);
    expect(entry.lastFireAt).toBe(0);
  });

  it("still plays a clip list (a key ack, the radio check) and the frame preview — the driver's own sounds", () => {
    const h = harness();
    h.scheduler.cutForPause();

    expect(h.scheduler.playClips("ack", ["voice/v1/pit-crew/track-calls-on.mp3"], ACK)).toBe("playing");
    expect(h.active()?.id).toBe("ack");

    h.finish();

    expect(h.scheduler.playFramePreview("radio", 500)).toBe("playing");
    expect(h.active()?.id).toBe(FRAME_PREVIEW_ID);
  });

  it("cuts a clip list playing when it comes", () => {
    const h = harness();
    h.scheduler.playClips("ack", ["voice/v1/pit-crew/track-calls-on.mp3"], ACK);
    h.calls.length = 0;

    h.scheduler.cutForPause();

    expect(h.calls).toEqual([["cancel", "ack"]]);
    expect(h.active()).toBeNull();
  });

  it("is in force before the cut, so a completion the cut runs cannot start a callout", () => {
    const h = harness();
    h.define({ id: "line" });
    h.scheduler.playFramePreview("radio", 500, () => h.fire("line"));
    settleOnCancel(h);
    vi.mocked(logger.debug).mockClear();

    h.scheduler.cutForPause();

    expect(h.active()).toBeNull();
    expect(logged("debug")).toContain('Scenario "line" refused — sim paused');
  });

  it("after the resume nothing replays and the next fire plays", () => {
    const h = harness();
    h.define({ id: "line", queueable: true });
    h.define({ id: "next" });
    h.fire("line");
    h.scheduler.cutForPause();
    h.fire("line");
    h.calls.length = 0;

    h.scheduler.endPause();

    expect(h.calls).toEqual([]);
    expect(h.waiting()).toEqual([]);

    h.fire("next");

    expect(h.active()?.id).toBe("next");
  });

  it("a resume with no pause changes nothing", () => {
    const h = harness();
    vi.mocked(logger.debug).mockClear();

    h.scheduler.endPause();

    expect(h.scheduler.describeContext()).toEqual({ paused: false, contextGeneration: 0, lastContextChange: null });
    expect(logged("debug")).toEqual([]);
  });

  it("describeContext reports the flag, the generation and the last bump's reason", () => {
    const h = harness();

    h.scheduler.clearForContextChange("live view left");
    h.scheduler.cutForPause();

    expect(h.scheduler.describeContext()).toEqual({
      paused: true,
      contextGeneration: 2,
      lastContextChange: "sim paused",
    });

    h.scheduler.endPause();

    expect(h.scheduler.describeContext()).toEqual({
      paused: false,
      contextGeneration: 2,
      lastContextChange: "sim paused",
    });
  });
});

describe("leaving the live view (issue #1759)", () => {
  const ACK = { weight: 50, whenBusy: "interrupt" } as const;

  it("drops a line queued 2 s earlier, inside its max wait (the #1702 case), and a stash, each logged `live view left`", () => {
    const h = harness();
    h.define({ id: "position", queueable: true });
    h.define({ id: "playing", queueable: true });
    h.define({ id: "lap", weight: 70, interrupt: true });
    h.fire("playing");
    h.fire("lap"); // cuts "playing", which is stashed
    h.fire("position");
    expect(h.waiting()).toEqual(["playing", "position"]);
    vi.advanceTimersByTime(2000);
    vi.mocked(logger.debug).mockClear();

    h.scheduler.clearForContextChange("live view left");

    expect(h.waiting()).toEqual([]);
    expect(logged("debug")).toEqual([
      'Scenario "playing" dropped — live view left',
      'Scenario "position" dropped — live view left',
    ]);
  });

  it("lets the playing line finish, and nothing it left waiting plays after it", () => {
    const h = harness();
    h.define({ id: "lap", queueable: true });
    h.define({ id: "position", queueable: true });
    h.fire("lap");
    h.fire("position");
    h.calls.length = 0;

    h.scheduler.clearForContextChange("live view left");

    expect(h.calls).toEqual([]);
    expect(h.active()?.id).toBe("lap");

    h.finish();

    expect(h.active()).toBeNull();
  });

  it("drops the playing line unstashed when an ack cuts it after the edge", () => {
    const h = harness();
    h.define({ id: "lap", queueable: true, resumable: true });
    h.fire("lap");
    h.scheduler.clearForContextChange("live view left");
    vi.mocked(logger.debug).mockClear();

    expect(h.scheduler.playClips("ack", ["voice/v1/pit-crew/track-calls-on.mp3"], ACK)).toBe("playing");

    expect(h.active()?.id).toBe("ack");
    expect(h.waiting()).toEqual([]);
    expect(logged("debug")).toContain('Scenario "lap" dropped — live view left');
  });

  it("a kept fire waiting through it stays, and plays when the playing line finishes", () => {
    const h = harness();
    h.define({ id: "lap", weight: 50, queueable: true, keepOnLiveViewExit: true });
    h.define({ id: "result", weight: 10, queueable: true, keepOnLiveViewExit: true });
    h.define({ id: "chatter", weight: 20, queueable: true });
    h.fire("lap");
    h.fire("result");
    h.fire("chatter");
    vi.mocked(logger.debug).mockClear();

    h.scheduler.clearForContextChange("live view left");

    expect(h.waiting()).toEqual(["result"]);
    expect(logged("debug")).toEqual(['Scenario "chatter" dropped — live view left']);

    h.finish();

    expect(h.active()?.id).toBe("result");
  });

  it("a kept stash stays; a kept fire playing and cut after the edge is stashed as before", () => {
    const h = harness();
    h.define({ id: "lap", weight: 10, queueable: true, keepOnLiveViewExit: true });
    h.define({ id: "cutter", weight: 20, interrupt: true });
    h.fire("lap");
    h.scheduler.clearForContextChange("live view left");

    h.fire("cutter");

    expect(h.active()?.id).toBe("cutter");
    expect(h.waiting()).toEqual(["lap"]);

    h.scheduler.clearForContextChange("live view left");

    expect(h.waiting()).toEqual(["lap"]);
  });

  it("a kept fire cut after a live-view exit and then a session change is dropped as `session changed`", () => {
    const h = harness();
    h.define({ id: "lap", weight: 10, queueable: true, keepOnLiveViewExit: true });
    h.define({ id: "cutter", weight: 20, interrupt: true });
    h.fire("lap");
    h.scheduler.clearForContextChange("live view left");
    h.scheduler.clearForContextChange("session changed");
    vi.mocked(logger.debug).mockClear();

    h.fire("cutter");

    expect(h.waiting()).toEqual([]);
    expect(logged("debug")).toContain('Scenario "lap" dropped — session changed');
  });

  it("a fire started before any bump is dropped with the first bump's reason when cut after it", () => {
    const h = harness();
    h.define({ id: "line", weight: 10, queueable: true });
    h.define({ id: "cutter", weight: 20, interrupt: true });
    h.fire("line");
    expect(h.starts.at(-1)?.contextGeneration).toBe(0);
    h.scheduler.clearForContextChange("live view left");
    h.scheduler.clearForContextChange("session changed");
    vi.mocked(logger.debug).mockClear();

    h.fire("cutter");

    expect(h.starts.at(-1)?.contextGeneration).toBe(2);
    expect(logged("debug")).toContain('Scenario "line" dropped — live view left');
    expect(h.waiting()).toEqual([]);
  });

  it("a fire that starts after the bump is stashed as usual when cut", () => {
    const h = harness();
    h.define({ id: "line", weight: 10, queueable: true });
    h.define({ id: "cutter", weight: 20, interrupt: true });
    h.scheduler.clearForContextChange("live view left");
    h.fire("line");

    h.fire("cutter");

    expect(h.waiting()).toEqual(["line"]);
  });

  it("a kept fire past its maxQueueWaitMs is still dropped as expired, and a session change drops one inside it", () => {
    const h = harness();
    h.define({ id: "playing", weight: 50 });
    h.define({ id: "result", weight: 10, queueable: true, keepOnLiveViewExit: true });
    h.define({ id: "result-2", weight: 10, queueable: true, keepOnLiveViewExit: true });
    h.fire("playing");
    h.fire("result");
    h.scheduler.clearForContextChange("live view left");
    expect(h.waiting()).toEqual(["result"]);
    vi.advanceTimersByTime(8001);
    vi.mocked(logger.debug).mockClear();

    h.finish();

    expect(h.active()).toBeNull();
    expect(logged("debug")).toEqual(['Scenario "result" dropped — waited 8001 ms (max 8000 ms)']);

    h.fire("playing");
    h.fire("result-2");
    h.scheduler.clearForContextChange("live view left");
    expect(h.waiting()).toEqual(["result-2"]);
    vi.mocked(logger.debug).mockClear();

    h.scheduler.clearForContextChange("session changed");

    expect(h.waiting()).toEqual([]);
    expect(logged("debug")).toEqual(['Scenario "result-2" dropped — session changed']);
  });

  it("leaves an armed hold to drain a kept fire: it plays when the hold elapses, not at the edge", () => {
    const h = harness();
    h.define({ id: "mark", pendingHoldMs: 300 });
    h.define({ id: "result", weight: 10, queueable: true, keepOnLiveViewExit: true });
    h.define({ id: "chatter", weight: 10, queueable: true });
    h.fire("mark");
    h.fire("result");
    h.fire("chatter");
    h.finish();
    expect(h.active()).toBeNull();
    expect(h.buses.get(AudioBus.Voice).schedule.holdTimer).not.toBeNull();
    h.calls.length = 0;

    h.scheduler.clearForContextChange("live view left");

    // The line that just finished still gets its gap before the result.
    expect(h.waiting()).toEqual(["result"]);
    expect(h.buses.get(AudioBus.Voice).schedule.holdTimer).not.toBeNull();
    expect(h.calls).toEqual([]);

    vi.advanceTimersByTime(299);
    expect(h.active()).toBeNull();

    vi.advanceTimersByTime(1);
    expect(h.active()?.id).toBe("result");
    expect(h.buses.get(AudioBus.Voice).schedule.holdTimer).toBeNull();
  });

  it("cancels an armed hold whose queue it empties", () => {
    const h = harness();
    h.define({ id: "mark", pendingHoldMs: 300 });
    h.define({ id: "chatter", weight: 10, queueable: true });
    h.fire("mark");
    h.fire("chatter");
    h.finish();
    expect(h.buses.get(AudioBus.Voice).schedule.holdTimer).not.toBeNull();

    h.scheduler.clearForContextChange("live view left");

    expect(h.waiting()).toEqual([]);
    expect(h.buses.get(AudioBus.Voice).schedule.holdTimer).toBeNull();
  });

  it("with no hold armed, a kept fire the edge frees on an idle bus plays at once", () => {
    const h = harness();
    h.define({ id: "leader", weight: 20, queueable: true });
    h.define({ id: "result", weight: 60, queueable: true, keepOnLiveViewExit: true, queueBehind: ["leader"] });
    h.scheduler.acquireFocus(AudioBus.Voice, "spotter", 50);
    // Parked below the floor, and the result, above it, waits behind its
    // leader on the idle bus, with no hold armed.
    h.fire("leader");
    h.fire("result");
    expect(h.active()).toBeNull();
    expect(h.waiting()).toEqual(["leader", "result"]);
    expect(h.buses.get(AudioBus.Voice).schedule.holdTimer).toBeNull();

    h.scheduler.clearForContextChange("live view left");

    expect(h.active()?.id).toBe("result");
    expect(h.waiting()).toEqual([]);
  });

  it("is not a pause: nothing is refused after it", () => {
    const h = harness();
    h.define({ id: "brief" });
    h.scheduler.clearForContextChange("live view left");

    h.fire("brief");

    expect(h.active()?.id).toBe("brief");
    expect(h.scheduler.describeContext().paused).toBe(false);
  });
});

describe("keepOnLiveViewExit on a fire that is not queueable (issue #1759)", () => {
  it("waiting as the heavier line behind a playing one, it survives the exit and plays when that line finishes", () => {
    const h = harness();
    h.define({ id: "chatter", weight: 10, queueable: true });
    // The best lap: not queueable, heavier than the chatter line it waits for.
    h.define({ id: "best-lap", weight: 50, keepOnLiveViewExit: true });
    h.define({ id: "heavier", weight: 50 });
    h.fire("chatter");
    h.fire("best-lap");
    h.fire("heavier");
    expect(h.waiting()).toEqual(["best-lap", "heavier"]);
    vi.mocked(logger.debug).mockClear();

    h.scheduler.clearForContextChange("live view left");

    expect(h.waiting()).toEqual(["best-lap"]);
    expect(logged("debug")).toEqual(['Scenario "heavier" dropped — live view left']);

    h.finish();

    expect(h.active()?.id).toBe("best-lap");
  });
});

describe("playsWhilePaused (issue #1759)", () => {
  const ACK = { weight: 50, whenBusy: "interrupt" } as const;

  it("a readout offered while paused plays; a non-exempt fire offered at the same time is refused", () => {
    const h = harness();
    h.define({ id: "readout", weight: 40, queueable: true, playsWhilePaused: true });
    h.define({ id: "line", weight: 40, queueable: true });
    h.scheduler.cutForPause();
    vi.mocked(logger.debug).mockClear();

    h.fire("line");
    h.fire("readout");

    expect(h.active()?.id).toBe("readout");
    expect(h.waiting()).toEqual([]);
    expect(logged("debug").filter((l) => l.includes("refused"))).toEqual(['Scenario "line" refused — sim paused']);
  });

  it("only the refusal is skipped: behind a playing ack it waits, then plays, and its cooldown and gate still apply", () => {
    const h = harness();
    const readout = h.define({
      id: "readout",
      weight: 40,
      queueable: true,
      playsWhilePaused: true,
      cooldown: 1000,
      speakGate: gate(h, "readout", true),
    });
    h.scheduler.cutForPause();
    h.scheduler.playClips("ack", ["voice/v1/pit-crew/track-calls-on.mp3"], ACK);

    h.fire("readout");

    // Arbitrated as with the sim running: lighter than the ack, so it waits.
    expect(h.active()?.id).toBe("ack");
    expect(h.waiting()).toEqual(["readout"]);

    h.finish();

    expect(h.active()?.id).toBe("readout");
    expect(h.only("gate")).toEqual([["gate", "readout"]]);
    expect(readout.lastFireAt).toBe(Date.now());

    h.finish();
    h.calls.length = 0;
    h.fire("readout");

    // Inside its cooldown: dropped silently, exactly as with the sim running.
    expect(h.calls).toEqual([]);
    expect(h.active()).toBeNull();
  });

  it("a readout playing at the pause edge is cut, and one waiting is dropped", () => {
    const h = harness();
    h.define({ id: "readout", weight: 40, queueable: true, playsWhilePaused: true });
    h.define({ id: "readout-2", weight: 40, queueable: true, playsWhilePaused: true });
    h.fire("readout");
    h.fire("readout-2");
    expect(h.waiting()).toEqual(["readout-2"]);
    h.calls.length = 0;
    vi.mocked(logger.debug).mockClear();

    h.scheduler.cutForPause();

    expect(h.calls).toEqual([["cancel", "readout"]]);
    expect(h.active()).toBeNull();
    expect(h.waiting()).toEqual([]);
    expect(logged("debug")).toEqual([
      'Scenario "readout-2" dropped — sim paused',
      'Scenario "readout" cut — sim paused',
    ]);
  });

  it("a readout waiting at the pause edge is dropped, though the cut clip's completion releases the floor it waited behind", () => {
    const h = harness();
    h.define({ id: "readout", weight: 40, queueable: true, playsWhilePaused: true });
    h.scheduler.playClips("ack", ["voice/v1/pit-crew/track-calls-on.mp3"], {
      ...ACK,
      onComplete: () => h.scheduler.releaseFocus(AudioBus.Voice, "spotter"),
    });
    h.scheduler.acquireFocus(AudioBus.Voice, "spotter", WEIGHT.SAFETY);
    h.fire("readout");
    expect(h.waiting()).toEqual(["readout"]);
    settleOnCancel(h);
    h.calls.length = 0;
    vi.mocked(logger.debug).mockClear();

    h.scheduler.cutForPause();

    // The completion ran inside the cut and drained the bus, but the pause
    // had already emptied the queue: the readout is not heard.
    expect(h.buses.get(AudioBus.Voice).schedule.holds).toEqual([]);
    expect(h.calls).toEqual([["cancel", "ack"]]);
    expect(h.active()).toBeNull();
    expect(h.waiting()).toEqual([]);
    expect(logged("debug")).toContain('Scenario "readout" dropped — sim paused');
  });

  it("a driver's sound the cut clip's completion starts is heard: the edge cuts only what played at that instant", () => {
    const h = harness();
    h.define({ id: "line", weight: 40, queueable: true });
    h.scheduler.playClips("ack", ["voice/v1/pit-crew/track-calls-on.mp3"], {
      ...ACK,
      onComplete: () => {
        h.scheduler.playClips("radio-check", ["voice/v1/pit-crew/radio-check.mp3"], {
          weight: 50,
          whenBusy: "skip",
        });
      },
    });
    h.fire("line");
    expect(h.waiting()).toEqual(["line"]);
    settleOnCancel(h);
    h.calls.length = 0;

    h.scheduler.cutForPause();

    // The waiting line was dropped before the completion ran, so the bus it
    // finds is free; and the new clip fire is not cut, nor taken for one.
    expect(h.calls).toEqual([
      ["cancel", "ack"],
      ["takeBus", "radio-check"],
      ["stepNext", AudioBus.Voice],
    ]);
    expect(h.active()?.id).toBe("radio-check");
    expect(h.waiting()).toEqual([]);
  });

  it("changes nothing while the sim runs", () => {
    const h = harness();
    h.define({ id: "line", weight: 50 });
    h.define({ id: "readout", weight: 40, queueable: true, playsWhilePaused: true });
    h.fire("line");

    h.fire("readout");

    expect(h.active()?.id).toBe("line");
    expect(h.waiting()).toEqual(["readout"]);
  });

  it("while paused, passes the SAFETY floor the spotter kept from a car alongside, and plays at once", () => {
    const h = harness();
    h.define({ id: "readout", weight: 40, queueable: true, playsWhilePaused: true });
    h.scheduler.acquireFocus(AudioBus.Voice, "spotter", WEIGHT.SAFETY);
    h.scheduler.cutForPause();

    h.fire("readout");

    expect(h.active()?.id).toBe("readout");
    expect(h.waiting()).toEqual([]);
    // The floor itself stays: the spotter still holds it for the resume.
    expect(h.buses.get(AudioBus.Voice).schedule.holds).toEqual([
      { owner: "spotter", kind: "focus", floor: WEIGHT.SAFETY },
    ]);
  });

  it("while paused, a readout waiting for the bus under the floor passes it when the drain hands it out", () => {
    const h = harness();
    h.define({ id: "readout", weight: 40, queueable: true, playsWhilePaused: true });
    h.define({ id: "readout-2", weight: 40, queueable: true, playsWhilePaused: true });
    h.scheduler.acquireFocus(AudioBus.Voice, "spotter", WEIGHT.SAFETY);
    h.scheduler.cutForPause();
    h.fire("readout");
    h.fire("readout-2");
    expect(h.waiting()).toEqual(["readout-2"]);

    h.finish();

    expect(h.active()?.id).toBe("readout-2");
    expect(h.waiting()).toEqual([]);
  });

  it("while the sim runs, the same floor holds a readout back exactly as before", () => {
    const h = harness();
    h.define({ id: "readout", weight: 40, queueable: true, playsWhilePaused: true });
    h.scheduler.acquireFocus(AudioBus.Voice, "spotter", WEIGHT.SAFETY);
    vi.mocked(logger.debug).mockClear();

    h.fire("readout");

    expect(h.calls).toEqual([]);
    expect(h.active()).toBeNull();
    expect(h.waiting()).toEqual(["readout"]);
    expect(logged("debug")).toEqual([
      'Scenario "readout" pending (1 of 1) — deferred (below focus floor (spotter))',
    ]);
  });

  it("after the resume, the floor holds back a readout still waiting", () => {
    const h = harness();
    h.define({ id: "readout", weight: 40, queueable: true, playsWhilePaused: true });
    h.define({ id: "readout-2", weight: 40, queueable: true, playsWhilePaused: true });
    h.scheduler.acquireFocus(AudioBus.Voice, "spotter", WEIGHT.SAFETY);
    h.scheduler.cutForPause();
    h.fire("readout");
    h.fire("readout-2");
    h.scheduler.endPause();

    h.finish();

    expect(h.active()).toBeNull();
    expect(h.waiting()).toEqual(["readout-2"]);
  });
});

// ─── a call that waits for a line to end (issue #1998) ───────────────────────

describe("letting a line finish (issue #1998)", () => {
  /** "line" plays with `timeLeft` to go; "call" may cut it. */
  function playing(timeLeft: number | null, limitMs = 1000, line: Partial<ScenarioContract> = {}): Harness {
    const h = harness();
    h.letLineFinishMs = limitMs;
    h.define({ id: "line", weight: 10, queueable: true, ...line });
    h.opsFor.set("line", [play("line.mp3"), sfx("close.mp3", "close")]);
    h.define({ id: "call", weight: 50, interrupt: true });
    h.fire("line");
    const fire = h.active();

    if (fire) fire.index = 1;

    h.timeLeft = timeLeft;

    return h;
  }

  const next = (h: Harness): string | null => h.scheduler.waitingForLineEnd(AudioBus.Voice);

  it.each([
    [1000, 900, true],
    [1000, 1000, true],
    [1000, 1100, false],
    [2000, 1100, true],
    [2000, 2100, false],
    [0, 0, false],
    [1000, null, false],
  ])("limit %s ms, %s ms left: waits %s", (limitMs, timeLeft, waits) => {
    const h = playing(timeLeft, limitMs);
    h.fire("call");

    expect(h.active()?.id).toBe(waits ? "line" : "call");
    expect(next(h)).toBe(waits ? "call" : null);
    // A line cut with more to say comes back; one that is let finish does not.
    expect(h.waiting()).toEqual(waits ? [] : ["line"]);
  });

  it("starts on the last words, in place of the close, ahead of a heavier queue, and the line is not repeated", () => {
    const h = playing(500, 1000, { pendingHoldMs: 800 });
    h.define({ id: "heavy", weight: 90, queueable: true });
    h.fire("call");
    h.fire("heavy");
    h.calls.length = 0;

    h.lastWords();

    expect(h.calls.map(([kind, id]) => [kind, id])).toEqual([
      ["prepare", "call"],
      ["commit", "call"],
      ["cancel", "line"],
      ["takeBus", "call"],
      ["stepNext", AudioBus.Voice],
    ]);
    expect(h.waiting()).toEqual(["heavy"]);
  });

  it("starts with no hold in between when the line has no close", () => {
    const h = playing(500, 1000, { pendingHoldMs: 800 });
    h.fire("call");
    h.finish();

    expect(h.active()?.id).toBe("call");
  });

  it("a call with nothing to say by then leaves the close to play", () => {
    const h = playing(500);
    h.fire("call");
    h.silent.add("call");
    h.lastWords();

    expect(h.active()?.id).toBe("line");
    expect(next(h)).toBeNull();
  });

  it("is asked about holds again before it starts", () => {
    const h = playing(500);
    h.fire("call");
    h.scheduler.placeHold(AudioBus.Voice, { owner: "x", kind: "focus", floor: 90 });
    h.lastWords();

    expect(h.active()?.id).toBe("line");
    h.finish();
    expect(h.active()).toBeNull();
  });

  it("cuts a line that does not end in time, which then comes back", () => {
    const h = playing(600);
    h.fire("call");
    vi.advanceTimersByTime(1099);
    expect(h.active()?.id).toBe("line");

    vi.advanceTimersByTime(1);
    expect(h.active()?.id).toBe("call");
    expect(h.waiting()).toEqual(["line"]);
  });

  it.each([true, () => true])("a `cutsAtOnce` line never waits (%s)", (cutsAtOnce) => {
    const h = playing(500);
    h.define({ id: "go", weight: 50, interrupt: true, cutsAtOnce });
    h.fire("go");

    expect(h.active()?.id).toBe("go");
  });

  it("a newer call of the same family takes the place, lighter or not, and its wait is not extended", () => {
    const h = playing(600);
    h.define({ id: "first", weight: 50, interrupt: true, family: "f" });
    h.define({ id: "second", weight: 20, family: "f" });
    h.fire("first");
    vi.advanceTimersByTime(600);
    h.fire("second");

    expect(next(h)).toBe("second");
    expect(h.waiting()).toEqual([]);
    vi.advanceTimersByTime(500);
    expect(h.active()?.id).toBe("second");
  });

  it.each([true, false])(
    "a heavier call takes the place, and the lighter goes by its own rules (queueable %s)",
    (queueable) => {
      const h = playing(600);
      h.define({ id: "light", weight: 20, interrupt: true, queueable });
      h.fire("light");
      h.fire("call");

      expect(next(h)).toBe("call");
      expect(h.waiting()).toEqual(queueable ? ["light"] : []);
    },
  );

  it("a lighter call does not take the place", () => {
    const h = playing(600);
    h.define({ id: "light", weight: 20, interrupt: true });
    h.fire("call");
    h.fire("light");

    expect(next(h)).toBe("call");
    expect(h.waiting()).toEqual([]);
  });

  it("a line that is only heavier, with no `interrupt`, still waits in the queue", () => {
    const h = playing(600);
    h.define({ id: "flag", weight: 20 });
    h.fire("call");
    h.fire("flag");

    expect(next(h)).toBe("call");
    expect(h.waiting()).toEqual(["flag"]);
  });

  it("a call that cuts at once takes the place of the waiting one too", () => {
    const h = playing(600);
    h.define({ id: "go", weight: 60, interrupt: true, cutsAtOnce: true });
    h.fire("call");
    h.fire("go");

    expect(h.active()?.id).toBe("go");
    expect(next(h)).toBeNull();
    vi.advanceTimersByTime(5000);
    expect(h.active()?.id).toBe("go");
  });

  it("a newer line of the playing one's family, which can't be heard yet, leaves it its last words", () => {
    const h = playing(600, 1000, { family: "f" });
    h.define({ id: "newer", weight: 10, queueable: true, family: "f" });
    h.fire("call");
    h.fire("newer");

    expect(h.active()?.id).toBe("line");
    expect(next(h)).toBe("call");
    expect(h.waiting()).toEqual(["newer"]);
  });

  it("a lighter `cutsAtOnce` line ends the playing one, so that it waits for the heavier call alone", () => {
    const h = playing(600);
    h.define({ id: "go", weight: 20, interrupt: true, cutsAtOnce: true, queueable: true });
    h.fire("call");
    h.fire("go");

    expect(h.active()?.id).toBe("call");
    expect(h.waiting()).toContain("go");
  });

  it("a call past its own max wait is dropped, like one in the queue", () => {
    const h = playing(600);
    h.define({ id: "brief", weight: 50, interrupt: true, maxQueueWaitMs: 400 });
    h.fire("brief");
    vi.advanceTimersByTime(401);
    h.finish();

    expect(h.active()).toBeNull();
    expect(next(h)).toBeNull();
  });

  it("waiting clips whose completion throws don't keep the engineer from being switched off", () => {
    const h = playing(600);
    const onComplete = vi.fn(() => {
      throw new Error("x");
    });
    h.scheduler.playClips("ack", ["ack.mp3"], { weight: 20, whenBusy: "interrupt", onComplete });

    expect(next(h)).toBe("ack");
    h.scheduler.stopAll();
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(h.active()).toBeNull();
  });

  it("clips that take the place send a queueable call to the queue", () => {
    const h = playing(600);
    h.define({ id: "news", weight: 20, interrupt: true, queueable: true });
    h.fire("news");
    h.scheduler.playClips("ack", ["ack.mp3"], { weight: 20, whenBusy: "interrupt" });

    expect(next(h)).toBe("ack");
    expect(h.waiting()).toEqual(["news"]);
  });

  it.each<[string, Partial<ScenarioContract>]>([
    ["heavier", { weight: 90, interrupt: true }],
    ["at once", { weight: 90, interrupt: true, cutsAtOnce: true }],
    ["of the same family", { weight: 10, family: "f" }],
  ])("a call the voice has no line for does not take the place (%s)", (_name, contract) => {
    const h = playing(600);
    h.define({ id: "news", weight: 20, interrupt: true, family: "f" });
    h.define({ id: "mute", ...contract });
    h.unscripted.add("mute");
    h.fire("news");
    h.fire("mute");

    expect(h.active()?.id).toBe("line");
    expect(next(h)).toBe("news");
  });

  it.each<[string, (h: Harness) => void, string | null]>([
    ["a pause", (h) => h.scheduler.cutForPause(), null],
    ["the engineer switched off", (h) => h.scheduler.stopAll(), null],
    ["a session change", (h) => h.scheduler.clearForContextChange("session changed"), "line"],
    ["leaving the live view", (h) => h.scheduler.clearForContextChange("live view left"), "line"],
    ["the call switched off", (h) => h.scheduler.cancelDisabled("call"), "line"],
    ["the call withdrawn", (h) => h.scheduler.withdraw(AudioBus.Voice, "call"), "line"],
    ["the call ended", (h) => h.scheduler.dropWaiting(AudioBus.Voice, "call", { kind: "ended" }), "line"],
  ])("%s drops the waiting call, and its timer", (_name, edge, playingAfter) => {
    const h = playing(600);
    h.fire("call");
    edge(h);

    expect(next(h)).toBeNull();
    vi.advanceTimersByTime(5000);
    expect(h.active()?.id ?? null).toBe(playingAfter);
  });

  it("the line switched off brings the call at once", () => {
    const h = playing(600);
    h.fire("call");
    h.scheduler.cancelDisabled("line");

    expect(h.active()?.id).toBe("call");
  });

  it("a quiet window stops the line at once, and holds the call too", () => {
    const h = playing(600);
    h.fire("call");
    h.scheduler.openQuietWindow(AudioBus.Voice, 5000);

    expect(h.active()).toBeNull();
    expect(next(h)).toBeNull();
  });

  describe("key-press clips", () => {
    const clips = (h: Harness, id: string, weight = 50, onComplete?: () => void): string =>
      h.scheduler.playClips(id, [`${id}.mp3`], { weight, whenBusy: "interrupt", onComplete });

    it("wait for a callout's last words, then play", () => {
      const h = playing(600);
      const done = vi.fn();
      expect(clips(h, "ack", 50, done)).toBe("playing");
      expect(h.active()?.id).toBe("line");

      h.lastWords();
      expect(h.active()?.id).toBe("ack");
      expect(h.waiting()).toEqual([]);
      expect(done).not.toHaveBeenCalled();
    });

    it("cut another press's clips at once", () => {
      const h = harness();
      h.letLineFinishMs = 1000;
      h.timeLeft = 500;
      clips(h, "one");
      clips(h, "two");

      expect(h.active()?.id).toBe("two");
    });

    it("give the place to a newer press, and are told so once", () => {
      const h = playing(600);
      const done = vi.fn();
      clips(h, "one", 50, done);
      clips(h, "two");

      expect(next(h)).toBe("two");
      expect(done).toHaveBeenCalledTimes(1);
    });

    it("give way to a heavier waiting call", () => {
      const h = playing(600);
      h.fire("call");

      expect(clips(h, "ack", 40)).toBe("bus-busy");
      expect(next(h)).toBe("call");
    });

    it("are told when something holds the bus by the time the line ends", () => {
      const h = playing(600);
      const done = vi.fn();
      clips(h, "ack", 50, done);
      h.scheduler.placeHold(AudioBus.Voice, { owner: "x", kind: "focus", floor: 90 });
      h.lastWords();

      expect(h.active()?.id).toBe("line");
      expect(done).toHaveBeenCalledTimes(1);
    });

    it("outlive leaving the live view, as the driver asked for them", () => {
      const h = playing(600);
      clips(h, "ack");
      h.scheduler.clearForContextChange("live view left");

      expect(next(h)).toBe("ack");
    });
  });
});
