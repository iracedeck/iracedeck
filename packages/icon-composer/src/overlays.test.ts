import { describe, expect, it, vi } from "vitest";

import { DEPRECATION_BADGE, deprecationOverlay } from "./deprecation-badge.js";
import { DISCONNECTED_BADGE, disconnectedOverlay, disconnectedOverlaySvg } from "./disconnected-look.js";
import type { SvgViewBox } from "./icon-template.js";
import { applyOverlays, type CornerBadgeOptions, type OverlayBuilder, placeCornerBadge } from "./overlays.js";
import { dataUriToSvg, isDataUri, svgToDataUri } from "./svg-utils.js";

// The real conversions, wrapped so a test can count the decodes and encodes.
vi.mock("./svg-utils.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./svg-utils.js")>();

  return {
    ...actual,
    dataUriToSvg: vi.fn(actual.dataUriToSvg),
    svgToDataUri: vi.fn(actual.svgToDataUri),
  };
});

const KEY_144 =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 144 144"><rect width="144" height="144" fill="#2a3a5c"/></svg>';
const OPEN = KEY_144.slice(0, -"</svg>".length);
const PNG_DATA_URI =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

/** A builder that draws a fixed marker and records the canvases and images it was handed. */
function marker(text: string): OverlayBuilder & { calls: Array<[SvgViewBox, string]> } {
  const calls: Array<[SvgViewBox, string]> = [];
  const build = ((box: SvgViewBox, raw: string) => {
    calls.push([box, raw]);

    return text;
  }) as OverlayBuilder & { calls: Array<[SvgViewBox, string]> };

  build.calls = calls;

  return build;
}

