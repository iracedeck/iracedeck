/**
 * Setup Engine's modes (#714): what each asks the sim for, and the value each shows.
 * Imports no icon, so the generator of `action-comms.json` reads it too.
 */
import { adjustment, type SetupAdjustments, setupDialCommands, setupKeyCommands } from "../../shared/setup-modes.js";

export const SETUP_ENGINE_ADJUSTMENTS = {
  "engine-power": adjustment("engine.power", "view-engine-power", (ird) => ird.car.enginePower),
  "throttle-shaping": adjustment("engine.throttleShape", "view-throttle-shape", (ird) => ird.car.throttleShape),
  "boost-level": adjustment("engine.boostLevel"), // No sim reports it.
  "launch-rpm": adjustment("engine.launchRpm", "view-launch-rpm", (ird) => ird.car.launchRpm),
} as const satisfies SetupAdjustments;

/** The modes of the key, as its Mode dropdown stores them: first the ones that show a value. */
export const SETUP_ENGINE_MODES = [
  "view-engine-power",
  "view-throttle-shape",
  "view-launch-rpm",
  "engine-power",
  "throttle-shaping",
  "boost-level",
  "launch-rpm",
] as const;

/** The values the dial can turn. */
export const SETUP_ENGINE_DIAL_MODES = [
  "engine-power",
  "throttle-shaping",
  "boost-level",
  "launch-rpm",
] as const;

/** What each mode of the key asks for. */
export const SETUP_ENGINE_COMMANDS = setupKeyCommands(SETUP_ENGINE_MODES, SETUP_ENGINE_ADJUSTMENTS);

/** What a turn of the dial asks for, per value turned. */
export const SETUP_ENGINE_DIAL_COMMANDS = setupDialCommands(SETUP_ENGINE_DIAL_MODES, SETUP_ENGINE_ADJUSTMENTS);
