import tearOffVisorIcon from "@iracedeck/icons/car-control/tear-off-visor.svg";
import wipersAndVisorIcon from "@iracedeck/icons/car-control/wipers-and-visor.svg";
import toggleWipersIcon from "@iracedeck/icons/cockpit-misc/toggle-wipers.svg";
import triggerWipersIcon from "@iracedeck/icons/cockpit-misc/trigger-wipers.svg";
import { simState } from "@iracedeck/sim-contract/testing";
import { describe, expect, it } from "vitest";

import {
  resolveWipersAndVisorCar,
  type WipersAndVisorCar,
  wipersAndVisorDown,
  wipersAndVisorFace,
  wipersAndVisorIntent,
  wipersAndVisorNeeded,
  wipersAndVisorPressShape,
  WipersOnTapField,
} from "./wipers-and-visor.js";

const visor: WipersAndVisorCar = { kind: "visor" };
const wipers: WipersAndVisorCar = { kind: "wipers", trigger: true, toggle: true };
const triggerOnly: WipersAndVisorCar = { kind: "wipers", trigger: true, toggle: false };
const toggleOnly: WipersAndVisorCar = { kind: "wipers", trigger: false, toggle: true };
const unknown: WipersAndVisorCar = { kind: "unknown" };
const neither: WipersAndVisorCar = { kind: "neither" };

const VISOR = "controls.tearOffVisor";
const TRIGGER = "controls.triggerWipers";
const TOGGLE = "controls.toggleWipers";

