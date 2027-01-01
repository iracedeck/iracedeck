/**
 * Setup Aero's modes (#714): what each asks the sim for, and the value each shows.
 * Imports no icon, so the generator of `action-comms.json` reads it too.
 */
import { type ModeCommands, one } from "@iracedeck/sim-contract";

import { adjustment, type SetupAdjustments, setupDialCommands, setupKeyCommands } from "../../shared/setup-modes.js";

export const SETUP_AERO_ADJUSTMENTS = {
  "front-wing": adjustment("aero.frontWing", "view-front-wing", (ird) => ird.car.frontWing),
  "rear-wing": adjustment("aero.rearWing", "view-rear-wing", (ird) => ird.car.rearWing),
  "qualifying-tape": adjustment("aero.qualifyingTape"), // No sim reports it.
} as const satisfies SetupAdjustments;

/** The modes of the key, as its Mode dropdown stores them: first the ones that show a value. */
export const SETUP_AERO_MODES = [
  "view-front-wing",
  "view-rear-wing",
  "front-wing",
  "rear-wing",
  "qualifying-tape",
  "rf-brake-attached",
] as const;

/** The values the dial can turn. */
export const SETUP_AERO_DIAL_MODES = [
  "front-wing",
  "rear-wing",
  "qualifying-tape",
] as const;

/** What each mode of the key asks for. */
export const SETUP_AERO_COMMANDS = setupKeyCommands(SETUP_AERO_MODES, SETUP_AERO_ADJUSTMENTS, {
  "rf-brake-attached": one("aero.toggleRightFrontBrake"),
});

/** What a turn of the dial asks for, per value turned, and its one gesture. */
export const SETUP_AERO_DIAL_COMMANDS: Readonly<Record<string, ModeCommands>> = {
  ...setupDialCommands(SETUP_AERO_DIAL_MODES, SETUP_AERO_ADJUSTMENTS),
  "toggle-rf-brake": one("aero.toggleRightFrontBrake"),
};
