import { dataUriToSvg } from "@iracedeck/deck-core";
import { silentLogger } from "@iracedeck/logger";
import type { CarState, SimState } from "@iracedeck/sim-contract";
import { simState } from "@iracedeck/sim-contract/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DialSettings, SETUP_TRACTION_DIAL } from "../actions/setup-traction/setup-traction-dial.js";
import { SetupTraction } from "../actions/setup-traction/setup-traction.js";
import { describeLateInput } from "./dial-late-input.test-support.js";
import { describePressThreshold } from "./dial-press-threshold.test-support.js";
import { NeutralDeck } from "./neutral-deck.test-support.js";
import { actionPressShapes, describePressShapes } from "./press-shape.test-support.js";
import { buildTriggerDescription, seedDialFromLegacySetting, setupDialView } from "./setup-dial-surface.js";

/**
 * What every setup action's dial does, seen through Setup Traction's. What each
 * action's own tables say is in `actions/setup-actions.test.ts`.
 */

let deck: NeutralDeck;

const carWith = (values: Partial<CarState>): SimState => simState({ car: values });

const STRIP = { id: "sd-plus-strip", width: 200, height: 100 } as const;
const KNOB = { id: "stream-dock-knob", width: 176, height: 112 } as const;

function dialContext(id: string, canvas: typeof STRIP | typeof KNOB | null = STRIP) {
  return {
    id,
    isKey: () => false,
    isDial: () => true,
    dialCanvas: () => canvas,
    setDialCanvas: vi.fn().mockResolvedValue(undefined),
    setImage: vi.fn().mockResolvedValue(undefined),
    setTitle: vi.fn().mockResolvedValue(undefined),
    setSettings: vi.fn().mockResolvedValue(undefined),
    setFeedback: vi.fn().mockResolvedValue(undefined),
    setTriggerDescription: vi.fn().mockResolvedValue(undefined),
  };
}

type DialContext = ReturnType<typeof dialContext>;

function rotateEvent(action: DialContext, settings: Record<string, unknown>, ticks: number, pressed = false) {
  return { action, payload: { settings, ticks, pressed } };
}

function basicEvent(action: DialContext, settings: Record<string, unknown> = {}) {
  return { action, payload: { settings }, isSuperseded: () => false, hasAppearanceEnded: () => false };
}

function touchTapEvent(action: DialContext, settings: Record<string, unknown>, hold: boolean) {
  return { action, payload: { settings, tapPos: [0, 0] as [number, number], hold } };
}

/** Dial settings under the `dial` root (#795). */
function dialSettings(dial: Record<string, unknown>) {
  return { dial };
}

