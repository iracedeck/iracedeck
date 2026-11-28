/**
 * Deprecation badge (issue #1813).
 *
 * A key or dial whose action, or whose current mode, is being replaced shows a
 * small badge in the canvas's top-right corner, drawn over the finished image
 * (and over the disconnected look, in the opposite corner). Nothing else about
 * the key changes: it is not dimmed and it works as before.
 *
 * Placement mirrors the disconnected badge (#1599): a 40×40 rounded plate,
 * inset 8 from the top and the right of the 144×144 key (x 96–136, y 8–48),
 * scaled by the canvas's shorter side, with an optional `badgeScale` for a dial
 * screen. It keeps clear of the centre (the #612 ⚠), the top-left (the
 * disconnected badge) and the bottom title band.
 *
 * It yields to the "A" automatic-mode badge, which owns the same corner: the
 * builder draws nothing over an image that carries {@link AUTO_BADGE_ATTRIBUTE}.
 *
 * The look is not settled. {@link DEPRECATION_BADGE_LOOKS} holds the candidates
 * for the review page, each a plate colour kept apart from the disconnected red
 * (`#c0392b`), the ⚠ yellow (`#f39c12`) and the "A" amber (`#f7d94c` /
 * `#d9980f`), with a white glyph; once one is chosen, the others go and the
 * look stops being a parameter.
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
import { type CornerBadgeOptions, type OverlayBuilder, placeCornerBadge } from "./overlays.js";

/** Badge plate: a 40×40 rounded square inset 8 from the top-right corner of the 144 canvas. */
const PLATE = { x: 96, y: 8, size: 40, rx: 9 } as const;
/** Light outline so the plate keeps its edge over dark art (the disconnected badge's). */
const PLATE_OUTLINE = "#8a8a8a";
/** Glyph colour (the disconnected badge's). */
const GLYPH_LIGHT = "#f2f2f2";

/** The candidate looks, by id. */
export type DeprecationBadgeLookId = "swap" | "hourglass" | "exit";

/**
 * One candidate look: a plate colour and a white glyph drawn on it, in the
 * 144×144 key's coordinates inside the plate.
 *
 * @internal review-page export
 */
export interface DeprecationBadgeLook {
  readonly id: DeprecationBadgeLookId;
  /** What the review page calls it. */
  readonly label: string;
  /** The plate's fill. */
  readonly plate: string;
  /** The glyph's markup, drawn over the plate. */
  readonly glyph: string;
}

/** Two opposing horizontal arrows: "swap this for something else". */
function swapGlyph(): string {
  return [
    `<polygon points="104,20.25 120.5,20.25 120.5,16 129,22 120.5,28 120.5,23.75 104,23.75" fill="${GLYPH_LIGHT}"/>`,
    `<polygon points="128,32.25 111.5,32.25 111.5,28 103,34 111.5,40 111.5,35.75 128,35.75" fill="${GLYPH_LIGHT}"/>`,
  ].join("");
}

/** An hourglass, partly run through: "this is on its way out". The glass is cut out in the plate colour. */
function hourglassGlyph(plateFill: string): string {
  return [
    `<rect x="105" y="14" width="22" height="3.5" rx="1.2" fill="${GLYPH_LIGHT}"/>`,
    `<rect x="105" y="38.5" width="22" height="3.5" rx="1.2" fill="${GLYPH_LIGHT}"/>`,
    `<polygon points="107.5,17.5 124.5,17.5 117.6,28 124.5,38.5 107.5,38.5 114.4,28" fill="${GLYPH_LIGHT}"/>`,
    `<polygon points="110.3,19.5 121.7,19.5 116,27.1" fill="${plateFill}"/>`,
    `<polygon points="116,28.9 121.7,36.5 110.3,36.5" fill="${plateFill}"/>`,
    `<polygon points="112.8,22.6 119.2,22.6 116,26.4" fill="${GLYPH_LIGHT}"/>`,
    `<rect x="115.5" y="27" width="1" height="5.5" fill="${GLYPH_LIGHT}"/>`,
    `<polygon points="116,31.8 120.6,36.5 111.4,36.5" fill="${GLYPH_LIGHT}"/>`,
  ].join("");
}

