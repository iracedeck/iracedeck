import { describe, expect, it } from "vitest";

import { BINDING_SETTING_KEYS } from "./binding-setting-keys.js";
import keyBindings from "./data/key-bindings.json" with { type: "json" };

const rows = Object.values(keyBindings as Record<string, ReadonlyArray<{ setting: string }>>).flat();

describe("BINDING_SETTING_KEYS", () => {
  it("lists every row's setting from key-bindings.json", () => {
    expect(rows.length).toBeGreaterThan(50);

    for (const row of rows) expect(BINDING_SETTING_KEYS).toContain(row.setting);
  });

  it("holds each setting once, in file order", () => {
    expect(new Set(BINDING_SETTING_KEYS).size).toBe(BINDING_SETTING_KEYS.length);
    const firstSeen = rows.map((row) => row.setting).filter((key, i, all) => all.indexOf(key) === i);
    expect(BINDING_SETTING_KEYS).toEqual(firstSeen);
  });

  it("is frozen", () => {
    expect(Object.isFrozen(BINDING_SETTING_KEYS)).toBe(true);
  });
});
