import {
  applyGraphicTransform,
  assembleIcon,
  CommonSettings,
  computeGraphicArea,
  type ContextSettingsUpdater,
  extractGraphicContent,
  type FirstAppearanceFields,
  generateBorderParts,
  generateIconText,
  generateTitleText,
  getGlobalBorderSettings,
  getGlobalGraphicSettings,
  getGlobalTitleSettings,
  ICON_BASE_TEMPLATE,
  type IDeckDialDownEvent,
  type IDeckDidReceiveSettingsEvent,
  type IDeckKeyDownEvent,
  type IDeckWillAppearEvent,
  type IDeckWillDisappearEvent,
  migrateLegacyActionToMode,
  migrationUpdate,
  renderIconTemplate,
  resolveBorderSettings,
  resolveGraphicSettings,
  resolveIconColors,
  resolveTitleSettings,
  svgToDataUri,
} from "@iracedeck/deck-core";
import { getCommands, getSDK, SimIRacingAction } from "@iracedeck/deck-iracing";
import changeAllTiresIconSvg from "@iracedeck/icons/tire-service/change-all-tires.svg";
import clearTiresIconSvg from "@iracedeck/icons/tire-service/clear-tires.svg";
import toggleTiresCarSvg from "@iracedeck/icons/tire-service/toggle-tires.svg";
import {
  getTireChangeGranularity,
  hasFlag,
  PitSvFlags,
  TelemetryData,
  type TireChangeGranularity,
} from "@iracedeck/iracing-sdk";
import { getGlobalColors } from "@iracedeck/settings";
import { lt } from "semver";
import z from "zod";

import tireServiceTemplate from "../../../icons/tire-service.svg";
import { debugDroppedFields, parseKeepingValidFields } from "../../shared/keep-valid-settings.js";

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

const DEFAULT_TIRES: DriverTire[] = [{ TireIndex: 0, TireCompoundType: "Dry" }];

type DriverTire = { TireIndex: number; TireCompoundType: string };

const TireCode = z.enum(["lf", "rf", "lr", "rr"]);

/**
 * @internal Exported for testing
 */
export type TireCorner = z.infer<typeof TireCode>;

/** All four corners, in the canonical order coerced tire sets come out in. */
const ALL_TIRES: readonly TireCorner[] = ["lf", "rf", "lr", "rr"];

/** The other corner on the same side of the car. */
const SIDE_PAIR: Record<TireCorner, TireCorner> = { lf: "lr", lr: "lf", rf: "rr", rr: "rf" };

/** Version threshold: instances added before this default to "toggle" mode */
const TOGGLE_MODE_INTRODUCED = "1.13.0";

/**
 * @internal Exported for testing
 */
export const TireServiceSettings = CommonSettings.extend({
  mode: z.enum(["change-all-tires", "clear-tires", "toggle-tires", "change-compound"]).default("change-all-tires"),
  toggleMode: z.enum(["select", "toggle"]).optional(),
  tires: z
    .array(TireCode)
    .default(["lf", "rf", "lr", "rr"])
    .transform((arr) => [...new Set(arr)]),
  // Legacy boolean fields — kept for backward-compatible migration only
  lf: z.coerce.boolean().optional(),
  rf: z.coerce.boolean().optional(),
  lr: z.coerce.boolean().optional(),
  rr: z.coerce.boolean().optional(),
});

export type TireServiceSettings = z.infer<typeof TireServiceSettings>;

/**
 * @internal Exported for testing
 *
 * Resolve the effective toggle mode. If the user has explicitly set it, use that.
 * Otherwise, default based on when the action was added:
 *   - Added before TOGGLE_MODE_INTRODUCED → "toggle" (legacy behavior)
 *   - Added at or after → "select" (clear-first behavior)
 */
export function resolveToggleMode(settings: TireServiceSettings): "select" | "toggle" {
  if (settings.toggleMode) return settings.toggleMode;

  return lt(settings.addedWithVersion, TOGGLE_MODE_INTRODUCED) ? "toggle" : "select";
}

/**
 * @internal Exported for testing
 *
 * Migrates legacy boolean tire settings (lf/rf/lr/rr) to the new tires array,
 * and renames the legacy `action` field to `mode`. Tires migration only runs
 * when the tires key is absent from the raw settings and legacy booleans are present.
 */
