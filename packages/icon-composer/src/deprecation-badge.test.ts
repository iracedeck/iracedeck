import { describe, expect, it } from "vitest";

import { AUTO_BADGE_ATTRIBUTE, AUTO_BADGE_MARKUP } from "./auto-badge.js";
import { DEPRECATION_BADGE, deprecationOverlay, deprecationOverlaySvg } from "./deprecation-badge.js";
import { DISCONNECTED_BADGE, disconnectedOverlay } from "./disconnected-look.js";
import { applyOverlays } from "./overlays.js";
import { dataUriToSvg, isDataUri, svgToDataUri } from "./svg-utils.js";

const KEY_144 =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 144 144"><rect width="144" height="144" fill="#2a3a5c"/><circle cx="72" cy="72" r="30" fill="#ff0000"/></svg>';
const OPEN = KEY_144.slice(0, -"</svg>".length);
const PNG_DATA_URI =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const round = (value: number): number => Math.round(value * 10000) / 10000;

/** A key image with an "A" badge drawn the way the icons mark it. */
const KEY_WITH_AUTO_BADGE = `${OPEN}<g ${AUTO_BADGE_MARKUP}><rect x="70" y="4" width="18" height="18" rx="6" fill="#f6d34c"/><text x="79" y="17.3">A</text></g></svg>`;

/** Every element name used in a snippet. */
function elementNames(svg: string): Set<string> {
  return new Set([...svg.matchAll(/<([a-zA-Z][\w:-]*)/g)].map((m) => m[1]));
}

/** Every coordinate a snippet draws at, x-like and y-like apart, with each rect's far edges. */
function coordinates(svg: string): { xs: number[]; ys: number[] } {
  const xs: number[] = [];
  const ys: number[] = [];
  const attr = (tag: string, name: string): number | undefined => {
    const value = tag.match(new RegExp(`\\s${name}="([-\\d.]+)"`))?.[1];

    return value === undefined ? undefined : Number(value);
  };

  for (const [tag] of svg.matchAll(/<(?:rect|circle|polygon|path)\b[^>]*>/g)) {
    for (const name of ["x", "cx"]) {
      const v = attr(tag, name);

      if (v !== undefined) xs.push(v);
    }

    for (const name of ["y", "cy"]) {
      const v = attr(tag, name);

      if (v !== undefined) ys.push(v);
    }

    const [x, y, width, height] = ["x", "y", "width", "height"].map((name) => attr(tag, name));

    if (x !== undefined && width !== undefined) xs.push(x + width);

    if (y !== undefined && height !== undefined) ys.push(y + height);

    const points = tag.match(/\spoints="([^"]+)"/)?.[1];

    if (points) {
      const values = points
        .trim()
        .split(/[\s,]+/)
        .map(Number);

      values.forEach((v, i) => (i % 2 === 0 ? xs : ys).push(v));
    }

    expect(tag, `unmeasured geometry in ${tag}`).not.toMatch(/\s(?:d|r|transform)="/);
  }

  return { xs, ys };
}

describe("deprecationOverlaySvg", () => {
  it("is the badge, bare, on the 144 canvas", () => {
    expect(deprecationOverlaySvg({ x: 0, y: 0, width: 144, height: 144 })).toBe(DEPRECATION_BADGE);
  });

  it("anchors the badge to the top-right corner of a wide canvas, scaled by the shorter side", () => {
    expect(deprecationOverlaySvg({ x: 0, y: 0, width: 200, height: 100 })).toBe(
      `<g transform="translate(100, 0) scale(${round(100 / 144)})">${DEPRECATION_BADGE}</g>`,
    );
  });

  it("anchors the badge to the top-right corner of a tall canvas", () => {
    expect(deprecationOverlaySvg({ x: 0, y: 0, width: 72, height: 144 })).toBe(
      `<g transform="translate(0, 0) scale(0.5)">${DEPRECATION_BADGE}</g>`,
    );
  });

  it("respects a non-zero viewBox origin", () => {
    expect(deprecationOverlaySvg({ x: -10, y: 20, width: 144, height: 144 })).toBe(
      `<g transform="translate(-10, 20) scale(1)">${DEPRECATION_BADGE}</g>`,
    );
  });

  it("places the plate where a total scale says, on the strip and on the knob", () => {
    // The plate is x 96–136, y 8–48 on the 144 canvas, so at a total s on a canvas
    // of width W it spans x W − 48s … W − 8s and y 8s … 48s.
    const plate = (svg: string): { x0: number; x1: number; y0: number; y1: number } => {
      const [, tx, ty, s] = svg
        .match(/^<g transform="translate\(([-\d.]+), ([-\d.]+)\) scale\(([-\d.]+)\)">/)!
        .map(Number);

      return { x0: tx + 96 * s, x1: tx + 136 * s, y0: ty + 8 * s, y1: ty + 48 * s };
    };
    const strip = plate(deprecationOverlaySvg({ x: 0, y: 0, width: 200, height: 100 }, { scale: 0.694 }));
    const knob = plate(deprecationOverlaySvg({ x: 0, y: 0, width: 176, height: 112 }, { scale: 0.58 }));

    expect(strip.x0).toBeCloseTo(200 - 48 * 0.694, 6);
    expect(strip.x1).toBeCloseTo(200 - 8 * 0.694, 6);
    expect(strip.y0).toBeCloseTo(8 * 0.694, 6);
    expect(strip.y1).toBeCloseTo(48 * 0.694, 6);
    expect(knob.x0).toBeCloseTo(176 - 48 * 0.58, 6);
    expect(knob.x1).toBeCloseTo(176 - 8 * 0.58, 6);
    expect(knob.y1).toBeCloseTo(48 * 0.58, 6);
  });

  it("passes a total scale through the builder", () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 176 112"><g/></svg>';

    expect(applyOverlays(svg, [deprecationOverlay({ scale: 0.58 })])).toContain(
      `<g transform="translate(${round(176 - 144 * 0.58)}, 0) scale(0.58)">${DEPRECATION_BADGE}</g>`,
    );
  });

  it("multiplies in badgeScale, keeping the plate's right inset in proportion", () => {
    const scale = (112 / 144) * 0.55;

    expect(deprecationOverlaySvg({ x: 0, y: 0, width: 176, height: 112 }, { badgeScale: 0.55 })).toBe(
      `<g transform="translate(${round(176 - 144 * scale)}, 0) scale(${round(scale)})">${DEPRECATION_BADGE}</g>`,
    );
  });
});

