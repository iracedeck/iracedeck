import { describe, expect, it } from "vitest";

import { formatPlaybackSpeed, parsePlaybackSpeed } from "./playback-speed.js";

describe("parsePlaybackSpeed", () => {
  it.each([
    ["1", 1],
    ["16", 16],
    ["s2", 1 / 2],
    ["s16", 1 / 16],
    ["0", 1],
    ["99", 16],
    ["s1", 1 / 2],
    ["s99", 1 / 16],
    ["fast", 1],
    ["slow", 1 / 2],
  ])("reads %s as %d", (setting, speed) => {
    expect(parsePlaybackSpeed(setting)).toBe(speed);
  });
});

describe("formatPlaybackSpeed", () => {
  it.each([
    [0, "PAUSED"],
    [1, "1x"],
    [-1, "-1x"],
    [16, "16x"],
    [-8, "-8x"],
    [1 / 4, "1/4x"],
    [-1 / 4, "-1/4x"],
    [1 / 17, "1/17x"],
  ])("writes %d as %s", (speed, text) => {
    expect(formatPlaybackSpeed(speed)).toBe(text);
  });

  it("writes every speed a setting can pick as that setting", () => {
    for (let n = 2; n <= 16; n++) {
      expect(formatPlaybackSpeed(parsePlaybackSpeed(`s${n}`))).toBe(`1/${n}x`);
      expect(formatPlaybackSpeed(parsePlaybackSpeed(`${n}`))).toBe(`${n}x`);
    }
  });
});
