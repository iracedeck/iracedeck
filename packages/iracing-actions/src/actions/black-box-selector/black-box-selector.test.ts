import { BINDING_WARNING_GLYPH } from "@iracedeck/deck-core";
import { silentLogger } from "@iracedeck/logger";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { eventOf, keyContext, lastImage, type TestContext } from "../../shared/deck-events.test-support.js";
import { NeutralDeck } from "../../shared/neutral-deck.test-support.js";
import { BlackBoxSelector, BlackBoxSelectorSettings, repeatsWhileHeld } from "./black-box-selector.js";

// What every mode draws and taps is in `moved-actions.replay.test.ts`; the dial is in `black-box-selector-dial.test.ts`.

let deck: NeutralDeck;
let action: BlackBoxSelector;

beforeEach(async () => {
  deck = await NeutralDeck.start();
  action = new BlackBoxSelector(silentLogger);
});

afterEach(() => {
  deck.stop();
  vi.useRealTimers();
});

describe("the settings", () => {
  it("open Lap Timing on a new key", () => {
    expect(BlackBoxSelectorSettings.parse({})).toMatchObject({
      mode: "direct",
      blackBox: "lap-timing",
      control: "next",
      dial: { rotation: "boxes" },
    });
  });

  it("keep a key's own when the dial's can't be read", () => {
    expect(BlackBoxSelectorSettings.parse({ blackBox: "fuel", dial: "broken" })).toMatchObject({
      blackBox: "fuel",
      dial: { rotation: "boxes" },
    });
  });
});

describe("a press", () => {
  it.each([
    [{ blackBox: "fuel" }, "blackBoxFuel"],
    [{ mode: "next" }, "blackBoxCycleNext"],
    [{ mode: "toggle-size" }, "blackBoxToggleSize"],
    [{ mode: "selected-control", control: "toggle" }, "blackBoxToggleControl"],
  ])("with %j taps %s", async (settings, binding) => {
    await action.onKeyDown(eventOf(keyContext(), settings));

    expect(deck.tap.mock.calls).toEqual([[binding]]);
  });
});

describe("holding a key (#1585)", () => {
  const INCREMENT = { mode: "selected-control", control: "increment" };

  it("repeats a change of the selected control's value, and nothing else", () => {
    const repeats = (settings: Record<string, unknown>) => repeatsWhileHeld(BlackBoxSelectorSettings.parse(settings));

    expect(repeats(INCREMENT)).toBe(true);
    expect(repeats({ mode: "selected-control", control: "decrement" })).toBe(true);

    for (const control of ["next", "previous", "toggle"]) {
      expect(repeats({ mode: "selected-control", control }), control).toBe(false);
    }

    // The control stays stored in the other modes, and means nothing there.
    expect(repeats({ mode: "direct", control: "increment" })).toBe(false);
  });

  it.each<[string, (key: TestContext) => Promise<void>]>([
    ["the release", (key) => action.onKeyUp(eventOf(key, INCREMENT))],
    ["new settings", (key) => action.onDidReceiveSettings(eventOf(key, INCREMENT))],
    ["the key going away", (key) => action.onWillDisappear(eventOf(key, INCREMENT))],
  ])("goes on until %s", async (_name, end) => {
    vi.useFakeTimers();
    const key = keyContext();

    await action.onWillAppear(eventOf(key, INCREMENT));
    await action.onKeyDown(eventOf(key, INCREMENT));
    await vi.advanceTimersByTimeAsync(2_000);

    const taps = deck.tap.mock.calls.length;

    expect(taps).toBeGreaterThan(2);

    await end(key);
    await vi.advanceTimersByTimeAsync(2_000);

    expect(deck.tap).toHaveBeenCalledTimes(taps);
  });
});

describe("the missing-binding warning (#612)", () => {
  it("is about the one box or control the key sends", async () => {
    deck.bind("blackBoxFuel");
    const fuel = keyContext("fuel");
    const tires = keyContext("tires");

    await action.onWillAppear(eventOf(fuel, { blackBox: "fuel" }));
    await action.onWillAppear(eventOf(tires, { blackBox: "tires" }));

    expect(lastImage(fuel)).not.toContain(BINDING_WARNING_GLYPH);
    expect(lastImage(tires)).toContain(BINDING_WARNING_GLYPH);
  });
});
