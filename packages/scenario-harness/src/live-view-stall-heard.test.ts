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
 */
import { getScenarioEngine, WEIGHT } from "@iracedeck/audio-scenarios";
import { AudioChannel } from "@iracedeck/audio-service";
import { getEventBus } from "@iracedeck/event-bus";
import { SIM_PAUSE_THRESHOLD_MS } from "@iracedeck/iracing-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";

import { type ClipDurations, useHeardRig } from "./heard-rig.test-util.js";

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

  afterEach(() => {
    for (const unsubscribe of unsubscribes.splice(0)) unsubscribe();
  });

  /** Every `sim.pauseChanged` and `sim.liveViewChanged` from now on, in bus order, as `pause:<to>` / `liveView:<to>`. */
  function simStateEvents(): string[] {
    const seen: string[] = [];
    const bus = getEventBus();

    unsubscribes.push(
      bus.subscribe("sim.pauseChanged", (event) => seen.push(`pause:${String(event.data.to)}`)),
      bus.subscribe("sim.liveViewChanged", (event) => seen.push(`liveView:${String(event.data.to)}`)),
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

  it("a pause already decided ends on the first tick out of the live view, published before the live-view edge", () => {
    boot("race");
    const events = simStateEvents();

    pauseSim(true);
    vi.advanceTimersByTime(STALL_MS);
    expect(events).toEqual(["pause:true"]);

    // Out of the car with the clock still held: the pause ends on that tick.
    // The translator hears the tick, and publishes the edge, only once the
    // clock advances, as the real controller's dedupe has it.
    apply([{ patch: { IsReplayPlaying: true }, tick: true, holdMs: 3_000 }]);
    expect(events).toEqual(["pause:true", "pause:false"]);

    pauseSim(false);
    vi.advanceTimersByTime(100);

    expect(events).toEqual(["pause:true", "pause:false", "liveView:true"]);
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
