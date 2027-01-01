/**
 * What the two stay-out buttons are HEARD to do (issue #2034): the pit entry
 * is called, and the driver stays out or only wavers. What an end sounds like
 * depends on where the line is when it lands, so the clips are asserted over
 * the harness's whole stack (`heard-rig.test-util.ts`).
 */
import { describe, expect, it } from "vitest";

import { useHeardRig } from "./heard-rig.test-util.js";

const REMINDER = "pit-readback/opener-entry-limiter";
const TAKEN_BACK = "radio/not-pitting";

describe("what the two stay-out buttons are heard to do (issue #2034)", () => {
  // The reminder's length in the default voice; every readback clip is given a
  // full second, so the plan is still being read when the car stays out.
  const { boot, press, heardAndCleared } = useHeardRig([
    [/\/pit-readback\/opener-entry-limiter/, 1800],
    [/\/pit-readback\//, 1000],
    [/\/radio\/not-pitting/, 2500],
  ]);

  it("staying out cuts the plan and takes it back once, on the next press too", () => {
    boot("race");

    for (let pressed = 0; pressed < 2; pressed++) {
      press("pit-entry-abandoned");

      const heard = heardAndCleared();

      expect(heard[0]).toBe(REMINDER);
      expect(heard.slice(1, -1).some((clip) => clip.startsWith("pit-readback/"))).toBe(true);
      expect(heard.indexOf(TAKEN_BACK)).toBe(heard.length - 1);
    }
  });

  it("a waver leaves the reminder and the plan whole, with more of it heard than when the driver stays out", () => {
    boot("race");
    press("pit-entry-abandoned");

    const cut = heardAndCleared();

    press("pit-entry-waver");

    const whole = heardAndCleared();

    // The same plan, word for word up to the cut, and then the rest of it.
    expect(whole.slice(0, cut.length - 1)).toEqual(cut.slice(0, -1));
    expect(whole).not.toContain(TAKEN_BACK);
    expect(whole.length).toBeGreaterThan(cut.length - 1);
  });
});
