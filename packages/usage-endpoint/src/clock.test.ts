import { describe, expect, it } from "vitest";

import { utcDate } from "./clock.js";

describe("clock helpers", () => {
  it("utcDate is the UTC day, whatever the local zone", () => {
    expect(utcDate(Date.parse("2026-12-02T23:59:59Z"))).toBe("2026-12-02");
    expect(utcDate(Date.parse("2026-12-03T00:00:00Z"))).toBe("2026-12-03");
  });
});
