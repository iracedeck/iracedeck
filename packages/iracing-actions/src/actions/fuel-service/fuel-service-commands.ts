/**
 * What Fuel Service asks the sim for, by the key's mode and by the dial's
 * gesture (#714), declared once: the action, its missing-binding warning, the
 * settings page's status line and the docs all read it. No icons, so the
 * generator of `data/action-comms.json` can import it too.
 */
import { any, type ModeCommands, one } from "@iracedeck/sim-contract";

import type { FuelServiceMode } from "./fuel-service-settings.js";

/** An amount above zero is set, and fueling that was off is taken off again; an amount of zero empties the request. */
const SET_AMOUNT = any("pit.setRefuelAmount", "pit.cancelRefuel");

export const FUEL_SERVICE_COMMANDS = {
  "toggle-fuel-fill": any("pit.requestRefuel", "pit.cancelRefuel"),
  "add-fuel": SET_AMOUNT,
  "reduce-fuel": SET_AMOUNT,
  "set-fuel-amount": SET_AMOUNT,
  "clear-fuel": one("pit.cancelRefuel"),
  "toggle-autofuel": one("pit.toggleAutofuel"),
  "lap-margin-increase": one("pit.fuelMargin.increase"),
  "lap-margin-decrease": one("pit.fuelMargin.decrease"),
} satisfies Readonly<Record<FuelServiceMode, ModeCommands>>;

/** The gestures left out ask the sim for nothing. */
export const FUEL_DIAL_GESTURE_COMMANDS = {
  "toggle-fueling": any("pit.requestRefuel", "pit.cancelRefuel"),
  "fill-to-max": SET_AMOUNT,
  "toggle-autofuel-mode": one("pit.toggleAutofuel"),
} satisfies Readonly<Record<string, ModeCommands>>;
