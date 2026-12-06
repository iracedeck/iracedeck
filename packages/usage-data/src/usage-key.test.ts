import { isSlug } from "@iracedeck/usage-report";
import { describe, expect, it } from "vitest";

import { usageKeyOf } from "./usage-key.js";

describe("usageKeyOf", () => {
  it("is the last dot-separated segment of the UUID", () => {
    expect(usageKeyOf("com.iracedeck.sd.core.fuel-service")).toBe("fuel-service");
  });

  it("gives the legacy Camera Cycle UUID its own key", () => {
    expect(usageKeyOf("com.iracedeck.sd.core.camera-cycle")).toBe("camera-cycle");
  });

  it("is the whole string when there is no dot", () => {
    expect(usageKeyOf("black-box")).toBe("black-box");
  });

  it("is empty for a UUID ending in a dot, which no report accepts", () => {
    expect(usageKeyOf("com.iracedeck.")).toBe("");
    expect(isSlug(usageKeyOf("com.iracedeck."))).toBe(false);
  });
});
