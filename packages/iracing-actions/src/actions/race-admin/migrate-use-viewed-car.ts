import type { FirstAppearanceFields } from "@iracedeck/deck-core";
import { lt, valid } from "semver";

import { RACE_ADMIN_MODE_META } from "./race-admin-modes.js";

/**
 * The first published build whose Race Admin has `driverTarget` and defaults
 * to Type in Chat (#491): 1.15.0-rc.0 shipped without it, 1.15.0-rc.1 with it,
 * no plain 1.15.0 was tagged and 1.15.1 was the first stable. Under semver a
 * pre-release sorts below its release, so the cutoff is rc.1 itself, not
 * 1.15.0, which would read rc.1 keys as legacy. Development builds made
 * between #491 and the rc.1 bump also stamped 1.15.0-rc.0 and stay legacy:
 * no version can tell them apart.
 */
const DRIVER_TARGET_INTRODUCED = "1.15.0-rc.1";

/**
 * Whether a key's `addedWithVersion` stamp proves it was added before
 * {@link DRIVER_TARGET_INTRODUCED}, under the old "Use Viewed Car" default.
 */
function predatesDriverTarget(addedWithVersion: unknown): boolean {
  return (
    typeof addedWithVersion === "string" &&
    valid(addedWithVersion) !== null &&
    lt(addedWithVersion, DRIVER_TARGET_INTRODUCED)
  );
}

/**
 * Whether the settings a key appeared with belong to a key made before the
 * `addedWithVersion` stamp existed (1.3.0–1.12.x), under the old "Use Viewed
 * Car" default (#1817): no stamp, no `driverTarget`, no `useViewedCar`, and a
 * stored Mode that targets a driver.
 *
 * Only an appearance's payload is judged, before `BaseAction` stamps the key:
 * afterwards the stamp is the current version and the key reads as new. A
 * fresh key's first payload holds no stored Mode (the PI has not written yet),
 * so it never matches; the Mode test is also what makes the backfill matter,
 * since only a driver Mode reads `driverTarget`. The same rule as Tire
 * Service's `isPreExisting` (settings present, no stamp).
 */
export function isUnstampedLegacyKey(raw: unknown): boolean {
  if (!raw || typeof raw !== "object") return false;

  const record = raw as Record<string, unknown>;

  if (record.addedWithVersion || record.driverTarget !== undefined || record.useViewedCar !== undefined) return false;

  const mode = record.mode;

  return (
    typeof mode === "string" &&
    Object.hasOwn(RACE_ADMIN_MODE_META, mode) &&
    RACE_ADMIN_MODE_META[mode as keyof typeof RACE_ADMIN_MODE_META].needsDriver
  );
}

/**
 * One-shot in-place migration helper for the race-admin action's
 * `useViewedCar` boolean → `driverTarget` enum rename (issue #491).
 *
 * Three cases:
 *
 * 1. **Already migrated** (`driverTarget` present): no-op.
 * 2. **Explicit legacy** (`useViewedCar` present): map `true` → `"viewed-car"`,
 *    `false` → `"specific"`, then drop the legacy key.
 * 3. **Implicit legacy** (`useViewedCar` absent, `addedWithVersion` below
 *    {@link DRIVER_TARGET_INTRODUCED}): the button was added under a build whose
 *    default was "Use Viewed Car". Stream Deck only persists settings the user
 *    has touched or that the action has explicitly written, so an unchanged
 *    pre-#491 button's saved bytes contain no `useViewedCar` even though the
 *    user's intent was viewed-car. Backfill `driverTarget: "viewed-car"` so the
 *    `"type-in-chat"` default doesn't silently override their prior behavior.
 *
 * Every other key without `driverTarget` falls through unchanged so Zod's
 * `"type-in-chat"` default applies: a fresh button (no `addedWithVersion` yet),
 * and a button added at or after 1.15.0-rc.1 (#1817). The PI never stores the
 * `driverTarget` default, so a new key's own stamp must not make it read as
 * legacy, or it would flip to viewed-car on its next settings event. A stamp
 * that is not a valid semver version is not treated as legacy either: the base
 * only ever writes the plugin version, so nothing proves such a key predates
 * #491.
 *
 * A key made before the stamp existed (1.3.0–1.12.x) is stamped with the
 * current version on its first appearance under a newer build, so this
 * function cannot tell it from a new key. {@link isUnstampedLegacyKey} judges
 * that case on the appearance's own payload, before the stamp, and
 * {@link unstampedLegacyDriverTargetFields} backfills it in the stamp's own
 * write, so this rename is the only migration Race Admin writes.
 *
 * Returns `{ migrated, changed }`, the shape deck-core's `migrationUpdate`
 * takes (#1794): it gates the write on the delivered settings and applies it
 * onto the newest record, so this stays pure. Safe on non-object inputs.
 *
 * Mirrors the pattern of `migrateLegacyActionToMode` in `@iracedeck/deck-core`.
 */
