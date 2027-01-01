/** What the Black Box Selector's dial draws on each screen. */
import { BINDING_WARNING_GLYPH } from "@iracedeck/deck-core";
import { describe, expect, it } from "vitest";

import {
  renderAdjustControlKnob,
  renderAdjustControlPendingStrip,
  renderAdjustControlStrip,
  renderBlackBoxKnob,
  renderBlackBoxStrip,
  renderSelectControlKnob,
  renderSelectControlPendingStrip,
  renderSelectControlStrip,
} from "./black-box-selector-dial-render.js";

type Point = [number, number];

/** Each `<polygon>`'s vertices, in document order. */
function polygons(svg: string): Point[][] {
  return [...svg.matchAll(/<polygon points="([^"]+)"/g)].map(([, points]) =>
    points.split(" ").map((pair) => pair.split(",").map(Number) as Point),
  );
}

/**
 * The way each arrow triangle points, in document order: the apex is the vertex
 * off the line its other two share, so an arrow reads by its geometry rather
 * than by its coordinates.
 */
function arrowDirections(svg: string): string[] {
  return polygons(svg).map((triangle) => {
    for (let i = 0; i < 3; i++) {
      const apex = triangle[i];
      const [a, b] = triangle.filter((_, j) => j !== i);

      if (a[1] === b[1]) return apex[1] < a[1] ? "up" : "down";

      if (a[0] === b[0]) return apex[0] < a[0] ? "left" : "right";
    }

    throw new Error(`not an axis-aligned arrow: ${JSON.stringify(triangle)}`);
  });
}

/** A triangle's centroid. */
function centroid(triangle: Point[]): Point {
  return [
    (triangle[0][0] + triangle[1][0] + triangle[2][0]) / 3,
    (triangle[0][1] + triangle[1][1] + triangle[2][1]) / 3,
  ];
}

/** The element names an SVG uses, its root included. */
function elementNames(svg: string): Set<string> {
  return new Set([...svg.matchAll(/<([a-zA-Z][\w-]*)/g)].map(([, name]) => name));
}

/** The shared pending bar's geometry and colour in a drawing, one entry per bar (#1120). */
function pendingBars(svg: string): Array<{ x: number; y: number; width: number; height: number; fill: string }> {
  return [
    ...svg.matchAll(
      /<rect data-pending-bar="true" x="([\d.]+)" y="([\d.]+)" width="([\d.]+)" height="([\d.]+)" rx="[\d.]+" fill="([^"]+)"\/>/g,
    ),
  ].map(([, x, y, width, height, fill]) => ({
    x: Number(x),
    y: Number(y),
    width: Number(width),
    height: Number(height),
    fill,
  }));
}

/** The lowest and highest y any arrow reaches, its 2px stroke included. */
function arrowsYExtent(svg: string): [number, number] {
  const ys = polygons(svg).flatMap((triangle) => triangle.map(([, y]) => y));

  return [Math.min(...ys) - 1, Math.max(...ys) + 1];
}

describe("renderBlackBoxStrip", () => {
  const colors = { border: "#d4a017", label: "#d4a017", value: "#d4a017", background: "#0d0d0d" };

  it("draws the BB badge and BLACK BOX wordmark (identity only)", () => {
    const svg = renderBlackBoxStrip({ colors, bindingMissing: false });

    expect(svg).toContain(">BB<");
    expect(svg).toContain(">BLACK BOX<");
    expect(svg).not.toContain(BINDING_WARNING_GLYPH);
  });

  it("applies the resolved colors", () => {
    const svg = renderBlackBoxStrip({
      colors: { border: "#112233", label: "#445566", value: "#445566", background: "#778899" },
      bindingMissing: false,
    });

    expect(svg).toContain('stroke="#112233"');
    expect(svg).toContain('fill="#778899"');
    expect(svg).toContain('fill="#445566"');
  });

  it("dims under the #612 warning when the rotation binding is missing", () => {
    const svg = renderBlackBoxStrip({ colors, bindingMissing: true });

    expect(svg).toContain(BINDING_WARNING_GLYPH);
  });
});

