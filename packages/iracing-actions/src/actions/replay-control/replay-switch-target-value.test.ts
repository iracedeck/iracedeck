import { assembleIcon, BORDER_DEFAULTS, dataUriToSvg, parseSvgViewBox } from "@iracedeck/deck-core";
import switchByCarNumberSvg from "@iracedeck/icons/replay-control/switch-by-car-number.svg";
import switchByPositionSvg from "@iracedeck/icons/replay-control/switch-by-position.svg";
import { describe, expect, it } from "vitest";

import { switchValueTemplateValues } from "../../shared/switch-target-value.js";
import { REPLAY_SWITCH_VALUE_FRAMES, replaySwitchTargetTemplateValues } from "./replay-switch-target-value.js";

// The real icons, not mocks: the frame constants in replay-switch-target-value.ts
// describe this artwork, so the two are checked against each other here (icons.md).
const ICONS = {
  "switch-by-car-number": switchByCarNumberSvg,
  "switch-by-position": switchByPositionSvg,
} as const;

const TITLE = {
  showTitle: true,
  showGraphics: true,
  titleText: "SWITCH\nTO CAR",
  bold: true,
  fontSize: 18,
  position: "bottom" as const,
  customPosition: 0,
};

const COLORS = { backgroundColor: "#2a3a4a", textColor: "#ffffff", graphic1Color: "#ffffff" };

/** Arial / Arimo capitals and digits stand 0.72 em above the baseline. */
const CAP_HEIGHT_EM = 0.72;

/** The car under the value: the icons draw it translated down by this much. */
const CAR_OFFSET_Y = 38;

function valuesFor(
  mode: string,
  settings: Parameters<typeof replaySwitchTargetTemplateValues>[1],
): Record<string, string> {
  const values = replaySwitchTargetTemplateValues(mode, settings);

  if (!values) throw new Error(`no template values for ${mode}`);

  return values;
}

/** Bold Arial / Arimo digits and capitals average 0.6 em — the estimate `fitValueFontSize` fits with. */
function estimatedWidth(values: Record<string, string>): number {
  return values.value.length * 0.6 * Number(values.valueFontSize);
}

function viewBoxOf(svg: string): { width: number; height: number } {
  const viewBox = parseSvgViewBox(svg);

  if (!viewBox) throw new Error("icon has no viewBox");

  return viewBox;
}

/** The value's `<text>` element's x, which centres it (`text-anchor="middle"`). */
function textX(svg: string): number {
  const match = svg.match(/<text\b[^>]*\bx="([\d.]+)"[^>]*\btext-anchor="middle"/);

  if (!match) throw new Error("icon has no centred value text");

  return Number(match[1]);
}

/** Switch by Car Number's box, the value's background. */
function carNumberBox(): { x: number; y: number; width: number; height: number } {
  const rect = switchByCarNumberSvg.match(
    /<rect\b[^>]*\bx="([\d.]+)"[^>]*\by="([\d.]+)"[^>]*\bwidth="([\d.]+)"[^>]*\bheight="([\d.]+)"/,
  );

  if (!rect) throw new Error("switch-by-car-number.svg has no box");

  const [x, y, width, height] = rect.slice(1).map(Number);

  return { x, y, width, height };
}