export function migrateTireSettings(raw: unknown, onDropped?: (paths: readonly string[]) => void): TireServiceSettings {
  const { migrated: rawWithMode } = migrateLegacyActionToMode(raw);
  const data = parseKeepingValidFields(TireServiceSettings, rawWithMode, onDropped);

  if (!raw || typeof raw !== "object") return data;

  const rawRecord = raw as Record<string, unknown>;

  if (rawRecord.tires !== undefined) {
    return data;
  }

  const hasLegacy =
    rawRecord.lf !== undefined ||
    rawRecord.rf !== undefined ||
    rawRecord.lr !== undefined ||
    rawRecord.rr !== undefined;

  if (hasLegacy) {
    const migrated: Array<"lf" | "rf" | "lr" | "rr"> = [];

    if (data.lf !== false) migrated.push("lf");

    if (data.rf !== false) migrated.push("rf");

    if (data.lr !== false) migrated.push("lr");

    if (data.rr !== false) migrated.push("rr");

    return { ...data, tires: migrated };
  }

  return data;
}

/** Whether `value` is a settings object: a non-null object that is not an array. */
function isSettingsObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Whether settings hold no `addedWithVersion` stamp: absent, `null` or `""`, as the stamp rule reads it. */
function isUnstamped(raw: Record<string, unknown> | undefined): boolean {
  const stamp = raw?.addedWithVersion;

  return stamp === undefined || stamp === null || stamp === "";
}

/**
 * Whether a stored `toggleMode` is unset: absent, `null` or `""`. Every reader
 * treats those as unset: `resolveToggleMode` reads a falsy value as none, and
 * the schema's enum refuses `null` and `""` outright, so `migrateTireSettings`
 * would fall back to empty settings and a Toggle Tires press would send the
 * change-all macro. Nothing writes one (the PI's radio stores `select` or
 * `toggle`); `master`'s appear handler repaired one all the same.
 */
function isToggleModeUnset(value: unknown): boolean {
  return value === undefined || value === null || value === "";
}

/**
 * The key paths the `toggleMode` defaults may fill where the record holds
 * `null` or `""` (#1928, spec 2026-11-29 "Declared fills"), declared because
 * every reader treats those as unset ({@link isToggleModeUnset}).
 */
const TOGGLE_MODE_FILLS: readonly string[] = ["toggleMode"];

/**
 * An updater that adds each of `defaults`' keys only while the record it runs
 * on lacks it: `undefined`, or `null` or `""` at a key named in `fills`.
 */
function addMissing(defaults: Record<string, unknown>, fills: readonly string[] = []): ContextSettingsUpdater {
  const keys = Object.keys(defaults);

  return (current) => {
    const missing = keys.filter(
      (key) => current[key] === undefined || (fills.includes(key) && (current[key] === null || current[key] === "")),
    );

    if (missing.length === 0) return undefined;

    return { ...current, ...Object.fromEntries(missing.map((key) => [key, defaults[key]])) };
  };
}

/**
 * @internal Exported for testing
 *
 * The `toggleMode` default of a key the base stamps this appearance, as the
 * fields of the `addedWithVersion` stamp's own write (#1928), for
 * `firstAppearanceUpdate`: `undefined` when `delivered` (the settings the host
 * delivered with `willAppear`) holds a set `toggleMode` or a stamp. A delivered
 * `toggleMode` of `null` or `""` counts as unset ({@link isToggleModeUnset}).
 *
 * - A key delivered with settings but no stamp predates `toggleMode`, so it
 *   keeps the legacy Toggle behaviour: `toggle`.
 * - A fresh key (no settings) gets `select`.
 *
 * It rides the stamp's write because it is judged by the stamp: written
 * apart, after `super.onWillAppear`, it is dropped when the appearance ends
 * while the stamp's send is awaited (#1824), the host keeps the stamp alone,
 * and the next appearance reads the key as stamped, so a pre-stamp key would
 * get `select` instead of `toggle`. A key delivered with a stamp gets its
 * `toggleMode` from {@link tireDefaultsSeed}.
 *
 * `firstAppearanceUpdate` returns one `FirstAppearanceFields`: a second field
 * of the stamp's write would be composed into this one updater.
 *
 * The updater adds `toggleMode` only while the record's is unset, the rule
 * {@link tireDefaultsSeed} states, so a `select` or `toggle` the PI wrote
 * meanwhile is kept; it fills a stored `null` or `""`, so it declares
 * `toggleMode` in `fills`.
 */
