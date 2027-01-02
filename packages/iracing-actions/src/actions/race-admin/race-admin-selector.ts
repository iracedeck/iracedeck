/**
 * Race Admin — Car Selector helpers (issue #732)
 *
 * The `select-car` Race Admin mode turns a Stream Deck key into a "placeholder"
 * car button: it shows the car occupying its slot and on press stores that
 * car's `CarIdx` as the shared admin target (read back by the `selected-car`
 * driver target). These are the pure, side-effect-free pieces (slot math,
 * slot→car resolution, icon rendering) so they can be unit-tested without
 * the action lifecycle.
 *
 * Slot assignment (issue #754): a key's slot is its row-major ORDINAL among
 * the select-car keys visible on the same device + page — any number of keys,
 * placed anywhere, no reserved cells — offset by the learned key counts of all
 * earlier pages (`pageStartSlot`), which `selector-slots.ts` keeps. The field is
 * the neutral state's `session.entries`: by car number, without the pace car
 * and spectators. See
 * `.claude/rules/profiles-and-devices.md`.
 */
import {
  escapeXml,
  generateBorderParts,
  generateTitleText,
  getGlobalBorderSettings,
  getGlobalTitleSettings,
  renderIconTemplate,
  resolveBorderSettings,
  resolveIconColors,
  resolveTitleSettings,
  svgToDataUri,
} from "@iracedeck/deck-core";
import { getGlobalColors } from "@iracedeck/settings";
import type { SessionEntry } from "@iracedeck/sim-contract";

import selectorTemplate from "../../../icons/race-admin-car-selector.svg";

/**
 * Internal passthrough global-settings key holding the currently selected admin
 * target as a `{ carIdx, carNumber }` record (renamed from
 * `_raceAdminSelectedCar` in #790 — the selector is now a generic pick-a-car
 * surface). Follows the `_`-prefixed convention for shared internal state
 * (like `_warnings` / `_lastSeenVersion`) — no schema field. The car number is
 * stored alongside the CarIdx as a staleness guard: CarIdx assignments are
 * session-scoped while global settings persist across sessions, so a reader
 * must treat the selection as void when the CarIdx no longer resolves to the
 * stored number (see `resolveSelectedCar`). Focus-intent presses never write
 * it — only the admin (no-intent) press does.
 */
export const SELECTED_CAR_KEY = "_selectedCar" as const;

/**
 * Pre-#790 name of {@link SELECTED_CAR_KEY}. Read as a fallback (never
 * written) so an in-flight selection survives a mid-session plugin upgrade.
 */
export const LEGACY_SELECTED_CAR_KEY = "_raceAdminSelectedCar" as const;

/**
 * The profile a select-car press switches to when none is configured, as a
 * DISPLAY name — resolved to the pressing device's manifest name (device
 * suffix appended) at press time (#753).
 */
export const DEFAULT_SELECTOR_TARGET_PROFILE = "iRaceDeck Race Admin Per Car" as const;

/** The shared admin target persisted under `SELECTED_CAR_KEY`. `carIdx` holds the state's `id` of the car. */
export interface SelectedCar {
  carIdx: number;
  carNumber: string;
}

/** What the selector key renders: the car number plus an optional driver name. */
export interface SelectorDisplayCar {
  carNumber: string;
  lastName?: string | null;
}

/**
 * Parse the raw `SELECTED_CAR_KEY` global-settings value. Returns `null` for
 * anything that isn't a well-formed `{ carIdx, carNumber }` record.
 *
 * @internal Exported for testing
 */
export function parseSelectedCar(raw: unknown): SelectedCar | null {
  if (typeof raw !== "object" || raw === null) return null;

  const { carIdx, carNumber } = raw as Record<string, unknown>;

  if (typeof carIdx !== "number" || carIdx < 0 || typeof carNumber !== "string" || !carNumber) return null;

  return { carIdx, carNumber };
}

/** Grid position of a visible select-car key. */
export interface SelectorKeyPosition {
  column: number;
  row: number;
}

/**
 * Parse the `selectorPage` textfield value (0-based). Anything non-numeric,
 * non-finite, or negative is page `0`.
 *
 * @internal Exported for testing
 */
