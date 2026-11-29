/**
 * Disconnected look (issue #1599).
 *
 * While the sim is absent, every key whose current mode needs it is drawn as
 * its own image, unchanged, under one full-canvas black layer at
 * {@link DISCONNECTED_DIM_OPACITY}, with a small "disconnected" badge in the
 * top-left corner on top of that layer: a white plug struck through by a white
 * slash on a red plate (chosen on the #1599 badge review, 2026-11-09). The dim
 * layer goes over the whole image, so any look the action drew itself (the #612 binding ⚠, the
 * unavailable grey) is dimmed with the rest of the key and still reads.
 *
 * Placement: the badge keeps clear of the bottom title band, the centre (the
 * #612 ⚠) and the top-right corner (the "A" automatic-mode badge and the #1813
 * deprecation badge), and takes well under a third of the key's width.
 *
 * Drawing: {@link disconnectedOverlay} is the look as an `applyOverlays`
 * builder, so `BaseAction` can draw it with the deprecation badge in one pass;
 * {@link applyDisconnectedLook} is the one-builder call.
 *
 * Cross-platform constraint: the badge carries essential information, so it
 * must read with `pngRasterization` off (Mirabox/Ulanzi QT5, SVG Tiny). It is
 * built only from `rect`, `circle`, `polygon` and `path` with plain fills,
 * strokes, `opacity` / `fill-opacity` and translate/scale/rotate transforms —
 * no filter, mask, clipPath, gradient, text, `<style>` or class. See
 * `.claude/rules/svg-platform-compatibility.md`.
 */
import type { SvgViewBox } from "./icon-template.js";
import { applyOverlays, type CornerBadgeOptions, type OverlayBuilder, placeCornerBadge, round } from "./overlays.js";

/** Opacity of the black layer drawn over the whole key while disconnected. */
export const DISCONNECTED_DIM_OPACITY = 0.55;

/** Badge plate: a 40×40 rounded square inset 8 from the top-left corner (28 % of the key width). */
const PLATE = { x: 8, y: 8, size: 40, rx: 9 } as const;
/** Plate colour (the project's semantic red, darkened so the white glyph reads). */
const PLATE_RED = "#c0392b";
/** Light outline so the plate keeps its edge over dark art. */
const PLATE_OUTLINE = "#8a8a8a";
/** Glyph colour. */
const GLYPH_LIGHT = "#f2f2f2";

/** The rounded plate every badge sits on, so it reads over any artwork. */
function plate(fill: string): string {
  return (
    `<rect x="${PLATE.x}" y="${PLATE.y}" width="${PLATE.size}" height="${PLATE.size}" rx="${PLATE.rx}" ` +
    `fill="${fill}" stroke="${PLATE_OUTLINE}" stroke-width="1.5"/>`
  );
}

/** A plug seen from the side: body, two prongs pointing up, and the cord going down. */
function plug(fill: string): string {
  return [
    `<rect x="22" y="17" width="3.5" height="9" rx="1" fill="${fill}"/>`,
    `<rect x="30.5" y="17" width="3.5" height="9" rx="1" fill="${fill}"/>`,
    `<rect x="19" y="25" width="18" height="11" rx="3" fill="${fill}"/>`,
    `<rect x="26" y="35" width="4" height="9" rx="1" fill="${fill}"/>`,
  ].join("");
}

/**
 * A thick diagonal bar from (x1, y1) to (x2, y2), as a polygon, so it needs no
 * stroke caps or joins to look the same on every renderer.
 */
function bar(x1: number, y1: number, x2: number, y2: number, halfWidth: number, fill: string): string {
  const length = Math.hypot(x2 - x1, y2 - y1);
  const nx = (-(y2 - y1) / length) * halfWidth;
  const ny = ((x2 - x1) / length) * halfWidth;
  const points = [
    [x1 + nx, y1 + ny],
    [x2 + nx, y2 + ny],
    [x2 - nx, y2 - ny],
    [x1 - nx, y1 - ny],
  ]
    .map(([x, y]) => `${round(x)},${round(y)}`)
    .join(" ");

  return `<polygon points="${points}" fill="${fill}"/>`;
}

/** The "no" slash across the plate, with a cut in the plate colour so it separates from the glyph. */
function slash(cutFill: string, slashFill: string): string {
  return bar(14, 14, 42, 42, 4.2, cutFill) + bar(14, 14, 42, 42, 2.2, slashFill);
}

/**
 * The badge: a white plug struck through by a white slash, on a red rounded
 * plate in the top-left corner. A standalone snippet for the 144×144 canvas
 * (no wrapping `<svg>`).
 */
export const DISCONNECTED_BADGE: string = `<g>${plate(PLATE_RED)}${plug(GLYPH_LIGHT)}${slash(PLATE_RED, GLYPH_LIGHT)}</g>`;

/**
 * The overlay for a canvas: the full-canvas dim rectangle, then the badge,
 * scaled by the canvas's shorter side (times `badgeScale` when given), or at
 * the total `scale` when that is given, and anchored at its top-left corner (respecting a non-zero viewBox origin).
 */
export function disconnectedOverlaySvg(box: SvgViewBox, options?: CornerBadgeOptions): string {
  const dim = `<rect x="${box.x}" y="${box.y}" width="${box.width}" height="${box.height}" fill="#000000" fill-opacity="${DISCONNECTED_DIM_OPACITY}"/>`;

  return dim + placeCornerBadge(box, DISCONNECTED_BADGE, "top-left", options);
}

/**
 * The disconnected look as an {@link OverlayBuilder} for `applyOverlays`, so a
 * caller drawing more than one decoration decodes the image once. Without
 * options it draws exactly what {@link applyDisconnectedLook} draws; a dial
 * passes its canvas's total `scale`.
 */
export function disconnectedOverlay(options?: CornerBadgeOptions): OverlayBuilder {
  return (box) => disconnectedOverlaySvg(box, options);
}

/**
 * Draw the disconnected look over a key image: `applyOverlays` with the one
 * {@link disconnectedOverlay} builder, so it takes and returns a raw SVG or an
 * SVG data URI and returns anything it cannot place unchanged, as that helper
 * documents. Its output is pinned byte for byte to the implementation before
 * #1813 by `disconnected-look-baseline.test.ts`.
 */
export function applyDisconnectedLook(svg: string): string {
  return applyOverlays(svg, [disconnectedOverlay()]);
}
