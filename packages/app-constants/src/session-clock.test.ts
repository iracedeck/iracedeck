import { describe, expect, it } from "vitest";

import { formatSessionClock } from "./session-clock.js";

describe("formatSessionClock (#1292)", () => {
  it("reads M:SS below an hour, seconds padded and minutes not", () => {
    expect(formatSessionClock(0)).toBe("0:00");
    expect(formatSessionClock(45)).toBe("0:45");
    expect(formatSessionClock(61)).toBe("1:01");
    expect(formatSessionClock(754)).toBe("12:34");
  });

  it("switches to H:MM:SS at exactly one hour", () => {
    expect(formatSessionClock(3599)).toBe("59:59");
    expect(formatSessionClock(3600)).toBe("1:00:00");
    expect(formatSessionClock(3605)).toBe("1:00:05");
    expect(formatSessionClock(3661)).toBe("1:01:01");
    expect(formatSessionClock(7200)).toBe("2:00:00");
  });

  it("lets the hours grow rather than wrapping into days", () => {
    expect(formatSessionClock(7 * 24 * 3600 - 1)).toBe("167:59:59");
  });

  it("floors a fractional reading to whole seconds", () => {
    expect(formatSessionClock(90.7)).toBe("1:30");
    expect(formatSessionClock(3599.9)).toBe("59:59");
  });

  it("is blank for anything that is not a clock reading, leaving what blank means to the caller", () => {
    expect(formatSessionClock(null)).toBe("");
    expect(formatSessionClock(undefined)).toBe("");
    expect(formatSessionClock(-1)).toBe("");
    expect(formatSessionClock(NaN)).toBe("");
    expect(formatSessionClock(Number.POSITIVE_INFINITY)).toBe("");
    expect(formatSessionClock(Number.NEGATIVE_INFINITY)).toBe("");
  });
});
