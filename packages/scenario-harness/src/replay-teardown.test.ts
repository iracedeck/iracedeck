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
import {
  Flags,
  REPLAY_EXIT_GRACE_MS,
  type SDKController,
  type SessionInfo,
  type TelemetryData,
} from "@iracedeck/iracing-sdk";
import { silentLogger } from "@iracedeck/logger";
import { _resetSimEventsIracing, initializeSimEventsIracing } from "@iracedeck/sim-events-iracing";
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
];

/** The seeding tick every bracket's teardown ends on: an empty patch that asks for a tick. */
const SEEDED_TICK: TelemetryStep = { patch: {}, tick: true };

function served(id: string): ReturnType<typeof servedShortcut> {
  const shortcut = SCENARIO_SHORTCUTS.find((s) => s.id === id);

  if (shortcut === undefined) throw new Error(`No shortcut ${id}`);

  return servedShortcut(shortcut as ScenarioShortcut);
}

describe("every shortcut that opens a replay-mode bracket carries a teardown that closes it (issue #1768)", () => {
  it("finds the bracketed shortcuts, the four that hand back a car among them", () => {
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
   * formation grid and the crash's pace car read, and a track length) and the
   * hot-lap telemetry preset, then one seeding tick, recording EVERY event in
   * the catalog from there on.
   */
  function startTranslator(): { controller: MockSDKController; events: Published[] } {
    const controller = new MockSDKController({ onSubscriberError: "rethrow" });
    controller.setSessionInfo(readPreset("session", "race") as SessionInfo);
    controller.mutateTelemetry(readPreset("telemetry", "hot-lap") as Partial<TelemetryData>);
    controller.setConnected(true);
    initializeSimEventsIracing(getEventBus(), controller as unknown as SDKController, silentLogger, {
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

    it("after a run that went through, its teardown publishes nothing, and a second press plays the same", () => {
      const { controller, events } = startTranslator();

      postLive(controller, steps);

      const run = events.length;

      expect(run).toBeGreaterThan(0);

      postLive(controller, teardown);

      expect(events.slice(run)).toEqual([]);

      const firstPress = events.splice(0);

      postLive(controller, [...steps, ...teardown]);

      expect(events).toEqual(firstPress);
    });
  });
});