export function parseSelectorPage(raw: string | undefined): number {
  const n = Number(raw);

  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/**
 * Row-major ordinal (0-based) of `self` among the select-car keys visible on
 * the same device + page. Any number of keys, placed anywhere, works: cars fill
 * the placed keys left→right, top→bottom, with no reserved cells (issue #754).
 * `keys` may include `self`; only keys strictly before it count.
 *
 * @internal Exported for testing
 */
export function selectorOrdinal(self: SelectorKeyPosition, keys: readonly SelectorKeyPosition[]): number {
  return keys.filter((k) => k.row < self.row || (k.row === self.row && k.column < self.column)).length;
}

/**
 * First field slot of `page`, from the learned per-page key counts: the sum of
 * the counts of all earlier pages. Page 0 always starts at 0. Returns `null`
 * when any earlier page's count is unknown (that page hasn't been visited this
 * run) — the caller renders blank rather than guessing (issue #754).
 *
 * @internal Exported for testing
 */
export function pageStartSlot(page: number, pageCounts: ReadonlyMap<number, number>): number | null {
  let start = 0;

  for (let p = 0; p < page; p++) {
    const count = pageCounts.get(p);

    if (count === undefined || count <= 0) return null;

    start += count;
  }

  return start;
}

/**
 * The car in a given slot of the field, or `null` when there are fewer cars
 * than slots or the slot is not known.
 *
 * @internal Exported for testing
 */
export function resolveSlotCar(
  entries: readonly SessionEntry[] | null | undefined,
  slot: number | null,
): SessionEntry | null {
  return slot === null ? null : (entries?.[slot] ?? null);
}

/**
 * Resolve the shared admin target against the CURRENT session: returns the
 * stored car number only while the stored CarIdx still maps to it. A CarIdx is
 * session-scoped but the selection persists in global settings, so after a
 * session change the same index can belong to a different driver — the number
 * mismatch detects that and voids the selection (`null`).
 *
 * @internal Exported for testing
 */
export function resolveSelectedCar(
  raw: unknown,
  entries: readonly Pick<SessionEntry, "id" | "number">[] | null | undefined,
): string | null {
  const selected = parseSelectedCar(raw);

  if (!selected) return null;

  const entry = entries?.find(({ id }) => id === selected.carIdx);

  return entry?.number === selected.carNumber ? selected.carNumber : null;
}

/** Settings subset the selector icon needs (derived to avoid a cycle with the action). */
type SelectorRenderSettings = {
  colorOverrides?: Parameters<typeof resolveIconColors>[2];
  titleOverrides?: Parameters<typeof resolveTitleSettings>[2];
  borderOverrides?: Parameters<typeof resolveBorderSettings>[2];
};

/**
 * Fixed number font size, chosen so a 3-digit number ("888") fits the 144px
 * key with margins. Deliberately NOT scaled per digit count — every key on the
 * selector grid renders its number at the same size.
 */
const NUMBER_FONT_SIZE = 70;

/**
 * Big centered car number at a fixed size, with the driver's last name below.
 * The name shrinks to fit long names (uppercase Arial bold ≈ 0.68em per char
 * into ~130px of usable width) but never below a readable floor.
 */
function carDisplayContent(car: SelectorDisplayCar, textColor: string): string {
  const numberText = `<text x="72" y="78" text-anchor="middle" fill="${textColor}" font-family="Arial, sans-serif" font-size="${NUMBER_FONT_SIZE}" font-weight="bold">${escapeXml(car.carNumber)}</text>`;

  const name = car.lastName?.trim().toUpperCase() ?? "";

  if (!name) return numberText;

  const nameFontSize = Math.max(11, Math.min(22, Math.floor(130 / (0.68 * name.length))));
  const nameText = `<text x="72" y="121" text-anchor="middle" fill="${textColor}" font-family="Arial, sans-serif" font-size="${nameFontSize}" font-weight="bold">${escapeXml(name)}</text>`;

  return `${numberText}\n    ${nameText}`;
}

/**
 * Render the selector key icon: a pure-black button with a big fixed-size car
 * number and the driver's last name below (white-on-black by default,
 * themeable via the standard color / border / title overrides). An empty slot
 * renders as a blank black key.
 *
 * @internal Exported for testing
 */
export function generateSelectorSvg(
  car: SelectorDisplayCar | null,
  settings: SelectorRenderSettings,
  highlighted = false,
): string {
  const colors = resolveIconColors(selectorTemplate, getGlobalColors(), settings.colorOverrides);
  const textColor = colors.textColor;

  // Focused-car highlight (#790): while a focus intent is active, the key
  // whose car the camera is on renders a green ring — the grid doubles as a
  // "who am I watching" display. Drawn inside the number layer so themes and
  // the border pipeline are unaffected. Safe SVG Tiny 1.2 features only.
  const highlightContent =
    highlighted && car
      ? `<rect x="6" y="6" width="132" height="132" rx="20" fill="none" stroke="#2ecc71" stroke-width="8"/>\n    `
      : "";

  const numberContent = highlightContent + (car ? carDisplayContent(car, textColor) : "");

  const resolvedTitle = resolveTitleSettings(selectorTemplate, getGlobalTitleSettings(), settings.titleOverrides, "");
  const titleContent =
    resolvedTitle.showTitle && resolvedTitle.titleText
      ? generateTitleText({
          text: resolvedTitle.titleText,
          fontSize: resolvedTitle.fontSize,
          bold: resolvedTitle.bold,
          position: resolvedTitle.position,
          customPosition: resolvedTitle.customPosition,
          fill: textColor,
        })
      : "";

  const border = resolveBorderSettings(selectorTemplate, getGlobalBorderSettings(), settings.borderOverrides);
  const borderSvg = generateBorderParts(border);

  const svg = renderIconTemplate(selectorTemplate, {
    ...colors,
    titleContent,
    borderDefs: borderSvg.defs,
    borderContent: borderSvg.rects,
    numberContent,
  });

  return svgToDataUri(svg);
}
