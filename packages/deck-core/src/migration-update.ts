/**
 * A settings migration as a write onto the newest settings (#1794).
 *
 * Design record: docs/superpowers/specs/2026-11-29-issue-1794-settings-writes-onto-newest.md (§1).
 */
import type { ContextSettingsUpdater } from "./context-settings.js";

/**
 * A settings migration: rewrites or deletes stored values of `raw`, returning
 * the migrated settings and whether anything changed. The shape the
 * iracing-actions `migrate-*.ts` modules return.
 */
export type SettingsMigration = (raw: unknown) => { migrated: Record<string, unknown>; changed: boolean };

/**
 * The write a migration makes, gated on the settings the host delivered and
 * applied onto the newest record (#1794).
 *
 * Whether the migration applies is decided once, on `delivered`: `null` when
 * `migrate(delivered).changed` is false, so a fresh key's empty payload, or a
 * payload that is already migrated, writes nothing, whatever the record
 * holds. Otherwise the updater applies `migrate` to the record it runs on:
 * `migrated` when that still changes something, `undefined` once the record
 * no longer needs it (a newer change, or an echo of this write, already
 * carries it).
 *
 * A caller passes its own event's `ev.payload.settings`, from the handlers it
 * migrates in, and writes `if (update) await this.updateSettings(ev, update)`.
 *
 * **The invariant `migrate` must keep: a plugin write never changes its
 * answer.** For every delivered payload,
 * `migrate(delivered).changed === migrate(delivered + the plugin's writes).changed`,
 * where the plugin's writes are the `addedWithVersion` stamp at the current
 * version and that action's seeded keys, each added only where `delivered`
 * lacks it. `migrate` may read a plugin-written key (a version rule reading
 * the stamp, which is never older than the current version), but must not
 * answer differently because of one: the record it re-runs on holds those
 * writes, and the eligibility decided on `delivered` must still hold there.
 *
 * @param delivered - The settings the host delivered with the event being handled
 * @param migrate - The migration, pure: it may run again on newer settings
 */
export function migrationUpdate(delivered: unknown, migrate: SettingsMigration): ContextSettingsUpdater | null {
  if (!migrate(delivered).changed) return null;

  return (current) => {
    const result = migrate(current);

    return result.changed ? result.migrated : undefined;
  };
}
