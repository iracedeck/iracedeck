import { formatPlaybackSpeed, parsePlaybackSpeed } from "@iracedeck/app-constants";
import { describe, expect, it } from "vitest";

import { parseSpeedStops, SPEED_STOP_TOKENS } from "./replay-control-dial-settings.js";
import { buildLadder, canStep, walkLadder } from "./replay-speed-ladder.js";

/** A ladder as the text the dial shows, so a failure reads as speeds. */
function shown(ladder: readonly number[]): string[] {
  return ladder.map(formatPlaybackSpeed);
}

const PAUSED = 0;

/** The ladder a fresh dial walks: −8x … −¼x, 0x, ¼x … 8x. */
const DEFAULT_LADDER = buildLadder(parseSpeedStops(undefined));

describe("buildLadder", () => {
  it("should build the default ladder, mirrored around 0x in signed order", () => {
    expect(shown(DEFAULT_LADDER)).toEqual([
      "-8x",
      "-4x",
      "-2x",
      "-1x",
      "-1/2x",
      "-1/4x",
      "PAUSED",
      "1/4x",
      "1/2x",
      "1x",
      "2x",
      "4x",
      "8x",
    ]);
  });

  it("should be signed numbers, a pause being a plain 0", () => {
    expect(DEFAULT_LADDER).toEqual([-8, -4, -2, -1, -0.5, -0.25, 0, 0.25, 0.5, 1, 2, 4, 8]);
  });

  it("should ascend strictly by speed value", () => {
    const values = buildLadder(parseSpeedStops(Object.fromEntries(SPEED_STOP_TOKENS.map((token) => [token, true]))));

    expect(values).toHaveLength(63);
    expect(values).toEqual([...values].sort((a, b) => a - b));
    expect(new Set(values).size).toBe(63);
  });

  it("should read a token absent from the stored map as its default", () => {
    expect(shown(buildLadder(parseSpeedStops({ "16": true, "8": false, s4: false })))).toEqual([
      "-16x",
      "-4x",
      "-2x",
      "-1x",
      "-1/2x",
      "PAUSED",
      "1/2x",
      "1x",
      "2x",
      "4x",
      "16x",
    ]);
  });

  it("should ignore unknown tokens", () => {
    expect(shown(buildLadder(parseSpeedStops({ "32": true, s1: true, fast: true })))).toEqual(shown(DEFAULT_LADDER));
  });

  it("should build the default ladder when nothing is ticked", () => {
    const none = Object.fromEntries(SPEED_STOP_TOKENS.map((token) => [token, false]));

    expect(shown(buildLadder(parseSpeedStops(none)))).toEqual(shown(DEFAULT_LADDER));
  });

  it("should keep 0x on a ladder of one magnitude", () => {
    const only1x = Object.fromEntries(SPEED_STOP_TOKENS.map((token) => [token, token === "1"]));

    expect(shown(buildLadder(parseSpeedStops(only1x)))).toEqual(["-1x", "PAUSED", "1x"]);
  });
});

