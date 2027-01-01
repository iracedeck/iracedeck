/**
 * Fuel Service's dial on the neutral contract (#714): what each turn, press
 * and touch asks the sim for, how a request is kept up as fuel burns, and what
 * the screen then shows. The pure half is `fuel-dial-view.test.ts`'s; that the
 * images are the recorded ones is `fuel-dial.replay.test.ts`'s.
 */
import { matchDeprecations } from "@iracedeck/app-constants";
import { dataUriToSvg } from "@iracedeck/deck-core";
import { arrivalEventFields, ContextEventOrder } from "@iracedeck/deck-core/testing";
import { silentLogger } from "@iracedeck/logger";
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from "vitest";

import { describeLateInput } from "../../shared/dial-late-input.test-support.js";
import { describePressThreshold } from "../../shared/dial-press-threshold.test-support.js";
import { NeutralDeck } from "../../shared/neutral-deck.test-support.js";
import { actionPressShapes, describePressShapes } from "../../shared/press-shape.test-support.js";
import { FUEL_SERVICE_UUID, FuelService } from "./fuel-service.js";
import { FuelSim, type FuelValues } from "./fuel-service.test-support.js";
import { FUEL_STEP_WATCH_MS, type FuelStepper } from "./fuel-step.js";

let deck: NeutralDeck;
let sim: FuelSim;

/**
 * Translates this suite's FLAT dial settings (the pre-#759 Fuel Dial shape) into
 * the merged Fuel Service shape: dial fields under the `dial` root, `unitMode`
 * mapped onto the shared `unit`. Applied inside the event helpers so the test
 * bodies keep the original literals.
 */
function toMergedSettings(flat: Record<string, unknown> = {}): Record<string, unknown> {
  const {
    dialMode,
    stepSize,
    pressAction,
    longPressAction,
    pushTurnAction,
    tapAction,
    longTouchAction,
    unitMode,
    ...rest
  } = flat;
  const dial: Record<string, unknown> = {};

  if (dialMode !== undefined) dial.mode = dialMode;

  if (stepSize !== undefined) dial.stepSize = stepSize;

  if (pressAction !== undefined) dial.pressAction = pressAction;

  if (longPressAction !== undefined) dial.longPressAction = longPressAction;

  if (pushTurnAction !== undefined) dial.pushTurnAction = pushTurnAction;

  if (tapAction !== undefined) dial.tapAction = tapAction;

  if (longTouchAction !== undefined) dial.longTouchAction = longTouchAction;

  const merged: Record<string, unknown> = { ...rest, dial };

  if (unitMode !== undefined) {
    merged.unit = unitMode === "liters" ? "l" : unitMode === "gallons" ? "g" : unitMode;
  }

  return merged;
}

const STRIP = { id: "sd-plus-strip", width: 200, height: 100 } as const;
const KNOB = { id: "stream-dock-knob", width: 176, height: 112 } as const;

/** Fake dial action context; `canvas` is the dial screen the host reports (#1013). */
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
    setFeedbackLayout: vi.fn().mockResolvedValue(undefined),
    setTriggerDescription: vi.fn().mockResolvedValue(undefined),
  };
}

function rotateEvent(
  action: ReturnType<typeof dialContext>,
  settings: Record<string, unknown>,
  ticks: number,
  pressed = false,
) {
  return { action, payload: { settings: toMergedSettings(settings), ticks, pressed } };
}

function basicEvent(action: ReturnType<typeof dialContext>, settings: Record<string, unknown> = {}) {
  return { action, payload: { settings: toMergedSettings(settings) } };
}

function touchTapEvent(action: ReturnType<typeof dialContext>, settings: Record<string, unknown>, hold: boolean) {
  return { action, payload: { settings: toMergedSettings(settings), tapPos: [0, 0] as [number, number], hold } };
}

/** The SVG of an image that was drawn; empty for none. */
function stripCanvas(dataUri: string | undefined): string {
  return dataUri ? dataUriToSvg(dataUri) : "";
}

/** A car that banks whole litres, like the Porsche 911 GT3 (#1314), so that a fuel step check lands on its first request. */
function bankWholeLiters(values: FuelValues): void {
  sim.set(values);
  sim.banks(Math.trunc);
}

