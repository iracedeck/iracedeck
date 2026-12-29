import { describe, expect, it } from "vitest";

import { GENERIC_DRIVER_NAMES, isGenericDriverName } from "./generic-driver-names.js";

describe("GENERIC_DRIVER_NAMES", () => {
  it("holds sorted, unique, lowercase keys", () => {
    expect([...GENERIC_DRIVER_NAMES]).toEqual([...new Set(GENERIC_DRIVER_NAMES)].sort());
    expect(GENERIC_DRIVER_NAMES.every((name) => /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name))).toBe(true);
  });

  it("holds the default name", () => {
    expect(isGenericDriverName("driver")).toBe(true);
  });

  it("is not a first name, nor a name that only contains a generic one", () => {
    expect(isGenericDriverName("niklas")).toBe(false);
    expect(isGenericDriverName("bossy")).toBe(false);
  });
});
