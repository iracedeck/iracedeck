/**
 * Setup Fuel's modes (#714): what each asks the sim for, and the value each shows.
 * Imports no icon, so the generator of `action-comms.json` reads it too.
 */
import { type ModeCommands, one } from "@iracedeck/sim-contract";

import { adjustment, type SetupAdjustments, setupDialCommands, setupKeyCommands } from "../../shared/setup-modes.js";

export const SETUP_FUEL_ADJUSTMENTS = {
  "fuel-mixture": adjustment("engine.fuelMixture", "view-fuel-mixture", (ird) => ird.car.fuelMixture),
  "fuel-cut-position": adjustment("engine.fuelCutPosition", "view-fuel-cut-position", (ird) => ird.car.fuelCutPosition),
} as const satisfies SetupAdjustments;

/** The modes of the key, as its Mode dropdown stores them: first the ones that show a value. */
export const SETUP_FUEL_MODES = [
  "view-fuel-mixture",
  "view-fuel-cut-position",
  "fuel-mixture",
  "fuel-cut-position",
  "disable-fuel-cut",
  "low-fuel-accept",
  "fcy-mode-toggle",
] as const;

/** The values the dial can turn. */
export const SETUP_FUEL_DIAL_MODES = [
  "fuel-mixture",
  "fuel-cut-position",
] as const;

/** What each mode of the key asks for. */
export const SETUP_FUEL_COMMANDS = setupKeyCommands(SETUP_FUEL_MODES, SETUP_FUEL_ADJUSTMENTS, {
  "disable-fuel-cut": one("engine.disableFuelCut"),
  "low-fuel-accept": one("engine.acceptLowFuel"),
  "fcy-mode-toggle": one("engine.toggleFullCourseYellowMode"),
});

/** What a turn of the dial asks for, per value turned, and its one gesture. */
export const SETUP_FUEL_DIAL_COMMANDS: Readonly<Record<string, ModeCommands>> = {
  ...setupDialCommands(SETUP_FUEL_DIAL_MODES, SETUP_FUEL_ADJUSTMENTS),
  "toggle-fcy": one("engine.toggleFullCourseYellowMode"),
};