describe("FuelService dial surface", () => {
  let action: FuelService;

  let logger: typeof silentLogger & { info: Mock; warn: Mock };

  beforeEach(async () => {
    vi.useFakeTimers();
    sim = new FuelSim();
    // Stamped already, so that no first appearance writes settings of its own.
    deck = await NeutralDeck.start({ commander: sim.commander });
    sim.connect(deck);
    sim.drive({ capacity: 110 });
    // No fuel in the tank, none asked for, fueling off, and a car that banks nothing.
    sim.set({ units: "metric", bank: 0, level: 0, refuel: false, autofuelOn: false });
    logger = { ...silentLogger, info: vi.fn(), warn: vi.fn() };
    action = new FuelService(logger);
  });

  afterEach(() => {
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    deck.stop();
  });

  /** The dialed litres of a dial. */
  function dialValue(id: string): number {
    return action["dialSurface"]["contextsState"].get(id)?.request.valueLtr ?? Number.NaN;
  }

  /** The action's fuel step check, for reading what it learned. */
  function stepperOf(act: FuelService): FuelStepper {
    return act["stepper"];
  }

  async function appear(ctx: ReturnType<typeof dialContext>, settings: Record<string, unknown> = {}) {
    await action.onWillAppear(basicEvent(ctx, settings) as never);
  }

  describePressShapes({
    dialContext: (id) => dialContext(id),
    appear: (ctx, dial) => appear(ctx, dial),
    ...actionPressShapes(() => action, toMergedSettings),
    gesture: "toggle-fueling",
    setThresholdMs: (ms) => {
      deck.set({ dualPressThresholdMs: ms });
    },
    readsStoredSettings: true,
  });

  /**
   * A short dial-button press: down then immediate up (0 elapsed → short press →
   * pressAction). The new model fires nothing on down and classifies at up.
   */
  async function pressDial(ctx: ReturnType<typeof dialContext>, settings: Record<string, unknown> = {}) {
    await action.onDialDown(basicEvent(ctx, settings) as never);
    await action.onDialUp(basicEvent(ctx, settings) as never);
  }

  describe("deck-app dial image", () => {
    it("pushes the two-line name icon on appear (#775)", async () => {
      const ctx = dialContext("img1");
      await appear(ctx);

      const img = stripCanvas(ctx.setImage.mock.calls.at(-1)?.[0] as string);

      expect(img).toContain(">FUEL<");
      expect(img).toContain(">SERVICE<");
    });
  });

  describe("the knob screen (#1013)", () => {
    it("draws the approved knob canvas on the Stream Dock profile, with no name card", async () => {
      const ctx = dialContext("k1", KNOB);
      await appear(ctx, {});

      expect(ctx.setImage).not.toHaveBeenCalled();
      const decoded = stripCanvas(ctx.setDialCanvas.mock.calls[0][0] as string);

      expect(decoded).toContain('viewBox="0 0 176 112"');
      expect(decoded).toContain("REFUEL");
    });

    it("draws the strip canvas and the name card on the Stream Deck+ profile", async () => {
      const ctx = dialContext("k2", STRIP);
      await appear(ctx, {});

      expect(stripCanvas(ctx.setDialCanvas.mock.calls[0][0] as string)).toContain('viewBox="0 0 200 100"');
      expect(stripCanvas(ctx.setImage.mock.calls[0][0] as string)).toContain(">SERVICE<");
    });

    it("pushes nothing without a dial canvas", async () => {
      const ctx = dialContext("k3", null);
      await appear(ctx, {});
      vi.advanceTimersByTime(6000);

      expect(ctx.setDialCanvas).not.toHaveBeenCalled();
      expect(ctx.setFeedback).not.toHaveBeenCalled();
    });

    it("keeps rendering with the extended gestures off, and treats a long hold as the press", async () => {
      vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", false);
      const ctx = dialContext("k4", KNOB);
      const settings = { pressAction: "toggle-fueling", longPressAction: "fill-to-max" };
      await appear(ctx, settings);
      ctx.setDialCanvas.mockClear();

      const timersBefore = vi.getTimerCount();
      await action.onDialDown(basicEvent(ctx, settings) as never);
      expect(vi.getTimerCount()).toBe(timersBefore);
      vi.advanceTimersByTime(2000);
      await action.onDialUp(basicEvent(ctx, settings) as never);

      // The PRESS slot fired (toggle-fueling clears the request), not the hold slot.
      expect(sim.cancel).toHaveBeenCalled();
      expect(sim.setAmount).not.toHaveBeenCalledWith(110);
      sim.change({ level: 40 });
      vi.advanceTimersByTime(100);
      expect(ctx.setDialCanvas).toHaveBeenCalled();
    });

    it("with the extended gestures off, a pressed rotation dispatches no push+turn pair", async () => {
      vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", false);
      sim.set({ units: "metric", bank: 0, level: 0, refuel: false });
      const ctx = dialContext("k6", KNOB);
      const settings = { pushTurnAction: "full-empty", dialMode: "add-amount" };
      await appear(ctx, settings);
      sim.setAmount.mockClear();
      sim.cancel.mockClear();

      await action.onDialDown(basicEvent(ctx, settings) as never);
      await action.onDialRotate(rotateEvent(ctx, settings, 1, true) as never);
      await action.onDialRotate(rotateEvent(ctx, settings, -1, true) as never);
      vi.advanceTimersByTime(100);

      expect(sim.setAmount).not.toHaveBeenCalled();
      expect(sim.cancel).not.toHaveBeenCalled();
    });

    it("with the extended gestures off, a rotation while pressed makes the release fire nothing", async () => {
      vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", false);
      const ctx = dialContext("k7", KNOB);
      const settings = { pressAction: "toggle-fueling", longPressAction: "fill-to-max" };
      await appear(ctx, settings);
      sim.cancel.mockClear();
      sim.setAmount.mockClear();

      await action.onDialDown(basicEvent(ctx, settings) as never);
      await action.onDialRotate(rotateEvent(ctx, settings, 1, true) as never);
      await action.onDialUp(basicEvent(ctx, settings) as never);

      expect(sim.cancel).not.toHaveBeenCalled();
      expect(sim.setAmount).not.toHaveBeenCalled();
    });

    it("a switch-mode press persists over the raw settings, keeping a stored tapAction the knob PI hides", async () => {
      vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", false);
      const ctx = dialContext("k5", KNOB);
      const settings = { dialMode: "add-amount", pressAction: "switch-mode", tapAction: "toggle-fueling" };
      await appear(ctx, settings);

      await pressDial(ctx, settings);

      expect(ctx.setSettings).toHaveBeenCalledWith(
        expect.objectContaining({ dial: expect.objectContaining({ mode: "fill-to", tapAction: "toggle-fueling" }) }),
      );
    });
  });

  describe("onDialRotate — step scaling & clamping", () => {
    it("scales a single positive tick by step size (metric)", async () => {
      const ctx = dialContext("d1");
      await appear(ctx, { stepSize: 5, unitMode: "liters" });
      await action.onDialRotate(rotateEvent(ctx, { stepSize: 5, unitMode: "liters" }, 1) as never);

      // leading-edge send fires immediately
      expect(sim.setAmount).toHaveBeenCalledWith(5);
    });

    it("treats ticks as a signed delta (|ticks| > 1)", async () => {
      const ctx = dialContext("d2");
      await appear(ctx, { stepSize: 2, unitMode: "liters" });
      await action.onDialRotate(rotateEvent(ctx, { stepSize: 2, unitMode: "liters" }, 3) as never);

      expect(sim.setAmount).toHaveBeenCalledWith(6);
    });

    it("clamps the upper bound to the FULL tank capacity in add mode (not remaining space)", async () => {
      const ctx = dialContext("d3");
      // 110L tank, 30L current; 50 * 3 = 150 clamped to capacity 110 (NOT headroom 80)
      sim.set({ units: "metric", bank: 0, level: 30, refuel: false });
      await appear(ctx, { stepSize: 50, unitMode: "liters", dialMode: "add-amount" });
      await action.onDialRotate(
        rotateEvent(ctx, { stepSize: 50, unitMode: "liters", dialMode: "add-amount" }, 3) as never,
      );

      expect(sim.setAmount).toHaveBeenCalledWith(110);
    });

    it("clamps the lower bound to 0 and takes fueling off instead of asking for 0 L (#681)", async () => {
      const ctx = dialContext("d4");
      await appear(ctx, { stepSize: 5, unitMode: "liters" });
      await action.onDialRotate(rotateEvent(ctx, { stepSize: 5, unitMode: "liters" }, -3) as never);

      // The dialed add clamps to 0; a resolved add of 0 clears fueling rather than
      // asking for no litres.
      expect(sim.cancel).toHaveBeenCalled();
      expect(sim.setAmount).not.toHaveBeenCalledWith(0);
    });

    it("converts gallons step to liters internally", async () => {
      const ctx = dialContext("d5");
      await appear(ctx, { stepSize: 1, unitMode: "gallons" });
      await action.onDialRotate(rotateEvent(ctx, { stepSize: 1, unitMode: "gallons" }, 1) as never);

      // 1 gal -> 3.78541 L, sent as whole liters (#1314): round(3.785) = 4
      expect(sim.setAmount).toHaveBeenCalledWith(4);
    });
  });

  describe("dialMode add vs target", () => {
    it("fill-to sends target minus current (no buffer)", async () => {
      const ctx = dialContext("dm1");
      // current 45 -> seed target = 45; rotate +20 -> target 65 -> need 20 -> 20
      sim.set({ units: "metric", bank: 0, level: 45, refuel: false });
      const settings = { stepSize: 20, unitMode: "liters", dialMode: "fill-to" };
      await appear(ctx, settings);
      await action.onDialRotate(rotateEvent(ctx, settings, 1) as never);

      expect(sim.setAmount).toHaveBeenCalledWith(20);
    });

    it("fill-to snaps the target to a whole integer and rounds the add UP on rotate (no buffer)", async () => {
      const ctx = dialContext("dm2");
      // current 44.3 -> seed target snaps to 44; rotate +20.7 -> 64.7 -> snaps to 65.
      // rawAdd = 65 - 44.3 = 20.7 -> rounds UP to a whole liter = 21.
      sim.set({ units: "metric", bank: 0, level: 44.3, refuel: false });
      const settings = { stepSize: 20.7, unitMode: "liters", dialMode: "fill-to" };
      await appear(ctx, settings);
      await action.onDialRotate(rotateEvent(ctx, settings, 1) as never);

      // The add is rounded up so current + add (44.3 + 21 = 65.3) lands at/above the target.
      expect(sim.setAmount).toHaveBeenCalledWith(21);
    });

    it("fill-to keeps the displayed target an integer as the dial steps (no buffer)", async () => {
      const ctx = dialContext("dm3");
      // current 40 -> seed target snaps to 40; rotate +25.4 -> 65.4 -> snaps to 65 -> need 25 -> 25
      sim.set({ units: "metric", bank: 0, level: 40, refuel: false });
      const settings = { stepSize: 25.4, unitMode: "liters", dialMode: "fill-to" };
      await appear(ctx, settings);
      await action.onDialRotate(rotateEvent(ctx, settings, 1) as never);

      // target snaps 65.4 -> 65; need = 65 - 40 = 25 -> 25
      expect(sim.setAmount).toHaveBeenCalledWith(25);
    });
  });

  describe("starting again from the bank (#681)", () => {
    it("fill-to does NOT drift the target as fuel burns past the grace window", async () => {
      vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", true);
      const ctx = dialContext("ts1");
      // current 45, fuel ON, a stale bank of 20 -> seed target = 65.
      sim.drive({ capacity: 110 });
      sim.set({ units: "metric", bank: 20, level: 45, refuel: true });
      const settings = { unitMode: "liters", stepSize: 1, dialMode: "fill-to" };
      await appear(ctx, settings);

      // Set the target explicitly via rotate so it is the user's chosen value (65).
      await action.onDialRotate(rotateEvent(ctx, settings, 0) as never);

      expect(dialValue("ts1")).toBe(65);

      // Move past the user-activity grace window so re-seeds are eligible.
      vi.advanceTimersByTime(4000);

      // Fuel burns down with a STALE bank (still 20). Old code would re-seed
      // target = current + 20, lowering it every tick. The fix must keep it at 65.
      for (const fuel of [44, 42, 40, 38, 36]) {
        sim.set({ units: "metric", bank: 20, level: fuel, refuel: true });
      }

      expect(dialValue("ts1")).toBe(65);
    });

    it("add-amount STILL re-seeds the dialed add from the bank past the grace window", async () => {
      vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", true);
      const ctx = dialContext("ts2");
      sim.drive({ capacity: 110 });
      sim.set({ units: "metric", bank: 20, level: 45, refuel: false });
      await appear(ctx, { unitMode: "liters", stepSize: 1, dialMode: "add-amount" });

      // Seeded on appear from the bank: 20.
      expect(dialValue("ts2")).toBe(20);

      vi.advanceTimersByTime(4000);

      // Something else asks for more -> add mode follows it.
      sim.set({ units: "metric", bank: 35, level: 45, refuel: false });

      expect(dialValue("ts2")).toBe(35);
    });
  });

  describe("target-mode round-up on send (issue #681)", () => {
    it("rounds the add UP so current + add reaches at least the integer target (no buffer)", async () => {
      vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", true);
      const ctx = dialContext("ru1");
      // capacity 110, current 45.3, target 65 -> rawAdd 19.7 -> rounds up to 20.
      sim.drive({ capacity: 110 });
      sim.set({ units: "metric", bank: 0, level: 45.3, refuel: false });
      // Seed target = 45 (snap of 45.3), then rotate +20 -> target 65.
      const settings = { unitMode: "liters", stepSize: 20, dialMode: "fill-to" };
      await appear(ctx, settings);
      await action.onDialRotate(rotateEvent(ctx, settings, 1) as never);

      // rawAdd = 65 - 45.3 = 19.7 -> ceil(19.7) = 20 (45.3 + 20 = 65.3 ≥ 65).
      expect(sim.setAmount).toHaveBeenLastCalledWith(20);
      const sent = sim.setAmount.mock.calls.at(-1)?.[0] as number;

      expect(45.3 + sent).toBeGreaterThanOrEqual(65);
    });
  });

  describe("throttle coalescing", () => {
    it("sends the leading change immediately and coalesces the tail into one flush", async () => {
      // A whole-liter car, so the leading send's fuel step check (#1314) lands
      // at once and the trailing flush is not held behind it.
      bankWholeLiters({ units: "metric", bank: 0, level: 0, refuel: false });
      const ctx = dialContext("t1");
      await appear(ctx, { stepSize: 1, unitMode: "liters" });

      await action.onDialRotate(rotateEvent(ctx, { stepSize: 1, unitMode: "liters" }, 1) as never); // -> 1, leading send
      await action.onDialRotate(rotateEvent(ctx, { stepSize: 1, unitMode: "liters" }, 1) as never); // -> 2, coalesced
      await action.onDialRotate(rotateEvent(ctx, { stepSize: 1, unitMode: "liters" }, 1) as never); // -> 3, coalesced

      expect(sim.setAmount).toHaveBeenCalledTimes(1);
      expect(sim.setAmount).toHaveBeenLastCalledWith(1);

      // Flush the trailing window — last value wins
      vi.advanceTimersByTime(100);

      expect(sim.setAmount).toHaveBeenCalledTimes(2);
      expect(sim.setAmount).toHaveBeenLastCalledWith(3);
    });

    it("suppresses no-op repeats of the same liters", async () => {
      const ctx = dialContext("t2");
      await appear(ctx, { stepSize: 1, unitMode: "liters" });

      await action.onDialRotate(rotateEvent(ctx, { stepSize: 1, unitMode: "liters" }, 1) as never); // -> 1 leading
      await action.onDialRotate(rotateEvent(ctx, { stepSize: 1, unitMode: "liters" }, 1) as never); // -> 2
      await action.onDialRotate(rotateEvent(ctx, { stepSize: 1, unitMode: "liters" }, -1) as never); // -> 1
      vi.advanceTimersByTime(100);

      // Trailing flush target equals lastSent (1) — suppressed
      expect(sim.setAmount).toHaveBeenCalledTimes(1);
    });
  });

  describe("a press or the sim between two turns", () => {
    const settings = { stepSize: 1, unitMode: "liters", pressAction: "toggle-fueling" };

    it("turns fueling on again when a turn ends on the amount asked for before it was turned off elsewhere", async () => {
      sim.banks(Math.trunc);
      sim.set({ bank: 109, level: 0, refuel: true });
      const ctx = dialContext("ext-off");
      await appear(ctx, settings);
      await action.onDialRotate(rotateEvent(ctx, settings, 1) as never);
      await vi.advanceTimersByTimeAsync(4_000);
      sim.setAmount.mockClear();

      sim.change({ refuel: false });
      await action.onDialRotate(rotateEvent(ctx, settings, 1) as never);

      expect(sim.setAmount).toHaveBeenCalledExactlyOnceWith(110);
    });

    it("leaves fueling off after a press that turned it off right after a turn", async () => {
      sim.banks(Math.trunc);
      sim.set({ bank: 10, level: 0, refuel: true });
      const ctx = dialContext("off-in-window");
      await appear(ctx, settings);
      await action.onDialRotate(rotateEvent(ctx, settings, 1) as never);
      await action.onDialRotate(rotateEvent(ctx, settings, 1) as never);
      sim.setAmount.mockClear();

      await pressDial(ctx, settings);
      await vi.advanceTimersByTimeAsync(4_000);

      expect(sim.cancel).toHaveBeenCalledOnce();
      expect(sim.setAmount).not.toHaveBeenCalled();
    });
  });

  describe("no two clears in a row", () => {
    it("never takes fueling off twice in a row", async () => {
      const ctx = dialContext("dg1");
      // fuel-fill ON so a toggle-fueling press takes the clear path each time.
      sim.set({ units: "metric", bank: 0, level: 0, refuel: true });
      const settings = { pressAction: "toggle-fueling" };
      await appear(ctx, settings);
      sim.cancel.mockClear();

      // Two clears with no amount asked for between them -> only one goes out.
      await pressDial(ctx, settings);
      await pressDial(ctx, settings);

      expect(sim.cancel).toHaveBeenCalledTimes(1);
    });

    it("an amount asked for between two clears re-enables the next clear", async () => {
      const ctx = dialContext("dg2");
      // The sim goes on telling fueling as on, so that only the amount can release the guard.
      sim.set({ units: "metric", bank: 0, level: 0, refuel: true });
      const settings = { pressAction: "toggle-fueling", dialMode: "add-amount" };
      await appear(ctx, settings);

      await pressDial(ctx, settings);
      await action.onDialRotate(rotateEvent(ctx, settings, 5) as never);
      await pressDial(ctx, settings);

      expect(sim.setAmount).toHaveBeenCalledOnce();
      expect(sim.cancel).toHaveBeenCalledTimes(2);
    });

    it("an external re-arm (fueling OFF→ON in the sim) re-enables the next dial clear", async () => {
      const ctx = dialContext("dg3");
      const settings = { pressAction: "toggle-fueling" };
      // Start with fuel armed so a toggle-fueling press takes the clear path.
      sim.set({ units: "metric", bank: 0, level: 0, refuel: true });
      await appear(ctx, settings);
      sim.set({ units: "metric", bank: 0, level: 0, refuel: true }); // observe fuel ON
      sim.cancel.mockClear();

      // Clear via the dial — sets the no-double-clear guard.
      await pressDial(ctx, settings);
      expect(sim.cancel).toHaveBeenCalledTimes(1);

      // Our clear lands (fuel OFF), then something EXTERNAL arms it again (Fuel
      // Service / the in-sim checkbox): the OFF→ON edge must release the guard.
      sim.set({ units: "metric", bank: 0, level: 0, refuel: false }); // OFF
      sim.set({ units: "metric", bank: 20, level: 0, refuel: true }); // external arm (edge)

      // Fuel is ON again, so a dial clear must go through — not be swallowed.
      await pressDial(ctx, settings);
      expect(sim.cancel).toHaveBeenCalledTimes(2);
    });
  });

  describe("onDialRotate — autofuel-off", () => {
    it("a bare turn asks for nothing while autofuel is unavailable (frozen display)", async () => {
      const ctx = dialContext("ao1");
      const settings = { unitMode: "liters", stepSize: 5, dialMode: "add-amount" };
      // Autofuel engaged but unavailable for the car/series (AUTO OFF).
      sim.set({
        units: "metric",
        bank: 0,
        level: 45,
        refuel: false,
        autofuelOn: true,
        autofuelAvailable: false,
      });
      await appear(ctx, settings);
      sim.setAmount.mockClear();
      sim.ask.mockClear();

      await action.onDialRotate(rotateEvent(ctx, settings, 1) as never);

      // Neither an amount nor a lap margin.
      expect(sim.setAmount).not.toHaveBeenCalled();
      expect(sim.ask).not.toHaveBeenCalled();
    });
  });

  describe("a press goes by whether fueling is on now", () => {
    it("toggle-fueling requests when fuel-fill is OFF then clears when ON", async () => {
      const ctx = dialContext("p1");
      const settings = { pressAction: "toggle-fueling", unitMode: "liters", stepSize: 1 };

      // fuel off -> dial a value first so the request is non-zero
      sim.set({ units: "metric", bank: 0, level: 0, refuel: false });
      await appear(ctx, settings);
      await action.onDialRotate(rotateEvent(ctx, settings, 10) as never); // dial 10L
      sim.setAmount.mockClear();

      // fuel off -> toggle requests the dialed amount
      await pressDial(ctx, settings);

      expect(sim.setAmount).toHaveBeenCalledWith(10);
      expect(sim.cancel).not.toHaveBeenCalled();

      // Now fueling is ON -> toggle clears
      sim.set({ units: "metric", bank: 10, level: 0, refuel: true });
      sim.setAmount.mockClear();
      await pressDial(ctx, settings);

      expect(sim.cancel).toHaveBeenCalledTimes(1);
      expect(sim.setAmount).not.toHaveBeenCalled();

      // Back OFF -> toggle requests again (alternates with the real state)
      sim.set({ units: "metric", bank: 0, level: 0, refuel: false });
      sim.cancel.mockClear();
      await pressDial(ctx, settings);

      expect(sim.setAmount).toHaveBeenCalledWith(10);
      expect(sim.cancel).not.toHaveBeenCalled();
    });

    it("toggle-fueling clears when fuel-fill is already on", async () => {
      const ctx = dialContext("p2");
      // Fuel-fill ON -> toggle clears.
      sim.set({ units: "metric", bank: 10, level: 0, refuel: true });
      await appear(ctx, { pressAction: "toggle-fueling" });
      await pressDial(ctx, { pressAction: "toggle-fueling" });

      expect(sim.cancel).toHaveBeenCalledTimes(1);
      expect(sim.setAmount).not.toHaveBeenCalled();
    });

    it("fill-to-max (add mode) requests the FULL tank capacity as the add (issue #681)", async () => {
      const ctx = dialContext("p3");
      // 110L tank, 40L current -> add the full tank's worth (capacity = 110), NOT headroom 70.
      sim.set({ units: "metric", bank: 0, level: 40, refuel: false });
      await appear(ctx, { pressAction: "fill-to-max", dialMode: "add-amount" });
      await pressDial(ctx, { pressAction: "fill-to-max", dialMode: "add-amount" });

      expect(sim.setAmount).toHaveBeenCalledWith(110);
    });

    it("fill-to-max (fill-to mode) targets capacity (add = enough to reach capacity)", async () => {
      const ctx = dialContext("p3b");
      // 110L tank, 40L current -> target 110 -> add 70
      sim.set({ units: "metric", bank: 0, level: 40, refuel: false });
      await appear(ctx, { pressAction: "fill-to-max", dialMode: "fill-to" });
      await pressDial(ctx, { pressAction: "fill-to-max", dialMode: "fill-to" });

      expect(sim.setAmount).toHaveBeenCalledWith(70);
    });

    it("Toggle Full / No Fuel toggles full ↔ no fuel; the No Fuel side empties the request", async () => {
      const ctx = dialContext("p3c");
      // 110L tank, 0L current -> add-amount mode so the resulting add equals the dialed value.
      bankWholeLiters({ units: "metric", bank: 0, level: 0, refuel: false });
      const settings = { pressAction: "fill-to-max", dialMode: "add-amount" };
      await appear(ctx, settings);

      // First invocation -> full capacity.
      await pressDial(ctx, settings);

      expect(sim.setAmount).toHaveBeenLastCalledWith(110);

      // Second invocation while at max -> No Fuel: empty the request (the fuel
      // broadcast is an unsigned int, so a negative wraps; 1 L resets the amount).
      sim.setAmount.mockClear();
      sim.cancel.mockClear();
      await pressDial(ctx, settings);

      expect(sim.setAmount.mock.calls).toEqual([[0]]);

      // Third invocation -> back to full capacity (alternates).
      sim.setAmount.mockClear();
      await pressDial(ctx, settings);

      expect(sim.setAmount).toHaveBeenLastCalledWith(110);
    });

    it("fill-to-max with unknown tank capacity does not send and warns", async () => {
      const ctx = dialContext("p4");
      sim.drive(null);
      await appear(ctx, { pressAction: "fill-to-max" });

      sim.setAmount.mockClear();
      await pressDial(ctx, { pressAction: "fill-to-max" });

      expect(sim.setAmount).not.toHaveBeenCalled();

      expect(logger.warn).toHaveBeenCalledWith("Toggle full/no fuel: tank capacity unknown, skipping");
    });
  });

  describe("an add of 0 takes fueling off (#681)", () => {
    it("fill-to: the No Fuel side empties the request", async () => {
      const ctx = dialContext("z1");
      // 110L tank, current 45. fill-to mode so the dialed value is the TARGET.
      sim.drive({ capacity: 110 });
      sim.set({ units: "metric", bank: 0, level: 45, refuel: false });
      const settings = { pressAction: "fill-to-max", dialMode: "fill-to" };
      await appear(ctx, settings);

      // First invocation -> target = capacity (110) -> add = 110 - 45 = 65.
      await pressDial(ctx, settings);

      expect(sim.setAmount).toHaveBeenLastCalledWith(65);
      sim.setAmount.mockClear();
      sim.cancel.mockClear();

      // Second invocation while at max -> No Fuel: empty the request.
      await pressDial(ctx, settings);

      expect(sim.setAmount.mock.calls).toEqual([[0]]);
    });

    it("add-amount: dialing the add down to 0 takes fueling off and asks for no amount", async () => {
      const ctx = dialContext("z2");
      sim.drive({ capacity: 110 });
      sim.set({ units: "metric", bank: 0, level: 0, refuel: false });
      const settings = { stepSize: 5, unitMode: "liters", dialMode: "add-amount" };
      await appear(ctx, settings);

      // Dial up to 5, then back down to 0.
      await action.onDialRotate(rotateEvent(ctx, settings, 1) as never); // -> 5, leading send
      vi.advanceTimersByTime(100); // flush trailing window
      sim.setAmount.mockClear();
      sim.cancel.mockClear();

      await action.onDialRotate(rotateEvent(ctx, settings, -1) as never); // -> 0
      vi.advanceTimersByTime(100); // flush trailing window

      // The add is 0 -> fueling is taken off.
      expect(sim.cancel).toHaveBeenCalled();
      expect(sim.setAmount).not.toHaveBeenCalledWith(0);
    });

    it("Toggle Full / No Fuel: the No Fuel side empties the request in add-amount mode too", async () => {
      const ctx = dialContext("z3");
      // 110L tank, 0 current, add-amount mode so the resolved add equals the dialed value.
      sim.drive({ capacity: 110 });
      bankWholeLiters({ units: "metric", bank: 0, level: 0, refuel: false });
      const settings = { pressAction: "fill-to-max", dialMode: "add-amount" };
      await appear(ctx, settings);

      // First invocation -> full capacity (non-zero add).
      await pressDial(ctx, settings);

      expect(sim.setAmount).toHaveBeenLastCalledWith(110);

      // Second invocation -> No Fuel: empty the request.
      sim.setAmount.mockClear();
      sim.cancel.mockClear();
      await pressDial(ctx, settings);

      expect(sim.setAmount.mock.calls).toEqual([[0]]);
    });
  });

  describe("continuous fill-to monitoring (issue #681)", () => {
    it("re-sends only when the whole-unit add changes as fuel burns (fuel-fill ON)", async () => {
      const ctx = dialContext("cm1");
      vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", true);
      const settings = { stepSize: 1, unitMode: "liters", dialMode: "fill-to", pressAction: "toggle-fueling" };
      // Fuel ON, current 44.0, requested add 46 -> seed target = current + add = 90.
      sim.set({
        units: "metric",
        bank: 46,
        level: 44.0,
        refuel: true,
      });
      await appear(ctx, settings);

      // Prime the re-send baseline: the first tick computes add = 90 - 44.0 = 46,
      // which the bank (46) already covers, so it records the key without a send
      // (#1483; nothing was weighed before the appear).
      sim.set({ units: "metric", bank: 46, level: 44.0, refuel: true });
      sim.setAmount.mockClear();
      sim.cancel.mockClear();

      // Tick at 44.0 again: add = 90 - 44.0 = 46 (unchanged) -> NO re-send.
      sim.set({
        units: "metric",
        bank: 46,
        level: 44.0,
        refuel: true,
      });

      expect(sim.setAmount).not.toHaveBeenCalled();

      // Fuel burns to 43.9: need 46.1 -> ceil 47 (whole-unit add changed 46 -> 47) -> re-send.
      sim.set({
        units: "metric",
        bank: 46,
        level: 43.9,
        refuel: true,
      });

      expect(sim.setAmount).toHaveBeenCalledTimes(1);
      expect(sim.setAmount).toHaveBeenLastCalledWith(47);
    });

    it("asks for the unclamped rounded-up add (49, not the 48 fractional headroom) at fuel 41.9 target 90 (#681)", async () => {
      // The bug: at/near a full tank the rounded-up add (49) was clamped down to the
      // fractional remaining space (48.1, shown as 48), under-requesting. The fix
      // sends the unclamped ceil (49). Continuous monitor at fuel 41.9, target 90,
      // fuel-fill ON must ask for 49.
      const ctx = dialContext("cm-unclamped");
      vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", true);
      // 90L tank, target == capacity (90). Fuel ON, current 41.9.
      sim.drive({ capacity: 90 });
      sim.set({
        units: "metric",
        bank: 48,
        level: 41.9,
        refuel: true,
      });
      const settings = { stepSize: 1, unitMode: "liters", dialMode: "fill-to", pressAction: "toggle-fueling" };
      await appear(ctx, settings);

      // First tick at 41.9: need = 90 − 41.9 = 48.1 → ceil 49 (NOT clamped to 48.1/48).
      sim.set({ units: "metric", bank: 48, level: 41.9, refuel: true });

      expect(sim.setAmount).toHaveBeenLastCalledWith(49);
    });

    it("does NOT re-send on the first tick after a fill-to ROTATE (a turn remembers what it asked for)", async () => {
      // Regression (#681): a turn must remember its request as a press does, or the
      // first change after it asks once more for the same whole-unit add.
      const ctx = dialContext("cm-rotate");
      vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", true);
      // Fuel ON, current 44.0, target above current. seed target = 44.0 + 0 = 44.
      sim.drive({ capacity: 110 });
      sim.set({
        units: "metric",
        bank: 0,
        level: 44.0,
        refuel: true,
      });
      const settings = { stepSize: 20, unitMode: "liters", dialMode: "fill-to", pressAction: "toggle-fueling" };
      await appear(ctx, settings);

      // Rotate +20 -> target 64; asks for 64 - 44.0 = 20 (leading edge),
      // then flush the trailing window.
      await action.onDialRotate(rotateEvent(ctx, settings, 1) as never);
      vi.advanceTimersByTime(100);

      const callCountBefore = sim.setAmount.mock.calls.length;

      // ONE update with the SAME level: the whole-unit add is unchanged
      // (still 20), so the continuous monitor must NOT ask again.
      sim.set({ units: "metric", bank: 20, level: 44.0, refuel: true });

      expect(sim.setAmount.mock.calls.length).toBe(callCountBefore);
    });

    it("does NOT ask on every tick when filling to (near) full, then re-sends once across a whole-unit boundary", async () => {
      // With the target AT capacity the add (target − current, rounded UP) is a
      // clean whole display value and is NOT clamped to the fractional headroom
      // (issue #681). As fuel burns within the same whole litre the rounded-up add
      // stays constant, so the whole-unit gate asks at most once per litre —
      // no ~60×/sec spam.
      const ctx = dialContext("cm-full");
      vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", true);
      // 90L tank, target == capacity (90). Fuel ON, current 43.92. A car that
      // banks what it is sent, so each Target Amount send's floor check (#1483)
      // lands at once and the ticks below see the request it banked.
      sim.drive({ capacity: 90 });
      bankWholeLiters({ units: "metric", bank: 46, level: 43.92, refuel: true });
      const settings = { stepSize: 1, unitMode: "liters", dialMode: "fill-to", pressAction: "toggle-fueling" };
      await appear(ctx, settings);

      // Prime the re-send baseline: first tick at 43.92 computes the add
      // (need = 90 − 43.92 = 46.08 → ceil 47, unclamped); the bank (46) is short
      // of it, so it is sent (nothing was weighed before the appear).
      expect(sim.setAmount).toHaveBeenLastCalledWith(47);
      sim.setAmount.mockClear();
      sim.cancel.mockClear();

      // Several ticks burning WITHIN the same whole litre (43.92 → 43.81). The
      // rounded-up need stays 47 (need 46.x → ceil 47), so NOT a single re-send.
      for (const fuel of [43.9, 43.88, 43.85, 43.81]) {
        sim.change({ level: fuel });
      }

      expect(sim.setAmount).not.toHaveBeenCalled();

      // Drop across the whole-litre boundary (43.81 → 42.95): the need crosses 47
      // (90 − 42.95 = 47.05 → ceil 48), so the whole-unit add moves 47 → 48 →
      // exactly ONE re-send.
      sim.change({ level: 42.95 });

      expect(sim.setAmount).toHaveBeenCalledTimes(1);
      expect(sim.setAmount).toHaveBeenLastCalledWith(48);
    });

    it("asks for nothing, once, when the target of a bigger tank meets a full smaller one", async () => {
      vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", true);
      const ctx = dialContext("cm-smaller-tank");
      const settings = { stepSize: 1, unitMode: "liters", dialMode: "fill-to", pressAction: "toggle-fueling" };
      sim.drive({ id: "big", capacity: 100 });
      sim.banks((litres) => litres);
      sim.set({ bank: 80, level: 20, refuel: true });
      await appear(ctx, settings);
      sim.setAmount.mockClear();

      // No space is left for any of the 40 L the target is above the tank.
      sim.drive({ id: "small", capacity: 60 });
      sim.set({ bank: 60, level: 60, refuel: true });
      sim.set({ bank: 59, level: 60, refuel: true });

      expect(sim.setAmount).not.toHaveBeenCalled();
    });

    it("does NOT re-send on ticks where the whole-unit add is unchanged", async () => {
      const ctx = dialContext("cm2");
      vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", true);
      const settings = { stepSize: 1, unitMode: "liters", dialMode: "fill-to", pressAction: "toggle-fueling" };
      // Fuel ON, current 44.0, target 90 (seed = 44.0 + 46).
      sim.set({
        units: "metric",
        bank: 46,
        level: 44.0,
        refuel: true,
      });
      await appear(ctx, settings);

      // Prime the re-send baseline (add 46) so subsequent same-add ticks are no-ops.
      sim.set({ units: "metric", bank: 46, level: 44.0, refuel: true });
      sim.setAmount.mockClear();

      // Several ticks within the same whole-unit add window (44.0 .. 44.05): add stays 46.
      for (const fuel of [44.0, 44.02, 44.05, 44.0]) {
        sim.set({
          units: "metric",
          bank: 46,
          level: fuel,
          refuel: true,
        });
      }

      expect(sim.setAmount).not.toHaveBeenCalled();
    });

    it("takes fueling off when the add hits 0 as fuel reaches the target", async () => {
      const ctx = dialContext("cm3");
      vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", true);
      const settings = { stepSize: 1, unitMode: "liters", dialMode: "fill-to", pressAction: "toggle-fueling" };
      // Fuel ON, current 64, target 65 (seed = 64 + 1).
      sim.set({ units: "metric", bank: 1, level: 64, refuel: true });
      await appear(ctx, settings);

      // Prime the re-send baseline with the non-zero add (1) at current 64.
      sim.set({ units: "metric", bank: 1, level: 64, refuel: true });
      sim.setAmount.mockClear();
      sim.cancel.mockClear();

      // Current rises to the target (65): add = 0 -> fueling is taken off.
      sim.set({ units: "metric", bank: 1, level: 65, refuel: true });

      expect(sim.cancel).toHaveBeenCalledTimes(1);
      expect(sim.setAmount).not.toHaveBeenCalledWith(0);
    });

    it("does NOT re-send when fuel-fill is OFF (respects toggle-off)", async () => {
      const ctx = dialContext("cm4");
      vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", true);
      // stepSize is schema-capped at 50 (the old mock let 65 through unvalidated).
      const settings = { stepSize: 50, unitMode: "liters", dialMode: "fill-to" };
      // Fuel OFF.
      sim.set({ units: "metric", bank: 0, level: 45, refuel: false });
      await appear(ctx, settings);
      await action.onDialRotate(rotateEvent(ctx, settings, 1) as never); // target 95
      vi.advanceTimersByTime(100);
      sim.setAmount.mockClear();

      // Fuel burns with fuel-fill OFF — no re-send regardless of how the add moves.
      for (const fuel of [44, 43.9, 42, 41.5]) {
        sim.set({ units: "metric", bank: 0, level: fuel, refuel: false });
      }

      expect(sim.setAmount).not.toHaveBeenCalled();
    });

    it("add-amount: the add stays fixed as fuel burns (no continuous re-send)", async () => {
      const ctx = dialContext("cm5");
      vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", true);
      const settings = { stepSize: 20, unitMode: "liters", dialMode: "add-amount" };
      // Fuel ON, current 45, add 20.
      sim.set({ units: "metric", bank: 20, level: 45, refuel: true });
      await appear(ctx, settings);
      await action.onDialRotate(rotateEvent(ctx, settings, 0) as never);
      vi.advanceTimersByTime(100);
      sim.setAmount.mockClear();

      // Fuel burns; the bank stays 20 — add-amount must not re-send as fuel drops.
      for (const fuel of [44, 43.9, 42, 40]) {
        sim.set({
          units: "metric",
          bank: 20,
          level: fuel,
          refuel: true,
        });
      }

      expect(sim.setAmount).not.toHaveBeenCalled();
    });
  });

  describe("toggle-off is not re-armed by the continuous fill-to monitor (the sim lags)", () => {
    it("a toggle-off press in fill-to mode is NOT undone by a lagging fuel-fill-on tick", async () => {
      vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", true);
      const ctx = dialContext("toff1");
      // Fill-to, fuel ON, current 45, requested add 20 -> seed target = 65.
      sim.drive({ capacity: 110 });
      sim.set({ units: "metric", bank: 20, level: 45, refuel: true });
      const settings = { unitMode: "liters", stepSize: 1, dialMode: "fill-to", pressAction: "toggle-fueling" };
      await appear(ctx, settings);

      // Prime the continuous-monitor baseline (first tick records add 20, which the bank covers).
      sim.set({ units: "metric", bank: 20, level: 45, refuel: true });

      // The user presses to turn fueling OFF — this clears the request.
      await pressDial(ctx, settings);

      expect(sim.cancel).toHaveBeenCalled();
      sim.setAmount.mockClear();
      sim.cancel.mockClear();

      // The sim has not processed the clear yet and still tells fueling as ON
      // for a few ticks. The continuous monitor must NOT ask for the amount
      // during this lag window — doing so silently RE-ARMS the fueling the user just
      // turned off.
      for (const fuel of [45, 44.9, 44.8]) {
        sim.set({
          units: "metric",
          bank: 20,
          level: fuel,
          refuel: true,
        });
      }

      expect(sim.setAmount).not.toHaveBeenCalled();
    });

    it("resumes continuous re-sends once fueling is genuinely re-armed", async () => {
      vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", true);
      const ctx = dialContext("toff2");
      // Fill-to, fuel ON, current 45, requested add 20 -> seed target = 65. A car
      // that banks what it is sent, so the re-arm's floor check (#1483) lands at
      // once and the monitor is not held behind it.
      sim.drive({ capacity: 110 });
      bankWholeLiters({ units: "metric", bank: 20, level: 45, refuel: true });
      const settings = { unitMode: "liters", stepSize: 1, dialMode: "fill-to", pressAction: "toggle-fueling" };
      await appear(ctx, settings);

      // Turn fueling OFF, then let the clear land (fueling OFF).
      await pressDial(ctx, settings);
      sim.change({ bank: 0, refuel: false }); // clear observed (fuel OFF)
      sim.setAmount.mockClear();
      sim.cancel.mockClear();

      // The user presses again to re-arm (fuel-fill OFF -> request the add).
      await pressDial(ctx, settings);

      expect(sim.setAmount).toHaveBeenCalledWith(20);

      // Now the continuous monitor must work again: fuel burns past a whole-unit
      // boundary and the request is re-sent.
      sim.setAmount.mockClear();
      sim.change({ refuel: true, level: 44 }); // need 65-44=21, bank 20 -> re-send

      expect(sim.setAmount).toHaveBeenCalledWith(21);
    });
  });

  describe("continuous fill-to monitor pauses during an active pit stop (issue #831)", () => {
    /** Fill-to, fuel ON, current 44, requested add 46 → seed target = 90. */
    const PRE_STOP: FuelValues = { units: "metric", bank: 46, level: 44, refuel: true };
    const SETTINGS = { unitMode: "liters", stepSize: 1, dialMode: "fill-to", pressAction: "toggle-fueling" };

    async function appearAndPrime(id: string) {
      vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", true);
      const ctx = dialContext(id);
      sim.drive({ capacity: 110 });
      sim.set(PRE_STOP);
      await appear(ctx, SETTINGS);

      // Prime the re-send baseline before the stop (first tick records add 46, which the bank covers).
      sim.set(PRE_STOP);
      sim.setAmount.mockClear();
      sim.cancel.mockClear();
    }

    it("does NOT ask again while the car is receiving pit service", async () => {
      await appearAndPrime("ps1");

      // The stop begins: fuel is PUMPED IN and the level RISES litres per second,
      // so every recomputed add is smaller. Asking again would change the
      // requested amount mid-fueling and interrupt the fueling (issue #831).
      for (const fuel of [50, 60, 70, 80]) {
        sim.set({ ...PRE_STOP, level: fuel, isServicing: true });
      }

      expect(sim.setAmount).not.toHaveBeenCalled();
      expect(sim.cancel).not.toHaveBeenCalled();
    });

    it("does NOT clear fueling when the fuel level reaches the target mid-stop", async () => {
      await appearAndPrime("ps2");

      // The pumped fuel reaches the target (90) while the stop is still active:
      // the recomputed add hits 0, which outside a stop takes fueling off. During
      // the stop that would uncheck the fuel box while the crew is fueling.
      for (const fuel of [89.5, 90]) {
        sim.set({ ...PRE_STOP, level: fuel, isServicing: true });
      }

      expect(sim.cancel).not.toHaveBeenCalled();
      expect(sim.setAmount).not.toHaveBeenCalled();
    });

    it("re-sends the corrected remaining add exactly once after the stop ends", async () => {
      await appearAndPrime("ps3");

      // Mid-stop: fuel rises to 60, monitor holds fire.
      const midStop = { ...PRE_STOP, level: 60, isServicing: true };
      sim.set(midStop);

      expect(sim.setAmount).not.toHaveBeenCalled();

      // The driver leaves early (fueling incomplete, fuel-fill still ON): the
      // monitor resumes and re-sends the remaining need (90 − 60 = 30) ONCE —
      // the bank (46) is now a whole step or more above it (#1483).
      const postStop = { ...PRE_STOP, level: 60, isServicing: false };
      sim.set(postStop);

      expect(sim.setAmount).toHaveBeenCalledTimes(1);
      expect(sim.setAmount).toHaveBeenLastCalledWith(30);

      // Same level again: the whole-unit gate suppresses a repeat.
      sim.set(postStop);

      expect(sim.setAmount).toHaveBeenCalledTimes(1);
    });
  });

  describe("gesture state machine (release-time classification)", () => {
    it("onDialDown fires nothing (no press, no dispatch timer — the #1120 preview timer only draws)", async () => {
      const ctx = dialContext("g0");
      await appear(ctx, { pressAction: "toggle-fueling" });
      sim.cancel.mockClear();

      await action.onDialDown(basicEvent(ctx, { pressAction: "toggle-fueling" }) as never);

      expect(sim.cancel).not.toHaveBeenCalled();
      expect(sim.setAmount).not.toHaveBeenCalled();
    });

    it("a short press (down then immediate up) fires pressAction", async () => {
      const ctx = dialContext("g1");
      const settings = { pressAction: "toggle-fueling", longPressAction: "fill-to-max" };
      await appear(ctx, settings);

      await action.onDialDown(basicEvent(ctx, settings) as never);
      await action.onDialUp(basicEvent(ctx, settings) as never);

      expect(sim.cancel).toHaveBeenCalledTimes(1);
      expect(sim.setAmount).not.toHaveBeenCalled();
    });

    it("a long press (held past the 500ms threshold) fires longPressAction at release", async () => {
      const ctx = dialContext("g2");
      // 110L tank, 0 current -> fill-to-max add 110.
      const settings = { pressAction: "toggle-fueling", longPressAction: "fill-to-max" };
      await appear(ctx, settings);

      await action.onDialDown(basicEvent(ctx, settings) as never);
      vi.advanceTimersByTime(500);
      await action.onDialUp(basicEvent(ctx, settings) as never);

      expect(sim.setAmount).toHaveBeenCalledWith(110);
    });

    it("honors the global Long-press threshold setting (not a hardcoded 500ms)", async () => {
      const ctx = dialContext("g2b");
      deck.set({ dualPressThresholdMs: 800 });
      const settings = { pressAction: "toggle-fueling", longPressAction: "fill-to-max" };
      await appear(ctx, settings);

      // A 600ms hold is BELOW the raised 800ms threshold -> still a short press.
      await action.onDialDown(basicEvent(ctx, settings) as never);
      vi.advanceTimersByTime(600);
      await action.onDialUp(basicEvent(ctx, settings) as never);

      expect(sim.cancel).toHaveBeenCalledTimes(1); // toggle-fueling with 0 dialed -> clears
      expect(sim.setAmount).not.toHaveBeenCalled();

      sim.cancel.mockClear();

      // A 900ms hold is AT/ABOVE the 800ms threshold -> long press fires.
      await action.onDialDown(basicEvent(ctx, settings) as never);
      vi.advanceTimersByTime(900);
      await action.onDialUp(basicEvent(ctx, settings) as never);

      expect(sim.setAmount).toHaveBeenCalledWith(110); // longPressAction = fill-to-max
    });

    it("a long hold fires nothing when longPressAction is none (no fallback to pressAction)", async () => {
      const ctx = dialContext("g3");
      const settings = { pressAction: "toggle-fueling", longPressAction: "none" };
      await appear(ctx, settings);

      await action.onDialDown(basicEvent(ctx, settings) as never);
      vi.advanceTimersByTime(600);
      await action.onDialUp(basicEvent(ctx, settings) as never);

      expect(sim.cancel).not.toHaveBeenCalled();
    });

    it("a quick press fires nothing when pressAction is none", async () => {
      const ctx = dialContext("g3b");
      const settings = { pressAction: "none", longPressAction: "fill-to-max" };
      await appear(ctx, settings);

      await action.onDialDown(basicEvent(ctx, settings) as never);
      await action.onDialUp(basicEvent(ctx, settings) as never);

      expect(sim.setAmount).not.toHaveBeenCalled();
    });

    it("a pressed rotation (push+turn) fires nothing and pre-empts the release classifier", async () => {
      const ctx = dialContext("g4");
      // pushTurnAction defaults to "none" so the pressed rotation dispatches nothing,
      // but it sets the guard so dialUp fires neither press nor long-press.
      const settings = { pressAction: "toggle-fueling", longPressAction: "fill-to-max" };
      await appear(ctx, settings);
      sim.cancel.mockClear();
      sim.setAmount.mockClear();

      await action.onDialDown(basicEvent(ctx, settings) as never);
      await action.onDialRotate(rotateEvent(ctx, settings, 1, true) as never); // pressed rotation
      vi.advanceTimersByTime(600);
      await action.onDialUp(basicEvent(ctx, settings) as never);

      expect(sim.cancel).not.toHaveBeenCalled();
      expect(sim.setAmount).not.toHaveBeenCalled();
    });

    it("a pressed rotation does NOT adjust the manual fuel value", async () => {
      const ctx = dialContext("g5");
      const settings = { stepSize: 5, unitMode: "liters", dialMode: "add-amount" };
      await appear(ctx, settings);
      sim.setAmount.mockClear();

      await action.onDialRotate(rotateEvent(ctx, settings, 1, true) as never); // pressed → push+turn (none)
      vi.advanceTimersByTime(100);

      expect(sim.setAmount).not.toHaveBeenCalled();
    });

    it("Push + Turn full-empty: a clockwise pressed rotation fills the tank", async () => {
      const ctx = dialContext("pt1");
      // 110 L tank, 0 current, add-amount -> fill-full requests the full capacity.
      sim.set({ units: "metric", bank: 0, level: 0, refuel: false });
      const settings = { pushTurnAction: "full-empty", dialMode: "add-amount" };
      await appear(ctx, settings);
      sim.setAmount.mockClear();

      await action.onDialDown(basicEvent(ctx, settings) as never);
      await action.onDialRotate(rotateEvent(ctx, settings, 1, true) as never); // pressed CW

      expect(sim.setAmount).toHaveBeenCalledWith(110);
    });

    it("Push + Turn full-empty: a counter-clockwise pressed rotation empties the request", async () => {
      const ctx = dialContext("pt2");
      sim.set({ units: "metric", bank: 0, level: 0, refuel: false });
      const settings = { pushTurnAction: "full-empty", dialMode: "add-amount" };
      await appear(ctx, settings);
      sim.setAmount.mockClear();
      sim.cancel.mockClear();

      await action.onDialDown(basicEvent(ctx, settings) as never);
      await action.onDialRotate(rotateEvent(ctx, settings, -1, true) as never); // pressed CCW

      expect(sim.setAmount.mock.calls).toEqual([[0]]);
    });

    it("Push + Turn full-empty still pre-empts the release classifier (no press on dialUp)", async () => {
      const ctx = dialContext("pt3");
      sim.set({ units: "metric", bank: 0, level: 0, refuel: false });
      const settings = { pushTurnAction: "full-empty", pressAction: "toggle-autofuel-mode", longPressAction: "none" };
      await appear(ctx, settings);
      sim.ask.mockClear();

      await action.onDialDown(basicEvent(ctx, settings) as never);
      await action.onDialRotate(rotateEvent(ctx, settings, 1, true) as never); // pressed rotation (push+turn)
      vi.advanceTimersByTime(600);
      await action.onDialUp(basicEvent(ctx, settings) as never);

      // The release fired nothing — only the push+turn dispatched (fill-full); pressAction did not.
      expect(sim.ask).not.toHaveBeenCalled();
    });

    it("the configured press action toggle-autofuel-mode taps the autofuel key binding", async () => {
      const ctx = dialContext("g6");
      const settings = { pressAction: "toggle-autofuel-mode" };
      await appear(ctx, settings);
      sim.ask.mockClear();

      await pressDial(ctx, settings);

      expect(sim.ask).toHaveBeenCalledWith("pit.toggleAutofuel");
    });

    it("the default long press toggles autofuel (blind-safe VR default)", async () => {
      const ctx = dialContext("g7");
      // Defaults: pressAction toggle-fueling, longPressAction toggle-autofuel-mode.
      await appear(ctx, {});
      sim.ask.mockClear();

      await action.onDialDown(basicEvent(ctx, {}) as never);
      vi.advanceTimersByTime(500);
      await action.onDialUp(basicEvent(ctx, {}) as never);

      expect(sim.ask).toHaveBeenCalledWith("pit.toggleAutofuel");
    });

    // A long press with a previewable outcome (fill-to-max), so "no preview
    // frame" and "the click was not read as long" are both observable.
    const loneDownSettings = { pressAction: "toggle-fueling", longPressAction: "fill-to-max", dialMode: "add-amount" };

    it("a lone dialDown fires nothing and does not poison the next short press (#1013)", async () => {
      vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", false);
      const ctx = dialContext("ld1", KNOB);
      await appear(ctx, loneDownSettings);
      sim.cancel.mockClear();
      sim.setAmount.mockClear();
      const framesBefore = ctx.setDialCanvas.mock.calls.length;
      const timersBefore = vi.getTimerCount();

      // A dialDown whose dialUp never comes. The Mirabox adapter completes every
      // knob press, so a surface there never sees one; this guards any host that
      // drops a release.
      await action.onDialDown(basicEvent(ctx, loneDownSettings) as never);
      expect(vi.getTimerCount()).toBe(timersBefore); // no preview timer armed
      vi.advanceTimersByTime(5000);

      expect(sim.cancel).not.toHaveBeenCalled();
      expect(sim.setAmount).not.toHaveBeenCalled();
      // No frame of the wait is a preview.
      const holdFrames = ctx.setDialCanvas.mock.calls.slice(framesBefore);

      expect(holdFrames.some((call) => stripCanvas(call[0] as string).includes("data-pending-bar"))).toBe(false);

      // Then an ordinary press: down, then up 50 ms later.
      await action.onDialDown(basicEvent(ctx, loneDownSettings) as never);
      vi.advanceTimersByTime(50);
      await action.onDialUp(basicEvent(ctx, loneDownSettings) as never);

      expect(sim.cancel).toHaveBeenCalledTimes(1);
      expect(sim.setAmount).not.toHaveBeenCalled();
    });

    it("the same sequence on the Stream Deck+ (extended gestures on) still classifies the click as short", async () => {
      vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", true);
      const ctx = dialContext("ld2", STRIP);
      await appear(ctx, loneDownSettings);
      sim.cancel.mockClear();
      sim.setAmount.mockClear();

      await action.onDialDown(basicEvent(ctx, loneDownSettings) as never);
      vi.advanceTimersByTime(5000);
      await action.onDialDown(basicEvent(ctx, loneDownSettings) as never);
      vi.advanceTimersByTime(50);
      await action.onDialUp(basicEvent(ctx, loneDownSettings) as never);

      expect(sim.cancel).toHaveBeenCalledTimes(1);
      expect(sim.setAmount).not.toHaveBeenCalled();
      const contexts = (
        action as unknown as { dialSurface: { contextsState: Map<string, { holdPreview: { showing: boolean } }> } }
      ).dialSurface.contextsState;
      const surfaceHoldPreviewShowing = contexts.get("ld2")?.holdPreview.showing;

      expect(surfaceHoldPreviewShowing).toBe(false);
    });
  });

  describe("hold preview on the touch strip (#1120)", () => {
    // 110 L tank, empty, fueling OFF, manual add-amount: a fill-to-max long
    // press will arm 110 L, so its preview is FULL; a short press is disabled so
    // release-time frames are the preview machinery's alone.
    const settings = { pressAction: "none", longPressAction: "fill-to-max", dialMode: "add-amount" };

    /** Whether a pushed feedback frame carries the pending mark. */
    function isPending(call: unknown[] | undefined): boolean {
      return stripCanvas(call?.[0] as string).includes("data-pending-bar");
    }

    async function appearHeld(id: string, held: Record<string, unknown> = settings) {
      vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", true);
      const ctx = dialContext(id);
      await appear(ctx, held);
      ctx.setDialCanvas.mockClear();
      await action.onDialDown(basicEvent(ctx, held) as never);

      return ctx;
    }

    it("pushes the preview frame at the threshold and not before", async () => {
      const ctx = await appearHeld("hp1");

      vi.advanceTimersByTime(499);
      expect(ctx.setDialCanvas).not.toHaveBeenCalled();

      vi.advanceTimersByTime(1);
      expect(ctx.setDialCanvas).toHaveBeenCalledTimes(1);
      const canvas = stripCanvas(ctx.setDialCanvas.mock.calls[0]?.[0]);

      expect(canvas).toContain(">FULL<");
      expect(canvas).toContain('data-pending-bar="true"');
      // The outcome is previewed in the ON green; the band still says OFF.
      expect(canvas).toMatch(/fill="#2ecc71"[^>]*font-size="24"/);
      expect(canvas).toContain("REFUEL: OFF");
      // Drawn, not dispatched.
      expect(sim.setAmount).not.toHaveBeenCalled();
    });

    it("reads the Long-press threshold at press time — the same instant the release counts as long", async () => {
      deck.set({ dualPressThresholdMs: 800 });
      const ctx = await appearHeld("hp1b");

      vi.advanceTimersByTime(500);
      expect(ctx.setDialCanvas).not.toHaveBeenCalled();

      vi.advanceTimersByTime(300);
      expect(ctx.setDialCanvas).toHaveBeenCalledTimes(1);
      expect(isPending(ctx.setDialCanvas.mock.calls[0])).toBe(true);
    });

    describe("the threshold is read once, at the press", () => {
      let ctx: ReturnType<typeof dialContext>;

      describePressThreshold({
        setThresholdMs: (ms) => {
          deck.set({ dualPressThresholdMs: ms });
        },
        press: async () => {
          ctx = await appearHeld("hp-mid-hold");
        },
        release: () => action.onDialUp(basicEvent(ctx, settings) as never),
        lastFrame: () => stripCanvas((ctx.setDialCanvas.mock.calls.at(-1)?.[0] as string) ?? ""),
        longFired: () => sim.setAmount.mock.calls.length > 0,
      });
    });

    it("pushes the normal frame at release, and the release fires the gesture as before", async () => {
      const ctx = await appearHeld("hp2");
      vi.advanceTimersByTime(500);
      expect(isPending(ctx.setDialCanvas.mock.calls[0])).toBe(true);

      await action.onDialUp(basicEvent(ctx, settings) as never);
      vi.advanceTimersByTime(100);

      // Frame 2 is the revert (normal readout, no mark); the gesture's own
      // render follows it and carries no mark either.
      expect(ctx.setDialCanvas.mock.calls.length).toBeGreaterThanOrEqual(2);
      expect(isPending(ctx.setDialCanvas.mock.calls[1])).toBe(false);
      expect(isPending(ctx.setDialCanvas.mock.calls.at(-1))).toBe(false);
      expect(sim.setAmount).toHaveBeenCalledWith(110);
    });

    it("a push+turn mid-hold reverts, and the release then fires nothing", async () => {
      const ctx = await appearHeld("hp3");
      vi.advanceTimersByTime(500);
      expect(ctx.setDialCanvas).toHaveBeenCalledTimes(1);

      await action.onDialRotate(rotateEvent(ctx, settings, 1, true) as never); // pressed rotation
      vi.advanceTimersByTime(100);

      expect(ctx.setDialCanvas).toHaveBeenCalledTimes(2);
      expect(isPending(ctx.setDialCanvas.mock.calls[1])).toBe(false);

      vi.advanceTimersByTime(300);
      await action.onDialUp(basicEvent(ctx, settings) as never);

      // No second revert, no gesture.
      expect(ctx.setDialCanvas).toHaveBeenCalledTimes(2);
      expect(sim.setAmount).not.toHaveBeenCalled();
      expect(sim.cancel).not.toHaveBeenCalled();
    });

    it("a zero-tick pressed rotate takes the preview down, as it already makes the release a no-op", async () => {
      const ctx = await appearHeld("hp3z");
      vi.advanceTimersByTime(500);

      await action.onDialRotate(rotateEvent(ctx, settings, 0, true) as never);
      vi.advanceTimersByTime(100);

      expect(ctx.setDialCanvas).toHaveBeenCalledTimes(2);
      expect(isPending(ctx.setDialCanvas.mock.calls[1])).toBe(false);

      await action.onDialUp(basicEvent(ctx, settings) as never);

      expect(sim.setAmount).not.toHaveBeenCalled();
    });

    it("a release before the threshold pushes no preview and no revert", async () => {
      const ctx = await appearHeld("hp4");

      vi.advanceTimersByTime(300);
      await action.onDialUp(basicEvent(ctx, settings) as never);
      vi.advanceTimersByTime(1000);

      expect(ctx.setDialCanvas).not.toHaveBeenCalled();
      expect(sim.setAmount).not.toHaveBeenCalled();
    });

    it("a change of the sim mid-hold keeps the preview", async () => {
      const ctx = await appearHeld("hp5t");
      vi.advanceTimersByTime(500);
      ctx.setDialCanvas.mockClear();

      // Fuel burns (well, appears): the displayed current value moves, so the
      // render-on-change path pushes — with the preview still on it.
      vi.advanceTimersByTime(200);
      sim.change({ level: 10 });

      expect(ctx.setDialCanvas).toHaveBeenCalledTimes(1);
      expect(isPending(ctx.setDialCanvas.mock.calls[0])).toBe(true);
      expect(stripCanvas(ctx.setDialCanvas.mock.calls[0]?.[0])).toContain(">FULL<");
    });

    it("previews the default long press (toggle autofuel) as AUTO ON in green", async () => {
      const ctx = await appearHeld("hp6", {});
      vi.advanceTimersByTime(500);

      const canvas = stripCanvas(ctx.setDialCanvas.mock.calls[0]?.[0]);

      expect(canvas).toContain(">AUTO ON<");
      expect(canvas).toMatch(/fill="#2ecc71"[^>]*font-size="24"/);
      expect(sim.ask).not.toHaveBeenCalled();
    });

    it("previews switch-mode as the mode the release will select", async () => {
      const ctx = await appearHeld("hp7", { pressAction: "none", longPressAction: "switch-mode", dialMode: "fill-to" });
      vi.advanceTimersByTime(500);

      expect(stripCanvas(ctx.setDialCanvas.mock.calls[0]?.[0])).toContain(">ADD AMOUNT<");
    });

    it("arms nothing when the long-press gesture is none", async () => {
      const ctx = await appearHeld("hp8", { pressAction: "none", longPressAction: "none" });

      vi.advanceTimersByTime(600);
      await action.onDialUp(basicEvent(ctx, {}) as never);

      expect(ctx.setDialCanvas).not.toHaveBeenCalled();
    });

    it("shows nothing when the outcome is not knowable: unknown tank capacity", async () => {
      sim.drive(null);
      const ctx = await appearHeld("hp9");

      vi.advanceTimersByTime(600);
      expect(ctx.setDialCanvas).not.toHaveBeenCalled();

      // And the release pushes no revert for a preview that never showed.
      await action.onDialUp(basicEvent(ctx, settings) as never);
      expect(ctx.setDialCanvas).not.toHaveBeenCalled();
    });

    it("shows nothing when the outcome is not knowable: toggle-fueling whose add resolves to 0", async () => {
      // Fueling OFF, nothing dialed: the press clears rather than arms.
      const ctx = await appearHeld("hp10", { pressAction: "none", longPressAction: "toggle-fueling" });

      vi.advanceTimersByTime(600);

      expect(ctx.setDialCanvas).not.toHaveBeenCalled();
    });

    it("shows nothing when the outcome is not knowable: autofuel unavailable, or its binding unset", async () => {
      sim.set({
        units: "metric",
        bank: 0,
        level: 0,
        refuel: false,
        autofuelOn: false,
        autofuelAvailable: false,
      });
      const unavailable = await appearHeld("hp11", {});
      vi.advanceTimersByTime(600);
      expect(unavailable.setDialCanvas).not.toHaveBeenCalled();
      await action.onDialUp(basicEvent(unavailable, {}) as never);

      vi.spyOn(sim.commander, "routeOf").mockReturnValue({ method: "binding", binding: "fuelServiceToggleAutofuel" });
      sim.set({ units: "metric", bank: 0, level: 0, refuel: false, autofuelOn: false, autofuelAvailable: true });
      deck.bind("fuelServiceToggleAutofuel");
      const bound = await appearHeld("hp12b", {});
      vi.advanceTimersByTime(600);
      expect(stripCanvas(bound.setDialCanvas.mock.calls[0]?.[0])).toContain(">AUTO ON<");
      await action.onDialUp(basicEvent(bound, {}) as never);

      deck.set({ fuelServiceToggleAutofuel: "" });
      const unbound = await appearHeld("hp12", {});
      vi.advanceTimersByTime(600);
      expect(unbound.setDialCanvas).not.toHaveBeenCalled();
    });

    it("settings arriving mid-hold drop the preview — their own re-render is the revert", async () => {
      const ctx = await appearHeld("hp13");
      vi.advanceTimersByTime(500);
      ctx.setDialCanvas.mockClear();

      await action.onDidReceiveSettings(basicEvent(ctx, { ...settings, longPressAction: "none" }) as never);

      expect(ctx.setDialCanvas).toHaveBeenCalledTimes(1);
      expect(isPending(ctx.setDialCanvas.mock.calls[0])).toBe(false);

      // The release finds nothing showing: no extra revert frame.
      await action.onDialUp(basicEvent(ctx, { ...settings, longPressAction: "none" }) as never);
      expect(ctx.setDialCanvas).toHaveBeenCalledTimes(1);
    });

    it("willDisappear mid-hold tears the timer down without a frame", async () => {
      const ctx = await appearHeld("hp14");

      await action.onWillDisappear(basicEvent(ctx, settings) as never);
      vi.advanceTimersByTime(1000);

      expect(ctx.setDialCanvas).not.toHaveBeenCalled();
    });

    it("with the extended gestures compiled out, arms no timer and pushes no preview frame", async () => {
      vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", false);
      const ctx = dialContext("hp15");
      await appear(ctx, settings);
      ctx.setDialCanvas.mockClear();

      const timersBefore = vi.getTimerCount();
      await action.onDialDown(basicEvent(ctx, settings) as never);

      expect(vi.getTimerCount()).toBe(timersBefore);

      vi.advanceTimersByTime(600);
      await action.onDialUp(basicEvent(ctx, settings) as never);

      expect(ctx.setDialCanvas).not.toHaveBeenCalled();
      // A knob has no long press: the release is the (disabled) press, so the
      // long-press slot's fill-to-max never fires.
      expect(sim.setAmount).not.toHaveBeenCalled();
    });
  });

  describe("a late input event never re-creates a disappeared context (#1329)", () => {
    const settings = { pressAction: "toggle-fueling", longPressAction: "fill-to-max", tapAction: "toggle-fueling" };

    function contexts(): ReadonlyMap<string, unknown> {
      return action["dialSurface"]["contextsState"];
    }

    async function appearThenDisappear(id: string) {
      vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", true);
      const ctx = dialContext(id);
      await appear(ctx, settings);
      await action.onWillDisappear(basicEvent(ctx, settings) as never);
      vi.clearAllMocks();

      return ctx;
    }

    function expectNothingSent(ctx: ReturnType<typeof dialContext>) {
      expect(ctx.setDialCanvas).not.toHaveBeenCalled();
      expect(ctx.setFeedback).not.toHaveBeenCalled();
      expect(ctx.setTriggerDescription).not.toHaveBeenCalled();
      expect(ctx.setSettings).not.toHaveBeenCalled();
      expect(sim.setAmount).not.toHaveBeenCalled();
      expect(sim.cancel).not.toHaveBeenCalled();
    }

    it("drops a rotate: no entry, no throttle timer, no request, no frame", async () => {
      const ctx = await appearThenDisappear("late-rotate");
      const timersBefore = vi.getTimerCount();

      await action.onDialRotate(rotateEvent(ctx, settings, 3) as never);

      expect(contexts().has("late-rotate")).toBe(false);
      expect(vi.getTimerCount()).toBe(timersBefore);
      expectNothingSent(ctx);
    });

    it("drops a down: no entry and no hold-preview timer armed", async () => {
      const ctx = await appearThenDisappear("late-down");
      const timersBefore = vi.getTimerCount();

      await action.onDialDown(basicEvent(ctx, settings) as never);
      vi.advanceTimersByTime(1000);
      await action.onDialUp(basicEvent(ctx, settings) as never);

      expect(contexts().has("late-down")).toBe(false);
      expect(vi.getTimerCount()).toBe(timersBefore);
      expectNothingSent(ctx);
    });

    it("drops a touchTap: no entry, no dispatch, no frame", async () => {
      const ctx = await appearThenDisappear("late-tap");

      await action.onTouchTap(touchTapEvent(ctx, settings, false) as never);

      expect(contexts().has("late-tap")).toBe(false);
      expectNothingSent(ctx);
    });

    it("still acts on a live context", async () => {
      vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", true);
      const ctx = dialContext("live");
      await appear(ctx, settings);

      await action.onDialRotate(rotateEvent(ctx, settings, 3) as never);
      await action.onTouchTap(touchTapEvent(ctx, settings, false) as never);

      expect(contexts().has("live")).toBe(true);
      expect(sim.setAmount).toHaveBeenCalled();
    });
  });

  const lateInputSettings = {
    pressAction: "toggle-fueling",
    longPressAction: "toggle-fueling",
    tapAction: "toggle-fueling",
    longTouchAction: "toggle-fueling",
  };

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
      pitFuel: sim.setAmount,
      pitClearFuel: sim.cancel,
      tapBinding: sim.ask,
      setDialCanvas: ctx.setDialCanvas,
      setFeedback: ctx.setFeedback,
      setImage: ctx.setImage,
      setTriggerDescription: ctx.setTriggerDescription,
      setSettings: ctx.setSettings,
    }),
  });

  describe("switch-mode action", () => {
    it("flips dialMode add-amount → fill-to and persists via setSettings (no fuel command)", async () => {
      const ctx = dialContext("sm1");
      const settings = { dialMode: "add-amount", pressAction: "switch-mode" };
      await appear(ctx, settings);
      sim.setAmount.mockClear();
      sim.cancel.mockClear();

      await pressDial(ctx, settings);

      // Persists the flipped mode so it sticks and the PI reflects it.
      expect(ctx.setSettings).toHaveBeenCalledWith(
        expect.objectContaining({ dial: expect.objectContaining({ mode: "fill-to" }) }),
      );
      // Switch Mode talks to nothing — no pit command.
      expect(sim.setAmount).not.toHaveBeenCalled();
      expect(sim.cancel).not.toHaveBeenCalled();
    });

    it("flips back fill-to → add-amount", async () => {
      const ctx = dialContext("sm2");
      const settings = { dialMode: "fill-to", pressAction: "switch-mode" };
      await appear(ctx, settings);

      await pressDial(ctx, settings);

      expect(ctx.setSettings).toHaveBeenCalledWith(
        expect.objectContaining({ dial: expect.objectContaining({ mode: "add-amount" }) }),
      );
    });

    it("a Mode change from the Property Inspector re-seeds the target from the tank, as the gesture does (#1483)", async () => {
      // 30 L in the tank and 4 L requested: the Add Amount dial holds 4 L.
      sim.set({ units: "metric", bank: 4, level: 30, refuel: false });
      const ctx = dialContext("sm-pi");
      await appear(ctx, { dialMode: "add-amount", stepSize: 1, unitMode: "liters" });

      // The PI switches the Mode to Target Amount.
      const targetSettings = { dialMode: "fill-to", stepSize: 1, unitMode: "liters" };
      await action.onDidReceiveSettings(basicEvent(ctx, targetSettings) as never);
      sim.setAmount.mockClear();
      sim.cancel.mockClear();

      // One detent up: the target is 30 + 4 + 1 = 35 L, so the stop must add 5 L.
      // Without the re-seed the target would be 4 + 1 = 5 L, under the 30 L in
      // the tank, and the request would clear instead.
      await action.onDialRotate(rotateEvent(ctx, targetSettings, 1) as never);

      expect(sim.cancel).not.toHaveBeenCalled();
      expect(sim.setAmount.mock.calls[0]?.[0]).toBe(5);
    });

    it("without a sim, a Mode change keeps no value of the other mode, and starts from the tank once a sim tells it", async () => {
      sim.set({ units: "metric", bank: 8, level: 30, refuel: false });
      const ctx = dialContext("sm-no-sim");
      const settings = { dialMode: "add-amount", stepSize: 1, unitMode: "liters" };
      await appear(ctx, settings);

      sim.set(null);
      await action.onDidReceiveSettings(basicEvent(ctx, { ...settings, dialMode: "fill-to" }) as never);
      expect(dialValue("sm-no-sim")).toBe(0);

      sim.set({ units: "metric", bank: 4, level: 30, refuel: false });
      expect(dialValue("sm-no-sim")).toBe(34);
    });

    it("an emptied request stays at nothing once the sim tells what it has asked for", async () => {
      sim.set({ units: "metric", level: 30 });
      const ctx = dialContext("sm-emptied");
      const settings = { dialMode: "fill-to", stepSize: 1, unitMode: "liters", pushTurnAction: "full-empty" };
      await appear(ctx, settings);
      await action.onDialRotate(rotateEvent(ctx, settings, -1, true) as never);

      sim.change({ bank: 0, refuel: false });

      expect(dialValue("sm-emptied")).toBe(0);
    });

    it("asks for the target anew when its unit changes and the request no longer covers it", async () => {
      sim.banks(Math.trunc);
      sim.set({ units: "metric", bank: 0, level: 49.2, refuel: true });
      const ctx = dialContext("sm-units");
      const settings = { dialMode: "fill-to", stepSize: 1, unitMode: "liters" };
      await appear(ctx, settings);
      await action.onDialRotate(rotateEvent(ctx, settings, 1) as never);
      await vi.advanceTimersByTimeAsync(4_000);
      sim.setAmount.mockClear();

      await action.onDidReceiveSettings(basicEvent(ctx, { ...settings, unitMode: "gallons" }) as never);
      sim.change({ level: 49.1 });
      await vi.advanceTimersByTimeAsync(1_000);

      expect(sim.setAmount).toHaveBeenCalledWith(4);
    });

    it("sends no gathered turn once autofuel is on", async () => {
      const ctx = dialContext("sm-auto-mid-turn");
      const settings = { dialMode: "add-amount", stepSize: 1, unitMode: "liters" };
      sim.banks(Math.trunc);
      sim.set({ units: "metric", bank: 5, level: 30, refuel: true });
      await appear(ctx, settings);
      sim.setAmount.mockClear();
      await action.onDialRotate(rotateEvent(ctx, settings, 1) as never);
      await action.onDialRotate(rotateEvent(ctx, settings, 1) as never);

      sim.change({ autofuelOn: true, autofuelAvailable: true });
      await vi.advanceTimersByTimeAsync(1_000);

      expect(sim.setAmount).toHaveBeenCalledExactlyOnceWith(6);
    });

    it("leaves fueling off after a key's quick second press, though the first one's shows as on in between", async () => {
      const key = { ...dialContext("sm-key"), isKey: () => true, isDial: () => false };
      const press = { mode: "set-fuel-amount", amount: 20, unit: "l" };
      deck.set({ enableFuelingOnChange: false });
      sim.set({ units: "metric", bank: 5, level: 30, refuel: false });
      // The dial is what follows the sim for the action.
      await appear(dialContext("sm-watching"), {});
      await action.onKeyDown({ action: key, payload: { settings: press } } as never);
      sim.change({ bank: 20, refuel: true });
      sim.cancel.mockClear();

      await action.onKeyDown({ action: key, payload: { settings: press } } as never);

      expect(sim.cancel).toHaveBeenCalledOnce();
    });

    it("asks for no target while autofuel is on in a car that can't use it", async () => {
      sim.banks(Math.trunc);
      sim.set({ units: "metric", bank: 5, level: 30, refuel: true });
      const ctx = dialContext("sm-auto-off");
      await appear(ctx, { dialMode: "fill-to", stepSize: 1, unitMode: "liters" });
      await vi.advanceTimersByTimeAsync(1_000);
      sim.setAmount.mockClear();

      sim.change({ autofuelOn: true, autofuelAvailable: false });
      sim.change({ level: 20 });
      await vi.advanceTimersByTimeAsync(1_000);

      expect(sim.setAmount).not.toHaveBeenCalled();
    });

    it("a settings change that keeps the Mode leaves the dialed target alone", async () => {
      sim.set({ units: "metric", bank: 4, level: 30, refuel: false });
      const ctx = dialContext("sm-pi2");
      const settings = { dialMode: "fill-to", stepSize: 1, unitMode: "liters" };
      await appear(ctx, settings);
      // Dial the target up to 40 L (need 10 L).
      await action.onDialRotate(rotateEvent(ctx, settings, 6) as never);
      // The static mock bank never reaches the floor, so let that check run out.
      await vi.advanceTimersByTimeAsync(4_000);

      // Another field changes in the PI; the bank meanwhile reads 2 L.
      sim.set({ units: "metric", bank: 2, level: 30, refuel: false });
      const changed = { ...settings, pressAction: "toggle-fueling" };
      await action.onDidReceiveSettings(basicEvent(ctx, changed) as never);
      sim.setAmount.mockClear();

      // One more detent: 41 L, so 11 L — not a target re-seeded from 30 + 2.
      await action.onDialRotate(rotateEvent(ctx, changed, 1) as never);

      expect(sim.setAmount.mock.calls[0]?.[0]).toBe(11);
    });

    it("persists by merging over the raw record, writing no parsed defaults (#957, #1929)", async () => {
      const ctx = dialContext("sm3");
      const raw = { unit: "l", mode: "toggle-fuel-fill", dial: { mode: "add-amount", pressAction: "switch-mode" } };
      await action.onWillAppear({ action: ctx, payload: { settings: raw } } as never);
      ctx.setSettings.mockClear();

      await action.onDialDown({ action: ctx, payload: { settings: raw } } as never);
      await action.onDialUp({ action: ctx, payload: { settings: raw } } as never);

      expect(ctx.setSettings).toHaveBeenCalledTimes(1);
      expect(ctx.setSettings).toHaveBeenCalledWith({
        unit: "l",
        mode: "toggle-fuel-fill",
        dial: { mode: "fill-to", pressAction: "switch-mode" },
      });
    });

    it("never merges over the input's payload: a stale one is not the base of the write (#1929)", async () => {
      const ctx = dialContext("sm3b");
      const stored = { unit: "l", dial: { mode: "add-amount", pressAction: "switch-mode", stepSize: 5 } };
      await action.onWillAppear({ action: ctx, payload: { settings: stored } } as never);
      ctx.setSettings.mockClear();
      // A host filling input payloads from an old cache entry.
      const stale = { unit: "gal", dial: { mode: "add-amount", pressAction: "switch-mode" } };

      await action.onDialDown({ action: ctx, payload: { settings: stale } } as never);
      await action.onDialUp({ action: ctx, payload: { settings: stale } } as never);

      expect(ctx.setSettings.mock.calls).toEqual([
        [{ unit: "l", dial: { mode: "fill-to", pressAction: "switch-mode", stepSize: 5 } }],
      ]);
    });

    it("a stale event after the flip does not revert the mode (#957)", async () => {
      const ctx = dialContext("sm4");
      // The host keeps delivering the pre-flip settings on every dial event.
      const stale = { dialMode: "add-amount", pressAction: "switch-mode" };
      await appear(ctx, stale);
      ctx.setSettings.mockClear();

      await pressDial(ctx, stale);
      await action.onDialRotate(rotateEvent(ctx, stale, 1) as never);
      await pressDial(ctx, stale);

      const modes = ctx.setSettings.mock.calls.map((call) => (call[0] as { dial: { mode: string } }).dial.mode);
      // Flipped to fill-to, then — from the REMEMBERED fill-to, not the stale
      // add-amount — back to add-amount.
      expect(modes).toEqual(["fill-to", "add-amount"]);
    });

    it("an input whose payload is {} writes the patch onto the full stored settings (#1929)", async () => {
      const ctx = dialContext("sm5");
      const stored = { unit: "l", mode: "add-fuel", dial: { mode: "add-amount", pressAction: "switch-mode" } };
      await action.onWillAppear({ action: ctx, payload: { settings: stored } } as never);
      ctx.setSettings.mockClear();

      // A host that backfills input payloads from a cache with no entry for the context.
      await action.onDialDown({ action: ctx, payload: { settings: {} } } as never);
      await action.onDialUp({ action: ctx, payload: { settings: {} } } as never);

      expect(ctx.setSettings.mock.calls).toEqual([
        [{ unit: "l", mode: "add-fuel", dial: { mode: "fill-to", pressAction: "switch-mode" } }],
      ]);
      expect(logger.warn).not.toHaveBeenCalled();
      // The flip took: the trigger description now names the target mode.
      expect(ctx.setTriggerDescription).toHaveBeenLastCalledWith(
        expect.objectContaining({ rotate: "Adjust target / autofuel margin" }),
      );
    });

    it("fires the gesture stored in the context, not one named by a stale payload (#957)", async () => {
      vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", true);
      const ctx = dialContext("sm6");
      await appear(ctx, { tapAction: "switch-mode", dialMode: "add-amount" });
      ctx.setSettings.mockClear();
      sim.setAmount.mockClear();
      sim.cancel.mockClear();

      // Fuel fill is off (the suite's default), so a stale
      // toggle-fueling would ARM fueling, which an amount asked for would prove.
      await action.onTouchTap(touchTapEvent(ctx, { tapAction: "toggle-fueling" }, false) as never);

      expect(sim.setAmount).not.toHaveBeenCalled();
      expect(sim.cancel).not.toHaveBeenCalled();
      expect(ctx.setSettings).toHaveBeenCalledTimes(1);
    });

    it("a second press while the first write is in flight flips back, not the same way (#957)", async () => {
      const ctx = dialContext("sm8");
      const settings = { dialMode: "add-amount", pressAction: "switch-mode" };
      await appear(ctx, settings);
      ctx.setSettings.mockClear();
      // The first write never settles until released, like a slow host.
      let release: () => void = () => {};
      ctx.setSettings.mockImplementationOnce(() => new Promise<void>((resolve) => (release = resolve)));

      await action.onDialDown(basicEvent(ctx, settings) as never);
      const first = action.onDialUp(basicEvent(ctx, settings) as never);
      await pressDial(ctx, settings);
      release();
      await first;

      const modes = ctx.setSettings.mock.calls.map((call) => (call[0] as { dial: { mode: string } }).dial.mode);
      expect(modes).toEqual(["fill-to", "add-amount"]);
    });

    it("a Property Inspector change still wins over the in-memory flip (#957)", async () => {
      const ctx = dialContext("sm7");
      const settings = { dialMode: "add-amount", pressAction: "switch-mode" };
      await appear(ctx, settings);
      await pressDial(ctx, settings); // → fill-to in memory
      ctx.setSettings.mockClear();

      // The PI sets add-amount explicitly; the next press flips from THAT.
      await action.onDidReceiveSettings(basicEvent(ctx, settings) as never);
      await pressDial(ctx, settings);

      expect(ctx.setSettings).toHaveBeenCalledWith(
        expect.objectContaining({ dial: expect.objectContaining({ mode: "fill-to" }) }),
      );
    });
  });

  describe("onTouchTap routing (Tap Display vs Long Touch)", () => {
    it("routes a tap (hold === false) to tapAction", async () => {
      vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", true);
      const ctx = dialContext("tt1");
      await appear(ctx, { tapAction: "toggle-fueling" });

      await action.onTouchTap(touchTapEvent(ctx, { tapAction: "toggle-fueling" }, false) as never);

      expect(sim.cancel).toHaveBeenCalledTimes(1);
    });

    it("routes a long touch (hold === true) to longTouchAction", async () => {
      vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", true);
      const ctx = dialContext("tt1b");
      const settings = { tapAction: "none", longTouchAction: "toggle-fueling" };
      await appear(ctx, settings);

      await action.onTouchTap(touchTapEvent(ctx, settings, true) as never);

      expect(sim.cancel).toHaveBeenCalledTimes(1);
    });

    it("a tap does nothing when tapAction is none (VR-safe default)", async () => {
      vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", true);
      const ctx = dialContext("tt2");
      await appear(ctx, { tapAction: "none" });

      await action.onTouchTap(touchTapEvent(ctx, { tapAction: "none" }, false) as never);

      expect(sim.cancel).not.toHaveBeenCalled();
      expect(sim.setAmount).not.toHaveBeenCalled();
    });

    it("a long touch does nothing when longTouchAction is none", async () => {
      vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", true);
      const ctx = dialContext("tt2b");
      await appear(ctx, { longTouchAction: "none" });

      await action.onTouchTap(touchTapEvent(ctx, { longTouchAction: "none" }, true) as never);

      expect(sim.cancel).not.toHaveBeenCalled();
    });

    it("is ignored when the feedback feature flag is off", async () => {
      vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", false);
      const ctx = dialContext("tt4");
      await appear(ctx, { tapAction: "toggle-fueling" });

      await action.onTouchTap(touchTapEvent(ctx, { tapAction: "toggle-fueling" }, false) as never);

      expect(sim.cancel).not.toHaveBeenCalled();
    });

    it("routes a tap to fill-to-max", async () => {
      vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", true);
      const ctx = dialContext("tt5");
      await appear(ctx, { tapAction: "fill-to-max" });

      await action.onTouchTap(touchTapEvent(ctx, { tapAction: "fill-to-max" }, false) as never);

      expect(sim.setAmount).toHaveBeenCalledWith(110);
    });
  });

  describe("touch feedback — continuous two-segment bar", () => {
    it("pushes a pixmap bar and the +add = total readout (add mode) for a dial", async () => {
      vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", true);
      const ctx = dialContext("f1");
      // current 45, max 90; dial +20 -> asks for 20.
      sim.drive({ capacity: 90 });
      sim.set({ units: "metric", bank: 0, level: 45, refuel: true });
      const settings = { unitMode: "liters", stepSize: 20, dialMode: "add-amount" };
      await appear(ctx, settings);

      ctx.setDialCanvas.mockClear();
      await action.onDialRotate(rotateEvent(ctx, settings, 1) as never); // dial +20

      // The sim confirms the 20 L request a tick later; the readout follows
      // the bank (#726), so confirm it.
      // Settle the leading+trailing throttle flush deterministically (timers AND
      // microtasks) so the confirming tick's change-render is not gated by an
      // ordering race on the throttle window.
      await vi.advanceTimersByTimeAsync(300);
      sim.set({ units: "metric", bank: 20, level: 45, refuel: true });

      expect(ctx.setDialCanvas).toHaveBeenCalled();
      const dataUri = ctx.setDialCanvas.mock.calls.at(-1)?.[0];

      expect(typeof dataUri).toBe("string");
      expect(dataUri).toContain("data:image/svg+xml");
      const canvas = stripCanvas(dataUri);

      expect(canvas).toContain(">+20 = 65 L<");
      // Band + bar are green because fuel-fill is on
      expect(canvas).toContain("#2ecc71");
      // No red target line in add mode (and the ON band is green, not red).
      expect(canvas).not.toContain('fill="#e74c3c"');
    });

    it("mirrors the OFF state on the touch strip: red REFUEL: OFF band + gray add segment (#728)", async () => {
      vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", true);
      const ctx = dialContext("f1off");
      sim.drive({ capacity: 90 });
      // Fuel-fill OFF with a pending 20 L request.
      sim.set({ units: "metric", bank: 20, level: 45, refuel: false });
      await appear(ctx, { unitMode: "liters", dialMode: "add-amount" });

      const canvas = stripCanvas(ctx.setDialCanvas.mock.calls.at(-1)?.[0]);

      // The strip's self-drawn canvas shows the same red band as the keypad icon.
      expect(canvas).toContain("REFUEL: OFF");
      expect(canvas).toMatch(/<path[^>]*fill="#e74c3c"/);
      // The bar stays subtle: gray add segment, no green.
      expect(canvas).toMatch(/<path[^>]*fill="#888888"/);
      expect(canvas).not.toContain("#2ecc71");
    });

    it("pushes the target readout and a target line in fill-to mode", async () => {
      vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", true);
      const ctx = dialContext("f1t");
      // current 45, max 90; seed target = 45, rotate +20 -> target 65 -> add 20
      sim.drive({ capacity: 90 });
      sim.set({ units: "metric", bank: 0, level: 45, refuel: true });
      const settings = { unitMode: "liters", stepSize: 20, dialMode: "fill-to" };
      await appear(ctx, settings);
      vi.advanceTimersByTime(100);

      ctx.setDialCanvas.mockClear();
      await action.onDialRotate(rotateEvent(ctx, settings, 1) as never);

      const canvas = stripCanvas(ctx.setDialCanvas.mock.calls.at(-1)?.[0]);

      expect(canvas).toContain(">→ 65 L<");
      // Red target line present in fill-to mode.
      expect(canvas).toMatch(/<rect[^>]*fill="#e74c3c"/);
    });

    it("renders the readout when capacity unknown (add mode, no cap)", async () => {
      vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", true);
      const ctx = dialContext("f1b");
      sim.drive(null);
      sim.set({ units: "metric", bank: 0, level: 45, refuel: true });
      const settings = { unitMode: "liters", stepSize: 20, dialMode: "add-amount" };
      await appear(ctx, settings);

      ctx.setDialCanvas.mockClear();
      await action.onDialRotate(rotateEvent(ctx, settings, 1) as never); // dial +20

      // The readout follows the bank (#726); total = 45 + 20 (no cap).
      // Settle the throttle flush deterministically before the confirming tick.
      await vi.advanceTimersByTimeAsync(300);
      sim.set({ units: "metric", bank: 20, level: 45, refuel: true });

      expect(stripCanvas(ctx.setDialCanvas.mock.calls.at(-1)?.[0])).toContain(">+20 = 65 L<");
    });

    it("draws a fast spin once at its start and once at the end of its window", async () => {
      vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", true);
      const ctx = dialContext("f3");
      const settings = { unitMode: "liters", stepSize: 1, dialMode: "fill-to" };
      await appear(ctx, settings);
      vi.advanceTimersByTime(100);
      ctx.setDialCanvas.mockClear();

      for (let detent = 0; detent < 3; detent++) {
        await action.onDialRotate(rotateEvent(ctx, settings, 1) as never);
      }

      expect(ctx.setDialCanvas).toHaveBeenCalledTimes(1);

      vi.advanceTimersByTime(100);

      expect(ctx.setDialCanvas).toHaveBeenCalledTimes(2);
      expect(stripCanvas(ctx.setDialCanvas.mock.calls.at(-1)?.[0])).toContain(">→ 3 L<");
    });
  });

  describe("the readout follows the bank, not the dialed guess (#726)", () => {
    it("add-amount: the readout follows the bank, not the optimistic dialed amount", async () => {
      vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", true);
      const ctx = dialContext("disp726");
      sim.drive({ capacity: 110 });
      // Fuel ON, current 45, nothing requested yet.
      sim.set({ units: "metric", bank: 0, level: 45, refuel: true });
      const settings = { unitMode: "liters", stepSize: 20, dialMode: "add-amount" };
      await appear(ctx, settings);

      // The user dials +20 (this asks for 20); the sim has not confirmed it yet.
      await action.onDialRotate(rotateEvent(ctx, settings, 1) as never);

      // A tick later the sim tells the ACTUAL requested add as 18 (e.g. the
      // integer-liter clamp/round the SDK applies). Settle the throttle flush
      // deterministically, then deliver the confirming tick: the DISPLAY must follow
      // the bank (18), never the optimistically-dialed 20.
      await vi.advanceTimersByTimeAsync(300);
      sim.set({ units: "metric", bank: 18, level: 45, refuel: true });

      expect(stripCanvas(ctx.setDialCanvas.mock.calls.at(-1)?.[0])).toContain(">+18 = 63 L<");
    });

    it("add-amount: a bank above tank capacity is clamped in the readout (never +95 = 90)", async () => {
      vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", true);
      const ctx = dialContext("disp726-cap");
      // 90 L tank, current 45, but the live pit request is 95 (e.g. set externally or
      // by a #fuel macro above the dial's max). The displayed add must clamp to the
      // capacity (90), never render an add larger than the capacity-capped total.
      sim.drive({ capacity: 90 });
      sim.set({ units: "metric", bank: 95, level: 45, refuel: true });
      await appear(ctx, { unitMode: "liters", stepSize: 1, dialMode: "add-amount" });

      expect(stripCanvas(ctx.setDialCanvas.mock.calls.at(-1)?.[0])).toContain(">+90 = 90 L<");
    });

    it("add-amount: reads +0 with the sim gone, not the dialed value", async () => {
      vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", true);
      const ctx = dialContext("disp726-null");
      sim.drive({ capacity: 110 });
      sim.set({ units: "metric", bank: 20, level: 45, refuel: true });
      await appear(ctx, { unitMode: "liters", stepSize: 1, dialMode: "add-amount" });

      sim.set(null);
      vi.advanceTimersByTime(100);

      expect(stripCanvas(ctx.setDialCanvas.mock.calls.at(-1)?.[0])).toContain(">+0 = 0 L<");
    });
  });

  describe("display refresh cadence (issue #681)", () => {
    it("follows a burning level at most ten times a second", async () => {
      const ctx = dialContext("dr2");
      sim.set({ units: "metric", bank: 20, level: 45, refuel: false });
      await appear(ctx, { unitMode: "liters", dialMode: "add-amount" });
      vi.advanceTimersByTime(200);
      ctx.setDialCanvas.mockClear();

      for (let tick = 1; tick <= 60; tick++) {
        sim.change({ level: 45 - tick });
        vi.advanceTimersByTime(1000 / 60);
      }

      expect(ctx.setDialCanvas.mock.calls.length).toBeGreaterThan(1);
      expect(ctx.setDialCanvas.mock.calls.length).toBeLessThanOrEqual(11);
    });

    it("pushes feedback on CHANGE when the displayed signature moves (fuel-fill flip)", async () => {
      vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", true);
      const ctx = dialContext("dr-change1");
      sim.drive({ capacity: 90 });
      // Start fuel OFF.
      sim.set({ units: "metric", bank: 20, level: 45, refuel: false });
      await appear(ctx, { unitMode: "liters", dialMode: "add-amount" });

      // Advance past the change-render throttle window so a change can push.
      vi.advanceTimersByTime(200);
      ctx.setDialCanvas.mockClear();

      // Fuel-fill flips ON — the displayed signature changes -> push immediately.
      sim.set({ units: "metric", bank: 20, level: 45, refuel: true });

      expect(ctx.setDialCanvas).toHaveBeenCalledTimes(1);
      // Band + bar reflect the new ON color (green).
      expect(stripCanvas(ctx.setDialCanvas.mock.calls.at(-1)?.[0])).toContain("#2ecc71");
    });

    it("does NOT push feedback on a tick that leaves the displayed signature unchanged", async () => {
      vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", true);
      const ctx = dialContext("dr-change2");
      sim.drive({ capacity: 90 });
      sim.set({ units: "metric", bank: 20, level: 45, refuel: false });
      await appear(ctx, { unitMode: "liters", dialMode: "add-amount" });

      vi.advanceTimersByTime(200);
      ctx.setDialCanvas.mockClear();

      // The same values draw the same.
      sim.set({ units: "metric", bank: 20, level: 45, refuel: false });

      expect(ctx.setDialCanvas).not.toHaveBeenCalled();
    });

    it("throttles change-driven pushes to at most once per ~100ms", async () => {
      vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", true);
      const ctx = dialContext("dr-change3");
      sim.drive({ capacity: 90 });
      sim.set({ units: "metric", bank: 20, level: 45, refuel: false });
      await appear(ctx, { unitMode: "liters", dialMode: "add-amount" });

      // Advance past the change-render throttle so a changing tick can push. The
      // displayed add follows the bank (#726).
      vi.advanceTimersByTime(3100);
      ctx.setDialCanvas.mockClear();

      // First changing tick pushes; an immediate second changing tick is throttled.
      sim.set({ units: "metric", bank: 21, level: 45, refuel: false });
      sim.set({ units: "metric", bank: 22, level: 45, refuel: false });

      expect(ctx.setDialCanvas).toHaveBeenCalledTimes(1);

      // After the throttle window, another change pushes again.
      vi.advanceTimersByTime(100);
      sim.set({ units: "metric", bank: 23, level: 45, refuel: false });

      expect(ctx.setDialCanvas).toHaveBeenCalledTimes(2);
    });

    it("fill-to: dialing the target below current fuel (add stays 0) pushes the new readout promptly", async () => {
      // Regression for the signature fix (issue #681): when the target is dialed
      // at/below current fuel the resolved add stays 0, but the readout/target line
      // must still refresh promptly rather than waiting up to 5 s. Assert the
      // feedback is pushed with the new target promptly.
      vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", true);
      const ctx = dialContext("dr-target-push");
      // 110L tank, current 50, fuel ON. Seed target = 50; add resolves to 0.
      sim.drive({ capacity: 110 });
      sim.set({ units: "metric", bank: 0, level: 50, refuel: true });
      const settings = { unitMode: "liters", stepSize: 5, dialMode: "fill-to" };
      await appear(ctx, settings);

      ctx.setDialCanvas.mockClear();

      // Dial the target DOWN below current fuel (50 -> 30). add stays 0.
      await action.onDialRotate(rotateEvent(ctx, settings, -4) as never); // target -> 30
      vi.advanceTimersByTime(100); // flush the rotate's trailing send window

      // Feedback was pushed at once, and shows the new
      // target (proving the displayed target tracks the dial even at add 0).
      expect(ctx.setDialCanvas).toHaveBeenCalled();
      expect(stripCanvas(ctx.setDialCanvas.mock.calls.at(-1)?.[0])).toContain(">→ 30 L<");
    });

    it("clears the display timer on disappear (no leaks, no re-render after)", async () => {
      vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", true);
      const ctx = dialContext("dr3");
      sim.drive({ capacity: 90 });
      sim.set({ units: "metric", bank: 20, level: 45, refuel: true });
      const settings = { unitMode: "liters", stepSize: 1, dialMode: "fill-to" };
      await appear(ctx, settings);

      await action.onWillDisappear(basicEvent(ctx, settings) as never);

      ctx.setDialCanvas.mockClear();
      sim.setAmount.mockClear();

      // Past the 5s display refresh — the cleared timer must not re-render.
      vi.advanceTimersByTime(60000);

      expect(ctx.setDialCanvas).not.toHaveBeenCalled();
      expect(sim.setAmount).not.toHaveBeenCalled();
    });
  });

  describe("autofuel mode behaviour", () => {
    const AUTOFUEL_ON: FuelValues = {
      units: "metric",
      bank: 30,
      level: 40,
      refuel: false,
      autofuelOn: true,
      autofuelAvailable: true,
    };

    it("a bare turn clockwise taps the lap-margin increase keybind (coalesced leading edge)", async () => {
      vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", true);
      const ctx = dialContext("af1");
      sim.set(AUTOFUEL_ON);
      const settings = { unitMode: "liters", stepSize: 1, dialMode: "add-amount" };
      await appear(ctx, settings);
      sim.ask.mockClear();
      sim.setAmount.mockClear();

      await action.onDialRotate(rotateEvent(ctx, settings, 1) as never); // bare turn CW

      expect(sim.ask).toHaveBeenCalledWith("pit.fuelMargin.increase");
      // No amount in autofuel mode — the sim's autofuel owns the request.
      expect(sim.setAmount).not.toHaveBeenCalled();
    });

    it("a bare turn counter-clockwise taps the lap-margin decrease keybind", async () => {
      vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", true);
      const ctx = dialContext("af2");
      sim.set(AUTOFUEL_ON);
      const settings = { unitMode: "liters", stepSize: 1, dialMode: "add-amount" };
      await appear(ctx, settings);
      sim.ask.mockClear();

      await action.onDialRotate(rotateEvent(ctx, settings, -1) as never); // bare turn CCW

      expect(sim.ask).toHaveBeenCalledWith("pit.fuelMargin.decrease");
    });

    it("coalesces a fast spin into a leading + trailing margin tap (not one per detent)", async () => {
      vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", true);
      const ctx = dialContext("af3");
      sim.set(AUTOFUEL_ON);
      const settings = { unitMode: "liters", stepSize: 1, dialMode: "add-amount" };
      await appear(ctx, settings);
      sim.ask.mockClear();

      await action.onDialRotate(rotateEvent(ctx, settings, 1) as never);
      await action.onDialRotate(rotateEvent(ctx, settings, 1) as never);
      await action.onDialRotate(rotateEvent(ctx, settings, 1) as never);

      expect(sim.ask).toHaveBeenCalledTimes(1); // leading edge only so far

      vi.advanceTimersByTime(100); // trailing flush

      expect(sim.ask).toHaveBeenCalledTimes(2);
      expect(sim.ask.mock.calls.every((c: unknown[]) => c[0] === "pit.fuelMargin.increase")).toBe(true);
    });

    it("does NOT keep asking for an amount while in autofuel mode (fill-to + fuel-fill on)", async () => {
      vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", true);
      const ctx = dialContext("af4");
      const tel: FuelValues = {
        units: "metric",
        bank: 30,
        level: 40,
        refuel: true,
        autofuelOn: true,
        autofuelAvailable: true,
      };
      sim.set(tel);
      const settings = { unitMode: "liters", stepSize: 1, dialMode: "fill-to" };
      await appear(ctx, settings);

      sim.setAmount.mockClear();
      sim.cancel.mockClear();

      for (const fuel of [39, 38, 37]) {
        const t = { ...tel, level: fuel };
        sim.set(t);
      }

      expect(sim.setAmount).not.toHaveBeenCalled();
    });

    it("the autofuel readout reads the add from the bank (AUTO → readout, AUTOFUEL band title)", async () => {
      vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", true);
      const ctx = dialContext("af5");
      sim.drive({ capacity: 90 });
      sim.set({
        units: "metric",
        bank: 30,
        level: 40,
        refuel: true,
        autofuelOn: true,
        autofuelAvailable: true,
      });
      const settings = { unitMode: "liters", stepSize: 1, dialMode: "add-amount" };
      await appear(ctx, settings);

      const canvas = stripCanvas(ctx.setDialCanvas.mock.calls.at(-1)?.[0]);

      expect(canvas).toContain("AUTOFUEL: ON");
      expect(canvas).toContain(">AUTO → 30 L<");
    });

    it("with fueling unchecked under autofuel, keeps AUTOFUEL: ON but reads AUTO → 0 (#1226)", async () => {
      vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", true);
      const ctx = dialContext("af6");
      sim.drive({ capacity: 90 });
      sim.set({
        units: "metric",
        bank: 30,
        level: 40,
        refuel: false,
        autofuelOn: true,
        autofuelAvailable: true,
      });
      const settings = { unitMode: "liters", stepSize: 1, dialMode: "add-amount" };
      await appear(ctx, settings);

      const canvas = stripCanvas(ctx.setDialCanvas.mock.calls.at(-1)?.[0]);

      expect(canvas).toContain("AUTOFUEL: ON");
      expect(canvas).not.toContain("AUTOFUEL: OFF");
      expect(canvas).toContain(">AUTO → 0 L<");
    });
  });

  describe("dynamic trigger descriptions", () => {
    it("sets trigger descriptions on appear for a dial (add mode)", async () => {
      vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", true);
      const ctx = dialContext("tr1");
      await appear(ctx, {
        dialMode: "add-amount",
        pressAction: "toggle-fueling",
        longPressAction: "none",
        tapAction: "toggle-fueling",
        longTouchAction: "none",
      });

      expect(ctx.setTriggerDescription).toHaveBeenCalledWith(
        expect.objectContaining({
          rotate: "Adjust fuel / autofuel margin",
          push: "Toggle fueling",
          touch: "Toggle fueling",
        }),
      );
      const desc = ctx.setTriggerDescription.mock.calls.at(-1)?.[0];

      expect(desc.longTouch).toBeUndefined();
    });

    it("appends the long-press hold hint to push", async () => {
      vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", true);
      const ctx = dialContext("tr1b");
      await appear(ctx, {
        dialMode: "add-amount",
        pressAction: "toggle-fueling",
        longPressAction: "toggle-autofuel-mode",
        tapAction: "none",
        longTouchAction: "none",
      });

      const desc = ctx.setTriggerDescription.mock.calls.at(-1)?.[0];

      expect(desc.push).toBe("Toggle fueling (hold: Toggle autofuel)");
      expect(desc.longTouch).toBeUndefined();
    });

    it("maps the Long Touch slot to the SDK longTouch field", async () => {
      vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", true);
      const ctx = dialContext("tr-lt");
      await appear(ctx, {
        dialMode: "add-amount",
        pressAction: "none",
        longPressAction: "none",
        tapAction: "none",
        longTouchAction: "toggle-fueling",
      });

      const desc = ctx.setTriggerDescription.mock.calls.at(-1)?.[0];

      expect(desc.longTouch).toBe("Toggle fueling");
      // pressAction + longPressAction both none → push is unset.
      expect(desc.push).toBeUndefined();
    });

    it("sets trigger descriptions on settings change (target mode)", async () => {
      vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", true);
      const ctx = dialContext("tr2");
      await appear(ctx, { dialMode: "add-amount" });
      ctx.setTriggerDescription.mockClear();

      await action.onDidReceiveSettings(
        basicEvent(ctx, {
          dialMode: "fill-to",
          pressAction: "fill-to-max",
          longPressAction: "none",
          tapAction: "none",
          longTouchAction: "none",
        }) as never,
      );

      expect(ctx.setTriggerDescription).toHaveBeenCalledWith(
        expect.objectContaining({ rotate: "Adjust target / autofuel margin", push: "Toggle full / no fuel" }),
      );
      const desc = ctx.setTriggerDescription.mock.calls.at(-1)?.[0];

      expect(desc.touch).toBeUndefined();
      expect(desc.longTouch).toBeUndefined();
    });

    it("does not set trigger descriptions when feedback flag is off", async () => {
      vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", false);
      const ctx = dialContext("tr4");
      await appear(ctx, {});

      expect(ctx.setTriggerDescription).not.toHaveBeenCalled();
    });
  });

  describe("Add Amount steps past the car's fuel step (#1314)", () => {
    /** One US gallon in liters — the MX-5's fuel step. */
    const GALLON = 3.78541;
    /** The MX-5: the minimum moves are kept per car. */
    const MX5 = { id: "mx5 mx52016", capacity: 50 };
    const SETTINGS = { stepSize: 1, unitMode: "liters", dialMode: "add-amount" };
    /** A car that banks whole litres. */
    const PORSCHE = { id: "porsche992cup", capacity: 110 };

    /** A car that banks whole US gallons, like the MX-5: of the whole litres asked for, the nearest gallon. */
    function bankWholeGallons(startGallons: number): void {
      sim.set({ units: "metric", bank: startGallons * GALLON, level: 0, refuel: false });
      sim.banks((litres) => Math.round(Math.trunc(litres) / GALLON) * GALLON);
    }

    const sent = () => sim.setAmount.mock.calls.map(([liters]) => liters);

    beforeEach(() => {
      sim.drive(MX5);
    });

    it("one clockwise detent moves one gallon, stepping past the liters that round back", async () => {
      bankWholeGallons(3);
      const ctx = dialContext("fs1");
      await appear(ctx, SETTINGS);

      await action.onDialRotate(rotateEvent(ctx, SETTINGS, 1) as never);
      await vi.advanceTimersByTimeAsync(1_000);

      // 12.36 goes out as 12, which banks 3 gal again, as does 13; 14 lands on 4 gal.
      expect(sent()).toEqual([12, 13, 14]);
      expect(sim.values?.bank).toBeCloseTo(4 * GALLON, 5);
      // The dialed value follows the bank, so the next detent starts above it.
      expect(dialValue("fs1")).toBeCloseTo(4 * GALLON, 5);
    });

    it("the next detent is bumped to the learned minimum move and lands on its first send", async () => {
      bankWholeGallons(3);
      const ctx = dialContext("fs2");
      await appear(ctx, SETTINGS);

      await action.onDialRotate(rotateEvent(ctx, SETTINGS, 1) as never);
      await vi.advanceTimersByTimeAsync(1_000);
      sim.setAmount.mockClear();

      await action.onDialRotate(rotateEvent(ctx, SETTINGS, 1) as never);
      await vi.advanceTimersByTimeAsync(1_000);

      // 15.14 + 1 detent → 16, bumped by 2 L to the learned 2.64 L move = 18 → 5 gal at
      // once, and the trailing flush has nothing new to send.
      expect(sent()).toEqual([18]);
      expect(sim.values?.bank).toBeCloseTo(5 * GALLON, 5);
    });

    it.each(["add-amount", "fill-to"])(
      "asks for nothing more once autofuel turns on during a check, with a turn queued behind it (%s)",
      async (dialMode) => {
        const turned = { ...SETTINGS, dialMode };
        bankWholeGallons(3);
        // The sim shows no request, so the check would go on stepping.
        sim.setAmount.mockImplementation(() => {});
        const ctx = dialContext("fs-auto");
        await appear(ctx, turned);
        await action.onDialRotate(rotateEvent(ctx, turned, 1) as never);
        await vi.advanceTimersByTimeAsync(50);
        await action.onDialRotate(rotateEvent(ctx, turned, 1) as never);
        await vi.advanceTimersByTimeAsync(100);
        expect(stepperOf(action).busy).toBe(true);
        expect(sent()).toHaveLength(1);

        sim.change({ autofuelOn: true, autofuelAvailable: true });
        await vi.advanceTimersByTimeAsync(5_000);

        expect(sent()).toHaveLength(1);
      },
    );

    it("one counter-clockwise detent moves one gallon down", async () => {
      bankWholeGallons(3);
      const ctx = dialContext("fs3");
      await appear(ctx, SETTINGS);

      await action.onDialRotate(rotateEvent(ctx, SETTINGS, -1) as never);
      await vi.advanceTimersByTimeAsync(1_000);

      // 10.36 goes out as 10, which banks 3 gal again; 9 lands on 2 gal.
      expect(sent()).toEqual([10, 9]);
      expect(sim.values?.bank).toBeCloseTo(2 * GALLON, 5);
      expect(dialValue("fs3")).toBeCloseTo(2 * GALLON, 5);
    });

    it("a detent turned while the check runs is held, then runs on top of the new bank", async () => {
      bankWholeGallons(3);
      const ctx = dialContext("fs4");
      await appear(ctx, SETTINGS);

      await action.onDialRotate(rotateEvent(ctx, SETTINGS, 1) as never);
      await vi.advanceTimersByTimeAsync(150);
      await action.onDialRotate(rotateEvent(ctx, SETTINGS, 1) as never);

      // Held behind the running check: nothing new went out.
      expect(sent()).toHaveLength(1);

      await vi.advanceTimersByTimeAsync(2_000);

      // The first detent lands on 4 gal (12, 13, 14); the second then runs from
      // 15.14 + 1 detent → 16, bumped by 2 L to the learned 2.64 L move = 18 → 5 gal.
      expect(sent()).toEqual([12, 13, 14, 18]);
      expect(sim.values?.bank).toBeCloseTo(5 * GALLON, 5);
      expect(dialValue("fs4")).toBeCloseTo(5 * GALLON, 5);
    });

    it("leaves the dialed value matching the bank, so following it after the grace window changes nothing", async () => {
      bankWholeGallons(3);
      const ctx = dialContext("fs5");
      await appear(ctx, SETTINGS);

      await action.onDialRotate(rotateEvent(ctx, SETTINGS, 1) as never);
      await vi.advanceTimersByTimeAsync(4_000);
      const before = dialValue("fs5");

      sim.set({ units: "metric", bank: 4 * GALLON, level: 0, refuel: false });

      expect(before).toBeCloseTo(4 * GALLON, 5);
      expect(dialValue("fs5")).toBeCloseTo(before, 5);
    });

    it("a dial turned to 0 during a check clears at once, and the check sends nothing more", async () => {
      bankWholeGallons(2);
      const ctx = dialContext("fs6");
      await appear(ctx, SETTINGS);

      // 7.57 - 1 = 6.57 goes out as 7, which banks 2 gal again: the check is now stepping.
      await action.onDialRotate(rotateEvent(ctx, SETTINGS, -1) as never);
      await vi.advanceTimersByTimeAsync(150);
      // A far turn down to 0 clears fueling — which ends the check.
      await action.onDialRotate(rotateEvent(ctx, SETTINGS, -10) as never);
      await vi.advanceTimersByTimeAsync(3_000);

      expect(sent()).toEqual([7]);
      expect(sim.cancel).toHaveBeenCalledOnce();
      expect(sim.cancel.mock.invocationCallOrder[0]).toBeGreaterThan(sim.setAmount.mock.invocationCallOrder[0]!);
      expect(sim.values?.bank).toBeCloseTo(2 * GALLON, 5);
      expect(dialValue("fs6")).toBe(0);
    });

    it("keeps the dialed fraction when each request lands on its own (a whole-liter car)", async () => {
      sim.drive({ capacity: 110 });
      bankWholeLiters({ units: "metric", bank: 0, level: 0, refuel: false });
      const settings = { stepSize: 1, unitMode: "gallons", dialMode: "add-amount" };
      const ctx = dialContext("fs8");
      await appear(ctx, settings);

      for (let detent = 0; detent < 3; detent++) {
        await action.onDialRotate(rotateEvent(ctx, settings, 1) as never);
        await vi.advanceTimersByTimeAsync(500);
      }

      // Each rounded send (4, 8, 11 L) lands, so the dial is never re-based on
      // the bank: three 1 gal detents still dial 3 gal, not 3 × 4 L.
      expect(sent()).toEqual([4, 8, 11]);
      expect(dialValue("fs8")).toBeCloseTo(3 * GALLON, 5);
    });

    it("a 0.5 L step on a whole-liter car moves 1 L every second detent and learns nothing", async () => {
      sim.drive(PORSCHE);
      bankWholeLiters({ units: "metric", bank: 10, level: 0, refuel: false });
      const settings = { stepSize: 0.5, unitMode: "liters", dialMode: "add-amount" };
      const ctx = dialContext("fs9");
      await appear(ctx, settings);

      for (let detent = 0; detent < 4; detent++) {
        await action.onDialRotate(rotateEvent(ctx, settings, 1) as never);
        await vi.advanceTimersByTimeAsync(500);
      }

      // 10.5 → 11 (lands); 11.0 rounds to the bank → one unchecked send that
      // changes nothing; 11.5 → 12 (lands); 12.0 → unchecked again. Never a
      // fractional request the sim would truncate and the check misread.
      expect(sent()).toEqual([11, 11, 12, 12]);
      expect(sim.values?.bank).toBe(12);
      expect(dialValue("fs9")).toBe(12);
      expect(stepperOf(action).minimumMoveFor(PORSCHE.id, "add")).toBe(0);
    });

    it("a fractional detent does not teach a minimum that inflates a later key press", async () => {
      sim.drive(PORSCHE);
      bankWholeLiters({ units: "metric", bank: 10, level: 0, refuel: false });
      const settings = { stepSize: 0.5, unitMode: "liters", dialMode: "add-amount" };
      const ctx = dialContext("fs10");
      await appear(ctx, settings);

      // Before #1314's rounding fix this detent sent 10.5 (banked 10), escalated
      // to 11.5 and learned a 1.5 L move, so the key below sent 13 from 11.
      await action.onDialRotate(rotateEvent(ctx, settings, 1) as never);
      await vi.advanceTimersByTimeAsync(500);
      sim.setAmount.mockClear();

      const key = {
        id: "key-1",
        isKey: () => true,
        isDial: () => false,
        setTitle: vi.fn().mockResolvedValue(undefined),
        setImage: vi.fn().mockResolvedValue(undefined),
        setSettings: vi.fn().mockResolvedValue(undefined),
      };
      await action.onKeyDown({
        action: key,
        payload: { settings: { mode: "add-fuel", amount: 1, unit: "l" } },
      } as never);
      await action.onKeyUp({ action: key, payload: { settings: {} } } as never);
      await vi.advanceTimersByTimeAsync(500);

      expect(sent()).toEqual([12]);
      expect(stepperOf(action).minimumMoveFor(PORSCHE.id, "add")).toBe(0);
    });

    it("logs the info line once the step has sent, never for a detent superseded in the queue", async () => {
      bankWholeGallons(3);
      const ctx = dialContext("fs11");
      await appear(ctx, SETTINGS);
      logger.info.mockClear();

      // The first detent's check runs (12, 13, 14). Two more detents arrive while
      // it does: the second queues, the third replaces it in the queue.
      await action.onDialRotate(rotateEvent(ctx, SETTINGS, 1) as never);
      expect(logger.info).not.toHaveBeenCalledWith("Fuel request sent");
      await vi.advanceTimersByTimeAsync(150);
      await action.onDialRotate(rotateEvent(ctx, SETTINGS, 1) as never);
      await vi.advanceTimersByTimeAsync(150);
      await action.onDialRotate(rotateEvent(ctx, SETTINGS, 1) as never);
      await vi.advanceTimersByTimeAsync(3_000);

      // Two steps sent (the first and the newest), so two info lines, not three.
      const sentLines = logger.info.mock.calls.filter(([line]) => line === "Fuel request sent");

      expect(sentLines).toHaveLength(2);
    });

    it("leaves the dial alone when it was switched to Fill To while the check ran", async () => {
      bankWholeGallons(3);
      const settings = { ...SETTINGS, pressAction: "switch-mode" };
      const ctx = dialContext("fs12");
      await appear(ctx, settings);

      await action.onDialRotate(rotateEvent(ctx, settings, 1) as never);
      await vi.advanceTimersByTimeAsync(100);
      // Mid-check: the switch re-seeds the dialed value as the total, 0 + 11.36 → 11.
      await pressDial(ctx, settings);
      expect(dialValue("fs12")).toBe(11);

      await vi.advanceTimersByTimeAsync(2_000);

      // The check still landed (12, 13, 14 → 4 gal), but did not re-base the total.
      expect(sent()).toEqual([12, 13, 14]);
      expect(sim.values?.bank).toBeCloseTo(4 * GALLON, 5);
      expect(dialValue("fs12")).toBe(11);
    });
  });

  describe("Target Amount banks at least the target, whatever the car's fuel step (#1483)", () => {
    /** One US gallon in liters — the MX-5's fuel step. */
    const GALLON = 3.78541;
    /** The lag between a request and the bank showing it (one 60 Hz tick). */
    const TICK_MS = 16;
    /** The MX-5: the fuel step is learned per car. */
    const MX5 = { id: "mx5 mx52016", capacity: 50 };
    /** A car that banks whole litres. */
    const PORSCHE = { id: "porsche992cup", capacity: 110 };
    const gallonGrid = (wholeLiters: number) => Math.round(wholeLiters / GALLON) * GALLON;
    const literGrid = (wholeLiters: number) => wholeLiters;

    /**
     * A car that banks, of the whole litres asked for, the nearest point on its
     * grid, but no more than `capOf` the level, and shows it `car.lagMs` later
     * (one tick by default). While `car.ignoring` is set it banks nothing.
     */
    function bankOnGrid(
      grid: (wholeLiters: number) => number,
      values: FuelValues,
      capOf: (level: number) => number = () => Number.POSITIVE_INFINITY,
      car: { lagMs?: number; ignoring?: boolean } = {},
    ): void {
      sim.set({ units: "metric", refuel: false, ...values });
      sim.setAmount.mockImplementation((litres) => {
        if (!(litres > 0) || car.ignoring) return;

        const bank = Math.min(grid(Math.trunc(litres)), capOf(sim.values?.level ?? 0));

        setTimeout(() => sim.change({ bank }), car.lagMs ?? TICK_MS);
      });
    }

    const sent = () => sim.setAmount.mock.calls.map(([liters]) => liters);
    const bank = () => sim.values?.bank ?? Number.NaN;

    it("a gallon car whose need is 5 L banks 2 gal and finishes at or above the target", async () => {
      sim.drive(MX5);
      bankOnGrid(gallonGrid, { bank: 0, level: 10 });
      const settings = { stepSize: 5, unitMode: "liters", dialMode: "fill-to" };
      const ctx = dialContext("ft1");
      await appear(ctx, settings);
      logger.info.mockClear();

      // Target 10 → 15: the need is 5 L. 5 banks the nearest gallon,
      // 1 gal (3.79 L) — the stop would end at 13.79 L — so 6 goes out and banks 2 gal.
      await action.onDialRotate(rotateEvent(ctx, settings, 1) as never);
      await vi.advanceTimersByTimeAsync(1_000);

      expect(sent()).toEqual([5, 6]);
      expect(bank()).toBeCloseTo(2 * GALLON, 5);
      expect((sim.values?.level ?? 0) + bank()).toBeGreaterThanOrEqual(15);
      // One info line, once the step has sent.
      expect(logger.info.mock.calls.filter(([line]) => line === "Fuel request sent")).toHaveLength(1);
    });

    it("a whole-liter car sends the need rounded up once, with no stepping", async () => {
      sim.drive(PORSCHE);
      bankOnGrid(literGrid, { bank: 0, level: 44.3 });
      const settings = { stepSize: 20.7, unitMode: "liters", dialMode: "fill-to" };
      const ctx = dialContext("ft2");
      await appear(ctx, settings);

      // Seed 44 → 64.7 → snaps to 65: need 20.7 → 21.
      await action.onDialRotate(rotateEvent(ctx, settings, 1) as never);
      await vi.advanceTimersByTimeAsync(3_000);

      expect(sent()).toEqual([21]);
      expect(bank()).toBe(21);
    });

    it("an arming press on a gallon car banks at least the need too", async () => {
      sim.drive(MX5);
      bankOnGrid(gallonGrid, { bank: 0, level: 45 });
      const settings = { pressAction: "fill-to-max", dialMode: "fill-to" };
      const ctx = dialContext("ft3");
      await appear(ctx, settings);

      // Toggle Full: target the 50 L tank, a 5 L need → 5 banks 1 gal, 6 banks 2.
      await pressDial(ctx, settings);
      await vi.advanceTimersByTimeAsync(1_000);

      expect(sent()).toEqual([5, 6]);
      expect(bank()).toBeCloseTo(2 * GALLON, 5);
    });

    it("rotating one detent at a time on a gallon car moves the bank only when the target crosses a gallon", async () => {
      sim.drive(MX5);
      bankOnGrid(gallonGrid, { bank: 0, level: 0 });
      const settings = { stepSize: 1, unitMode: "liters", dialMode: "fill-to" };
      const ctx = dialContext("ft4");
      await appear(ctx, settings);
      const banks: number[] = [];

      for (let target = 1; target <= 9; target++) {
        await action.onDialRotate(rotateEvent(ctx, settings, 1) as never);
        await vi.advanceTimersByTimeAsync(1_000);
        banks.push(Number(bank().toFixed(2)));
        // Never a stop that finishes under the target.
        expect(bank()).toBeGreaterThanOrEqual(target);
      }

      // The first detent teaches the gallon (1 banks 0 gal, 2 banks 1 gal); after
      // that the bank changes only at 4 L and 8 L, where the target passes a gallon.
      expect(banks).toEqual([3.79, 3.79, 3.79, 7.57, 7.57, 7.57, 7.57, 11.36, 11.36]);
      expect(stepperOf(action).fuelStepFor(MX5.id)).toBeCloseTo(GALLON, 5);
    });

    describe("the continuous monitor on a gallon car", () => {
      /**
       * Target 35 L with 30 L in the tank and fueling on: the 5 L need banks
       * 2 gal through 5 and 6, which teaches the car's gallon step.
       */
      async function armFiveLiterNeed(id: string) {
        sim.drive(MX5);
        vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", true);
        bankOnGrid(gallonGrid, { bank: 0, level: 30, refuel: true });
        const settings = { stepSize: 5, unitMode: "liters", dialMode: "fill-to" };
        const ctx = dialContext(id);
        await appear(ctx, settings);
        await action.onDialRotate(rotateEvent(ctx, settings, 1) as never);
        await vi.advanceTimersByTimeAsync(1_000);
        expect(sent()).toEqual([5, 6]);
        expect(stepperOf(action).fuelStepFor(MX5.id)).toBeCloseTo(GALLON, 5);
        sim.setAmount.mockClear();

        const tick = async (changes: FuelValues) => {
          sim.change(changes);
          await vi.advanceTimersByTimeAsync(50);
        };

        return { tick };
      }

      it("re-sends only when the bank falls short of the need, not on every whole liter", async () => {
        const { tick } = await armFiveLiterNeed("ftm1");
        logger.info.mockClear();

        // Burn 30 → 26 L: the need grows 5 → 9 L, crossing four whole liters.
        for (let fuel = 30; fuel >= 26; fuel -= 0.25) {
          await tick({ level: fuel });
          // The stop always reaches the target.
          expect(fuel + bank()).toBeGreaterThanOrEqual(35 - 0.01);
        }

        // 2 gal covers needs of 6 and 7 L; at 8 L it falls short and one request
        // banks 3 gal (round(11.36) = 11, at once — the step is known), which
        // covers 9 L. Before #1483 this burn sent 6, 7, 8 and 9.
        expect(sent()).toEqual([11]);
        expect(bank()).toBeCloseTo(3 * GALLON, 5);
        // The monitor's re-send logs at debug only, as it did before #1483.
        expect(logger.info).not.toHaveBeenCalledWith("Fuel request sent");
      });

      it("pauses during a pit stop, then lowers a bank a whole step above the need once", async () => {
        const { tick } = await armFiveLiterNeed("ftm2");

        // The stop pumps fuel in: the need falls with every tick, but the
        // monitor holds fire (#831).
        for (const fuel of [31, 32, 33]) {
          await tick({ level: fuel, isServicing: true });
        }

        expect(sent()).toEqual([]);
        expect(sim.cancel).not.toHaveBeenCalled();

        // The driver leaves early at 33 L: the need is 2 L and 2 gal is a whole
        // gallon above it, so one request (4 → 1 gal) lowers the bank.
        await tick({ isServicing: false });

        expect(sent()).toEqual([4]);
        expect(bank()).toBeCloseTo(GALLON, 5);
        expect(33 + bank()).toBeGreaterThanOrEqual(35);

        // The same need again sends nothing more.
        await tick({});
        await tick({});
        expect(sent()).toEqual([4]);
      });

      it("re-sends at once when a lowering request shows below the floor after its check ended", async () => {
        sim.drive(MX5);
        vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", true);
        // 2 gal banked, target seeded at 30 + 7.57 → 38 L, step unknown, in the stall.
        const car: { lagMs?: number } = {};
        bankOnGrid(gallonGrid, { bank: 2 * GALLON, level: 30, refuel: true, isServicing: true }, undefined, car);
        await appear(dialContext("ftm4"), { stepSize: 1, unitMode: "liters", dialMode: "fill-to" });
        const tick = async (changes: FuelValues) => {
          sim.change(changes);
          await vi.advanceTimersByTimeAsync(50);
        };

        await tick({ level: 33 });

        // Leaving the stall at 33 L: the need is 5 L, 7.57 is a liter or more above
        // it, so 5 goes out — and banks 1 gal (3.79 L, below the need), but shows
        // only after the check's watch. The check sees 7.57 (the floor covered)
        // until then and ends.
        car.lagMs = FUEL_STEP_WATCH_MS + 50;
        await tick({ isServicing: false });
        car.lagMs = undefined;

        expect(sent()).toEqual([5]);

        // Within a second the late 1 gal has shown, the monitor saw the bank short
        // of the floor on a tick — the need's key unchanged — and re-sent: 5
        // banks 1 gal again, 6 banks 2 gal.
        for (let i = 0; i < 20; i++) await tick({});

        expect(sent()).toEqual([5, 5, 6]);
        expect(bank()).toBeGreaterThanOrEqual(5);
        expect(33 + bank()).toBeGreaterThanOrEqual(38);

        // A covered bank sends nothing, tick after tick.
        for (let i = 0; i < 20; i++) await tick({});

        expect(sent()).toEqual([5, 5, 6]);
      });

      it("before the step is known, probes a bank a liter above the need, then learns the gallon and stops", async () => {
        sim.drive(MX5);
        vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", true);
        // 2 gal already banked in the sim, fueling on, the car in its stall: the
        // target seeds at 30 + 7.57 → 38 L, and nothing has taught the step.
        bankOnGrid(gallonGrid, {
          bank: 2 * GALLON,
          level: 30,
          refuel: true,
          isServicing: true,
        });
        const settings = { stepSize: 1, unitMode: "liters", dialMode: "fill-to" };
        await appear(dialContext("ftm3"), settings);
        const tick = async (changes: FuelValues) => {
          sim.change(changes);
          await vi.advanceTimersByTimeAsync(400);
        };

        // The stop pumps to 32.5 L; the monitor holds fire.
        for (const fuel of [31, 32, 32.5]) {
          await tick({ level: fuel });
        }

        expect(sent()).toEqual([]);

        // Leaving: the need is 5.5 → 6 L, and 7.57 is a liter or more above it.
        // With no step known a liter stands in, so 6 is re-sent — it banks the
        // same 2 gal, a probe that changes nothing.
        await tick({ isServicing: false });
        expect(sent()).toEqual([6]);
        expect(stepperOf(action).fuelStepFor(MX5.id)).toBeUndefined();

        // Burn 32.5 → 25 L: the need grows to 13 L. At 8 L the bank falls short:
        // 8 and 9 round back to 2 gal, 10 lands on 3 gal and teaches the gallon.
        // From then on the bank moves only when the need passes it (at 12 L,
        // round(15.14) = 15 → 4 gal), not on every whole liter.
        for (let fuel = 32.25; fuel >= 25; fuel -= 0.25) {
          await tick({ level: fuel });
        }

        expect(sent()).toEqual([6, 8, 9, 10, 15]);
        expect(stepperOf(action).fuelStepFor(MX5.id)).toBeCloseTo(GALLON, 5);
        expect(bank()).toBeCloseTo(4 * GALLON, 5);
        expect(25 + bank()).toBeGreaterThanOrEqual(38);
      });
    });

    it("in gallon display units the floor is whole gallons and every stop reaches the target", async () => {
      sim.drive(MX5);
      bankOnGrid(gallonGrid, { bank: 0, level: 10 });
      const settings = { stepSize: 1, unitMode: "gallons", dialMode: "fill-to" };
      const ctx = dialContext("ft5");
      await appear(ctx, settings);
      const banks: number[] = [];

      // The target seeds at 10 L → 3 gal, then steps 4, 5, 6 gal. Each need is
      // rounded up to whole gallons (2, 3, 4 gal); 8, 12 and 16 L bank them.
      for (let targetGal = 4; targetGal <= 6; targetGal++) {
        await action.onDialRotate(rotateEvent(ctx, settings, 1) as never);
        await vi.advanceTimersByTimeAsync(1_000);
        banks.push(Number((bank() / GALLON).toFixed(3)));
        expect(10 + bank()).toBeGreaterThanOrEqual(targetGal * GALLON);
      }

      expect(sent()).toEqual([8, 12, 16]);
      expect(banks).toEqual([2, 3, 4]);
    });

    describe("a floor the car cannot reach", () => {
      it("is capped at the space left, so Fill to Max on a near-empty tank lands on one send", async () => {
        // A whole-liter car with a 40.1 L tank that banks no more than the tank.
        sim.drive({ ...PORSCHE, capacity: 40.1 });
        bankOnGrid(literGrid, { bank: 0, level: 0.05 }, () => 40.1);
        const settings = { pressAction: "fill-to-max", dialMode: "fill-to" };
        const ctx = dialContext("fu1");
        await appear(ctx, settings);

        // The add is ceil(40.1 − 0.05) = 41, more than the tank holds; the floor is
        // the 40.05 L of space left, which 41 banks (capped at 40.1) at once.
        await pressDial(ctx, settings);
        await vi.advanceTimersByTimeAsync(3_000);

        expect(sent()).toEqual([41]);
        expect(bank()).toBe(40.1);
      });

      it("retries a bank it cannot raise once per whole unit of need, never tick after tick", async () => {
        sim.drive(PORSCHE);
        vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", true);
        // A car whose bank the sim holds at 20 L, whatever is asked.
        bankOnGrid(literGrid, { bank: 20, level: 50, refuel: true }, () => 20);
        const settings = { stepSize: 10, unitMode: "liters", dialMode: "fill-to" };
        const ctx = dialContext("fu2");
        await appear(ctx, settings);

        // Target 70 → 80: a 30 L floor the bank can never reach. One checked burst.
        await action.onDialRotate(rotateEvent(ctx, settings, 1) as never);
        await vi.advanceTimersByTimeAsync(4_000);

        expect(sent()).toEqual([30, 31, 32, 33, 34, 35, 36, 37, 38]);
        sim.setAmount.mockClear();
        const tick = async (fuel: number) => {
          sim.change({ level: fuel });
          await vi.advanceTimersByTimeAsync(400);
        };

        // The same need, tick after tick: the bank is short, but it is the one
        // the burst could not raise, so nothing is sent.
        for (let i = 0; i < 5; i++) await tick(50);

        expect(sent()).toEqual([]);

        // The need crosses a whole liter (31 L): one retry.
        await tick(49.5);
        await vi.advanceTimersByTimeAsync(4_000);

        expect(sent()).toEqual([31, 32, 33, 34, 35, 36, 37, 38, 39]);
        sim.setAmount.mockClear();

        // Then nothing again within that liter.
        for (const fuel of [49.4, 49.2, 49]) await tick(fuel);

        expect(sent()).toEqual([]);

        // A rotation is a new request: it sends at once (target 90, need 41).
        await action.onDialRotate(rotateEvent(ctx, settings, 1) as never);
        await vi.advanceTimersByTimeAsync(100);

        expect(sent()[0]).toBe(41);
      });

      it("retries a bank stuck while commands were ignored at the next key change, and it lands", async () => {
        sim.drive(PORSCHE);
        vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", true);
        // Out of the car, say: every command is ignored for now.
        const car = { ignoring: true };
        bankOnGrid(literGrid, { bank: 0, level: 50, refuel: true }, undefined, car);
        const settings = { stepSize: 10, unitMode: "liters", dialMode: "fill-to" };
        const ctx = dialContext("fu4");
        await appear(ctx, settings);

        // Target 50 → 60: a 10 L need, but nothing banks. The burst ends unmoved.
        await action.onDialRotate(rotateEvent(ctx, settings, 1) as never);
        await vi.advanceTimersByTimeAsync(4_000);
        expect(sent()).toHaveLength(9);
        expect(bank()).toBe(0);
        sim.setAmount.mockClear();

        // Commands work again. Within the same need the stuck bank is still left
        // alone (no burst per tick)…
        car.ignoring = false;

        for (let i = 0; i < 3; i++) {
          await vi.advanceTimersByTimeAsync(400);
        }

        expect(sent()).toEqual([]);

        // …and the next whole liter of need retries it: 11 lands.
        sim.change({ level: 49.5 });
        await vi.advanceTimersByTimeAsync(400);

        expect(sent()).toEqual([11]);
        expect(bank()).toBe(11);
      });

      it("caps the floor at the space left when the sim caps the request there, so no step ends unmoved", async () => {
        // A whole-liter car with a 40 L tank, whose request the sim caps at the
        // space left in the tank when the command arrives.
        sim.drive({ ...PORSCHE, capacity: 40 });
        vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", true);
        bankOnGrid(literGrid, { bank: 0, level: 30.4, refuel: true }, (level) => 40 - level);
        const settings = { pressAction: "fill-to-max", dialMode: "fill-to", unitMode: "liters", stepSize: 1 };
        const ctx = dialContext("fu5");
        await appear(ctx, settings);

        // Fill to Max after a burn: the add is ceil(9.6) = 10 with 9.6 L of room.
        // The floor is the 9.6 L of room, which 10 banks (capped) on its first send.
        await pressDial(ctx, settings);
        await vi.advanceTimersByTimeAsync(1_000);

        expect(sent()).toEqual([10]);
        expect(bank()).toBeCloseTo(9.6, 5);
        expect(logger.info).not.toHaveBeenCalledWith(expect.stringContaining("did not reach"));

        const tick = async (fuel: number) => {
          sim.change({ level: fuel });
          await vi.advanceTimersByTimeAsync(400);
        };

        // Burning within the same need sends nothing, though the room grows.
        for (const fuel of [30.35, 30.3, 30.2]) await tick(fuel);

        expect(sent()).toEqual([10]);

        // The need crosses a whole liter (10.1 → 11): the room is now 10.1 L, and
        // one send banks it.
        await tick(29.9);

        expect(sent()).toEqual([10, 11]);
        expect(bank()).toBeCloseTo(10.1, 5);
        expect(logger.info).not.toHaveBeenCalledWith(expect.stringContaining("did not reach"));
      });

      it("still lowers the capped bank once the need falls a step below it", async () => {
        sim.drive(PORSCHE);
        vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", true);
        bankOnGrid(literGrid, { bank: 20, level: 50, refuel: true }, () => 20);
        const settings = { stepSize: 10, unitMode: "liters", dialMode: "fill-to" };
        const ctx = dialContext("fu3");
        await appear(ctx, settings);

        // Target 80: a 30 L floor the 20 L cap can never reach.
        await action.onDialRotate(rotateEvent(ctx, settings, 1) as never);
        await vi.advanceTimersByTimeAsync(4_000);
        sim.setAmount.mockClear();

        // A stop cut short leaves 75 L in the tank: the need is 5 L, and the
        // capped 20 L bank is now far above it, so the monitor lowers it.
        sim.change({ level: 75 });
        await vi.advanceTimersByTimeAsync(400);

        expect(sent()).toEqual([5]);
        expect(bank()).toBe(5);
      });
    });

    it("a Mode switch from Add Amount re-checks a bank short of the new need, even on the same whole-unit key", async () => {
      // 30 L in the tank, fueling on, a gallon car with nothing requested yet.
      bankOnGrid(gallonGrid, { bank: 0, level: 30, refuel: true });
      const addSettings = { dialMode: "add-amount", stepSize: 8, unitMode: "liters" };
      const ctx = dialContext("ms1");
      await appear(ctx, addSettings);

      // Add Amount 8 L banks 2 gal (7.57 L) and records the whole-unit key 8.
      await action.onDialRotate(rotateEvent(ctx, addSettings, 1) as never);
      await vi.advanceTimersByTimeAsync(1_000);

      expect(bank()).toBeCloseTo(2 * GALLON, 2);

      // The PI switches to Target Amount: the target re-seeds to round(30 + 7.57)
      // = 38 L, so the need is 8 L — the same key 8 — and the 7.57 L bank is short.
      const targetSettings = { ...addSettings, dialMode: "fill-to" };
      sim.setAmount.mockClear();
      await action.onDidReceiveSettings(basicEvent(ctx, targetSettings) as never);

      await vi.advanceTimersByTimeAsync(2_000);

      expect(sent()[0]).toBe(8);
      expect(bank()).toBeGreaterThanOrEqual(8);
    });
  });

  describe("dial gesture writes (#1929)", () => {
    // Switch Mode writes `dial.mode` through the writer the action binds to the
    // input event, onto the context's newest settings record, never over the
    // input's payload. Every case runs on the REAL record (the fake base).
    type DialEvent = {
      action: ReturnType<typeof dialContext>;
      payload: { settings: Record<string, unknown> };
      isSuperseded?: () => boolean;
    };

    const stored = {
      unit: "l",
      mode: "toggle-fuel-fill",
      dial: { mode: "add-amount", pressAction: "switch-mode", stepSize: 1 },
    };
    const switched = (settings: typeof stored, mode = "fill-to") => ({
      ...settings,
      dial: { ...settings.dial, mode },
    });

    function event(ctx: ReturnType<typeof dialContext>, settings: Record<string, unknown>, superseded = () => false) {
      return { action: ctx, payload: { settings }, isSuperseded: superseded } satisfies DialEvent;
    }

    function surfaceMode(id: string): string | undefined {
      const contexts = action["dialSurface"]["contextsState"] as ReadonlyMap<
        string,
        { settings: { dial: { mode: string } } }
      >;

      return contexts.get(id)?.settings.dial.mode;
    }

    function recordOf(id: string) {
      return action["getContextSettings"](id);
    }

    describe.each(["immediate", "deferred"] as const)("over a host whose write resolves %s", (host) => {
      // The deferred host resolves each write only when the test releases it,
      // as the Mirabox and Ulanzi websocket does: a Property Inspector change
      // can arrive while the plugin's write is still in flight.
      let held: Array<() => void> = [];

      function hostContext(id: string) {
        const ctx = dialContext(id);
        held = [];

        if (host === "deferred") {
          ctx.setSettings.mockImplementation(() => new Promise<void>((resolve) => held.push(resolve)));
        }

        return ctx;
      }

      /** Lets `work` run, releasing every write it holds, until it settles. */
      async function settle<T>(work: Promise<T>): Promise<T> {
        let done = false;
        const tracked = work.finally(() => {
          done = true;
        });

        for (let turn = 0; turn < 200 && !done; turn++) {
          for (const release of held.splice(0)) release();

          await Promise.resolve();
        }

        return tracked;
      }

      async function flush(): Promise<void> {
        for (let turn = 0; turn < 20; turn++) await Promise.resolve();
      }

      async function press(ctx: ReturnType<typeof dialContext>, settings: Record<string, unknown>) {
        await action.onDialDown(event(ctx, settings) as never);

        return action.onDialUp(event(ctx, settings) as never);
      }

      it("applies a superseded gesture's patch onto the newer settings", async () => {
        const ctx = hostContext("w-superseded");
        let piArrived = false;
        const superseded = () => piArrived;
        await action.onWillAppear(event(ctx, stored, superseded) as never);
        await action.onDialDown(event(ctx, stored, superseded) as never);

        // The PI's change arrives while the release is handled, queued behind it.
        piArrived = true;
        await settle(action.onDialUp(event(ctx, stored, superseded) as never));

        // Not written over the older settings: parked for the newer ones.
        expect(ctx.setSettings).not.toHaveBeenCalled();

        const pi = { ...stored, unit: "gal", dial: { ...stored.dial, stepSize: 5 } };
        await settle(action.onDidReceiveSettings(event(ctx, pi) as never));

        expect(ctx.setSettings.mock.calls).toEqual([[switched(pi)]]);
        expect(recordOf("w-superseded")).toEqual(switched(pi));
      });

      it("leaves the surface on the record's Mode after a superseded gesture's settings event", async () => {
        const ctx = hostContext("w-superseded-ctx");
        let piArrived = false;
        const superseded = () => piArrived;
        await action.onWillAppear(event(ctx, stored, superseded) as never);
        await action.onDialDown(event(ctx, stored, superseded) as never);
        piArrived = true;
        await settle(action.onDialUp(event(ctx, stored, superseded) as never));
        const pi = { ...stored, dial: { ...stored.dial, stepSize: 5 } };
        await settle(action.onDidReceiveSettings(event(ctx, pi) as never));

        expect(surfaceMode("w-superseded-ctx")).toBe("fill-to");
      });

      it("a two-valued key is unaffected: a PI that picks the gesture's own Mode first ends on it", async () => {
        const ctx = hostContext("w-same");
        let piArrived = false;
        const superseded = () => piArrived;
        await action.onWillAppear(event(ctx, stored, superseded) as never);
        await action.onDialDown(event(ctx, stored, superseded) as never);

        // The PI's change arrives while the release is handled, so the
        // gesture's write parks behind it.
        piArrived = true;
        await settle(action.onDialUp(event(ctx, stored, superseded) as never));
        const pi = { ...stored, dial: { ...stored.dial, mode: "fill-to", stepSize: 5 } };
        await settle(action.onDidReceiveSettings(event(ctx, pi) as never));

        // The parked write yields: the host keeps the object the PI stored.
        expect(ctx.setSettings).not.toHaveBeenCalled();
        expect(recordOf("w-same")).toEqual(pi);
        expect(surfaceMode("w-same")).toBe("fill-to");
      });

      it("keeps both the gesture and a PI change made after the write", async () => {
        const ctx = hostContext("w-pi-after");
        await action.onWillAppear(event(ctx, stored) as never);

        const up = press(ctx, stored);
        await flush();

        // The write is sent at once (and, on the deferred host, still in flight).
        expect(ctx.setSettings.mock.calls).toEqual([[switched(stored)]]);

        // The PI, refreshed by that write, changes the step size. The context's
        // events run one at a time, so its settings event lands after the gesture.
        await settle(up);
        const pi = { ...switched(stored), dial: { ...switched(stored).dial, stepSize: 5 } };
        await settle(action.onDidReceiveSettings(event(ctx, pi) as never));

        expect(ctx.setSettings).toHaveBeenCalledTimes(1);
        expect(recordOf("w-pi-after")).toEqual(pi);
        expect(surfaceMode("w-pi-after")).toBe("fill-to");

        // The next press flips from the PI's object and keeps its change.
        await settle(press(ctx, pi));

        expect(ctx.setSettings.mock.calls.at(-1)).toEqual([switched(pi, "add-amount")]);
      });

      it("writes the patch onto the full record when the input's payload is {}", async () => {
        const ctx = hostContext("w-empty");
        await action.onWillAppear(event(ctx, stored) as never);

        await settle(press(ctx, {}));

        expect(ctx.setSettings.mock.calls).toEqual([[switched(stored)]]);
        expect(recordOf("w-empty")).toEqual(switched(stored));
        expect(logger.warn).not.toHaveBeenCalled();
      });

      it("a second press while the first write is in flight flips back (#957)", async () => {
        const ctx = hostContext("w-double");
        await action.onWillAppear(event(ctx, stored) as never);

        // The first write is in flight (on the deferred host) when the second press lands.
        const first = press(ctx, stored);
        await flush();
        const second = press(ctx, stored);
        await settle(Promise.all([first, second]));

        expect(ctx.setSettings.mock.calls.map(([written]) => written.dial.mode)).toEqual(["fill-to", "add-amount"]);
        expect(recordOf("w-double")).toEqual(stored);
      });

      it("the deprecation badge reads the written Mode at once", async () => {
        // The badge decision BaseAction.showsDeprecation makes (#1813), with
        // badges on: the rules matched over the context's newest record.
        const rule = {
          id: "test-fuel-dial-target",
          actionUuids: [FUEL_SERVICE_UUID],
          deprecatedIn: "3.12.0",
          setting: { surface: "dial", paths: ["dial.mode"], unsetValue: "add-amount", values: ["fill-to"] },
          replacement: { actionUuid: "com.iracedeck.sd.core.test", actionName: "Test" },
        } as const;
        const showsDeprecation = (id: string) => matchDeprecations([rule], "dial", recordOf(id)).length > 0;
        const ctx = hostContext("w-badge");
        await action.onWillAppear(event(ctx, stored) as never);

        expect(showsDeprecation("w-badge")).toBe(false);

        const up = press(ctx, stored);
        await flush();

        // Decided on the record, which took the write before it was awaited.
        expect(showsDeprecation("w-badge")).toBe(true);

        await settle(up);

        expect(showsDeprecation("w-badge")).toBe(true);
      });
    });

    it("keeps a gesture and a PI change made while the appear awaits, through the real event order", async () => {
      // End to end, modeled on camera-controls' #1761 test: the events run
      // through the REAL ContextEventOrder, built as an adapter builds them, and
      // the host holds the appear's addedWithVersion stamp write in flight.
      deck.stop();
      deck = await NeutralDeck.start({ commander: sim.commander, version: "3.12.0" });
      sim.connect(deck);

      const orderLogger = { ...silentLogger, debug: vi.fn(), warn: vi.fn() };
      const order = new ContextEventOrder(orderLogger);
      const ctx = dialContext("w-order");
      let hostSettings: Record<string, unknown> | undefined;
      let releaseStamp = (): void => {};
      const stampHeld = new Promise<void>((resolve) => {
        releaseStamp = resolve;
      });
      ctx.setSettings.mockImplementation(async (next: Record<string, unknown>) => {
        hostSettings = next;

        if (ctx.setSettings.mock.calls.length === 1) await stampHeld;
      });

      const deliver = (
        kind: "willAppear" | "didReceiveSettings" | "dialDown" | "dialUp",
        settings: Record<string, unknown>,
      ) =>
        order.enqueue(ctx.id, kind, (arrival) => {
          const ev = { action: ctx, payload: { settings }, ...arrivalEventFields(arrival) } as never;

          switch (kind) {
            case "willAppear":
              return action.onWillAppear(ev);
            case "didReceiveSettings":
              return action.onDidReceiveSettings(ev);
            case "dialDown":
              return action.onDialDown(ev);
            case "dialUp":
              return action.onDialUp(ev);
          }
        });

      // The dial appears and is held at its stamp write.
      const appeared = deliver("willAppear", stored);

      expect(ctx.setSettings.mock.calls).toEqual([[{ ...stored, addedWithVersion: "3.12.0" }]]);

      // The user presses Switch Mode, then changes the step size in the PI
      // (its whole form, without the stamp); all three queue behind the appear.
      const down = deliver("dialDown", stored);
      const up = deliver("dialUp", stored);
      const pi = { ...stored, dial: { ...stored.dial, stepSize: 5 } };
      hostSettings = pi;
      const received = deliver("didReceiveSettings", pi);

      releaseStamp();
      await Promise.all([appeared, down, up, received]);

      expect(orderLogger.warn).not.toHaveBeenCalled();

      // The release ran on older settings than the PI's: its patch parked and
      // re-ran on the PI's object, and the held stamp was re-added.
      const final = { ...switched(pi), addedWithVersion: "3.12.0" };

      expect(hostSettings).toEqual(final);
      expect(recordOf("w-order")).toEqual(final);
      expect(
        ctx.setSettings.mock.calls
          .slice(1)
          .filter(([written]) => (written.dial as { stepSize: number }).stepSize !== 5),
      ).toEqual([]);
    });
  });
});
