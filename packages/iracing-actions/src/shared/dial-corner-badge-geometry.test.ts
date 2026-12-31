/**
 * The corner badge on a dial screen keeps clear of the dial's own furniture
 * (#1813, from #1671's spec §3).
 *
 * `BaseAction.setDialImage` draws the deprecation badge (and, with #1671, the
 * disconnected badge in the mirrored corner) over a finished dial frame at the
 * canvas's `CORNER_BADGE_SCALE`, a TOTAL scale on the 144 key badge. This test
 * renders real frames — `renderDialBox` on both canvases, under the worst-case
 * shapes and under every label each `renderDialBox` surface draws (read from
 * the surfaces, which a drift check ties to the folders that call it), and
 * Camera Controls' own carousels under its real titles — measures every
 * element they draw, and holds the top-right
 * plate, measured from icon-composer's own overlay, clear of all of them: the
 * label, the value and its neighbours, the side marks (`sideMarkGeometry`),
 * the centred #612 ⚠, the caption line, and Camera Controls' title and
 * neighbours. The panel's own frame is not furniture: the plate sits on its
 * corner by design.
 *
 * Text is measured with bold Arial's advance widths (`boldTextWidth`, an
 * overestimate for an unknown character) from its anchor, and from 0.75 em
 * above its baseline (bold Arial's cap height is 0.716 em) to 0.22 em below
 * it. A drawn element of a kind this test cannot measure fails it rather than
 * being skipped.
 *
 * Not measured here: the Camera Controls dial's Auto Group marker, which owns
 * the same corner. The badge yields to it (`AUTO_BADGE_ATTRIBUTE`), and a test
 * below holds that, so the two are never drawn together.
 */
import {
  CORNER_BADGE_SCALE,
  type DialCanvasProfile,
  SD_PLUS_STRIP_CANVAS,
  STREAM_DOCK_KNOB_CANVAS,
} from "@iracedeck/deck-core";
import {
  applyOverlays,
  AUTO_BADGE_MARKUP,
  bindingWarningSvg,
  deprecationOverlay,
  deprecationOverlaySvg,
} from "@iracedeck/icon-composer";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  type CarouselGlyph,
  renderCameraCarousel,
  renderCarCarousel,
  renderKnobCarousel,
  renderRacePositionCarousel,
  renderSubCameraCarousel,
} from "../actions/camera-controls/camera-dial-render.js";
import { MODE_TITLE } from "../actions/camera-controls/camera-dial-surface.js";
import {
  CAMERA_EDITOR_BOX,
  DialSettings as CameraEditorDial,
  PARAMETERS,
} from "../actions/camera-editor-adjustments/camera-editor-adjustments-dial.js";
import {
  COCKPIT_MISC_BOX,
  TURNED as COCKPIT_MISC_TURNED,
  DialSettings as CockpitMiscDial,
} from "../actions/cockpit-misc/cockpit-misc-dial.js";
import {
  FORCE_FEEDBACK_BOX,
  TURNED as FORCE_FEEDBACK_TURNED,
  DialSettings as ForceFeedbackDial,
} from "../actions/force-feedback/force-feedback-dial.js";
import { REPLAY_DIAL_MODE_LABELS } from "../actions/replay-control/replay-control-dial-modes.js";
import { DIAL_LABEL as REPLAY_MARKERS_LABEL } from "../actions/replay-markers/replay-markers-dial-surface.js";
import { SETUP_AERO_DIAL } from "../actions/setup-aero/setup-aero-dial.js";
import { SETUP_BRAKES_DIAL } from "../actions/setup-brakes/setup-brakes-dial.js";
import { SETUP_CHASSIS_DIAL } from "../actions/setup-chassis/setup-chassis-dial.js";
import { SETUP_ENGINE_DIAL } from "../actions/setup-engine/setup-engine-dial.js";
import { SETUP_FUEL_DIAL } from "../actions/setup-fuel/setup-fuel-dial.js";
import { SETUP_HYBRID_DIAL } from "../actions/setup-hybrid/setup-hybrid-dial.js";
import { SETUP_TRACTION_DIAL } from "../actions/setup-traction/setup-traction-dial.js";
import { SPLITS_BOX, DialSettings as SplitsDial } from "../actions/splits-delta-cycle/splits-delta-cycle-dial.js";
import {
  VIEW_ADJUSTMENT_BOX,
  TURNED as VIEW_ADJUSTMENT_TURNED,
  DialSettings as ViewAdjustmentDial,
} from "../actions/view-adjustment/view-adjustment-dial.js";
import { type DialBoxArgs, type DialBoxColors, renderDialBox } from "./dial-box.js";
import { labelClearsSideMarks } from "./dial-label-fit.js";
import { sideMarkGeometry } from "./dial-side-markers.js";
import { stripLabelFontSize } from "./dial-strip-box.js";
import { boldTextWidth } from "./dial-text-width.js";
import type { SetupDialDefinition } from "./setup-dial-surface.js";

