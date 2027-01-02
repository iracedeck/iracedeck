import { describe, expect, it } from "vitest";

import { dialPressIntent, isDialPressAvailable, isKeyAvailable } from "./audio-controls-commands.js";
import { DIAL_CATEGORIES, DIAL_PRESS_ACTIONS } from "./audio-controls-settings.js";

const KEY_ACTIONS = ["volume-up", "volume-down", "mute", "mute-driver"] as const;

describe("which keys do anything (#1196)", () => {
  const VOLUME = ["volume-up", "volume-down"];

  it.each([
    // It ignores the other select.
    ["push-to-talk", KEY_ACTIONS],
    ["voice-chat", KEY_ACTIONS],
    ["master", VOLUME],
    ["race-engineer", VOLUME],
    ["radar", VOLUME],
  ] as const)("%s: %j", (category, available) => {
    expect(KEY_ACTIONS.filter((action) => isKeyAvailable({ category, action }))).toEqual(available);
  });
});

describe("which presses a dial's Mode offers (#863, #1015, #1196)", () => {
  const offered = (category: (typeof DIAL_CATEGORIES)[number]) =>
    DIAL_PRESS_ACTIONS.filter((pressAction) => isDialPressAvailable({ category, pressAction }));

  it("every one of them Push to Talk, and otherwise its own", () => {
    expect(Object.fromEntries(DIAL_CATEGORIES.map((category) => [category, offered(category)]))).toEqual({
      "voice-chat": ["push-to-talk", "mute-unmute", "mute-driver"],
      master: ["push-to-talk"],
      // No Mute / Unmute: iRacing can only cut the call that is playing.
      spotter: ["push-to-talk", "skip-call"],
      "race-engineer": ["push-to-talk", "mute-unmute"],
      radar: ["push-to-talk", "mute-unmute"],
    });
  });

  it("asks the sim for nothing to mute one of iRaceDeck's own sounds", () => {
    expect(dialPressIntent({ category: "radar", pressAction: "mute-unmute" })).toBeNull();
  });
});
