import { lt, valid } from "semver";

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
 * and a button added at or after 1.15.0 (#1817). The PI never stores the
 * `driverTarget` default, so a new key's own stamp must not make it read as
 * legacy, or it would flip to viewed-car on its next settings event. A stamp
 * that is not a valid semver version is not treated as legacy either: the base
 * only ever writes the plugin version, so nothing proves such a key predates
 * #491. Pre-release stamps of 1.15.0 (`1.15.0-rc.x`) sort below it and stay
 * legacy, as they were before #1817.
 *
 * Returns `{ migrated, changed }` so callers can decide whether to persist via
 * `ev.action.setSettings(migrated)`. Safe on non-object inputs.
 *
 * Mirrors the pattern of `migrateLegacyActionToMode` in `@iracedeck/deck-core`.
 */
/** The first release whose Race Admin has `driverTarget` and defaults to Type in Chat (#491). */
const DRIVER_TARGET_INTRODUCED = "1.15.0";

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

  // Case 3: implicit legacy — a button added before 1.15.0 that never wrote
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
