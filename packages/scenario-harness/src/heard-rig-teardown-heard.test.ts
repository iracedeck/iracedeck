/**
 * The heard rig's per-test teardown with Pause sim still holding the clock
 * (issue #1759).
 *
 * The rig builds the scenario engine and the Race Engineer wiring once per
 * file and restarts only the translator per test, so the engines' own pause
 * state (the scheduler's `paused`, the radar's `simPaused`) outlives a test:
 * nothing but a `sim.pauseChanged → false` clears it, and a fresh translator
 * never publishes one it has no pause to end. A test that ends while the rule
 * reads paused would leave the next test's lines refused and its radar
 * silent. The teardown therefore resumes a held clock and ticks once before
 * the translator goes, so the resume is told. Tests run in file order, so
 * each "after" test here runs straight after the one that ends paused.
 *
 * The radar plays through `getAudio()`, not the scenario engine's injected
 * audio, so this file hands `getAudio()` a fake of its own, as
 * `sim-pause-heard.test.ts` does.
 */
import { setRadarEnabled } from "@iracedeck/audio-scenarios/pit-crew";
import { AudioChannel } from "@iracedeck/audio-service";
import { CarLeftRight, SIM_PAUSE_THRESHOLD_MS, TrkLoc } from "@iracedeck/iracing-sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type ClipDurations, shortcutOf, useHeardRig } from "./heard-rig.test-util.js";

const mixer = await vi.hoisted(async () => {
  const { createFakeAudio } = await import("@iracedeck/audio-service/testing");

  return createFakeAudio();
});

vi.mock("@iracedeck/audio-service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@iracedeck/audio-service")>()),
  getAudio: () => mixer,
}));

const CLIP_MS: ClipDurations = [[/\/lap-time-/, 900]];

/** "That was your best lap yet. One twenty three point four five six." */
const BEST_LAP = shortcutOf("lap-best-1m-23s");
const LAP_TIME = ["lap-time-intro/best-lap-yet", "lap-time-clock/1m23", "lap-time-thousandths/456"];

/** Well past the threshold: the rule has decided the pause. */
const PAUSED_MS = SIM_PAUSE_THRESHOLD_MS + 500;

const radarClips = (): number => mixer._played.filter((p) => p.channel === AudioChannel.Radar).length;

describe("the heard rig's teardown ends a pause a test left standing (issue #1759)", () => {
  const { boot, apply, publish, heard, pauseSim } = useHeardRig(CLIP_MS);

  beforeEach(() => {
    mixer._reset();
  });

  afterEach(() => {
    setRadarEnabled(false);
  });

  function fireTheLapTime(): void {
    if (BEST_LAP.event === undefined) throw new Error("the best-lap shortcut publishes no event");

    publish(BEST_LAP.event, BEST_LAP.data);
  }

  it("a test that ends with Pause sim holding the clock, the rule reading paused", () => {
    boot("race");
    pauseSim(true);
    vi.advanceTimersByTime(PAUSED_MS);
    fireTheLapTime();
    vi.advanceTimersByTime(10_000);

    // Refused while paused: the pause is standing as the test ends.
    expect(heard()).toEqual([]);
  });

  it("after it, the next test's line is heard", () => {
    boot("race");
    fireTheLapTime();
    vi.advanceTimersByTime(10_000);

    expect(heard()).toEqual(LAP_TIME);
  });

  it("a second test that ends paused, this one with the radar on", () => {
    setRadarEnabled(true);
    boot("race");
    pauseSim(true);
    vi.advanceTimersByTime(PAUSED_MS);
  });

  it("after it, the next test's radar loops for a car alongside", () => {
    setRadarEnabled(true);
    boot("race");
    apply([
      {
        patch: {
          IsOnTrack: true,
          OnPitRoad: false,
          PlayerTrackSurface: TrkLoc.OnTrack,
          Speed: 40,
          CarLeftRight: CarLeftRight.CarLeft,
        },
        tick: true,
        holdMs: 1000,
      },
    ]);

    expect(radarClips()).toBeGreaterThan(1);
  });
});
