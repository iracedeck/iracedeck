/**
 * One-pass overlays over a finished key or dial image (issue #1813).
 *
 * `BaseAction`'s image funnel may draw more than one decoration over the same
 * image: the disconnected look (#1599) and the deprecation badge (#1813). Each
 * is an {@link OverlayBuilder}; {@link applyOverlays} decodes the image once,
 * reads the root canvas once, inserts every overlay a builder returns, in the
 * order given, just before the root's closing tag, and encodes once. Keeping the
 * decode, the canvas read and the insert here, and only here, is what stops the
 * decorations drifting apart on data URIs, nested `<svg>`s or canvases.
 *
 * Badges placed in a corner of the canvas share {@link placeCornerBadge}: each
 * is authored for the 144×144 key and scaled by the canvas's shorter side.
 */
import { parseSvgViewBox, type SvgViewBox } from "./icon-template.js";
import { dataUriToSvg, isDataUri, isRawSvg, svgToDataUri } from "./svg-utils.js";

/**
 * Builds one overlay for a canvas: SVG markup in the canvas's user units, to be
 * drawn over the image, or `undefined` (or `""`) to draw nothing. `raw` is the
 * whole decoded image, so a builder can decline from what the image already
 * shows (the deprecation badge yields to an "A" badge).
 */
export type OverlayBuilder = (box: SvgViewBox, raw: string) => string | undefined;

/** The reference canvas side the corner badges are authored for. */
export const BADGE_CANVAS = 144;

/**
 * Draw every overlay the builders return over an image, in one pass.
 *
 * Accepts a raw SVG or an SVG data URI and returns the same form (a data URI
 * comes back base64-encoded). The overlays are inserted, in the builders'
 * order, just before the root's closing tag — the last `</svg>`, written with
 * or without whitespace before its `>` — so nested `<svg>` elements are left
 * alone. The canvas is the root `viewBox`, or its
 * `width` / `height` when it has none. Anything that cannot be placed — a PNG
 * data URI, a malformed data URI, a non-SVG string, an SVG with neither a
 * viewBox nor a usable size — is returned unchanged, as is an image no builder
 * draws anything over. A builder that throws is not caught: builders are pure,
 * and the caller decides which decorations apply before it builds the list.
 */
export function applyOverlays(svg: string, builders: readonly OverlayBuilder[]): string {
  if (builders.length === 0) return svg;

  if (isDataUri(svg)) {
    if (!/^data:image\/svg\+xml[;,]/i.test(svg)) return svg;

    let raw: string;

    try {
      raw = dataUriToSvg(svg);
    } catch {
      return svg;
    }

    const decorated = overlayRawSvg(raw, builders);

    return decorated === undefined ? svg : svgToDataUri(decorated);
  }

  if (!isRawSvg(svg)) return svg;

  return overlayRawSvg(svg, builders) ?? svg;
}

