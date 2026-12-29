/**
 * What a Replay Control key shows of the neutral state, and how it draws it
 * (#2141), with the real icon functions. That every key of a recorded session
 * gets the images it got before the move is `replay-control.replay.test.ts`'s.
 */
import type { BusyMark, KeyLook } from "@iracedeck/deck-core";
import { replayState, simState } from "@iracedeck/sim-contract/testing";
import { describe, expect, it } from "vitest";

import { REPLAY_CONTROL_COMMANDS } from "./replay-control-commands.js";
import { drawKey, keyNeeds, type KeyShown, ReplayControlSettings, showKey } from "./replay-control.js";

const settingsOf = (stored: Record<string, unknown>): ReplayControlSettings => ReplayControlSettings.parse(stored);
const PLAIN: KeyLook = { bindingMissing: false };
const REST: KeyShown = { busy: undefined };

const MODES = [...Object.keys(REPLAY_CONTROL_COMMANDS), "focus-select-car"] as ReplayControlSettings["mode"][];

/** The key's SVG. */
function svgOf(stored: Record<string, unknown>, shown: KeyShown = REST, look = PLAIN): string {
  return Buffer.from(drawKey(shown, settingsOf(stored), look).split("base64,")[1], "base64").toString("utf8");
}

const stateAt = (speed: number | null, hasRace: boolean | null = null) =>
  simState({ replay: replayState({ speed, hasRace }) });

describe("what a key shows", () => {
  it.each(["play-pause", "play-backward"])("%s shows whether the replay moves", (mode) => {
    expect(showKey(stateAt(-0.25), settingsOf({ mode }), undefined)).toEqual({ busy: undefined, isPlaying: true });
    expect(showKey(stateAt(0), settingsOf({ mode }), undefined)).toMatchObject({ isPlaying: false });
    expect(showKey(stateAt(null), settingsOf({ mode }), undefined)).toMatchObject({ isPlaying: false });
    expect(showKey(null, settingsOf({ mode }), undefined)).toMatchObject({ isPlaying: false });
  });

  it.each([
    [0.25, "1/4x"],
    [-8, "-8x"],
    [0, "PAUSED"],
    [null, "PAUSED"],
  ])("Speed Display shows a speed of %s as %s", (speed, speedText) => {
    expect(showKey(stateAt(speed), settingsOf({ mode: "speed-display" }), undefined)).toMatchObject({ speedText });
  });

  it("Jump to Race Start is unavailable only where the sim says there is no race", () => {
    const isUnavailable = (hasRace: boolean | null) =>
      showKey(stateAt(1, hasRace), settingsOf({ mode: "jump-to-race-start" }), undefined).isUnavailable;

    expect(isUnavailable(false)).toBe(true);
    expect(isUnavailable(true)).toBe(false);
    expect(isUnavailable(null)).toBe(false);
    expect(showKey(null, settingsOf({ mode: "jump-to-race-start" }), undefined).isUnavailable).toBe(false);
  });

  it("any other mode shows nothing of the replay, so a change of it draws nothing", () => {
    const busy: BusyMark = { kind: "waiting" };

    for (const mode of MODES) {
      if (["play-pause", "play-backward", "speed-display", "jump-to-race-start"].includes(mode)) continue;

      expect(showKey(stateAt(4, false), settingsOf({ mode }), busy), mode).toEqual({ busy });
    }
  });
});

describe("what a key needs", () => {
  it("is its command, and nothing for Focus Select Car, which only switches the deck's profile", () => {
    expect(keyNeeds({ mode: "next-car" })).toMatchObject({ intent: "camera.nextCar" });
    expect(keyNeeds({ mode: "focus-select-car" })).toBeNull();
  });
});

describe("how a key is drawn", () => {
  it("every mode has artwork and a title of its own", () => {
    const images = MODES.map((mode) => svgOf({ mode }, showKey(stateAt(4), settingsOf({ mode }), undefined)));

    expect(new Set(images).size).toBe(MODES.length);

    for (const image of images) expect(image).not.toContain("{{");
  });

  it("a play key of a moving replay offers the pause", () => {
    const paused = svgOf({ mode: "play-pause" }, { busy: undefined, isPlaying: false });

    expect(svgOf({ mode: "play-pause" }, { busy: undefined, isPlaying: true })).not.toBe(paused);
    expect(svgOf({ mode: "play-pause" })).toBe(paused);
  });

  it("Speed Display draws the speed", () => {
    expect(svgOf({ mode: "speed-display" }, { busy: undefined, speedText: "1/4x" })).toContain("1/4x");
  });

  it.each([
    ["s16", "1/16x", "-90"],
    ["s2", "1/2x", "-6"],
    ["1", "1x", "0"],
    ["2", "2x", "6"],
    ["9", "9x", "48"],
    ["16", "16x", "90"],
  ])("Set Speed at %s draws %s with the needle at %s degrees", (speed, label, angle) => {
    const svg = svgOf({ mode: "set-speed", speed });

    expect(svg).toContain(label);
    expect(svg).toContain(`rotate(${angle}`);
  });

  it("a Switch by key draws its stored target", () => {
    expect(svgOf({ mode: "switch-by-car-number", carNumber: "0042" })).toContain("0042");
    expect(svgOf({ mode: "switch-by-position", position: 17 })).toContain("17");
  });

  it("an unavailable key is faded, and an available one is not", () => {
    const mode = "jump-to-race-start";
    const available = svgOf({ mode });

    expect(svgOf({ mode }, { busy: undefined, isUnavailable: false })).toBe(available);
    expect(svgOf({ mode }, { busy: undefined, isUnavailable: true })).not.toBe(available);
  });

  it.each<BusyMark>([{ kind: "waiting" }, { kind: "working", step: 5 }, { kind: "not-done" }])(
    "the mark $kind takes the artwork's place on every mode, and the title stays",
    (busy) => {
      const plain = svgOf({ mode: "next-lap" });
      const marked = svgOf({ mode: "next-lap" }, { busy });

      expect(marked).not.toBe(plain);
      expect(marked).toContain("NEXT");
      // A playing key and a paused one differ by their artwork alone.
      expect(svgOf({ mode: "play-pause" }, { busy, isPlaying: true })).toBe(
        svgOf({ mode: "play-pause" }, { busy, isPlaying: false }),
      );
      // Its own colours, even where it would be unavailable.
      expect(svgOf({ mode: "jump-to-race-start" }, { busy, isUnavailable: true })).toBe(
        svgOf({ mode: "jump-to-race-start" }, { busy }),
      );
    },
  );

  it("a binding that is not set is warned of", () => {
    expect(svgOf({ mode: "next-car" }, REST, { bindingMissing: true })).not.toBe(svgOf({ mode: "next-car" }));
  });
});
