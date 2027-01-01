/**
 * What the Gaps and Fastest Lap buttons are HEARD to call the other
 * car (issues #1172, #2230): the driver and the number are read from the
 * session info at speak time, for the `carIdx` the button publishes, so which
 * line plays depends on the session preset and the setting. This runs the
 * harness's whole stack (`heard-rig.test-util.ts`), which also proves the
 * wiring hands both readers through.
 */
import { updateGlobalSettings } from "@iracedeck/settings";
import { describe, expect, it } from "vitest";

import { type ClipDurations, useHeardRig } from "./heard-rig.test-util.js";

const CLIP_MS: ClipDurations = [
  [/\/car-number\//, 900],
  [/\/names\//, 600],
  [/\/(?:gap|briefing)\//, 3000],
];

/** Button, the numbered and numberless line, then the line that follows a name. */
const AHEAD_BUTTONS = [
  ["gap-trend-ahead-closing", "gap/ahead-closing", "briefing/is-ahead-catching"],
  ["gap-trend-ahead-opening", "gap/ahead-opening", "briefing/is-pulling-away"],
  ["gap-threshold-ahead", "gap/threshold-ahead", "briefing/is-right-in-front"],
] as const;
const BEHIND_BUTTONS = [
  ["gap-trend-behind-closing", "gap/behind-closing"],
  ["gap-trend-behind-opening", "gap/behind-opening"],
  ["gap-threshold-behind", "gap/threshold-behind"],
] as const;

describe("whom the buttons are heard to name (issues #1172, #2230)", () => {
  const { boot, press, heard } = useHeardRig(CLIP_MS);

  it.each([
    ...AHEAD_BUTTONS.flatMap(([id, line, named]) => [
      ["race", "name", id, ["names/chris", named]] as const,
      ["race", "number", id, [`${line}-intro`, "car-number/19"]] as const,
      ["race-car-numbers", "name", id, [`${line}-intro`, "car-number/09"]] as const,
      ["practice", "name", id, [line]] as const,
    ]),
    ...BEHIND_BUTTONS.flatMap(([id, line]) => [
      ["race", "name", id, [`${line}-intro`, "car-number/8"]] as const,
      ["race-car-numbers", "name", id, [`${line}-intro`, "car-number/105"]] as const,
      ["practice", "name", id, [line]] as const,
    ]),
  ])("on the %s preset, by %s, %s", (preset, by, id, line) => {
    boot(preset);
    updateGlobalSettings({ raceEngineerCallDriversBy: by });
    press(id);

    expect(heard()).toEqual(line);
  });

  it.each([
    ["fastest-lap-taken-named", "name", ["names/chris", "fastest-lap/taken-from-you"]],
    ["fastest-lap-taken-named", "number", ["car-number/19", "fastest-lap/taken-from-you"]],
    ["fastest-lap-taken", "name", ["car-number/5", "fastest-lap/taken-from-you"]],
    ["fastest-lap-other-named", "name", ["names/chris", "fastest-lap/in"]],
  ])("on the race preset, %s, by %s", (id, by, line) => {
    boot("race");
    updateGlobalSettings({ raceEngineerCallDriversBy: by });
    press(id);

    expect(heard().slice(0, 2)).toEqual(line);
  });
});
