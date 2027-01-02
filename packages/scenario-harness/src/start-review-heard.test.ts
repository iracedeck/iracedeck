/**
 * The start review's buttons against the live race order (issue #1925).
 *
 * The line speaks the player's live race position and re-grades the start
 * against it at speak time (`places - (live - emitted)`), both read through
 * `getLivePosition()`, whose canonical order ranks nobody on the hot-lap
 * preset. Each button therefore patches per-car lap progress that puts the
 * player at the payload's position, and takes it out again after the press.
 * This pins both halves for every button, on the real translator, and then
 * the line each press is heard to say from the reference voice's own clips.
 */
import { START_REVIEW_MAX_QUEUE_WAIT_MS } from "@iracedeck/audio-scenarios/pit-crew";
import { Flags, SessionState } from "@iracedeck/iracing-sdk";
import { getLivePosition } from "@iracedeck/sim-events-iracing";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";

import { type ClipDurations, shortcutOf, useHeardRig } from "./heard-rig.test-util.js";
import { pitStopRaceOrder, SCENARIO_SHORTCUTS, START_REVIEW_LISTEN_MS } from "./scenario-shortcuts.js";

const TELEMETRY_PRESETS = join(dirname(fileURLToPath(import.meta.url)), "..", "presets", "telemetry");

function preset(name: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(TELEMETRY_PRESETS, `${name}.json`), "utf8")) as Record<string, unknown>;
}

const START_REVIEW = SCENARIO_SHORTCUTS.filter((s) => s.event === "position.startSettled");

/** The longest take of each pool the review draws on in the reference voice, rounded up. */
const CLIP_MS: ClipDurations = [
  [/\/start-review\/plenty-left/, 4500],
  [/\/start-review\/laps-to-fix/, 2700],
  [/\/start-review\//, 4100],
  [/\/position-intro-worse\//, 1200],
  [/\/position-number\//, 1400],
];

/** What each button's press is heard to say, whole and in order, by pool. */
const LINES: Readonly<Record<string, readonly string[]>> = {
  "start-review-gained-many": ["start-review/gained-many", "position-intro-worse/currently-after", "position-number/6"],
  "start-review-gained-several": [
    "start-review/gained-several",
    "position-intro-worse/currently-after",
    "position-number/7",
  ],
  "start-review-gained-some": ["start-review/gained-some", "position-intro-worse/currently-after", "position-number/8"],
  "start-review-held": ["start-review/held", "position-intro-worse/currently-after", "position-number/8"],
  "start-review-held-pole": ["start-review/held-lead"],
  "start-review-lost-some": [
    "start-review/lost-some",
    "position-intro-worse/currently-after",
    "position-number/8",
    "start-review/laps-to-fix-14",
  ],
  "start-review-lost-many": [
    "start-review/lost-many",
    "position-intro-worse/currently-after",
    "position-number/10",
    "start-review/plenty-left",
  ],
  "start-review-lost-counted": [
    "start-review/lost-some",
    "position-intro-worse/currently-after",
    "position-number/7",
    "start-review/laps-to-fix-19",
  ],
  "start-review-lost-timed": [
    "start-review/lost-many",
    "position-intro-worse/currently-after",
    "position-number/7",
    "start-review/plenty-left",
  ],
};

describe("the start review shortcuts and the live race order", () => {
  const { boot, apply, publish, press, heardAndCleared } = useHeardRig(CLIP_MS);

  it("finds the nine buttons", () => {
    expect(START_REVIEW.length).toBe(9);
  });

  it("control: the hot-lap preset alone ranks nobody, which is what would leave the line mute", () => {
    boot("race");
    apply([{ patch: preset("hot-lap"), tick: true }]);

    expect(getLivePosition()).toBeNull();
  });

  for (const shortcut of START_REVIEW) {
    const data = shortcut.data as { position: number; places: number };

    it(`${shortcut.id}: the setup puts the player at P${data.position}, and the teardown takes it out`, () => {
      boot("race");
      apply([{ patch: preset("hot-lap"), tick: true }]);
      apply(shortcut.telemetrySequence);

      expect(getLivePosition()).toMatchObject({ position: data.position, isMultiClass: false });

      apply(shortcut.teardownSequence);

      expect(getLivePosition()).toBeNull();
    });

    it(`${shortcut.id}: listens past the review's queue wait before the replay opens and the order goes`, () => {
      // The replay the teardown opens empties the Voice queue (#1759), and the
      // cleared order leaves a review nothing to read: a review still waiting
      // for the bus would be dropped unheard, so the first step holds until
      // the review has played or expired.
      const [listen, exit] = shortcut.teardownSequence ?? [];

      expect(listen).toMatchObject({ patch: {}, holdMs: START_REVIEW_LISTEN_MS });
      expect(START_REVIEW_LISTEN_MS).toBeGreaterThan(START_REVIEW_MAX_QUEUE_WAIT_MS);
      expect(exit.patch).toMatchObject({ IsReplayPlaying: true });
    });

    it(`${shortcut.id}: is heard alone after "Limiter off on pit road" failed before its teardown and left the car on pit road`, () => {
      boot("race");
      apply([{ patch: preset("hot-lap"), tick: true }]);
      // The UI posts a bus-event shortcut's `telemetryPatch` before the publish.
      apply([{ patch: shortcutOf("limiter-missing").telemetryPatch ?? {}, tick: true }]);
      publish("limiter.missing");
      vi.advanceTimersByTime(10_000);
      heardAndCleared();

      press(shortcut.id);

      // The review, whole, and no pit-exit readback or other line beside it.
      expect(heardAndCleared()).toEqual(LINES[shortcut.id]);
    });

    it.each([
      ["a caution flag", { SessionFlags: Flags.Caution }],
      ["a session back before the green", { SessionState: SessionState.GetInCar }],
    ])(`${shortcut.id}: is heard alone when a run that failed part-way left %s`, (_label, left) => {
      boot("race");
      apply([{ patch: preset("hot-lap"), tick: true }]);
      apply([{ patch: left, tick: true }]);
      vi.advanceTimersByTime(10_000);
      heardAndCleared();

      press(shortcut.id);

      expect(heardAndCleared()).toEqual(LINES[shortcut.id]);
    });

    it(`${shortcut.id}: is heard alone over a race order an earlier run left behind`, () => {
      boot("race");
      apply([{ patch: preset("hot-lap"), tick: true }]);
      // A run that failed before its teardown leaves its order in the telemetry, the player elsewhere in it.
      apply([{ patch: pitStopRaceOrder(data.position === 1 ? 12 : 1), tick: true }]);
      vi.advanceTimersByTime(10_000);
      heardAndCleared();

      press(shortcut.id);

      expect(heardAndCleared()).toEqual(LINES[shortcut.id]);
    });

    it(`${shortcut.id}: is heard whole, on a second press too`, () => {
      boot("race");
      apply([{ patch: preset("hot-lap"), tick: true }]);
      press(shortcut.id);

      expect(heardAndCleared()).toEqual(LINES[shortcut.id]);

      press(shortcut.id);

      expect(heardAndCleared()).toEqual(LINES[shortcut.id]);
    });
  }
});