describe("deprecationOverlay with applyOverlays", () => {
  it("draws the badge before the root close of a raw SVG", () => {
    expect(applyOverlays(KEY_144, [deprecationOverlay()])).toBe(`${OPEN}${DEPRECATION_BADGE}</svg>`);
  });

  it("round-trips a base64 data URI", () => {
    const result = applyOverlays(svgToDataUri(KEY_144), [deprecationOverlay()]);

    expect(isDataUri(result)).toBe(true);
    expect(dataUriToSvg(result)).toBe(`${OPEN}${DEPRECATION_BADGE}</svg>`);
  });

  it("goes outside a nested svg", () => {
    const nested = '<svg viewBox="0 0 10 10"><rect width="10" height="10"/></svg>';
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 144 144">${nested}</svg>`;

    expect(applyOverlays(svg, [deprecationOverlay()])).toBe(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 144 144">${nested}${DEPRECATION_BADGE}</svg>`,
    );
  });

  it("passes badgeScale through", () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100"><g/></svg>';
    const scale = (100 / 144) * 0.694;

    expect(applyOverlays(svg, [deprecationOverlay({ badgeScale: 0.694 })])).toContain(
      `<g transform="translate(${round(200 - 144 * scale)}, 0) scale(${round(scale)})">${DEPRECATION_BADGE}</g>`,
    );
  });

  it("returns a PNG and a malformed data URI unchanged", () => {
    expect(applyOverlays(PNG_DATA_URI, [deprecationOverlay()])).toBe(PNG_DATA_URI);
    expect(applyOverlays("data:image/svg+xml;utf8;base64", [deprecationOverlay()])).toBe(
      "data:image/svg+xml;utf8;base64",
    );
  });

  describe("yields to the A badge", () => {
    it("draws nothing over a raw image carrying the attribute", () => {
      expect(applyOverlays(KEY_WITH_AUTO_BADGE, [deprecationOverlay()])).toBe(KEY_WITH_AUTO_BADGE);
    });

    it("returns a data URI carrying the attribute unchanged, in its own encoding", () => {
      const plain = `data:image/svg+xml,${encodeURIComponent(KEY_WITH_AUTO_BADGE)}`;
      const base64 = svgToDataUri(KEY_WITH_AUTO_BADGE);

      expect(applyOverlays(plain, [deprecationOverlay()])).toBe(plain);
      expect(applyOverlays(base64, [deprecationOverlay()])).toBe(base64);
    });

    it("still lets the disconnected look draw", () => {
      const result = applyOverlays(KEY_WITH_AUTO_BADGE, [disconnectedOverlay(), deprecationOverlay()]);

      expect(result).toContain(DISCONNECTED_BADGE);
      expect(result).not.toContain(DEPRECATION_BADGE);
    });

    it("is decided by the attribute name, whatever its value", () => {
      const svg = `${OPEN}<g ${AUTO_BADGE_ATTRIBUTE}=""/></svg>`;

      expect(applyOverlays(svg, [deprecationOverlay()])).toBe(svg);
    });

    it("is not fooled by the attribute's words in text content, such as a user's title", () => {
      const svg = `${OPEN}<text x="72" y="130">${AUTO_BADGE_MARKUP}</text></svg>`;

      expect(applyOverlays(svg, [deprecationOverlay()])).toContain(DEPRECATION_BADGE);
    });

    it("ignores the marker in a comment", () => {
      const svg = `${OPEN}<!-- <g ${AUTO_BADGE_MARKUP}/> --></svg>`;

      expect(applyOverlays(svg, [deprecationOverlay()])).toContain(DEPRECATION_BADGE);
    });

    it("ignores the marker in a CDATA section, and still yields to a real one beside it", () => {
      const cdata = `${OPEN}<desc><![CDATA[<g ${AUTO_BADGE_ATTRIBUTE}="1"/>]]></desc></svg>`;
      const real = `${OPEN}<desc><![CDATA[<g ${AUTO_BADGE_ATTRIBUTE}="1"/>]]></desc><g ${AUTO_BADGE_MARKUP}/></svg>`;

      expect(applyOverlays(cdata, [deprecationOverlay()])).toContain(DEPRECATION_BADGE);
      expect(applyOverlays(real, [deprecationOverlay()])).toBe(real);
    });

    it("ignores the marker inside another attribute's quoted value", () => {
      const double = `${OPEN}<g data-note="see ${AUTO_BADGE_ATTRIBUTE}=1"/></svg>`;
      const single = `${OPEN}<g data-note='x ${AUTO_BADGE_MARKUP}'/></svg>`;

      expect(applyOverlays(double, [deprecationOverlay()])).toContain(DEPRECATION_BADGE);
      expect(applyOverlays(single, [deprecationOverlay()])).toContain(DEPRECATION_BADGE);
    });

    it("still yields to the marker after other attributes, quoted or bare, and on a later element", () => {
      const afterAttributes = `${OPEN}<g id="a" class='b' data-x=c ${AUTO_BADGE_MARKUP} transform="translate(1 2)"/></svg>`;
      const later = `${OPEN}<!-- note --><rect x="1"/><g ${AUTO_BADGE_MARKUP}><text>A</text></g></svg>`;

      expect(applyOverlays(afterAttributes, [deprecationOverlay()])).toBe(afterAttributes);
      expect(applyOverlays(later, [deprecationOverlay()])).toBe(later);
    });
  });
});

