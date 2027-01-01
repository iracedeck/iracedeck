/**
 * What the "Opponent Pit" wave buttons are heard to do (issue #1995): the real
 * translator gathers the cars, and the real engine brings a cut call back.
 */
import { CarLeftRight } from "@iracedeck/iracing-sdk";
import { describe, expect, it } from "vitest";

import { type ClipDurations, useHeardRig } from "./heard-rig.test-util.js";

const CLIP_MS: ClipDurations = [
  [/\/opponent-pit\/car-in/, 900],
  [/\/opponent-pit\//, 1500],
  [/\/position-number\//, 700],
  [/\/spotter\//, 600],
];

describe("cars that go into the pits together (issue #1995)", () => {
  const { apply, boot, heardAndCleared, press } = useHeardRig(CLIP_MS);

  it.each([
    ["opponent-pit-wave-of-two", ["opponent-pit/ahead", "opponent-pit/behind"]],
    ["opponent-pit-wave-of-four", ["opponent-pit/leader", "opponent-pit/others"]],
  ])("%s is two lines, on every press", (id, lines) => {
    boot("race");
    press(id);
    expect(heardAndCleared()).toEqual(lines);

    press(id);
    expect(heardAndCleared()).toEqual(lines);
  });

  it("a wave is heard when an earlier button left a car alongside", () => {
    boot("race");
    apply([{ patch: { CarLeftRight: CarLeftRight.CarLeft }, holdMs: 500, tick: true }]);
    heardAndCleared();
    press("opponent-pit-wave-of-two");

    expect(heardAndCleared().filter((clip) => clip.startsWith("opponent-pit/"))).toEqual([
      "opponent-pit/ahead",
      "opponent-pit/behind",
    ]);
  });

  it('a call that "Car left" cut is said once more, whole', () => {
    boot("race");
    press("opponent-pit-cut-by-car-left");

    const call = ["opponent-pit/car-in", "position-number/7", "opponent-pit/is-pitting"];
    const heard = heardAndCleared();

    expect(heard.slice(-3)).toEqual(call);
    expect(heard[0]).toBe(call[0]);
    expect(heard).toContain("spotter/car-left");
    expect(heard.filter((clip) => clip === call[0])).toHaveLength(2);
  });
});
