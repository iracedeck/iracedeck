/**
 * The `addedWithVersion` stamp as a seed (#1794): one pure rule, used by
 * `BaseAction.stampAddedWithVersion` through `seedSettings`, and by the
 * action-test fake base from `@iracedeck/deck-core/testing`, so there is no
 * copy of it to keep equal.
 *
 * Design record: docs/superpowers/specs/2026-11-29-issue-1794-settings-writes-onto-newest.md (§1).
 */
import {
  type ContextSettingsUpdater,
  deliveredSettings,
  firstAddOnlyViolation,
  type FirstAppearanceFields,
} from "./context-settings.js";

/**
 * Why `stampSeed` wrote the stamp without `extra`'s fields: `extra` threw, or
 * its result changed or dropped a value of the stamped settings (`path`, the
 * first such key path).
 */
export type StampExtraFault =
  { readonly kind: "threw"; readonly error: unknown } | { readonly kind: "changed"; readonly path: string };

/** The key path the stamp itself fills where the record holds `null` or `""`. */
const STAMP_PATH = "addedWithVersion";

/**
 * Whether `value` is a stamp: anything but `undefined`, `null` or `""`, the
 * three a stamp fills. A stored `0` or `false` counts as one, so such a key is
 * never stamped over and keeps reading as pre-existing.
 */
function isStamp(value: unknown): boolean {
  return value !== undefined && value !== null && value !== "";
}

/**
 * The seed that stamps a context with the plugin version it was added under,
 * and the key paths it may fill, both for `seedSettings(ev, update, { fills })`.
 *
 * Eligibility is decided once, on `delivered` (the event's `payload.settings`;
 * anything that is not a settings object counts as `{}`): `null` when it
 * already holds a stamp, since a stamped context needs no seed; an
 * `addedWithVersion` of `""` or `null` counts as none, and any other value,
 * `0` and `false` included, as a stamp. Otherwise `update`, run on the newest
 * record, returns `undefined` while the record holds a stamp, and else the record with `addedWithVersion: version`
 * set and `extra`'s fields applied in the same write: `firstAppearanceUpdate`'s
 * fields (#1840), which are therefore written only with the stamp and re-run
 * whenever a held stamp is re-written. `fills` is `addedWithVersion`, so a
 * stored `""` or `null` stamp is replaced, followed by the paths `extra`
 * declares.
 *
 * A faulty `extra` costs only its fields, never the stamp (#1840): when it
 * throws, or its result changes or drops a value of the stamped settings
 * other than a `null` or `""` at a path it declares (a seed may only add), the
 * stamp is written alone and `onExtraFault` is told why. Pure apart from that
 * callback, and logs nothing itself.
 *
 * @param delivered - The settings the host delivered with the event
 * @param version - The `addedWithVersion` to stamp
 * @param extra - Fields to add in the stamp's own write, run onto the stamped settings, and the paths among them it may fill
 * @param onExtraFault - Told each time `extra`'s fields are left out, and why
 */
export function stampSeed(
  delivered: unknown,
  version: string,
  extra?: FirstAppearanceFields,
  onExtraFault?: (fault: StampExtraFault) => void,
): { update: ContextSettingsUpdater; fills: readonly string[] } | null {
  if (isStamp(deliveredSettings(delivered).addedWithVersion)) return null;

  const extraFills = extra?.fills ?? [];

  const update: ContextSettingsUpdater = (current) => {
    if (isStamp(current.addedWithVersion)) return undefined;

    const stamped = { ...current, [STAMP_PATH]: version };

    if (extra === undefined) return stamped;

    let withFields: Record<string, unknown>;

    try {
      withFields = extra.update(stamped) ?? stamped;
    } catch (error) {
      onExtraFault?.({ kind: "threw", error });

      return stamped;
    }

    const path = firstAddOnlyViolation(stamped, withFields, extraFills);

    if (path === undefined) return withFields;

    onExtraFault?.({ kind: "changed", path });

    return stamped;
  };

  return { update, fills: [STAMP_PATH, ...extraFills] };
}