export function tireToggleModeFields(delivered: unknown): FirstAppearanceFields | undefined {
  const raw = isSettingsObject(delivered) ? delivered : undefined;

  if (!isToggleModeUnset(raw?.toggleMode) || !isUnstamped(raw)) return undefined;

  const hasData = raw !== undefined && Object.keys(raw).length > 0;

  return {
    update: addMissing({ toggleMode: hasData ? "toggle" : "select" }, TOGGLE_MODE_FILLS),
    fills: TOGGLE_MODE_FILLS,
  };
}

/**
 * @internal Exported for testing
 *
 * {@link tireDefaultsSeed}'s seed, and the key paths it may fill, for
 * `seedSettings(ev, update, { fills })`.
 */
export type TireDefaultsSeed = {
  readonly update: ContextSettingsUpdater;
  readonly fills: readonly string[];
};

/**
 * @internal Exported for testing
 *
 * The defaults a key persists on its appearance so the PI shows the values the
 * key acts on, as a seed onto the newest settings (#1794) with the paths it
 * may fill, each only when `delivered` (the settings the host delivered with
 * `willAppear`) lacks it; `null` when there is none.
 *
 * - `tires` is the delivered settings' own set: their legacy `lf`/`rf`/`lr`/`rr`
 *   booleans carried over, else all four (`migrateTireSettings`). A stored `[]`
 *   (every box unticked) is present, so it is never seeded.
 * - `toggleMode` is `select` for a key delivered with an `addedWithVersion`
 *   stamp and an unset `toggleMode` (absent, `null` or `""`). A key delivered
 *   without a stamp gets its `toggleMode` in the stamp's own write
 *   ({@link tireToggleModeFields}), since that default is judged by the stamp
 *   (#1928).
 *
 * Neither condition reads the stamp the base writes this appearance, so a
 * dropped write is decided the same way at the next appearance and comes back.
 *
 * The updater adds each of those keys only while the record lacks it, so a
 * value the PI wrote meanwhile is kept, and returns `undefined` once all are
 * present. `tires` is missing only when it is `undefined`: a stored `[]` is a
 * choice. `toggleMode` is missing when it is unset, `null` and `""` included,
 * since every reader treats those as unset ({@link isToggleModeUnset}), so it
 * is declared in `fills`, as `master`'s appear handler repaired such a value.
 */
export function tireDefaultsSeed(delivered: unknown): TireDefaultsSeed | null {
  const raw = isSettingsObject(delivered) ? delivered : undefined;
  const defaults: Record<string, unknown> = {};

  if (raw?.tires === undefined) defaults.tires = migrateTireSettings(delivered).tires;

  if (isToggleModeUnset(raw?.toggleMode) && !isUnstamped(raw)) defaults.toggleMode = "select";

  if (Object.keys(defaults).length === 0) return null;

  return { update: addMissing(defaults, TOGGLE_MODE_FILLS), fills: TOGGLE_MODE_FILLS };
}

/**
 * @internal Exported for testing
 *
 * Returns whether a tire position is selected in the tires array.
 */
export function isTireSelected(settings: Pick<TireServiceSettings, "tires">, tire: "lf" | "rf" | "lr" | "rr"): boolean {
  return settings.tires.includes(tire);
}

/**
 * @internal Exported for testing
 *
 * Expands a requested tire set to what the car's pit crew can change (#954).
 *
 * - `"corner"` or `null` (unknown): the set is left as requested — the finest
 *   level wins, and when the telemetry says nothing the request goes out as it
 *   always did.
 * - `"side"`: every requested corner brings its side pair (LF↔LR, RF↔RR).
 * - `"all"`: any non-empty set becomes all four.
 *
 * An empty set stays empty. A coerced set comes out in the canonical LF, RF,
 * LR, RR order, so on a coarse car it is always all four, left or right, and
 * the macro built from it is always one of the `#!t` / `#!l` / `#!r` shorthands.
 */
export function coerceTireRequest(
  tires: readonly TireCorner[],
  granularity: TireChangeGranularity | null,
): TireCorner[] {
  if (tires.length === 0 || granularity === null || granularity === "corner") return [...tires];

  if (granularity === "all") return [...ALL_TIRES];

  const expanded = new Set<TireCorner>();

  for (const tire of tires) {
    expanded.add(tire);
    expanded.add(SIDE_PAIR[tire]);
  }

  return ALL_TIRES.filter((t) => expanded.has(t));
}

