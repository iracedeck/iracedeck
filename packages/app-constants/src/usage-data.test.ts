import { describe, expect, it } from "vitest";

import {
  PRIVACY_PANE,
  USAGE_DATA_ASKED_VERSION_KEY,
  USAGE_DATA_COMMANDS,
  USAGE_DATA_CONSENT_SCOPE_KEY,
  USAGE_DATA_ENABLED_KEY,
  USAGE_DATA_OPT_OUT_PENDING_KEY,
  USAGE_PREVIEW_PATH,
} from "./usage-data.js";

describe("usage-data constants (issue #1814)", () => {
  it("names the toggle as a schema field and the markers as passthrough keys", () => {
    expect(USAGE_DATA_ENABLED_KEY.startsWith("_")).toBe(false);
    expect(USAGE_DATA_ASKED_VERSION_KEY.startsWith("_")).toBe(true);
    expect(USAGE_DATA_CONSENT_SCOPE_KEY.startsWith("_")).toBe(true);
    expect(USAGE_DATA_OPT_OUT_PENDING_KEY.startsWith("_")).toBe(true);
  });

  it("gives every key a distinct name", () => {
    const keys = [
      USAGE_DATA_ENABLED_KEY,
      USAGE_DATA_ASKED_VERSION_KEY,
      USAGE_DATA_CONSENT_SCOPE_KEY,
      USAGE_DATA_OPT_OUT_PENDING_KEY,
    ];

    expect(new Set(keys).size).toBe(keys.length);
  });

  it("names the Privacy pane by a slug", () => {
    expect(PRIVACY_PANE).toMatch(/^[a-z][a-z0-9-]*$/);
  });

  it("names each window command once, under the usage-data prefix", () => {
    const events = Object.values(USAGE_DATA_COMMANDS);

    expect(events).toEqual(["usageDataAskShown", "usageDataReset", "usageDataErase"]);
    expect(new Set(events).size).toBe(events.length);
  });

  it("serves the preview at a fixed same-origin path that takes no parameters", () => {
    expect(USAGE_PREVIEW_PATH).toBe("/usage/preview");
    expect(USAGE_PREVIEW_PATH).not.toMatch(/[?#]/);
  });
});
