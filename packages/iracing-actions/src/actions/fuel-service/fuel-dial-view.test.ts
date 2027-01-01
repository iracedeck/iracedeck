/**
 * What a Fuel Service dial shows and what its values come to (#714): the pure
 * half of the dial. What it asks the sim for is `fuel-dial-surface.test.ts`'s,
 * and that its images are the recorded ones is `fuel-dial.replay.test.ts`'s.
 */
import { all } from "@iracedeck/sim-contract";
import { simState } from "@iracedeck/sim-contract/testing";
import { describe, expect, it, vi } from "vitest";

import {
  buildTriggerDescription,
  clampTargetLtr,
  computeAddLtr,
  computeTotalLtr,
  type FuelDialShown,
  fuelDialView,
  type FuelReading,
  type HoldPreviewInputs,
  isAtMaxRequest,
  readFuel,
  resolveAutofuelAddLtr,
  resolveDialDisplayMode,
  resolveFuelFillState,
  resolveHoldPreview,
  roundToWholeDisplayLtr,
} from "./fuel-dial-view.js";
import { DialSettings, FuelServiceSettings, resolveUnitSystem } from "./fuel-service-settings.js";

/** What a dial knows while the sim tells nothing. */
const UNKNOWN: FuelReading = {
  levelLtr: 0,
  capacityLtr: undefined,
  bankLtr: undefined,
  refuelRequested: null,
  autofuelOn: null,
  autofuelAvailable: null,
  isServicing: false,
  carId: null,
  units: "metric",
};

describe("resolveUnitSystem", () => {
  it("forces metric for liters", () => {
    expect(resolveUnitSystem("l", "imperial")).toBe("metric");
  });

  it("forces english for gallons", () => {
    expect(resolveUnitSystem("g", "metric")).toBe("imperial");
  });

  it("follows the sim in auto mode", () => {
    expect(resolveUnitSystem("auto", "imperial")).toBe("imperial");
    expect(resolveUnitSystem("auto", "metric")).toBe("metric");
  });

  it("treats keypad-only kg like auto (no dial representation)", () => {
    expect(resolveUnitSystem("k", "imperial")).toBe("imperial");
    expect(resolveUnitSystem("k", "metric")).toBe("metric");
  });
});

describe("clampTargetLtr", () => {
  it("clamps to [0, max]", () => {
    expect(clampTargetLtr(50, 100)).toBe(50);
    expect(clampTargetLtr(150, 100)).toBe(100);
    expect(clampTargetLtr(-5, 100)).toBe(0);
  });

  it("only enforces lower bound when max unknown", () => {
    expect(clampTargetLtr(150, undefined)).toBe(150);
    expect(clampTargetLtr(-5, undefined)).toBe(0);
  });
});

describe("roundToWholeDisplayLtr", () => {
  it("snaps liters to a whole liter in metric", () => {
    expect(roundToWholeDisplayLtr(64.7, "metric")).toBe(65);
    expect(roundToWholeDisplayLtr(64.2, "metric")).toBe(64);
  });

  it("snaps to a whole gallon in english (rounds in display units)", () => {
    // 100L ≈ 26.42 gal -> rounds to 26 gal -> 26 * 3.78541 ≈ 98.42 L
    expect(roundToWholeDisplayLtr(100, "imperial")).toBeCloseTo(26 * 3.78541, 4);
  });
});

describe("readFuel", () => {
  it("reads everything the sim tells", () => {
    const state = simState({
      car: { id: "mx5" },
      fuel: { level: 45, capacity: 90 },
      pit: { refuelAmount: 20, refuelRequested: true, autofuelOn: true, autofuelAvailable: false, isServicing: true },
      display: { unitSystem: "imperial" },
    });

    expect(readFuel(state, "auto")).toEqual({
      levelLtr: 45,
      capacityLtr: 90,
      bankLtr: 20,
      refuelRequested: true,
      autofuelOn: true,
      autofuelAvailable: false,
      isServicing: true,
      carId: "mx5",
      units: "imperial",
    });
    expect(readFuel(state, "l").units).toBe("metric");
  });

  it("draws a level it isn't told as an empty tank, and clamps to no capacity it isn't told", () => {
    for (const state of [null, simState({})]) {
      expect(readFuel(state, "auto")).toEqual(UNKNOWN);
    }

    expect(readFuel(simState({ fuel: { level: -3 } }), "auto").levelLtr).toBe(0);
  });
});

