import { describe, expect, it } from "vitest";

import {
  bucketSeconds,
  roundScheduledMinutes,
  scheduledLengthKey,
  scheduledLengthOf,
  scheduledMinutesOf,
} from "./buckets.js";
import { ScheduledMinutesSchema } from "./fields.js";
import {
  DRIVEN_LENGTHS,
  LENGTH_BUCKETS,
  MAX_SCHEDULED_MINUTES,
  SCHEDULED_LENGTHS,
  SESSION_LENGTH_KEYS,
  UNTIMED_LENGTHS,
} from "./vocabulary.js";

const minutes = (value: number): number => value * 60;

describe("bucketSeconds", () => {
  it.each([
    [0, "lt20m"],
    [minutes(19) + 59, "lt20m"],
    [minutes(20) - 0.001, "lt20m"],
    [minutes(20), "20-45m"],
    [minutes(45) - 1, "20-45m"],
    [minutes(45), "45-90m"],
    [minutes(90) - 1, "45-90m"],
    [minutes(90), "90m-3h"],
    [minutes(180) - 1, "90m-3h"],
    [minutes(180), "3-6h"],
    [minutes(360) - 1, "3-6h"],
    [minutes(360), "gt6h"],
    [minutes(24 * 60), "gt6h"],
  ])("puts %s s in %s (lower edge inclusive)", (seconds, bucket) => {
    expect(bucketSeconds(seconds)).toBe(bucket);
  });

  it.each([-1, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])("refuses %s", (seconds) => {
    expect(() => bucketSeconds(seconds)).toThrow(RangeError);
  });

  it("reaches every bucket, in order", () => {
    const reached = [0, 20, 45, 90, 180, 360].map((edge) => bucketSeconds(minutes(edge)));

    expect(reached).toEqual([...LENGTH_BUCKETS]);
  });
});

const mmss = (m: number, s: number): number => minutes(m) + s;

describe("roundScheduledMinutes", () => {
  it.each([
    // The floor: a positive limit is never 0 minutes.
    [1, 5],
    [mmss(2, 29), 5],
    [mmss(2, 30), 5],
    [mmss(5, 0), 5],
    // Half up, at each half step.
    [mmss(7, 29), 5],
    [mmss(7, 29) + 0.999, 5],
    [mmss(7, 30), 10],
    [mmss(12, 29), 10],
    [mmss(12, 30), 15],
    [mmss(22, 29), 20],
    [mmss(22, 30), 25],
    [minutes(30), 30],
    [minutes(40), 40],
    [minutes(43), 45],
    [mmss(42, 29), 40],
    [mmss(42, 30), 45],
    [minutes(24 * 60), 1440],
    // The ceiling: a week, where iRacing's unlimited-time sentinel starts.
    [minutes(MAX_SCHEDULED_MINUTES) - 151, MAX_SCHEDULED_MINUTES - 5],
    [minutes(MAX_SCHEDULED_MINUTES) - 150, MAX_SCHEDULED_MINUTES],
    [604_799, MAX_SCHEDULED_MINUTES],
    [minutes(MAX_SCHEDULED_MINUTES), MAX_SCHEDULED_MINUTES],
    [minutes(MAX_SCHEDULED_MINUTES) * 10, MAX_SCHEDULED_MINUTES],
  ])("reports %s s as %d minutes", (seconds, expected) => {
    expect(roundScheduledMinutes(seconds)).toBe(expected);
  });

  it("is a week at most", () => {
    expect(MAX_SCHEDULED_MINUTES).toBe(10_080);
  });

  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])("refuses %s", (seconds) => {
    expect(() => roundScheduledMinutes(seconds)).toThrow(RangeError);
  });

  it("always gives a value the session report accepts", () => {
    for (let seconds = 1; seconds <= minutes(400); seconds += 7) {
      expect(ScheduledMinutesSchema.safeParse(roundScheduledMinutes(seconds)).success, `${seconds} s`).toBe(true);
    }
  });
});