describe("replay-switch-target-value (#1806)", () => {
  it("fits the value through the shared fit, in Replay Control's own frames", () => {
    expect(replaySwitchTargetTemplateValues("switch-by-position", { position: 12 })).toEqual(
      switchValueTemplateValues({ maxWidth: 110, cap: 40, centerY: 18 }, "P12"),
    );
    expect(replaySwitchTargetTemplateValues("switch-by-car-number", { carNumber: "1234" })).toEqual(
      switchValueTemplateValues({ maxWidth: 68, cap: 30, centerY: 18 }, "1234"),
    );
  });

  it("returns nothing for a mode that draws no setting", () => {
    expect(replaySwitchTargetTemplateValues("focus-on-leader", { carNumber: 42, position: 3 })).toBeUndefined();
    expect(replaySwitchTargetTemplateValues("jump-to-my-car", {})).toBeUndefined();
  });

  it("gives the value, its font size and the baseline that centres it", () => {
    // Position: centred on y 18 at 40 → 18 + 0.36 × 40.
    expect(valuesFor("switch-by-position", { position: 3 })).toEqual({
      value: "P3",
      valueFontSize: "40",
      valueY: "32.4",
    });
    // Car number: centred on y 18 at 30 → 18 + 0.36 × 30.
    expect(valuesFor("switch-by-car-number", { carNumber: "42" })).toEqual({
      value: "42",
      valueFontSize: "30",
      valueY: "28.8",
    });
  });

  it("draws a stored car number as stored, leading zeros kept (#1353), and the schema defaults", () => {
    expect(valuesFor("switch-by-car-number", { carNumber: "007" }).value).toBe("007");
    expect(valuesFor("switch-by-car-number", {}).value).toBe("0");
    expect(valuesFor("switch-by-position", {}).value).toBe("P1");
  });

  it.each([1, 12, 100])("draws position %s at the full size", (position) => {
    expect(valuesFor("switch-by-position", { position }).valueFontSize).toBe("40");
  });

  it.each(["7", "42", "199"])("draws car number %s at the full size", (carNumber) => {
    expect(valuesFor("switch-by-car-number", { carNumber }).valueFontSize).toBe("30");
  });

  it("shrinks a value too long for its frame, and keeps it centred", () => {
    const four = valuesFor("switch-by-car-number", { carNumber: "1234" });

    expect(Number(four.valueFontSize)).toBeLessThan(30);
    expect(Number(four.valueY)).toBeCloseTo(18 + 0.36 * Number(four.valueFontSize), 2);
    expect(Number(valuesFor("switch-by-position", { position: 1234567 }).valueFontSize)).toBeLessThan(40);
  });

  it("escapes markup, since the icon does not know what it is given", () => {
    expect(valuesFor("switch-by-car-number", { carNumber: '<b a="1">&' }).value).toBe("&lt;b a=&quot;1&quot;&gt;&amp;");
  });

  describe("against the real icons (icons.md)", () => {
    it.each(Object.entries(ICONS))("%s carries the three value placeholders and no dominant-baseline", (_, svg) => {
      expect(svg).toContain("{{value}}");
      expect(svg).toContain('font-size="{{valueFontSize}}"');
      expect(svg).toContain('y="{{valueY}}"');
      expect(svg).not.toContain("dominant-baseline");
      expect(svg.match(/<text\b/g)).toHaveLength(1);
    });

    it.each([
      ["switch-by-car-number", { carNumber: "42" }, ">42</text>"],
      ["switch-by-car-number", { carNumber: "007" }, ">007</text>"],
      ["switch-by-position", { position: 3 }, ">P3</text>"],
    ] as const)("%s assembles with its value drawn and no placeholder left", (mode, settings, drawn) => {
      const svg = dataUriToSvg(
        assembleIcon({
          graphicSvg: ICONS[mode],
          colors: COLORS,
          title: TITLE,
          border: BORDER_DEFAULTS,
          graphic: { scale: 100 },
          templateValues: valuesFor(mode, settings),
        }),
      );

      expect(svg).toContain(drawn);
      expect(svg).not.toContain("{{");
    });

    it("has the 118 × 76 frame the values are laid out in", () => {
      for (const svg of Object.values(ICONS)) expect(viewBoxOf(svg)).toMatchObject({ width: 118, height: 76 });
    });

    it("centres each value on the icon's own text x", () => {
      expect(textX(switchByPositionSvg)).toBe(60);
      expect(textX(switchByCarNumberSvg)).toBe(60);
    });

    it("keeps every position inside the icon's width, with the 1-unit margin", () => {
      const { width } = viewBoxOf(switchByPositionSvg);

      expect(REPLAY_SWITCH_VALUE_FRAMES["switch-by-position"].maxWidth).toBeLessThanOrEqual(width - 2);

      for (const position of [1, 12, 100, 1000, 123456789]) {
        expect(estimatedWidth(valuesFor("switch-by-position", { position }))).toBeLessThanOrEqual(width - 2);
      }
    });

    it("keeps the position above the car, inside the top margin, whatever size it is drawn at", () => {
      for (const position of [1, 100, 1234567]) {
        const { valueFontSize, valueY } = valuesFor("switch-by-position", { position });
        const top = Number(valueY) - CAP_HEIGHT_EM * Number(valueFontSize);

        expect(top, String(position)).toBeGreaterThanOrEqual(1);
        expect(Number(valueY), String(position)).toBeLessThan(CAR_OFFSET_Y);
      }
    });

    it("centres the car number in its box, and keeps every one inside it", () => {
      const box = carNumberBox();
      const frame = REPLAY_SWITCH_VALUE_FRAMES["switch-by-car-number"];

      expect(box.x + box.width / 2).toBe(textX(switchByCarNumberSvg));
      expect(box.y + box.height / 2).toBe(frame.centerY);
      expect(frame.maxWidth).toBeLessThan(box.width);

      for (const carNumber of ["7", "42", "199", "1234", "123456789"]) {
        const values = valuesFor("switch-by-car-number", { carNumber });
        const top = Number(values.valueY) - CAP_HEIGHT_EM * Number(values.valueFontSize);

        // The fit rounds to a whole size, so a long value can overshoot the
        // frame by a little: the box is the bound it must stay inside.
        expect(estimatedWidth(values), carNumber).toBeLessThanOrEqual(box.width - 2);
        expect(top, carNumber).toBeGreaterThan(box.y);
        expect(Number(values.valueY), carNumber).toBeLessThan(box.y + box.height);
      }
    });
  });
});
