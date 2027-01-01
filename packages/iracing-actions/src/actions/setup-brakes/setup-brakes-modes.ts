/**
 * Setup Brakes's modes (#714): what each asks the sim for, and the value each shows.
 * Imports no icon, so the generator of `action-comms.json` reads it too.
 */
import { type ModeCommands, one } from "@iracedeck/sim-contract";

import { adjustment, type SetupAdjustments, setupDialCommands, setupKeyCommands } from "../../shared/setup-modes.js";

export const SETUP_BRAKES_ADJUSTMENTS = {
  "brake-bias": adjustment("brakes.bias", "view-brake-bias", (ird) => ird.car.brakeBias),
  "brake-bias-fine": adjustment("brakes.fineBias", "view-brake-bias-fine", (ird) => ird.car.brakeBiasFine),
  "peak-brake-bias": adjustment("brakes.peakBias", "view-peak-brake-bias", (ird) => ird.car.peakBrakeBias),
  "brake-misc": adjustment("brakes.misc", "view-brake-misc", (ird) => ird.car.brakeMisc),
  "engine-braking": adjustment("engine.braking", "view-engine-braking", (ird) => ird.car.engineBraking),
  "abs-adjust": adjustment("abs.level", "view-abs-adjust", (ird) => ird.car.absLevel),
} as const satisfies SetupAdjustments;

/** The modes of the key, as its Mode dropdown stores them: first the ones that show a value. */
export const SETUP_BRAKES_MODES = [
  "view-brake-bias",
  "view-brake-bias-fine",
  "view-peak-brake-bias",
  "view-brake-misc",
  "view-engine-braking",
  "view-abs-adjust",
  "abs-toggle",
  "abs-adjust",
  "brake-bias",
  "brake-bias-fine",
  "peak-brake-bias",
  "brake-misc",
  "engine-braking",
] as const;

/** The values the dial can turn. */
export const SETUP_BRAKES_DIAL_MODES = [
  "brake-bias",
  "brake-bias-fine",
  "peak-brake-bias",
  "brake-misc",
  "engine-braking",
  "abs-adjust",
] as const;

/** What each mode of the key asks for. */
export const SETUP_BRAKES_COMMANDS = setupKeyCommands(SETUP_BRAKES_MODES, SETUP_BRAKES_ADJUSTMENTS, {
  "abs-toggle": one("abs.toggle"),
});

/** What a turn of the dial asks for, per value turned, and its one gesture. */
export const SETUP_BRAKES_DIAL_COMMANDS: Readonly<Record<string, ModeCommands>> = {
  ...setupDialCommands(SETUP_BRAKES_DIAL_MODES, SETUP_BRAKES_ADJUSTMENTS),
  "toggle-abs": one("abs.toggle"),
};
