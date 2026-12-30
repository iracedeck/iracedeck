/**
 * No failed run leaves the fake sim in replay (issue #1768).
 *
 * A shortcut whose setup opens a replay-mode bracket (`IsReplayPlaying: true`)
 * and a POST failing before the bracket's close leaves the mock in replay,
 * where the translator publishes nothing: every translator-driven button
 * pressed after it is silent. The UI applies a shortcut's teardown after
 * every run that wrote telemetry, and after a failed one the served
 * `failedRunTeardownSequence` (`failedRunTeardown`), so the fix is a teardown
 * on every such shortcut that closes replay mode. This file holds the rule
 * over the catalog and drives the real translator through each shortcut's
 * failure, the way the route applies a step with the tick loop paused.
 */
import { _resetEventBus, getEventBus, initializeEventBus } from "@iracedeck/event-bus";
import { Flags, REPLAY_EXIT_GRACE_MS, type SessionInfo, type TelemetryData } from "@iracedeck/iracing-sdk";
import { silentLogger } from "@iracedeck/logger";
import {
  _resetSimEventsIracing,
  DAMAGE_DEBOUNCE_MS,
  DAMAGE_INCIDENT_GRACE_MS,
  initializeSimEventsIracing,
  PIT_READBACK_EXIT_DELAY_MS,
} from "@iracedeck/sim-events-iracing";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ALL_EVENT_NAMES } from "./event-names.js";
import { MockSDKController, type TelemetryPatch } from "./mock-sdk-controller.js";
import { SCENARIO_SHORTCUTS, type ScenarioShortcut, servedShortcut, type TelemetryStep } from "./scenario-shortcuts.js";

const PRESETS_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "presets");

function readPreset(kind: "session" | "telemetry", name: string): unknown {
  return JSON.parse(readFileSync(join(PRESETS_DIR, kind, `${name}.json`), "utf8"));
}

/** The last step of `steps` that names `IsReplayPlaying`, if any. */
function lastReplayStep(steps: readonly TelemetryStep[]): TelemetryStep | undefined {
  for (let i = steps.length - 1; i >= 0; i--) {
    if ("IsReplayPlaying" in steps[i].patch) return steps[i];
  }

  return undefined;
}

/** Whether the mock is in replay mode once `steps` have been applied. */
function inReplayAfter(steps: readonly TelemetryStep[]): boolean {
  return lastReplayStep(steps)?.patch.IsReplayPlaying === true;
}

const opensBracket = (steps: readonly TelemetryStep[]): boolean =>
  steps.some((step) => step.patch.IsReplayPlaying === true);

/** Every shortcut whose setup opens a replay-mode bracket. */
const BRACKETED = SCENARIO_SHORTCUTS.filter((s) => opensBracket(s.telemetrySequence ?? []));

/** The shortcuts whose closing bracket hands back a car, moved into their teardown by #1768. */
const HANDS_BACK = [
  "auto-fuel-takeover",
  "pit-status-empty-stop",
  "limiter-dropped-exit",
  "limiter-dropped-exit-early",
  "pit-approach-clip",
  "pit-approach-entry",
  "pit-entry-pace-entry",
  "pit-entry-pace-normal",
  "pit-entry-pace-long-clip",
  "pit-entry-pace-traffic",
  "pit-entry-pace-slow-exit",
  "pit-entry-known-track",
];

/** The seeding tick every bracket's teardown ends on: an empty patch that asks for a tick. */
const SEEDED_TICK: TelemetryStep = { patch: {}, tick: true };

function served(id: string): ReturnType<typeof servedShortcut> {
  const shortcut = SCENARIO_SHORTCUTS.find((s) => s.id === id);

  if (shortcut === undefined) throw new Error(`No shortcut ${id}`);

  return servedShortcut(shortcut as ScenarioShortcut);
}

