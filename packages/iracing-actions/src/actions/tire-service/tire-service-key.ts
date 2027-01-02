/**
 * What a Tire Service key shows of the next stop, and how it is drawn (#714).
 */
import {
  applyGraphicTransform,
  assembleIcon,
  computeGraphicArea,
  extractGraphicContent,
  generateBorderParts,
  generateIconText,
  generateTitleText,
  getGlobalBorderSettings,
  getGlobalGraphicSettings,
  getGlobalTitleSettings,
  ICON_BASE_TEMPLATE,
  type KeyLook,
  renderIconTemplate,
  resolveBorderSettings,
  resolveGraphicSettings,
  resolveIconColors,
  resolveTitleSettings,
  svgToDataUri,
} from "@iracedeck/deck-core";
import changeAllTiresIconSvg from "@iracedeck/icons/tire-service/change-all-tires.svg";
import clearTiresIconSvg from "@iracedeck/icons/tire-service/clear-tires.svg";
import toggleTiresCarSvg from "@iracedeck/icons/tire-service/toggle-tires.svg";
import { getGlobalColors } from "@iracedeck/settings";
import type { PitState, SimState, TireChangeGranularity } from "@iracedeck/sim-contract";

import tireServiceTemplate from "../../../icons/tire-service.svg";
import { coerceTireRequest, requestedTires, type TireSet } from "./tire-request.js";
import type { TireServiceSettings } from "./tire-service-settings.js";

const GRAY = "#888888";
const WHITE = "#ffffff";
const GREEN = "#2ecc71";
const YELLOW = "#f1c40f";
const RED = "#e74c3c";
const BLUE = "#3498db";

/** F1-style compound color mapping */
const COMPOUND_COLORS: Record<string, string> = {
  hard: WHITE,
  medium: YELLOW,
  soft: RED,
  intermediate: GREEN,
  wet: BLUE,
};

/** What a key shows. A mode that shows nothing of the next stop is not drawn again for it. */
export type TireServiceShown =
  | { readonly mode: "change-all-tires" | "clear-tires" }
  | { readonly mode: "change-compound"; readonly compound: string; readonly isChanging: boolean }
  | {
      readonly mode: "toggle-tires";
      readonly requested: TireSet;
      readonly granularity: TireChangeGranularity | null;
    };

/**
 * @internal Exported for testing
 *
 * The name a key shows for the tires the next stop puts on.
 * - No more than one kind for the car: its own name, uppercased
 * - Two with one "Wet": the other is "DRY", the wet is "WET"
 * - Otherwise its own name, and "Dry" for one the sim doesn't name
 */
export function compoundLabel({
  tireCompound,
  tireCompounds,
}: Pick<PitState, "tireCompound" | "tireCompounds">): string {
  const name = tireCompound ?? "Dry";
  const isWet = (compound: string): boolean => compound.toLowerCase() === "wet";

  if (tireCompounds.length <= 1) return name.toUpperCase();

  if (tireCompounds.length === 2 && tireCompounds.some(isWet)) return isWet(name) ? "WET" : "DRY";

  return name;
}

const NO_COMPOUND = { tireCompound: null, tireCompounds: [] };

export function showTireServiceKey(ird: SimState | null, { mode }: TireServiceSettings): TireServiceShown {
  switch (mode) {
    case "change-all-tires":
    case "clear-tires":
      return { mode };
    case "change-compound":
      return {
        mode,
        compound: compoundLabel(ird?.pit ?? NO_COMPOUND),
        isChanging: !!ird && ird.car.tireCompound !== ird.pit.tireCompound,
      };
    case "toggle-tires":
      return { mode, requested: requestedTires(ird?.pit), granularity: ird?.pit.tireChangeGranularity ?? null };
  }
}

/**
 * @internal Exported for testing
 *
 * Get F1-style color for a compound type. Case-insensitive. Falls back to gray.
 */
export function getCompoundColor(compoundType: string): string {
  return COMPOUND_COLORS[compoundType.toLowerCase()] ?? GRAY;
}

/**
 * @internal Exported for testing
 *
 * First character of a compound display name, uppercased (SOFT→S, DRY→D, WET→W).
 * Used as the letter inside the compound badge ring.
 */
export function compoundInitial(name: string): string {
  return name.trim().charAt(0).toUpperCase() || "?";
}

