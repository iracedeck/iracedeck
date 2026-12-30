/**
 * What the numbered Briefing button is HEARD to say (issue #2248), through the
 * harness's whole stack, which proves the setting and the car-number reader are
 * both handed to the briefing.
 */
import { forgetBriefings } from "@iracedeck/audio-scenarios/pit-crew";
import { updateGlobalSettings } from "@iracedeck/settings";
import { beforeEach, describe, expect, it } from "vitest";

import { type ClipDurations, useHeardRig } from "./heard-rig.test-util.js";

const CLIP_MS: ClipDurations = [
  [/\/car-number\//, 900],
  [/\/briefing\//, 2000],
];

describe("what the numbered Briefing button is heard to say (issue #2248)", () => {
  const { boot, press, heard } = useHeardRig(CLIP_MS);

  // The same car is due again only after some laps, which would outlive a test.
  beforeEach(forgetBriefings);

  it.each([
    ["race", "number", "car-number/19"],
    ["race-car-numbers", "number", "car-number/09"],
    ["race", "name", "names/chris"],
  ])("on the %s preset, by %s", (preset, by, who) => {
    boot(preset);
    updateGlobalSettings({ raceEngineerCallDriversBy: by });
    press("briefing-ahead-numbered");

    expect(heard().slice(0, 2)).toEqual([who, "briefing/is-ahead-catching"]);
  });
});
