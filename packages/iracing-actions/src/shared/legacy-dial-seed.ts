/**
 * The #799 `dial.setting` seed as a held seed onto the newest settings record
 * (#1794, spec 2026-11-29 §1).
 *
 * Eleven dial actions (Camera Editor Adjustments, Cockpit Misc, Force
 * Feedback, the seven Setup actions, View Adjustment) carry a pre-dial-surface
 * encoder placement's flat `setting` over to `dial.setting`. Each keeps its own
 * `seedDialFromLegacySetting(raw)` in its dial surface, since each reads its
 * own legacy key and rotation list: it returns the delivered payload with
 * `dial: { setting }` added when the payload is eligible (no `dial` stored, a
 * valid rotation `setting`), else `null`. This module turns that answer into
 * the updater `BaseAction.seedSettings` writes, so none of the eleven builders
 * changes:
 *
 * ```ts
 * const seed = legacyDialSettingSeed(seedDialFromLegacySetting(ev.payload.settings));
 *
 * if (seed) await this.seedSettings(ev, seed);
 * ```
 */
import type { ContextSettingsUpdater } from "@iracedeck/deck-core";

/** Whether `value` is a settings object: a non-null object that is not an array. */
function isSettingsObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * The `dial.setting` seed for a delivered payload a dial surface's
 * `seedDialFromLegacySetting` judged eligible: `null` when `seeded` is `null`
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
 * @param seeded - What the action's `seedDialFromLegacySetting(ev.payload.settings)` returned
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
