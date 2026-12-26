/**
 * What the Gaps buttons are HEARD to say (issue #1172): the car's number is
 * read from the session info at speak time, for the `carIdx` the button
 * publishes, so which line plays depends on the session preset. This runs the
 * harness's whole stack (`heard-rig.test-util.ts`), which also proves the
 * wiring hands the reader through.
 */
import { describe, expect, it } from "vitest";

import { type ClipDurations, useHeardRig } from "./heard-rig.test-util.js";

const CLIP_MS: ClipDurations = [
  [/\/car-number\//, 900],
  [/\/gap\//, 3000],
];

const AHEAD_BUTTONS = [
  ["gap-trend-ahead-closing", "gap/ahead-closing"],
  ["gap-trend-ahead-opening", "gap/ahead-opening"],
  ["gap-threshold-ahead", "gap/threshold-ahead"],
] as const;
const BEHIND_BUTTONS = [
  ["gap-trend-behind-closing", "gap/behind-closing"],
  ["gap-trend-behind-opening", "gap/behind-opening"],
  ["gap-threshold-behind", "gap/threshold-behind"],
] as const;

describe("what the Gaps buttons are heard to say (issue #1172)", () => {
  const { boot, press, heard } = useHeardRig(CLIP_MS);

  it.each([
    ...AHEAD_BUTTONS.flatMap(([id, line]) => [
      ["race", id, [`${line}-intro`, "car-number/19"]] as const,
      ["race-car-numbers", id, [`${line}-intro`, "car-number/09"]] as const,
      ["practice", id, [line]] as const,
    ]),
    ...BEHIND_BUTTONS.flatMap(([id, line]) => [
      ["race", id, [`${line}-intro`, "car-number/8"]] as const,
      ["race-car-numbers", id, [`${line}-intro`, "car-number/105"]] as const,
      ["practice", id, [line]] as const,
    ]),
  ])("on the %s preset, %s", (preset, id, line) => {
    boot(preset);
    press(id);

    expect(heard()).toEqual(line);
  });
});
