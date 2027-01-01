import { describe, expect, it } from "vitest";

import {
  migrateTireSettings,
  resolveToggleMode,
  tireDefaultsSeed,
  TireServiceSettings,
  tireToggleModeFields,
} from "./tire-service-settings.js";

const CURRENT_VERSION = "9.9.9";
const ALL_FOUR = ["lf", "rf", "lr", "rr"];

describe("resolveToggleMode", () => {
  it("should return explicit toggleMode when set to select", () => {
    expect(resolveToggleMode(TireServiceSettings.parse({ toggleMode: "select", addedWithVersion: "0.0.0" }))).toBe(
      "select",
    );
  });

  it("should return explicit toggleMode when set to toggle", () => {
    expect(resolveToggleMode(TireServiceSettings.parse({ toggleMode: "toggle", addedWithVersion: "1.13.0" }))).toBe(
      "toggle",
    );
  });

  it("should default to toggle for pre-existing instances (0.0.0)", () => {
    expect(resolveToggleMode(TireServiceSettings.parse({ addedWithVersion: "0.0.0" }))).toBe("toggle");
  });

  it("should default to toggle for instances added before 1.13.0", () => {
    expect(resolveToggleMode(TireServiceSettings.parse({ addedWithVersion: "1.12.0" }))).toBe("toggle");
  });

  it("should default to select for instances added at 1.13.0", () => {
    expect(resolveToggleMode(TireServiceSettings.parse({ addedWithVersion: "1.13.0" }))).toBe("select");
  });

  it("should default to select for instances added after 1.13.0", () => {
    expect(resolveToggleMode(TireServiceSettings.parse({ addedWithVersion: "2.0.0" }))).toBe("select");
  });
});

describe("migrateTireSettings", () => {
  it("should pass through when tires key is present", () => {
    const result = migrateTireSettings({ mode: "toggle-tires", tires: ["lf", "rr"] });
    expect(result.tires).toEqual(["lf", "rr"]);
  });

  it("should migrate legacy booleans to tires array", () => {
    const result = migrateTireSettings({ mode: "toggle-tires", lf: true, rf: false, lr: true, rr: false });
    expect(result.tires).toEqual(["lf", "lr"]);
  });

  it("should migrate all true legacy booleans", () => {
    const result = migrateTireSettings({ mode: "toggle-tires", lf: true, rf: true, lr: true, rr: true });
    expect(result.tires).toEqual(["lf", "rf", "lr", "rr"]);
  });

  it("should migrate all false legacy booleans to empty array", () => {
    const result = migrateTireSettings({ mode: "toggle-tires", lf: false, rf: false, lr: false, rr: false });
    expect(result.tires).toEqual([]);
  });

  it("should return defaults for empty settings", () => {
    const result = migrateTireSettings({});
    expect(result.tires).toEqual(["lf", "rf", "lr", "rr"]);
  });

  it("should not migrate when tires key exists even with legacy booleans", () => {
    const result = migrateTireSettings({ tires: ["rr"], lf: true, rf: true, lr: true, rr: true });
    expect(result.tires).toEqual(["rr"]);
  });

  it("should migrate legacy action key to mode field", () => {
    const result = migrateTireSettings({ action: "toggle-tires", tires: ["lf", "rf"] });
    expect(result.mode).toBe("toggle-tires");
    expect((result as Record<string, unknown>).action).toBeUndefined();
  });
});

