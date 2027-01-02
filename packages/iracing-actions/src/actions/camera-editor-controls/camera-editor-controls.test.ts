import { silentLogger } from "@iracedeck/logger";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { dialContext, eventOf, keyContext } from "../../shared/deck-events.test-support.js";
import { NeutralDeck } from "../../shared/neutral-deck.test-support.js";
import { CAMERA_EDITOR_CONTROL_COMMANDS } from "./camera-editor-controls-commands.js";
import { CameraEditorControls, CameraEditorControlsSettings } from "./camera-editor-controls.js";

// What every control draws and taps is in `moved-actions.replay.test.ts`.

let deck: NeutralDeck;

beforeEach(async () => {
  deck = await NeutralDeck.start();
});

afterEach(() => deck.stop());

describe("Camera Editor Controls", () => {
  it("taps the control's own key once, from a key and from a dial's button", async () => {
    const action = new CameraEditorControls(silentLogger);

    await action.onKeyDown(eventOf(keyContext(), { control: "insert-camera" }));
    await action.onDialDown(eventOf(dialContext(), {}));

    expect(deck.tap.mock.calls).toEqual([["camCtrlInsertCamera"], ["camCtrlOpenCameraTool"]]);
  });

  it("offers every control it has a command for", () => {
    expect([...CameraEditorControlsSettings.shape.control.unwrap().options].sort()).toEqual(
      Object.keys(CAMERA_EDITOR_CONTROL_COMMANDS).sort(),
    );
  });
});