// ---------------------------------------------------------------------------
// Measuring an SVG
// ---------------------------------------------------------------------------

interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** One drawn element: its tag, its box in canvas units and, for text, its content. */
interface Drawn {
  tag: string;
  box: Box;
  text?: string;
}

interface Transform {
  tx: number;
  ty: number;
  s: number;
}

const IDENTITY: Transform = { tx: 0, ty: 0, s: 1 };
const CAP_HEIGHT_EM = 0.75;
const DESCENT_EM = 0.22;

function attribute(attrs: string, name: string): string | undefined {
  return new RegExp(`\\s${name}="([^"]*)"`).exec(attrs)?.[1];
}

function numberAttribute(attrs: string, name: string, fallback?: number): number {
  const raw = attribute(attrs, name);

  if (raw === undefined) {
    if (fallback !== undefined) return fallback;

    throw new Error(`missing ${name} in <… ${attrs}>`);
  }

  return Number(raw);
}

/** A `<g>`'s transform composed onto its parent's: only `translate(x, y)` then `scale(s)`, as the renderers write. */
function compose(parent: Transform, attrs: string): Transform {
  const raw = attribute(attrs, "transform");

  if (raw === undefined) return parent;

  const match = /^translate\(([-\d.]+),\s*([-\d.]+)\)(?:\s*scale\(([-\d.]+)\))?$/.exec(raw.trim());

  if (!match) throw new Error(`unmeasured transform "${raw}"`);

  const [tx, ty, s] = [Number(match[1]), Number(match[2]), match[3] === undefined ? 1 : Number(match[3])];

  return { tx: parent.tx + parent.s * tx, ty: parent.ty + parent.s * ty, s: parent.s * s };
}

function mapped(t: Transform, box: Box): Box {
  return { x0: t.tx + t.s * box.x0, y0: t.ty + t.s * box.y0, x1: t.tx + t.s * box.x1, y1: t.ty + t.s * box.y1 };
}

/** Half the stroke, outward, when the element is stroked. */
function halfStroke(attrs: string): number {
  return attribute(attrs, "stroke") === undefined ? 0 : numberAttribute(attrs, "stroke-width", 1) / 2;
}

function grow(box: Box, by: number): Box {
  return { x0: box.x0 - by, y0: box.y0 - by, x1: box.x1 + by, y1: box.y1 + by };
}