describe("tireDefaultsSeed and tireToggleModeFields (#1928)", () => {
  /** A stamp the host delivered: the key was placed by a plugin that stamps. */
  const STAMPED = { addedWithVersion: "1.13.0" };

  it("is null when the delivered settings hold both tires and toggleMode", () => {
    expect(tireDefaultsSeed({ tires: ["lf"], toggleMode: "toggle" })).toBeNull();
    expect(tireDefaultsSeed({ tires: [], toggleMode: "select" })).toBeNull();
    expect(tireToggleModeFields({ tires: ["lf"], toggleMode: "toggle" })).toBeUndefined();
    expect(tireToggleModeFields({ toggleMode: "select" })).toBeUndefined();
  });

  it("seeds a fresh key's four tires, and gives it select in the stamp's write", () => {
    expect(tireDefaultsSeed({})?.update({})).toEqual({ tires: ALL_FOUR });
    expect(tireDefaultsSeed(undefined)?.update({})).toEqual({ tires: ALL_FOUR });
    expect(tireToggleModeFields({})?.update({})).toEqual({ toggleMode: "select" });
    expect(tireToggleModeFields(undefined)?.update({})).toEqual({ toggleMode: "select" });
  });

  it("declares toggleMode as its one fill, in the stamp's write and the plain seed", () => {
    expect(tireToggleModeFields({})?.fills).toEqual(["toggleMode"]);
    expect(tireDefaultsSeed(STAMPED)?.fills).toEqual(["toggleMode"]);
  });

  it("carries a legacy key's boolean tires over", () => {
    expect(
      tireDefaultsSeed({
        mode: "toggle-tires",
        lf: true,
        rf: false,
        lr: true,
        rr: false,
        toggleMode: "select",
      })?.update({}),
    ).toEqual({
      tires: ["lf", "lr"],
    });
  });

  it("gives toggle in the stamp's write to a key delivered with data and no stamp, as the stamp rule reads one", () => {
    for (const addedWithVersion of [undefined, null, ""]) {
      const delivered = { mode: "toggle-tires", tires: ["lf"], addedWithVersion };

      expect(tireToggleModeFields(delivered)?.update({}), String(addedWithVersion)).toEqual({ toggleMode: "toggle" });
      // The plain seed leaves an unstamped key's toggleMode to the stamp's write.
      expect(tireDefaultsSeed(delivered), String(addedWithVersion)).toBeNull();
    }
  });

  it("gives select in the plain seed to a key delivered with a stamp, and nothing in the stamp's write", () => {
    const delivered = { mode: "toggle-tires", tires: ["lf"], ...STAMPED };

    expect(tireDefaultsSeed(delivered)?.update({})).toEqual({ toggleMode: "select" });
    expect(tireToggleModeFields(delivered)).toBeUndefined();
  });

  it("decides toggleMode on the delivered settings, not on the stamped record it runs on", () => {
    expect(
      tireToggleModeFields({ mode: "toggle-tires", tires: ["lf"] })?.update({
        mode: "toggle-tires",
        tires: ["lf"],
        addedWithVersion: CURRENT_VERSION,
      }),
    ).toEqual({ mode: "toggle-tires", tires: ["lf"], addedWithVersion: CURRENT_VERSION, toggleMode: "toggle" });
  });

  it("adds only what the record lacks, and nothing once both are there", () => {
    const seed = tireDefaultsSeed(STAMPED);

    expect(seed?.update({ tires: [] })).toEqual({ tires: [], toggleMode: "select" });
    expect(seed?.update({ toggleMode: "toggle" })).toEqual({ toggleMode: "toggle", tires: ALL_FOUR });
    expect(seed?.update({ tires: [], toggleMode: "toggle" })).toBeUndefined();

    const fields = tireToggleModeFields({ mode: "toggle-tires" });

    expect(fields?.update({ toggleMode: "select" })).toBeUndefined();
  });

  // A stored null or "" fails the schema, so the settings parse to defaults and
  // a Toggle Tires press sends the change-all macro; master's appear repaired it.
  describe.each([
    ['""', ""],
    ["null", null],
  ] as const)("a stored toggleMode of %s", (_case, blank) => {
    it("is filled with toggle in the stamp's write for a key delivered with data and no stamp", () => {
      const delivered = { mode: "toggle-tires", tires: ["lf"], toggleMode: blank };
      const fields = tireToggleModeFields(delivered);

      expect(fields?.update({ ...delivered, addedWithVersion: CURRENT_VERSION })).toEqual({
        mode: "toggle-tires",
        tires: ["lf"],
        toggleMode: "toggle",
        addedWithVersion: CURRENT_VERSION,
      });
      expect(fields?.fills).toEqual(["toggleMode"]);
      // The plain seed leaves an unstamped key's toggleMode to the stamp's write, and its tires are there.
      expect(tireDefaultsSeed(delivered)).toBeNull();
    });

    it("is filled with toggle in the stamp's write when it is the only setting delivered, as master filled it", () => {
      expect(tireToggleModeFields({ toggleMode: blank })?.update({ toggleMode: blank })).toEqual({
        toggleMode: "toggle",
      });
    });

    it("is filled with select by the plain seed for a key delivered with a stamp", () => {
      const delivered = { mode: "toggle-tires", tires: ["lf"], toggleMode: blank, ...STAMPED };
      const seed = tireDefaultsSeed(delivered);

      expect(seed?.update(delivered)).toEqual({ ...delivered, toggleMode: "select" });
      expect(seed?.fills).toEqual(["toggleMode"]);
      expect(tireToggleModeFields(delivered)).toBeUndefined();
    });

    it("is filled on the record too, when the PI's change stored one after a set value was delivered", () => {
      expect(tireDefaultsSeed(STAMPED)?.update({ tires: ["lf"], toggleMode: blank })).toEqual({
        tires: ["lf"],
        toggleMode: "select",
      });
      expect(tireToggleModeFields({})?.update({ toggleMode: blank })).toEqual({ toggleMode: "select" });
    });

    it("never replaces a select or toggle the PI wrote before the seed ran", () => {
      const fields = tireToggleModeFields({ mode: "toggle-tires", tires: ["lf"], toggleMode: blank });
      const seed = tireDefaultsSeed({ tires: ["lf"], toggleMode: blank, ...STAMPED });

      for (const chosen of ["select", "toggle"]) {
        expect(fields?.update({ tires: ["lf"], toggleMode: chosen }), chosen).toBeUndefined();
        expect(seed?.update({ tires: ["lf"], toggleMode: chosen }), chosen).toBeUndefined();
      }
    });
  });
});

// Until #1863 the parse fell back to empty settings, and a press sent the change-all macro.
it.each(["", null])(
  "a stored toggleMode of %j is dropped alone, the key stays Toggle Tires on its own tire",
  (blank) => {
    const parsed = migrateTireSettings({ mode: "toggle-tires", tires: ["lf"], toggleMode: blank });

    expect(parsed).toMatchObject({ mode: "toggle-tires", tires: ["lf"] });
    expect(parsed.toggleMode).toBeUndefined();
  },
);
