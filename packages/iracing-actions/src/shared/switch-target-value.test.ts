import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  isSwitchTarget,
  SWITCH_TARGET_KINDS,
  switchTargetText,
  type SwitchValueFrame,
  switchValueTemplateValues,
} from "./switch-target-value.js";

/** A frame of the shape each action's icons give; the real frames are tested against their artwork per action. */
const FRAME: SwitchValueFrame = { maxWidth: 52, cap: 28, centerY: 23 };

/** Bold Arial / Arimo digits and capitals average 0.6 em — the estimate `fitValueFontSize` fits with. */
function estimatedWidth(values: Record<string, string>): number {
  return values.value.length * 0.6 * Number(values.valueFontSize);
}

describe("shared switch-target-value (#1352, #1806)", () => {
  describe("isSwitchTarget", () => {
    it("is true for the two modes that draw their target, and for nothing else", () => {
      expect(SWITCH_TARGET_KINDS).toEqual(["switch-by-car-number", "switch-by-position"]);
      expect(isSwitchTarget("switch-by-car-number")).toBe(true);
      expect(isSwitchTarget("switch-by-position")).toBe(true);
      expect(isSwitchTarget("focus-on-leader")).toBe(false);
      expect(isSwitchTarget("toString")).toBe(false);
      expect(isSwitchTarget("")).toBe(false);
    });
  });

  describe("switchTargetText", () => {
    it.each([
      [7, "7"],
      [42, "42"],
      [0, "0"],
      ["007", "007"],
    ])("draws car number %j as stored", (carNumber, text) => {
      expect(switchTargetText("switch-by-car-number", { carNumber })).toBe(text);
    });

    it("draws 0 when no car number is set, the schema default", () => {
      expect(switchTargetText("switch-by-car-number", {})).toBe("0");
    });

    it.each([
      [1, "P1"],
      [12, "P12"],
      [100, "P100"],
    ])("draws position %i in the dial's P<n> notation", (position, text) => {
      expect(switchTargetText("switch-by-position", { position })).toBe(text);
    });

    it("draws P1 when no position is set, the schema default", () => {
      expect(switchTargetText("switch-by-position", {})).toBe("P1");
    });
  });

  describe("switchValueTemplateValues", () => {
    it("gives the value, its font size and the baseline that centres it on the frame's line", () => {
      // 23 + 0.36 × 28.
      expect(switchValueTemplateValues(FRAME, "42")).toEqual({ value: "42", valueFontSize: "28", valueY: "33.08" });
      // 15.5 + 0.36 × 40.
      expect(switchValueTemplateValues({ maxWidth: 120, cap: 40, centerY: 15.5 }, "P3")).toEqual({
        value: "P3",
        valueFontSize: "40",
        valueY: "29.9",
      });
    });

    it("shrinks a value too long for the frame, keeping it inside and centred", () => {
      const four = switchValueTemplateValues(FRAME, "1234");
      const nine = switchValueTemplateValues(FRAME, "123456789");

      expect(Number(four.valueFontSize)).toBeLessThan(FRAME.cap);
      expect(Number(nine.valueFontSize)).toBeLessThan(Number(four.valueFontSize));

      for (const values of [four, nine]) {
        // Within the frame, give or take the font size's rounding to a whole point (half a point a character).
        expect(estimatedWidth(values)).toBeLessThanOrEqual(FRAME.maxWidth + 0.3 * values.value.length);
        expect(Number(values.valueY)).toBeCloseTo(FRAME.centerY + 0.36 * Number(values.valueFontSize), 2);
      }
    });

    it("escapes markup, since the icon does not know what it is given", () => {
      expect(switchValueTemplateValues(FRAME, '<b a="1">&').value).toBe("&lt;b a=&quot;1&quot;&gt;&amp;");
    });

    it("fits the font to the text as drawn, not to its escaped form", () => {
      expect(switchValueTemplateValues(FRAME, "&").valueFontSize).toBe("28");
    });
  });

  it("stays sim-free, so the website's icon gallery can load it: deck-core and the dial fit only", () => {
    const source = readFileSync(join(import.meta.dirname, "switch-target-value.ts"), "utf-8");
    const specifiers = [...source.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)["']([^"']+)["']/g)].map((m) => m[1]);

    expect(specifiers.sort()).toEqual(["./dial-fit.js", "@iracedeck/deck-core"]);
  });
});
