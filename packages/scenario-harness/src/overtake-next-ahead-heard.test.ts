/**
 * What the buttons for the car ahead after a pass are HEARD to say (issue
 * #2239), through the harness's whole stack.
 */
import { forgetBriefings } from "@iracedeck/audio-scenarios/pit-crew";
import { describe, expect, it } from "vitest";

import { setCarAheadReading } from "./car-ahead-reading.js";
import { type ClipDurations, useHeardRig } from "./heard-rig.test-util.js";

const CLIP_MS: ClipDurations = [
  [/\/briefing\//, 1000],
  [/\/(driver-rating|safety-rating|irating)\//, 2500],
];

describe("the car ahead after a pass (issue #2239)", () => {
  const { boot, press, heardAndCleared } = useHeardRig(CLIP_MS);

  /** "Nice pass." is said about one time in three. */
  const withoutReaction = (): string[] =>
    heardAndCleared().filter((clip) => !clip.startsWith("position-overtake/nice-pass"));

  it.each([
    ["overtake-next-ahead-close", ["names/adrian", "briefing/who-ahead"]],
    ["overtake-next-ahead-numbered", ["car-number/23", "briefing/who-ahead"]],
    ["overtake-next-ahead-distant", []],
  ])("%s", (id, line) => {
    boot("race");
    press(id);

    expect(withoutReaction()).toEqual(line);
  });

  it("two cars ahead that swap places: one briefing, and no call after a pass", () => {
    forgetBriefings();
    boot("race");
    press("briefing-cars-ahead-swap");

    const line = heardAndCleared();

    expect(line[0]).toBe("names/jonas");
    expect(line).not.toContain("names/felix");
    expect(line).not.toContain("briefing/who-ahead");
  });

  it("a button pressed next has no car ahead left over", () => {
    boot("race");
    // Close enough to be named, and not named yet, so a reading left over is heard.
    setCarAheadReading({ carIdx: 1, gapSeconds: 1.6 });
    press("overtake-gained-p5");

    expect(withoutReaction()).toEqual([]);
  });
});
