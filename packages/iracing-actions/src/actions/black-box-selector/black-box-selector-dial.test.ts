import { matchDeprecations } from "@iracedeck/app-constants";
import { silentLogger } from "@iracedeck/logger";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  dialContext,
  eventOf,
  KNOB,
  lastImage,
  type TestContext,
  touchOf,
  turnOf,
} from "../../shared/deck-events.test-support.js";
import { resolveDialBoxColors } from "../../shared/dial-box.js";
import { describeLateInput } from "../../shared/dial-late-input.test-support.js";
import { describePressThreshold } from "../../shared/dial-press-threshold.test-support.js";
import { NeutralDeck } from "../../shared/neutral-deck.test-support.js";
import { actionPressShapes, describePressShapes } from "../../shared/press-shape.test-support.js";
import {
  renderAdjustControlKnob,
  renderAdjustControlPendingStrip,
  renderAdjustControlStrip,
  renderBlackBoxKnob,
  renderBlackBoxStrip,
  renderSelectControlKnob,
  renderSelectControlPendingStrip,
  renderSelectControlStrip,
} from "./black-box-selector-dial-render.js";
import { ROTATIONS, SWITCHED_ROTATION } from "./black-box-selector-dial-settings.js";
import {
  buildTriggerDescription,
  DialSettings,
  GESTURE_ACTIONS,
  resolveGestures,
  ROTATION_GESTURE_DEFAULTS,
} from "./black-box-selector-dial.js";
import { BLACK_BOX_SELECTOR_UUID, BlackBoxSelector } from "./black-box-selector.js";

// What every turn and gesture taps is in `moved-actions.replay.test.ts`, and what a command dial does
// whatever its action in `command-dial-surface.test.ts`.

const PAIRS = {
  boxes: ["blackBoxCycleNext", "blackBoxCyclePrevious"],
  "select-control": ["blackBoxSelectNextControl", "blackBoxSelectPreviousControl"],
  "adjust-control": ["blackBoxIncrementControl", "blackBoxDecrementControl"],
} as const;

const SWITCHES = [
  ["select-control", "adjust-control"],
  ["adjust-control", "select-control"],
] as const;

const LOOK = { colors: resolveDialBoxColors(undefined, "#d4a017"), bindingMissing: false };
const STRIPS = {
  boxes: renderBlackBoxStrip(LOOK),
  "select-control": renderSelectControlStrip(LOOK),
  "adjust-control": renderAdjustControlStrip(LOOK),
};
const KNOBS = {
  boxes: renderBlackBoxKnob(LOOK),
  "select-control": renderSelectControlKnob(LOOK),
  "adjust-control": renderAdjustControlKnob(LOOK),
};
/** What a hold shows, by what its release switches the dial to. */
const PENDING = {
  "select-control": renderSelectControlPendingStrip(LOOK),
  "adjust-control": renderAdjustControlPendingStrip(LOOK),
};

const withDial = (dial: Record<string, unknown>) => ({ dial });
/** A dial's stored settings, with a key's beside them, which a switch must carry over. */
const stored = (dial: Record<string, unknown>) => ({ mode: "next", blackBox: "fuel", flagsOverlay: true, dial });

let deck: NeutralDeck;
let action: BlackBoxSelector;

beforeEach(async () => {
  vi.useFakeTimers();
  deck = await NeutralDeck.start();
  deck.bind(...Object.values(PAIRS).flat());
  action = new BlackBoxSelector(silentLogger);
});

