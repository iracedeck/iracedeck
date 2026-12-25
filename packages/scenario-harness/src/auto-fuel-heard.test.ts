/**
 * What the autofuel buttons are HEARD to do (issue #1869).
 *
 * The sim can arm autofuel and wipe the fuel request as the car reaches the pit
 * approach, one tick after the entry readback was asked for, and the autofuel
 * line then has to wait that readback out. Whether it survives that wait depends on how long the clips
 * are, and whether it is still true depends on the translator's snapshot, so
 * both are asked of the harness's whole stack (`heard-rig.test-util.ts`), over
 * the real translator.
 */
import { describe, expect, it } from "vitest";

import { type ClipDurations, useHeardRig } from "./heard-rig.test-util.js";

/** The committed `default` clips, the slower first-party voice, measured on 2026-12-25 and rounded up. */
const CLIP_MS: ClipDurations = [
  [/\/pit-readback\/opener-entry-limiter/, 1750],
  [/\/pit-readback\/opener-entry/, 1450],
  [/\/pit-readback\/fuel-/, 1450],
  [/\/pit-readback\/empty-fallback/, 3100],
  [/\/pit-readback\/tires-off/, 2400],
  [/\/pit-readback\/tires-skip/, 3100],
  [/\/pit-readback\/fast-repair-on/, 3500],
  [/\/pit-readback\/windshield-on/, 1650],
  [/\/pit-actions\/auto-fuel-/, 4700],
  [/\/pit-actions\/acknowledgment/, 1000],
  [/\/pit-actions\/fuel-on/, 2500],
];

describe("what the autofuel buttons are heard to do (issue #1869)", () => {
  const { boot, press, heard, radio } = useHeardRig(CLIP_MS);
  const heardAfterThePress = (): string[] =>
    heard().filter((clip) => !/acknowledgment|pit-actions\/fuel-on/.test(clip));

  it("on a short approach: the readback starts over, lasts longer than 8 s, and the autofuel line follows it", () => {
    boot("race");
    press("auto-fuel-takeover-short-approach");

    expect(heardAfterThePress()).toEqual([
      // The switch settles on pit road, so the readback is cut on its first clip
      // and starts over as a refire, which has no opener.
      "pit-readback/opener-entry-limiter",
      "pit-readback/fuel-off",
      "pit-readback/tires-skip-rr",
      "pit-readback/fast-repair-on",
      "pit-readback/windshield-on",
      "pit-actions/auto-fuel-on-no-refuel",
    ]);
    // Heard whole: the frame closes after the confirmation, the readback and
    // the line, so the teardown's replay cut none of them.
    expect(radio().filter((clip) => clip === "sfx/IRD-tick-close")).toHaveLength(3);
  });

  it("with every service queued: the readback names the old fuel, lasts longer than 8 s, and the autofuel line corrects it", () => {
    boot("race");
    press("auto-fuel-takeover-every-service");

    expect(heardAfterThePress()).toEqual([
      "pit-readback/opener-entry-limiter",
      "pit-readback/opener-entry",
      "pit-readback/fuel-on",
      "pit-readback/tires-skip-rr",
      "pit-readback/fast-repair-on",
      "pit-readback/windshield-on",
      "pit-actions/auto-fuel-on-no-refuel",
    ]);
    expect(radio().filter((clip) => clip === "sfx/IRD-tick-close")).toHaveLength(3);
  });

  it("with every service queued, a second press sounds the same, the limiter the first left on put back off", () => {
    boot("race");
    press("auto-fuel-takeover-every-service");
    const first = heard();

    press("auto-fuel-takeover-every-service");

    expect(heard()).toEqual([...first, ...first]);
  });

  it("with fuel alone queued: the readback, then the autofuel line, both heard whole", () => {
    boot("race");
    press("auto-fuel-takeover");

    expect(heardAfterThePress()).toEqual([
      "pit-readback/opener-entry-limiter",
      "pit-readback/opener-entry",
      "pit-readback/fuel-on",
      "pit-readback/tires-off",
      "pit-actions/auto-fuel-on-no-refuel",
    ]);
    expect(radio().filter((clip) => clip === "sfx/IRD-tick-close")).toHaveLength(3);
  });

  it("where cars clip the pit entry: the autofuel line, then the readback without the wiped fuel", () => {
    boot("race");
    press("pit-approach-clip");
    press("auto-fuel-takeover");

    expect(heardAfterThePress()).toEqual(["pit-actions/auto-fuel-on-no-refuel", "pit-readback/empty-fallback"]);
    expect(radio().filter((clip) => clip === "sfx/IRD-tick-close")).toHaveLength(3);
  });

  it.each(["auto-fuel-on-refuel", "auto-fuel-on-no-refuel", "auto-fuel-off-refuel", "auto-fuel-off-no-refuel"])(
    "%s speaks its line once, on the first press and on a second",
    (id) => {
      boot("race");
      press(id);
      press(id);

      expect(heard()).toEqual([`pit-actions/${id}`, `pit-actions/${id}`]);
    },
  );
});
