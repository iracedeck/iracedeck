import { describe, expect, it } from "vitest";

import { formatSpeedDisplay } from "./replay-speed-format.js";

describe("formatSpeedDisplay", () => {
  it.each<[number, boolean, string]>([
    [0, false, "PAUSED"],
    [1, false, "1x"],
    [16, false, "16x"],
    [-2, false, "-2x"],
    [4, true, "1/4x"],
    [-16, true, "-1/16x"],
  ])("writes speed %d (slow motion %s) as %s", (speed, slowMotion, text) => {
    expect(formatSpeedDisplay(speed, slowMotion)).toBe(text);
  });
});
