/**
 * What a Fuel Service key shows of the next stop's fuel, and how it is drawn
 * (#714).
 */
import { fuelToUnitSystem, type UnitSystem } from "@iracedeck/app-constants";
import {
  applyBindingWarning,
  assembleIcon,
  generateBorderParts,
  generateTitleText,
  getGlobalBorderSettings,
  getGlobalGraphicSettings,
  getGlobalTitleSettings,
  type KeyLook,
  renderIconTemplate,
  resolveBorderSettings,
  resolveGraphicSettings,
  resolveIconColors,
  resolveTitleSettings,
  svgToDataUri,
} from "@iracedeck/deck-core";
import addFuelIcon from "@iracedeck/icons/fuel-service/add-fuel.svg";
import clearFuelIcon from "@iracedeck/icons/fuel-service/clear-fuel.svg";
import lapMarginDecreaseIcon from "@iracedeck/icons/fuel-service/lap-margin-decrease.svg";
import lapMarginIncreaseIcon from "@iracedeck/icons/fuel-service/lap-margin-increase.svg";
import reduceFuelIcon from "@iracedeck/icons/fuel-service/reduce-fuel.svg";
import setFuelAmountIcon from "@iracedeck/icons/fuel-service/set-fuel-amount.svg";
import toggleAutofuelIcon from "@iracedeck/icons/fuel-service/toggle-autofuel.svg";
import { getGlobalColors } from "@iracedeck/settings";
import type { PitState, SimState } from "@iracedeck/sim-contract";

import fuelServiceTemplate from "../../../icons/fuel-service.svg";
import {
  borderColorForState,
  statusBarNA,
  statusBarOff,
  statusBarOn,
  type ToggleState,
  toggleStateOf,
} from "../../icons/status-bar.js";
import type { FuelServiceMode, FuelServiceSettings, FuelUnit } from "./fuel-service-settings.js";

const WHITE = "#ffffff";

/** The modes whose key always looks the same, but for the unit of an amount. */
type PlainMode = Exclude<FuelServiceMode, "toggle-fuel-fill" | "toggle-autofuel">;

/** What a key shows. A mode that shows nothing of the next stop is not drawn again for it. */
export type FuelServiceShown =
  /** `amount` is the fuel asked for, as text, or `null` when the sim doesn't say. */
  | { readonly mode: "toggle-fuel-fill"; readonly state: ToggleState; readonly amount: string | null }
  | { readonly mode: "toggle-autofuel"; readonly state: ToggleState }
  /** The default title. */
  | { readonly mode: PlainMode; readonly title: string };

const UNIT_LABELS: Readonly<Record<KeypadUnit, string>> = { l: "L", g: "GAL", k: "KG" };

/** The unit an amount of a key is in. */
export type KeypadUnit = Exclude<FuelUnit, "auto">;

/**
 * @internal Exported for testing
 *
 * The unit the shared `unit` setting stands for on a key: `auto` is the sim's
 * own, liters when no sim runs.
 */
export function resolveKeypadUnit(unit: FuelUnit, simUnits: UnitSystem = "metric"): KeypadUnit {
  if (unit !== "auto") return unit;

  return simUnits === "imperial" ? "g" : "l";
}

/**
 * @internal Exported for testing
 *
 * The fuel asked for, as the toggle's key shows it: `+42.3 L`, or `+11.2 g`
 * for gallons, which has little room.
 */
export function formatFuelFillAmount(litres: number, units: UnitSystem): string {
  const rounded = Math.round(fuelToUnitSystem(litres, units) * 10) / 10;

  return `+${rounded} ${units === "metric" ? "L" : "g"}`;
}

/** @internal Exported for testing */
export function defaultTitleFor(mode: PlainMode, amount: number, unit: KeypadUnit): string {
  const amountLabel = `${Math.round(amount * 10) / 10} ${UNIT_LABELS[unit]}`;

  switch (mode) {
    case "add-fuel":
      return `ADD FUEL\n+${amountLabel}`;
    case "reduce-fuel":
      return `REDUCE FUEL\n-${amountLabel}`;
    case "set-fuel-amount":
      return `SET FUEL\n${amountLabel}`;
    case "clear-fuel":
      return "FUEL\nCLEAR";
    case "lap-margin-increase":
      return "LAP MARGIN\nINCREASE";
    case "lap-margin-decrease":
      return "LAP MARGIN\nDECREASE";
  }
}

