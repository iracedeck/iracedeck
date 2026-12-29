import { describe, expect, it } from "vitest";

import { STATE_FIELDS } from "./state-fields.js";

describe("STATE_FIELDS", () => {
  it("has no two paths that differ only in case, since a template matches them in any", () => {
    const paths = Object.keys(STATE_FIELDS);

    expect(new Set(paths.map((path) => path.toLowerCase())).size).toBe(paths.length);
  });

  it("lists the words of every choice", () => {
    expect(STATE_FIELDS["session.endsOn"]).toMatchObject({ choices: ["laps", "time"] });
    expect(STATE_FIELDS["session.flag"]).toMatchObject({ choices: expect.arrayContaining(["yellow", "checkered"]) });
    expect(STATE_FIELDS["session.trackWetness"]).toMatchObject({ choices: expect.arrayContaining(["lightly-wet"]) });
  });

  it("describes every field in one line", () => {
    for (const [path, { description }] of Object.entries(STATE_FIELDS)) {
      expect(description, path).toMatch(/^[A-Z].*[^.\s]$/);
    }
  });
});
