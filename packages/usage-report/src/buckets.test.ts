import { describe, expect, it } from "vitest";

import {
  bucketSeconds,
  drivenBucketOf,
  drivenMinutesOf,
  incidentRangeOf,
  roundScheduledMinutes,
  scheduledLapsOf,
  scheduledLengthKey,
  scheduledLengthOf,
  scheduledMinutesOf,
  stopRangeOf,
} from "./buckets.js";
import { DrivenMinutesSchema, ScheduledLapsSchema, ScheduledMinutesSchema } from "./fields.js";
import {
  LENGTH_BUCKETS,
  MAX_DRIVEN_MINUTES,
  MAX_SCHEDULED_LAPS,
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
  it("builds scheduled and session-length values on the same buckets", () => {
    expect(SCHEDULED_LENGTHS).toEqual([...LENGTH_BUCKETS, "laps-only", "unlimited"]);
    expect(SESSION_LENGTH_KEYS).toEqual([...SCHEDULED_LENGTHS, "no-session"]);
  });
});

describe("drivenMinutesOf (#1933)", () => {
  it.each([
    [0, "none"],
    [59.999, "none"],
    [60, 5],
    [minutes(3), 5],
    [minutes(5), 5],
    [minutes(5) + 0.001, 10],
    [minutes(10), 10],
    [minutes(10) + 1, 15],
    [minutes(43), 45],
    [minutes(60), 60],
  ])("reports %d s on track as %j, rounding up to a 5-minute step", (seconds, expected) => {
    expect(drivenMinutesOf(seconds)).toBe(expected);
  });

  it("holds a time of a week or more to a week", () => {
    expect(drivenMinutesOf(minutes(MAX_DRIVEN_MINUTES))).toBe(MAX_DRIVEN_MINUTES);
    expect(drivenMinutesOf(minutes(MAX_DRIVEN_MINUTES) + 1)).toBe(MAX_DRIVEN_MINUTES);
    expect(drivenMinutesOf(1e12)).toBe(MAX_DRIVEN_MINUTES);
  });

  it.each([-1, Number.NaN, Number.POSITIVE_INFINITY])("throws on %d, which is no driven time", (seconds) => {
    expect(() => drivenMinutesOf(seconds)).toThrow(RangeError);
  });

  it("gives only values the schema accepts", () => {
    for (let seconds = 0; seconds <= minutes(400); seconds += 7.5) {
      expect(DrivenMinutesSchema.safeParse(drivenMinutesOf(seconds)).success, `${seconds} s`).toBe(true);
    }
  });
});

describe("drivenBucketOf (#1933)", () => {
  it.each([
    ["none", null],
    [5, "lt20m"],
    [15, "lt20m"],
    [20, "20-45m"],
    [45, "45-90m"],
    [360, "gt6h"],
  ])("buckets driven %j as %j", (driven, expected) => {
    expect(drivenBucketOf(driven as number | "none")).toBe(expected);
  });
});

describe("scheduledLapsOf (#1933)", () => {
  it.each([
    [{ scheduledSeconds: null, scheduledLaps: 30 }, 30],
    [{ scheduledSeconds: 600, scheduledLaps: 2 }, 2],
    [{ scheduledSeconds: 600, scheduledLaps: null }, null],
    [{ scheduledSeconds: null, scheduledLaps: null }, null],
    [{ scheduledSeconds: null, scheduledLaps: 0 }, null],
    [{ scheduledSeconds: null, scheduledLaps: -3 }, null],
    [{ scheduledSeconds: null, scheduledLaps: Number.NaN }, null],
    [{ scheduledSeconds: null, scheduledLaps: Number.POSITIVE_INFINITY }, null],
    [{ scheduledSeconds: null, scheduledLaps: 0.2 }, 1],
    [{ scheduledSeconds: null, scheduledLaps: 2.5 }, 3],
    [{ scheduledSeconds: null, scheduledLaps: 20_000 }, MAX_SCHEDULED_LAPS],
  ])("reports %j as %j", (limits, expected) => {
    expect(scheduledLapsOf(limits)).toBe(expected);
  });

  it("is a lap count exactly when the scheduled minutes would say laps-only without a time limit", () => {
    for (const scheduledLaps of [null, 0, -1, 0.2, 1, 30, Number.NaN, Number.POSITIVE_INFINITY]) {
      const limits = { scheduledSeconds: null, scheduledLaps };

      expect(scheduledLapsOf(limits) !== null, String(scheduledLaps)).toBe(scheduledMinutesOf(limits) === "laps-only");
      expect(ScheduledLapsSchema.safeParse(scheduledLapsOf(limits)).success).toBe(true);
    }
  });
});

describe("the ranges of a race's stops and incidents (#1883)", () => {
  it.each([
    [0, "none", "none"],
    [1, "1", "1-2"],
    [2, "2", "1-2"],
    [3, "3+", "3+"],
    [40, "3+", "3+"],
  ])("%d reads %s stops and %s incidents", (count, stops, incidents) => {
    expect(stopRangeOf(count)).toBe(stops);
    expect(incidentRangeOf(count)).toBe(incidents);
  });
});
