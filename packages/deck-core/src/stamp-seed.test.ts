import { describe, expect, it, vi } from "vitest";

import type { ContextSettingsUpdater } from "./context-settings.js";
import { stampSeed } from "./stamp-seed.js";

/** `stampSeed`'s updater. */
function stampUpdate(...args: Parameters<typeof stampSeed>): ContextSettingsUpdater {
  return stampSeed(...args).update;
}

describe("stampSeed (#1794)", () => {
  describe("a payload delivered with a stamp (#1927)", () => {
    it.each([
      ["a version string", "1.0.0"],
      ["any other value", 1],
      ["zero, which is no fill value", 0],
      ["false", false],
    ])(
      "keeps a delivered stamp of %s: restored, never the current version, while the record lacks one",
      (_c, stamp) => {
        const update = stampUpdate({ mode: "a", addedWithVersion: stamp }, "3.11.0");

        expect(update({ mode: "pi" })).toEqual({ mode: "pi", addedWithVersion: stamp });
      },
    );

    it.each([
      ["an empty string", ""],
      ["null", null],
    ])("fills a record stamp of %s with the delivered stamp", (_c, stored) => {
      const update = stampUpdate({ addedWithVersion: "1.0.0" }, "3.11.0");

      expect(update({ mode: "a", addedWithVersion: stored })).toEqual({ mode: "a", addedWithVersion: "1.0.0" });
    });

    it("writes nothing while the record still holds a stamp", () => {
      const update = stampUpdate({ addedWithVersion: "1.0.0" }, "3.11.0");

      expect(update({ mode: "a", addedWithVersion: "1.0.0" })).toBeUndefined();
      expect(update({ addedWithVersion: 0 })).toBeUndefined();
    });

    it("declares addedWithVersion alone and never runs extra: a stamped context is not new", () => {
      const extra = vi.fn<ContextSettingsUpdater>((s) => ({ ...s, dial: { mode: "camera" } }));
      const onExtraFault = vi.fn();
      const seed = stampSeed(
        { addedWithVersion: "1.0.0" },
        "3.11.0",
        { update: extra, fills: ["dial.mode"] },
        onExtraFault,
      );

      expect(seed.fills).toEqual(["addedWithVersion"]);
      expect(seed.update({ dial: { mode: "" } })).toEqual({ dial: { mode: "" }, addedWithVersion: "1.0.0" });
      expect(extra).not.toHaveBeenCalled();
      expect(onExtraFault).not.toHaveBeenCalled();
    });
  });

  it.each([
    ["an empty payload", {}],
    ["a payload without a stamp", { mode: "a" }],
    ["a payload with an empty stamp", { addedWithVersion: "" }],
    ["a payload with a null stamp", { addedWithVersion: null }],
    ["undefined", undefined],
    ["null", null],
    ["an array", ["addedWithVersion"]],
    ["a primitive", "addedWithVersion"],
  ])("stamps the current version for %s", (_case, delivered) => {
    expect(stampSeed(delivered, "3.11.0").update({ mode: "a" })).toEqual({ mode: "a", addedWithVersion: "3.11.0" });
  });

  it("adds the stamp while the record lacks it, onto the record rather than the payload", () => {
    const update = stampUpdate({ mode: "stale" }, "3.11.0");

    expect(update({ mode: "newer" })).toEqual({ mode: "newer", addedWithVersion: "3.11.0" });
  });

  it.each([
    ["an empty string", ""],
    ["null", null],
  ])("fills a record stamp of %s, which counts as none (#1927)", (_case, stored) => {
    const update = stampUpdate({ addedWithVersion: stored }, "3.11.0");

    expect(update({ mode: "a", addedWithVersion: stored })).toEqual({ mode: "a", addedWithVersion: "3.11.0" });
  });

  it("returns undefined once the record holds a stamp, whatever its version", () => {
    const update = stampUpdate({}, "3.11.0");

    expect(update({ addedWithVersion: "3.11.0" })).toBeUndefined();
    expect(update({ addedWithVersion: "1.0.0" })).toBeUndefined();
  });

  it.each([
    ["zero", 0],
    ["false", false],
  ])(
    "returns undefined for a record stamp of %s, never stamping over a value it may not fill (#1927)",
    (_c, stored) => {
      const update = stampUpdate({}, "3.11.0");

      expect(update({ mode: "a", addedWithVersion: stored })).toBeUndefined();
    },
  );

  describe("its fill paths (#1927)", () => {
    it("declares addedWithVersion alone without extra", () => {
      expect(stampSeed({}, "3.11.0").fills).toEqual(["addedWithVersion"]);
    });

    it("declares addedWithVersion alone for an extra that declares none", () => {
      expect(stampSeed({}, "3.11.0", { update: () => undefined }).fills).toEqual(["addedWithVersion"]);
    });

    it("declares addedWithVersion, then the paths extra declares", () => {
      expect(stampSeed({}, "3.11.0", { update: () => undefined, fills: ["dial.mode"] }).fills).toEqual([
        "addedWithVersion",
        "dial.mode",
      ]);
    });
  });

  it("applies extra's fields in the same write, onto the stamped settings", () => {
    const extra = vi.fn<ContextSettingsUpdater>((s) => ({ ...s, dial: { mode: "camera" } }));
    const update = stampUpdate({}, "3.11.0", { update: extra });

    expect(update({ mode: "a" })).toEqual({ mode: "a", addedWithVersion: "3.11.0", dial: { mode: "camera" } });
    expect(extra).toHaveBeenCalledExactlyOnceWith({ mode: "a", addedWithVersion: "3.11.0" });
  });

  it("writes the stamp alone when extra adds nothing", () => {
    const update = stampUpdate({}, "3.11.0", { update: () => undefined });

    expect(update({ mode: "a" })).toEqual({ mode: "a", addedWithVersion: "3.11.0" });
  });

  it("runs extra only when the stamp is written", () => {
    const extra = vi.fn<ContextSettingsUpdater>(() => undefined);
    const update = stampUpdate({}, "3.11.0", { update: extra });

    update({ addedWithVersion: "3.11.0" });

    expect(extra).not.toHaveBeenCalled();
  });

  it("never mutates the record it is handed", () => {
    const record = Object.freeze({ mode: "a" });

    expect(stampUpdate({}, "3.11.0")(record)).not.toBe(record);
    expect(record).toEqual({ mode: "a" });
  });

  it("writes the stamp alone when extra throws, and says why", () => {
    const error = new Error("extra broke");
    const onExtraFault = vi.fn();
    const update = stampUpdate(
      {},
      "3.11.0",
      {
        update: () => {
          throw error;
        },
      },
      onExtraFault,
    );

    expect(update({ mode: "a" })).toEqual({ mode: "a", addedWithVersion: "3.11.0" });
    expect(onExtraFault).toHaveBeenCalledExactlyOnceWith({ kind: "threw", error });
  });

  it.each([
    ["changes a stored value", { mode: "a" }, (s: Record<string, unknown>) => ({ ...s, mode: "forced", x: 1 }), "mode"],
    [
      "changes a nested value",
      { dial: { mode: "orbit" } },
      (s: Record<string, unknown>) => ({ ...s, dial: { mode: "camera" } }),
      "dial.mode",
    ],
    ["drops a stored key", { mode: "a", keep: 1 }, (s: Record<string, unknown>) => ({ mode: s.mode }), "keep"],
    [
      "fills an empty value at a path it does not declare",
      { dial: { mode: "" } },
      (s: Record<string, unknown>) => ({ ...s, dial: { mode: "camera" } }),
      "dial.mode",
    ],
  ])(
    "writes the stamp alone when extra %s, and names the path (#1840: only its fields are lost)",
    (_case, record, extra, path) => {
      const onExtraFault = vi.fn();
      const update = stampUpdate({}, "3.11.0", { update: extra as ContextSettingsUpdater }, onExtraFault);

      expect(update(record)).toEqual({ ...record, addedWithVersion: "3.11.0" });
      expect(onExtraFault).toHaveBeenCalledExactlyOnceWith({ kind: "changed", path });
    },
  );

  it.each([
    ["an empty string", ""],
    ["null", null],
  ])("applies extra's fields when they fill a declared path holding %s (#1927)", (_case, stored) => {
    const onExtraFault = vi.fn();
    const update = stampUpdate(
      {},
      "3.11.0",
      { update: (s) => ({ ...s, dial: { mode: "camera" } }), fills: ["dial.mode"] },
      onExtraFault,
    );

    expect(update({ dial: { mode: stored } })).toEqual({ addedWithVersion: "3.11.0", dial: { mode: "camera" } });
    expect(onExtraFault).not.toHaveBeenCalled();
  });

  it("writes the stamp alone when extra overwrites a real value at a declared path (#1927)", () => {
    const onExtraFault = vi.fn();
    const update = stampUpdate(
      {},
      "3.11.0",
      { update: (s) => ({ ...s, dial: { mode: "camera" } }), fills: ["dial.mode"] },
      onExtraFault,
    );

    expect(update({ dial: { mode: "orbit" } })).toEqual({ addedWithVersion: "3.11.0", dial: { mode: "orbit" } });
    expect(onExtraFault).toHaveBeenCalledExactlyOnceWith({ kind: "changed", path: "dial.mode" });
  });

  it("does not let extra rewrite the stamp it was run on, though the stamp's own path is a fill", () => {
    const onExtraFault = vi.fn();
    const update = stampUpdate({}, "3.11.0", { update: (s) => ({ ...s, addedWithVersion: "9.9.9" }) }, onExtraFault);

    expect(update({ addedWithVersion: "" })).toEqual({ addedWithVersion: "3.11.0" });
    expect(onExtraFault).toHaveBeenCalledExactlyOnceWith({ kind: "changed", path: "addedWithVersion" });
  });

  it("tells nothing when extra only adds", () => {
    const onExtraFault = vi.fn();
    const update = stampUpdate({}, "3.11.0", { update: (s) => ({ ...s, dial: { mode: "camera" } }) }, onExtraFault);

    update({ mode: "a" });

    expect(onExtraFault).not.toHaveBeenCalled();
  });

  it("drops a faulty extra's fields without a callback too", () => {
    const update = stampUpdate({}, "3.11.0", {
      update: () => {
        throw new Error("extra broke");
      },
    });

    expect(update({})).toEqual({ addedWithVersion: "3.11.0" });
  });
});