describe("what a dial shows and says", () => {
  describe("the value", () => {
    const shown = (setting: string, ird: SimState | null) =>
      setupDialView(SETUP_TRACTION_DIAL).view(ird, DialSettings.parse({ setting }), null).value;

    it("shows the level of the slot the dial turns, as a plain integer", () => {
      expect(shown("tc-slot-1", carWith({ tractionControlOn: true, tractionControl1: 3 }))).toBe("3");
      expect(shown("tc-slot-2", carWith({ tractionControl2: 5 }))).toBe("5");
    });

    it("shows the placeholder with no sim, and on a car without the slot", () => {
      expect(shown("tc-slot-1", null)).toBe("---");
      expect(shown("tc-slot-3", carWith({ tractionControlOn: true, tractionControl1: 3 }))).toBe("---");
    });
  });

  describe("buildTriggerDescription", () => {
    it("names the bound setting on rotate and rides the long-press on push", () => {
      const desc = buildTriggerDescription(
        SETUP_TRACTION_DIAL,
        DialSettings.parse({
          setting: "tc-slot-1",
          pressAction: "toggle-tc",
          longPressAction: "toggle-tc",
          tapAction: "none",
          longTouchAction: "none",
        }),
      );

      expect(desc.rotate).toBe("Adjust TC 1");
      expect(desc.push).toBe("Toggle TC (hold: Toggle TC)");
      expect(desc.touch).toBeUndefined();
      expect(desc.longTouch).toBeUndefined();
    });

    it("maps the touch slots and omits none slots", () => {
      const desc = buildTriggerDescription(
        SETUP_TRACTION_DIAL,
        DialSettings.parse({
          setting: "tc-slot-2",
          pressAction: "none",
          longPressAction: "none",
          tapAction: "toggle-tc",
          longTouchAction: "toggle-tc",
        }),
      );

      expect(desc.rotate).toBe("Adjust TC 2");
      expect(desc.push).toBeUndefined();
      expect(desc.touch).toBe("Toggle TC");
      expect(desc.longTouch).toBe("Toggle TC");
    });
  });

  describe("the outcome a toggle promises (#1120)", () => {
    const outcome = (ird: SimState | null) => SETUP_TRACTION_DIAL.gestures["toggle-tc"].outcome?.(ird, "tc-slot-1");

    it("is the flip of the state now, whichever slot the dial turns", () => {
      expect(outcome(carWith({ tractionControlOn: true }))).toEqual({ text: "TC OFF" });
      expect(outcome(carWith({ tractionControlOn: false, tractionControl2: 5 }))).toEqual({ text: "TC ON" });
    });

    it("is none while the state isn't known", () => {
      expect(outcome(null)).toBeNull();
      expect(outcome(carWith({ tractionControl2: 5 }))).toBeNull();
    });
  });

  describe("seedDialFromLegacySetting", () => {
    const turned = ["tc-slot-1", "tc-slot-2"];

    it("carries over the setting of a dial placed before dials had their own", () => {
      expect(seedDialFromLegacySetting({ setting: "tc-slot-2", flagsOverlay: true }, turned)).toEqual({
        setting: "tc-slot-2",
        flagsOverlay: true,
        dial: { setting: "tc-slot-2" },
      });
    });

    it.each([
      ["a dial with settings of its own", { setting: "tc-slot-2", dial: {} }],
      ["a setting a dial can't turn", { setting: "tc-toggle" }],
      ["no setting", {}],
      ["something else than settings", ["tc-slot-2"]],
      ["nothing", null],
    ])("leaves %s alone", (_case, raw) => {
      expect(seedDialFromLegacySetting(raw, turned)).toBeNull();
    });
  });
});

