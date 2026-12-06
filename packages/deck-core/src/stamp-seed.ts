/**
 * The `addedWithVersion` stamp as a seed (#1794): one pure rule, used by
 * `BaseAction.stampAddedWithVersion` through `seedSettings`, and by the
 * action-test fake base from `@iracedeck/deck-core/testing`, so there is no
 * copy of it to keep equal.
 *
 * Design record: docs/superpowers/specs/2026-11-29-issue-1794-settings-writes-onto-newest.md (§1).
 */
import { type ContextSettingsUpdater, deliveredSettings, firstAddOnlyViolation } from "./context-settings.js";

/**
 * Why `stampSeed` wrote the stamp without `extra`'s fields: `extra` threw, or
 * its result changed or dropped a value of the stamped settings (`path`, the
 * first such key path).
 */
export type StampExtraFault =
  { readonly kind: "threw"; readonly error: unknown } | { readonly kind: "changed"; readonly path: string };

/**
 * The seed that stamps a context with the plugin version it was added under.
 *
 * Eligibility is decided once, on `delivered` (the event's `payload.settings`;
 * anything that is not a settings object counts as `{}`): `null` when it
 * already holds a truthy `addedWithVersion`, since a stamped context needs no
 * seed. Otherwise the updater, run on the newest record, returns `undefined`
 * while the record already holds a stamp, and else the record with
 * `addedWithVersion: version` added and `extra`'s fields applied in the same
 * write: `firstAppearanceUpdate`'s fields (#1840), which are therefore written
 * only with the stamp and re-run whenever a held stamp is re-written.
 *
 * A faulty `extra` costs only its fields, never the stamp (#1840): when it
 * throws, or its result changes or drops a value of the stamped settings (a
 * seed may only add), the stamp is written alone and `onExtraFault` is told
 * why. Pure apart from that callback, and logs nothing itself.
 *
 * @param delivered - The settings the host delivered with the event
 * @param version - The `addedWithVersion` to stamp
 * @param extra - Fields to add in the stamp's own write, run onto the stamped settings
 * @param onExtraFault - Told each time `extra`'s fields are left out, and why
 */
export function stampSeed(
  delivered: unknown,
  version: string,
  extra?: ContextSettingsUpdater,
  onExtraFault?: (fault: StampExtraFault) => void,
): ContextSettingsUpdater | null {
  if (deliveredSettings(delivered).addedWithVersion) return null;

  return (current) => {
    if (current.addedWithVersion) return undefined;

    const stamped = { ...current, addedWithVersion: version };

    if (extra === undefined) return stamped;

    let withFields: Record<string, unknown>;

    try {
      withFields = extra(stamped) ?? stamped;
    } catch (error) {
      onExtraFault?.({ kind: "threw", error });

      return stamped;
    }

    const path = firstAddOnlyViolation(stamped, withFields);

    if (path === undefined) return withFields;

    onExtraFault?.({ kind: "changed", path });

    return stamped;
  };
}
