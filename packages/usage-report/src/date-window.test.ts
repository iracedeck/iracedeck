import { describe, expect, it } from "vitest";

import { installDateWindow, isInDateWindow, REPORT_DATE_WINDOW, sessionWeekWindow } from "./date-window.js";

// Wednesday 2026-12-02; its ISO week starts on Monday 2026-11-30.
const WEDNESDAY = "2026-12-02";
const SUNDAY = "2026-12-06";

describe("REPORT_DATE_WINDOW", () => {
  it("states the endpoint's date checks (spec §8 step 4) and a day of clock skew", () => {
    expect(REPORT_DATE_WINDOW).toEqual({ installMaxAgeDays: 14, sessionMaxAgeWeeks: 3, clockSkewDays: 1 });
  });
});

describe("installDateWindow", () => {
  it("runs from 14 days before today to today", () => {
    expect(installDateWindow(WEDNESDAY)).toEqual({ oldest: "2026-11-18", newest: WEDNESDAY });
  });

  it("reaches tomorrow with a day of skew, across a month and a year end", () => {
    expect(installDateWindow(WEDNESDAY, 1).newest).toBe("2026-12-03");
    expect(installDateWindow("2026-12-31", 1)).toEqual({ oldest: "2026-12-17", newest: "2027-01-01" });
  });
});

describe("sessionWeekWindow", () => {
  it("runs from three weeks before this week's Monday to this week's Monday", () => {
    expect(sessionWeekWindow(WEDNESDAY)).toEqual({ oldest: "2026-11-09", newest: "2026-11-30" });
  });

  it("treats Monday and Sunday as the same week", () => {
    expect(sessionWeekWindow("2026-11-30")).toEqual(sessionWeekWindow(SUNDAY));
  });

  it("finds the Monday across a year end", () => {
    expect(sessionWeekWindow("2027-01-01")).toEqual({ oldest: "2026-12-07", newest: "2026-12-28" });
    // Sunday 2027-01-03, a client a day ahead already in the week of Monday 2027-01-04.
    expect(sessionWeekWindow("2027-01-03", 1).newest).toBe("2027-01-04");
  });

  it("reaches next Monday with a day of skew only on a Sunday", () => {
    expect(sessionWeekWindow(WEDNESDAY, 1).newest).toBe("2026-11-30");
    expect(sessionWeekWindow(SUNDAY, 1).newest).toBe("2026-12-07");
    // The skew never moves the old end.
    expect(sessionWeekWindow(SUNDAY, 1).oldest).toBe(sessionWeekWindow(SUNDAY).oldest);
  });
});

describe("isInDateWindow", () => {
  const window = { oldest: "2026-11-18", newest: "2026-12-02" };

  it.each([
    ["the oldest day", "2026-11-18", true],
    ["the newest day", "2026-12-02", true],
    ["the day before the oldest", "2026-11-17", false],
    ["the day after the newest", "2026-12-03", false],
    ["a year later", "2027-11-20", false],
  ])("%s: %s", (_name, date, inside) => {
    expect(isInDateWindow(date, window)).toBe(inside);
  });
});
