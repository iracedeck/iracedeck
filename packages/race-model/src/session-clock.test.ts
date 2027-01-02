import { describe, expect, it } from "vitest";

import { judgeClock } from "./session-clock.js";

describe("judgeClock", () => {
  it.each([
    [null, 0, "first"],
    [10, 10.2, "forward"],
    [10, 10, "same"],
    [10, 9.9, "corrected"],
    [10, 9, "corrected"],
    [10, 8.9, "restarted"],
  ] as const)("reads %s then %s as %s", (last, now, step) => {
    expect(judgeClock(last, now)).toBe(step);
  });
});