afterEach(() => {
  deck.stop();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** Past the wait between two images of a dial, and with everything asked for so far carried out. */
const settle = (ms = 100) => vi.advanceTimersByTimeAsync(ms);
const tapped = () => deck.tap.mock.calls.map(([binding]) => binding);

async function appear(settings: Record<string, unknown> = {}, ctx = dialContext()): Promise<TestContext> {
  await action.onWillAppear(eventOf(ctx, settings));
  await settle();

  return ctx;
}

async function press(ctx: TestContext, settings: Record<string, unknown>, heldMs = 0): Promise<void> {
  await action.onDialDown(eventOf(ctx, settings));

  if (heldMs > 0) await vi.advanceTimersByTimeAsync(heldMs);

  await action.onDialUp(eventOf(ctx, settings));
}

/** The images the dial was sent since its spy was last cleared. */
function images(ctx: TestContext): string[] {
  const calls = ctx.setDialCanvas.mock.calls;

  return calls.map((_, i) => lastImage({ ...ctx, setDialCanvas: { mock: { calls: [calls[i]] } } } as never));
}

describe("the settings of the dial", () => {
  it("go through the boxes on a dial from before the choice", () => {
    expect(DialSettings.parse({ pressBox: "fuel" })).toMatchObject({
      rotation: "boxes",
      pressBox: "fuel",
      tapAction: "none",
      longTouchAction: "none",
    });
    expect(DialSettings.parse({}).pressBox).toBe("lap-timing");
  });

  it("tell a stored None from a slot nobody set (#1585)", () => {
    expect(DialSettings.parse({ pressAction: "none" }).pressAction).toBe("none");
    expect("pressAction" in DialSettings.parse({})).toBe(false);
    expect("longPressAction" in DialSettings.parse({})).toBe(false);
  });

  it("offer every gesture in every slot", () => {
    for (const gesture of GESTURE_ACTIONS) {
      const slots = {
        pressAction: gesture,
        longPressAction: gesture,
        tapAction: gesture,
        longTouchAction: gesture,
      };

      expect(DialSettings.parse(slots)).toMatchObject(slots);
    }
  });
});

describe("what a slot does", () => {
  it("is a table by what a turn does, for the press and the long press", () => {
    expect(ROTATION_GESTURE_DEFAULTS).toEqual({
      boxes: { pressAction: "none", longPressAction: "none" },
      "select-control": { pressAction: "toggle-control", longPressAction: "switch-rotation" },
      "adjust-control": { pressAction: "toggle-control", longPressAction: "switch-rotation" },
    });
  });

  it.each([undefined, ...ROTATIONS])("goes by what is stored before the default, with rotation %s", (rotation) => {
    const defaults = ROTATION_GESTURE_DEFAULTS[rotation ?? "boxes"];
    const resolve = (slots: Record<string, unknown>) =>
      resolveGestures(DialSettings.parse({ ...(rotation && { rotation }), ...slots }));

    expect(resolve({})).toEqual({
      press: defaults.pressAction,
      longPress: defaults.longPressAction,
      tap: "none",
      longTouch: "none",
    });

    for (const gesture of ["none", "next-control"] as const) {
      expect(resolve({ pressAction: gesture, longPressAction: gesture })).toMatchObject({
        press: gesture,
        longPress: gesture,
      });
    }
  });

  it("is nothing for a switch on a dial that goes through the boxes", () => {
    const dial = DialSettings.parse({
      pressAction: "switch-rotation",
      longPressAction: "switch-rotation",
      tapAction: "switch-rotation",
      longTouchAction: "switch-rotation",
    });

    expect(resolveGestures(dial)).toEqual({ press: "none", longPress: "none", tap: "none", longTouch: "none" });
    expect(buildTriggerDescription(dial)).toEqual({ rotate: "Cycle black boxes" });
  });

  it.each([
    [{}, { rotate: "Cycle black boxes" }],
    [
      { rotation: "select-control" },
      { rotate: "Select control", push: "Toggle selected control (hold: Switch Select / Adjust)" },
    ],
    [
      {
        rotation: "adjust-control",
        pressAction: "next-control",
        longPressAction: "previous-control",
        tapAction: "toggle-size",
        longTouchAction: "open-selected-box",
      },
      {
        rotate: "Adjust control",
        push: "Select next control (hold: Select previous control)",
        touch: "Toggle box size",
        longTouch: "Open selected box",
      },
    ],
  ])("is named in the host's hints: %j", (dial, hints) => {
    expect(buildTriggerDescription(DialSettings.parse(dial))).toEqual(hints);
  });
});

describePressShapes({
  dialContext: (id) => dialContext(id),
  appear: async (ctx, dial) => void (await appear(withDial(dial), ctx)),
  ...actionPressShapes(() => action, withDial),
  gesture: "open-selected-box",
  setThresholdMs: (ms) => deck.set({ dualPressThresholdMs: ms }),
  // An input's own settings don't count, so that a switch isn't undone by an old copy.
  readsStoredSettings: true,
  // No key declares a shape, the repeating ones included: a repeat's steps are their own feedback (#269).
  keyCases: [
    { name: "a key that opens a box", settings: { mode: "direct" }, shape: undefined },
    {
      name: "a key that repeats",
      settings: { mode: "selected-control", control: "increment" },
      shape: undefined,
    },
  ],
});

const EVERY_SLOT = withDial({
  rotation: "select-control",
  pressAction: "switch-rotation",
  longPressAction: "switch-rotation",
  tapAction: "open-selected-box",
  longTouchAction: "switch-rotation",
});

describeLateInput({
  appear: (id) => appear(EVERY_SLOT, dialContext(id)),
  disappear: (ctx) => action.onWillDisappear(eventOf(ctx, EVERY_SLOT)),
  rotate: (ctx) => action.onDialRotate(turnOf(ctx, EVERY_SLOT, 1)),
  down: (ctx) => action.onDialDown(eventOf(ctx, EVERY_SLOT)),
  up: (ctx) => action.onDialUp(eventOf(ctx, EVERY_SLOT)),
  touchTap: (ctx, hold) => action.onTouchTap(touchOf(ctx, EVERY_SLOT, hold)),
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
  it.each(ROTATIONS)("of a %s dial sends its own two commands, at most five for a flick", async (rotation) => {
    const settings = withDial({ rotation });
    const ctx = await appear(settings);
    const [up, down] = PAIRS[rotation];

    await action.onDialRotate(turnOf(ctx, settings, 2));
    await action.onDialRotate(turnOf(ctx, settings, -9));

    expect(tapped()).toEqual([up, up, down, down, down, down, down]);
  });

  it("goes by the settings the dial was given, not by an input's own copy", async () => {
    const ctx = await appear();

    await action.onDialRotate(turnOf(ctx, withDial({ rotation: "adjust-control" }), 1));
    expect(tapped()).toEqual([PAIRS.boxes[0]]);

    await action.onDidReceiveSettings(eventOf(ctx, withDial({ rotation: "adjust-control" })));
    await action.onDialRotate(turnOf(ctx, {}, 1));
    expect(tapped().at(-1)).toBe(PAIRS["adjust-control"][0]);
  });

  it("goes through the boxes when a newer version stored something this one doesn't know", async () => {
    const settings = withDial({ rotation: "sideways" });
    const ctx = await appear(settings);

    await action.onDialRotate(turnOf(ctx, settings, 1));

    expect(tapped()).toEqual([PAIRS.boxes[0]]);
  });
});

describe("a press", () => {
  it("opens the chosen box, as a key does", async () => {
    const settings = withDial({ pressAction: "open-selected-box", pressBox: "standings" });
    const ctx = await appear(settings);

    await press(ctx, settings);

    expect(tapped()).toEqual(["blackBoxStandings"]);
  });

  it("does nothing on a dial from before the choice", async () => {
    const ctx = await appear({});

    await press(ctx, {});
    await press(ctx, {}, 600);
    await action.onTouchTap(touchOf(ctx, {}, false));
    await action.onTouchTap(touchOf(ctx, {}, true));

    expect(tapped()).toEqual([]);
    expect(ctx.setSettings).not.toHaveBeenCalled();
  });
});

describe("the dial's screen", () => {
  it.each(ROTATIONS)("shows what a turn of a %s dial does, on the strip and over a knob", async (rotation) => {
    expect(lastImage(await appear(withDial({ rotation })))).toBe(STRIPS[rotation]);
    expect(lastImage(await appear(withDial({ rotation }), dialContext("knob", KNOB)))).toBe(KNOBS[rotation]);
  });

  it("is in the user's own colours (#811)", async () => {
    const ctx = await appear(withDial({ colors: { borderColor: "#112233", backgroundColor: "#445566" } }));

    expect(lastImage(ctx)).toContain('fill="#445566" stroke="#112233"');
  });

  it("warns about the commands of its own turn alone (#612)", async () => {
    deck.set({ [PAIRS["adjust-control"][1]]: "" });
    const boxes = await appear(withDial({ rotation: "boxes" }), dialContext("boxes"));
    const adjust = await appear(withDial({ rotation: "adjust-control" }), dialContext("adjust"));

    expect(lastImage(boxes)).toBe(STRIPS.boxes);
    expect(lastImage(adjust)).toBe(renderAdjustControlStrip({ ...LOOK, bindingMissing: true }));

    deck.bind(PAIRS["adjust-control"][1]);
    await settle();

    expect(lastImage(adjust)).toBe(STRIPS["adjust-control"]);
  });
});

describe("Switch Select / Adjust (#1585)", () => {
  it.each(SWITCHES)("takes a %s dial to %s, and stores only that", async (from, to) => {
    const settings = stored({ rotation: from, pressAction: "switch-rotation" });
    const ctx = await appear(settings);

    await press(ctx, settings);
    await settle();

    expect(ctx.setSettings.mock.calls).toEqual([[stored({ rotation: to, pressAction: "switch-rotation" })]]);
    expect(tapped()).toEqual([]);
    expect(lastImage(ctx)).toBe(STRIPS[to]);
    expect(ctx.setTriggerDescription).toHaveBeenLastCalledWith(
      buildTriggerDescription(DialSettings.parse({ rotation: to, pressAction: "switch-rotation" })),
    );
    expect(SWITCHED_ROTATION[from]).toBe(to);
  });

  it("holds for the next turn, though the host still hands back what it stored before", async () => {
    const settings = stored({ rotation: "select-control", pressAction: "switch-rotation" });
    const ctx = await appear(settings);

    await press(ctx, settings);
    await action.onDialRotate(turnOf(ctx, settings, 1));

    expect(tapped()).toEqual([PAIRS["adjust-control"][0]]);
  });

  it.each([
    ["a long press", "longPressAction"],
    ["a touch", "tapAction"],
    ["a long touch", "longTouchAction"],
  ])("works from %s too", async (_name, slot) => {
    const settings = stored({ rotation: "adjust-control", pressAction: "none", [slot]: "switch-rotation" });
    const ctx = await appear(settings);

    if (slot === "longPressAction") await press(ctx, settings, 600);
    else await action.onTouchTap(touchOf(ctx, settings, slot === "longTouchAction"));

    expect(ctx.setSettings).toHaveBeenCalledTimes(1);
    await settle();
    expect(lastImage(ctx)).toBe(STRIPS["select-control"]);
  });

  it("is written onto what is stored, whatever settings the release carries (#1929)", async () => {
    const settings = stored({ rotation: "select-control", pressAction: "switch-rotation" });
    const ctx = await appear(settings);

    await press(ctx, {});
    await press(ctx, { ...settings, blackBox: "tires" });

    expect(ctx.setSettings.mock.calls).toEqual([
      [stored({ rotation: "adjust-control", pressAction: "switch-rotation" })],
      [settings],
    ]);
  });

  it("is stored and turns, though the new image could not be sent", async () => {
    const settings = stored({ rotation: "select-control", pressAction: "switch-rotation" });
    const ctx = await appear(settings);

    ctx.setDialCanvas.mockRejectedValueOnce(new Error("host gone"));
    await press(ctx, settings);
    await action.onDialRotate(turnOf(ctx, settings, 1));

    expect(ctx.setSettings).toHaveBeenCalledTimes(1);
    expect(tapped()).toEqual([PAIRS["adjust-control"][0]]);
  });

  it("gives way to what the user sets afterwards", async () => {
    const settings = stored({ rotation: "select-control", pressAction: "switch-rotation" });
    const ctx = await appear(settings);

    await press(ctx, settings);
    await action.onDidReceiveSettings(eventOf(ctx, stored({ rotation: "boxes" })));
    await settle();
    await action.onDialRotate(turnOf(ctx, settings, 1));

    expect(tapped()).toEqual([PAIRS.boxes[0]]);
    expect(lastImage(ctx)).toBe(STRIPS.boxes);
  });

  it("shows the last of many quick switches", async () => {
    const settings = stored({ rotation: "select-control", pressAction: "switch-rotation" });
    const ctx = await appear(settings);

    for (let i = 0; i < 31; i++) {
      await press(ctx, settings);
      await settle(30);
    }

    await settle();

    expect(lastImage(ctx)).toBe(STRIPS["adjust-control"]);
  });
});

describe("what a hold shows (#1120, #1585)", () => {
  /** A dial on the deck with these settings, its images counted from now on. */
  async function shown(dial: Record<string, unknown>, ctx = dialContext()) {
    const settings = stored(dial);

    await appear(settings, ctx);
    ctx.setDialCanvas.mockClear();

    return { ctx, settings, hold: () => action.onDialDown(eventOf(ctx, settings)) };
  }

  it.each(SWITCHES)(
    "on a %s dial is what the release switches to, %s, from the threshold on, and the release adds one image",
    async (from, to) => {
      const { ctx, settings, hold } = await shown({ rotation: from });

      await hold();
      await settle(499);
      expect(images(ctx)).toEqual([]);

      await settle(1);
      expect(images(ctx)).toEqual([PENDING[to]]);
      expect(ctx.setSettings).not.toHaveBeenCalled();

      await action.onDialUp(eventOf(ctx, settings));
      await settle(1_000);

      // Never the old look between the two.
      expect(images(ctx)).toEqual([PENDING[to], STRIPS[to]]);
      expect(ctx.setSettings.mock.calls).toEqual([[stored({ rotation: to })]]);
    },
  );

  describe("goes by one threshold", () => {
    let held: Awaited<ReturnType<typeof shown>>;

    describePressThreshold({
      setThresholdMs: (ms) => deck.set({ dualPressThresholdMs: ms }),
      press: async () => {
        held = await shown({ rotation: "select-control", pressAction: "none" });
        await held.hold();
      },
      release: () => action.onDialUp(eventOf(held.ctx, held.settings)),
      lastFrame: () => images(held.ctx).at(-1) ?? "",
      longFired: () => held.ctx.setSettings.mock.calls.length > 0,
    });
  });

  it.each([1, 0])("goes when the dial is turned meanwhile, by %i, and the release switches nothing", async (ticks) => {
    const { ctx, settings, hold } = await shown({ rotation: "select-control" });

    await hold();
    await settle(500);
    await action.onDialRotate(turnOf(ctx, settings, ticks, true));
    await settle();

    expect(images(ctx)).toEqual([PENDING["adjust-control"], STRIPS["select-control"]]);

    await action.onDialUp(eventOf(ctx, settings));
    await settle();

    expect(images(ctx)).toHaveLength(2);
    expect(ctx.setSettings).not.toHaveBeenCalled();
  });

  it("warns about the commands it would switch to (#612)", async () => {
    deck.set({ [PAIRS["adjust-control"][0]]: "" });
    const { ctx, hold } = await shown({ rotation: "select-control" });

    await hold();
    await settle(500);

    expect(images(ctx)).toEqual([renderAdjustControlPendingStrip({ ...LOOK, bindingMissing: true })]);
  });

  it("stays through the same settings again, and the release still switches", async () => {
    const { ctx, settings, hold } = await shown({ rotation: "select-control" });

    await hold();
    await settle(200);
    await action.onDidReceiveSettings(eventOf(ctx, settings));
    await settle(400);
    await action.onDidReceiveSettings(eventOf(ctx, settings));
    await settle();
    expect(lastImage(ctx)).toBe(PENDING["adjust-control"]);

    await action.onDialUp(eventOf(ctx, settings));
    await settle();
    expect(lastImage(ctx)).toBe(STRIPS["adjust-control"]);
  });

  it.each([
    ["goes when", { rotation: "select-control", longPressAction: "none" }, STRIPS["select-control"], 0],
    ["changes when", { rotation: "adjust-control" }, PENDING["select-control"], 1],
  ])("%s new settings change what the release does", async (_how, dial, image, writes) => {
    const { ctx, hold } = await shown({ rotation: "select-control" });

    await hold();
    await settle(500);
    await action.onDidReceiveSettings(eventOf(ctx, stored(dial)));
    await settle();
    expect(lastImage(ctx)).toBe(image);

    await action.onDialUp(eventOf(ctx, stored(dial)));
    expect(ctx.setSettings).toHaveBeenCalledTimes(writes);
  });

  it("changes when a touch switches the dial meanwhile, and the release switches it back", async () => {
    const { ctx, settings, hold } = await shown({ rotation: "select-control", tapAction: "switch-rotation" });

    await hold();
    await settle(500);
    await action.onTouchTap(touchOf(ctx, settings, false));
    await settle();
    expect(lastImage(ctx)).toBe(PENDING["select-control"]);

    await action.onDialUp(eventOf(ctx, settings));
    await settle();
    expect(lastImage(ctx)).toBe(STRIPS["select-control"]);
    expect(ctx.setSettings).toHaveBeenCalledTimes(2);
  });

  it("ends with the dial, which gets no more images", async () => {
    const { ctx, settings, hold } = await shown({ rotation: "select-control" });

    await hold();
    await settle(200);
    await action.onWillDisappear(eventOf(ctx, settings));
    await settle(1_000);

    expect(images(ctx)).toEqual([]);
  });

  it.each([
    ["on a short press", { rotation: "select-control", pressAction: "none" }, 200],
    ["with nothing on the long press", { rotation: "select-control", longPressAction: "none" }, 600],
    ["for another gesture", { rotation: "select-control", longPressAction: "toggle-control" }, 600],
    ["on a dial that goes through the boxes", { rotation: "boxes", longPressAction: "switch-rotation" }, 600],
  ])("is nothing %s", async (_name, dial, heldMs) => {
    const { ctx, settings } = await shown(dial);

    await press(ctx, settings, heldMs);
    await settle(1_000);

    expect(images(ctx)).toEqual([]);
    expect(ctx.setSettings).not.toHaveBeenCalled();
  });

  it("is nothing over a knob, though the release switches", async () => {
    const { ctx, settings, hold } = await shown({ rotation: "select-control" }, dialContext("knob", KNOB));

    await hold();
    await settle(600);
    expect(images(ctx)).toEqual([]);

    await action.onDialUp(eventOf(ctx, settings));
    await settle();
    expect(images(ctx)).toEqual([KNOBS["adjust-control"]]);
  });
});

describe("on a device that only turns and clicks", () => {
  it("every press is a short one: it toggles the control and never switches", async () => {
    vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", false);
    const settings = withDial({ rotation: "adjust-control" });
    const ctx = await appear(settings, dialContext("knob", KNOB));

    await press(ctx, settings, 2_000);

    expect(tapped()).toEqual(["blackBoxToggleControl"]);
    expect(ctx.setSettings).not.toHaveBeenCalled();
  });
});

describe("a switch and a change of the user's own at the same time (#1929)", () => {
  const before = stored({ rotation: "select-control", pressAction: "switch-rotation" });
  const switched = (settings: typeof before, rotation = "adjust-control") => ({
    ...settings,
    dial: { ...settings.dial, rotation },
  });
  const recordOf = (ctx: TestContext) => action["getContextSettings"](ctx.id);

  /** Turns the dial one step, and says what it sent. */
  async function turned(ctx: TestContext): Promise<string | undefined> {
    await action.onDialRotate(turnOf(ctx, before, 1));

    return tapped().at(-1);
  }

  describe.each(["settles at once", "settles only when released"])("over a host whose write %s", (host) => {
    let held: (() => void)[];
    let ctx: TestContext;
    /** Whether the user's change is waiting behind what is being handled now. */
    let isOvertaken: boolean;

    const event = (): never =>
      ({
        action: ctx,
        payload: { settings: before },
        isSuperseded: () => isOvertaken,
        hasAppearanceEnded: () => false,
      }) as never;

    beforeEach(async () => {
      held = [];
      isOvertaken = false;
      ctx = dialContext();

      if (host !== "settles at once") {
        ctx.setSettings.mockImplementation(() => new Promise<void>((resolve) => held.push(resolve)));
      }

      await action.onWillAppear(event());
      await settle();
    });

    /** Lets `work` finish, letting go of each write it waits for. */
    async function finish(work: Promise<unknown>): Promise<void> {
      let isDone = false;

      void work.finally(() => (isDone = true));

      for (let round = 0; round < 50 && !isDone; round++) {
        for (const release of held.splice(0)) release();

        await settle(0);
      }

      await work;
    }

    async function pressOvertaken(): Promise<void> {
      await action.onDialDown(event());
      isOvertaken = true;
      await finish(action.onDialUp(event()));
    }

    it("keeps both when the change is waiting behind the release", async () => {
      await pressOvertaken();
      expect(ctx.setSettings, "not over older settings").not.toHaveBeenCalled();

      const change = { ...before, blackBox: "tires", dial: { ...before.dial, pressBox: "standings" } };

      await finish(action.onDidReceiveSettings(eventOf(ctx, change)));

      expect(ctx.setSettings.mock.calls).toEqual([[switched(change)]]);
      expect(recordOf(ctx)).toEqual(switched(change));
      expect(await turned(ctx)).toBe(PAIRS["adjust-control"][0]);
    });

    it("lets the user's own choice of the same setting win", async () => {
      await pressOvertaken();

      const change = switched(before, "boxes");

      await finish(action.onDidReceiveSettings(eventOf(ctx, change)));

      expect(ctx.setSettings).not.toHaveBeenCalled();
      expect(recordOf(ctx)).toEqual(change);
      expect(await turned(ctx)).toBe(PAIRS.boxes[0]);
    });

    it("keeps both when the change comes after the switch", async () => {
      await finish(press(ctx, before));

      const change = { ...switched(before), blackBox: "tires" };

      await finish(action.onDidReceiveSettings(eventOf(ctx, change)));
      expect(recordOf(ctx)).toEqual(change);

      await finish(press(ctx, change));
      expect(ctx.setSettings.mock.calls.at(-1)).toEqual([switched(change, "select-control")]);
    });

    it("switches back on a second press while the first is being stored (#957)", async () => {
      const first = press(ctx, before);

      await settle(0);
      await finish(Promise.all([first, press(ctx, before)]));

      expect(ctx.setSettings.mock.calls).toEqual([[switched(before)], [before]]);
      expect(recordOf(ctx)).toEqual(before);
      expect(await turned(ctx)).toBe(PAIRS["select-control"][0]);
    });

    it("is what the deprecation badge goes by at once (#1813)", async () => {
      const rule = {
        id: "test-black-box-dial-adjust",
        actionUuids: [BLACK_BOX_SELECTOR_UUID],
        deprecatedIn: "3.12.0",
        setting: { surface: "dial", paths: ["dial.rotation"], unsetValue: "boxes", values: ["adjust-control"] },
        replacement: { actionUuid: "com.iracedeck.sd.core.test", actionName: "Test" },
      } as const;
      const hasBadge = () => matchDeprecations([rule], "dial", recordOf(ctx)).length > 0;

      expect(hasBadge()).toBe(false);

      const pressed = press(ctx, before);

      await settle(0);
      expect(hasBadge()).toBe(true);
      await finish(pressed);
    });
  });
});
