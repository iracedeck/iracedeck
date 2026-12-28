import { describe, expect, it } from "vitest";

import { STATE_FIELDS } from "./state-fields.js";

describe("STATE_FIELDS", () => {
  it("has no two paths that differ only in case, since a template matches them in any", () => {
    const paths = Object.keys(STATE_FIELDS);

    expect(new Set(paths.map((path) => path.toLowerCase())).size).toBe(paths.length);
  });

  it("describes every field in one line", () => {
    for (const [path, { description, decimals }] of Object.entries(STATE_FIELDS)) {
      expect(description, path).toMatch(/^[A-Z].*[^.\s]$/);
      expect(decimals, path).toBeGreaterThanOrEqual(0);
    }
  });
});