describe("applyOverlays", () => {
  it("inserts every overlay before the root close, in the builders' order", () => {
    expect(applyOverlays(KEY_144, [marker("<g id='a'/>"), marker("<g id='b'/>")])).toBe(
      `${OPEN}<g id='a'/><g id='b'/></svg>`,
    );
  });

  it("hands each builder the root canvas and the decoded image", () => {
    const a = marker("<g/>");
    const b = marker("<g/>");

    applyOverlays(svgToDataUri(KEY_144), [a, b]);

    expect(a.calls).toEqual([[{ x: 0, y: 0, width: 144, height: 144 }, KEY_144]]);
    expect(b.calls).toEqual([[{ x: 0, y: 0, width: 144, height: 144 }, KEY_144]]);
  });

  it("decodes and encodes a data URI once, whatever the number of builders", () => {
    const uri = `data:image/svg+xml;base64,${Buffer.from(KEY_144).toString("base64")}`;

    vi.mocked(dataUriToSvg).mockClear();
    vi.mocked(svgToDataUri).mockClear();

    const result = applyOverlays(uri, [disconnectedOverlay(), deprecationOverlay()]);

    expect(isDataUri(result)).toBe(true);
    expect(vi.mocked(dataUriToSvg)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(svgToDataUri)).toHaveBeenCalledTimes(1);
  });

  it("draws the disconnected look, then the deprecation badge over it", () => {
    const result = applyOverlays(KEY_144, [disconnectedOverlay(), deprecationOverlay()]);
    const box = { x: 0, y: 0, width: 144, height: 144 };

    expect(result).toBe(`${OPEN}${disconnectedOverlaySvg(box)}${DEPRECATION_BADGE}</svg>`);
    expect(result.indexOf(DISCONNECTED_BADGE)).toBeLessThan(result.indexOf(DEPRECATION_BADGE));
  });

  it("returns a base64 data URI for a decorated data URI, decoding to the raw result", () => {
    const builders = [deprecationOverlay()];
    const result = applyOverlays(svgToDataUri(KEY_144), builders);

    expect(result.startsWith("data:image/svg+xml;base64,")).toBe(true);
    expect(dataUriToSvg(result)).toBe(applyOverlays(KEY_144, builders));
  });

  it("decorates a plain-text data URI and returns it base64-encoded", () => {
    const result = applyOverlays(`data:image/svg+xml,${encodeURIComponent(KEY_144)}`, [deprecationOverlay()]);

    expect(result.startsWith("data:image/svg+xml;base64,")).toBe(true);
    expect(dataUriToSvg(result)).toBe(`${OPEN}${DEPRECATION_BADGE}</svg>`);
  });

  it("leaves a nested svg alone and reads the root's canvas", () => {
    const nested = '<svg viewBox="0 0 10 10"><rect width="10" height="10"/></svg>';
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 144 144">${nested}</svg>`;
    const build = marker("<g/>");

    expect(applyOverlays(svg, [build])).toBe(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 144 144">${nested}<g/></svg>`,
    );
    expect(build.calls[0][0]).toEqual({ x: 0, y: 0, width: 144, height: 144 });
  });

  it("inserts before the root's real closing tag, not one written in a trailing comment or CDATA", () => {
    const build = marker("<g/>");
    const commented = '<svg viewBox="0 0 144 144"><rect/></svg><!-- </svg> -->';
    const cdata = '<svg viewBox="0 0 144 144"><style><![CDATA[ </svg> ]]></style></svg>';

    expect(applyOverlays(commented, [build])).toBe('<svg viewBox="0 0 144 144"><rect/><g/></svg><!-- </svg> -->');
    expect(applyOverlays(cdata, [build])).toBe(
      '<svg viewBox="0 0 144 144"><style><![CDATA[ </svg> ]]></style><g/></svg>',
    );
  });

  it("reads the canvas from the real root tag, not one written in a leading comment", () => {
    const build = marker("<g/>");
    const svg = '<?xml version="1.0"?><!-- <svg viewBox="0 0 10 10"> --><svg viewBox="0 0 200 100"><rect/></svg>';

    applyOverlays(svg, [build]);

    expect(build.calls[0][0]).toEqual({ x: 0, y: 0, width: 200, height: 100 });
  });

  it("reads the root tag past a > inside a quoted attribute, as it does an ordinary one", () => {
    for (const root of [
      '<svg aria-label="Speed > target" viewBox="0 0 144 144">',
      "<svg aria-label='Speed > target' viewBox='0 0 144 144'>",
      '<svg viewBox="0 0 144 144">',
    ]) {
      const build = marker("<g/>");
      const out = applyOverlays(`${root}<rect/></svg>`, [build]);

      expect(build.calls[0][0], root).toEqual({ x: 0, y: 0, width: 144, height: 144 });
      expect(out, root).toBe(`${root}<rect/><g/></svg>`);
    }
  });

  it("inserts before a root closing tag written with whitespace, outside a nested svg", () => {
    const build = marker("<g/>");
    const svg = '<svg viewBox="0 0 144 144"><svg viewBox="0 0 10 10"></svg></svg >';

    expect(applyOverlays(svg, [build])).toBe('<svg viewBox="0 0 144 144"><svg viewBox="0 0 10 10"></svg><g/></svg >');
    expect(applyOverlays(svg.replace("</svg >", "</svg\n>"), [build])).toBe(
      '<svg viewBox="0 0 144 144"><svg viewBox="0 0 10 10"></svg><g/></svg\n>',
    );
  });

  it("reads width and height when there is no viewBox", () => {
    const build = marker("<g/>");

    applyOverlays('<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100px"><g/></svg>', [build]);

    expect(build.calls[0][0]).toEqual({ x: 0, y: 0, width: 200, height: 100 });
  });

  it("reads width and height only from real attributes, not from inside another attribute's quoted value", () => {
    const build = marker("<g/>");

    applyOverlays(`<svg aria-label="set height='10'" width="200" height="100"><g/></svg>`, [build]);
    applyOverlays(`<svg data-note='width="5"' width='200' height="100"><g/></svg>`, [build]);

    expect(build.calls.map(([box]) => box)).toEqual([
      { x: 0, y: 0, width: 200, height: 100 },
      { x: 0, y: 0, width: 200, height: 100 },
    ]);
  });

  it("finds no canvas where a real width or height has a percentage or another unit", () => {
    for (const svg of [
      `<svg aria-label="height='10'" width="200" height="50%"><g/></svg>`,
      '<svg width="200" height="10em"><g/></svg>',
    ]) {
      const build = marker("<g/>");

      expect(applyOverlays(svg, [build]), svg).toBe(svg);
      expect(build.calls, svg).toHaveLength(0);
    }
  });

  describe("returns the input unchanged", () => {
    const unplaceable: Array<[string, string]> = [
      ["a PNG data URI", PNG_DATA_URI],
      ["a malformed SVG data URI", "data:image/svg+xml;utf8;base64"],
      ["an undecodable plain data URI", "data:image/svg+xml,%E0%A4%A"],
      ["a non-SVG string", "not an image"],
      ["an empty string", ""],
      ["an SVG with no size", '<svg xmlns="http://www.w3.org/2000/svg"><g/></svg>'],
      [
        "an SVG with a percentage size",
        '<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%"><g/></svg>',
      ],
      ["an SVG with no closing tag", '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 144 144"><g/>'],
    ];

    for (const [name, input] of unplaceable) {
      it(`for ${name}, without calling a builder`, () => {
        const build = marker("<g/>");

        expect(applyOverlays(input, [build])).toBe(input);
        expect(build.calls).toHaveLength(0);
      });
    }

    it("when there are no builders", () => {
      const uri = `data:image/svg+xml,${encodeURIComponent(KEY_144)}`;

      expect(applyOverlays(KEY_144, [])).toBe(KEY_144);
      expect(applyOverlays(uri, [])).toBe(uri);
    });

    it("when every builder declines, keeping a data URI in its own encoding", () => {
      const uri = `data:image/svg+xml,${encodeURIComponent(KEY_144)}`;
      const declines: OverlayBuilder[] = [() => undefined, () => ""];

      expect(applyOverlays(KEY_144, declines)).toBe(KEY_144);
      expect(applyOverlays(uri, declines)).toBe(uri);
    });
  });

  it("skips a declining builder and keeps the others in order", () => {
    expect(applyOverlays(KEY_144, [marker("<g id='a'/>"), () => undefined, marker("<g id='c'/>")])).toBe(
      `${OPEN}<g id='a'/><g id='c'/></svg>`,
    );
  });
});

