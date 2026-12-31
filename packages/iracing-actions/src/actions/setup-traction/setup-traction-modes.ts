/**
 * Setup Traction's four TC slots (#714): what each mode asks the sim for, and
 * the value each slot is at. Imports no icon, so the generator of
 * `action-comms.json` reads it too.
 */
import { type ModeCommands, one } from "@iracedeck/sim-contract";

import { adjustment, type SetupAdjustments, setupDialCommands, setupKeyCommands } from "../../shared/setup-modes.js";

/** What turns traction control on and off. */
export const TC_TOGGLE = "tractionControl.toggle" as const;

export const SETUP_TRACTION_ADJUSTMENTS = {
  "tc-slot-1": adjustment("tractionControl.slot1", "view-tc-slot-1", (ird) => ird.car.tractionControl1),
  "tc-slot-2": adjustment("tractionControl.slot2", "view-tc-slot-2", (ird) => ird.car.tractionControl2),
  "tc-slot-3": adjustment("tractionControl.slot3", "view-tc-slot-3", (ird) => ird.car.tractionControl3),
  "tc-slot-4": adjustment("tractionControl.slot4", "view-tc-slot-4", (ird) => ird.car.tractionControl4),
} as const satisfies SetupAdjustments;

/** The modes of the key, as its Mode dropdown stores them. */
export const SETUP_TRACTION_MODES = [
  // View sub-modes (read-only live level): one per TC slot, paired with the
  // matching `tc-slot-N` adjustment entry in the PI dropdown.
  "view-tc-slot-1",
  "view-tc-slot-2",
  "view-tc-slot-3",
  "view-tc-slot-4",
  // Adjustment sub-modes.
  "tc-toggle",
  "tc-slot-1",
  "tc-slot-2",
  "tc-slot-3",
  "tc-slot-4",
] as const;

/** The slots the dial can turn. On and off doesn't map to a rotary, so the toggle is a gesture. */
export const SETUP_TRACTION_DIAL_MODES = ["tc-slot-1", "tc-slot-2", "tc-slot-3", "tc-slot-4"] as const;

/** What each mode of the key asks for. */
export const SETUP_TRACTION_COMMANDS = setupKeyCommands(SETUP_TRACTION_MODES, SETUP_TRACTION_ADJUSTMENTS, {
  "tc-toggle": one(TC_TOGGLE),
});

/** What a turn of the dial asks for, per rotation setting, and its one gesture. */
export const SETUP_TRACTION_DIAL_COMMANDS: Readonly<Record<string, ModeCommands>> = {
  ...setupDialCommands(SETUP_TRACTION_DIAL_MODES, SETUP_TRACTION_ADJUSTMENTS),
  "toggle-tc": one(TC_TOGGLE),
};