describe("the badge's look (the hourglass Niklas picked, #1813)", () => {
  const allowed = new Set(["g", "rect", "circle", "polygon", "path"]);
  const reserved = ["#c0392b", "#f39c12", "#f7d94c", "#d9980f", "#f6d34c"];
  const plateFill = "#5b4b8a";
  const plateRect = `<rect x="96" y="8" width="40" height="40" rx="9" fill="${plateFill}" stroke="#8a8a8a" stroke-width="1.5"/>`;
  const glyph = DEPRECATION_BADGE.slice(DEPRECATION_BADGE.indexOf(plateRect) + plateRect.length);

  it("uses only the SVG Tiny shape set", () => {
    for (const name of elementNames(DEPRECATION_BADGE)) {
      expect(allowed).toContain(name);
    }

    expect(DEPRECATION_BADGE).not.toMatch(/filter|mask|clip-?path|<style|class=|gradient|<text|url\(|<image|<use/i);
  });

  it("stays on its plate, in the top-right 48×48 of the 144 canvas", () => {
    const { xs, ys } = coordinates(DEPRECATION_BADGE);

    expect(xs.length).toBeGreaterThan(4);
    expect(ys.length).toBeGreaterThan(4);

    for (const x of xs) {
      expect(x).toBeGreaterThanOrEqual(96);
      expect(x).toBeLessThanOrEqual(136);
    }

    for (const y of ys) {
      expect(y).toBeGreaterThanOrEqual(8);
      expect(y).toBeLessThanOrEqual(48);
    }
  });

  it("sits on a slate-purple 40×40 plate inset 8 from the top and the right", () => {
    expect(DEPRECATION_BADGE.startsWith(`<g>${plateRect}`)).toBe(true);
  });

  it("has a white glyph, cut out in the plate colour, on a plate apart from the disconnected red, the ⚠ yellow and the A amber", () => {
    expect(reserved).not.toContain(plateFill);
    expect(glyph).toContain('fill="#f2f2f2"');

    const glyphFills = new Set([...glyph.matchAll(/fill="([^"]+)"/g)].map((m) => m[1]));

    for (const fill of glyphFills) {
      expect(["#f2f2f2", plateFill]).toContain(fill);
    }
  });

  it("is positive-controlled: the bounds check fails a glyph that leaves the plate", () => {
    const stray = '<g><rect x="96" y="8" width="40" height="40"/><rect x="60" y="20" width="4" height="4"/></g>';
    const { xs } = coordinates(stray);

    expect(Math.min(...xs)).toBeLessThan(96);
  });
});
