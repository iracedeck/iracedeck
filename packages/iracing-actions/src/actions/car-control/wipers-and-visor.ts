/**
 * Car Control's Wipers and Visor mode (#1463): one key that becomes whichever
 * of Tear Off Visor, Trigger Wipers and Toggle Wipers the current car has.
 *
 * The pure rules live here — which kind of car the user is in, what a press
 * sends, what the key shows, and what its missing-binding warning checks — so `car-control.ts` only wires them in.
 *
 * Spec: docs/superpowers/specs/2026-10-20-issue-1463-car-control-wipers-and-visor.md
 */
import type { PressShape } from "@iracedeck/deck-core";
import tearOffVisorIcon from "@iracedeck/icons/car-control/tear-off-visor.svg";
import wipersAndVisorIcon from "@iracedeck/icons/car-control/wipers-and-visor.svg";
import toggleWipersIcon from "@iracedeck/icons/cockpit-misc/toggle-wipers.svg";
import triggerWipersIcon from "@iracedeck/icons/cockpit-misc/trigger-wipers.svg";
import type { PlainIntent, SimState } from "@iracedeck/sim-contract";
import z from "zod";

import type { KeyFace } from "../../shared/static-key.js";

/** What a tap does on a wiper car; a long press does the other. */
export const WIPERS_ON_TAP_OPTIONS = ["trigger", "toggle"] as const;

export type WipersOnTap = (typeof WIPERS_ON_TAP_OPTIONS)[number];

/**
 * The per-key "Wipers on tap" setting. A key stored before the setting existed
 * (or holding a value this build does not know) reads as Trigger.
 */
export const WipersOnTapField = z.enum(WIPERS_ON_TAP_OPTIONS).default("trigger").catch("trigger");

/**
 * The resolved car:
 * - `visor`: one with a visor to tear a film off;
 * - `wipers`: one with wipers, and which of the two a press can ask of them;
 * - `unknown`: the driver isn't out in a car, so it can't be told;
 * - `neither`: a car with neither.
 */
export type WipersAndVisorCar =
  { kind: "visor" } | { kind: "wipers"; trigger: boolean; toggle: boolean } | { kind: "unknown" } | { kind: "neither" };

/** No car has been seen with both; one that had would tear off a film, the one thing an open cockpit has. */
export function resolveWipersAndVisorCar(ird: SimState | null): WipersAndVisorCar {
  if (!ird || ird.car.hasVisorTearoffs === null) return { kind: "unknown" };

  if (ird.car.hasVisorTearoffs) return { kind: "visor" };

  const trigger = ird.car.hasSingleWipe === true;
  const toggle = ird.car.hasWiperSwitch === true;

  return trigger || toggle ? { kind: "wipers", trigger, toggle } : { kind: "neither" };
}

/** The press a command is chosen for: the key going down, or a release classified as a tap or a long press. */
export type WipersAndVisorPress = "down" | "tap" | "long";

/**
 * What a press asks for, or `null` for nothing.
 *
 * - A visor car tears off on key-down; its release sends nothing.
 * - A wiper car sends nothing on key-down. On release a tap sends the Wipers
 *   on tap choice (Trigger by default) and a long press the other. A car that
 *   can do only one of the two gets that one for both, so the key is never
 *   dead on a wiper car.
 * - An unknown car, or one with neither, sends nothing: a guess could tear
 *   off a visor on a car that turns out to have wipers.
 *
 * A `wipersOnTap` that is not `"toggle"` (including a missing one) reads as Trigger.
 */
export function wipersAndVisorIntent(
  car: WipersAndVisorCar,
  press: WipersAndVisorPress,
  wipersOnTap: WipersOnTap | undefined,
): PlainIntent | null {
  if (car.kind === "visor") return press === "down" ? "controls.tearOffVisor" : null;

  if (car.kind !== "wipers" || press === "down") return null;

  if (car.trigger !== car.toggle) {
    return car.trigger ? "controls.triggerWipers" : "controls.toggleWipers";
  }

  const tapToggles = wipersOnTap === "toggle";
  const sendsToggle = press === "tap" ? tapToggles : !tapToggles;

  return sendsToggle ? "controls.toggleWipers" : "controls.triggerWipers";
}