describe("scheduledMinutesOf", () => {
  it("gives a time-limited session its rounded minutes", () => {
    expect(scheduledMinutesOf({ scheduledSeconds: minutes(40), scheduledLaps: null })).toBe(40);
  });

  it("gives a session with both a time and a lap limit its time", () => {
    expect(scheduledMinutesOf({ scheduledSeconds: mmss(62, 31), scheduledLaps: 30 })).toBe(65);
  });

  it("calls a lap limit without a time limit laps-only, and neither unlimited", () => {
    expect(scheduledMinutesOf({ scheduledSeconds: null, scheduledLaps: 30 })).toBe("laps-only");
    expect(scheduledMinutesOf({ scheduledSeconds: null, scheduledLaps: null })).toBe("unlimited");
  });

  it.each([0, -5, Number.NaN, Number.POSITIVE_INFINITY])("reads a time limit of %s as none", (seconds) => {
    expect(scheduledMinutesOf({ scheduledSeconds: seconds, scheduledLaps: 10 })).toBe("laps-only");
    expect(scheduledMinutesOf({ scheduledSeconds: seconds, scheduledLaps: null })).toBe("unlimited");
  });
});

describe("scheduledLengthOf", () => {
  it.each([
    [5, "lt20m"],
    [15, "lt20m"],
    [20, "20-45m"],
    [40, "20-45m"],
    [45, "45-90m"],
    [85, "45-90m"],
    [90, "90m-3h"],
    [175, "90m-3h"],
    [180, "3-6h"],
    [355, "3-6h"],
    [360, "gt6h"],
    [MAX_SCHEDULED_MINUTES, "gt6h"],
  ])("buckets %d minutes as %s", (scheduled, bucket) => {
    expect(scheduledLengthOf(scheduled)).toBe(bucket);
  });

  it.each(UNTIMED_LENGTHS)("keeps %s", (untimed) => {
    expect(scheduledLengthOf(untimed)).toBe(untimed);
  });
});

describe("scheduledLengthKey", () => {
  it("buckets a time-limited session", () => {
    expect(scheduledLengthKey({ scheduledSeconds: minutes(40), scheduledLaps: null })).toBe("20-45m");
  });

  it("buckets the rounded minutes, so an edge applies to the value the session report carries", () => {
    expect(scheduledLengthKey({ scheduledSeconds: mmss(17, 29), scheduledLaps: null })).toBe("lt20m");
    expect(scheduledLengthKey({ scheduledSeconds: mmss(17, 30), scheduledLaps: null })).toBe("20-45m");
    expect(scheduledLengthKey({ scheduledSeconds: minutes(43), scheduledLaps: null })).toBe("45-90m");
  });

  it("is the bucket of the session report's minutes for every time limit", () => {
    for (let seconds = 1; seconds <= minutes(400); seconds += 13) {
      const limits = { scheduledSeconds: seconds, scheduledLaps: null };

      expect(scheduledLengthKey(limits), `${seconds} s`).toBe(scheduledLengthOf(scheduledMinutesOf(limits)));
    }
  });

  it("buckets a session with both a time and a lap limit by its time", () => {
    expect(scheduledLengthKey({ scheduledSeconds: minutes(400), scheduledLaps: 30 })).toBe("gt6h");
  });

  it("calls a lap limit without a time limit laps-only", () => {
    expect(scheduledLengthKey({ scheduledSeconds: null, scheduledLaps: 30 })).toBe("laps-only");
  });

  it("calls a session with neither limit unlimited", () => {
    expect(scheduledLengthKey({ scheduledSeconds: null, scheduledLaps: null })).toBe("unlimited");
  });

  it.each([0, -5, Number.NaN, Number.POSITIVE_INFINITY])("reads a time limit of %s as none", (seconds) => {
    expect(scheduledLengthKey({ scheduledSeconds: seconds, scheduledLaps: 10 })).toBe("laps-only");
    expect(scheduledLengthKey({ scheduledSeconds: seconds, scheduledLaps: null })).toBe("unlimited");
  });

  it.each([0, -1, Number.NaN])("reads a lap limit of %s as none", (laps) => {
    expect(scheduledLengthKey({ scheduledSeconds: null, scheduledLaps: laps })).toBe("unlimited");
  });
});

describe("the length vocabularies", () => {
  it("builds scheduled, driven and session-length values on the same buckets", () => {
    expect(SCHEDULED_LENGTHS).toEqual([...LENGTH_BUCKETS, "laps-only", "unlimited"]);
    expect(DRIVEN_LENGTHS).toEqual([...LENGTH_BUCKETS, "none"]);
    expect(SESSION_LENGTH_KEYS).toEqual([...SCHEDULED_LENGTHS, "no-session"]);
  });
});
