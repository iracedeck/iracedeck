import type { TrackWetnessLevel } from "@iracedeck/sim-contract";
import { describe, expect, it } from "vitest";

import { generateTrackWetnessGraphic, trackWetnessLabel } from "./track-wetness.js";

const UNLIT = "#3a3a3a";
const LEVELS: readonly [TrackWetnessLevel | null, string, number][] = [
  [null, "--", 0],
  ["dry", "DRY", 0],
  ["mostly-dry", "MOSTLY DRY", 1],
  ["very-lightly-wet", "V. LIGHT", 2],
  ["lightly-wet", "LIGHT", 3],
  ["moderately-wet", "MODERATE", 4],
  ["very-wet", "VERY WET", 5],
  ["extremely-wet", "EXTREME", 6],
];

describe("the Track Wetness item", () => {
  it.each(LEVELS)("names %s %s and lights %i of six segments, from the bottom", (level, label, lit) => {
    const fills = [...generateTrackWetnessGraphic(level).matchAll(/fill="([^"]+)"/g)].map((match) => match[1]);

    expect(trackWetnessLabel(level)).toBe(label);
    expect(fills).toHaveLength(6);
    expect(fills.map((fill) => fill !== UNLIT)).toEqual(Array.from({ length: 6 }, (_, i) => i < lit));
  });

  it("leaves the text to the title", () => {
    expect(generateTrackWetnessGraphic("very-wet")).not.toContain("<text");
  });
});