/**
 * What a key-down does, the one decision the press and its press sound
 * (#269) both read, so the two cannot disagree:
 * - `classify` — a wiper car: the press is only timed, and its release is
 *   classified as a tap or a long press;
 * - `send` — a visor car: `intent` is sent at once;
 * - `ignore` — an unknown car, or one with neither: nothing is sent.
 */
export type WipersAndVisorDown = { kind: "classify" } | { kind: "send"; intent: PlainIntent } | { kind: "ignore" };

/** The key-down decision for a car; see {@link WipersAndVisorDown}. */
export function wipersAndVisorDown(car: WipersAndVisorCar, wipersOnTap: WipersOnTap | undefined): WipersAndVisorDown {
  if (car.kind === "wipers") return { kind: "classify" };

  const intent = wipersAndVisorIntent(car, "down", wipersOnTap);

  return intent ? { kind: "send", intent } : { kind: "ignore" };
}

/**
 * The press shape a key-down has, for the press sounds (#269), from
 * {@link wipersAndVisorDown}: a wiper car's press is decided at release
 * against `thresholdMs` (the threshold its classification reads), and each
 * outcome sounds when it sends something; a visor car's tears off now, a tap;
 * an unknown car or one with neither makes no sound, since the press does
 * nothing.
 */
export function wipersAndVisorPressShape(
  car: WipersAndVisorCar,
  wipersOnTap: WipersOnTap | undefined,
  thresholdMs: number,
): PressShape {
  const down = wipersAndVisorDown(car, wipersOnTap);

  switch (down.kind) {
    case "classify":
      return {
        kind: "release",
        thresholdMs,
        short: wipersAndVisorIntent(car, "tap", wipersOnTap) !== null,
        long: wipersAndVisorIntent(car, "long", wipersOnTap) !== null,
      };
    case "send":
      return { kind: "tap" };
    case "ignore":
      return { kind: "none" };
  }
}

/**
 * What the key's missing-binding warning checks, or `null` for nothing. It
 * follows the resolved car so the warning never nags a driver about the side
 * they never bind: a visor car checks the visor, a wiper car what its tap
 * sends (deck-core's warning is one flag, so the long press is
 * not checked), and an unknown car or one with neither checks nothing.
 */
export function wipersAndVisorNeeded(car: WipersAndVisorCar, wipersOnTap: WipersOnTap | undefined): PlainIntent | null {
  if (car.kind === "visor") return wipersAndVisorIntent(car, "down", wipersOnTap);

  if (car.kind === "wipers") return wipersAndVisorIntent(car, "tap", wipersOnTap);

  return null;
}

/** Whether a wiper car's tap sends Toggle Wipers, which is what its key shows. */
function tapToggles(
  car: Extract<WipersAndVisorCar, { kind: "wipers" }>,
  wipersOnTap: WipersOnTap | undefined,
): boolean {
  return wipersAndVisorIntent(car, "tap", wipersOnTap) === "controls.toggleWipers";
}

/**
 * The key's appearance for a car and the Wipers on tap choice. A known car
 * shows the existing artwork of what a tap does (the visor, or the wiper
 * action a tap actually sends — on a car with only one of them that is
 * the one it has, whatever the swap); an unknown car shows the combined icon;
 * a car with neither shows it in the unavailable look.
 */
export function wipersAndVisorFace(car: WipersAndVisorCar, wipersOnTap: WipersOnTap | undefined): KeyFace {
  switch (car.kind) {
    case "visor":
      return { iconSvg: tearOffVisorIcon, title: "VISOR\nTEAR OFF" };
    case "wipers":
      return tapToggles(car, wipersOnTap)
        ? { iconSvg: toggleWipersIcon, title: "TOGGLE\nWIPERS" }
        : { iconSvg: triggerWipersIcon, title: "TRIGGER\nWIPERS" };
    case "neither":
      return { iconSvg: wipersAndVisorIcon, title: "WIPERS\nVISOR", isUnavailable: true };
    case "unknown":
      return { iconSvg: wipersAndVisorIcon, title: "WIPERS\nVISOR" };
  }
}
