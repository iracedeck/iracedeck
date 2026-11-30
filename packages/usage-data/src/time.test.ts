import { afterEach, describe, expect, it, vi } from "vitest";

import { systemClock, systemElapsedClock } from "./time.js";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("systemElapsedClock", () => {
  it("reads performance.now(), not the wall clock", () => {
    vi.spyOn(performance, "now").mockReturnValue(1234.5);
    vi.spyOn(Date, "now").mockReturnValue(9_999_999);

    expect(systemElapsedClock.now()).toBe(1234.5);
    // Positive control: the wall clock is the other source.
    expect(systemClock.now()).toBe(9_999_999);
  });
});
