import { type IDeckActionHandler, withHoldsEnded } from "@iracedeck/deck-core";
import { silentLogger } from "@iracedeck/logger";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { dialContext, eventOf, keyContext } from "../../shared/deck-events.test-support.js";
import { NeutralDeck } from "../../shared/neutral-deck.test-support.js";
import { LookDirection, LookDirectionSettings } from "./look-direction.js";

// What every direction draws and holds is in `moved-actions.replay.test.ts`.

let deck: NeutralDeck;
let action: IDeckActionHandler<LookDirectionSettings>;

beforeEach(async () => {
  deck = await NeutralDeck.start();
  // As the plugin runs every action: the end of a press lets go of what it holds.
  action = withHoldsEnded(new LookDirection(silentLogger) as IDeckActionHandler<LookDirectionSettings>);
});

afterEach(() => deck.stop());

describe("Look Direction", () => {
  it("looks for as long as the key is down", async () => {
    const key = keyContext();

    await action.onKeyDown!(eventOf(key, { direction: "look-right" }));
    expect(deck.hold.mock.calls).toEqual([["key", "lookDirectionRight"]]);
    expect(deck.release).not.toHaveBeenCalled();

    await action.onKeyUp!(eventOf(key, { direction: "look-right" }));
    expect(deck.release.mock.calls).toEqual([["key"]]);
    expect(deck.tap).not.toHaveBeenCalled();
  });

  it("does the same for a dial's button", async () => {
    const dial = dialContext();

    await action.onDialDown!(eventOf(dial, { direction: "look-up" }));
    await action.onDialUp!(eventOf(dial, { direction: "look-up" }));

    expect(deck.hold.mock.calls).toEqual([["dial", "lookDirectionUp"]]);
    expect(deck.release.mock.calls).toEqual([["dial"]]);
  });

  it("stops looking when the key goes away while it is down", async () => {
    const key = keyContext();

    await action.onKeyDown!(eventOf(key, {}));
    await action.onWillDisappear!(eventOf(key, {}));

    expect(deck.release).toHaveBeenCalledWith("key");
  });

  it("holds two keys apart", async () => {
    await action.onKeyDown!(eventOf(keyContext("left"), { direction: "look-left" }));
    await action.onKeyDown!(eventOf(keyContext("down"), { direction: "look-down" }));
    await action.onKeyUp!(eventOf(keyContext("left"), { direction: "look-left" }));

    expect(deck.hold.mock.calls).toEqual([
      ["left", "lookDirectionLeft"],
      ["down", "lookDirectionDown"],
    ]);
    expect(deck.release.mock.calls).toEqual([["left"]]);
  });

  it("looks left until the user chooses", () => {
    expect(LookDirectionSettings.parse({}).direction).toBe("look-left");
  });
});
