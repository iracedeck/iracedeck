/**
 * What a stall of the sim's clock out of the live view is HEARD to do (issue
 * #1759, amended 2026-11-30).
 *
 * From the 2026-11-30 test drive: a fresh connect started the radio check,
 * the driver pressed Enter/Exit/Tow, the garage view loaded, and the load
 * stalled `SessionTick` for about 0.9 s. The pause rule read that as a pause
 * and cut the radio check, which the driver never heard. The rule now decides
 * a pause only while the debounced replay state reads live, so a stall out of
 * the live view cuts nothing.
 *
 * This runs where the mock controller's pause rule, the translator and the
 * scenario engine meet (`heard-rig.test-util.ts`): the radio check plays
 * through the engine as Pit Crew plays it (`playVoiceLine`: a NORMAL clip
 * fire that skips a busy bus), the snapshot leaves the live view the way the
 * garage does (`IsReplayPlaying`), and the header's Pause sim holds the clock
 * for the stall while the mock keeps ticking.
 *
 * The radar is code-owned and plays through `getAudio()` rather than the
 * scenario engine's injected audio, so this file hands `getAudio()` a fake of
 * its own, as `sim-pause-heard.test.ts` does, and reads its `Radar` channel
 * there.
 */
import { getScenarioEngine, WEIGHT } from "@iracedeck/audio-scenarios";
import { setRadarEnabled } from "@iracedeck/audio-scenarios/pit-crew";
import { AudioChannel } from "@iracedeck/audio-service";
import { getEventBus } from "@iracedeck/event-bus";
import { CarLeftRight, SIM_PAUSE_THRESHOLD_MS, TrkLoc } from "@iracedeck/iracing-sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type ClipDurations, useHeardRig } from "./heard-rig.test-util.js";

const mixer = await vi.hoisted(async () => {
  const { createFakeAudio } = await import("@iracedeck/audio-service/testing");

  return createFakeAudio();
});

vi.mock("@iracedeck/audio-service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@iracedeck/audio-service")>()),
  getAudio: () => mixer,
}));

/** The radar's clips, in order, from `getAudio()`'s fake. */
const radarChannel = (): string[] => mixer._played.filter((p) => p.channel === AudioChannel.Radar).map((p) => p.path);

