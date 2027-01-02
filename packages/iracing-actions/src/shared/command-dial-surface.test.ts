import { silentLogger } from "@iracedeck/logger";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DialSettings, SPLITS_DIAL } from "../actions/splits-delta-cycle/splits-delta-cycle-dial.js";
import { SplitsDeltaCycle } from "../actions/splits-delta-cycle/splits-delta-cycle.js";
import { buildTriggerDescription } from "./command-dial-surface.js";
import {
  dialContext,
  eventOf,
  KNOB,
  lastImage,
  type TestContext,
  textsOf,
  touchOf,
  turnOf,
} from "./deck-events.test-support.js";
import { describeLateInput } from "./dial-late-input.test-support.js";
import { NeutralDeck } from "./neutral-deck.test-support.js";
import { actionPressShapes, describePressShapes } from "./press-shape.test-support.js";

/**
 * What the dial of every action on `CommandAction` does, seen through Splits &
 * Reference's. What each action's own tables say is held to a recording in
 * `actions/moved-actions.replay.test.ts`.
 */

const NEXT = "splitsDeltaNext";
const PREVIOUS = "splitsDeltaPrevious";
const REFERENCE = "toggleUiDisplayRefCar";
const SECTOR_START = "splitsDeltaCustomSectorStart";

const EVERY_SLOT = {
  pressAction: "toggle-ref-car",
  longPressAction: "custom-sector-start",
  tapAction: "toggle-ref-car",
  longTouchAction: "custom-sector-start",
};

const withDial = (dial: Record<string, unknown>) => ({ dial });

let deck: NeutralDeck;
let action: SplitsDeltaCycle;

beforeEach(async () => {
  vi.useFakeTimers();
  deck = await NeutralDeck.start();
  deck.bind(NEXT, PREVIOUS);
  action = new SplitsDeltaCycle(silentLogger);
});