describe("every shortcut that opens a replay-mode bracket carries a teardown that closes it (issue #1768)", () => {
  it("finds the bracketed shortcuts, the six that hand back a car among them", () => {
    const ids = BRACKETED.map((s) => s.id);

    expect(ids.length).toBeGreaterThanOrEqual(19);
    expect(ids).toEqual(expect.arrayContaining(HANDS_BACK));
  });

  it.each(BRACKETED.map((s) => s.id))(
    "%s ends its teardown with replay mode closed, held past the exit grace even after a failure, then the seeding tick",
    (id) => {
      const shortcut = served(id);
      const teardown = shortcut.teardownSequence ?? [];
      const failed = shortcut.failedRunTeardownSequence ?? [];

      expect(shortcut.teardownSequence, `"${id}" opens replay mode and carries no teardown`).toBeDefined();
      expect(lastReplayStep(teardown)?.patch.IsReplayPlaying).toBe(false);
      expect(lastReplayStep(failed)?.holdMs ?? 0).toBeGreaterThan(REPLAY_EXIT_GRACE_MS);
      expect(teardown.at(-1)).toEqual(SEEDED_TICK);
    },
  );

  it.each(
    SCENARIO_SHORTCUTS.filter((s) => opensBracket([...(s.telemetrySequence ?? []), ...(s.teardownSequence ?? [])])).map(
      (s) => s.id,
    ),
  )("%s asks for a tick on every step that opens replay mode, in its sequence and its teardown", (id) => {
    // A bracket the translator never saw open is no bracket: with the tick
    // loop paused, the next tick is the teardown's close, which then reads
    // what the bracket arranged as live edges and announces them.
    const shortcut = served(id);
    const opening = [...(shortcut.telemetrySequence ?? []), ...(shortcut.teardownSequence ?? [])].filter(
      (step) => step.patch.IsReplayPlaying === true,
    );

    for (const step of opening) expect(step.tick, `"${id}" opens replay mode without a tick`).toBe(true);
  });

  it.each(BRACKETED.filter((s) => !opensBracket(s.teardownSequence ?? [])).map((s) => s.id))(
    "%s closes its own bracket, so its teardown's close changes nothing after a run that went through",
    (id) => {
      // The UI runs the teardown after every run that wrote telemetry. One
      // that opens no bracket of its own only turns replay mode off, which is
      // harmless after a run that went through only if that run had already
      // turned it off itself.
      expect(inReplayAfter(served(id).telemetrySequence ?? [])).toBe(false);
    },
  );
});