/** Insert the overlays into a raw SVG, or `undefined` when nothing can or need be placed. */
function overlayRawSvg(svg: string, builders: readonly OverlayBuilder[]): string | undefined {
  // Find the root tags in markup only: a `<svg` or `</svg>` written inside a
  // comment or a CDATA section is text, and an overlay inserted there would
  // never be drawn.
  const markup = maskCommentsAndCdata(svg);
  // The tag ends at the first `>` outside a quoted value: `aria-label="a > b"` is legal.
  const rootTag = markup.match(/<svg\b(?:[^>"']|"[^"]*"|'[^']*')*>/i)?.[0];

  if (!rootTag) return undefined;

  const box = rootCanvas(rootTag);
  const closeAt = rootCloseIndex(markup);

  if (!box || closeAt === -1) return undefined;

  let overlays = "";

  for (const build of builders) {
    overlays += build(box, svg) ?? "";
  }

  if (overlays === "") return undefined;

  return svg.slice(0, closeAt) + overlays + svg.slice(closeAt);
}

/**
 * The SVG with every comment and CDATA section blanked to spaces of the same
 * length, so an index found in it is the same index in the original, and a
 * tag found in it is the original's text. Exported for the package's own
 * modules (the deprecation badge's "A"-badge check), not from its index.
 */
export function maskCommentsAndCdata(svg: string): string {
  return svg.replace(/<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>/g, (section) => " ".repeat(section.length));
}

/**
 * Where the root's closing tag starts in masked markup: the last `</svg>`,
 * whitespace before its `>` allowed (`</svg >`, `</svg\n>`), or -1. Taking the
 * last one keeps a nested `<svg>`'s close from being mistaken for the root's.
 */
function rootCloseIndex(markup: string): number {
  let closeAt = -1;

  for (const match of markup.matchAll(/<\/svg\s*>/gi)) {
    closeAt = match.index;
  }

  return closeAt;
}

/** The root canvas: its viewBox, else its `width` and `height` in user units. */
function rootCanvas(rootTag: string): SvgViewBox | undefined {
  const viewBox = parseSvgViewBox(rootTag);

  if (viewBox) return viewBox;

  const width = lengthAttribute(rootTag, "width");
  const height = lengthAttribute(rootTag, "height");

  if (width === undefined || height === undefined) return undefined;

  return { x: 0, y: 0, width, height };
}

/**
 * A positive length attribute of the root tag in user units (bare or `px`); a
 * percentage or other unit is not usable. Only a real attribute counts: the
 * same words inside another attribute's quoted value are not one.
 */
function lengthAttribute(tag: string, name: string): number | undefined {
  const raw = quotedAttributes(tag).get(name.toLowerCase());

  if (raw === undefined) return undefined;

  const match = raw.match(/^\s*([0-9]*\.?[0-9]+)\s*(?:px)?\s*$/i);

  if (!match) return undefined;

  const value = Number(match[1]);

  return Number.isFinite(value) && value > 0 ? value : undefined;
}

/**
 * The root tag's quoted attributes, name (lower-cased) to value, the first of
 * a repeated name winning. Each attribute is read whole — its name, `=` and
 * its value — and a stray quoted string is skipped whole, so nothing inside a
 * quoted value is ever read as an attribute. An unquoted value is consumed but
 * not recorded, as a length was only ever read from a quoted one.
 */
function quotedAttributes(rootTag: string): Map<string, string> {
  const attributes = new Map<string, string>();
  const body = rootTag.replace(/^<svg\b/i, "");
  const token = /([^\s=/>"'<]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|[^\s"'>]+)|"[^"]*"|'[^']*'/g;

  for (const [, name, double, single] of body.matchAll(token)) {
    const value = double ?? single;

    if (name === undefined || value === undefined) continue;

    const key = name.toLowerCase();

    if (!attributes.has(key)) attributes.set(key, value);
  }

  return attributes;
}

/**
 * Options every corner badge takes: at most one of two ways to size it.
 *
 * - `badgeScale` multiplies the badge's size AFTER it is fitted to the canvas
 *   (the canvas's shorter side / 144), for a canvas whose own furniture needs a
 *   smaller or larger badge than the fit.
 * - `scale` is the badge's TOTAL scale relative to the 144 canvas it is
 *   authored for, used INSTEAD of the fit: `0.694` draws the 40 px plate
 *   27.76 px wide on any canvas. A dial screen passes this, from deck-core's
 *   per-canvas `CORNER_BADGE_SCALE`, so a measured size lands exactly.
 *
 * The type refuses both at once. Should a caller get both past it (through an
 * `any`), `scale` wins and `badgeScale` is ignored, since a total states the
 * final size. Absent both, the badge takes the canvas's shorter side / 144.
 */
export type CornerBadgeOptions =
  | {
      /** Multiplies the canvas fit (shorter side / 144). */
      readonly badgeScale?: number;
      readonly scale?: never;
    }
  | {
      /** The total scale relative to the 144 authoring canvas, used instead of the fit. */
      readonly scale?: number;
      readonly badgeScale?: never;
    };

/**
 * Place a badge authored for the 144×144 canvas in one top corner of a canvas:
 * scaled by the canvas's shorter side / 144 (times `badgeScale` when given), or
 * by `scale` alone when that is given, and anchored at the canvas's top-left or
 * top-right corner, so the badge keeps its authored inset from that corner, in
 * proportion. A non-zero viewBox origin is respected. On the 144 canvas at
 * origin 0, 0 at a total scale of 1 the badge is returned bare.
 */
export function placeCornerBadge(
  box: SvgViewBox,
  badge: string,
  corner: "top-left" | "top-right",
  options?: CornerBadgeOptions,
): string {
  const scale = badgeTotalScale(box, options);
  const x = corner === "top-left" ? box.x : box.x + box.width - BADGE_CANVAS * scale;
  const y = box.y;

  if (x === 0 && y === 0 && scale === 1) {
    return badge;
  }

  return `<g transform="translate(${round(x)}, ${round(y)}) scale(${round(scale)})">${badge}</g>`;
}

/** A badge's total scale on a canvas: `scale` when given, else the canvas fit times `badgeScale`. */
function badgeTotalScale(box: SvgViewBox, options: CornerBadgeOptions | undefined): number {
  if (options?.scale !== undefined) return options.scale;

  const fit = Math.min(box.width, box.height) / BADGE_CANVAS;

  return options?.badgeScale === undefined ? fit : fit * options.badgeScale;
}

/** Trim transform and coordinate values to a stable, compact precision. */
export function round(value: number): number {
  return Math.round(value * 10000) / 10000;
}