afterEach(() => {
  deck.stop();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function appear(settings: Record<string, unknown> = {}, ctx = dialContext()): Promise<TestContext> {
  await action.onWillAppear(eventOf(ctx, settings));
  await vi.advanceTimersByTimeAsync(100);

  return ctx;
}

/** Presses the dial's button for this long, as a host does. */
async function press(ctx: TestContext, settings: Record<string, unknown>, heldMs = 0): Promise<void> {
  await action.onDialDown(eventOf(ctx, settings));
  await vi.advanceTimersByTimeAsync(heldMs);
  await action.onDialUp(eventOf(ctx, settings));
}

const tapped = () => deck.tap.mock.calls.map(([binding]) => binding);

describe("the hints a host shows", () => {
  const hints = (dial: Record<string, unknown>) => buildTriggerDescription(SPLITS_DIAL, DialSettings.parse(dial));

  it("name the turn, and a press with its long press", () => {
    expect(hints(EVERY_SLOT)).toEqual({
      rotate: "Cycle splits / delta mode",
      push: "Toggle Reference Car (hold: Custom Sector Start)",
      touch: "Toggle Reference Car",
      longTouch: "Custom Sector Start",
    });
  });

  it("leave out a slot that does nothing", () => {
    expect(hints({ pressAction: "none" })).toEqual({ rotate: "Cycle splits / delta mode" });
    expect(hints({ pressAction: "none", longPressAction: "active-reset-run" })).toEqual({
      rotate: "Cycle splits / delta mode",
      push: "Hold: Reset to Start Point",
    });
  });
});

describePressShapes({
  dialContext: (id) => dialContext(id),
  appear: async (ctx, dial) => void (await appear(withDial(dial), ctx)),
  ...actionPressShapes(() => action, withDial),
  gesture: "toggle-ref-car",
  setThresholdMs: (ms) => deck.set({ dualPressThresholdMs: ms }),
  readsStoredSettings: false,
  // The wrapper's own default, a tap.
  keyCases: [
    { name: "a mode that sends one thing declares no shape", settings: { mode: "cycle" }, shape: undefined },
    {
      name: "nor does one that lasts for as long as the key is pressed, so it never double-bleeps (#2267)",
      settings: { mode: "active-reset-run" },
      shape: undefined,
    },
  ],
});

describeLateInput({
  appear: (id) => appear(withDial(EVERY_SLOT), dialContext(id)),
  disappear: (ctx) => action.onWillDisappear(eventOf(ctx, withDial(EVERY_SLOT))),
  rotate: (ctx) => action.onDialRotate(turnOf(ctx, withDial(EVERY_SLOT), 1)),
  down: (ctx) => action.onDialDown(eventOf(ctx, withDial(EVERY_SLOT))),
  up: (ctx) => action.onDialUp(eventOf(ctx, withDial(EVERY_SLOT))),
  touchTap: (ctx, hold) => action.onTouchTap(touchOf(ctx, withDial(EVERY_SLOT), hold)),
  contexts: () => action["dialSurface"]["contextsState"],
  sent: (ctx) => ({
    tapBinding: deck.tap,
    setDialCanvas: ctx.setDialCanvas,
    setFeedback: ctx.setFeedback,
    setImage: ctx.setImage,
    setTriggerDescription: ctx.setTriggerDescription,
    setSettings: ctx.setSettings,
  }),
});

describe("a turn", () => {
  it.each([
    ["one step clockwise", 1, [NEXT]],
    ["one the other way", -1, [PREVIOUS]],
    ["a step for each tick", 3, [NEXT, NEXT, NEXT]],
    ["at most five for a flick", 12, [NEXT, NEXT, NEXT, NEXT, NEXT]],
    ["at most five for one the other way", -12, [PREVIOUS, PREVIOUS, PREVIOUS, PREVIOUS, PREVIOUS]],
    ["nothing for no tick", 0, []],
  ])("is %s", async (_case, ticks, sent) => {
    const ctx = await appear();

    await action.onDialRotate(turnOf(ctx, {}, ticks));

    expect(tapped()).toEqual(sent);
  });

  it("works although the dial's first image could not be sent", async () => {
    const ctx = dialContext();

    ctx.setDialCanvas.mockRejectedValueOnce(new Error("socket closed"));
    await appear({}, ctx);
    await action.onDialRotate(turnOf(ctx, {}, 1));

    expect(tapped()).toEqual([NEXT]);
  });
});

describe("a gesture", () => {
  it.each([
    ["a press", 0, REFERENCE],
    ["a long press", 600, SECTOR_START],
  ])("%s runs its slot", async (_case, heldMs, binding) => {
    const ctx = await appear(withDial(EVERY_SLOT));

    await press(ctx, withDial(EVERY_SLOT), heldMs);

    expect(tapped()).toEqual([binding]);
  });

  it.each([
    ["a touch", false, REFERENCE],
    ["a long touch", true, SECTOR_START],
  ])("%s runs its slot", async (_case, hold, binding) => {
    const ctx = await appear(withDial(EVERY_SLOT));

    await action.onTouchTap(touchOf(ctx, withDial(EVERY_SLOT), hold));

    expect(tapped()).toEqual([binding]);
  });

  it("does nothing in a slot set to None", async () => {
    const settings = withDial({ pressAction: "none" });
    const ctx = await appear(settings);

    await press(ctx, settings);
    await press(ctx, settings, 600);
    await action.onTouchTap(touchOf(ctx, settings, false));

    expect(tapped()).toEqual([]);
  });

  it("is not run by a press the dial was turned in", async () => {
    const ctx = await appear(withDial(EVERY_SLOT));

    await action.onDialDown(eventOf(ctx, withDial(EVERY_SLOT)));
    await action.onDialRotate(turnOf(ctx, withDial(EVERY_SLOT), 1, true));
    await action.onDialUp(eventOf(ctx, withDial(EVERY_SLOT)));

    expect(tapped()).toEqual([NEXT]);
  });
});

describe("on a device that only turns and clicks", () => {
  beforeEach(() => vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", false));

  it("every press is a short one, and neither a touch nor a hint gets anywhere", async () => {
    const ctx = await appear(withDial(EVERY_SLOT), dialContext("knob", KNOB));

    await press(ctx, withDial(EVERY_SLOT), 3_000);
    await action.onTouchTap(touchOf(ctx, withDial(EVERY_SLOT), false));

    expect(tapped()).toEqual([REFERENCE]);
    expect(ctx.setTriggerDescription).not.toHaveBeenCalled();
    expect(textsOf(lastImage(ctx))).toEqual(["DELTA"]);
  });
});

describe("the dial's screen", () => {
  it("is a box on the strip, with a name card in the deck's own app", async () => {
    const ctx = await appear();

    expect(lastImage(ctx)).toContain('viewBox="0 0 200 100"');
    expect(textsOf(lastImage(ctx))).toEqual(["DELTA"]);
    expect(ctx.setImage).toHaveBeenCalledTimes(1);
  });

  it("has no name card where the screen is over a knob, and nothing where there is no screen", async () => {
    const knob = await appear({}, dialContext("knob", KNOB));
    const blind = await appear({}, dialContext("blind", null));

    expect(lastImage(knob)).toContain('viewBox="0 0 176 112"');
    expect(knob.setImage).not.toHaveBeenCalled();
    expect(blind.setDialCanvas).not.toHaveBeenCalled();
    expect(blind.setImage).not.toHaveBeenCalled();
  });

  it("warns while either way of a turn has no key, and stops when both have one (#612)", async () => {
    deck.set({ [PREVIOUS]: "" });
    const ctx = await appear();

    expect(lastImage(ctx)).toContain("<polygon");

    deck.bind(PREVIOUS);
    await vi.advanceTimersByTimeAsync(100);

    expect(lastImage(ctx)).not.toContain("<polygon");
  });

  it("follows new settings, and so do its hints", async () => {
    const ctx = await appear();
    const settings = withDial({ pressAction: "none", colors: { borderColor: "#112233" } });

    await action.onDidReceiveSettings(eventOf(ctx, settings));
    await vi.advanceTimersByTimeAsync(100);

    expect(lastImage(ctx)).toContain('stroke="#112233"');
    expect(ctx.setTriggerDescription).toHaveBeenLastCalledWith({ rotate: "Cycle splits / delta mode" });
  });

  it("shows nothing during a hold: what these gestures do can't be known beforehand (#1120)", async () => {
    const ctx = await appear(withDial(EVERY_SLOT));

    ctx.setDialCanvas.mockClear();
    await press(ctx, withDial(EVERY_SLOT), 900);
    await vi.advanceTimersByTimeAsync(200);

    expect(ctx.setDialCanvas).not.toHaveBeenCalled();
  });
});
