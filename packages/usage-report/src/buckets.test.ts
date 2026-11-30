import { describe, expect, it } from "vitest";

import { bucketSeconds, scheduledLengthKey } from "./buckets.js";
import { DRIVEN_LENGTHS, LENGTH_BUCKETS, SCHEDULED_LENGTHS, SESSION_LENGTH_KEYS } from "./vocabulary.js";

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

describe("scheduledLengthKey", () => {
  it("buckets a time-limited session", () => {
    expect(scheduledLengthKey({ scheduledSeconds: minutes(40), scheduledLaps: null })).toBe("20-45m");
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
