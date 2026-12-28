/**
 * What "Flags → Caution → leader catches the pace car" is HEARD to say (issue
 * #1170). The call asks at speak time whether the caution is still waving, so
 * the event reaching the bus does not settle what plays. This runs the
 * harness's whole stack (`heard-rig.test-util.ts`) and asserts the clips
 * handed to the Voice channel.
 */
import { describe, expect, it } from "vitest";

import { type ClipDurations, useHeardRig } from "./heard-rig.test-util.js";

const LEADER_CAUGHT = "flag-caution-leader-caught";

/** The longest take of each pool this button draws on in the reference voice, rounded up. */
const CLIP_MS: ClipDurations = [
  [/\/car-number\//, 900],
  [/\/flags\/caution-waving/, 3300],
  [/\/caution\/follow-/, 1800],
  [/\/caution\/pace-car-out/, 1500],
  [/\/caution\/leader-caught/, 4400],
  [/\/caution\/two-to-green/, 1300],
  [/\/caution\/restart/, 1700],
];

describe('what "Caution → leader catches the pace car" is heard to say (issue #1170)', () => {
  const { boot, publish, press, heard, heardAndCleared } = useHeardRig(CLIP_MS);

  const RUN = [
    "flags/caution-waving",
    // "…behind" + "car eleven".
    "caution/follow-behind",
    "car-number/11",
    "caution/pace-car-out",
    "caution/leader-caught",
    // "Two to green." + its car-to-follow lead-in + "car eleven".
    "caution/two-to-green",
    "caution/restart-behind",
    "car-number/11",
    "caution/restart",
  ];

  it.each(["race", "race-oval"])("speaks the call once, between the pace car and two to green, on %s", (preset) => {
    boot(preset);
    press(LEADER_CAUGHT);

    expect(heardAndCleared()).toEqual(RUN);

    // A second press is a second caution.
    press(LEADER_CAUGHT);
    expect(heard()).toEqual(RUN);
  });

  it("control: the event published by hand with no caution out is silent", () => {
    boot("race");
    publish("caution.leaderCaughtPaceCar");

    expect(heard()).toEqual([]);
  });
});