/** An arrow leaving an open box: "move to something else". */
function exitGlyph(): string {
  return [
    `<rect x="103" y="15" width="13" height="3.5" rx="1" fill="${GLYPH_LIGHT}"/>`,
    `<rect x="103" y="15" width="3.5" height="26" rx="1" fill="${GLYPH_LIGHT}"/>`,
    `<rect x="103" y="37.5" width="13" height="3.5" rx="1" fill="${GLYPH_LIGHT}"/>`,
    `<polygon points="110,26.25 121,26.25 121,20.5 129.5,28 121,35.5 121,29.75 110,29.75" fill="${GLYPH_LIGHT}"/>`,
  ].join("");
}

const SWAP_PLATE = "#2a6f97";
const HOURGLASS_PLATE = "#5b4b8a";
const EXIT_PLATE = "#16756e";

/**
 * The candidate looks, for the review page; the first is the default.
 *
 * @internal review-page export
 */
export const DEPRECATION_BADGE_LOOKS: readonly DeprecationBadgeLook[] = [
  { id: "swap", label: "Swap arrows, blue", plate: SWAP_PLATE, glyph: swapGlyph() },
  { id: "hourglass", label: "Hourglass, slate purple", plate: HOURGLASS_PLATE, glyph: hourglassGlyph(HOURGLASS_PLATE) },
  { id: "exit", label: "Arrow leaving a box, teal", plate: EXIT_PLATE, glyph: exitGlyph() },
];

const DEFAULT_LOOK: DeprecationBadgeLook = DEPRECATION_BADGE_LOOKS[0];

/** A look's badge: the plate and the glyph, a standalone snippet for the 144×144 canvas (no wrapping `<svg>`). */
function badgeFor(look: DeprecationBadgeLook): string {
  const plate =
    `<rect x="${PLATE.x}" y="${PLATE.y}" width="${PLATE.size}" height="${PLATE.size}" rx="${PLATE.rx}" ` +
    `fill="${look.plate}" stroke="${PLATE_OUTLINE}" stroke-width="1.5"/>`;

  return `<g>${plate}${look.glyph}</g>`;
}

/** The badge in the default look, a standalone snippet for the 144×144 canvas. */
export const DEPRECATION_BADGE: string = badgeFor(DEFAULT_LOOK);

/** Options for the deprecation badge. */
export interface DeprecationBadgeOptions extends CornerBadgeOptions {
  /**
   * A candidate look from {@link DEPRECATION_BADGE_LOOKS}; the default look when absent.
   *
   * @internal review-page option
   */
  readonly look?: DeprecationBadgeLook;
}

/**
 * The overlay for a canvas: the badge, scaled by the canvas's shorter side
 * (times `badgeScale` when given) and anchored at its top-right corner
 * (respecting a non-zero viewBox origin). Draws whatever the image shows; the
 * "A"-badge yield is the builder's ({@link deprecationOverlay}).
 */
export function deprecationOverlaySvg(box: SvgViewBox, options?: DeprecationBadgeOptions): string {
  const badge = options?.look === undefined ? DEPRECATION_BADGE : badgeFor(options.look);

  return placeCornerBadge(box, badge, "top-right", options);
}

/**
 * The deprecation badge as an {@link OverlayBuilder} for `applyOverlays`. It
 * draws nothing over an image that carries {@link AUTO_BADGE_ATTRIBUTE}, since
 * the "A" automatic-mode badge owns that corner. Only the attribute on an
 * element's tag counts: the same words in text content (a user's title) sit
 * after a tag's `>`, so they never match and never hide the badge.
 */
export function deprecationOverlay(options?: DeprecationBadgeOptions): OverlayBuilder {
  return (box, raw) => (AUTO_BADGE_ON_A_TAG.test(raw) ? undefined : deprecationOverlaySvg(box, options));
}

/** {@link AUTO_BADGE_ATTRIBUTE} written as an attribute inside an element's start tag. */
const AUTO_BADGE_ON_A_TAG = new RegExp(`<[^>]*\\s${AUTO_BADGE_ATTRIBUTE}\\s*=`);
