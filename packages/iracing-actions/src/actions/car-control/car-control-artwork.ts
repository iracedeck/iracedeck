/** The artwork Car Control draws itself, whose colours follow what the car does. */
import { borderColorForState, type ToggleState } from "../../icons/status-bar.js";

const WHITE = "#ffffff";

/**
 * The ring of the pit limiter's speed circle per state (#1685): the icon set's
 * own colours, not one the user can choose.
 */
const PIT_LIMITER_RING_COLORS: Record<ToggleState, string> = {
  on: "#3498db",
  off: "#e74c3c",
  na: "#888888",
};

/** The Starter badge's own reds. Not status colours. */
const STARTER_BADGE_OUTER = "#e74c3c";
const STARTER_BADGE_INNER = "#c0392b";

/**
 * @internal Exported for testing
 *
 * Pit limiter speed-number graphic — the pit-speed-limit number inside a circle (issue
 * #638). The circle's ring takes its colour from the limiter's tri-state (issue #1685): blue
 * when on, red when off, grey when the car has no limiter. The status bar (green ON / red
 * OFF / grey N/A) and the border colour carry the state too, mirroring the other tri-state
 * buttons (Fast Repair, Windshield Tear-off, Auto-Fuel); the circle keeps the button
 * recognizable and keeps showing the track's pit-speed limit, which stays meaningful even on
 * cars without a limiter.
 *
 * The title ("PIT LIMITER") is hidden by default, so the circle grows to fill the space
 * above the status bar. When the user turns the title on, pass `compact` to shrink the
 * circle and drop it below the top title.
 */
export function pitLimiterSpeedGraphic(speed: number, state: ToggleState, compact = false): string {
  // Two presets, each editable as a unit: the compact circle leaves room for the title at the
  // top; the large circle (title hidden, the default) fills the space above the status bar.
  // `textY` sits the number a few px below the circle centre so it reads optically centred.
  const { cy, r, fontSize, textY } = compact
    ? { cy: 66, r: 24, fontSize: 22, textY: 74 }
    : { cy: 53, r: 33, fontSize: 30, textY: 64 };

  return `
    <circle cx="72" cy="${cy}" r="${r}" fill="${WHITE}" stroke="${PIT_LIMITER_RING_COLORS[state]}" stroke-width="6"/>
    <text x="72" y="${textY}" text-anchor="middle"
          fill="#2a3a2a" font-family="Arial, sans-serif" font-size="${fontSize}" font-weight="bold">${speed}</text>`;
}

/**
 * Power-symbol artwork for the Ignition key, carried over from the static icon and
 * sized to whatever band is left for it: y 32..96 under the one-line title (whose
 * baseline sits at 26), or y 8..96 when the title is hidden. The status bar always
 * starts at 100.
 *
 * The glyph takes the STATE colour rather than the icon's `graphic1Color`, so the state
 * is legible from the artwork and not only from the frame around it. That deliberately
 * overrides the user's graphic colour for this key, on the same principle as the
 * state-driven border and the Enter/Exit/Tow state backgrounds.
 *
 * Lives here rather than baked into the chrome template so generateToggleStateSvg can
 * dim it along with the bar under the binding-missing warning (the DRS pattern).
 *
 * @internal Exported for testing
 */
export function ignitionArtwork(state: ToggleState, showTitle: boolean): string {
  const color = borderColorForState(state);
  // Two measured geometries, exactly as the Starter badge has two. The symbol fits the
  // band under a one-line title when there is one, and grows into the whole area above
  // the status bar when there is not — otherwise hiding the title leaves the glyph
  // stranded at its small size under an empty strip.
  const g = showTitle
    ? { left: 58.2, right: 85.8, endY: 46.6, r: 25, top: 35, bottom: 62.7, stroke: 9 }
    : { left: 54, right: 90, endY: 30.2, r: 33, top: 15.2, bottom: 51.2, stroke: 12 };

  return `
    <path d="M${g.left},${g.endY} A${g.r},${g.r},0,1,0,${g.right},${g.endY}" fill="none" stroke="${color}" stroke-width="${g.stroke}" stroke-linecap="round"/>
    <line x1="72" y1="${g.top}" x2="72" y2="${g.bottom}" stroke="${color}" stroke-width="${g.stroke}" stroke-linecap="round"/>`;
}

/**
 * Start-button artwork for the Starter key — the shipped red badge, unchanged, DIMMED
 * whenever the engine is not confirmed running. Dimming rather than recolouring keeps
 * the button recognisable as the physical start button it depicts, and leaves the red
 * of the badge meaning "this is the starter" rather than competing with the red of the
 * OFF state.
 *
 * `na` dims exactly like `off`: with no live telemetry we cannot claim the engine is
 * running, and the grey bar and border already carry the difference.
 *
 * The key shows no title by default — the badge already reads START — so the artwork
 * fills the whole area above the status bar. If a user opts a title back in through
 * Title Overrides it shrinks to leave room, which is the pit-limiter pattern.
 *
 * `lit` decides the badge strength separately from the state, so a flash frame can draw
 * the full-strength badge over an OFF status bar (issue #1438). It defaults to the state,
 * so the two-argument form draws exactly what it always has.
 *
 * @internal Exported for testing
 */
export function starterArtwork(state: ToggleState, showTitle: boolean, lit = state === "on"): string {
  const dim = lit ? "" : ' opacity="0.45"';
  const cy = showTitle ? 62 : 53;
  const r = showTitle ? 32 : 39;
  const inner = Math.round(r * 0.8);
  const fontSize = Math.round(r * 0.46);
  // resvg ignores dominant-baseline, so the baseline is offset explicitly.
  const baseline = cy + Math.round(fontSize * 0.36);

  return `
    <g${dim}>
      <circle cx="72" cy="${cy}" r="${r}" fill="${STARTER_BADGE_OUTER}"/>
      <circle cx="72" cy="${cy}" r="${inner}" fill="${STARTER_BADGE_INNER}"/>
      <text x="72" y="${baseline}" text-anchor="middle"
            fill="${WHITE}" font-family="Arial, sans-serif" font-size="${fontSize}" font-weight="bold">START</text>
    </g>`;
}
