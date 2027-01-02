import { silentLogger } from "@iracedeck/logger";
import { createFakeCommander } from "@iracedeck/sim-contract/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { dialContext, eventOf, keyContext, lastImage } from "../../shared/deck-events.test-support.js";
import { NeutralDeck } from "../../shared/neutral-deck.test-support.js";
import { ToggleUiElements, ToggleUiElementsSettings } from "./toggle-ui-elements.js";

// What every element draws and sends over iRacing is in `moved-actions.replay.test.ts`.

let deck: NeutralDeck;

afterEach(() => deck.stop());

describe("what a press asks for", () => {
  const commander = createFakeCommander();

  beforeEach(async () => {
    commander.sent.length = 0;
    deck = await NeutralDeck.start({ commander });
  });

  it.each([
    ["minimal-drive-ui", "interface.toggleMinimal"],
    ["driving-line", "interface.toggleDrivingLine"],
    ["replay-ui", "interface.toggleReplayControls"],
    [undefined, "interface.toggleDashBox"],
  ])("%s asks for %s once, from a key and from a dial's button", async (element, intent) => {
    const action = new ToggleUiElements(silentLogger);

    await action.onKeyDown(eventOf(keyContext(), { element }));
    await action.onDialDown(eventOf(dialContext(), { element }));

    expect(commander.sent.map((sent) => sent.intent)).toEqual([intent, intent]);
  });
});

describe("the settings", () => {
  beforeEach(async () => {
    deck = await NeutralDeck.start();
  });

  it("still take the mode that Splits & Reference took over", () => {
    expect(ToggleUiElementsSettings.parse({ element: "display-ref-car" }).element).toBe("display-ref-car");
    expect(ToggleUiElementsSettings.safeParse({ element: "bogus" }).success).toBe(false);
  });

  it("warn on Minimal Drive UI until its key is set, which iRacing leaves empty (#1584)", async () => {
    const key = keyContext();

    await new ToggleUiElements(silentLogger).onWillAppear(eventOf(key, { element: "minimal-drive-ui" }));
    expect(lastImage(key)).toContain("<polygon");

    deck.bind("toggleUiMinimalDriveUi");
    await Promise.resolve();
    expect(lastImage(key)).not.toContain("<polygon");
  });
});