describe("computeAddLtr", () => {
  it("add-amount returns the dialed amount as the FIXED add (no auto-change)", () => {
    // current 45, max 90; dialed 20 is the requested add — NOT reduced by current
    expect(computeAddLtr("add-amount", 20, 45, 90, "metric")).toBe(20);
    // current 80, dialed 20 stays 20 even though headroom is only 10 (the sim clamps at the pump)
    expect(computeAddLtr("add-amount", 20, 80, 90, "metric")).toBe(20);
  });

  it("add-amount spans the full tank range [0, capacity], not remaining space", () => {
    // dialed 90 (= full tank) with 45 current is allowed; clamp is capacity, not headroom
    expect(computeAddLtr("add-amount", 90, 45, 90, "metric")).toBe(90);
    // dialed above capacity clamps to capacity
    expect(computeAddLtr("add-amount", 120, 45, 90, "metric")).toBe(90);
  });

  it("add-amount only enforces lower bound when capacity unknown", () => {
    expect(computeAddLtr("add-amount", 120, 45, undefined, "metric")).toBe(120);
    expect(computeAddLtr("add-amount", -5, 45, undefined, "metric")).toBe(0);
  });

  it("add-amount sends the dialed add verbatim (no fill-to round-up touches it)", () => {
    // The fill-to round-up must never touch add-amount mode.
    expect(computeAddLtr("add-amount", 48, 42, 100, "metric")).toBe(48);
    expect(computeAddLtr("add-amount", 20, 45, 90, "metric")).toBe(20);
  });

  it("fill-to returns target minus current, rounded UP to a whole display unit (no buffer)", () => {
    // target 90, current 43.9 -> need 46.1 -> ceil 47 (issue #681)
    expect(computeAddLtr("fill-to", 90, 43.9, 110, "metric")).toBe(47);
    // target 90, current 44.0 -> need 46.0 -> already whole -> 46 (no +1)
    expect(computeAddLtr("fill-to", 90, 44.0, 110, "metric")).toBe(46);
    // a whole-number gap is not bumped up: target 65, current 45 -> need 20 -> 20
    expect(computeAddLtr("fill-to", 65, 45, 90, "metric")).toBe(20);
  });

  it("fill-to rounds the add UP so current + add never finishes under target", () => {
    // target 65, current 45.3 -> rawAdd 19.7 -> rounds up to 20 (no buffer)
    expect(computeAddLtr("fill-to", 65, 45.3, 110, "metric")).toBe(20);
    // current + add = 45.3 + 20 = 65.3 >= 65, so the stop finishes at/above target
    expect(45.3 + computeAddLtr("fill-to", 65, 45.3, 110, "metric")).toBeGreaterThanOrEqual(65);
    // a tiny fractional gap rounds up to a full whole unit
    expect(computeAddLtr("fill-to", 65, 64.1, 110, "metric")).toBe(1); // ceil(0.9)=1
  });

  it("fill-to rounds the add UP in display units (english/gallons)", () => {
    // gallons: rawAdd in liters is rounded up to a whole gallon.
    // target 100L, current 90L -> rawAdd 10L ≈ 2.64 gal -> ceil 3 gal -> 3*3.78541 ≈ 11.36 L
    expect(computeAddLtr("fill-to", 100, 90, 200, "imperial")).toBeCloseTo(3 * 3.78541, 4);
  });

  it("fill-to does NOT clamp the add to remaining tank space at the full tank (#681)", () => {
    // target == capacity 90, current 41.9 -> need 48.1 -> ceil 49 (NOT clamped to
    // headroom 48.1/48). The request may exceed the CURRENT remaining space because
    // more fuel burns before the stop; the sim fills only up to capacity anyway.
    expect(computeAddLtr("fill-to", 90, 41.9, 90, "metric")).toBe(49);
    // target 90, current 43.9 -> need 46.1 -> ceil 47 (unclamped).
    expect(computeAddLtr("fill-to", 90, 43.9, 90, "metric")).toBe(47);
    // target 90, current 44.0 -> need 46.0 -> already whole -> 46.
    expect(computeAddLtr("fill-to", 90, 44.0, 90, "metric")).toBe(46);
    // target 90, current 0 -> need 90 -> 90 (add never exceeds capacity since target ≤ capacity).
    expect(computeAddLtr("fill-to", 90, 0, 90, "metric")).toBe(90);
    // a whole-number gap at full tank is not bumped: target 90, current 50 -> 40.
    expect(computeAddLtr("fill-to", 90, 50, 90, "metric")).toBe(40);
  });

  it("fill-to returns 0 when already at/above target (so the 0 → clearFuel path fires)", () => {
    // need ≤ 0 must resolve to exactly 0 so the 0 → clearFuel path still fires.
    expect(computeAddLtr("fill-to", 40, 50, 90, "metric")).toBe(0);
    expect(computeAddLtr("fill-to", 50, 50, 90, "metric")).toBe(0);
  });
});

