/**
 * The #799 `dial.setting` seed as a held seed onto the newest settings record
 * (#1794, spec 2026-11-29 §1).
 *
 * Eleven dial actions (Camera Editor Adjustments, Cockpit Misc, Force
 * Feedback, the seven Setup actions, View Adjustment) carry a pre-dial-surface
 * encoder placement's flat `setting` over to `dial.setting`.
 * {@link seedDialFromLegacySetting} says what is carried over, each action
 * naming its own legacy key and rotation list, and
 * {@link legacyDialSettingSeed} turns that into the updater
 * `BaseAction.seedSettings` writes. `DualSurfaceAction` runs both.
 */
import type { ContextSettingsUpdater } from "@iracedeck/deck-core";

/** Whether `value` is a settings object: a non-null object that is not an array. */
function isSettingsObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * What a dial placed before its action's dial had settings of its own was
 * turned for: the delivered settings with `dial: { setting }` added, or `null`
 * where there is nothing to carry over: a `dial` is stored, or `field` holds no
 * value a dial of the action can turn.
 *
 * @param turned - The settings the action's dial can turn
 * @param field - Where a key of the action stores its mode
 */
export function seedDialFromLegacySetting(
  raw: unknown,
  turned: readonly string[],
  field = "setting",
): Record<string, unknown> | null {
  if (!isSettingsObject(raw)) return null;

  const legacy = raw[field];

  if (raw.dial !== undefined || typeof legacy !== "string" || !turned.includes(legacy)) return null;

  return { ...raw, dial: { setting: legacy } };
}

/**
 * The `dial.setting` seed for a delivered payload {@link seedDialFromLegacySetting}
 * judged eligible: `null` when `seeded` is `null`
 * (not eligible) or carries no `dial.setting`; otherwise an updater that adds
 * that `dial.setting` while the record it runs on has none, merged onto the
 * record's own `dial` object (`{ ...current, dial: { ...current.dial, setting } }`),
 * and returns `undefined` once one is present, whatever its value.
 *
 * Eligibility is decided once, on the delivered `willAppear` payload, by the
 * builder; the updater runs on the newest record, which a PI change made
 * during the appear may have moved on. So a `dial.setting` the user chose
 * there is kept, the other `dial` keys of a concurrent change survive, and a
 * record whose `dial` is not an object (garbage no seed may replace) is left
 * as it is. Pure and add-only, as `seedSettings` requires.
 *
 * @param seeded - What {@link seedDialFromLegacySetting} returned for the delivered payload
 */
export function legacyDialSettingSeed(seeded: Readonly<Record<string, unknown>> | null): ContextSettingsUpdater | null {
  if (seeded === null || !isSettingsObject(seeded.dial)) return null;

  const setting = seeded.dial.setting;

  if (setting === undefined) return null;

  return (current) => {
    const stored = current.dial;

    if (stored === undefined) return { ...current, dial: { setting } };

    if (!isSettingsObject(stored) || stored.setting !== undefined) return undefined;

    return { ...current, dial: { ...stored, setting } };
  };
}