function unescapeXml(text: string): string {
  return text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function textBox(attrs: string, content: string): Box {
  const x = numberAttribute(attrs, "x");
  const y = numberAttribute(attrs, "y");
  const size = numberAttribute(attrs, "font-size");
  const width = boldTextWidth(content, size);
  const anchor = attribute(attrs, "text-anchor") ?? "start";
  const x0 = anchor === "middle" ? x - width / 2 : anchor === "end" ? x - width : x;

  return { x0, y0: y - CAP_HEIGHT_EM * size, x1: x0 + width, y1: y + DESCENT_EM * size };
}

function pointsBox(points: string): Box {
  const values = points
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  const xs = values.filter((_, i) => i % 2 === 0);
  const ys = values.filter((_, i) => i % 2 === 1);

  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
}

/** Every element an SVG draws, with its box in canvas units. Throws on an element it cannot measure. */
function drawnElements(svg: string): Drawn[] {
  const drawn: Drawn[] = [];
  const stack: Transform[] = [IDENTITY];
  const tags = /<(\/?)([a-zA-Z]+)((?:\s+[^\s=>/]+="[^"]*")*)\s*(\/?)>/g;

  for (const match of svg.matchAll(tags)) {
    const [, closing, tag, attrs, selfClosing] = match;
    const t = stack[stack.length - 1];

    if (tag === "svg") continue;

    if (tag === "g") {
      if (closing) stack.pop();
      else if (!selfClosing) stack.push(compose(t, attrs));

      continue;
    }

    if (closing) continue;

    switch (tag) {
      case "text": {
        const end = svg.indexOf("</text>", match.index);
        const content = unescapeXml(svg.slice(match.index + match[0].length, end));
        drawn.push({ tag, text: content, box: mapped(t, textBox(attrs, content)) });
        break;
      }
      case "polygon":
        drawn.push({ tag, box: mapped(t, grow(pointsBox(attribute(attrs, "points") ?? ""), halfStroke(attrs))) });
        break;
      case "rect": {
        const x = numberAttribute(attrs, "x", 0);
        const y = numberAttribute(attrs, "y", 0);
        const box = { x0: x, y0: y, x1: x + numberAttribute(attrs, "width"), y1: y + numberAttribute(attrs, "height") };
        drawn.push({ tag, box: mapped(t, grow(box, halfStroke(attrs))) });
        break;
      }
      case "circle": {
        const [cx, cy, r] = [numberAttribute(attrs, "cx"), numberAttribute(attrs, "cy"), numberAttribute(attrs, "r")];
        drawn.push({
          tag,
          box: mapped(t, grow({ x0: cx - r, y0: cy - r, x1: cx + r, y1: cy + r }, halfStroke(attrs))),
        });
        break;
      }
      case "line": {
        const box = pointsBox(["x1", "y1", "x2", "y2"].map((name) => numberAttribute(attrs, name)).join(" "));
        drawn.push({ tag, box: mapped(t, grow(box, halfStroke(attrs))) });
        break;
      }
      default:
        throw new Error(`unmeasured element <${tag}>: measure it here before the test can judge this frame`);
    }
  }

  return drawn;
}

/** The smallest box holding every box. */
function union(boxes: readonly Box[]): Box {
  return {
    x0: Math.min(...boxes.map((b) => b.x0)),
    y0: Math.min(...boxes.map((b) => b.y0)),
    x1: Math.max(...boxes.map((b) => b.x1)),
    y1: Math.max(...boxes.map((b) => b.y1)),
  };
}

function intersects(a: Box, b: Box): boolean {
  return a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
}

/** The panel frame: the one rect at the inset corner spanning the canvas, which the plate sits on by design. */
function isPanel(element: Drawn, canvas: DialCanvasProfile): boolean {
  const { box } = element;

  return element.tag === "rect" && box.x0 <= 10 && box.y0 <= 10 && box.x1 - box.x0 >= canvas.width - 20;
}

/** The plate at a total scale, measured from icon-composer's own overlay (its outline stroke included). */
function plateBox(canvas: DialCanvasProfile, scale: number): Box {
  return union(
    drawnElements(deprecationOverlaySvg({ x: 0, y: 0, width: canvas.width, height: canvas.height }, { scale })).map(
      (element) => element.box,
    ),
  );
}

/** Each element of a frame the plate would cover, described; empty when it covers none. */
function collisions(svg: string, canvas: DialCanvasProfile, plate: Box): string[] {
  return drawnElements(svg)
    .filter((element) => !isPanel(element, canvas) && intersects(element.box, plate))
    .map((element) => `<${element.tag}>${element.text ? ` "${element.text}"` : ""} ${describeBox(element.box)}`);
}

function describeBox(box: Box): string {
  const f = (v: number): string => v.toFixed(2);

  return `x ${f(box.x0)}–${f(box.x1)}, y ${f(box.y0)}–${f(box.y1)}`;
}

// ---------------------------------------------------------------------------
// The frames
// ---------------------------------------------------------------------------

const CANVASES = [
  { name: "Stream Deck+ strip", canvas: SD_PLUS_STRIP_CANVAS, kind: "strip" as const },
  { name: "Stream Dock knob", canvas: STREAM_DOCK_KNOB_CANVAS, kind: "knob" as const },
];

const COLORS: DialBoxColors = { border: "#3498db", label: "#3498db", value: "#ffffff", background: "#0d0d0d" };

/** The widest run of `M` the side-mark rule admits as a label on a canvas: the label slot's full width. */
function widestAdmittedLabel(kind: "strip" | "knob"): string {
  let label = "M";

  while (labelClearsSideMarks(`${label}M`, kind)) label += "M";

  return label;
}

/** Every `renderDialBox` shape the badge must clear on a canvas. */
function dialBoxFrames(canvas: DialCanvasProfile, kind: "strip" | "knob"): { name: string; svg: string }[] {
  const base: DialBoxArgs = { abbr: "BIAS", value: "56.5%", colors: COLORS };
  const shapes: { name: string; args: DialBoxArgs }[] = [
    {
      name: "the widest label the side marks admit, both marks lit",
      args: { ...base, abbr: widestAdmittedLabel(kind), sideMarker: { left: true, right: true } },
    },
    { name: "a long value fitted to the panel", args: { ...base, value: "8888.888 mm" } },
    {
      name: "a short value flanked by neighbours",
      args: { ...base, abbr: "TRK ORD", value: "#8", neighbours: { left: "#888", right: "#888" } },
    },
    { name: "an identity-only label", args: { ...base, abbr: "TRACK ORDER", value: "" } },
    {
      name: "a caption, a pending preview and a caption mark",
      args: {
        ...base,
        caption: "PRESS: STOP",
        pending: { text: "RESET ALL", color: "#f39c12" },
        captionMark: { kind: "working", position: 2 },
      },
    },
    { name: "the #612 warning over the content", args: { ...base, bindingMissing: true } },
    { name: "a dimmed box", args: { ...base, dimmed: true, sideMarker: "right" } },
  ];

  return shapes.map(({ name, args }) => ({ name, svg: renderDialBox(canvas, args) }));
}

/** A square test glyph: the worst case for a slot, since the longer side fills it in both directions. */
const SQUARE_GLYPH: CarouselGlyph = { width: 10, height: 10, artwork: '<rect x="0" y="0" width="10" height="10"/>' };

/** Camera Controls' titles, read from its surface, so a renamed or longer title is measured. */
const CAMERA_TITLES = Object.values(MODE_TITLE);

/** Camera Controls' own strip carousels, under every title, with the widest neighbours they draw. */
function cameraStripFrames(): { name: string; svg: string }[] {
  const strip = { width: 200, height: 100, colors: COLORS, identityLabel: "TRACK ORDER" };

  return CAMERA_TITLES.flatMap((title) => [
    {
      name: `camera carousel "${title}" with glyph neighbours`,
      svg: renderCameraCarousel({
        ...strip,
        title,
        current: { name: "COCKPIT", glyph: SQUARE_GLYPH },
        left: { name: "CHASE", glyph: SQUARE_GLYPH },
        right: { name: "GEARBOX", glyph: SQUARE_GLYPH },
      }),
    },
    {
      name: `camera carousel "${title}" with named neighbours`,
      svg: renderCameraCarousel({
        ...strip,
        title,
        current: { name: "COCKPIT", glyph: null },
        left: { name: "LF SUSP", glyph: null },
        right: { name: "RR SUSP", glyph: null },
      }),
    },
    {
      name: `sub-camera carousel "${title}"`,
      svg: renderSubCameraCarousel({ ...strip, title, current: "ROLL BAR", left: "CHASE", right: "GEARBOX" }),
    },
    {
      name: `car carousel "${title}"`,
      svg: renderCarCarousel({ ...strip, title, center: "888", left: "888", right: "888" }),
    },
    {
      name: `car carousel "${title}" with the #612 warning`,
      svg: renderCarCarousel({ ...strip, title, center: "8", left: null, right: null, bindingMissing: true }),
    },
    {
      name: `race-position carousel "${title}"`,
      svg: renderRacePositionCarousel({
        ...strip,
        title,
        centerPosition: 88,
        centerCarNumber: "888",
        leftPosition: 88,
        rightPosition: 88,
      }),
    },
  ]);
}

/** Camera Controls' own knob carousel, under every title, with the widest corners it draws. */
function cameraKnobFrames(): { name: string; svg: string }[] {
  const knob = { colors: COLORS, identityLabel: "TRACK ORDER" };

  return CAMERA_TITLES.flatMap((title) => [
    {
      name: `knob carousel "${title}" with number corners`,
      svg: renderKnobCarousel({
        ...knob,
        title,
        centre: { text: "#888", sub: "P88" },
        left: { text: "#888" },
        right: { text: "#888" },
      }),
    },
    {
      name: `knob carousel "${title}" with glyph corners`,
      svg: renderKnobCarousel({
        ...knob,
        title,
        centre: { text: "COCKPIT", glyph: SQUARE_GLYPH },
        left: { text: "CHASE", glyph: SQUARE_GLYPH },
        right: { text: "GEARBOX", glyph: SQUARE_GLYPH },
      }),
    },
    {
      name: `knob carousel "${title}" with the #612 warning`,
      svg: renderKnobCarousel({ ...knob, title, centre: null, left: null, right: null, bindingMissing: true }),
    },
  ]);
}

function framesFor(canvas: DialCanvasProfile, kind: "strip" | "knob"): { name: string; svg: string }[] {
  return [...dialBoxFrames(canvas, kind), ...(kind === "strip" ? cameraStripFrames() : cameraKnobFrames())];
}

/** The labels of a setup action's dial, which the surface they share draws. */
const setupLabels = ({ modes }: SetupDialDefinition): string[] => Object.values(modes).map(({ abbr }) => abbr);

/**
 * Every label a `renderDialBox` surface draws, read from the surface itself,
 * keyed by its action folder: the shapes above stand in for a label with the
 * widest one the side marks admit, which a real label need not respect (Camera
 * Editor Adjustments' are full names, fitted down instead).
 */
const SURFACE_LABELS: Readonly<Record<string, readonly string[]>> = {
  "camera-editor-adjustments": Object.keys(PARAMETERS).map(
    (setting) => CAMERA_EDITOR_BOX.look(CameraEditorDial.parse({ setting })).abbr,
  ),
  "cockpit-misc": COCKPIT_MISC_TURNED.map((setting) => COCKPIT_MISC_BOX.look(CockpitMiscDial.parse({ setting })).abbr),
  "force-feedback": FORCE_FEEDBACK_TURNED.map(
    (setting) => FORCE_FEEDBACK_BOX.look(ForceFeedbackDial.parse({ setting })).abbr,
  ),
  "replay-control": REPLAY_DIAL_MODE_LABELS,
  "replay-markers": [REPLAY_MARKERS_LABEL],
  "setup-aero": setupLabels(SETUP_AERO_DIAL),
  "setup-brakes": setupLabels(SETUP_BRAKES_DIAL),
  "setup-chassis": setupLabels(SETUP_CHASSIS_DIAL),
  "setup-engine": setupLabels(SETUP_ENGINE_DIAL),
  "setup-fuel": setupLabels(SETUP_FUEL_DIAL),
  "setup-hybrid": setupLabels(SETUP_HYBRID_DIAL),
  "setup-traction": setupLabels(SETUP_TRACTION_DIAL),
  "splits-delta-cycle": [SPLITS_BOX.look(SplitsDial.parse({})).abbr],
  "view-adjustment": VIEW_ADJUSTMENT_TURNED.map(
    (setting) => VIEW_ADJUSTMENT_BOX.look(ViewAdjustmentDial.parse({ setting })).abbr,
  ),
};

const ACTIONS_DIR = join(import.meta.dirname, "../actions");

/** Whether a folder's file draws a dial box: in a surface or view of its own, or through one of the shared bases. */
function drawsDialBox(file: string, text: string): boolean {
  if (/-dial-(surface|view)\.ts$/.test(file)) return /\brenderDialBox\s*\(/.test(text);

  return !file.includes(".test") && /\bextends (Setup|Command)Action</.test(text);
}

/** The action folders whose dial surface draws through `renderDialBox`, found in the source. */
function renderDialBoxSurfaceFolders(): string[] {
  return readdirSync(ACTIONS_DIR, { withFileTypes: true })
    .filter((dir) => dir.isDirectory())
    .map((dir) => dir.name)
    .filter((folder) =>
      readdirSync(join(ACTIONS_DIR, folder))
        .filter((file) => file.endsWith(".ts"))
        .some((file) => drawsDialBox(file, readFileSync(join(ACTIONS_DIR, folder, file), "utf8"))),
    )
    .sort();
}

/** Each real label in a box, with a value and with none (the identity-only layout), both side marks lit. */
function surfaceLabelFrames(canvas: DialCanvasProfile): { name: string; svg: string }[] {
  return Object.entries(SURFACE_LABELS).flatMap(([folder, labels]) =>
    labels.flatMap((label) =>
      ["8888.888 mm", ""].map((value) => ({
        name: `${folder} "${label}"${value === "" ? ", identity only" : ""}`,
        svg: renderDialBox(canvas, { abbr: label, value, colors: COLORS, sideMarker: { left: true, right: true } }),
      })),
    ),
  );
}

// ---------------------------------------------------------------------------
// The checks
// ---------------------------------------------------------------------------

describe("the dial corner badge keeps clear of the dial's furniture (#1813)", () => {
  describe.each(CANVASES)("$name", ({ canvas, kind }) => {
    const scale = CORNER_BADGE_SCALE[canvas.id];
    const plate = plateBox(canvas, scale);

    it("places the plate in the top-right corner at the total scale", () => {
      // The 40-unit plate, inset 8 from the top and the right, at a total `scale` (its 1.5 outline outward).
      const outline = 0.75 * scale;

      expect(plate.x0).toBeCloseTo(canvas.width - 48 * scale - outline, 6);
      expect(plate.x1).toBeCloseTo(canvas.width - 8 * scale + outline, 6);
      expect(plate.y0).toBeCloseTo(8 * scale - outline, 6);
      expect(plate.y1).toBeCloseTo(48 * scale + outline, 6);
    });

    it.each(framesFor(canvas, kind))("clears $name", ({ svg }) => {
      // Non-vacuous: the frame drew something besides its panel.
      expect(drawnElements(svg).filter((element) => !isPanel(element, canvas)).length).toBeGreaterThan(0);
      expect(collisions(svg, canvas, plate)).toEqual([]);
    });

    it.each(surfaceLabelFrames(canvas))("clears the real label $name", ({ name, svg }) => {
      const label = /"(.*)"/.exec(name)?.[1] ?? "";

      // Non-vacuous: the label is drawn as a text element of its own.
      expect(drawnElements(svg).some((element) => element.tag === "text" && element.text === label)).toBe(true);
      expect(collisions(svg, canvas, plate)).toEqual([]);
    });

    it("clears the right side mark, read from sideMarkGeometry", () => {
      const labelFontSize = kind === "strip" ? stripLabelFontSize(canvas.width, canvas.height) : 16;
      const { offset, markerW } = sideMarkGeometry(canvas.width, labelFontSize);
      const svg = renderDialBox(canvas, { abbr: "BIAS", value: "1", colors: COLORS, sideMarker: "right" });
      const [rightMark] = drawnElements(svg)
        .filter((element) => element.tag === "polygon")
        .slice(-1);

      // The drawing and the geometry agree, so this is the mark the geometry describes.
      expect(rightMark.box.x1).toBeCloseTo(canvas.width / 2 + offset + markerW / 2, 6);
      expect(intersects(rightMark.box, plate)).toBe(false);
      expect(plate.x0).toBeGreaterThan(rightMark.box.x1);
    });

    it("clears the centred #612 warning", () => {
      const warning = union(
        drawnElements(bindingWarningSvg({ width: canvas.width, height: canvas.height })).map((e) => e.box),
      );

      expect(intersects(warning, plate)).toBe(false);
    });
  });

  it("measures the labels of every surface that draws through renderDialBox", () => {
    // A floor, so a moved folder cannot read as "no surfaces, no labels".
    expect(renderDialBoxSurfaceFolders().length).toBeGreaterThanOrEqual(14);
    expect(Object.keys(SURFACE_LABELS).sort()).toEqual(renderDialBoxSurfaceFolders());

    for (const [folder, labels] of Object.entries(SURFACE_LABELS)) {
      expect(labels.length, `${folder}'s labels`).toBeGreaterThan(0);
    }
  });

  it("is never drawn over the Auto Group marker, which owns the same corner", () => {
    const frame = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100"><g ${AUTO_BADGE_MARKUP}><rect x="170" y="8" width="20" height="20"/></g></svg>`;

    expect(applyOverlays(frame, [deprecationOverlay({ scale: CORNER_BADGE_SCALE["sd-plus-strip"] })])).toBe(frame);
  });
});

describe("the dial corner badge geometry: positive control", () => {
  it("reports the knob's right side mark under a plate at the key's own scale (112/144)", () => {
    const canvas = STREAM_DOCK_KNOB_CANVAS;
    const plate = plateBox(canvas, canvas.height / 144);
    const svg = renderDialBox(canvas, { abbr: "BIAS", value: "1", colors: COLORS, sideMarker: "right" });
    const found = collisions(svg, canvas, plate);

    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(/^<polygon> /);
  });

  it("reports a label wider than the slot the side marks leave, at the knob's scale", () => {
    const canvas = STREAM_DOCK_KNOB_CANVAS;
    const plate = plateBox(canvas, CORNER_BADGE_SCALE[canvas.id]);
    const svg = renderDialBox(canvas, { abbr: "MMMMMMMMMM", value: "1", colors: COLORS });

    expect(collisions(svg, canvas, plate)).toEqual([expect.stringMatching(/^<text> "MMMMMMMMMM" /)]);
  });

  it("refuses an element it cannot measure rather than passing it", () => {
    expect(() => drawnElements('<svg viewBox="0 0 10 10"><path d="M0 0L10 10"/></svg>')).toThrow(
      /unmeasured element <path>/,
    );
  });

  it("finds the panel and nothing else as the panel", () => {
    const svg = renderDialBox(SD_PLUS_STRIP_CANVAS, { abbr: "BIAS", value: "1", colors: COLORS });
    const panels = drawnElements(svg).filter((element) => isPanel(element, SD_PLUS_STRIP_CANVAS));

    expect(panels).toHaveLength(1);
  });
});
