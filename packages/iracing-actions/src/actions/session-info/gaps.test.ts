import type { GapToCar } from "@iracedeck/sim-contract";
import { describe, expect, it } from "vitest";

import { formatGapValue, generateGapsGraphic, showGaps } from "./gaps.js";

const GREEN = "#2ecc71";
const RED = "#e74c3c";
const BOTH = { gapShowAhead: true, gapShowBehind: true };

const gap = (seconds: number | null, trend: GapToCar["trend"] = null, laps = 0): GapToCar => ({ seconds, laps, trend });

describe("the Gaps item (issue #933)", () => {
  it.each([
    [null, "–"],
    [gap(null), "–"],
    [gap(1.23), "1.2"],
    [gap(99.94), "99.9"],
    [gap(99.96), "100"],
    [gap(101.7), "102"],
    [gap(null, null, 2), "2L"],
  ])("shows %o as %s", (value, text) => {
    expect(formatGapValue(value)).toBe(text);
  });

  it("is green for a gap that goes the driver's way: closing ahead, opening behind", () => {
    const colors = (ahead: GapToCar["trend"], behind: GapToCar["trend"]) =>
      showGaps({ gapAhead: gap(1, ahead), gapBehind: gap(2, behind) }, BOTH).map(({ color }) => color);

    expect(colors("closing", "opening")).toEqual([GREEN, GREEN]);
    expect(colors("opening", "closing")).toEqual([RED, RED]);
    expect(colors("steady", null)).toEqual([null, null]);
  });

  it("has a row for each side that is on, and a placeholder with no sim", () => {
    expect(showGaps(undefined, BOTH)).toEqual([
      { side: "ahead", text: "–", color: null },
      { side: "behind", text: "–", color: null },
    ]);
    expect(showGaps(undefined, { ...BOTH, gapShowAhead: false }).map(({ side }) => side)).toEqual(["behind"]);
    expect(showGaps(undefined, { gapShowAhead: false, gapShowBehind: false })).toEqual([]);
  });

  it("has nothing new to show while a gap moves by less than it shows", () => {
    const at = (seconds: number) => showGaps({ gapAhead: gap(seconds, "closing"), gapBehind: null }, BOTH);

    expect(at(1.21)).toEqual(at(1.24));
    expect(at(1.21)).not.toEqual(at(1.31));
  });

  it("draws each row's marker and figure in its color, the text color without one", () => {
    const svg = generateGapsGraphic(
      showGaps({ gapAhead: gap(1.2, "closing"), gapBehind: gap(3.5) }, BOTH),
      28,
      "#ffffff",
    );

    expect([...svg.matchAll(/<(\w+)[^>]*fill="([^"]+)"/g)].map(([, tag, fill]) => `${tag} ${fill}`)).toEqual([
      `polygon ${GREEN}`,
      `text ${GREEN}`,
      "polygon #ffffff",
      "text #ffffff",
    ]);
  });

  it("gives a single row the full size, and two rows at most 30", () => {
    const sizeOf = (rows: number) => {
      const svg = generateGapsGraphic(showGaps(undefined, BOTH).slice(0, rows), 44, "#ffffff");

      return [...svg.matchAll(/font-size="(\d+)"/g)].map((match) => match[1]);
    };

    expect(sizeOf(1)).toEqual(["44"]);
    expect(sizeOf(2)).toEqual(["30", "30"]);
    expect(sizeOf(0)).toEqual([]);
  });
});
