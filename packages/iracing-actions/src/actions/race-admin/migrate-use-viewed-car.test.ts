import { describe, expect, it } from "vitest";

import { migrateUseViewedCarToDriverTarget } from "./migrate-use-viewed-car.js";

describe("migrateUseViewedCarToDriverTarget", () => {
  it("maps useViewedCar=true to driverTarget=viewed-car and drops the legacy key", () => {
    const result = migrateUseViewedCarToDriverTarget({ useViewedCar: true });

    expect(result.changed).toBe(true);
    expect(result.migrated).toEqual({ driverTarget: "viewed-car" });
    expect(result.migrated.useViewedCar).toBeUndefined();
  });

  it("maps useViewedCar=false to driverTarget=specific and drops the legacy key", () => {
    const result = migrateUseViewedCarToDriverTarget({ useViewedCar: false });

    expect(result.changed).toBe(true);
    expect(result.migrated).toEqual({ driverTarget: "specific" });
    expect(result.migrated.useViewedCar).toBeUndefined();
  });

  it('treats string "true" as truthy (sdpi-checkbox stores booleans as strings)', () => {
    const result = migrateUseViewedCarToDriverTarget({ useViewedCar: "true" });

    expect(result.changed).toBe(true);
    expect(result.migrated.driverTarget).toBe("viewed-car");
    expect(result.migrated.useViewedCar).toBeUndefined();
  });

  it("treats other string values as falsy and maps to specific", () => {
    const result = migrateUseViewedCarToDriverTarget({ useViewedCar: "false" });

    expect(result.changed).toBe(true);
    expect(result.migrated.driverTarget).toBe("specific");
  });

  it("preserves other settings keys during migration", () => {
    const result = migrateUseViewedCarToDriverTarget({
      mode: "black-flag",
      useViewedCar: false,
      carNumber: "42",
      penaltyValue: "30",
    });

    expect(result.changed).toBe(true);
    expect(result.migrated).toEqual({
      mode: "black-flag",
      driverTarget: "specific",
      carNumber: "42",
      penaltyValue: "30",
    });
  });

  it("does not change settings that already use driverTarget", () => {
    const result = migrateUseViewedCarToDriverTarget({ driverTarget: "viewed-car" });

    expect(result.changed).toBe(false);
    expect(result.migrated).toEqual({ driverTarget: "viewed-car" });
  });

  it("keeps driverTarget when both keys are present (already-migrated wins)", () => {
    const result = migrateUseViewedCarToDriverTarget({
      driverTarget: "type-in-chat",
      useViewedCar: true,
    });

    expect(result.changed).toBe(false);
    expect(result.migrated.driverTarget).toBe("type-in-chat");
  });

  it("handles empty raw settings", () => {
    const result = migrateUseViewedCarToDriverTarget({});

    expect(result.changed).toBe(false);
    expect(result.migrated).toEqual({});
  });

  it("backfills viewed-car for a key added before 1.15.0 that never wrote useViewedCar", () => {
    // Pre-#491 button: the user never toggled the "Use Viewed Car" checkbox, so
    // useViewedCar was never persisted to Stream Deck storage. A stamp below
    // 1.15.0 proves the key was added under the old viewed-car default —
    // preserve that intent rather than flipping to the "type-in-chat" default.
    const result = migrateUseViewedCarToDriverTarget({
      mode: "dq-driver",
      addedWithVersion: "1.14.0",
    });

    expect(result.changed).toBe(true);
    expect(result.migrated).toEqual({
      mode: "dq-driver",
      addedWithVersion: "1.14.0",
      driverTarget: "viewed-car",
    });
  });

  it.each(["0.0.0", "1.13.1", "1.14.9", "1.15.0-rc.0", "1.15.0-rc.1"])(
    "treats a key stamped %s (below 1.15.0) as implicit legacy",
    (addedWithVersion) => {
      const result = migrateUseViewedCarToDriverTarget({ mode: "dq-driver", addedWithVersion });

      expect(result.changed).toBe(true);
      expect(result.migrated.driverTarget).toBe("viewed-car");
    },
  );

  it.each(["1.15.0", "1.15.1", "1.16.0", "3.10.0", "3.10.0-dev.1"])(
    "keeps the type-in-chat default for a key stamped %s (#1817)",
    (addedWithVersion) => {
      // The PI never stores the driverTarget default, so a key added at or
      // after 1.15.0 reaches every later settings event with its stamp and no
      // driverTarget. That must not read as a pre-#491 key.
      const result = migrateUseViewedCarToDriverTarget({ mode: "dq-driver", addedWithVersion });

      expect(result.changed).toBe(false);
      expect(result.migrated).toEqual({ mode: "dq-driver", addedWithVersion });
    },
  );

  it("never backfills a post-1.15.0 key, however many settings events it sees (#1817)", () => {
    let settings: Record<string, unknown> = { mode: "dq-driver", addedWithVersion: "3.10.0" };

    for (let event = 0; event < 3; event++) {
      const { migrated, changed } = migrateUseViewedCarToDriverTarget(settings);

      expect(changed).toBe(false);
      settings = { ...migrated, mode: event % 2 === 0 ? "black-flag" : "dq-driver" };
    }

    expect(settings).not.toHaveProperty("driverTarget");
  });

  it.each([["not-a-version"], [""], [115], [null], [true]])(
    "does not treat an unparsable stamp (%j) as implicit legacy",
    (addedWithVersion) => {
      const result = migrateUseViewedCarToDriverTarget({ mode: "dq-driver", addedWithVersion });

      expect(result.changed).toBe(false);
      expect(result.migrated).toEqual({ mode: "dq-driver", addedWithVersion });
    },
  );

  it.each([["viewed-car"], ["specific"], ["type-in-chat"]])(
    "never touches an explicit driverTarget (%s), whatever the stamp",
    (driverTarget) => {
      for (const addedWithVersion of ["1.14.0", "3.10.0"]) {
        const result = migrateUseViewedCarToDriverTarget({ driverTarget, addedWithVersion });

        expect(result.changed).toBe(false);
        expect(result.migrated).toEqual({ driverTarget, addedWithVersion });
      }
    },
  );

  it("does not backfill for a fresh button (no addedWithVersion, no useViewedCar)", () => {
    // Brand-new button placed under the new build — let the schema default
    // ("type-in-chat") apply rather than backfilling viewed-car.
    const result = migrateUseViewedCarToDriverTarget({});

    expect(result.changed).toBe(false);
    expect(result.migrated).toEqual({});
  });

  it("explicit useViewedCar wins over addedWithVersion-based backfill", () => {
    // Even when addedWithVersion is present, if the user explicitly toggled
    // useViewedCar=false, that explicit choice must be preserved as "specific"
    // — not overwritten with the implicit-legacy "viewed-car" backfill.
    const result = migrateUseViewedCarToDriverTarget({
      addedWithVersion: "1.14.0",
      useViewedCar: false,
      carNumber: "42",
    });

    expect(result.changed).toBe(true);
    expect(result.migrated.driverTarget).toBe("specific");
    expect(result.migrated.useViewedCar).toBeUndefined();
  });

  it("handles null and undefined raw settings", () => {
    expect(migrateUseViewedCarToDriverTarget(null)).toEqual({ migrated: {}, changed: false });
    expect(migrateUseViewedCarToDriverTarget(undefined)).toEqual({ migrated: {}, changed: false });
  });

  it("handles non-object raw settings (string, number, boolean)", () => {
    expect(migrateUseViewedCarToDriverTarget("string").changed).toBe(false);
    expect(migrateUseViewedCarToDriverTarget(42).changed).toBe(false);
    expect(migrateUseViewedCarToDriverTarget(true).changed).toBe(false);
  });
});
