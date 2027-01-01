import { describe, expect, it } from "vitest";

import { formatLapOfLaps, formatPlayCaption, formatReplayClock, formatReplayTime } from "./replay-dial-text.js";

describe("formatPlayCaption", () => {
  it.each([
    [4, "► 4x"],
    [0.25, "► 1/4x"],
    [-2, "◄ 2x"],
    [-0.5, "◄ 1/2x"],
  ])("writes %s as %s", (speed, text) => {
    expect(formatPlayCaption(speed)).toBe(text);
  });
});

describe("formatReplayTime", () => {
  it.each([
    [0, "0:00.00"],
    [83.456, "1:23.46"],
    [59.999, "1:00.00"],
    [3725.5, "62:05.50"],
  ])("writes %s s as %s", (seconds, text) => {
    expect(formatReplayTime(seconds)).toBe(text);
  });

  it.each([null, -1, Number.NaN, Number.POSITIVE_INFINITY])("writes %s as nothing", (seconds) => {
    expect(formatReplayTime(seconds)).toBe("");
  });
});

describe("formatReplayClock", () => {
  it.each([
    [0, "0:00"],
    [59.999, "0:59"],
    [3725.5, "62:05"],
  ])("writes %s s as %s", (seconds, text) => {
    expect(formatReplayClock(seconds)).toBe(text);
  });

  it.each([null, -1, Number.NaN])("writes %s as nothing", (seconds) => {
    expect(formatReplayClock(seconds)).toBe("");
  });
});

describe("formatLapOfLaps", () => {
  it.each([
    [12, 25, "12/25"],
    [26, 25, "25/25"],
    [0, 25, "0/25"],
    [12, null, "12"],
    [null, 25, "--/25"],
    [null, null, "--"],
  ])("writes lap %s of %s as %s", (lap, laps, text) => {
    expect(formatLapOfLaps(lap, laps)).toBe(text);
  });
});
