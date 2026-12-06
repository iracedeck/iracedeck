import { describe, expect, it, vi } from "vitest";

import type { ContextSettingsUpdater } from "./context-settings.js";
import { stampSeed } from "./stamp-seed.js";

describe("stampSeed (#1794)", () => {
  it.each([
    ["a stamped payload", { mode: "a", addedWithVersion: "1.0.0" }],
    ["a payload stamped with any truthy value", { addedWithVersion: 1 }],
  ])("is null for %s", (_case, delivered) => {
    expect(stampSeed(delivered, "3.11.0")).toBeNull();
  });

  it.each([
    ["an empty payload", {}],
    ["a payload without a stamp", { mode: "a" }],
    ["a payload with an empty stamp", { addedWithVersion: "" }],
    ["undefined", undefined],
    ["null", null],
    ["an array", ["addedWithVersion"]],
    ["a primitive", "addedWithVersion"],
  ])("is a seed for %s", (_case, delivered) => {
    expect(stampSeed(delivered, "3.11.0")).toBeTypeOf("function");
  });

  it("adds the stamp while the record lacks it, onto the record rather than the payload", () => {
    const seed = stampSeed({ mode: "stale" }, "3.11.0")!;

    expect(seed({ mode: "newer" })).toEqual({ mode: "newer", addedWithVersion: "3.11.0" });
  });

  it("returns undefined once the record holds a stamp, whatever its version", () => {
    const seed = stampSeed({}, "3.11.0")!;

    expect(seed({ addedWithVersion: "3.11.0" })).toBeUndefined();
    expect(seed({ addedWithVersion: "1.0.0" })).toBeUndefined();
  });

  it("applies extra's fields in the same write, onto the stamped settings", () => {
    const extra = vi.fn<ContextSettingsUpdater>((s) => ({ ...s, dial: { mode: "camera" } }));
    const seed = stampSeed({}, "3.11.0", extra)!;

    expect(seed({ mode: "a" })).toEqual({ mode: "a", addedWithVersion: "3.11.0", dial: { mode: "camera" } });
    expect(extra).toHaveBeenCalledExactlyOnceWith({ mode: "a", addedWithVersion: "3.11.0" });
  });

  it("writes the stamp alone when extra adds nothing", () => {
    const seed = stampSeed({}, "3.11.0", () => undefined)!;

    expect(seed({ mode: "a" })).toEqual({ mode: "a", addedWithVersion: "3.11.0" });
  });

  it("runs extra only when the stamp is written", () => {
    const extra = vi.fn<ContextSettingsUpdater>(() => undefined);
    const seed = stampSeed({}, "3.11.0", extra)!;

    seed({ addedWithVersion: "3.11.0" });

    expect(extra).not.toHaveBeenCalled();
  });

  it("never mutates the record it is handed", () => {
    const record = Object.freeze({ mode: "a" });

    expect(stampSeed({}, "3.11.0")!(record)).not.toBe(record);
    expect(record).toEqual({ mode: "a" });
  });

  it("writes the stamp alone when extra throws, and says why", () => {
    const error = new Error("extra broke");
    const onExtraFault = vi.fn();
    const seed = stampSeed(
      {},
      "3.11.0",
      () => {
        throw error;
      },
      onExtraFault,
    )!;

    expect(seed({ mode: "a" })).toEqual({ mode: "a", addedWithVersion: "3.11.0" });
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
  ])(
    "writes the stamp alone when extra %s, and names the path (#1840: only its fields are lost)",
    (_case, record, extra, path) => {
      const onExtraFault = vi.fn();
      const seed = stampSeed({}, "3.11.0", extra as ContextSettingsUpdater, onExtraFault)!;

      expect(seed(record)).toEqual({ ...record, addedWithVersion: "3.11.0" });
      expect(onExtraFault).toHaveBeenCalledExactlyOnceWith({ kind: "changed", path });
    },
  );

  it("tells nothing when extra only adds", () => {
    const onExtraFault = vi.fn();
    const seed = stampSeed({}, "3.11.0", (s) => ({ ...s, dial: { mode: "camera" } }), onExtraFault)!;

    seed({ mode: "a" });

    expect(onExtraFault).not.toHaveBeenCalled();
  });

  it("drops a faulty extra's fields without a callback too", () => {
    const seed = stampSeed({}, "3.11.0", () => {
      throw new Error("extra broke");
    })!;

    expect(seed({})).toEqual({ addedWithVersion: "3.11.0" });
  });
});