describe("wipers-and-visor (#1463)", () => {
  describe("WipersOnTapField", () => {
    it("reads a key stored without the setting as Trigger", () => {
      expect(WipersOnTapField.parse(undefined)).toBe("trigger");
    });

    it("reads an unknown stored value as Trigger", () => {
      expect(WipersOnTapField.parse("sideways")).toBe("trigger");
    });

    it("keeps both known values", () => {
      expect(WipersOnTapField.parse("trigger")).toBe("trigger");
      expect(WipersOnTapField.parse("toggle")).toBe("toggle");
    });
  });

  describe("resolveWipersAndVisorCar", () => {
    const resolve = (hasVisorTearoffs: boolean | null, hasSingleWipe: boolean | null, hasWiperSwitch: boolean | null) =>
      resolveWipersAndVisorCar(simState({ car: { hasVisorTearoffs, hasSingleWipe, hasWiperSwitch } }));

    it("is unknown without the sim, and while the driver isn't out in the car", () => {
      expect(resolveWipersAndVisorCar(null)).toEqual(unknown);
      expect(resolve(null, null, null)).toEqual(unknown);
    });

    it("is the kind of car the sim says", () => {
      expect(resolve(true, false, false)).toEqual(visor);
      expect(resolve(false, true, true)).toEqual(wipers);
      expect(resolve(false, true, false)).toEqual(triggerOnly);
      expect(resolve(false, false, true)).toEqual(toggleOnly);
      expect(resolve(false, false, false)).toEqual(neither);
    });

    it("prefers the visor if a car ever had both", () => {
      expect(resolve(true, true, true)).toEqual(visor);
    });
  });

  describe("wipersAndVisorIntent", () => {
    it("tears off the visor on key-down, and sends nothing on release", () => {
      expect(wipersAndVisorIntent(visor, "down", "trigger")).toBe(VISOR);
      expect(wipersAndVisorIntent(visor, "tap", "trigger")).toBeNull();
      expect(wipersAndVisorIntent(visor, "long", "toggle")).toBeNull();
    });

    it("sends nothing on key-down on a wiper car", () => {
      expect(wipersAndVisorIntent(wipers, "down", "trigger")).toBeNull();
      expect(wipersAndVisorIntent(wipers, "down", "toggle")).toBeNull();
    });

    it("by default triggers on a tap and toggles on a long press", () => {
      expect(wipersAndVisorIntent(wipers, "tap", "trigger")).toBe(TRIGGER);
      expect(wipersAndVisorIntent(wipers, "long", "trigger")).toBe(TOGGLE);
    });

    it("swaps the two when Wipers on tap is Toggle", () => {
      expect(wipersAndVisorIntent(wipers, "tap", "toggle")).toBe(TOGGLE);
      expect(wipersAndVisorIntent(wipers, "long", "toggle")).toBe(TRIGGER);
    });

    it("reads a missing Wipers on tap as Trigger", () => {
      expect(wipersAndVisorIntent(wipers, "tap", undefined)).toBe(TRIGGER);
      expect(wipersAndVisorIntent(wipers, "long", undefined)).toBe(TOGGLE);
    });

    it("sends the one a car has for both presses", () => {
      for (const swap of ["trigger", "toggle"] as const) {
        expect(wipersAndVisorIntent(triggerOnly, "tap", swap)).toBe(TRIGGER);
        expect(wipersAndVisorIntent(triggerOnly, "long", swap)).toBe(TRIGGER);
        expect(wipersAndVisorIntent(toggleOnly, "tap", swap)).toBe(TOGGLE);
        expect(wipersAndVisorIntent(toggleOnly, "long", swap)).toBe(TOGGLE);
      }
    });

    it("sends nothing for an unknown car or one with neither", () => {
      for (const car of [unknown, neither]) {
        for (const press of ["down", "tap", "long"] as const) {
          expect(wipersAndVisorIntent(car, press, "trigger")).toBeNull();
        }
      }
    });
  });

  describe("wipersAndVisorDown (#269)", () => {
    it("only times a press on a wiper car", () => {
      for (const car of [wipers, triggerOnly, toggleOnly]) {
        expect(wipersAndVisorDown(car, "trigger")).toEqual({ kind: "classify" });
        expect(wipersAndVisorDown(car, "toggle")).toEqual({ kind: "classify" });
      }
    });

    it("sends the visor at once on a visor car, whatever the swap", () => {
      expect(wipersAndVisorDown(visor, "trigger")).toEqual({ kind: "send", intent: VISOR });
      expect(wipersAndVisorDown(visor, "toggle")).toEqual({ kind: "send", intent: VISOR });
    });

    it("ignores the press on an unknown car or one with neither", () => {
      expect(wipersAndVisorDown(unknown, "trigger")).toEqual({ kind: "ignore" });
      expect(wipersAndVisorDown(neither, "trigger")).toEqual({ kind: "ignore" });
    });

    it("sends exactly what wipersAndVisorIntent sends on key-down", () => {
      for (const car of [visor, wipers, triggerOnly, toggleOnly, unknown, neither]) {
        const down = wipersAndVisorDown(car, undefined);
        const intent = wipersAndVisorIntent(car, "down", undefined);

        expect(down.kind === "send" ? down.intent : null).toBe(intent);
      }
    });
  });

  describe("wipersAndVisorPressShape (#269)", () => {
    it("is decided at release on a wiper car, both outcomes sounding, at the given threshold", () => {
      for (const car of [wipers, triggerOnly, toggleOnly]) {
        expect(wipersAndVisorPressShape(car, "trigger", 640)).toEqual({
          kind: "release",
          thresholdMs: 640,
          short: true,
          long: true,
        });
      }
    });

    it("is a tap on a visor car", () => {
      expect(wipersAndVisorPressShape(visor, "toggle", 500)).toEqual({ kind: "tap" });
    });

    it("makes no sound on a car with neither, or an unknown car", () => {
      expect(wipersAndVisorPressShape(neither, "trigger", 500)).toEqual({ kind: "none" });
      expect(wipersAndVisorPressShape(unknown, "trigger", 500)).toEqual({ kind: "none" });
    });
  });

  describe("wipersAndVisorNeeded", () => {
    it("checks the visor on a visor car, never the wipers", () => {
      expect(wipersAndVisorNeeded(visor, "trigger")).toBe(VISOR);
      expect(wipersAndVisorNeeded(visor, "toggle")).toBe(VISOR);
    });

    it("checks what a tap sends on a wiper car", () => {
      expect(wipersAndVisorNeeded(wipers, "trigger")).toBe(TRIGGER);
      expect(wipersAndVisorNeeded(wipers, "toggle")).toBe(TOGGLE);
      expect(wipersAndVisorNeeded(toggleOnly, "trigger")).toBe(TOGGLE);
    });

    it("checks nothing for an unknown car or one with neither", () => {
      expect(wipersAndVisorNeeded(unknown, "trigger")).toBeNull();
      expect(wipersAndVisorNeeded(neither, "trigger")).toBeNull();
    });
  });

  describe("wipersAndVisorFace", () => {
    it("shows the Tear Off Visor art on a visor car, whatever the swap", () => {
      for (const swap of ["trigger", "toggle"] as const) {
        expect(wipersAndVisorFace(visor, swap)).toEqual({
          iconSvg: tearOffVisorIcon,
          title: "VISOR\nTEAR OFF",
        });
      }
    });

    it("shows what a tap does on a wiper car", () => {
      expect(wipersAndVisorFace(wipers, "trigger")).toEqual({
        iconSvg: triggerWipersIcon,
        title: "TRIGGER\nWIPERS",
      });
      expect(wipersAndVisorFace(wipers, undefined).iconSvg).toBe(triggerWipersIcon);
      expect(wipersAndVisorFace(wipers, "toggle")).toEqual({
        iconSvg: toggleWipersIcon,
        title: "TOGGLE\nWIPERS",
      });
    });

    it("shows the combined icon for an unknown car", () => {
      expect(wipersAndVisorFace(unknown, "trigger")).toEqual({
        iconSvg: wipersAndVisorIcon,
        title: "WIPERS\nVISOR",
      });
    });

    it("shows the combined icon in the unavailable look for a car with neither", () => {
      expect(wipersAndVisorFace(neither, "trigger")).toEqual({
        iconSvg: wipersAndVisorIcon,
        title: "WIPERS\nVISOR",
        isUnavailable: true,
      });
    });

    it("shows the one wiper action a car with only one has, whatever the swap", () => {
      for (const swap of ["trigger", "toggle"] as const) {
        expect(wipersAndVisorFace(triggerOnly, swap).iconSvg).toBe(triggerWipersIcon);
        expect(wipersAndVisorFace(toggleOnly, swap).iconSvg).toBe(toggleWipersIcon);
      }
    });

    it("draws four distinct artworks", () => {
      expect(new Set([tearOffVisorIcon, triggerWipersIcon, toggleWipersIcon, wipersAndVisorIcon]).size).toBe(4);
    });
  });
});