/**
 * @internal Exported for testing
 *
 * F1-style compound badge: a bold ring in the compound colour with the
 * compound initial centred inside. The colour carries the meaning (soft red,
 * medium yellow, hard white, inter green, wet blue, everything else — incl.
 * dry — gray). The letter is placed by baseline maths (`54 + 0.36·fontSize`)
 * rather than `dominant-baseline`, which the Stream Deck / Mirabox Qt renderer
 * ignores.
 */
export function generateTireIcon(compoundType: string): string {
  const color = getCompoundColor(compoundType);
  const initial = compoundInitial(compoundType);
  const letterY = 54 + Math.round(0.36 * 40);

  return `
    <circle cx="72" cy="54" r="33" fill="none" stroke="${color}" stroke-width="9"/>
    <text x="72" y="${letterY}" text-anchor="middle" fill="${color}" font-family="Arial, sans-serif" font-size="40" font-weight="bold">${initial}</text>`;
}

/**
 * Get tire fill color based on settings and current state.
 * Black: not configured (nothing happens on press).
 * Red: configured and currently OFF (will turn ON on press).
 * Green: configured and currently ON (will turn OFF on press).
 */
function getTireColor(isConfigured: boolean, isCurrentlyOn: boolean): string {
  if (!isConfigured) return "#000000ff";

  if (isCurrentlyOn) return "#44FF44";

  return "#FF4444";
}

/**
 * Combined bounds covering both the car body in toggle-tires.svg and the four
 * dynamic tire rects this action overlays at runtime. The car SVG keeps its
 * 144x144 viewBox (the trimmed-viewBox migration skipped it) because the
 * tire rects are positioned in the same 144x144 space.
 */
const TOGGLE_TIRES_BOUNDS = { x: 35, y: 1, width: 74, height: 138 };

/**
 * @internal Exported for testing
 *
 * Generates dynamic tire indicator SVG rectangles for the toggle-tires action.
 * Uses native 144x144 coordinates matching the pre-rotated car body graphic.
 * "Configured" is the requested set expanded to the car's tire-change
 * granularity (#954), so the key never promises a change the car cannot make;
 * "on" stays the what the sim says.
 */
export function generateToggleTiresIconContent(
  settings: Pick<TireServiceSettings, "tires">,
  currentState: TireSet,
  granularity: TireChangeGranularity | null = null,
): string {
  const configured = coerceTireRequest(settings.tires, granularity);
  const lfColor = getTireColor(configured.includes("lf"), currentState.lf);
  const rfColor = getTireColor(configured.includes("rf"), currentState.rf);
  const lrColor = getTireColor(configured.includes("lr"), currentState.lr);
  const rrColor = getTireColor(configured.includes("rr"), currentState.rr);

  return [
    `<rect x="40.57" y="30.94" width="14.88" height="18.13" rx="2" fill="${lfColor}" stroke="${GRAY}" stroke-width="1"/>`,
    `<rect x="88.56" y="30.94" width="14.88" height="18.13" rx="2" fill="${rfColor}" stroke="${GRAY}" stroke-width="1"/>`,
    `<rect x="35.89" y="98.07" width="15.79" height="21.48" rx="2" fill="${lrColor}" stroke="${GRAY}" stroke-width="1"/>`,
    `<rect x="92.33" y="98.07" width="15.79" height="21.48" rx="2" fill="${rrColor}" stroke="${GRAY}" stroke-width="1"/>`,
  ].join("\n    ");
}

/** Icon and default title of the modes whose key always looks the same. */
const STATIC_KEYS = {
  "change-all-tires": { graphicSvg: changeAllTiresIconSvg, title: "ALL TIRES\nCHANGE" },
  "clear-tires": { graphicSvg: clearTiresIconSvg, title: "TIRES\nCLEAR" },
} as const;

function drawStaticKey(mode: keyof typeof STATIC_KEYS, look: KeyLook): string {
  const { graphicSvg, title } = STATIC_KEYS[mode];

  return assembleIcon({
    graphicSvg,
    colors: resolveIconColors(graphicSvg, getGlobalColors(), look.colorOverrides),
    title: resolveTitleSettings(graphicSvg, getGlobalTitleSettings(), look.titleOverrides, title),
    border: resolveBorderSettings(graphicSvg, getGlobalBorderSettings(), look.borderOverrides),
    graphic: resolveGraphicSettings(getGlobalGraphicSettings(), look.graphicOverrides),
  });
}

