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
 * never stamped over with the current version and keeps reading as
 * pre-existing.
 */
function isStamp(value: unknown): boolean {
  return value !== undefined && value !== null && value !== "";
}

/**
 * The seed that holds a context's `addedWithVersion` stamp for the appearance,
 * and the key paths it may fill, both for `seedSettings(ev, update, { fills })`.
 * Every appearance gets one, so a Property Inspector whole-form write from a
 * view that lacks the stamp never leaves the key unstamped, to be stamped at a
 * later appearance with a newer version and read as new (#1794).
 *
 * Which stamp it holds is decided once, on `delivered` (the event's
 * `payload.settings`; anything that is not a settings object counts as `{}`).
 * An `addedWithVersion` of `undefined`, `null` or `""` is none; any other
 * value, `0` and `false` included, is a stamp.
 *
 * - **`delivered` holds a stamp:** `update` restores that value, never
 *   `version`, while the newest record lacks a stamp, and `extra` is not
 *   used: a context already stamped is not new. `fills` is
 *   `addedWithVersion`.
 * - **`delivered` holds none:** `update` sets `addedWithVersion: version`
 *   while the record lacks a stamp, with `extra`'s fields applied in the same
 *   write: `firstAppearanceUpdate`'s fields (#1840), which are therefore
 *   written only with the stamp and re-run whenever a held stamp is re-written.
 *   `fills` is `addedWithVersion`, then the paths `extra` declares.
 *
 * Either way `update` returns `undefined` while the record holds a stamp,
 * and `fills` lets a stored `""` or `null` stamp be replaced.
 *
 * A faulty `extra` costs only its fields, never the stamp (#1840): when it
 * throws, or its result changes or drops a value of the stamped settings
 * other than a `null` or `""` at a path it declares (a seed may only add), the
 * stamp is written alone and `onExtraFault` is told why. Pure apart from that
 * callback, and logs nothing itself.
 *
 * @param delivered - The settings the host delivered with the event
 * @param version - The `addedWithVersion` to stamp a context that arrived without one
 * @param extra - Fields to add in a new stamp's own write, run onto the stamped settings, and the paths among them it may fill
 * @param onExtraFault - Told each time `extra`'s fields are left out, and why
 */
export function stampSeed(
  delivered: unknown,
  version: string,
  extra?: FirstAppearanceFields,
  onExtraFault?: (fault: StampExtraFault) => void,
): { update: ContextSettingsUpdater; fills: readonly string[] } {
  const deliveredStamp = deliveredSettings(delivered).addedWithVersion;

  if (isStamp(deliveredStamp)) {
    const keep: ContextSettingsUpdater = (current) =>
      isStamp(current.addedWithVersion) ? undefined : { ...current, [STAMP_PATH]: deliveredStamp };

    return { update: keep, fills: [STAMP_PATH] };
  }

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
