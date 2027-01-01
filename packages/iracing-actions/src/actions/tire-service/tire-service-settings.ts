/**
 * The settings of a Tire Service key, with what older keys stored carried over.
 */
import {
  CommonSettings,
  type ContextSettingsUpdater,
  type FirstAppearanceFields,
  migrateLegacyActionToMode,
} from "@iracedeck/deck-core";
import { lt } from "semver";
import z from "zod";

import { parseKeepingValidFields } from "../../shared/keep-valid-settings.js";

const TireCode = z.enum(["lf", "rf", "lr", "rr"]);

/**
 * @internal Exported for testing
 */
export type TireCorner = z.infer<typeof TireCode>;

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