function drawCompoundKey(compound: string, isChanging: boolean, look: KeyLook): string {
  let iconContent: string;
  let textElement: string;
  const compoundColor = getCompoundColor(compound);
  const badge = generateTireIcon(compound);

  if (isChanging) {
    // Something WILL change on the next stop: vivid badge, name in the compound colour.
    iconContent = badge;
    textElement = [
      generateIconText({ text: `CHANGE TO`, fontSize: 18, fill: "#bbbbbb", baseY: 112, centerX: 72 }),
      generateIconText({ text: compound, fontSize: 24, fill: compoundColor, baseY: 138, centerX: 72 }),
    ].join("\n");
  } else {
    // Keeping the same compound: settled, nothing pending — dim the badge and add a green ✓.
    iconContent = `<g opacity="0.55">${badge}</g>
    <circle cx="110" cy="24" r="14" fill="${GREEN}"/>
    <polyline points="103,24 108,30 118,17" fill="none" stroke="#1a1a1a" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>`;
    textElement = [
      generateIconText({ text: `STAYING ON`, fontSize: 18, fill: "#8a8a8a", baseY: 112, centerX: 72 }),
      generateIconText({ text: compound, fontSize: 24, fill: "#c9c9c9", baseY: 138, centerX: 72 }),
    ].join("\n");
  }

  const colors = resolveIconColors(tireServiceTemplate, getGlobalColors(), look.colorOverrides);
  const border = resolveBorderSettings(tireServiceTemplate, getGlobalBorderSettings(), look.borderOverrides);
  const borderSvg = generateBorderParts(border);

  const svg = renderIconTemplate(tireServiceTemplate, {
    iconContent,
    textElement,
    borderDefs: borderSvg.defs,
    borderContent: borderSvg.rects,
    ...colors,
  });

  return svgToDataUri(svg);
}

function drawToggleKey(
  settings: TireServiceSettings,
  requested: TireSet,
  granularity: TireChangeGranularity | null,
  look: KeyLook,
): string {
  const tireElements = generateToggleTiresIconContent(settings, requested, granularity);

  const colors = resolveIconColors(toggleTiresCarSvg, getGlobalColors(), look.colorOverrides);
  const title = resolveTitleSettings(toggleTiresCarSvg, getGlobalTitleSettings(), look.titleOverrides, "TIRES");
  const border = resolveBorderSettings(toggleTiresCarSvg, getGlobalBorderSettings(), look.borderOverrides);

  const rawCarGraphic = extractGraphicContent(toggleTiresCarSvg);
  const colorizedCar = title.showGraphics ? renderIconTemplate(rawCarGraphic, colors) : "";
  let graphicContent = title.showGraphics ? colorizedCar + "\n" + tireElements : "";

  const graphic = resolveGraphicSettings(getGlobalGraphicSettings(), look.graphicOverrides);

  if (graphicContent) {
    graphicContent = applyGraphicTransform(
      graphicContent,
      TOGGLE_TIRES_BOUNDS,
      computeGraphicArea(title),
      graphic.scale,
    );
  }

  const titleContent = title.showTitle
    ? generateTitleText({
        text: title.titleText,
        fontSize: title.fontSize,
        bold: title.bold,
        position: title.position,
        customPosition: title.customPosition,
        fill: colors.textColor ?? "#ffffff",
      })
    : "";

  const borderSvg = generateBorderParts(border);
  const borderContent = borderSvg.defs + borderSvg.rects;

  const svg = renderIconTemplate(ICON_BASE_TEMPLATE, {
    backgroundColor: colors.backgroundColor ?? "#000000",
    borderContent,
    graphicContent,
    titleContent,
  });

  return svgToDataUri(svg);
}

export function drawTireServiceKey(shown: TireServiceShown, settings: TireServiceSettings, look: KeyLook): string {
  switch (shown.mode) {
    case "change-all-tires":
    case "clear-tires":
      return drawStaticKey(shown.mode, look);
    case "change-compound":
      return drawCompoundKey(shown.compound, shown.isChanging, look);
    case "toggle-tires":
      return drawToggleKey(settings, shown.requested, shown.granularity, look);
  }
}
