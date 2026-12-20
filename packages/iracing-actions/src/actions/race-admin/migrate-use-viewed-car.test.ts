import { describe, expect, it } from "vitest";

import {
  isUnstampedLegacyKey,
  migrateUnstampedLegacyKey,
  migrateUseViewedCarToDriverTarget,
  unstampedLegacyDriverTargetFields,
} from "./migrate-use-viewed-car.js";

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

  it("backfills viewed-car for a key added before #491 that never wrote useViewedCar", () => {
    // Pre-#491 button: the user never toggled the "Use Viewed Car" checkbox, so
    // useViewedCar was never persisted to Stream Deck storage. A stamp below
    // 1.15.0-rc.1 proves the key was added under the old viewed-car default —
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

  it.each(["0.0.0", "1.13.1", "1.14.9", "1.15.0-dev.3", "1.15.0-rc.0"])(
    "treats a key stamped %s (before #491 shipped) as implicit legacy",
    (addedWithVersion) => {
      const result = migrateUseViewedCarToDriverTarget({ mode: "dq-driver", addedWithVersion });

      expect(result.changed).toBe(true);
      expect(result.migrated.driverTarget).toBe("viewed-car");
    },
  );

  it.each(["1.15.0-rc.1", "1.15.0-rc.2", "1.15.0", "1.15.1", "1.16.0", "3.10.0", "3.10.0-dev.1"])(
    "keeps the type-in-chat default for a key stamped %s (#1817)",
    (addedWithVersion) => {
      // The PI never stores the driverTarget default, so a key added at or
      // after 1.15.0-rc.1 reaches every later settings event with its stamp and no
      // driverTarget. That must not read as a pre-#491 key.
      const result = migrateUseViewedCarToDriverTarget({ mode: "dq-driver", addedWithVersion });

      expect(result.changed).toBe(false);
      expect(result.migrated).toEqual({ mode: "dq-driver", addedWithVersion });
    },
  );

  it("never backfills a post-#491 key, however many settings events it sees (#1817)", () => {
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

  describe("isUnstampedLegacyKey (#1817)", () => {
    it.each(["black-flag", "dq-driver", "eol", "remove-driver"])(
      "matches a key made before the stamp existed, in the driver Mode %s",
      (mode) => {
        // 1.3.0–1.12.x stored the Mode but no stamp, and defaulted to Use Viewed Car.
        expect(isUnstampedLegacyKey({ mode, carNumber: "", penaltyValue: "30" })).toBe(true);
      },
    );

    it("does not match a fresh key's first payload, which holds no stored Mode", () => {
      expect(isUnstampedLegacyKey({})).toBe(false);
    });

    it.each(["yellow", "pit-close", "select-car"])(
      "does not match an unstamped key in the non-driver Mode %s",
      (mode) => {
        expect(isUnstampedLegacyKey({ mode })).toBe(false);
      },
    );

    it.each([
      [{ mode: "dq-driver", addedWithVersion: "1.12.0" }],
      [{ mode: "dq-driver", addedWithVersion: "3.10.0" }],
      [{ mode: "dq-driver", driverTarget: "type-in-chat" }],
      [{ mode: "dq-driver", useViewedCar: false }],
    ])("does not match settings that already decide the target: %j", (settings) => {
      expect(isUnstampedLegacyKey(settings)).toBe(false);
    });

    it("treats an empty stamp as no stamp, as the base does", () => {
      expect(isUnstampedLegacyKey({ mode: "dq-driver", addedWithVersion: "" })).toBe(true);
    });

    it.each([["not-a-mode"], ["toString"], [42], [undefined]])("does not match an unknown Mode (%j)", (mode) => {
      expect(isUnstampedLegacyKey({ mode })).toBe(false);
    });

    it.each([[null], [undefined], ["dq-driver"], [42]])("is false for non-object settings (%j)", (raw) => {
      expect(isUnstampedLegacyKey(raw)).toBe(false);
    });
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

describe("migrateUnstampedLegacyKey (#1794)", () => {
  it("backfills viewed-car while neither driverTarget nor useViewedCar is decided, whatever the stamp", () => {
    // The record it runs on holds this appearance's current-version stamp.
    for (const raw of [{ mode: "dq-driver" }, { mode: "dq-driver", addedWithVersion: "3.10.0" }]) {
      expect(migrateUnstampedLegacyKey(raw)).toEqual({
        migrated: { ...raw, driverTarget: "viewed-car" },
        changed: true,
      });
    }
  });

  it("keeps a decided driverTarget", () => {
    expect(migrateUnstampedLegacyKey({ mode: "dq-driver", driverTarget: "specific" })).toEqual({
      migrated: { mode: "dq-driver", driverTarget: "specific" },
      changed: false,
    });
  });

  it("maps an explicit useViewedCar as the plain migration does", () => {
    expect(migrateUnstampedLegacyKey({ mode: "dq-driver", useViewedCar: false })).toEqual({
      migrated: { mode: "dq-driver", driverTarget: "specific" },
      changed: true,
    });
  });

  it("changes nothing on non-object settings", () => {
    for (const raw of [null, undefined, "string", 42]) {
      expect(migrateUnstampedLegacyKey(raw)).toEqual({ migrated: {}, changed: false });
    }
  });
});

describe("unstampedLegacyDriverTargetFields (#1928)", () => {
  /** The updater the builder returns for `delivered`; fails the test when there is none. */
  function updaterFor(delivered: unknown) {
    const fields = unstampedLegacyDriverTargetFields(delivered);

    expect(fields, JSON.stringify(delivered)).toBeDefined();

    return fields!.update;
  }

  it("backfills viewed-car onto the stamped record of an unstamped legacy key, declaring no fills", () => {
    const delivered = { mode: "dq-driver", penaltyValue: "30" };
    const fields = unstampedLegacyDriverTargetFields(delivered);

    expect(fields?.fills).toBeUndefined();
    // The stamp's write runs it on the record the base has just stamped.
    expect(fields?.update({ ...delivered, addedWithVersion: "3.10.0" })).toEqual({
      ...delivered,
      addedWithVersion: "3.10.0",
      driverTarget: "viewed-car",
    });
  });

  it("treats an empty stamp as no stamp, as the base does", () => {
    expect(unstampedLegacyDriverTargetFields({ mode: "dq-driver", addedWithVersion: "" })).toBeDefined();
  });

  it.each([
    ["a fresh key's empty payload", {}],
    ["a fresh key in a Mode that targets no driver", { mode: "yellow" }],
    ["a stamped key", { mode: "dq-driver", addedWithVersion: "1.14.0" }],
    ["a key stamped at the current version", { mode: "dq-driver", addedWithVersion: "3.10.0" }],
    ["an explicit useViewedCar", { mode: "dq-driver", useViewedCar: false }],
    ["an explicit driverTarget", { mode: "dq-driver", driverTarget: "type-in-chat" }],
    ["non-object settings", null],
  ])("adds nothing for %s", (_case, delivered) => {
    expect(unstampedLegacyDriverTargetFields(delivered)).toBeUndefined();
  });

  it.each([
    ["a driverTarget", { mode: "dq-driver", driverTarget: "specific" }],
    ["a type-in-chat driverTarget", { mode: "dq-driver", driverTarget: "type-in-chat" }],
    ["a useViewedCar", { mode: "dq-driver", useViewedCar: false }],
  ])("adds nothing once the record it runs on has gained %s", (_case, record) => {
    const update = updaterFor({ mode: "dq-driver" });
    const stamped = { ...record, addedWithVersion: "3.10.0" };

    expect(update(stamped)).toBeUndefined();
  });

  it("only adds, never changing or dropping a stored value, and leaves its input alone", () => {
    const update = updaterFor({ mode: "dq-driver" });
    const record = Object.freeze({ mode: "black-flag", carNumber: "7", addedWithVersion: "3.10.0" });
    const result = update(record);

    expect(result).toEqual({ ...record, driverTarget: "viewed-car" });
    expect(record).not.toHaveProperty("driverTarget");
    // Once applied, re-running it adds nothing.
    expect(update(result!)).toBeUndefined();
  });
});
