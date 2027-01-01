/**
 * What the player's two approach-zone buttons are HEARD to do (issue #1728).
 *
 * The pit entry is called with the limiter reminder first, and then the
 * readback (issue #2157). The reminder is said only while the limiter is off,
 * and a driver reaches for it in the approach zone, so an entry called at the
 * pit-road line loses the reminder without any event going missing. The events reaching the bus, which
 * `scenario-shortcuts.test.ts` pins, cannot show that; this runs the harness's
 * whole stack (`heard-rig.test-util.ts`) and asserts the clips.
 */
import { describe, expect, it } from "vitest";

import { useHeardRig } from "./heard-rig.test-util.js";

const REMINDER = "pit-readback/opener-entry-limiter";

describe("what the player's approach-zone buttons are heard to do (issue #1728)", () => {
  const { boot, press, heardAndCleared } = useHeardRig([]);

  it("driving in, the limiter reminder comes first, then the readback", () => {
    boot("race");
    press("pit-approach-entry");

    expect(heardAndCleared()).toEqual([REMINDER, "pit-readback/empty-fallback"]);
  });

  it("the clip is silent, and the next entry is read at the line, the limiter already on", () => {
    boot("race");
    press("pit-approach-clip");

    expect(heardAndCleared()).toEqual([]);

    press("pit-approach-entry");

    const entry = heardAndCleared();

    // Nothing is queued on the harness's boot telemetry, and the plan is still read.
    expect(entry).toContain("pit-readback/empty-fallback");
    expect(entry).not.toContain(REMINDER);
  });

  it("at a clipped zone, braking for the pits is read with the limiter reminder first (#2066)", () => {
    boot("race");
    press("pit-entry-pace-entry");

    expect(heardAndCleared()).toEqual([REMINDER, "pit-readback/empty-fallback"]);
  });

  it.each(["pit-entry-pace-normal", "pit-entry-pace-long-clip", "pit-entry-pace-traffic", "pit-entry-pace-slow-exit"])(
    "%s is silent (#2066)",
    (id) => {
      boot("race");
      press(id);

      expect(heardAndCleared()).toEqual([]);
    },
  );
});