/** An autofuel the car or the series doesn't allow is neither on nor off. */
const autofuelStateOf = (pit: PitState | undefined): ToggleState =>
  pit?.autofuelAvailable === false ? "na" : toggleStateOf(pit?.autofuelOn);

/** The modes whose title holds an amount, and so a unit. */
const isAmountMode = (mode: PlainMode): boolean =>
  mode === "add-fuel" || mode === "reduce-fuel" || mode === "set-fuel-amount";

export function showFuelServiceKey(
  ird: SimState | null,
  { mode, amount, unit }: FuelServiceSettings,
): FuelServiceShown {
  if (mode === "toggle-autofuel") return { mode, state: autofuelStateOf(ird?.pit) };

  if (mode === "toggle-fuel-fill") {
    const state = toggleStateOf(ird?.pit.refuelRequested);
    const litres = state === "na" ? null : (ird?.pit.refuelAmount ?? null);

    return {
      mode,
      state,
      amount: ird && litres !== null ? formatFuelFillAmount(litres, ird.display.unitSystem) : null,
    };
  }

  // Only an amount has a unit, so no other mode reads the sim's.
  const shownUnit = isAmountMode(mode) ? resolveKeypadUnit(unit, ird?.display.unitSystem) : "l";

  return { mode, title: defaultTitleFor(mode, amount, shownUnit) };
}

const PLAIN_ICONS: Readonly<Record<PlainMode, string>> = {
  "add-fuel": addFuelIcon,
  "reduce-fuel": reduceFuelIcon,
  "set-fuel-amount": setFuelAmountIcon,
  "clear-fuel": clearFuelIcon,
  "lap-margin-increase": lapMarginIncreaseIcon,
  "lap-margin-decrease": lapMarginDecreaseIcon,
};

function drawPlainKey(mode: PlainMode, defaultTitle: string, look: KeyLook): string {
  const graphicSvg = PLAIN_ICONS[mode];

  return assembleIcon({
    graphicSvg,
    colors: resolveIconColors(graphicSvg, getGlobalColors(), look.colorOverrides),
    title: resolveTitleSettings(graphicSvg, getGlobalTitleSettings(), look.titleOverrides, defaultTitle),
    border: resolveBorderSettings(graphicSvg, getGlobalBorderSettings(), look.borderOverrides),
    graphic: resolveGraphicSettings(getGlobalGraphicSettings(), look.graphicOverrides),
    bindingMissing: look.bindingMissing,
  });
}

const STATUS_BARS: Readonly<Record<ToggleState, () => string>> = {
  on: statusBarOn,
  off: statusBarOff,
  na: statusBarNA,
};

/** A key with a status bar; `metadataSvg` has its title and colors, `text` stands above the bar. */
function drawToggleKey(metadataSvg: string, state: ToggleState, text: string | null, look: KeyLook): string {
  const colors = resolveIconColors(metadataSvg, getGlobalColors(), look.colorOverrides);
  const title = resolveTitleSettings(metadataSvg, getGlobalTitleSettings(), look.titleOverrides);
  const border = generateBorderParts(
    resolveBorderSettings(metadataSvg, getGlobalBorderSettings(), look.borderOverrides, borderColorForState(state)),
  );
  const graphic =
    text === null || !title.showGraphics
      ? ""
      : `
    <text x="72" y="75" text-anchor="middle"
          fill="${colors.graphic1Color || WHITE}" font-family="Arial, sans-serif" font-size="40" font-weight="bold">${text}</text>`;
  // The status bar is the key's answer, so it stays when graphics are off.
  const content = graphic + STATUS_BARS[state]();

  const svg = renderIconTemplate(fuelServiceTemplate, {
    iconContent: look.bindingMissing ? applyBindingWarning(content) : content,
    titleContent: title.showTitle
      ? generateTitleText({
          text: title.titleText,
          fontSize: title.fontSize,
          bold: title.bold,
          position: title.position,
          customPosition: title.customPosition,
          fill: colors.textColor ?? WHITE,
        })
      : "",
    borderDefs: border.defs,
    borderContent: border.rects,
    ...colors,
  });

  return svgToDataUri(svg);
}

export function drawFuelServiceKey(shown: FuelServiceShown, _settings: FuelServiceSettings, look: KeyLook): string {
  switch (shown.mode) {
    case "toggle-fuel-fill":
      return drawToggleKey(fuelServiceTemplate, shown.state, shown.amount ?? "--", look);
    case "toggle-autofuel":
      return drawToggleKey(toggleAutofuelIcon, shown.state, null, look);
    default:
      return drawPlainKey(shown.mode, shown.title, look);
  }
}
