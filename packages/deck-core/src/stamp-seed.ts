/**
 * The `addedWithVersion` stamp as a seed (#1794): one pure rule, used by
 * `BaseAction.stampAddedWithVersion` through `seedSettings`, and by the
 * action-test fake base from `@iracedeck/deck-core/testing`, so there is no
 * copy of it to keep equal.
 *
 * Design record: docs/superpowers/specs/2026-11-29-issue-1794-settings-writes-onto-newest.md (§1).
 */
import { type ContextSettingsUpdater, deliveredSettings } from "./context-settings.js";

/**
 * The seed that stamps a context with the plugin version it was added under.
 *
 * Eligibility is decided once, on `delivered` (the event's `payload.settings`;
 * anything that is not a settings object counts as `{}`): `null` when it
 * already holds a truthy `addedWithVersion`, since a stamped context needs no
 * seed. Otherwise the updater, run on the newest record, returns `undefined`
 * while the record already holds a stamp, and else the record with
 * `addedWithVersion: version` added and `extra`'s fields applied in the same
 * write (`extra(stamped) ?? stamped`): `firstAppearanceUpdate`'s fields
 * (#1840), which are therefore written only with the stamp and re-run
 * whenever a held stamp is re-written.
 *
 * Pure, and logs nothing: a caller that must survive a throw from `extra`
 * wraps it before passing it in. Through `seedSettings` the result is checked
 * add-only, `extra`'s fields included.
 *
 * @param delivered - The settings the host delivered with the event
 * @param version - The `addedWithVersion` to stamp
 * @param extra - Fields to add in the stamp's own write, run onto the stamped settings
 */
export function stampSeed(
  delivered: unknown,
  version: string,
  extra?: ContextSettingsUpdater,
): ContextSettingsUpdater | null {
  if (deliveredSettings(delivered).addedWithVersion) return null;

  return (current) => {
    if (current.addedWithVersion) return undefined;

    const stamped = { ...current, addedWithVersion: version };

    return extra?.(stamped) ?? stamped;
  };
}