describe("renderBlackBoxKnob (#1013)", () => {
  const colors = { border: "#d4a017", label: "#d4a017", value: "#d4a017", background: "#0d0d0d" };

  it("draws the same identity on the 176x112 knob screen", () => {
    const svg = renderBlackBoxKnob({ colors, bindingMissing: false });

    expect(svg).toContain('viewBox="0 0 176 112"');
    expect(svg).toContain(">BB<");
    expect(svg).toContain(">BLACK BOX<");
    expect(svg).not.toContain(BINDING_WARNING_GLYPH);
  });

  it("uses the knob box's panel frame (inset 5, stroke 6, radius 13)", () => {
    const svg = renderBlackBoxKnob({ colors, bindingMissing: false });

    expect(svg).toContain('<rect x="5" y="5" width="166" height="102" rx="13"');
    expect(svg).toContain('stroke-width="6"');
  });

  it("applies the resolved colors", () => {
    const svg = renderBlackBoxKnob({
      colors: { border: "#112233", label: "#445566", value: "#445566", background: "#778899" },
      bindingMissing: false,
    });

    expect(svg).toContain('stroke="#112233"');
    expect(svg).toContain('fill="#778899"');
    expect(svg).toContain('fill="#445566"');
  });

  it("dims under the #612 warning when the rotation binding is missing", () => {
    const svg = renderBlackBoxKnob({ colors, bindingMissing: true });

    expect(svg).toContain(BINDING_WARNING_GLYPH);
  });
});

describe("Select Control and Adjust Control arrow screens (#1585)", () => {
  const colors = { border: "#112233", label: "#445566", value: "#445566", background: "#778899" };
  const STRIP_FRAME = '<rect x="7" y="7" width="186" height="86" rx="10"';
  const KNOB_FRAME = '<rect x="5" y="5" width="166" height="102" rx="13"';

  const SCREENS = [
    ["renderSelectControlStrip", renderSelectControlStrip, "0 0 200 100", STRIP_FRAME, ["up", "down"]],
    ["renderAdjustControlStrip", renderAdjustControlStrip, "0 0 200 100", STRIP_FRAME, ["left", "right"]],
    ["renderSelectControlKnob", renderSelectControlKnob, "0 0 176 112", KNOB_FRAME, ["up", "down"]],
    ["renderAdjustControlKnob", renderAdjustControlKnob, "0 0 176 112", KNOB_FRAME, ["left", "right"]],
  ] as const;

  it.each(SCREENS)("%s draws its two arrows and no badge or word", (_name, render, _viewBox, _frame, directions) => {
    const svg = render({ colors, bindingMissing: false });

    expect(arrowDirections(svg)).toEqual(directions);
    expect(svg).not.toContain("<text");
    expect(svg).not.toContain(">BB<");
    expect(svg).not.toContain(BINDING_WARNING_GLYPH);
  });

  it.each(SCREENS)("%s sits in its screen's panel frame", (_name, render, viewBox, frame) => {
    const svg = render({ colors, bindingMissing: false });

    expect(svg).toContain(`viewBox="${viewBox}"`);
    expect(svg).toContain(`${frame} fill="#778899" stroke="#112233"`);
  });

  it.each(SCREENS)(
    "%s draws its arrows like the d-pad key icons: filled, 2px round-joined, in the label colour",
    (_name, render) => {
      const svg = render({ colors, bindingMissing: false });
      const arrows = [...svg.matchAll(/<polygon [^>]*\/>/g)].map(([el]) => el);

      expect(arrows).toHaveLength(2);

      for (const el of arrows) {
        expect(el).toContain('fill="#445566" stroke="#445566" stroke-width="2" stroke-linejoin="round"');
        expect(el).not.toContain("opacity");
      }
    },
  );

  it.each(SCREENS)("%s puts the muted centre dot midway between the arrows", (_name, render) => {
    const svg = render({ colors, bindingMissing: false });
    const dot = /<circle cx="([\d.]+)" cy="([\d.]+)" r="[\d.]+" ([^>]*)\/>/.exec(svg);
    const [first, second] = polygons(svg).map(centroid);

    expect(dot?.[3]).toBe('fill="#445566" stroke="#445566" stroke-width="2" opacity="0.35"');
    expect(Number(dot?.[1])).toBeCloseTo((first[0] + second[0]) / 2);
    expect(Number(dot?.[2])).toBeCloseTo((first[1] + second[1]) / 2);
  });

  it.each(SCREENS)("%s draws only shapes the deck renderers support", (_name, render) => {
    const svg = render({ colors, bindingMissing: false });

    expect([...elementNames(svg)].sort()).toEqual(["circle", "polygon", "rect", "svg"]);
  });

  it.each(SCREENS)("%s dims its arrows under the #612 warning, leaving the frame", (_name, render, _viewBox, frame) => {
    const svg = render({ colors, bindingMissing: true });
    // The frame comes first, then what is dimmed, then the warning over it.
    expect(svg).toContain(BINDING_WARNING_GLYPH);
    expect(svg.indexOf(frame)).toBeLessThan(svg.indexOf("<polygon"));
  });
});