describe("computeTotalLtr", () => {
  it("sums current and add", () => {
    expect(computeTotalLtr(45, 20, 90)).toBe(65);
  });

  it("caps at capacity", () => {
    expect(computeTotalLtr(80, 30, 90)).toBe(90);
  });

  it("does not cap when capacity unknown", () => {
    expect(computeTotalLtr(80, 30, undefined)).toBe(110);
  });
});

describe("buildTriggerDescription", () => {
  const describeDial = (dial: Partial<DialSettings>) => buildTriggerDescription(DialSettings.parse(dial));

  it("rides the dial-button long-press on push as a hold hint; Tap Display → touch", () => {
    const desc = describeDial({
      mode: "add-amount",
      pressAction: "toggle-fueling",
      longPressAction: "toggle-autofuel-mode",
      pushTurnAction: "none",
      tapAction: "fill-to-max",
      longTouchAction: "none",
    });

    expect(desc.rotate).toBe("Adjust fuel / autofuel margin");
    // The dial-button long press has no dedicated SDK field — it rides on push.
    expect(desc.push).toBe("Toggle fueling (hold: Toggle autofuel)");
    expect(desc.longTouch).toBeUndefined();
    expect(desc.touch).toBe("Toggle full / no fuel");
  });

  it("uses the fill-to rotate label, plain push when no long-press, and omits none slots", () => {
    const desc = describeDial({
      mode: "fill-to",
      pressAction: "fill-to-max",
      longPressAction: "none",
      pushTurnAction: "none",
      tapAction: "none",
      longTouchAction: "none",
    });

    expect(desc.rotate).toBe("Adjust target / autofuel margin");
    expect(desc.push).toBe("Toggle full / no fuel");
    expect(desc.longTouch).toBeUndefined();
    expect(desc.touch).toBeUndefined();
  });

  it("maps the Long Touch slot to longTouch", () => {
    const desc = describeDial({
      mode: "add-amount",
      pressAction: "none",
      longPressAction: "none",
      pushTurnAction: "none",
      tapAction: "none",
      longTouchAction: "toggle-autofuel-mode",
    });

    expect(desc.longTouch).toBe("Toggle autofuel");
    expect(desc.push).toBeUndefined();
  });
});

describe("resolveDialDisplayMode", () => {
  it("is manual when autofuel is not active", () => {
    expect(resolveDialDisplayMode({ ...UNKNOWN, autofuelOn: false })).toBe("manual");
    expect(resolveDialDisplayMode(UNKNOWN)).toBe("manual");
  });

  it("is autofuel when active and enabled (enabled defaults true when absent)", () => {
    expect(resolveDialDisplayMode({ ...UNKNOWN, autofuelOn: true, autofuelAvailable: true })).toBe("autofuel");
    expect(resolveDialDisplayMode({ ...UNKNOWN, autofuelOn: true })).toBe("autofuel");
  });

  it("is autofuel-off when active but disabled for the car/series", () => {
    expect(resolveDialDisplayMode({ ...UNKNOWN, autofuelOn: true, autofuelAvailable: false })).toBe("autofuel-off");
  });
});

describe("resolveFuelFillState", () => {
  it("is on/off from the live fuel-fill checkbox", () => {
    expect(resolveFuelFillState({ ...UNKNOWN, refuelRequested: true })).toBe("on");
    expect(resolveFuelFillState({ ...UNKNOWN, refuelRequested: false })).toBe("off");
    expect(resolveFuelFillState({ ...UNKNOWN, autofuelOn: true, refuelRequested: true })).toBe("on");
    expect(resolveFuelFillState({ ...UNKNOWN, autofuelOn: true, refuelRequested: false })).toBe("off");
  });

  it("is n/a when the sim doesn't say, as the toggle's key is", () => {
    expect(resolveFuelFillState(UNKNOWN)).toBe("na");
  });

  it("is n/a when autofuel is engaged but unavailable, regardless of the checkbox", () => {
    expect(
      resolveFuelFillState({ ...UNKNOWN, autofuelOn: true, autofuelAvailable: false, refuelRequested: true }),
    ).toBe("na");
    expect(
      resolveFuelFillState({ ...UNKNOWN, autofuelOn: true, autofuelAvailable: false, refuelRequested: false }),
    ).toBe("na");
  });
});

