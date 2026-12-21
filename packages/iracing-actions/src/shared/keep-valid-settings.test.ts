import { CommonSettings } from "@iracedeck/deck-core/testing";
import { describe, expect, it, vi } from "vitest";
import z from "zod";

import { debugDroppedFields, parseKeepingValidFields } from "./keep-valid-settings.js";

// The shape of a legacy replay action's schema: an enum Mode, number fields
// with a floor, and the CommonSettings base every action extends.
const Settings = CommonSettings.extend({
  mode: z.enum(["first", "second", "third"]).default("first"),
  frame: z.coerce.number().int().min(0).default(0),
  count: z.coerce.number().int().min(0).default(3),
});

describe("parseKeepingValidFields", () => {
  it("returns a valid input's parse unchanged and reports nothing", () => {
    const onDropped = vi.fn();
    const raw = { mode: "second", frame: 12, count: 4, flagsOverlay: true };

    expect(parseKeepingValidFields(Settings, raw, onDropped)).toEqual(Settings.parse(raw));
    expect(onDropped).not.toHaveBeenCalled();
  });

  it.each([
    ["negative", -5],
    ["fractional", 1.5],
    ["non-numeric", "abc"],
  ])("keeps the Mode and the other fields when one number is %s", (_label, frame) => {
    const onDropped = vi.fn();
    const parsed = parseKeepingValidFields(Settings, { mode: "third", frame, count: 7 }, onDropped);

    expect(parsed.mode).toBe("third");
    expect(parsed.count).toBe(7);
    expect(parsed.frame).toBe(0);
    expect(onDropped).toHaveBeenCalledWith(["frame"]);
  });

  it("drops every invalid field at once and keeps the rest", () => {
    const onDropped = vi.fn();
    const parsed = parseKeepingValidFields(Settings, { mode: "second", frame: -1, count: -2 }, onDropped);

    expect(parsed).toMatchObject({ mode: "second", frame: 0, count: 3 });
    expect(onDropped).toHaveBeenCalledWith(["frame", "count"]);
  });

  it("drops an unknown Mode to its default and keeps the valid numbers", () => {
    const parsed = parseKeepingValidFields(Settings, { mode: "gone", frame: 9, count: 1 });

    expect(parsed).toMatchObject({ mode: "first", frame: 9, count: 1 });
  });

  it("keeps the Mode when a CommonSettings field is invalid, dropping only the nested value", () => {
    const onDropped = vi.fn();
    const raw = {
      mode: "third",
      frame: 2,
      titleOverrides: { titleText: "MINE", fontSize: 3 },
      colorOverrides: { backgroundColor: "#123456" },
    };
    const parsed = parseKeepingValidFields(Settings, raw, onDropped);

    expect(parsed.mode).toBe("third");
    expect(parsed.frame).toBe(2);
    expect(parsed.titleOverrides?.titleText).toBe("MINE");
    expect(parsed.titleOverrides?.fontSize).toBeUndefined();
    expect(parsed.colorOverrides?.backgroundColor).toBe("#123456");
    expect(onDropped).toHaveBeenCalledWith(["titleOverrides.fontSize"]);
  });

  it("drops a whole top-level key when its value is the wrong shape", () => {
    const parsed = parseKeepingValidFields(Settings, { mode: "second", titleOverrides: "not an object" });

    expect(parsed.mode).toBe("second");
    expect(parsed.titleOverrides).toBeUndefined();
  });

  it("drops an array's key when an element inside it is invalid", () => {
    const WithList = CommonSettings.extend({
      mode: z.enum(["a", "b"]).default("a"),
      picks: z.array(z.object({ id: z.number().int() })).default([]),
    });
    const onDropped = vi.fn();
    const parsed = parseKeepingValidFields(WithList, { mode: "b", picks: [{ id: 1 }, { id: 1.5 }] }, onDropped);

    expect(parsed).toMatchObject({ mode: "b", picks: [] });
    expect(onDropped).toHaveBeenCalledWith(["picks"]);
  });

  it("escalates to the top-level key when removing the nested value cannot help", () => {
    const Nested = z.object({
      mode: z.enum(["a", "b"]).default("a"),
      dial: z.object({ step: z.number(), label: z.string() }).optional(),
    });
    // `step` is required, so removing it leaves the same issue: the whole `dial` goes instead.
    const onDropped = vi.fn();
    const parsed = parseKeepingValidFields(Nested, { mode: "b", dial: { step: "x", label: "kept?" } }, onDropped);

    expect(parsed).toEqual({ mode: "b" });
    expect(onDropped).toHaveBeenCalledWith(["dial.step", "dial"]);
  });

  it("never mutates the stored settings it was given", () => {
    const raw = { mode: "third", frame: -5, titleOverrides: { fontSize: 3, titleText: "X" } };
    const before = structuredClone(raw);

    parseKeepingValidFields(Settings, raw);

    expect(raw).toEqual(before);
  });

  it.each([
    ["undefined", undefined],
    ["null", null],
    ["a string", "settings"],
    ["an array", [1, 2]],
  ])("falls back to the defaults for %s", (_label, raw) => {
    expect(parseKeepingValidFields(Settings, raw)).toEqual(Settings.parse({}));
  });

  it("falls back to the defaults, rather than throwing, for an invalid input it cannot copy", () => {
    const raw = { mode: "second", frame: -5, callback: () => 1 };

    expect(parseKeepingValidFields(Settings, raw)).toEqual(Settings.parse({}));
  });

  it("falls back to the defaults when an issue concerns the whole input", () => {
    const Refined = Settings.refine((s) => s.frame !== 13, { message: "unlucky" });

    expect(parseKeepingValidFields(Refined, { mode: "second", frame: 13 })).toEqual(Settings.parse({}));
  });

  it("ends in parse({}) when nothing removable helps, which throws, as before, for a schema without defaults", () => {
    const Required = z.object({ mode: z.enum(["a", "b"]).default("a"), must: z.string() });

    expect(() => parseKeepingValidFields(Required, { mode: "b" })).toThrow();
  });
});

describe("debugDroppedFields", () => {
  it("logs one debug line naming every dropped path", () => {
    const logger = { debug: vi.fn() };

    parseKeepingValidFields(Settings, { mode: "second", frame: -1, count: -2 }, debugDroppedFields(logger));

    expect(logger.debug).toHaveBeenCalledOnce();
    expect(logger.debug).toHaveBeenCalledWith("Invalid settings fell back to their defaults: frame, count");
  });

  it("logs nothing when the settings parse as they are", () => {
    const logger = { debug: vi.fn() };

    parseKeepingValidFields(Settings, { mode: "second", frame: 1 }, debugDroppedFields(logger));

    expect(logger.debug).not.toHaveBeenCalled();
  });
});