describe("hold-preview strips (#1120, #1585)", () => {
  const colors = { border: "#112233", label: "#445566", value: "#778800", background: "#778899" };
  const STRIP_FRAME = '<rect x="7" y="7" width="186" height="86" rx="10"';
  // The panel's inner edge: the 9px border is centred on the 7px inset.
  const PANEL_TOP = 7 + 9 / 2;
  const PANEL_BOTTOM = 100 - PANEL_TOP;

  const PREVIEWS = [
    // Held on an Adjust dial: the switch goes to Select, so its up and down arrows.
    ["renderSelectControlPendingStrip", renderSelectControlPendingStrip, renderSelectControlStrip, ["up", "down"]],
    // Held on a Select dial: the switch goes to Adjust, so its left and right arrows.
    ["renderAdjustControlPendingStrip", renderAdjustControlPendingStrip, renderAdjustControlStrip, ["left", "right"]],
  ] as const;

  it.each(PREVIEWS)("%s draws the target's arrows over one pending bar", (_name, render, _normal, directions) => {
    const svg = render({ colors, bindingMissing: false });

    expect(arrowDirections(svg)).toEqual(directions);
    expect(pendingBars(svg)).toHaveLength(1);
    expect(svg).not.toContain("<text");
    expect(svg).not.toContain(BINDING_WARNING_GLYPH);
  });

  it.each(PREVIEWS)("%s sits in the strip's panel frame", (_name, render) => {
    const svg = render({ colors, bindingMissing: false });

    expect(svg).toContain('viewBox="0 0 200 100"');
    expect(svg).toContain(`${STRIP_FRAME} fill="#778899" stroke="#112233"`);
  });

  it.each(PREVIEWS)("%s centres the bar under the arrows in their colour, inside the panel", (_name, render) => {
    const svg = render({ colors, bindingMissing: false });
    const [bar] = pendingBars(svg);
    const [top, bottom] = arrowsYExtent(svg);

    expect(bar.fill).toBe("#445566");
    expect(bar.x + bar.width / 2).toBe(100);
    expect(bar.y).toBeGreaterThan(bottom);
    expect(bar.y + bar.height).toBeLessThanOrEqual(PANEL_BOTTOM);
    expect(top).toBeGreaterThanOrEqual(PANEL_TOP);
  });

  it.each(PREVIEWS)("%s nudges the arrows up from the normal strip's", (_name, render, normal) => {
    const [previewTop, previewBottom] = arrowsYExtent(render({ colors, bindingMissing: false }));
    const [normalTop, normalBottom] = arrowsYExtent(normal({ colors, bindingMissing: false }));

    expect((previewTop + previewBottom) / 2).toBeLessThan((normalTop + normalBottom) / 2);
  });

  it.each(PREVIEWS)("%s keeps the arrow style and the muted centre dot midway", (_name, render) => {
    const svg = render({ colors, bindingMissing: false });
    const arrows = [...svg.matchAll(/<polygon [^>]*\/>/g)].map(([el]) => el);
    const dot = /<circle cx="([\d.]+)" cy="([\d.]+)" r="[\d.]+" ([^>]*)\/>/.exec(svg);
    const [first, second] = polygons(svg).map(centroid);

    expect(arrows).toHaveLength(2);

    for (const el of arrows) {
      expect(el).toContain('fill="#445566" stroke="#445566" stroke-width="2" stroke-linejoin="round"');
    }

    expect(dot?.[3]).toBe('fill="#445566" stroke="#445566" stroke-width="2" opacity="0.35"');
    expect(Number(dot?.[1])).toBeCloseTo((first[0] + second[0]) / 2);
    expect(Number(dot?.[2])).toBeCloseTo((first[1] + second[1]) / 2);
  });

  it.each(PREVIEWS)("%s draws only shapes the deck renderers support", (_name, render) => {
    expect([...elementNames(render({ colors, bindingMissing: false }))].sort()).toEqual([
      "circle",
      "polygon",
      "rect",
      "svg",
    ]);
  });

  it.each(PREVIEWS)("%s dims the arrows and the bar under the #612 warning, leaving the frame", (_name, render) => {
    const svg = render({ colors, bindingMissing: true });
    // The frame comes first, then what is dimmed, then the warning over it.
    expect(svg).toContain(BINDING_WARNING_GLYPH);
    expect(svg.indexOf(STRIP_FRAME)).toBeLessThan(svg.indexOf("<polygon"));
    expect(svg.indexOf("data-pending-bar")).toBeLessThan(svg.indexOf(BINDING_WARNING_GLYPH));
  });
});