export function migrateUseViewedCarToDriverTarget(raw: unknown): {
  migrated: Record<string, unknown>;
  changed: boolean;
} {
  if (!raw || typeof raw !== "object") return { migrated: {}, changed: false };

  const record = raw as Record<string, unknown>;

  // Case 1: already migrated — preserve as-is (a leftover `useViewedCar`, if any,
  // is left alone since the persist-on-appear flow will rewrite this record on
  // the next legacy-touching event).
  if (record.driverTarget !== undefined) {
    return { migrated: { ...record }, changed: false };
  }

  // Case 2: explicit legacy boolean — map and drop the legacy key.
  if (record.useViewedCar !== undefined) {
    const { useViewedCar, ...rest } = record;
    const isViewed = useViewedCar === true || useViewedCar === "true";

    return {
      migrated: { ...rest, driverTarget: isViewed ? "viewed-car" : "specific" },
      changed: true,
    };
  }

  // Case 3: implicit legacy — a button added before #491 that never wrote
  // useViewedCar. Backfill viewed-car to preserve prior intent.
  if (predatesDriverTarget(record.addedWithVersion)) {
    return {
      migrated: { ...record, driverTarget: "viewed-car" },
      changed: true,
    };
  }

  // Fresh or post-#491 button — let Zod's default apply.
  return { migrated: { ...record }, changed: false };
}

/**
 * The `driverTarget: "viewed-car"` backfill of a key {@link isUnstampedLegacyKey}
 * judged legacy on `delivered` (the settings the host delivered with
 * `willAppear`), as the fields of the `addedWithVersion` stamp's own write
 * (#1817, #1928), for `firstAppearanceUpdate`: `undefined` for any other key.
 *
 * It is not a migration but a stamp field. It only adds, so it is a seed in
 * effect, and it is judged by the stamp: written apart, after
 * `super.onWillAppear`, it is dropped when the appearance ends while the
 * stamp's send is awaited (#1824), the host keeps the stamp alone, and the
 * next appearance reads the key as new, so it would act on Type in Chat for
 * good. In the stamp's write the two land together.
 *
 * The updater adds `driverTarget` only while the record's `driverTarget` and
 * `useViewedCar` are both `undefined`, so a newer change that decides either
 * wins (an explicit `useViewedCar` is the rename's to map); it declares no
 * `fills`. Pure and add-only, as the stamp's held seed requires.
 */
export function unstampedLegacyDriverTargetFields(delivered: unknown): FirstAppearanceFields | undefined {
  if (!isUnstampedLegacyKey(delivered)) return undefined;

  return {
    update: (current) =>
      current.driverTarget === undefined && current.useViewedCar === undefined
        ? { ...current, driverTarget: "viewed-car" }
        : undefined,
  };
}

/**
 * The settings an unstamped legacy key reads as, for parsing only (#1817,
 * #1928): {@link migrateUseViewedCarToDriverTarget} where that changes the
 * settings, else {@link unstampedLegacyDriverTargetFields}' backfill of
 * `driverTarget: "viewed-car"` while neither `driverTarget` nor `useViewedCar`
 * is decided. It reads no stamp: the record it is applied to already holds
 * this appearance's, at the current version, which reads as a new key, so the
 * payload predicate is what chose it.
 *
 * Never written: the backfill rides the stamp's write. Race Admin's
 * `onWillAppear` parses through it because that write can be parked behind
 * newer settings, leaving the record without the field while the handler
 * reads it. Safe on non-object inputs.
 */
export function migrateUnstampedLegacyKey(raw: unknown): {
  migrated: Record<string, unknown>;
  changed: boolean;
} {
  const result = migrateUseViewedCarToDriverTarget(raw);

  if (result.changed || !raw || typeof raw !== "object") return result;

  const record = raw as Record<string, unknown>;

  if (record.driverTarget !== undefined || record.useViewedCar !== undefined) return result;

  return { migrated: { ...record, driverTarget: "viewed-car" }, changed: true };
}