/** The name long enough to outlast the stall, so a pause the stall decides would land in it. */
const CLIP_MS: ClipDurations = [
  [/\/names\//, 1200],
  [/\/toggle\/radio-check/, 1500],
];

/** "<name>, radio check. Standing by.", as Pit Crew composes it for a fresh connect. */
const RADIO_CHECK_CLIPS = ["voice/default/names/adam.mp3", "voice/default/toggle/radio-check-01.mp3"];
const RADIO_CHECK = ["names/adam", "toggle/radio-check"];

/** The garage load's stall in the 2026-11-30 log. */
const STALL_MS = 900;

describe("what a clock stall out of the live view is heard to do (issue #1759)", () => {
  const { boot, apply, heard, playingOn, stopped, pauseSim } = useHeardRig(CLIP_MS);
  const unsubscribes: Array<() => void> = [];

  beforeEach(() => {
    mixer._reset();
  });

  afterEach(() => {
    for (const unsubscribe of unsubscribes.splice(0)) unsubscribe();

    // The rig's per-test teardown leaves the engines registered: put back
    // what a test turned on.
    setRadarEnabled(false);
  });

  /**
   * Every `sim.pauseChanged`, `sim.liveViewChanged` and `radar.changed` from
   * now on, in bus order, as `pause:<to>` / `liveView:<to>` / `radar:<to>`.
   */
  function simStateEvents(): string[] {
    const seen: string[] = [];
    const bus = getEventBus();

    unsubscribes.push(
      bus.subscribe("sim.pauseChanged", (event) => seen.push(`pause:${String(event.data.to)}`)),
      bus.subscribe("sim.liveViewChanged", (event) => seen.push(`liveView:${String(event.data.to)}`)),
      bus.subscribe("radar.changed", (event) => seen.push(`radar:${event.data.to}`)),
    );

    return seen;
  }

  /** Starts the radio check as Pit Crew does on a fresh connect, and lets the name start past the frame's open click. */
  function startTheRadioCheck(): void {
    expect(
      getScenarioEngine().playClips("pit-crew.radio-check", RADIO_CHECK_CLIPS, {
        weight: WEIGHT.NORMAL,
        whenBusy: "skip",
      }),
    ).toBe("playing");
    vi.advanceTimersByTime(400);

    expect(heard()).toEqual([RADIO_CHECK[0]]);
    expect(playingOn(AudioChannel.Voice)).toBe(true);
  }

  it("the radio check plays on through a 900 ms stall right after the driver leaves the car", () => {
    boot("race");
    startTheRadioCheck();

    const events = simStateEvents();

    // Enter/Exit/Tow: the garage view, then the load's stall.
    apply([{ patch: { IsReplayPlaying: true }, tick: true }]);
    pauseSim(true);
    vi.advanceTimersByTime(STALL_MS);
    expect(playingOn(AudioChannel.Voice)).toBe(true);

    // The garage loaded: the clock runs again.
    pauseSim(false);
    vi.advanceTimersByTime(5_000);

    expect(heard()).toEqual(RADIO_CHECK);
    expect(stopped()).not.toContain(AudioChannel.Voice);
    expect(events).toEqual(["liveView:true"]);
  });

  it("a pause already decided ends on the first tick out of the live view, published before the live-view edge, with the clock still held", () => {
    boot("race");
    const events = simStateEvents();

    pauseSim(true);
    vi.advanceTimersByTime(STALL_MS);
    expect(events).toEqual(["pause:true"]);

    // Out of the car with the clock still held: the pause ends on that tick,
    // and the controller hands that frozen tick to the translator past its
    // dedupe, so the leave is published at once, not when the clock runs.
    apply([{ patch: { IsReplayPlaying: true }, tick: true, holdMs: 3_000 }]);

    expect(events).toEqual(["pause:true", "pause:false", "liveView:true"]);

    pauseSim(false);
    vi.advanceTimersByTime(100);

    expect(events).toEqual(["pause:true", "pause:false", "liveView:true"]);
  });

  it("a radar alongside stays silent when the driver leaves the car while paused: the leave and the radar's clear come with the clock still held", async () => {
    // As `main.ts`'s settings listener does for the seeded Radar on.
    setRadarEnabled(true);
    boot("race");
    // A car on the left at racing speed, off pit road: the radar loops its tick.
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

    const events = simStateEvents();

    pauseSim(true);
    await vi.advanceTimersByTimeAsync(STALL_MS);
    expect(events).toEqual(["pause:true"]);

    const silencedAt = radarChannel().length;
    const spokenAt = heard().length;

    // Out of the car, the clock still held. The resume this tells restarts
    // the radar in a microtask, which must find the translator's teardown
    // clear already published in the same run.
    apply([{ patch: { IsReplayPlaying: true }, tick: true }]);
    await vi.advanceTimersByTimeAsync(3_000);

    expect(radarChannel()).toHaveLength(silencedAt);
    // Nor does the spotter, which the resume re-arms, say anything over the garage.
    expect(heard()).toHaveLength(spokenAt);
    expect(events).toEqual(["pause:true", "pause:false", "liveView:true", "radar:clear"]);
  });

  it("control: the same stall in the live view is a pause by hand, and cuts the radio check", () => {
    boot("race");
    startTheRadioCheck();

    pauseSim(true);
    vi.advanceTimersByTime(STALL_MS);

    expect(STALL_MS).toBeGreaterThan(SIM_PAUSE_THRESHOLD_MS);
    expect(playingOn(AudioChannel.Voice)).toBe(false);
    expect(stopped()).toContain(AudioChannel.Voice);

    pauseSim(false);
    vi.advanceTimersByTime(5_000);

    expect(heard()).toEqual([RADIO_CHECK[0]]);
  });
});
