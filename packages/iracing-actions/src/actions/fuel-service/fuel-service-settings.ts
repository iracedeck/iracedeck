/**
 * Fuel Service settings schema (issue #759).
 *
 * One action, two surfaces: keypad settings stay FLAT (they predate the merge
 * and migrating them is risk with no benefit); dial settings live under the
 * `dial` root object. The `unit` field is shared by both surfaces — "shared"
 * means one schema field and one PI control per surface, not one value spanning
 * surfaces (settings are per-instance).
 */
import type { UnitSystem } from "@iracedeck/app-constants";
import { CommonSettings } from "@iracedeck/deck-core";
import z from "zod";

import { parseKeepingValidFields } from "../../shared/keep-valid-settings.js";

/**
 * Fuel units for the shared `unit` setting. `auto` follows the
 * units the sim shows its driver and is the default for NEW instances (#759);
 * legacy instances are coerced to `l` in {@link parseFuelServiceSettings} so
 * their behavior never changes. `k` (kilograms) is keypad-only — the dial PI
 * doesn't offer it, and the dial display treats it as `auto`.
 */
export const FuelUnit = z.enum(["auto", "l", "g", "k"]);
export type FuelUnit = z.infer<typeof FuelUnit>;

/**
 * The actions a dial-button / touch gesture (Push, Long Press, Tap Display,
 * Long Touch) can run, plus the "none" sentinel. `fill-to-max` toggles a full
 * tank vs no fuel; `toggle-autofuel-mode` flips the sim's autofuel
 * (switching which mode the bare turn adjusts); `switch-mode` flips the
 * manual dial mode between Add Amount and Target Amount.
 */
export const DIAL_GESTURE_ACTIONS = [
  "toggle-fueling",
  "fill-to-max",
  "toggle-autofuel-mode",
  "switch-mode",
  "none",
] as const;

/** A configurable gesture-slot value (one of {@link DIAL_GESTURE_ACTIONS}). */
export type DialGestureSlot = (typeof DIAL_GESTURE_ACTIONS)[number];

/** Replaces a decimal comma with a dot before numeric coercion. */
const commaToDot = (val: unknown) => (typeof val === "string" ? val.replace(",", ".") : val);

/**
 * Dial-surface settings, stored under the `dial` root key. All fields default,
 * so a keypad-only instance (or a fresh dial) parses `{}` to a full object.
 */
export const DialSettings = z
  .object({
    mode: z.enum(["add-amount", "fill-to"]).default("add-amount"),
    stepSize: z.preprocess(commaToDot, z.coerce.number().min(0.1).max(50).default(1)),
    // Push (short press) — fires on dialUp. Default: toggle fuel-fill on/off.
    pressAction: z.enum(DIAL_GESTURE_ACTIONS).default("toggle-fueling"),
    // Long Press (held dial button past the threshold, no rotation) — fires on
    // dialUp. Default: toggle autofuel mode (blind-safe for VR).
    longPressAction: z.enum(DIAL_GESTURE_ACTIONS).default("toggle-autofuel-mode"),
    // Push + Turn — a single bidirectional pair, dispatched per pressed rotation
    // (clockwise → cw action, counter-clockwise → ccw action) via the shared dial
    // convention. "full-empty": CW fills the tank, CCW empties it (no fuel).
    pushTurnAction: z.enum(["none", "full-empty"]).default("none"),
    // Tap Display (touch-strip tap, hold === false). Default None for VR safety.
    tapAction: z.enum(DIAL_GESTURE_ACTIONS).default("none"),
    // Long Touch (touch-strip tap, hold === true). Default None for VR safety.
    longTouchAction: z.enum(DIAL_GESTURE_ACTIONS).default("none"),
  })
  // prefault (not default): a missing `dial` parses {} THROUGH the schema so
  // the per-field defaults apply — same shape as a partially-persisted object.
  .prefault({});

export type DialSettings = z.infer<typeof DialSettings>;

export const FUEL_SERVICE_MODES = [
  "toggle-fuel-fill",
  "add-fuel",
  "reduce-fuel",
  "set-fuel-amount",
  "clear-fuel",
  "toggle-autofuel",
  "lap-margin-increase",
  "lap-margin-decrease",
] as const;

export type FuelServiceMode = (typeof FUEL_SERVICE_MODES)[number];

export const FuelServiceSettings = CommonSettings.extend({
  mode: z.enum(FUEL_SERVICE_MODES).default("toggle-fuel-fill"),
  amount: z.preprocess(commaToDot, z.coerce.number().min(0).default(1)),
  // .catch maps an unknown persisted unit — e.g. a value written into a shared
  // profile by a newer version — to auto instead of failing the whole parse,
  // which would discard the stored mode and render the key as toggle-fuel-fill
  // (the same hardening master applies for 2.0's "auto" on its side).
  unit: FuelUnit.default("auto").catch("auto"),
  // Show iRacing's Fuel black box when the key is pressed (#818). Opt-in: some
  // fuel values — notably the autofuel lap margin — have no telemetry readback,
  // so the black box is the only confirmation the driver ever gets.
  // NOT z.coerce.boolean(): it maps the string "false" to true.
  // .catch keeps a malformed persisted value (neither boolean nor string) from
  // failing the WHOLE object parse, which would drop the stored mode and amount
  // back to defaults — the same hardening `unit` above applies, for the same reason.
  showBlackBox: z
    .union([z.boolean(), z.string()])
    .transform((val) => val === true || val === "true")
    .default(false)
    .catch(false),
  dial: DialSettings,
});

export type FuelServiceSettings = z.infer<typeof FuelServiceSettings>;

/**
 * Parses raw settings with the legacy-unit migration applied, keeping every
 * valid field when one is invalid (#1863).
 */
export function parseFuelServiceSettings(
  raw: unknown,
  onDropped?: (paths: readonly string[]) => void,
): FuelServiceSettings {
  return parseKeepingValidFields(FuelServiceSettings, migrateLegacyUnit(raw), onDropped);
}

/**
 * @internal Exported for testing
 *
 * Pre-#759 instances defaulted `unit` to liters, and the PI only persisted the
 * field when the user touched it. Changing the schema default to `auto` would
 * therefore flip behavior for existing imperial-unit users who configured a
 * fuel mode but never opened the Unit dropdown. A persisted `mode` with no
 * persisted `unit` marks such a legacy instance — coerce it to `l`. A truly
 * fresh instance has no `mode` either (and unit is only consulted by the
 * amount modes, which require the PI to set `mode` first), so new instances
 * still get the `auto` default.
 */
export function migrateLegacyUnit(raw: unknown): unknown {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;

  const obj = raw as Record<string, unknown>;

  if (obj.unit === undefined && obj.mode !== undefined) {
    return { ...obj, unit: "l" };
  }

  return raw;
}

/**
 * @internal Exported for testing
 *
 * The units the shared `unit` setting shows amounts in and steps by: liters or
 * gallons where the user chose one, otherwise the sim's own. `k` has no
 * display on the dial and follows the sim too.
 */
export function resolveUnitSystem(unit: FuelUnit, simUnits: UnitSystem): UnitSystem {
  if (unit === "l") return "metric";

  if (unit === "g") return "imperial";

  return simUnits;
}
