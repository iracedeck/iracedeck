/**
 * The dial's own screen (issue #1013).
 *
 * A description of HARDWARE, not of a host: the Stream Deck+ touch-strip slot
 * an encoder action owns, and the LCD segment above a Stream Dock knob. It
 * lives here beside the other device profiles so a second action package gets
 * the same profiles, and it knows nothing about any sim or any host protocol —
 * the adapters decide which profile a context has, and renderers branch on
 * `id`, never on the platform.
 */

/** Which device class a dial drawing is for. */
export type DialCanvasId = "sd-plus-strip" | "stream-dock-knob";

export interface DialCanvasProfile {
  /** Which device class the drawing is for; renderers branch on this, never on the platform. */
  readonly id: DialCanvasId;
  /** Canvas width in px — the drawing's own `viewBox` width. */
  readonly width: number;
  /** Canvas height in px — the drawing's own `viewBox` height. */
  readonly height: number;
}

/** One encoder's slot of the Stream Deck+ 800×100 touch strip. */
export const SD_PLUS_STRIP_CANVAS: DialCanvasProfile = Object.freeze({ id: "sd-plus-strip", width: 200, height: 100 });

/**
 * The LCD segment above a Stream Dock knob (measured on an N4-class device;
 * one profile for every knob — a knob without a screen ignores the image).
 */
export const STREAM_DOCK_KNOB_CANVAS: DialCanvasProfile = Object.freeze({
  id: "stream-dock-knob",
  width: 176,
  height: 112,
});

/**
 * Whether a dial on this hardware has a name card: a static image separate
 * from its live screen, sent with `setImage` (#1670).
 *
 * - `sd-plus-strip`: `true`. On a Stream Deck+ dial, `setImage` sets the
 *   Stream Deck app's dial tile, a separate image from the strip canvas that
 *   `setDialCanvas` draws, so the action's name card belongs there.
 * - `stream-dock-knob`: `false`. On a Stream Dock knob, `setImage` IS the live
 *   screen: a card sent there would flash before, or land after, the first
 *   live frame.
 *
 * The record is exhaustive over {@link DialCanvasId}, so a new profile does not
 * compile until it says whether it has a name card. `BaseAction.setDialNameCard`
 * is its reader; nothing compares a profile id to a literal for this.
 */
export const DIAL_NAME_CARD: Readonly<Record<DialCanvasId, boolean>> = Object.freeze({
  "sd-plus-strip": true,
  "stream-dock-knob": false,
});

/**
 * The size of a corner badge on a dial screen (#1813, #1671): the badge's
 * TOTAL scale relative to the 144×144 key it is authored for, passed to
 * icon-composer as `{ scale }`, never multiplied by the canvas's own fit. At a
 * total `s` the 40 px plate is `40·s` px, inset `8·s` from the top and the side.
 *
 * Each value must keep the plate clear of the dial furniture (`renderDialBox`'s
 * label, value, side marks and centred ⚠, and Camera Controls' title and
 * neighbours); the iracing-actions geometry test
 * `shared/dial-corner-badge-geometry.test.ts` holds it to that:
 *
 * - `sd-plus-strip` (200×100): 0.694, the plate at x 166.7–194.4, y 5.6–33.3.
 * - `stream-dock-knob` (176×112): 0.58, the plate at x 148.2–171.4, y 4.6–27.8;
 *   the knob's side mark sits nearer its corner, so its badge is smaller.
 *
 * Both are the largest that fits, approved by Niklas on the #1813 dial review
 * page (2026-11-29). #1813's deprecation badge (top-right) reads them today;
 * #1671's disconnected badge (top-left, mirrored) will.
 *
 * The record is exhaustive over {@link DialCanvasId}, so a new profile does not
 * compile until it has a badge size. `BaseAction.setDialImage` is its reader.
 */
export const CORNER_BADGE_SCALE: Readonly<Record<DialCanvasId, number>> = Object.freeze({
  "sd-plus-strip": 0.694,
  "stream-dock-knob": 0.58,
});

/**
 * The layout item key every Elgato dial layout under `layouts/` uses for its
 * single full-canvas pixmap; the Elgato adapter's `setDialCanvas` pushes under it.
 */
export const DIAL_CANVAS_KEY = "box";
