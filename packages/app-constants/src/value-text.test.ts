import { describe, expect, it } from "vitest";

import {
  formatChangeText,
  formatChoiceText,
  formatFixedText,
  formatFlagText,
  formatGearText,
  formatLapTimeText,
  formatNumberText,
} from "./value-text.js";

describe("the text of a value", () => {
  it("rounds a number and leaves out decimals it doesn't need", () => {
    expect(formatNumberText(53.44, 1)).toBe("53.4");
    expect(formatNumberText(2, 1)).toBe("2");
    expect(formatNumberText(-0.2, 0)).toBe("0");
  });

  it("keeps the decimals of a fixed number", () => {
    expect(formatFixedText(40, 1)).toBe("40.0");
    expect(formatFixedText(-0.04, 1)).toBe("0.0");
  });

  it("says which way a change goes", () => {
    expect([31.4, -15, 0, -0.4].map(formatChangeText)).toEqual(["+31", "-15", "0", "0"]);
  });

  it("names reverse and neutral", () => {
    expect([-1, 0, 1, 7].map(formatGearText)).toEqual(["R", "N", "1", "7"]);
  });

  it("writes a lap time to the thousandth and carries a rounded minute over", () => {
    expect(formatLapTimeText(92.345)).toBe("1:32.345");
    expect(formatLapTimeText(58.1)).toBe("0:58.100");
    expect(formatLapTimeText(65)).toBe("1:05.000");
    expect(formatLapTimeText(59.9996)).toBe("1:00.000");
    expect(formatLapTimeText(3725.5)).toBe("62:05.500");
  });

  it("writes a flag and a choice in words", () => {
    expect([true, false].map(formatFlagText)).toEqual(["Yes", "No"]);
    expect(["mostly-dry", "yellow"].map(formatChoiceText)).toEqual(["Mostly dry", "Yellow"]);
  });
});
