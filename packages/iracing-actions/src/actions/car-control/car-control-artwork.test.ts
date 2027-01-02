import { describe, expect, it } from "vitest";

import { ignitionArtwork, pitLimiterSpeedGraphic, starterArtwork } from "./car-control-artwork.js";

describe("ignition and starter artwork (issue #561)", () => {
  /** The shared status palette: green on, red off, grey N/A. */
  const STATE_COLORS = { on: "#2ecc71", off: "#e74c3c", na: "#888888" } as const;

  it("should colour the ignition glyph by state, so the state reads from the artwork", () => {
    for (const state of ["on", "off", "na"] as const) {
      expect(ignitionArtwork(state, true)).toContain(STATE_COLORS[state]);
    }
  });

  it("should give the ignition glyph a different colour in every state", () => {
    const rendered = (["on", "off", "na"] as const).map((s) => ignitionArtwork(s, true));

    expect(new Set(rendered).size).toBe(3);
  });

  it("should grow the ignition glyph into the band a hidden title frees up", () => {
    // Regression (found on hardware): the glyph had ONE fixed size, so hiding the title
    // left it small under an empty strip while the Starter badge beside it resized
    // correctly. Assert the rendered geometry differs, not merely that the argument is
    // accepted — passing showTitle and ignoring it would satisfy the weaker check.
    const withTitle = ignitionArtwork("on", true);
    const without = ignitionArtwork("on", false);

    expect(withTitle).toContain("A25,25,");
    expect(without).toContain("A33,33,");
    expect(without).not.toBe(withTitle);
  });

  it("should dim the starter badge whenever the engine is not confirmed running", () => {
    // N/A dims like off: with no telemetry we cannot claim the engine is running.
    expect(starterArtwork("off", false)).toContain('opacity="0.45"');
    expect(starterArtwork("na", false)).toContain('opacity="0.45"');
    expect(starterArtwork("on", false)).not.toContain("opacity=");
  });

  it("should keep the starter badge red in every state rather than recolouring it", () => {
    // The red is the button's identity, carried over from the shipped icon — the bar
    // and the border carry the state instead.
    for (const state of ["on", "off", "na"] as const) {
      expect(starterArtwork(state, false)).toContain("#e74c3c");
    }
  });

  it("should draw the badge lit or dimmed from the lit input, independent of the state (issue #1438)", () => {
    expect(starterArtwork("off", false, true)).not.toContain("opacity=");
    expect(starterArtwork("on", false, false)).toContain('opacity="0.45"');
  });

  it("should keep the two-argument output exactly as before (issue #1438)", () => {
    for (const state of ["on", "off", "na"] as const) {
      for (const showTitle of [true, false]) {
        expect(starterArtwork(state, showTitle)).toBe(starterArtwork(state, showTitle, state === "on"));
      }
    }

    expect(starterArtwork("off", false)).toContain('<g opacity="0.45">');
    expect(starterArtwork("on", false)).toContain("<g>");
  });

  it("should shrink the starter badge when a title is opted back in", () => {
    const withTitle = starterArtwork("on", true);
    const without = starterArtwork("on", false);

    expect(without).toContain('r="39"');
    expect(withTitle).toContain('r="32"');
    expect(withTitle).not.toBe(without);
  });

  it("should keep every glyph variant clear of the status bar", () => {
    // The bar occupies y >= 100 and no variant of either glyph may reach it. The arc's
    // lowest point is its centre plus the radius plus half the stroke, so it is computed
    // from the rendered path rather than read off a coordinate.
    const arcBottom = (svg: string) => {
      const m = svg.match(/M([\d.]+),([\d.]+) A([\d.]+),[\d.]+,0,1,0,([\d.]+),/)!;
      const left = Number(m[1]);
      const endY = Number(m[2]);
      const r = Number(m[3]);
      const right = Number(m[4]);
      const stroke = Number(svg.match(/stroke-width="([\d.]+)"/)![1]);
      const halfChord = (right - left) / 2;

      return endY + Math.sqrt(r * r - halfChord * halfChord) + r + stroke / 2;
    };

    expect(arcBottom(ignitionArtwork("on", true))).toBeLessThan(100);
    expect(arcBottom(ignitionArtwork("on", false))).toBeLessThan(100);

    for (const showTitle of [true, false]) {
      // The outer circle of the badge is the first one.
      const [, cy, r] = starterArtwork("on", showTitle).match(/<circle cx="72" cy="([\d.]+)" r="([\d.]+)"/)!;

      expect(Number(cy) + Number(r)).toBeLessThan(100);
    }
  });
});

describe("pit limiter speed graphic (issue #638)", () => {
  it("should contain the speed number in both sizes", () => {
    expect(pitLimiterSpeedGraphic(80, "on")).toContain("80");
    expect(pitLimiterSpeedGraphic(60, "off")).toContain("60");
    expect(pitLimiterSpeedGraphic(100, "na")).toContain("100");
    expect(pitLimiterSpeedGraphic(80, "on", true)).toContain("80");
  });

  it("should be the circle artwork, not the generic N/A bar", () => {
    const graphic = pitLimiterSpeedGraphic(80, "na");

    expect(graphic).toContain("<circle");
    // The status bar (not this graphic) carries the N/A text.
    expect(graphic).not.toContain("N/A");
  });

  describe("ring colour follows the limiter state (issue #1685)", () => {
    const ringStroke = (graphic: string): string | undefined => /<circle[^>]*\bstroke="([^"]+)"/.exec(graphic)?.[1];

    it.each([
      { state: "on", color: "#3498db" },
      { state: "off", color: "#e74c3c" },
      { state: "na", color: "#888888" },
    ] as const)("draws the ring $color when the limiter is $state, at both sizes", ({ state, color }) => {
      expect(ringStroke(pitLimiterSpeedGraphic(80, state, false))).toBe(color);
      expect(ringStroke(pitLimiterSpeedGraphic(80, state, true))).toBe(color);
    });

    it("draws a different ring for each state (positive control: the state is not ignored)", () => {
      const rings = (["on", "off", "na"] as const).map((state) => ringStroke(pitLimiterSpeedGraphic(80, state)));

      expect(new Set(rings).size).toBe(3);
    });

    it("keeps the fill, stroke width and number colour the same in every state", () => {
      for (const state of ["on", "off", "na"] as const) {
        const graphic = pitLimiterSpeedGraphic(80, state);

        expect(graphic).toContain('fill="#ffffff"');
        expect(graphic).toContain('stroke-width="6"');
        expect(graphic).toContain('fill="#2a3a2a"');
      }
    });
  });

  it("should grow when the title is hidden and shrink when it is shown", () => {
    const large = pitLimiterSpeedGraphic(80, "on", false); // title hidden (default)
    const compact = pitLimiterSpeedGraphic(80, "on", true); // title shown

    // Larger radius and font when there is no title competing for space.
    expect(large).toContain('r="33"');
    expect(compact).toContain('r="24"');
    expect(large).not.toBe(compact);
  });
});
