import { silentLogger } from "@iracedeck/logger";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { eventOf, keyContext, lastImage, textsOf } from "../../shared/deck-events.test-support.js";
import { NeutralDeck } from "../../shared/neutral-deck.test-support.js";
import { CAMERA_EDITOR_CONTROL_COMMANDS } from "../camera-editor-controls/camera-editor-controls-commands.js";
import { CAMERA_EDITOR_PARAMETERS } from "./camera-editor-adjustments-commands.js";
import { GESTURE_ACTIONS, identityLabelScaleFor, PARAMETERS } from "./camera-editor-adjustments-dial.js";
import { CameraEditorAdjustments } from "./camera-editor-adjustments.js";

// What every parameter draws and taps, on a key and on a dial, is in `moved-actions.replay.test.ts`.

let deck: NeutralDeck;

beforeEach(async () => {
  deck = await NeutralDeck.start();
});

afterEach(() => deck.stop());

describe("a key", () => {
  it.each([
    ["increase", "camEditPitchIncrease"],
    ["decrease", "camEditPitchDecrease"],
  ])("holds its parameter's key: %s (#2097)", async (direction, binding) => {
    const key = keyContext();

    await new CameraEditorAdjustments(silentLogger).onKeyDown(eventOf(key, { adjustment: "pitch", direction }));

    expect(deck.hold.mock.calls).toEqual([[key.id, binding]]);
    expect(deck.minHoldMs()).toBe(100);
    expect(deck.tap).not.toHaveBeenCalled();
  });

  it("sends and shows the same either way where there is no direction", async () => {
    const images = [];

    for (const direction of ["increase", "decrease"]) {
      const key = keyContext(direction);
      const settings = { adjustment: "auto-set-mic-gain", direction };
      const action = new CameraEditorAdjustments(silentLogger);

      await action.onWillAppear(eventOf(key, settings));
      await action.onKeyDown(eventOf(key, settings));
      images.push(textsOf(lastImage(key)));
    }

    expect(images).toEqual([
      ["A", "MIC GAIN", "AUTO"],
      ["A", "MIC GAIN", "AUTO"],
    ]);
    expect(deck.tap.mock.calls).toEqual([["camEditAutoSetMicGain"], ["camEditAutoSetMicGain"]]);
  });
});

describe("the dial", () => {
  it("offers every one-shot of Camera Editor Controls as a gesture (#804)", () => {
    expect(new Set(GESTURE_ACTIONS)).toEqual(
      new Set(["auto-mic-gain", ...Object.keys(CAMERA_EDITOR_CONTROL_COMMANDS), "none"]),
    );
  });

  it("names a parameter smaller the longer the name is, so that it fits the box", () => {
    const names = CAMERA_EDITOR_PARAMETERS.map((parameter) => PARAMETERS[parameter].name).sort(
      (one, other) => one.length - other.length,
    );
    const scales = names.map(identityLabelScaleFor);

    expect(scales).toEqual([...scales].sort((one, other) => other - one));
    expect(scales[0]).toBeGreaterThan(scales.at(-1)!);
  });
});
