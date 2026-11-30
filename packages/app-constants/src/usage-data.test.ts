import { describe, expect, it } from "vitest";

import {
  PRIVACY_PANE,
  USAGE_DATA_ASKED_VERSION_KEY,
  USAGE_DATA_CONSENT_SCOPE_KEY,
  USAGE_DATA_ENABLED_KEY,
} from "./usage-data.js";

describe("usage-data constants (issue #1814)", () => {
  it("names the toggle as a schema field and both markers as passthrough keys", () => {
    expect(USAGE_DATA_ENABLED_KEY.startsWith("_")).toBe(false);
    expect(USAGE_DATA_ASKED_VERSION_KEY.startsWith("_")).toBe(true);
    expect(USAGE_DATA_CONSENT_SCOPE_KEY.startsWith("_")).toBe(true);
  });

  it("gives every key a distinct name", () => {
    const keys = [USAGE_DATA_ENABLED_KEY, USAGE_DATA_ASKED_VERSION_KEY, USAGE_DATA_CONSENT_SCOPE_KEY];

    expect(new Set(keys).size).toBe(keys.length);
  });

  it("names the Privacy pane by a slug", () => {
    expect(PRIVACY_PANE).toMatch(/^[a-z][a-z0-9-]*$/);
  });
});