describe("resolveAutofuelAddLtr", () => {
  it("is autofuel's requested add while fueling is on", () => {
    expect(resolveAutofuelAddLtr({ ...UNKNOWN, refuelRequested: true, bankLtr: 30 })).toBe(30);
  });

  it("is 0 while fueling is unchecked, whatever autofuel requested (#1226)", () => {
    expect(resolveAutofuelAddLtr({ ...UNKNOWN, refuelRequested: false, bankLtr: 30 })).toBe(0);
  });

  it("is 0 without a sim or a requested add", () => {
    expect(resolveAutofuelAddLtr(UNKNOWN)).toBe(0);
    expect(resolveAutofuelAddLtr({ ...UNKNOWN, refuelRequested: true })).toBe(0);
  });
});

describe("the bindings a dial needs", () => {
  const needs = (dial: Record<string, unknown>, mode: "manual" | "autofuel") =>
    fuelDialView.needs(FuelServiceSettings.parse({ dial }), { mode } as FuelDialShown);

  it("are none for asking for an amount", () => {
    expect(needs({ longPressAction: "none" }, "manual")).toBeNull();
  });

  it("are the lap margin's while a turn sets that, and the autofuel gesture's", () => {
    expect(needs({ longPressAction: "none" }, "autofuel")).toEqual(
      all("pit.fuelMargin.increase", "pit.fuelMargin.decrease"),
    );
    expect(needs({ longPressAction: "toggle-autofuel-mode" }, "manual")).toEqual(all("pit.toggleAutofuel"));
  });

  it("leaves out those of a long press and a touch where the host tells neither", () => {
    vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", false);

    try {
      expect(needs({ longPressAction: "toggle-autofuel-mode" }, "manual")).toBeNull();
      expect(needs({ pressAction: "toggle-autofuel-mode" }, "manual")).toEqual(all("pit.toggleAutofuel"));
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("isAtMaxRequest", () => {
  it("is at max within half a litre of capacity", () => {
    expect(isAtMaxRequest(110, 110)).toBe(true);
    expect(isAtMaxRequest(109.6, 110)).toBe(true);
    expect(isAtMaxRequest(109.4, 110)).toBe(false);
    expect(isAtMaxRequest(0, 110)).toBe(false);
  });
});

describe("resolveHoldPreview (#1120)", () => {
  const GREEN = "#2ecc71";
  const RED = "#e74c3c";
  /** Manual mode, fueling OFF, 45 L in a 90 L tank, +20 dialed. */
  const base: HoldPreviewInputs = {
    reading: { ...UNKNOWN, bankLtr: 0, levelLtr: 45, capacityLtr: 90, refuelRequested: false, autofuelOn: false },
    dialMode: "add-amount",
    dialValueLtr: 20,
    autofuelBindingMissing: false,
  };
  const withReading = (changed: Partial<FuelReading>): HoldPreviewInputs => ({
    ...base,
    reading: { ...base.reading, ...changed },
  });

  it("none previews nothing", () => {
    expect(resolveHoldPreview("none", base)).toBeNull();
  });

  describe("toggle-fueling", () => {
    it("fueling ON → FUEL OFF in red (the press clears)", () => {
      const on = withReading({ bankLtr: 20, levelLtr: 45, refuelRequested: true });

      expect(resolveHoldPreview("toggle-fueling", on)).toEqual({ text: "FUEL OFF", color: RED });
    });

    it("fueling OFF with an add to arm → FUEL ON in green", () => {
      expect(resolveHoldPreview("toggle-fueling", base)).toEqual({ text: "FUEL ON", color: GREEN });
    });

    it("fueling OFF with an add of 0 → nothing (the press clears instead of arming)", () => {
      expect(resolveHoldPreview("toggle-fueling", { ...base, dialValueLtr: 0 })).toBeNull();
    });

    it("fueling OFF in fill-to with the target at/below current → nothing (add resolves to 0)", () => {
      expect(resolveHoldPreview("toggle-fueling", { ...base, dialMode: "fill-to", dialValueLtr: 45 })).toBeNull();
    });

    it("fueling OFF in fill-to with the target above current → FUEL ON", () => {
      expect(resolveHoldPreview("toggle-fueling", { ...base, dialMode: "fill-to", dialValueLtr: 60 })).toEqual({
        text: "FUEL ON",
        color: GREEN,
      });
    });

    it("no sim → nothing (the state is not readable)", () => {
      expect(resolveHoldPreview("toggle-fueling", { ...base, reading: UNKNOWN })).toBeNull();
    });

    it("autofuel engaged but unavailable (N/A band) → nothing", () => {
      const na = withReading({
        bankLtr: 0,
        levelLtr: 45,
        refuelRequested: false,
        autofuelOn: true,
        autofuelAvailable: false,
      });

      expect(resolveHoldPreview("toggle-fueling", na)).toBeNull();
    });
  });

  describe("fill-to-max", () => {
    it("unknown tank capacity → nothing (the press warns and skips)", () => {
      expect(resolveHoldPreview("fill-to-max", withReading({ capacityLtr: undefined }))).toBeNull();
    });

    it("dialed below capacity → FULL in green", () => {
      expect(resolveHoldPreview("fill-to-max", base)).toEqual({ text: "FULL", color: GREEN });
    });

    it("dialed at capacity → NO FUEL in red (the same at-max predicate the press uses)", () => {
      expect(resolveHoldPreview("fill-to-max", { ...base, dialValueLtr: 90 })).toEqual({
        text: "NO FUEL",
        color: RED,
      });
      expect(resolveHoldPreview("fill-to-max", { ...base, dialValueLtr: 89.6 })).toEqual({
        text: "NO FUEL",
        color: RED,
      });
    });

    it("FULL side that would arm 0 (fill-to with a full tank) → nothing", () => {
      const full = withReading({ bankLtr: 0, levelLtr: 90, refuelRequested: false });

      expect(resolveHoldPreview("fill-to-max", { ...full, dialMode: "fill-to", dialValueLtr: 60 })).toBeNull();
    });

    it("no sim → nothing", () => {
      expect(resolveHoldPreview("fill-to-max", { ...base, reading: UNKNOWN })).toBeNull();
    });
  });

  describe("toggle-autofuel-mode", () => {
    it("autofuel off → AUTO ON in green", () => {
      expect(resolveHoldPreview("toggle-autofuel-mode", base)).toEqual({ text: "AUTO ON", color: GREEN });
    });

    it("autofuel on → AUTO OFF in red", () => {
      const on = withReading({
        bankLtr: 20,
        levelLtr: 45,
        refuelRequested: false,
        autofuelOn: true,
      });

      expect(resolveHoldPreview("toggle-autofuel-mode", on)).toEqual({ text: "AUTO OFF", color: RED });
    });

    it("autofuel unavailable for this car → nothing (the sim ignores the key)", () => {
      const disabled = withReading({
        bankLtr: 0,
        levelLtr: 45,
        refuelRequested: false,
        autofuelAvailable: false,
      });

      expect(resolveHoldPreview("toggle-autofuel-mode", disabled)).toBeNull();
    });

    it("a car without autofuel → nothing", () => {
      expect(resolveHoldPreview("toggle-autofuel-mode", withReading({ autofuelOn: null }))).toBeNull();
    });

    it("autofuel key binding unset → nothing (the tap goes nowhere)", () => {
      expect(resolveHoldPreview("toggle-autofuel-mode", { ...base, autofuelBindingMissing: true })).toBeNull();
    });

    it("no sim → nothing", () => {
      expect(resolveHoldPreview("toggle-autofuel-mode", { ...base, reading: UNKNOWN })).toBeNull();
    });
  });

  describe("switch-mode", () => {
    it("add-amount → TARGET, fill-to → ADD AMOUNT, in the readout's white", () => {
      expect(resolveHoldPreview("switch-mode", base)).toEqual({ text: "TARGET", color: "#ffffff" });
      expect(resolveHoldPreview("switch-mode", { ...base, dialMode: "fill-to" })).toEqual({
        text: "ADD AMOUNT",
        color: "#ffffff",
      });
    });

    it("is plugin-owned, so it previews even with no sim", () => {
      expect(resolveHoldPreview("switch-mode", { ...base, reading: UNKNOWN })).toEqual({
        text: "TARGET",
        color: "#ffffff",
      });
    });
  });

  it("every preview text fits the 24px value slot (≤ 10 characters)", () => {
    const on = withReading({
      bankLtr: 20,
      levelLtr: 45,
      refuelRequested: true,
      autofuelOn: true,
    });
    const previews = [
      resolveHoldPreview("toggle-fueling", base),
      resolveHoldPreview("toggle-fueling", on),
      resolveHoldPreview("fill-to-max", base),
      resolveHoldPreview("fill-to-max", { ...base, dialValueLtr: 90 }),
      resolveHoldPreview("toggle-autofuel-mode", base),
      resolveHoldPreview("toggle-autofuel-mode", on),
      resolveHoldPreview("switch-mode", base),
      resolveHoldPreview("switch-mode", { ...base, dialMode: "fill-to" }),
    ];

    expect(previews.every((p) => p !== null)).toBe(true);

    for (const p of previews) {
      expect(p!.text.length).toBeLessThanOrEqual(10);
    }
  });
});
