/**
 * The settings fields of the car picks (#1806, spec decision 2): Switch by
 * Position's `position`, Switch by Car Number's `carNumber`, and Focus Select
 * Car's `focusSelectorProfile` with its runtime `_deviceProfiles` list. Camera
 * Controls and Replay Control both spread {@link carPickFields} into their
 * schemas, as they do `dialAppearanceFields`, so a key's stored names and
 * their coercion are one definition and cannot drift between the two actions.
 *
 * A stored setting is a persisted contract: these are the fields Camera
 * Controls has stored since #790 and #1353, read exactly as it read them, with
 * one change — a junk `position` now reads as 1 on its own rather than
 * failing the whole parse (and so resetting the key's mode).
 *
 * Sim-free (zod and deck-core only), like the rest of a settings schema.
 */
import { CAR_SELECTOR_PROFILE } from "@iracedeck/deck-core";
import z from "zod";

/**
 * Reads a stored Switch by Car Number value as the digits the user typed,
 * leading zeros kept (#1353). The field has always stored its text; until
 * #1353 the schema coerced that text to an integer, which is where the zeros
 * went. Digits are therefore kept exactly as stored. Any other stored value is
 * read the way that schema read it — as a number, so `"7.0"` is still car 7
 * rather than the car 70 its digits would spell — and what it refused, an
 * empty field included, reads as `"0"`, the old default.
 */
export function normalizeCarNumber(value: unknown): string {
  const stored = typeof value === "string" ? value.trim() : value;

  if (typeof stored === "string" && /^[0-9]+$/.test(stored)) return stored;

  const legacy = typeof stored === "string" || typeof stored === "number" ? Number(stored) : Number.NaN;

  return Number.isSafeInteger(legacy) && legacy >= 0 ? String(legacy) : "0";
}

/**
 * Switch by Car Number's target, a digit string so `07` and `7` stay different
 * cars (#1353). It cannot fail a parse, so an odd stored value never resets
 * the key's mode. The PI stores digits only (`irdDigitsOnly`), which a build
 * from before #1353 coerces back to an integer: a downgrade returns to the old
 * behaviour rather than to a failed parse.
 */
export const CarNumberField = z.preprocess(normalizeCarNumber, z.string()).default("0");

/**
 * The highest race position Switch by Position sends (#1840). iRacing's camera
 * broadcast carries the position in a 16-bit word: `irsdk_broadcastMsg` packs
 * it as the high word of `MAKELONG(msg, var1)`, so a larger number arrives as
 * another one — P65537 as P1, and anything from P32768 up as a negative
 * number, where iRacing's director focus modes live (`FocusAtLeader` is -2).
 * The press refuses a position above this (`canSwitchByPosition`); the
 * schema has no maximum, since a stored value read as P1 would be a stored
 * choice silently rewritten.
 */
export const MAX_SWITCH_POSITION = 32_767;

/**
 * Switch by Position's race position, 1 or more. A stored value it cannot
 * read — zero, a fraction, text — reads as 1, the default, rather than
 * failing the parse and resetting the key's mode. A number above
 * {@link MAX_SWITCH_POSITION} is kept as stored and refused at the press.
 */
export const PositionField = z.coerce.number().int().min(1).default(1).catch(1);

/**
 * Focus Select Car's device profile list, one `{ name, label }` per profile
 * (#753 shape) or a bare name. The plugin rewrites it on appear, so a stored
 * list of another shape reads as none rather than failing the parse.
 */
export const DeviceProfilesField = z
  .array(z.union([z.string(), z.object({ name: z.string(), label: z.string() })]))
  .optional()
  .catch(undefined);

/** The car picks' fields, spread into each action's settings schema. */
export const carPickFields = {
  // Switch by Position.
  position: PositionField,
  // Switch by Car Number (#1353).
  carNumber: CarNumberField,
  // Focus Select Car (#790): the profile the press switches to. May hold a
  // device-suffixed manifest name, a legacy name, or a name suffixed for
  // another device — resolved at press time.
  // A stored value of another type reads as the default, never failing the
  // parse that would reset the whole key (#1806).
  focusSelectorProfile: z.string().default(CAR_SELECTOR_PROFILE).catch(CAR_SELECTOR_PROFILE),
  /**
   * Runtime-populated list of profiles available for this button's device,
   * pushed for the PI dropdown as `{ name, label }` entries (#753 shape).
   * Not user-editable.
   */
  _deviceProfiles: DeviceProfilesField,
};
