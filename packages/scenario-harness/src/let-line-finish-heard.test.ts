/**
 * What is HEARD when a car comes alongside while the engineer talks (issue
 * #1998), through the harness's whole stack (`heard-rig.test-util.ts`) and the
 * default settings: a line with a second or less to go says its last words.
 */
import { AudioChannel } from "@iracedeck/audio-service";
import { CarLeftRight, TrkLoc } from "@iracedeck/iracing-sdk";
import { updateGlobalSettings } from "@iracedeck/settings";
import { afterEach, describe, expect, it, vi } from "vitest";

import { type ClipDurations, shortcutOf, useHeardRig } from "./heard-rig.test-util.js";

const CLIP_MS: ClipDurations = [
  [/\/flags\/red/, 6400],
  [/IRD-tick/, 220],
  [/\/flags\//, 3000],
  [/\/spotter\//, 600],
];

/** The radio's opening tick, before the words. */
const OPEN_MS = 220;
const FLAG = "flags/yellow-local";
const CALL = "spotter/car-left";

const radar = (carLeftRight: CarLeftRight) => ({
  patch: {
    IsOnTrack: true,
    OnPitRoad: false,
    PlayerTrackSurface: TrkLoc.OnTrack,
    Speed: 40,
    CarLeftRight: carLeftRight,
  },
  tick: true,
});

describe("a car alongside while the engineer talks (issue #1998)", () => {
  const { apply, boot, heard, playingOn, press, publish, radio, stopped } = useHeardRig(CLIP_MS);

  afterEach(() => {
    updateGlobalSettings({ raceEngineerLetLineFinish: "1", raceEngineerSpotterAlwaysCutsIn: false });
  });

  /** The flag's line, then a car on the left with `leftMs` of it to go. */
  function carWith(leftMs: number): void {
    boot("race");
    apply([radar(CarLeftRight.Clear)]);
    publish("flag.yellow.raised", { scope: "local" });
    vi.advanceTimersByTime(OPEN_MS + 3000 - leftMs);
    expect(playingOn(AudioChannel.Voice)).toBe(true);
    apply([radar(CarLeftRight.CarLeft)]);
  }

  it("3 s before its end the line is cut at once", () => {
    carWith(2999);

    expect(heard()).toEqual([FLAG, CALL]);
  });

  it("0.5 s before its end the line finishes, and the call follows at once in place of the closing tick", () => {
    carWith(500);
    vi.advanceTimersByTime(499);
    expect(heard()).toEqual([FLAG]);
    expect(stopped()).not.toContain(AudioChannel.Voice);

    vi.advanceTimersByTime(1);
    expect(heard()).toEqual([FLAG, CALL]);
    expect(radio()).toHaveLength(1);
  });

  it("a car gone again by then is not called", () => {
    carWith(900);
    vi.advanceTimersByTime(300);
    apply([radar(CarLeftRight.Clear)]);
    vi.advanceTimersByTime(8000);

    expect(heard()).toEqual([FLAG]);
  });

  it.each([
    ["the limit is off", { raceEngineerLetLineFinish: "off" }],
    ["the spotter always cuts in", { raceEngineerSpotterAlwaysCutsIn: true }],
  ])("0.5 s before its end the line is cut when %s", (_name, settings) => {
    updateGlobalSettings(settings);
    carWith(500);

    expect(heard()).toEqual([FLAG, CALL]);
  });

  it.each([
    ["radar-left-long-before-line-end", 3000],
    ["radar-left-just-before-line-end", 500],
  ])("the harness button %s has the car come %i ms before the end", (id, leftMs) => {
    boot("race");
    press(id);

    expect(heard().slice(0, 2)).toEqual(["flags/red", CALL]);
    expect(shortcutOf(id).teardownSequence?.[0].holdMs).toBe(OPEN_MS + 6400 - leftMs);
  });

  it("waits up to two seconds when the user set that", () => {
    updateGlobalSettings({ raceEngineerLetLineFinish: "2" });
    carWith(1900);

    expect(heard()).toEqual([FLAG]);
  });
});
