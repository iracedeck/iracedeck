import { type IDeckActionHandler, withHoldsEnded } from "@iracedeck/deck-core";
import { silentLogger } from "@iracedeck/logger";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CameraEditorAdjustments } from "../actions/camera-editor-adjustments/camera-editor-adjustments.js";
import { CockpitMisc } from "../actions/cockpit-misc/cockpit-misc.js";
import { ForceFeedback } from "../actions/force-feedback/force-feedback.js";
import { SplitsDeltaCycle } from "../actions/splits-delta-cycle/splits-delta-cycle.js";
import { ViewAdjustment } from "../actions/view-adjustment/view-adjustment.js";
import { dialContext, eventOf, keyContext, lastImage, textsOf } from "./deck-events.test-support.js";
import { NeutralDeck } from "./neutral-deck.test-support.js";
import { OrderedActionHost } from "./ordered-action-host.test-support.js";

/** What every action on `CommandAction` does with a key and with its settings. */

const VERSION = "9.9.9";

let deck: NeutralDeck;

beforeEach(async () => {
  deck = await NeutralDeck.start({ version: VERSION });
});

afterEach(() => deck.stop());

describe("a key", () => {
  const RESET = { mode: "active-reset-run" };

  it("taps what its mode asks for when it goes down, and nothing when it is let go", async () => {
    const action = new SplitsDeltaCycle(silentLogger);
    const key = keyContext();

    await action.onKeyDown(eventOf(key, { mode: "cycle", direction: "previous" }));
    await action.onKeyUp(eventOf(key));

    expect(deck.tap.mock.calls).toEqual([["splitsDeltaPrevious"]]);
    expect(deck.hold).not.toHaveBeenCalled();
  });

  it("holds what a mode that lasts asks for, each key its own (#1028)", async () => {
    const action = new SplitsDeltaCycle(silentLogger);

    await action.onKeyDown(eventOf(keyContext("one"), RESET));
    await action.onKeyDown(eventOf(keyContext("two"), RESET));

    expect(deck.tap).not.toHaveBeenCalled();
    expect(deck.hold.mock.calls).toEqual([
      ["one", "splitsDeltaActiveResetRun"],
      ["two", "splitsDeltaActiveResetRun"],
    ]);
  });

  it("holds a binding only iRacing has the same way, and lets it go with the key (#2097)", async () => {
    const action = withHoldsEnded(new CameraEditorAdjustments(silentLogger) as IDeckActionHandler<unknown>);
    const key = keyContext();

    await action.onKeyDown!(eventOf(key, { adjustment: "yaw", direction: "increase" }));
    expect(deck.hold.mock.calls).toEqual([[key.id, "camEditYawIncrease"]]);
    expect(deck.release).not.toHaveBeenCalled();

    await action.onKeyUp!(eventOf(key));
    expect(deck.release).toHaveBeenCalledExactlyOnceWith(key.id);
    expect(deck.tap).not.toHaveBeenCalled();
  });
});

/**
 * Dials placed before dials had settings of their own keep turning what the
 * key's setting named. `turned` is such a setting, `other` one the user may
 * pick instead, and `keyOnly` one no dial can turn.
 */
const SEEDED = [
  ["View Adjustment", ViewAdjustment, "adjustment", "horizon", "ui-size", "recenter-vr"],
  ["Cockpit Misc", CockpitMisc, "control", "dash-page-2", "dash-page-1", "toggle-wipers"],
  ["Force Feedback", ForceFeedback, "mode", "wheel-lfe", "ffb-force", "auto-compute-ffb-force"],
  ["Camera Editor Adjustments", CameraEditorAdjustments, "adjustment", "pitch", "yaw", "auto-set-mic-gain"],
] as const;

describe.each(SEEDED)("the settings of a dial of %s", (_name, Action, field, turned, other, keyOnly) => {
  describe.each([
    ["settle at once", false],
    ["settle only when released", true],
  ] as const)("over a host whose sends %s", (_case, holdSends) => {
    const host = (surface: "key" | "dial" = "dial") =>
      new OrderedActionHost(new Action(silentLogger), { holdSends, surface });

    it("take over the setting of a dial from before, beside the version stamp", async () => {
      const dial = host();

      dial.appear({ [field]: turned });
      await dial.drain();

      expect(dial.stored).toEqual({ [field]: turned, dial: { setting: turned }, addedWithVersion: VERSION });
      dial.expectNoHandlerErrors();
    });

    it("keep a change the user makes while the dial appears", async () => {
      const dial = host();
      const titleOverrides = { titleText: "MINE" };

      dial.appear({ [field]: turned });
      dial.piWrite({ [field]: turned, titleOverrides });
      await dial.drain();

      expect(dial.stored).toEqual({
        [field]: turned,
        titleOverrides,
        dial: { setting: turned },
        addedWithVersion: VERSION,
      });
      dial.expectNoHandlerErrors();
    });

    it("keep a setting the user picks for the dial while it appears", async () => {
      const dial = host();

      dial.appear({ [field]: turned });
      dial.piWrite({ [field]: turned, dial: { setting: other } });
      await dial.drain();

      expect(dial.stored).toMatchObject({ dial: { setting: other } });
      dial.expectNoHandlerErrors();
    });

    it.each([
      ["a dial with settings of its own", "dial", { [field]: turned, dial: { setting: other } }],
      ["a setting no dial can turn", "dial", { [field]: keyOnly }],
      ["a key", "key", { [field]: turned }],
    ] as const)("are left alone for %s", async (_what, surface, settings) => {
      const it = host(surface);

      it.appear(settings);
      await it.drain();

      expect(it.stored).toEqual({ ...settings, addedWithVersion: VERSION });
      it.expectNoHandlerErrors();
    });
  });
});

describe("a dial's image after such a write", () => {
  it("shows the setting carried over, not the one a new dial starts with", async () => {
    vi.useFakeTimers();

    try {
      const ctx = dialContext();

      await new ViewAdjustment(silentLogger).onWillAppear(eventOf(ctx, { adjustment: "horizon" }));
      await vi.advanceTimersByTimeAsync(200);

      expect(textsOf(lastImage(ctx))).toContain("HORIZON");
    } finally {
      vi.useRealTimers();
    }
  });
});