describe("a setup action's dial", () => {
  let action: SetupTraction;

  beforeEach(async () => {
    vi.useFakeTimers();
    deck = await NeutralDeck.start();
    deck.bind("setupTractionTcSlot1Increase", "setupTractionTcSlot1Decrease", "setupTractionTcToggle");
    deck.car({ tractionControlOn: true, tractionControl1: 3, tractionControl2: 5 });
    action = new SetupTraction(silentLogger);
  });

  afterEach(() => {
    deck.stop();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  async function appear(ctx: DialContext, settings: Record<string, unknown> = {}) {
    await action.onWillAppear(basicEvent(ctx, settings) as never);
  }

  describePressShapes({
    dialContext: (id) => dialContext(id),
    appear: (ctx, dial) => appear(ctx, dialSettings(dial)),
    ...actionPressShapes(() => action, dialSettings),
    gesture: "toggle-tc",
    setThresholdMs: (ms) => {
      deck.set({ dualPressThresholdMs: ms });
    },
    readsStoredSettings: false,
    keyCases: [
      {
        name: "a View key with dual-press on is decided at release, short and long",
        settings: { setting: "view-tc-slot-1", dualPressEnabled: true },
        shape: { kind: "release", thresholdMs: 500, short: true, long: true },
      },
      {
        name: "a View key with dual-press off ignores the press",
        settings: { setting: "view-tc-slot-1", dualPressEnabled: false },
        shape: { kind: "none" },
      },
      {
        name: "an adjust key acts on key down",
        settings: { setting: "tc-slot-1", dualPressEnabled: true },
        shape: { kind: "tap" },
      },
    ],
  });

  const lateInputSettings = dialSettings({
    setting: "tc-slot-1",
    pressAction: "toggle-tc",
    longPressAction: "toggle-tc",
    tapAction: "toggle-tc",
    longTouchAction: "toggle-tc",
  });

  describeLateInput({
    appear: async (id) => {
      const ctx = dialContext(id);
      await appear(ctx, lateInputSettings);

      return ctx;
    },
    disappear: (ctx) => action.onWillDisappear(basicEvent(ctx, lateInputSettings) as never),
    rotate: (ctx) => action.onDialRotate(rotateEvent(ctx, lateInputSettings, 1) as never),
    down: (ctx) => action.onDialDown(basicEvent(ctx, lateInputSettings) as never),
    up: (ctx) => action.onDialUp(basicEvent(ctx, lateInputSettings) as never),
    touchTap: (ctx, hold) => action.onTouchTap(touchTapEvent(ctx, lateInputSettings, hold) as never),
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

  describe("onDialRotate", () => {
    it("taps the increase binding on a clockwise turn", async () => {
      const ctx = dialContext("d1");
      const settings = dialSettings({ setting: "tc-slot-1" });
      await appear(ctx, settings);
      deck.tap.mockClear();

      await action.onDialRotate(rotateEvent(ctx, settings, 1) as never);

      expect(deck.tap).toHaveBeenCalledWith("setupTractionTcSlot1Increase");
    });

    it("taps the decrease binding on a counter-clockwise turn", async () => {
      const ctx = dialContext("d2");
      const settings = dialSettings({ setting: "tc-slot-1" });
      await appear(ctx, settings);
      deck.tap.mockClear();

      await action.onDialRotate(rotateEvent(ctx, settings, -1) as never);

      expect(deck.tap).toHaveBeenCalledWith("setupTractionTcSlot1Decrease");
    });

    it("resolves the binding per selected setting", async () => {
      const ctx = dialContext("d3");
      const settings = dialSettings({ setting: "tc-slot-2" });
      await appear(ctx, settings);
      deck.tap.mockClear();

      await action.onDialRotate(rotateEvent(ctx, settings, 1) as never);

      expect(deck.tap).toHaveBeenCalledWith("setupTractionTcSlot2Increase");
    });

    it("dispatches one tap per rotate event regardless of tick magnitude", async () => {
      const ctx = dialContext("d4");
      const settings = dialSettings({ setting: "tc-slot-1" });
      await appear(ctx, settings);
      deck.tap.mockClear();

      await action.onDialRotate(rotateEvent(ctx, settings, 3) as never);

      expect(deck.tap).toHaveBeenCalledTimes(1);
      expect(deck.tap).toHaveBeenCalledWith("setupTractionTcSlot1Increase");
    });
  });

  it("turns although its first image could not be sent", async () => {
    const ctx = dialContext("dial-1");
    const settings = dialSettings({ setting: "tc-slot-1" });

    ctx.setDialCanvas.mockRejectedValueOnce(new Error("socket closed"));
    await appear(ctx, settings);
    await action.onDialRotate(rotateEvent(ctx, settings, 1) as never);

    expect(deck.tap).toHaveBeenCalledWith("setupTractionTcSlot1Increase");
  });

  describe("press gestures", () => {
    it("fires the press action on a short press (toggle TC by default)", async () => {
      const ctx = dialContext("p1");
      const settings = dialSettings({ setting: "tc-slot-1", pressAction: "toggle-tc" });
      await appear(ctx, settings);
      deck.tap.mockClear();

      await action.onDialDown(basicEvent(ctx, settings) as never);
      await action.onDialUp(basicEvent(ctx, settings) as never);

      expect(deck.tap).toHaveBeenCalledWith("setupTractionTcToggle");
    });

    it("fires the long-press action when held past the threshold", async () => {
      const ctx = dialContext("p2");
      const settings = dialSettings({ setting: "tc-slot-1", pressAction: "none", longPressAction: "toggle-tc" });
      await appear(ctx, settings);
      deck.tap.mockClear();

      await action.onDialDown(basicEvent(ctx, settings) as never);
      vi.advanceTimersByTime(600);
      await action.onDialUp(basicEvent(ctx, settings) as never);

      expect(deck.tap).toHaveBeenCalledWith("setupTractionTcToggle");
    });

    it("fires no gesture on a push+turn (rotated while pressed)", async () => {
      const ctx = dialContext("p3");
      const settings = dialSettings({ setting: "tc-slot-1", pressAction: "toggle-tc" });
      await appear(ctx, settings);

      await action.onDialDown(basicEvent(ctx, settings) as never);
      await action.onDialRotate(rotateEvent(ctx, settings, 1, true) as never);

      expect(deck.tap).toHaveBeenCalledWith("setupTractionTcSlot1Increase");
      deck.tap.mockClear();

      await action.onDialUp(basicEvent(ctx, settings) as never);

      expect(deck.tap).not.toHaveBeenCalledWith("setupTractionTcToggle");
    });

    it("does nothing when the press action is none", async () => {
      const ctx = dialContext("p4");
      const settings = dialSettings({ setting: "tc-slot-1", pressAction: "none" });
      await appear(ctx, settings);
      deck.tap.mockClear();

      await action.onDialDown(basicEvent(ctx, settings) as never);
      await action.onDialUp(basicEvent(ctx, settings) as never);

      expect(deck.tap).not.toHaveBeenCalled();
    });
  });

  describe("onTouchTap", () => {
    it("fires the tap action on a short touch", async () => {
      const ctx = dialContext("t1");
      const settings = dialSettings({ setting: "tc-slot-1", tapAction: "toggle-tc", longTouchAction: "none" });
      await appear(ctx, settings);
      deck.tap.mockClear();

      await action.onTouchTap(touchTapEvent(ctx, settings, false) as never);

      expect(deck.tap).toHaveBeenCalledWith("setupTractionTcToggle");
    });

    it("fires the long-touch action on a long touch", async () => {
      const ctx = dialContext("t2");
      const settings = dialSettings({ setting: "tc-slot-1", tapAction: "none", longTouchAction: "toggle-tc" });
      await appear(ctx, settings);
      deck.tap.mockClear();

      await action.onTouchTap(touchTapEvent(ctx, settings, true) as never);

      expect(deck.tap).toHaveBeenCalledWith("setupTractionTcToggle");
    });

    it("does nothing when dial feedback is disabled", async () => {
      vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", false);
      const ctx = dialContext("t3");
      const settings = dialSettings({ setting: "tc-slot-1", tapAction: "toggle-tc" });
      await appear(ctx, settings);
      deck.tap.mockClear();

      await action.onTouchTap(touchTapEvent(ctx, settings, false) as never);

      expect(deck.tap).not.toHaveBeenCalled();
    });
  });

  describe("feedback rendering", () => {
    it("pushes the strip box through setDialCanvas on the Stream Deck+ profile (#1013)", async () => {
      const ctx = dialContext("c1", STRIP);
      await appear(ctx, dialSettings({ setting: "tc-slot-1" }));

      const decoded = dataUriToSvg(ctx.setDialCanvas.mock.calls.at(-1)?.[0] as string);

      expect(decoded).toContain('viewBox="0 0 200 100"');
      expect(decoded).toContain(">TC1<");
      expect(ctx.setFeedback).not.toHaveBeenCalled();
    });

    it("pushes the knob box on the Stream Dock profile and never a name card there", async () => {
      const ctx = dialContext("c2", KNOB);
      await appear(ctx, dialSettings({ setting: "tc-slot-1" }));

      expect(ctx.setImage).not.toHaveBeenCalled();
      const decoded = dataUriToSvg(ctx.setDialCanvas.mock.calls[0][0] as string);

      expect(decoded).toContain('viewBox="0 0 176 112"');
      expect(decoded).toContain(">TC1<");
      expect(decoded).toContain(">3<");
    });

    it("pushes nothing at all when the context has no dial canvas", async () => {
      const ctx = dialContext("c3", null);
      await appear(ctx, dialSettings({ setting: "tc-slot-1" }));

      expect(ctx.setDialCanvas).not.toHaveBeenCalled();
      expect(ctx.setFeedback).not.toHaveBeenCalled();
      expect(ctx.setImage).not.toHaveBeenCalled();
    });

    it("keeps pushing the name card on the strip profile (the app's dial-slot image)", async () => {
      const ctx = dialContext("c4", STRIP);
      await appear(ctx, dialSettings({ setting: "tc-slot-1" }));

      expect(dataUriToSvg(ctx.setImage.mock.calls.at(-1)?.[0] as string)).toContain(">TRACTION<");
    });

    it("pushes the dash box as a single dial-canvas pixmap on a dial", async () => {
      const ctx = dialContext("f1");
      await appear(ctx, dialSettings({ setting: "tc-slot-1" }));

      expect(ctx.setDialCanvas).toHaveBeenCalled();
      const box = ctx.setDialCanvas.mock.calls.at(-1)?.[0] as string;

      expect(box).toContain("data:image/svg+xml");
      const decoded = dataUriToSvg(box);

      expect(decoded).toContain(">TC1<");
      expect(decoded).toContain(">3<");
    });

    it("applies dash-box color overrides from dial settings (#811)", async () => {
      const ctx = dialContext("a811");
      await appear(
        ctx,
        dialSettings({
          setting: "tc-slot-1",
          colors: { borderColor: "#112233", backgroundColor: "#445566" },
        }),
      );

      const decoded = dataUriToSvg(ctx.setDialCanvas.mock.calls.at(-1)?.[0] as string);

      expect(decoded).toContain('stroke="#112233"');
      expect(decoded).toContain('fill="#445566"');
    });

    it("pushes the encoder trigger description on a dial", async () => {
      const ctx = dialContext("f2");
      await appear(ctx, dialSettings({ setting: "tc-slot-1" }));

      expect(ctx.setTriggerDescription).toHaveBeenCalled();
    });

    it("pushes the two-line name icon as the deck-app dial image (#795)", async () => {
      const ctx = dialContext("f7");
      await appear(ctx, dialSettings({ setting: "tc-slot-1" }));

      const img = dataUriToSvg(ctx.setImage.mock.calls.at(-1)?.[0] as string);

      expect(img).toContain(">SETUP<");
      expect(img).toContain(">TRACTION<");
    });

    it("draws at most ten times a second, and always the last level", async () => {
      const ctx = dialContext("f4");
      deck.car({ tractionControlOn: true, tractionControl1: 3 });
      await appear(ctx, dialSettings({ setting: "tc-slot-1" }));

      ctx.setDialCanvas.mockClear();

      for (const level of [4, 5, 6, 7]) {
        deck.car({ tractionControlOn: level > 0, tractionControl1: level });
        await vi.advanceTimersByTimeAsync(20);
      }

      expect(ctx.setDialCanvas.mock.calls.length).toBeLessThanOrEqual(1);

      await vi.advanceTimersByTimeAsync(100);

      expect(ctx.setDialCanvas.mock.calls.length).toBeLessThanOrEqual(2);
      expect(dataUriToSvg(ctx.setDialCanvas.mock.calls.at(-1)?.[0] as string)).toContain(">7<");
    });

    it("draws nothing for a change of another slot", async () => {
      const ctx = dialContext("f8");
      deck.car({ tractionControlOn: true, tractionControl1: 3, tractionControl2: 5 });
      await appear(ctx, dialSettings({ setting: "tc-slot-1" }));
      ctx.setDialCanvas.mockClear();

      deck.car({ tractionControlOn: true, tractionControl1: 3, tractionControl2: 6 });
      await vi.advanceTimersByTimeAsync(200);

      expect(ctx.setDialCanvas).not.toHaveBeenCalled();
    });

    it("dims the strip under the #612 warning when a rotation binding is missing", async () => {
      // Slot 1 has both its bindings, slot 2 neither.
      const ctx = dialContext("f6");
      await appear(ctx, dialSettings({ setting: "tc-slot-2" }));

      const decoded = dataUriToSvg(ctx.setDialCanvas.mock.calls.at(-1)?.[0] as string);

      expect(decoded).toContain("<polygon");
    });

    it("re-renders the box and trigger description when the setting changes", async () => {
      const ctx = dialContext("f5");
      deck.car({ tractionControlOn: true, tractionControl1: 3, tractionControl2: 5 });
      await appear(ctx, dialSettings({ setting: "tc-slot-1" }));
      ctx.setDialCanvas.mockClear();
      ctx.setTriggerDescription.mockClear();

      await action.onDidReceiveSettings(basicEvent(ctx, dialSettings({ setting: "tc-slot-2" })) as never);

      expect(ctx.setTriggerDescription).toHaveBeenCalled();
      const decoded = dataUriToSvg(ctx.setDialCanvas.mock.calls.at(-1)?.[0] as string);

      expect(decoded).toContain(">TC2<");
      expect(decoded).toContain(">5<");
    });
  });

  describe("hold preview (#1120)", () => {
    /** The last pushed dial-canvas pixmap, decoded back to SVG. */
    function lastBox(ctx: DialContext): string {
      return dataUriToSvg(ctx.setDialCanvas.mock.calls.at(-1)?.[0] as string);
    }

    const held = (dial: Record<string, unknown> = {}) =>
      dialSettings({ setting: "tc-slot-1", pressAction: "none", longPressAction: "toggle-tc", ...dial });

    it("draws the TC flip when the hold passes the threshold, and not before", async () => {
      const ctx = dialContext("hp1");
      const settings = held();
      deck.car({ tractionControlOn: true, tractionControl1: 3 });
      await appear(ctx, settings);
      ctx.setDialCanvas.mockClear();

      await action.onDialDown(basicEvent(ctx, settings) as never);
      vi.advanceTimersByTime(499);

      expect(ctx.setDialCanvas).not.toHaveBeenCalled();

      vi.advanceTimersByTime(1);

      expect(ctx.setDialCanvas).toHaveBeenCalledTimes(1);
      const decoded = lastBox(ctx);

      // TC is on, so releasing now turns it off.
      expect(decoded).toContain(">TC OFF<");
      expect(decoded).toContain("data-pending-bar");
      // The live value is replaced for the duration, not drawn beside the preview.
      expect(decoded).not.toContain(">3<");
    });

    it("previews TC ON while TC is off", async () => {
      const ctx = dialContext("hp2");
      const settings = held();
      deck.car({ tractionControlOn: false, tractionControl1: 0 });
      await appear(ctx, settings);
      ctx.setDialCanvas.mockClear();

      await action.onDialDown(basicEvent(ctx, settings) as never);
      vi.advanceTimersByTime(500);

      expect(lastBox(ctx)).toContain(">TC ON<");
    });

    describe("the threshold is read once, at the press", () => {
      let ctx: DialContext;
      const settings = held();

      describePressThreshold({
        setThresholdMs: (ms) => {
          deck.set({ dualPressThresholdMs: ms });
        },
        press: async () => {
          ctx = dialContext("hp-mid-hold");
          deck.car({ tractionControlOn: true, tractionControl1: 3 });
          await appear(ctx, settings);
          await action.onDialDown(basicEvent(ctx, settings) as never);
        },
        release: () => action.onDialUp(basicEvent(ctx, settings) as never),
        lastFrame: () => lastBox(ctx),
        longFired: () => deck.tap.mock.calls.length > 0,
      });
    });

    it("follows the configured long-press threshold rather than a constant", async () => {
      deck.set({ dualPressThresholdMs: 900 });
      const ctx = dialContext("hp3");
      const settings = held();
      await appear(ctx, settings);
      ctx.setDialCanvas.mockClear();

      await action.onDialDown(basicEvent(ctx, settings) as never);
      vi.advanceTimersByTime(800);

      expect(ctx.setDialCanvas).not.toHaveBeenCalled();

      vi.advanceTimersByTime(100);

      expect(lastBox(ctx)).toContain(">TC OFF<");
    });

    it("puts the normal frame back at release", async () => {
      const ctx = dialContext("hp4");
      const settings = held();
      await appear(ctx, settings);

      await action.onDialDown(basicEvent(ctx, settings) as never);
      vi.advanceTimersByTime(500);
      ctx.setDialCanvas.mockClear();

      await action.onDialUp(basicEvent(ctx, settings) as never);
      // The preview was drawn this very moment, so its end is the next image.
      vi.advanceTimersByTime(100);

      expect(ctx.setDialCanvas).toHaveBeenCalledTimes(1);
      const decoded = lastBox(ctx);

      expect(decoded).not.toContain("data-pending-bar");
      expect(decoded).not.toContain("TC OFF");
      expect(decoded).toContain(">3<");
    });

    it("reverts on a push+turn mid-hold", async () => {
      const ctx = dialContext("hp5");
      const settings = held();
      await appear(ctx, settings);

      await action.onDialDown(basicEvent(ctx, settings) as never);
      vi.advanceTimersByTime(500);

      expect(lastBox(ctx)).toContain("data-pending-bar");
      ctx.setDialCanvas.mockClear();

      await action.onDialRotate(rotateEvent(ctx, settings, 1, true) as never);
      vi.advanceTimersByTime(100);

      expect(ctx.setDialCanvas).toHaveBeenCalled();
      expect(lastBox(ctx)).not.toContain("data-pending-bar");

      // The release that follows a push+turn fires nothing and needs no second revert.
      ctx.setDialCanvas.mockClear();
      await action.onDialUp(basicEvent(ctx, settings) as never);

      expect(ctx.setDialCanvas).not.toHaveBeenCalled();
    });

    it("pushes neither a preview nor a revert for a release before the threshold", async () => {
      const ctx = dialContext("hp6");
      const settings = held();
      await appear(ctx, settings);
      ctx.setDialCanvas.mockClear();

      await action.onDialDown(basicEvent(ctx, settings) as never);
      vi.advanceTimersByTime(200);
      await action.onDialUp(basicEvent(ctx, settings) as never);

      expect(ctx.setDialCanvas).not.toHaveBeenCalled();

      // The disarmed timer must not fire after the release either.
      vi.advanceTimersByTime(1000);

      expect(ctx.setDialCanvas).not.toHaveBeenCalled();
    });

    it("previews NOTHING when telemetry does not report a TC state", async () => {
      // The honesty case: with no reading the plugin cannot say which way the
      // toggle goes, so the strip stays still rather than guessing.
      for (const [id, car] of [
        ["hp7", null],
        ["hp8", { tractionControl2: 5 }],
      ] as const) {
        const ctx = dialContext(id);
        const settings = held();
        deck.car(car);
        await appear(ctx, settings);
        ctx.setDialCanvas.mockClear();

        await action.onDialDown(basicEvent(ctx, settings) as never);
        vi.advanceTimersByTime(600);

        expect(ctx.setDialCanvas).not.toHaveBeenCalled();

        await action.onDialUp(basicEvent(ctx, settings) as never);

        expect(ctx.setDialCanvas).not.toHaveBeenCalled();
      }
    });

    it("previews nothing when the long-press slot is none", async () => {
      const ctx = dialContext("hp9");
      const settings = dialSettings({ setting: "tc-slot-1", pressAction: "toggle-tc", longPressAction: "none" });
      await appear(ctx, settings);
      ctx.setDialCanvas.mockClear();

      await action.onDialDown(basicEvent(ctx, settings) as never);
      vi.advanceTimersByTime(600);

      expect(ctx.setDialCanvas).not.toHaveBeenCalled();
    });

    it("keeps the preview up when telemetry ticks mid-hold", async () => {
      const ctx = dialContext("hp10");
      deck.car({ tractionControlOn: true, tractionControl1: 3 });
      const settings = held();
      await appear(ctx, settings);

      await action.onDialDown(basicEvent(ctx, settings) as never);
      vi.advanceTimersByTime(500);
      const sent = ctx.setDialCanvas.mock.calls.length;

      // Past the change-render throttle window, with a moved live value.
      vi.advanceTimersByTime(150);
      deck.car({ tractionControlOn: false, tractionControl1: 0 });
      await vi.advanceTimersByTimeAsync(150);

      // The preview covers the level, so the box comes out the same and isn't sent again.
      expect(ctx.setDialCanvas).toHaveBeenCalledTimes(sent);
      expect(lastBox(ctx)).toContain(">TC OFF<");
      expect(lastBox(ctx)).toContain("data-pending-bar");
    });

    it("drops the preview when the settings change mid-hold", async () => {
      const ctx = dialContext("hp11");
      const settings = held();
      await appear(ctx, settings);

      await action.onDialDown(basicEvent(ctx, settings) as never);
      vi.advanceTimersByTime(500);

      expect(lastBox(ctx)).toContain("data-pending-bar");

      await action.onDidReceiveSettings(basicEvent(ctx, held({ setting: "tc-slot-2" })) as never);

      expect(lastBox(ctx)).not.toContain("data-pending-bar");
    });

    it("with the extended gestures compiled out, arms no timer and pushes no preview frame", async () => {
      vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", false);
      const ctx = dialContext("hp12", KNOB);
      const settings = held();
      await appear(ctx, settings);
      ctx.setDialCanvas.mockClear();

      const timersBefore = vi.getTimerCount();
      await action.onDialDown(basicEvent(ctx, settings) as never);

      expect(vi.getTimerCount()).toBe(timersBefore);

      vi.advanceTimersByTime(600);
      await action.onDialUp(basicEvent(ctx, settings) as never);

      expect(ctx.setDialCanvas).not.toHaveBeenCalled();
    });
  });

  describe("extended gestures off (Mirabox / Ulanzi)", () => {
    it("still renders the knob, but pushes no trigger description and ignores touch", async () => {
      vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", false);
      const ctx = dialContext("x1", KNOB);
      const settings = dialSettings({ setting: "tc-slot-1", tapAction: "toggle-tc" });
      await appear(ctx, settings);
      deck.tap.mockClear();

      expect(ctx.setDialCanvas).toHaveBeenCalled();
      expect(ctx.setTriggerDescription).not.toHaveBeenCalled();

      await action.onTouchTap(touchTapEvent(ctx, settings, false) as never);

      expect(deck.tap).not.toHaveBeenCalled();
    });

    it("classifies every release as a short press, however long the hold", async () => {
      vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", false);
      const ctx = dialContext("x2", KNOB);
      const settings = dialSettings({ setting: "tc-slot-1", pressAction: "toggle-tc", longPressAction: "none" });
      await appear(ctx, settings);
      deck.tap.mockClear();

      await action.onDialDown(basicEvent(ctx, settings) as never);
      vi.advanceTimersByTime(2000);
      await action.onDialUp(basicEvent(ctx, settings) as never);

      expect(deck.tap).toHaveBeenCalledWith("setupTractionTcToggle");
    });

    it("never fires a long-press action a knob cannot reach", async () => {
      vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", false);
      const ctx = dialContext("x3", KNOB);
      const settings = dialSettings({ setting: "tc-slot-1", pressAction: "none", longPressAction: "toggle-tc" });
      await appear(ctx, settings);
      deck.tap.mockClear();

      await action.onDialDown(basicEvent(ctx, settings) as never);
      vi.advanceTimersByTime(2000);
      await action.onDialUp(basicEvent(ctx, settings) as never);

      expect(deck.tap).not.toHaveBeenCalled();
    });
  });

  describe("legacy flat-setting migration (#795)", () => {
    it("seeds dial.setting from a pre-merge encoder placement's flat setting and persists it", async () => {
      const ctx = dialContext("m1");
      const legacy = { setting: "tc-slot-2", direction: "decrease" };
      await appear(ctx, legacy);

      expect(ctx.setSettings).toHaveBeenCalledWith({ ...legacy, dial: { setting: "tc-slot-2" } });
      deck.tap.mockClear();

      await action.onDialRotate(rotateEvent(ctx, { ...legacy, dial: { setting: "tc-slot-2" } }, 1) as never);

      expect(deck.tap).toHaveBeenCalledWith("setupTractionTcSlot2Increase");
    });

    it("does not seed when a dial object is already persisted or the flat setting is not a rotation value", async () => {
      const ctx1 = dialContext("m2");
      await appear(ctx1, { setting: "tc-slot-2", dial: { setting: "tc-slot-1" } });

      expect(ctx1.setSettings).not.toHaveBeenCalled();

      const ctx2 = dialContext("m3");
      await appear(ctx2, { setting: "view-tc-slot-1" });

      expect(ctx2.setSettings).not.toHaveBeenCalled();

      const ctx3 = dialContext("m4");
      await appear(ctx3, {});

      expect(ctx3.setSettings).not.toHaveBeenCalled();
    });
  });

  describe("global-settings refresh", () => {
    it("re-renders the strip when global settings change so the #612 warning tracks live bindings", async () => {
      const ctx = dialContext("g1");
      await appear(ctx, dialSettings({ setting: "tc-slot-1" }));

      expect(dataUriToSvg(ctx.setDialCanvas.mock.calls.at(-1)?.[0] as string)).not.toContain("<polygon");
      ctx.setDialCanvas.mockClear();

      deck.set({ setupTractionTcSlot1Decrease: "" });

      expect(ctx.setDialCanvas).toHaveBeenCalled();
      const decoded = dataUriToSvg(ctx.setDialCanvas.mock.calls.at(-1)?.[0] as string);

      expect(decoded).toContain("<polygon");
    });
  });

  it("listens to the sim only while a dial is on the deck", async () => {
    const ctx = dialContext("s1");
    const settings = dialSettings({ setting: "tc-slot-1" });
    await appear(ctx, settings);

    expect(deck.listenerCount()).toBe(1);

    await action.onWillDisappear(basicEvent(ctx, settings) as never);

    expect(deck.listenerCount()).toBe(0);
  });

  it("draws the preview over neither the old nor the new settings, when they change while it is up", async () => {
    const ctx = dialContext("s2");
    const held = dialSettings({ setting: "tc-slot-1", longPressAction: "toggle-tc" });
    await appear(ctx, held);
    await action.onDialDown(basicEvent(ctx, held) as never);
    vi.advanceTimersByTime(500);
    ctx.setDialCanvas.mockClear();

    await action.onDidReceiveSettings(
      basicEvent(ctx, dialSettings({ setting: "tc-slot-2", longPressAction: "none" })) as never,
    );

    for (const [image] of ctx.setDialCanvas.mock.calls) {
      expect(dataUriToSvg(image as string)).not.toContain("data-pending-bar");
    }
  });
});
