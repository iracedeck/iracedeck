import { CAR_SELECTOR_PROFILE } from "@iracedeck/deck-core";
import { MAX_SWITCH_POSITION } from "@iracedeck/deck-iracing/car-picks";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import z from "zod";

import { CarNumberField, carPickFields, normalizeCarNumber, PositionField } from "./car-pick-settings.js";

/**
 * Camera Controls' `normalizeCarNumber` before #1806, copied from the merge
 * base (`camera-controls.ts` at origin/master) rather than imported, so the
 * parity checks below compare the shared field with the old one, not with
 * itself.
 */
function oldNormalizeCarNumber(value: unknown): string {
  const stored = typeof value === "string" ? value.trim() : value;

  if (typeof stored === "string" && /^[0-9]+$/.test(stored)) return stored;

  const legacy = typeof stored === "string" || typeof stored === "number" ? Number(stored) : Number.NaN;

  return Number.isSafeInteger(legacy) && legacy >= 0 ? String(legacy) : "0";
}

/** The fields as Camera Controls declared them before #1806, the persisted contract the shared ones must read alike. */
const OLD_FIELDS = {
  position: z.coerce.number().int().min(1).default(1),
  carNumber: z.preprocess(oldNormalizeCarNumber, z.string()).default("0"),
  focusSelectorProfile: z.string().default(CAR_SELECTOR_PROFILE),
  _deviceProfiles: z.array(z.union([z.string(), z.object({ name: z.string(), label: z.string() })])).optional(),
};

const Shared = z.object(carPickFields);
const Old = z.object(OLD_FIELDS);

describe("car-pick-settings (#1806)", () => {
  it("carries exactly the car picks' four keys", () => {
    expect(Object.keys(carPickFields).sort()).toEqual([
      "_deviceProfiles",
      "carNumber",
      "focusSelectorProfile",
      "position",
    ]);
  });

  it("defaults like the old fields", () => {
    expect(Shared.parse({})).toEqual(Old.parse({}));
    expect(Shared.parse({})).toEqual({ position: 1, carNumber: "0", focusSelectorProfile: CAR_SELECTOR_PROFILE });
  });

  it.each([
    ["a stored position", { position: 3 }],
    ["a position stored as text", { position: "12" }],
    ["a car number with leading zeros", { carNumber: "007" }],
    ["a car number stored as a number by a build before #1353", { carNumber: 7 }],
    ["a car number with spaces around it", { carNumber: " 42 " }],
    ["a car number text the pre-#1353 schema read as a number", { carNumber: "7.0" }],
    ["a car number text the pre-#1353 schema refused", { carNumber: "#007" }],
    ["an empty car number", { carNumber: "" }],
    ["a car number that is not text or a number", { carNumber: null }],
    ["a device-suffixed selector profile", { focusSelectorProfile: "iRaceDeck Car Selector XL" }],
    [
      "the pushed device profiles, both shapes",
      { _deviceProfiles: ["Legacy", { name: "iRaceDeck Car Selector", label: "Car Selector" }] },
    ],
  ])("reads %s exactly as the old fields did", (_name, stored) => {
    expect(Shared.parse(stored)).toEqual(Old.parse(stored));
  });

  describe("position", () => {
    it.each([0, -2, 1.5, "abc", null, {}])(
      "reads the junk value %j as 1, where the old field failed the parse",
      (stored) => {
        expect(Old.safeParse({ position: stored }).success).toBe(false);
        expect(PositionField.parse(stored)).toBe(1);
      },
    );

    it("keeps the other fields of a key whose position is junk", () => {
      expect(Shared.parse({ position: "junk", carNumber: "42" })).toMatchObject({ position: 1, carNumber: "42" });
    });

    it("keeps a stored position above what iRacing's broadcast carries, never reading it as P1 (#1840)", () => {
      // The press refuses it (`canSwitchByPosition`); the parse must not rewrite it.
      expect(PositionField.parse(MAX_SWITCH_POSITION + 1)).toBe(MAX_SWITCH_POSITION + 1);
      expect(PositionField.parse("65537")).toBe(65_537);
    });
  });

  describe("Focus Select Car's fields", () => {
    it.each([42, null, {}, ["x"]])(
      "reads a focusSelectorProfile of %j as the default, never failing the parse",
      (stored) => {
        expect(Old.safeParse({ focusSelectorProfile: stored }).success).toBe(false);
        expect(Shared.parse({ focusSelectorProfile: stored, carNumber: "7" })).toMatchObject({
          focusSelectorProfile: CAR_SELECTOR_PROFILE,
          carNumber: "7",
        });
      },
    );

    it.each(["list", 3, [1, 2], [{ name: "a" }]])(
      "reads a _deviceProfiles of %j as none, never failing the parse",
      (stored) => {
        expect(Old.safeParse({ _deviceProfiles: stored }).success).toBe(false);
        expect(Shared.parse({ _deviceProfiles: stored, position: 3 })).toMatchObject({
          _deviceProfiles: undefined,
          position: 3,
        });
      },
    );

    it("keeps a stored list and profile of the right shape", () => {
      const stored = { focusSelectorProfile: "Mine", _deviceProfiles: ["A", { name: "B", label: "Bee" }] };

      expect(Shared.parse(stored)).toMatchObject(stored);
    });
  });

  describe("carNumber (#1353)", () => {
    it("keeps the leading zeros of a typed number", () => {
      expect(CarNumberField.parse("007")).toBe("007");
      expect(CarNumberField.parse("07")).toBe("07");
      expect(CarNumberField.parse("7")).toBe("7");
    });

    it("reads a stored number as its digits", () => {
      expect(CarNumberField.parse(42)).toBe("42");
      expect(CarNumberField.parse(0)).toBe("0");
    });

    it("defaults to 0 when nothing is stored", () => {
      expect(CarNumberField.parse(undefined)).toBe("0");
      expect(CarNumberField.parse("")).toBe("0");
      expect(CarNumberField.parse("   ")).toBe("0");
      expect(CarNumberField.parse(null)).toBe("0");
    });

    // The schema #1353 replaced; a key saved before it can hold anything a text field accepts.
    const legacy = z.coerce.number().int().min(0).default(0);

    it.each(["7.0", "1e2", "0x10", "+7", "7."])(
      "reads the stored text %s as the number the old schema read",
      (stored) => {
        expect(normalizeCarNumber(stored)).toBe(String(legacy.parse(stored)));
      },
    );

    it.each(["07a", "#007", "abc", "7.5", "-3", "1e999"])("reads %s, which the old schema refused, as 0", (stored) => {
      expect(legacy.safeParse(stored).success).toBe(false);
      expect(normalizeCarNumber(stored)).toBe("0");
    });

    it("reads a number that was never a valid setting as 0", () => {
      expect(normalizeCarNumber(-3)).toBe("0");
      expect(normalizeCarNumber(7.5)).toBe("0");
      expect(normalizeCarNumber(Number.NaN)).toBe("0");
      expect(normalizeCarNumber(true)).toBe("0");
      expect(normalizeCarNumber({})).toBe("0");
    });
  });

  it("stays sim-free: zod and deck-core only, no relative import", () => {
    const source = readFileSync(join(import.meta.dirname, "car-pick-settings.ts"), "utf-8");
    const specifiers = [...source.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)["']([^"']+)["']/g)].map((m) => m[1]);

    expect(specifiers.sort()).toEqual(["@iracedeck/deck-core", "zod"]);
  });
});
