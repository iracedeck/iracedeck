/**
 * Setup Chassis's modes (#714): what each asks the sim for, and the value each
 * shows. Imports no icon, so the generator of `action-comms.json` reads it too.
 */
import { adjustment, type SetupAdjustments, setupDialCommands, setupKeyCommands } from "../../shared/setup-modes.js";

export const SETUP_CHASSIS_ADJUSTMENTS = {
  "differential-preload": adjustment(
    "chassis.differentialPreload",
    "view-diff-preload",
    (ird) => ird.car.differentialPreload,
  ),
  "differential-entry": adjustment("chassis.differentialEntry", "view-diff-entry", (ird) => ird.car.differentialEntry),
  "differential-middle": adjustment(
    "chassis.differentialMiddle",
    "view-diff-middle",
    (ird) => ird.car.differentialMiddle,
  ),
  "differential-exit": adjustment("chassis.differentialExit", "view-diff-exit", (ird) => ird.car.differentialExit),
  "front-arb": adjustment("chassis.frontAntiRollBar", "view-anti-roll-front", (ird) => ird.car.frontAntiRollBar),
  "rear-arb": adjustment("chassis.rearAntiRollBar", "view-anti-roll-rear", (ird) => ird.car.rearAntiRollBar),
  // What the next stop changes, not where the spring is now (#953).
  "lr-spring": adjustment("chassis.leftRearSpring", "view-lr-spring-offset", (ird) => ird.pit.leftRearSpringChange),
  "rr-spring": adjustment("chassis.rightRearSpring", "view-rr-spring-offset", (ird) => ird.pit.rightRearSpringChange),
  // No sim reports the shocks.
  "lf-shock": adjustment("chassis.leftFrontShock"),
  "rf-shock": adjustment("chassis.rightFrontShock"),
  "lr-shock": adjustment("chassis.leftRearShock"),
  "rr-shock": adjustment("chassis.rightRearShock"),
  "power-steering": adjustment("chassis.powerSteering", "view-power-steering", (ird) => ird.car.powerSteering),
  // No modes of their own: only their View keys step them, by dual press (#540).
  "weight-jacker-left": adjustment(
    "chassis.leftWeightJacker",
    "view-weight-jacker-left",
    (ird) => ird.car.leftWeightJacker,
  ),
  "weight-jacker-right": adjustment(
    "chassis.rightWeightJacker",
    "view-weight-jacker-right",
    (ird) => ird.car.rightWeightJacker,
  ),
} as const satisfies SetupAdjustments;

/** The modes of the key, as its Mode dropdown stores them: first the ones that show a value. */
export const SETUP_CHASSIS_MODES = [
  "view-diff-preload",
  "view-diff-entry",
  "view-diff-middle",
  "view-diff-exit",
  "view-anti-roll-front",
  "view-anti-roll-rear",
  "view-power-steering",
  "view-weight-jacker-left",
  "view-weight-jacker-right",
  "view-lr-spring-offset",
  "view-rr-spring-offset",
  "differential-preload",
  "differential-entry",
  "differential-middle",
  "differential-exit",
  "front-arb",
  "rear-arb",
  "lr-spring",
  "rr-spring",
  "lf-shock",
  "rf-shock",
  "lr-shock",
  "rr-shock",
  "power-steering",
] as const;

/** The values the dial can turn. */
export const SETUP_CHASSIS_DIAL_MODES = [
  "differential-preload",
  "differential-entry",
  "differential-middle",
  "differential-exit",
  "front-arb",
  "rear-arb",
  "lr-spring",
  "rr-spring",
  "lf-shock",
  "rf-shock",
  "lr-shock",
  "rr-shock",
  "power-steering",
] as const;

/** What each mode of the key asks for. */
export const SETUP_CHASSIS_COMMANDS = setupKeyCommands(SETUP_CHASSIS_MODES, SETUP_CHASSIS_ADJUSTMENTS);

/** What a turn of the dial asks for, per value turned. Its gestures are the action's own. */
export const SETUP_CHASSIS_DIAL_COMMANDS = setupDialCommands(SETUP_CHASSIS_DIAL_MODES, SETUP_CHASSIS_ADJUSTMENTS);