/**
 * Whether two tire sets hold the same corners, ignoring order and duplicates.
 */
function sameTireSet(a: readonly TireCorner[], b: readonly TireCorner[]): boolean {
  const setA = new Set(a);
  const setB = new Set(b);

  return setA.size === setB.size && [...setA].every((t) => setB.has(t));
}

/**
 * @internal Exported for testing
 *
 * Get available tire compounds from session info.
 * Returns the DriverTires array from the first driver, or a single "Hard" fallback.
 */
export function getDriverTires(): DriverTire[] {
  try {
    const sessionInfo = getSDK().sdk.getSessionInfo();
    const driverInfo = sessionInfo?.DriverInfo as Record<string, unknown> | undefined;
    const tires = driverInfo?.DriverTires as DriverTire[] | undefined;

    return tires && tires.length > 0 ? tires : DEFAULT_TIRES;
  } catch {
    return DEFAULT_TIRES;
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
 * Get display name for a compound index.
 * - 1 compound: use its actual name, uppercased
 * - 2 compounds with one "Wet": the non-wet compound is "DRY", the wet is "WET"
 * - 3+ compounds: use the actual compound type name
 */
export function getCompoundName(compound: number): string {
  const tires = getDriverTires();
  const tire = tires.find((t) => t.TireIndex === compound);
  const typeName = tire?.TireCompoundType ?? "Dry";

  if (tires.length === 1) {
    return typeName.toUpperCase();
  }

  if (tires.length === 2 && tires.some((t) => t.TireCompoundType.toLowerCase() === "wet")) {
    return typeName.toLowerCase() === "wet" ? "WET" : "DRY";
  }

  return typeName;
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
 * Get current tire change state from telemetry flags.
 */
function getTireState(telemetry: TelemetryData | null): {
  lf: boolean;
  rf: boolean;
  lr: boolean;
  rr: boolean;
} {
  if (!telemetry || telemetry.PitSvFlags === undefined) {
    return { lf: false, rf: false, lr: false, rr: false };
  }

  const flags = telemetry.PitSvFlags;

  return {
    lf: hasFlag(flags, PitSvFlags.LFTireChange),
    rf: hasFlag(flags, PitSvFlags.RFTireChange),
    lr: hasFlag(flags, PitSvFlags.LRTireChange),
    rr: hasFlag(flags, PitSvFlags.RRTireChange),
  };
}

/**
 * Get tire compound info from telemetry.
 * playerCompound: tires currently on the car.
 * pitSvCompound: compound selected for the next pit stop.
 */
function getCompoundState(telemetry: TelemetryData | null): { player: number; pitSv: number } {
  return {
    player: telemetry?.PlayerTireCompound ?? 0,
    pitSv: telemetry?.PitSvTireCompound ?? 0,
  };
}

/**
 * @internal Exported for testing
 *
 * Check if all four tires are selected.
 */
export function areAllTiresOn(settings: Pick<TireServiceSettings, "tires">): boolean {
  return new Set(settings.tires).size === 4;
}

/**
 * @internal Exported for testing
 *
 * Check if exactly the left-side tires (LF + LR) are selected.
 */
export function areLeftTiresOn(settings: Pick<TireServiceSettings, "tires">): boolean {
  return settings.tires.length === 2 && settings.tires.includes("lf") && settings.tires.includes("lr");
}

/**
 * @internal Exported for testing
 *
 * Check if exactly the right-side tires (RF + RR) are selected.
 */
export function areRightTiresOn(settings: Pick<TireServiceSettings, "tires">): boolean {
  return settings.tires.length === 2 && settings.tires.includes("rf") && settings.tires.includes("rr");
}

/**
 * @internal Exported for testing
 *
 * Check if the current tire change flags exactly match the configured tires.
 */
export function doCurrentTiresMatch(
  settings: Pick<TireServiceSettings, "tires">,
  tireState: { lf: boolean; rf: boolean; lr: boolean; rr: boolean },
): boolean {
  const configured = new Set(settings.tires);

  return (
    tireState.lf === configured.has("lf") &&
    tireState.rf === configured.has("rf") &&
    tireState.lr === configured.has("lr") &&
    tireState.rr === configured.has("rr")
  );
}

/**
 * @internal Exported for testing
 *
 * Builds a pit macro string to toggle the configured tires.
 * Uses shorthand macros (#!t, #!l, #!r) when tires match a recognized group pattern.
 * Returns null if no tires are configured.
 */
export function buildTireToggleMacro(settings: TireServiceSettings): string | null {
  if (areAllTiresOn(settings)) return "#!t";

  if (areLeftTiresOn(settings)) return "#!l";

  if (areRightTiresOn(settings)) return "#!r";

  const parts = settings.tires.map((t) => `!${t}`);

  return parts.length > 0 ? `#${parts.join(" ")}` : null;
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
 * "on" stays the raw `PitSvFlags` readback.
 */
export function generateToggleTiresIconContent(
  settings: TireServiceSettings,
  currentState: { lf: boolean; rf: boolean; lr: boolean; rr: boolean },
  granularity: TireChangeGranularity | null = null,
): string {
  const configured = { tires: coerceTireRequest(settings.tires, granularity) };
  const lfColor = getTireColor(isTireSelected(configured, "lf"), currentState.lf);
  const rfColor = getTireColor(isTireSelected(configured, "rf"), currentState.rf);
  const lrColor = getTireColor(isTireSelected(configured, "lr"), currentState.lr);
  const rrColor = getTireColor(isTireSelected(configured, "rr"), currentState.rr);

  return [
    `<rect x="40.57" y="30.94" width="14.88" height="18.13" rx="2" fill="${lfColor}" stroke="${GRAY}" stroke-width="1"/>`,
    `<rect x="88.56" y="30.94" width="14.88" height="18.13" rx="2" fill="${rfColor}" stroke="${GRAY}" stroke-width="1"/>`,
    `<rect x="35.89" y="98.07" width="15.79" height="21.48" rx="2" fill="${lrColor}" stroke="${GRAY}" stroke-width="1"/>`,
    `<rect x="92.33" y="98.07" width="15.79" height="21.48" rx="2" fill="${rrColor}" stroke="${GRAY}" stroke-width="1"/>`,
  ].join("\n    ");
}

/**
 * @internal Exported for testing
 *
 * Generates an SVG data URI icon for the tire service based on settings and current tire state.
 */
export function generateTireServiceSvg(
  settings: TireServiceSettings,
  currentState: { lf: boolean; rf: boolean; lr: boolean; rr: boolean },
  compoundState: { player: number; pitSv: number } = { player: 0, pitSv: 0 },
  granularity: TireChangeGranularity | null = null,
): string {
  switch (settings.mode) {
    case "change-all-tires": {
      const colors = resolveIconColors(changeAllTiresIconSvg, getGlobalColors(), settings.colorOverrides);
      const title = resolveTitleSettings(
        changeAllTiresIconSvg,
        getGlobalTitleSettings(),
        settings.titleOverrides,
        "ALL TIRES\nCHANGE",
      );

      const border = resolveBorderSettings(changeAllTiresIconSvg, getGlobalBorderSettings(), settings.borderOverrides);

      const graphic = resolveGraphicSettings(getGlobalGraphicSettings(), settings.graphicOverrides);

      return assembleIcon({
        graphicSvg: changeAllTiresIconSvg,
        colors,
        title,
        border,
        graphic,
      });
    }
    case "change-compound": {
      let iconContent: string;
      let textElement: string;
      const compoundType = getCompoundName(compoundState.pitSv);
      const isChanging = compoundState.player !== compoundState.pitSv;
      const compoundColor = getCompoundColor(compoundType);
      const badge = generateTireIcon(compoundType);

      if (isChanging) {
        // Something WILL change on the next stop: vivid badge, name in the compound colour.
        iconContent = badge;
        textElement = [
          generateIconText({ text: `CHANGE TO`, fontSize: 18, fill: "#bbbbbb", baseY: 112, centerX: 72 }),
          generateIconText({ text: compoundType, fontSize: 24, fill: compoundColor, baseY: 138, centerX: 72 }),
        ].join("\n");
      } else {
        // Keeping the same compound: settled, nothing pending — dim the badge and add a green ✓.
        iconContent = `<g opacity="0.55">${badge}</g>
    <circle cx="110" cy="24" r="14" fill="${GREEN}"/>
    <polyline points="103,24 108,30 118,17" fill="none" stroke="#1a1a1a" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>`;
        textElement = [
          generateIconText({ text: `STAYING ON`, fontSize: 18, fill: "#8a8a8a", baseY: 112, centerX: 72 }),
          generateIconText({ text: compoundType, fontSize: 24, fill: "#c9c9c9", baseY: 138, centerX: 72 }),
        ].join("\n");
      }

      const compoundColors = resolveIconColors(tireServiceTemplate, getGlobalColors(), settings.colorOverrides);
      const border = resolveBorderSettings(tireServiceTemplate, getGlobalBorderSettings(), settings.borderOverrides);
      const borderSvg = generateBorderParts(border);

      const compoundSvg = renderIconTemplate(tireServiceTemplate, {
        iconContent,
        textElement,
        borderDefs: borderSvg.defs,
        borderContent: borderSvg.rects,
        ...compoundColors,
      });

      return svgToDataUri(compoundSvg);
    }
    case "clear-tires": {
      const colors = resolveIconColors(clearTiresIconSvg, getGlobalColors(), settings.colorOverrides);
      const title = resolveTitleSettings(
        clearTiresIconSvg,
        getGlobalTitleSettings(),
        settings.titleOverrides,
        "TIRES\nCLEAR",
      );

      const border = resolveBorderSettings(clearTiresIconSvg, getGlobalBorderSettings(), settings.borderOverrides);

      const graphic = resolveGraphicSettings(getGlobalGraphicSettings(), settings.graphicOverrides);

      return assembleIcon({ graphicSvg: clearTiresIconSvg, colors, title, border, graphic });
    }
    default: {
      const tireElements = generateToggleTiresIconContent(settings, currentState, granularity);

      const colors = resolveIconColors(toggleTiresCarSvg, getGlobalColors(), settings.colorOverrides);
      const title = resolveTitleSettings(toggleTiresCarSvg, getGlobalTitleSettings(), settings.titleOverrides, "TIRES");
      const border = resolveBorderSettings(toggleTiresCarSvg, getGlobalBorderSettings(), settings.borderOverrides);

      const rawCarGraphic = extractGraphicContent(toggleTiresCarSvg);
      const colorizedCar = title.showGraphics ? renderIconTemplate(rawCarGraphic, colors) : "";
      let graphicContent = title.showGraphics ? colorizedCar + "\n" + tireElements : "";

      const graphic = resolveGraphicSettings(getGlobalGraphicSettings(), settings.graphicOverrides);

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
  }
}

/**
 * Tire Service
 * Manages tire pit service: toggle tire changes, change compound, or clear tire selections.
 * Toggle mode: dynamic icon shows car with tire colors based on current iRacing state.
 * Green = will be changed, Red = configured but not active, Black = not configured.
 * The configured set is expanded to the car's tire-change granularity (a side, or
 * all four) before the macro is sent and the icon is drawn (#954).
 */
export const TIRE_SERVICE_UUID = "com.iracedeck.sd.core.tire-service" as const;

export class TireService extends SimIRacingAction<TireServiceSettings> {
  private activeContexts = new Map<string, TireServiceSettings>();
  private lastState = new Map<string, string>();

  /**
   * An unstamped key's `toggleMode` default, in the `addedWithVersion`
   * stamp's own write (#1928, {@link tireToggleModeFields}).
   */
  protected override firstAppearanceUpdate(
    ev: IDeckWillAppearEvent<TireServiceSettings>,
  ): FirstAppearanceFields | undefined {
    return tireToggleModeFields(ev.payload.settings);
  }

  override async onWillAppear(ev: IDeckWillAppearEvent<TireServiceSettings>): Promise<void> {
    await super.onWillAppear(ev);

    // The action -> mode rename for a legacy key, then the defaults the PI
    // shows, each decided on the delivered settings and written onto the
    // newest record (#1794): the rename as a migration, the defaults as a seed
    // held for the appearance. An unstamped key's `toggleMode` went in the
    // stamp's write (firstAppearanceUpdate).
    const migration = migrationUpdate(ev.payload.settings, migrateLegacyActionToMode);

    if (migration) await this.updateSettings(ev, migration);

    const seed = tireDefaultsSeed(ev.payload.settings);

    if (seed) await this.seedSettings(ev, seed.update, { fills: seed.fills });

    const settings = this.recordSettings(ev);
    this.activeContexts.set(ev.action.id, settings);

    await this.updateDisplayWithEvent(ev, settings);

    this.sdkController.subscribe(ev.action.id, (telemetry) => {
      const storedSettings = this.activeContexts.get(ev.action.id);

      if (storedSettings) {
        this.updateDisplayFromTelemetry(ev.action.id, telemetry, storedSettings);
      }
    });
  }

  override async onWillDisappear(ev: IDeckWillDisappearEvent<TireServiceSettings>): Promise<void> {
    await super.onWillDisappear(ev);
    this.sdkController.unsubscribe(ev.action.id);
    this.activeContexts.delete(ev.action.id);
    this.lastState.delete(ev.action.id);
  }

  override async onDidReceiveSettings(ev: IDeckDidReceiveSettingsEvent<TireServiceSettings>): Promise<void> {
    await super.onDidReceiveSettings(ev);
    // The record, after `super` re-ran any parked write and re-offered the held seed (#1794).
    const settings = this.recordSettings(ev);
    this.activeContexts.set(ev.action.id, settings);

    const telemetry = this.sdkController.getCurrentTelemetry();
    const tireState = getTireState(telemetry);
    const compound = getCompoundState(telemetry);
    const granularity = getTireChangeGranularity(telemetry);

    const svgDataUri = generateTireServiceSvg(settings, tireState, compound, granularity);
    await ev.action.setTitle("");
    await this.setKeyImage(ev, svgDataUri);
    this.setRegenerateCallback(ev.action.id, () => generateTireServiceSvg(settings, tireState, compound, granularity));

    const stateKey = this.buildStateKey(settings, tireState, compound, granularity);
    this.lastState.set(ev.action.id, stateKey);
  }

  override async onKeyDown(ev: IDeckKeyDownEvent<TireServiceSettings>): Promise<void> {
    this.logger.info("Key down received");
    await this.executeAction(ev.payload.settings);
  }

  override async onDialDown(ev: IDeckDialDownEvent<TireServiceSettings>): Promise<void> {
    this.logger.info("Dial down received");
    await this.executeAction(ev.payload.settings);
  }

  private parseSettings(settings: unknown): TireServiceSettings {
    return migrateTireSettings(settings, debugDroppedFields(this.logger));
  }

  /**
   * The context's settings after the lifecycle writes (#1794): the newest
   * settings the plugin holds, the delivered ones with the stamp, the rename
   * and the defaults written onto them, never the event's own payload, which
   * lacks those writes; the payload only for a context with no record.
   */
  private recordSettings(
    ev: IDeckWillAppearEvent<TireServiceSettings> | IDeckDidReceiveSettingsEvent<TireServiceSettings>,
  ): TireServiceSettings {
    return this.parseSettings(this.getContextSettings(ev.action.id) ?? ev.payload.settings);
  }

  private async updateDisplayWithEvent(
    ev: IDeckWillAppearEvent<TireServiceSettings>,
    settings: TireServiceSettings,
  ): Promise<void> {
    const telemetry = this.sdkController.getCurrentTelemetry();
    const tireState = getTireState(telemetry);
    const compound = getCompoundState(telemetry);
    const granularity = getTireChangeGranularity(telemetry);

    const svgDataUri = generateTireServiceSvg(settings, tireState, compound, granularity);
    await ev.action.setTitle("");
    await this.setKeyImage(ev, svgDataUri);
    this.setRegenerateCallback(ev.action.id, () => generateTireServiceSvg(settings, tireState, compound, granularity));

    const stateKey = this.buildStateKey(settings, tireState, compound, granularity);
    this.lastState.set(ev.action.id, stateKey);
  }

  private async updateDisplayFromTelemetry(
    contextId: string,
    telemetry: TelemetryData | null,
    settings: TireServiceSettings,
  ): Promise<void> {
    const tireState = getTireState(telemetry);
    const compound = getCompoundState(telemetry);
    const granularity = getTireChangeGranularity(telemetry);
    const stateKey = this.buildStateKey(settings, tireState, compound, granularity);
    const lastStateKey = this.lastState.get(contextId);

    if (lastStateKey !== stateKey) {
      this.lastState.set(contextId, stateKey);
      const svgDataUri = generateTireServiceSvg(settings, tireState, compound, granularity);
      await this.updateKeyImage(contextId, svgDataUri);
      this.setRegenerateCallback(contextId, () => generateTireServiceSvg(settings, tireState, compound, granularity));
    }
  }

  private buildStateKey(
    settings: TireServiceSettings,
    tireState: { lf: boolean; rf: boolean; lr: boolean; rr: boolean },
    compound: { player: number; pitSv: number },
    granularity: TireChangeGranularity | null,
  ): string {
    // Static-icon modes don't depend on telemetry — avoid unnecessary re-renders
    if (settings.mode === "change-all-tires" || settings.mode === "clear-tires") {
      return settings.mode;
    }

    const tires = getDriverTires();
    const compoundType = getCompoundName(compound.pitSv);
    const bo = settings.borderOverrides;
    const borderKey = `${bo?.enabled ?? ""}|${bo?.borderWidth ?? ""}|${bo?.borderColor ?? ""}|${bo?.glowEnabled ?? ""}|${bo?.glowWidth ?? ""}`;

    return `${settings.mode}|${settings.tires.join(",")}|${tireState.lf}|${tireState.rf}|${tireState.lr}|${tireState.rr}|${compound.player}|${compound.pitSv}|${tires.length}|${compoundType}|${borderKey}|${granularity ?? "none"}`;
  }

  private async executeAction(rawSettings: unknown): Promise<void> {
    if (!this.sdkController.getConnectionStatus()) {
      this.logger.info("Not connected to iRacing");

      return;
    }

    const settings = this.parseSettings(rawSettings);

    switch (settings.mode) {
      case "change-all-tires": {
        this.logger.debug("Sending change all tires macro");
        const success = await getCommands().chat.sendMessage("#t");

        if (success) {
          this.logger.info("Change all tires sent");
        } else {
          this.logger.warn("Failed to send change all tires");
        }

        break;
      }
      case "change-compound": {
        const telemetry = this.sdkController.getCurrentTelemetry();
        const { pitSv } = getCompoundState(telemetry);
        const compounds = getDriverTires();
        const currentArrayIdx = compounds.findIndex((t) => t.TireIndex === pitSv);
        const nextArrayIdx = (currentArrayIdx + 1) % compounds.length;
        const nextTire = compounds[nextArrayIdx];

        this.logger.debug(`Changing compound from ${getCompoundName(pitSv)} to ${getCompoundName(nextTire.TireIndex)}`);
        const success = getCommands().pit.tireCompound(nextTire.TireIndex);

        if (success) {
          this.logger.info("Tire compound change sent");
        } else {
          this.logger.warn("Failed to send tire compound change");
        }

        break;
      }
      case "clear-tires": {
        this.logger.debug("Sending clear tires");
        const success = getCommands().pit.clearTires();

        if (success) {
          this.logger.info("Clear tires sent");
        } else {
          this.logger.warn("Failed to send clear tires");
        }

        break;
      }
      default: {
        const telemetry = this.sdkController.getCurrentTelemetry();
        const granularity = getTireChangeGranularity(telemetry);
        // The request expanded to what the car can change (#954); the macro AND
        // the select-mode match check both use it, so a coarse car's key doesn't
        // clear and re-send on every press.
        const effective = { ...settings, tires: coerceTireRequest(settings.tires, granularity) };
        const macro = buildTireToggleMacro(effective);

        if (!macro) {
          this.logger.warn("No tires configured");

          return;
        }

        if (!sameTireSet(settings.tires, effective.tires)) {
          this.logger.info("Tire request expanded to the car's tire-change granularity");
          this.logger.debug(
            `Tire request expanded (granularity=${granularity}): requested [${settings.tires.join(",")}] -> sent [${effective.tires.join(",")}]`,
          );
        }

        const toggleMode = resolveToggleMode(settings);

        if (toggleMode === "select") {
          const tireState = getTireState(telemetry);

          if (!doCurrentTiresMatch(effective, tireState)) {
            this.logger.debug("Current tires don't match configured — clearing first");
            const cleared = getCommands().pit.clearTires();

            if (!cleared) {
              this.logger.warn("Failed to clear tire selection before applying configured set");

              return;
            }
          }
        }

        this.logger.debug(`Sending pit macro: ${macro} (toggleMode=${toggleMode})`);
        const success = await getCommands().chat.sendMessage(macro);

        if (success) {
          this.logger.info("Tire toggle sent");
        } else {
          this.logger.warn("Failed to send tire toggle");
        }

        break;
      }
    }
  }
}