describe("walkLadder", () => {
  it.each<[string, number, number, number]>([
    ["1x clockwise", 1, 1, 2],
    ["1x counter-clockwise", 1, -1, 1 / 2],
    ["-8x clockwise is slower in reverse", -8, 1, -4],
    ["-1x counter-clockwise is faster in reverse", -1, -1, -2],
    ["1/4x clockwise", 1 / 4, 1, 1 / 2],
    ["-1/2x clockwise", -1 / 2, 1, -1 / 4],
  ])("should move one stop per detent: %s", (_name, live, ticks, expected) => {
    expect(walkLadder(DEFAULT_LADDER, live, ticks)).toEqual(expected);
  });

  it("should treat 0x as a stop in both directions", () => {
    expect(walkLadder(DEFAULT_LADDER, PAUSED, 1)).toEqual(1 / 4);
    expect(walkLadder(DEFAULT_LADDER, PAUSED, -1)).toEqual(-1 / 4);
    expect(walkLadder(DEFAULT_LADDER, 1 / 4, -1)).toEqual(PAUSED);
    expect(walkLadder(DEFAULT_LADDER, -1 / 4, 1)).toEqual(PAUSED);
  });

  it("should walk through 0x on a multi-stop turn", () => {
    expect(walkLadder(DEFAULT_LADDER, 1 / 2, -3)).toEqual(-1 / 4);
    expect(walkLadder(DEFAULT_LADDER, -1, 5)).toEqual(1 / 2);
  });

  it("should walk |ticks| stops with no per-event cap", () => {
    expect(walkLadder(DEFAULT_LADDER, -8, 3)).toEqual(-1);
    expect(walkLadder(DEFAULT_LADDER, -8, 9)).toEqual(1);
    expect(walkLadder(DEFAULT_LADDER, 8, -12)).toEqual(-8);
  });

  it("should clamp a spin longer than the ladder at the end, without wrapping", () => {
    expect(walkLadder(DEFAULT_LADDER, 1, 40)).toEqual(8);
    expect(walkLadder(DEFAULT_LADDER, 1, -40)).toEqual(-8);
    expect(walkLadder(DEFAULT_LADDER, -8, 100)).toEqual(8);
  });

  it("should send nothing at either end", () => {
    expect(walkLadder(DEFAULT_LADDER, 8, 1)).toBeNull();
    expect(walkLadder(DEFAULT_LADDER, 8, 7)).toBeNull();
    expect(walkLadder(DEFAULT_LADDER, -8, -1)).toBeNull();
    expect(walkLadder(DEFAULT_LADDER, -8, -7)).toBeNull();
  });

  it("should send nothing for a zero-tick turn", () => {
    expect(walkLadder(DEFAULT_LADDER, 1, 0)).toBeNull();
  });

  it.each<[string, number, number, number]>([
    ["3x clockwise", 3, 1, 4],
    ["3x counter-clockwise", 3, -1, 2],
    ["-3x clockwise", -3, 1, -2],
    ["-3x counter-clockwise", -3, -1, -4],
    ["1/3x clockwise", 1 / 3, 1, 1 / 2],
    ["1/3x counter-clockwise", 1 / 3, -1, 1 / 4],
    ["1/17x counter-clockwise", 1 / 17, -1, PAUSED],
    ["1/17x clockwise", 1 / 17, 1, 1 / 4],
  ])("should go to the nearest stop strictly beyond an off-ladder speed: %s", (_name, live, ticks, expected) => {
    expect(walkLadder(DEFAULT_LADDER, live, ticks)).toEqual(expected);
  });

  it("should walk on from that first stop for the rest of the turn", () => {
    expect(walkLadder(DEFAULT_LADDER, 3, 2)).toEqual(8);
    expect(walkLadder(DEFAULT_LADDER, 3, -3)).toEqual(1 / 2);
    expect(walkLadder(DEFAULT_LADDER, 3, 9)).toEqual(8);
  });

  it("should come back onto the ladder from beyond its end, and send nothing further out", () => {
    expect(walkLadder(DEFAULT_LADDER, 16, -1)).toEqual(8);
    expect(walkLadder(DEFAULT_LADDER, 16, -2)).toEqual(4);
    expect(walkLadder(DEFAULT_LADDER, 16, 1)).toBeNull();
    expect(walkLadder(DEFAULT_LADDER, -16, 1)).toEqual(-8);
    expect(walkLadder(DEFAULT_LADDER, -16, -3)).toBeNull();
  });
});

describe("canStep", () => {
  it("should say yes both ways in the middle of the ladder", () => {
    expect(canStep(DEFAULT_LADDER, PAUSED, 1)).toBe(true);
    expect(canStep(DEFAULT_LADDER, PAUSED, -1)).toBe(true);
  });

  it("should say no outwards at a ladder end", () => {
    expect(canStep(DEFAULT_LADDER, 8, 1)).toBe(false);
    expect(canStep(DEFAULT_LADDER, 8, -1)).toBe(true);
    expect(canStep(DEFAULT_LADDER, -8, -1)).toBe(false);
    expect(canStep(DEFAULT_LADDER, -8, 1)).toBe(true);
  });

  it("should agree with the walk for every speed iRacing plays", () => {
    const speeds = [PAUSED, ...SPEED_STOP_TOKENS.map(parsePlaybackSpeed)].flatMap((speed) => [speed, -speed]);

    for (const live of speeds) {
      expect(canStep(DEFAULT_LADDER, live, 1)).toBe(walkLadder(DEFAULT_LADDER, live, 1) !== null);
      expect(canStep(DEFAULT_LADDER, live, -1)).toBe(walkLadder(DEFAULT_LADDER, live, -1) !== null);
    }
  });
});
