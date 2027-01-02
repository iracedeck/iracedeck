import { bindingWarningSvg } from "@iracedeck/deck-core";
import { silentLogger } from "@iracedeck/logger";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { dialContext, eventOf, keyContext, lastImage, touchOf } from "../../shared/deck-events.test-support.js";
import { bringPointerToSim } from "../../shared/mouse-to-sim.js";
import { NeutralDeck } from "../../shared/neutral-deck.test-support.js";
import { DialSettings } from "./view-adjustment-dial.js";
import { ViewAdjustment } from "./view-adjustment.js";

vi.mock("../../shared/mouse-to-sim.js", () => ({ bringPointerToSim: vi.fn() }));

// What every adjustment draws and taps, on a key and on a dial, is in `moved-actions.replay.test.ts`.

let deck: NeutralDeck;

beforeEach(async () => {
  vi.mocked(bringPointerToSim).mockClear();
  deck = await NeutralDeck.start();
});

afterEach(() => deck.stop());

describe("a key", () => {
  it.each([
    [{}, "viewAdjustFovIncrease"],
    [{ adjustment: "horizon", direction: "decrease" }, "viewAdjustHorizonDown"],
    [{ adjustment: "driver-height", direction: "increase" }, "viewAdjustDriverHeightUp"],
    [{ adjustment: "ui-size", direction: "decrease" }, "viewAdjustUiSizeDecrease"],
  ])("with %j holds %s (#2097)", async (settings, binding) => {
    const key = keyContext();

    await new ViewAdjustment(silentLogger).onKeyDown(eventOf(key, settings));

    expect(deck.hold.mock.calls).toEqual([[key.id, binding]]);
    expect(deck.minHoldMs()).toBe(100);
    expect(deck.tap).not.toHaveBeenCalled();
    expect(bringPointerToSim).not.toHaveBeenCalled();
  });

  it("taps to recenter, which happens once", async () => {
    await new ViewAdjustment(silentLogger).onKeyDown(eventOf(keyContext(), { adjustment: "recenter-vr" }));

    expect(deck.tap.mock.calls).toEqual([["viewAdjustRecenterVr"]]);
    expect(deck.hold).not.toHaveBeenCalled();
  });

  it("brings the pointer to the sim, which needs no key of iRacing's (#926)", async () => {
    const key = keyContext();
    const action = new ViewAdjustment(silentLogger);
    const settings = { adjustment: "mouse-to-sim", direction: "decrease" };

    await action.onWillAppear(eventOf(key, settings));
    await action.onKeyDown(eventOf(key, settings));

    expect(bringPointerToSim).toHaveBeenCalledTimes(1);
    expect(deck.tap).not.toHaveBeenCalled();
    expect(lastImage(key)).not.toContain(bindingWarningSvg());
  });
});

describe("the dial", () => {
  it("recenters on a press until the user chooses, and does nothing on a touch or a long press", () => {
    expect(DialSettings.parse({})).toMatchObject({
      setting: "fov",
      pressAction: "recenter-vr",
      longPressAction: "none",
      tapAction: "none",
      longTouchAction: "none",
    });
  });

  it("brings the pointer to the sim from a press and from a touch", async () => {
    const dial = dialContext();
    const settings = { dial: { pressAction: "mouse-to-sim", tapAction: "mouse-to-sim" } };
    const action = new ViewAdjustment(silentLogger);

    await action.onWillAppear(eventOf(dial, settings));
    await action.onDialDown(eventOf(dial, settings));
    await action.onDialUp(eventOf(dial, settings));
    await action.onTouchTap(touchOf(dial, settings, false));

    expect(bringPointerToSim).toHaveBeenCalledTimes(2);
    expect(deck.tap).not.toHaveBeenCalled();
  });
});