describe("placeCornerBadge", () => {
  const BADGE = "<g/>";

  it("returns the badge bare on the 144 canvas, in either corner", () => {
    const box = { x: 0, y: 0, width: 144, height: 144 };

    expect(placeCornerBadge(box, BADGE, "top-left")).toBe(BADGE);
    expect(placeCornerBadge(box, BADGE, "top-right")).toBe(BADGE);
  });

  it("anchors the top-right badge to the canvas's right edge on a wide canvas", () => {
    // 200×100: scale 100/144, and the authored 144 canvas's right edge lands on x 200.
    const scale = Math.round((100 / 144) * 10000) / 10000;
    const x = Math.round((200 - 100) * 10000) / 10000;

    expect(placeCornerBadge({ x: 0, y: 0, width: 200, height: 100 }, BADGE, "top-right")).toBe(
      `<g transform="translate(${x}, 0) scale(${scale})">${BADGE}</g>`,
    );
  });

  it("multiplies the canvas scale by badgeScale and keeps the corner", () => {
    // 200×100 at 0.694: scale (100/144)·0.694, right edge still on x 200.
    const scale = (100 / 144) * 0.694;
    const round = (v: number): number => Math.round(v * 10000) / 10000;

    expect(placeCornerBadge({ x: 0, y: 0, width: 200, height: 100 }, BADGE, "top-right", { badgeScale: 0.694 })).toBe(
      `<g transform="translate(${round(200 - 144 * scale)}, 0) scale(${round(scale)})">${BADGE}</g>`,
    );
    expect(placeCornerBadge({ x: 0, y: 0, width: 200, height: 100 }, BADGE, "top-left", { badgeScale: 0.694 })).toBe(
      `<g transform="translate(0, 0) scale(${round(scale)})">${BADGE}</g>`,
    );
  });

  it("respects a non-zero viewBox origin", () => {
    expect(placeCornerBadge({ x: -10, y: 20, width: 144, height: 144 }, BADGE, "top-right")).toBe(
      `<g transform="translate(-10, 20) scale(1)">${BADGE}</g>`,
    );
  });

  it("takes scale as the total, instead of the canvas fit, keeping the corner", () => {
    // The strip at a total 0.694: the authored 144 canvas is 99.936 wide, its right edge on x 200.
    expect(placeCornerBadge({ x: 0, y: 0, width: 200, height: 100 }, BADGE, "top-right", { scale: 0.694 })).toBe(
      `<g transform="translate(100.064, 0) scale(0.694)">${BADGE}</g>`,
    );
    // The knob at a total 0.58, top-left: the fit (112/144) plays no part.
    expect(placeCornerBadge({ x: 0, y: 0, width: 176, height: 112 }, BADGE, "top-left", { scale: 0.58 })).toBe(
      `<g transform="translate(0, 0) scale(0.58)">${BADGE}</g>`,
    );
  });

  it("anchors a total scale against a non-zero viewBox origin", () => {
    expect(placeCornerBadge({ x: 10, y: -5, width: 200, height: 100 }, BADGE, "top-right", { scale: 0.5 })).toBe(
      `<g transform="translate(138, -5) scale(0.5)">${BADGE}</g>`,
    );
  });

  it("returns the badge bare at a total scale of 1 on the 144 canvas", () => {
    expect(placeCornerBadge({ x: 0, y: 0, width: 144, height: 144 }, BADGE, "top-right", { scale: 1 })).toBe(BADGE);
  });

  it("lets scale win when a caller passes both past the type", () => {
    const both = { scale: 0.694, badgeScale: 0.5 } as unknown as CornerBadgeOptions;

    expect(placeCornerBadge({ x: 0, y: 0, width: 200, height: 100 }, BADGE, "top-right", both)).toBe(
      placeCornerBadge({ x: 0, y: 0, width: 200, height: 100 }, BADGE, "top-right", { scale: 0.694 }),
    );
  });

  it("refuses both options at the type level", () => {
    // @ts-expect-error -- a total scale and a fit multiplier together are a caller's error.
    const both: CornerBadgeOptions = { scale: 0.694, badgeScale: 0.5 };

    expect(both).toBeDefined();
  });

  it("treats a badgeScale of 1 as no extra scale", () => {
    expect(placeCornerBadge({ x: 0, y: 0, width: 144, height: 144 }, BADGE, "top-right", { badgeScale: 1 })).toBe(
      BADGE,
    );
  });
});
