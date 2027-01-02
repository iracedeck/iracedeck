import { silentLogger } from "@iracedeck/logger";
import { simState } from "@iracedeck/sim-contract/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  dialContext,
  eventOf,
  keyContext,
  lastImage,
  type TestContext,
  textsOf,
} from "../../shared/deck-events.test-support.js";
import { NeutralDeck } from "../../shared/neutral-deck.test-support.js";
import { COCKPIT_MISC_BOX, DialSettings } from "./cockpit-misc-dial.js";
import { CockpitMisc } from "./cockpit-misc.js";

// What every control draws and taps, on a key and on a dial, is in `moved-actions.replay.test.ts`.

let deck: NeutralDeck;

beforeEach(async () => {
  vi.useFakeTimers();
  deck = await NeutralDeck.start();
});

afterEach(() => {
  deck.stop();
  vi.useRealTimers();
});

describe("a key", () => {
  it.each([
    [{ control: "in-lap-mode" }, "cockpitMiscInLapMode"],
    [{ control: "dash-page-2", direction: "decrease" }, "cockpitMiscDashPage2Decrease"],
    // Not offered any more, but keys store it (#827).
    [{ control: "ffb-max-force", direction: "decrease" }, "cockpitMiscFfbForceDecrease"],
    [{}, "cockpitMiscToggleWipers"],
  ])("with %j taps %s", async (settings, binding) => {
    await new CockpitMisc(silentLogger).onKeyDown(eventOf(keyContext(), settings));

    expect(deck.tap.mock.calls).toEqual([[binding]]);
  });
});

describe("the dial", () => {
  const shown = (setting: string, ird: ReturnType<typeof simState> | null) =>
    COCKPIT_MISC_BOX.value!(ird, DialSettings.parse({ setting }));

  it("shows the page of the display it turns, and a placeholder in a car without one", () => {
    const ird = simState({ car: { dashPage1: 3 } });

    expect([shown("dash-page-1", ird), shown("dash-page-2", ird), shown("dash-page-1", null)]).toEqual([
      "3",
      "---",
      "---",
    ]);
  });

  it("follows the page, at most ten images a second, and ends on the last", async () => {
    const dial: TestContext = dialContext();

    deck.car({ dashPage1: 1 });
    await new CockpitMisc(silentLogger).onWillAppear(eventOf(dial, {}));
    await vi.advanceTimersByTimeAsync(100);
    dial.setDialCanvas.mockClear();

    for (const dashPage1 of [2, 3, 4, 5]) {
      deck.car({ dashPage1 });
      await vi.advanceTimersByTimeAsync(20);
    }

    await vi.advanceTimersByTimeAsync(100);

    expect(dial.setDialCanvas.mock.calls.length).toBeLessThanOrEqual(2);
    expect(textsOf(lastImage(dial))).toContain("5");
  });
});
