/**
 * What the header's **Pause sim** / **Resume sim** is HEARD to do (issue #1759).
 *
 * The control holds the mock's session clock while the mock keeps ticking, so
 * the SDK's own pause rule decides the pause: on the tick that finds
 * `SessionTick` still for `SIM_PAUSE_THRESHOLD_MS`, the translator publishes
 * `sim.pauseChanged`, and every audio owner stops its own sound. This runs
 * the harness's whole stack (`heard-rig.test-util.ts`) and asserts the device:
 * a playing Race Engineer line, the radar and the pit-speeding beeper each
 * fall silent within the threshold, nothing of the cut line plays after the
 * resume, and the radar and the beeper come back.
 *
 * The radar and the beeper are code-owned and play through `getAudio()`
 * rather than the scenario engine's injected audio, so the rig's own fake
 * never sees them: this file hands `getAudio()` a fake of its own, as
 * `limiter-on-beep-heard.test.ts` does, and reads their `Radar` channel there.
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

/**
 * The best lap's clips held for 900 ms each, so a pause decided 500 ms after
 * the control lands in the middle of its intro.
 */
const CLIP_MS: ClipDurations = [[/\/lap-time-/, 900]];

/** "That was your best lap yet. One twenty three point four five six." */
const BEST_LAP = shortcutOf("lap-best-1m-23s");
const LAP_TIME = ["lap-time-intro/best-lap-yet", "lap-time-clock/1m23", "lap-time-thousandths/456"];

/** A few of the mock's 14 ms ticks: the threshold is decided on the first tick past it. */
const TICKS = 50;

/** The radar's and the beeper's clips, in order, from `getAudio()`'s fake. */
const radarChannel = (): string[] => mixer._played.filter((p) => p.channel === AudioChannel.Radar).map((p) => p.path);
const radarStopped = (): boolean => mixer._stopped.includes(AudioChannel.Radar);

describe("what Pause sim and Resume sim are heard to do (issue #1759)", () => {
  const { boot, apply, publish, heard, radio, playingOn, stopped, pauseSim } = useHeardRig(CLIP_MS);

  beforeEach(() => {
    mixer._reset();
  });

  afterEach(() => {
    // The rig's per-test teardown leaves the engines registered: put back
    // what a test turned on.
    setRadarEnabled(false);
  });

  /** Publishes the best lap as its button does. */
  function fireTheLapTime(): void {
    if (BEST_LAP.event === undefined) throw new Error("the best-lap shortcut publishes no event");

    publish(BEST_LAP.event, BEST_LAP.data);
  }

  /** Fires the best lap and lets its intro start, past the radio frame's open click. */
  function startTheLapTime(): void {
    fireTheLapTime();
    vi.advanceTimersByTime(400);

    expect(heard()).toEqual([LAP_TIME[0]]);
    expect(playingOn(AudioChannel.Voice)).toBe(true);
  }

  it("cuts a playing line within the threshold, with no closing click, and nothing of it plays after the resume", () => {
    boot("race");
    startTheLapTime();
    pauseSim(true);

    // The rule has not decided yet: the line plays on.
    vi.advanceTimersByTime(SIM_PAUSE_THRESHOLD_MS - TICKS);
    expect(playingOn(AudioChannel.Voice)).toBe(true);

    vi.advanceTimersByTime(2 * TICKS);
    expect(playingOn(AudioChannel.Voice)).toBe(false);
    expect(stopped()).toContain(AudioChannel.Voice);

    // Paused for a while, then resumed: the cut line is dropped, not replayed.
    vi.advanceTimersByTime(10_000);
    pauseSim(false);
    vi.advanceTimersByTime(10_000);

    expect(heard()).toEqual([LAP_TIME[0]]);
    expect(radio()).toEqual(["sfx/IRD-tick-open"]);
  });

  it("refuses a line fired while paused, and plays the next one after the resume", () => {
    boot("race");
    pauseSim(true);
    vi.advanceTimersByTime(SIM_PAUSE_THRESHOLD_MS + TICKS);
    fireTheLapTime();
    vi.advanceTimersByTime(10_000);

    expect(heard()).toEqual([]);

    pauseSim(false);
    vi.advanceTimersByTime(100);
    fireTheLapTime();
    vi.advanceTimersByTime(10_000);

    expect(heard()).toEqual(LAP_TIME);
  });

  it("control: with the tick loop paused, Pause sim decides nothing — the rule reads ticks, and the line plays out", () => {
    boot("race", { ticking: false });
    startTheLapTime();
    pauseSim(true);
    vi.advanceTimersByTime(10_000);

    expect(heard()).toEqual(LAP_TIME);
  });

  it("stops the radar within the threshold and keeps it silent, and Resume brings it back while the car is still alongside", async () => {
    // As `main.ts`'s settings listener does for the seeded Radar on.
    setRadarEnabled(true);
    boot("race");
    // A car on the left at racing speed, off pit road: the translator's radar
    // diff publishes it, and the radar loops its tick.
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

    expect(radarChannel().length).toBeGreaterThan(1);
    expect(radarStopped()).toBe(false);

    pauseSim(true);
    vi.advanceTimersByTime(SIM_PAUSE_THRESHOLD_MS - TICKS);

    // Still looping: the rule has not decided.
    expect(radarStopped()).toBe(false);

    vi.advanceTimersByTime(2 * TICKS);

    expect(radarStopped()).toBe(true);

    const silencedAt = radarChannel().length;

    vi.advanceTimersByTime(3000);
    expect(radarChannel()).toHaveLength(silencedAt);

    pauseSim(false);
    // The radar restarts in a microtask once the resume's publish is over (a
    // teardown in the same run wins), so the clock lets microtasks run.
    await vi.advanceTimersByTimeAsync(500);
    expect(radarChannel().length).toBeGreaterThan(silencedAt);
  });

  it("stops the pit-speeding beeper within the threshold, and Resume has it beep again within one interval", () => {
    boot("race");
    // On pit road, where the radar suppresses itself and the beeper's live
    // re-check reads the car still there.
    apply([{ patch: { IsOnTrack: true, OnPitRoad: true, PlayerTrackSurface: TrkLoc.AproachingPits }, tick: true }]);
    publish("pitSpeeding.started");
    vi.advanceTimersByTime(1000);

    expect(radarChannel().length).toBeGreaterThan(1);
    expect(radarStopped()).toBe(false);

    pauseSim(true);
    vi.advanceTimersByTime(SIM_PAUSE_THRESHOLD_MS - TICKS);

    // Still beeping: the rule has not decided.
    expect(radarStopped()).toBe(false);

    vi.advanceTimersByTime(2 * TICKS);

    expect(radarStopped()).toBe(true);

    const silencedAt = radarChannel().length;

    vi.advanceTimersByTime(3000);
    expect(radarChannel()).toHaveLength(silencedAt);

    pauseSim(false);
    // One cue interval (300 ms) and the tick that reads the resume.
    vi.advanceTimersByTime(300 + TICKS);
    expect(radarChannel().length).toBeGreaterThan(silencedAt);

    publish("pitSpeeding.ended");
  });
});
