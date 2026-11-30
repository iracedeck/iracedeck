import { describe, expect, it } from "vitest";

import { addDays, isoWeekMonday, utcDate } from "./clock.js";

describe("clock helpers", () => {
  it("utcDate is the UTC day, whatever the local zone", () => {
    expect(utcDate(Date.parse("2026-12-02T23:59:59Z"))).toBe("2026-12-02");
    expect(utcDate(Date.parse("2026-12-03T00:00:00Z"))).toBe("2026-12-03");
  });

  it("addDays crosses months and years", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
  });

  it.each([
    ["2026-11-30T00:00:00Z", "2026-11-30"],
    ["2026-12-02T12:00:00Z", "2026-11-30"],
    ["2026-12-06T23:59:59Z", "2026-11-30"],
    ["2026-12-07T00:00:00Z", "2026-12-07"],
    ["2027-01-01T12:00:00Z", "2026-12-28"],
  ])("isoWeekMonday(%s) is %s", (time, monday) => {
    expect(isoWeekMonday(Date.parse(time))).toBe(monday);
  });
});