describe("a run that failed part-way leaves the next button a live translator (issue #1768)", () => {
  beforeEach(() => {
    initializeEventBus(silentLogger);
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    _resetSimEventsIracing();
    _resetEventBus();
  });

  type Published = { event: string; data: unknown };

  /**
   * The harness as a tester sets it up: the race session preset (a roster the
   * formation grid and the crash's pace car read, and a track length) and a
   * telemetry preset, hot-lap unless named, then one seeding tick, recording
   * EVERY event in the catalog from there on.
   */
  function startTranslator(telemetryPreset = "hot-lap"): { controller: MockSDKController; events: Published[] } {
    const controller = new MockSDKController({ onSubscriberError: "rethrow" });
    controller.setSessionInfo(readPreset("session", "race") as SessionInfo);
    controller.mutateTelemetry(readPreset("telemetry", telemetryPreset) as Partial<TelemetryData>);
    controller.setConnected(true);
    initializeSimEventsIracing(getEventBus(), controller, silentLogger, {
      onStepError: "rethrow",
    });
    controller.tickOnce();

    const events: Published[] = [];

    for (const name of ALL_EVENT_NAMES) {
      getEventBus().subscribe(name, (ev) => events.push({ event: ev.event, data: ev.data }));
    }

    return { controller, events };
  }

  /** As the route applies a step with the tick loop paused: one tick if it asks, then only the clock. */
  function post(controller: MockSDKController, steps: readonly TelemetryStep[]): void {
    for (const step of steps) {
      controller.mutateTelemetry(step.patch as TelemetryPatch);

      if (step.tick === true) controller.tickOnce();

      vi.advanceTimersByTime(step.holdMs ?? 0);
    }
  }

  /** As the UI applies a step with the tick loop running: a tick after the patch, then one every 100 ms of its hold. */
  function postLive(controller: MockSDKController, steps: readonly TelemetryStep[]): void {
    const TICK_MS = 100;

    for (const step of steps) {
      controller.mutateTelemetry(step.patch as TelemetryPatch);
      controller.tickOnce();

      for (let elapsed = 0; elapsed < (step.holdMs ?? 0); elapsed += TICK_MS) {
        vi.advanceTimersByTime(TICK_MS);
        controller.tickOnce();
      }
    }
  }

  /**
   * The next button's first step: a caution thrown, which a live translator
   * announces. It is an edge from every state below: no in-replay prefix of
   * any bracketed shortcut shows a caution (the crash's caution comes after
   * its bracket has closed), and neither does any prefix of the four whose
   * teardown hands back a car.
   */
  const CAUTION: TelemetryStep = {
    patch: { SessionFlags: Flags.Servicible | Flags.StartHidden | Flags.CautionWaving },
    tick: true,
  };

  /**
   * The live-view edges a replay-mode bracket publishes (issue #1759): leaving
   * the live view on the tick that first reads the replay, before anything
   * else that tick publishes, and coming back on the first live tick after the
   * exit grace. They are the translator stating a fact, not a line the bracket
   * let slip, so the silence below is everything but these two, in this order.
   */
  const LIVE_VIEW_LEFT: Published = { event: "sim.liveViewChanged", data: { from: false, to: true } };
  const LIVE_VIEW_BACK: Published = { event: "sim.liveViewChanged", data: { from: true, to: false } };

  /** Every prefix of a bracketed shortcut's setup after which the mock is still in replay. */
  const IN_REPLAY = BRACKETED.flatMap((s) => {
    const steps = s.telemetrySequence ?? [];

    return Array.from({ length: steps.length }, (_, i) => i + 1)
      .filter((prefix) => inReplayAfter(steps.slice(0, prefix)))
      .map((prefix) => ({ id: s.id, prefix }));
  });

  it("finds an in-replay prefix for every bracketed shortcut", () => {
    expect(new Set(IN_REPLAY.map((c) => c.id))).toEqual(new Set(BRACKETED.map((s) => s.id)));
  });

  it.each(IN_REPLAY)("$id: a run that failed after step $prefix is taken out of replay", ({ id, prefix }) => {
    const shortcut = served(id);
    const { controller, events } = startTranslator();

    post(controller, (shortcut.telemetrySequence ?? []).slice(0, prefix));

    expect(controller.getState().telemetry.IsReplayPlaying).toBe(true);

    post(controller, shortcut.failedRunTeardownSequence ?? []);
    events.length = 0;
    post(controller, [CAUTION]);

    expect(controller.getState().telemetry.IsReplayPlaying).toBe(false);
    expect(events.map((e) => e.event)).toContain("flag.caution-waving.raised");
  });

  /**
   * Long enough for anything a live edge of a bracket's arrangement schedules
   * to be published: a damage edge settles after its debounce and grace, an
   * exit readback after its delay. The tick loop runs through it.
   */
  const LISTEN: TelemetryStep = {
    patch: {},
    holdMs: Math.max(DAMAGE_DEBOUNCE_MS + DAMAGE_INCIDENT_GRACE_MS, PIT_READBACK_EXIT_DELAY_MS) + 1000,
  };

  /**
   * Where the silence is tested from: hot-lap, and the car in its pit stall,
   * which a bracket that puts the car on track would announce as a pit exit
   * and its readback if the translator read it live. The other presets add
   * nothing it would not: the garage's first time on track and pit road's
   * speeding cue ending are published by design, bracket or none.
   */
  const SILENCE_PRESETS = ["hot-lap", "in-pit-stall"] as const;

  it.each(IN_REPLAY.flatMap((c) => SILENCE_PRESETS.map((preset) => ({ ...c, preset }))))(
    "$id: a run that failed after step $prefix from the $preset preset, tick loop paused, announces nothing its bracket arranged but the live-view edges",
    ({ id, prefix, preset }) => {
      // With the loop paused only a step that asks for a tick is seen. The
      // opening step's tick puts the translator in the replay, so the failed
      // run's teardown closes a replay it entered, and its seeding tick takes
      // the arrangement for the baseline.
      const shortcut = served(id);
      const { controller, events } = startTranslator(preset);

      post(controller, (shortcut.telemetrySequence ?? []).slice(0, prefix));
      post(controller, shortcut.failedRunTeardownSequence ?? []);
      postLive(controller, [LISTEN]);

      expect(events).toEqual([LIVE_VIEW_LEFT, LIVE_VIEW_BACK]);
    },
  );

  it("control: the same failed run with its opening step's tick taken away announces the damage the bracket set", () => {
    // "Damage Detected" sets the repair bits inside its bracket. Without the
    // opening tick the paused translator first sees them on the teardown's
    // close, live, as a rising edge, and announces it once it has settled.
    const shortcut = served("damage-repair-needed");
    const [open] = shortcut.telemetrySequence ?? [];
    const { controller, events } = startTranslator();

    expect(open.tick).toBe(true);

    post(controller, [{ ...open, tick: undefined }]);
    post(controller, shortcut.failedRunTeardownSequence ?? []);
    postLive(controller, [LISTEN]);

    expect(events.map((e) => e.event)).toContain("damage.repairNeeded.raised");
  });

  it("control: an incident sequence's failed run with its opening tick taken away announces the pit exit its bracket made", () => {
    // From the pit stall, the incident bracket puts the car on track off pit
    // road. Read live on the teardown's close, that is a pit exit, and its
    // readback follows.
    const shortcut = served("incident-collision-during-spotter-call");
    const [open] = shortcut.telemetrySequence ?? [];
    const { controller, events } = startTranslator("in-pit-stall");

    expect(open.tick).toBe(true);

    post(controller, [{ ...open, tick: undefined }]);
    post(controller, shortcut.failedRunTeardownSequence ?? []);
    postLive(controller, [LISTEN]);

    expect(events.map((e) => e.event)).toEqual(["pitLane.exited", "pitService.readbackRequested"]);
  });

  it("control: with no teardown, a run that failed inside its bracket leaves the next button silent", () => {
    const shortcut = served("incident-collision-during-spotter-call");
    const { controller, events } = startTranslator();

    post(controller, (shortcut.telemetrySequence ?? []).slice(0, 1));
    events.length = 0;
    post(controller, [CAUTION]);

    expect(controller.getState().telemetry.IsReplayPlaying).toBe(true);
    expect(events.map((e) => e.event)).not.toContain("flag.caution-waving.raised");
  });

  describe.each(HANDS_BACK)("%s, whose teardown is its closing bracket", (id) => {
    const shortcut = served(id);
    const steps = shortcut.telemetrySequence ?? [];
    const teardown = shortcut.teardownSequence ?? [];
    /** Every key the run itself sets. */
    const runKeys = [...new Set(steps.flatMap((step) => Object.keys(step.patch)))];
    const pick = (controller: MockSDKController): Record<string, unknown> => {
      const telemetry = controller.getState().telemetry as Record<string, unknown>;

      return Object.fromEntries(runKeys.map((key) => [key, telemetry[key]]));
    };

    /** What a run that went through hands back, read off a bare mock: only the patches decide it. */
    const handedBack = ((): Record<string, unknown> => {
      const bare = new MockSDKController();

      bare.mutateTelemetry(readPreset("telemetry", "hot-lap") as Partial<TelemetryData>);

      for (const step of [...steps, ...teardown]) bare.mutateTelemetry(step.patch as TelemetryPatch);

      return pick(bare);
    })();

    it("hands back a car out of replay mode", () => {
      expect(handedBack.IsReplayPlaying).toBe(false);
    });

    it.each(
      Array.from({ length: steps.length }, (_, i) => i + 1).flatMap((prefix) =>
        (["running", "paused"] as const).map((loop) => ({ prefix, loop })),
      ),
    )(
      "a run that failed after step $prefix, tick loop $loop, is put right: live, with the car a run that went through hands back",
      ({ prefix, loop }) => {
        const drive = loop === "running" ? postLive : post;
        const { controller, events } = startTranslator();

        drive(controller, steps.slice(0, prefix));
        drive(controller, shortcut.failedRunTeardownSequence ?? []);

        expect(pick(controller)).toEqual(handedBack);

        events.length = 0;
        post(controller, [CAUTION]);

        expect(events.map((e) => e.event)).toContain("flag.caution-waving.raised");
      },
    );

    it("after a run that went through, its teardown publishes nothing but its bracket's live-view edges, and a second press plays the same", () => {
      const { controller, events } = startTranslator();

      postLive(controller, steps);

      const run = events.length;

      expect(run).toBeGreaterThan(0);

      postLive(controller, teardown);

      // The closing bracket leaves the live view and comes back (#1759);
      // nothing a diff decides comes out of it.
      expect(events.slice(run)).toEqual([LIVE_VIEW_LEFT, LIVE_VIEW_BACK]);

      const firstPress = events.splice(0);

      postLive(controller, [...steps, ...teardown]);

      // A landmark the first press taught is known on the second (#2066): the
      // learner refuses the same crossing within a minute. So is a car that
      // clipped the approach zone in this session (#2067).
      const played = (all: readonly Published[]): Published[] =>
        all.filter(({ event }) => event !== "pitLane.landmarkLearned" && event !== "pitLane.zoneClipped");

      expect(played(events)).toEqual(played(firstPress));
    });
  });
});
