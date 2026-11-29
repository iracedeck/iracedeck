/**
 * Deprecation badge (issue #1813).
 *
 * A key or dial whose action, or whose current mode, is being replaced shows a
 * small badge in the canvas's top-right corner, drawn over the finished image
 * (and over the disconnected look, in the opposite corner). Nothing else about
 * the key changes: it is not dimmed and it works as before.
 *
 * The look, picked by Niklas on the #1813 review page (2026-11-28): a white
 * hourglass, partly run through, on a slate-purple plate, at the full key
 * size. The plate colour is kept apart from the disconnected red (`#c0392b`),
 * the ⚠ yellow (`#f39c12`) and the "A" amber (`#f7d94c` / `#d9980f`).
 *
 * Placement mirrors the disconnected badge (#1599): a 40×40 rounded plate,
 * inset 8 from the top and the right of the 144×144 key (x 96–136, y 8–48),
 * scaled by the canvas's shorter side, or at a total `scale` for a dial screen
 * (deck-core's `CORNER_BADGE_SCALE`). It keeps clear of the centre (the #612 ⚠), the top-left (the
 * disconnected badge) and the bottom title band.
 *
 * It yields to the "A" automatic-mode badge, which owns the same corner: the
 * builder draws nothing over an image that carries {@link AUTO_BADGE_ATTRIBUTE}.
 *
 * Cross-platform constraint: as for the disconnected badge, it carries
 * information the user needs, so it must read with `pngRasterization` off. It
 * is built only from `rect`, `circle`, `polygon` and `path` with plain fills,
 * strokes, opacity and translate/scale/rotate transforms — no filter, mask,
 * clipPath, gradient, text, `<style>` or class. See
 * `.claude/rules/svg-platform-compatibility.md`.
 */
import { AUTO_BADGE_ATTRIBUTE } from "./auto-badge.js";
import type { SvgViewBox } from "./icon-template.js";
import { type CornerBadgeOptions, maskCommentsAndCdata, type OverlayBuilder, placeCornerBadge } from "./overlays.js";

/** Badge plate: a 40×40 rounded square inset 8 from the top-right corner of the 144 canvas. */
const PLATE = { x: 96, y: 8, size: 40, rx: 9 } as const;
/** Plate fill: slate purple. */
const PLATE_FILL = "#5b4b8a";
/** Light outline so the plate keeps its edge over dark art (the disconnected badge's). */
const PLATE_OUTLINE = "#8a8a8a";
/** Glyph colour (the disconnected badge's). */
const GLYPH_LIGHT = "#f2f2f2";

/** An hourglass, partly run through: "this is on its way out". The glass is cut out in the plate colour. */
function hourglassGlyph(): string {
  return [
    `<rect x="105" y="14" width="22" height="3.5" rx="1.2" fill="${GLYPH_LIGHT}"/>`,
    `<rect x="105" y="38.5" width="22" height="3.5" rx="1.2" fill="${GLYPH_LIGHT}"/>`,
    `<polygon points="107.5,17.5 124.5,17.5 117.6,28 124.5,38.5 107.5,38.5 114.4,28" fill="${GLYPH_LIGHT}"/>`,
    `<polygon points="110.3,19.5 121.7,19.5 116,27.1" fill="${PLATE_FILL}"/>`,
    `<polygon points="116,28.9 121.7,36.5 110.3,36.5" fill="${PLATE_FILL}"/>`,
    `<polygon points="112.8,22.6 119.2,22.6 116,26.4" fill="${GLYPH_LIGHT}"/>`,
    `<rect x="115.5" y="27" width="1" height="5.5" fill="${GLYPH_LIGHT}"/>`,
    `<polygon points="116,31.8 120.6,36.5 111.4,36.5" fill="${GLYPH_LIGHT}"/>`,
  ].join("");
}

/** The badge: the plate and the glyph, a standalone snippet for the 144×144 canvas (no wrapping `<svg>`). */
export const DEPRECATION_BADGE: string =
  `<g><rect x="${PLATE.x}" y="${PLATE.y}" width="${PLATE.size}" height="${PLATE.size}" rx="${PLATE.rx}" ` +
  `fill="${PLATE_FILL}" stroke="${PLATE_OUTLINE}" stroke-width="1.5"/>${hourglassGlyph()}</g>`;

/** Options for the deprecation badge. */
export type DeprecationBadgeOptions = CornerBadgeOptions;

/**
 * The overlay for a canvas: the badge, scaled by the canvas's shorter side
 * (times `badgeScale` when given), or at the total `scale` when that is given,
 * and anchored at its top-right corner
 * (respecting a non-zero viewBox origin). Draws whatever the image shows; the
 * "A"-badge yield is the builder's ({@link deprecationOverlay}).
 */
export function deprecationOverlaySvg(box: SvgViewBox, options?: DeprecationBadgeOptions): string {
  return placeCornerBadge(box, DEPRECATION_BADGE, "top-right", options);
}

/**
 * The deprecation badge as an {@link OverlayBuilder} for `applyOverlays`. It
 * draws nothing over an image that carries {@link AUTO_BADGE_ATTRIBUTE}, since
 * the "A" automatic-mode badge owns that corner. Only a real attribute of an
 * element counts ({@link hasAutoBadge}): the same words in text content (a
 * user's title), in a comment, in a CDATA section or inside another
 * attribute's quoted value never hide the badge.
 */
export function deprecationOverlay(options?: DeprecationBadgeOptions): OverlayBuilder {
  return (box, raw) => (hasAutoBadge(raw) ? undefined : deprecationOverlaySvg(box, options));
}

/** One attribute of a start tag: a name, optionally `=` and a quoted or bare value. */
const ATTRIBUTE = `\\s+[^\\s=/>"']+(?:\\s*=\\s*(?:"[^"]*"|'[^']*'|[^\\s"'>]+))?`;

/**
 * A start tag whose attributes, read one whole attribute at a time from the
 * element name, include {@link AUTO_BADGE_ATTRIBUTE}. Reading whole attributes
 * keeps the name from matching inside an earlier attribute's quoted value.
 */
const AUTO_BADGE_ON_A_TAG = new RegExp(`<[A-Za-z][^\\s/>]*(?:${ATTRIBUTE})*?\\s+${AUTO_BADGE_ATTRIBUTE}\\s*=`);

/** Whether an SVG's markup, comments and CDATA sections masked out, gives an element the "A"-badge marker. */
function hasAutoBadge(raw: string): boolean {
  return AUTO_BADGE_ON_A_TAG.test(maskCommentsAndCdata(raw));
}
