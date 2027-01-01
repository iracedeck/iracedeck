/**
 * Setup Hybrid's modes (#714): what each asks the sim for, and the value each shows.
 * Imports no icon, so the generator of `action-comms.json` reads it too.
 */
import { one } from "@iracedeck/sim-contract";

import { adjustment, type SetupAdjustments, setupDialCommands, setupKeyCommands } from "../../shared/setup-modes.js";

export const SETUP_HYBRID_ADJUSTMENTS = {
  "mguk-regen-gain": adjustment("hybrid.regenGain", "view-mguk-regen-gain", (ird) => ird.car.hybridRegenGain),
  "mguk-deploy-mode": adjustment("hybrid.deployMode", "view-mguk-deploy-mode", (ird) => ird.car.hybridDeployMode),
  "mguk-fixed-deploy": adjustment("hybrid.fixedDeploy", "view-mguk-deploy-fixed", (ird) => ird.car.hybridFixedDeploy),
} as const satisfies SetupAdjustments;

/** The modes of the key, as its Mode dropdown stores them: first the ones that show a value. */
export const SETUP_HYBRID_MODES = [
  "view-mguk-deploy-mode",
  "view-mguk-regen-gain",
  "view-mguk-deploy-fixed",
  "mguk-regen-gain",
  "mguk-deploy-mode",
  "mguk-fixed-deploy",
  "hys-boost",
  "hys-regen",
  "hys-no-boost",
] as const;

/** The values the dial can turn. */
export const SETUP_HYBRID_DIAL_MODES = [
  "mguk-deploy-mode",
  "mguk-regen-gain",
  "mguk-fixed-deploy",
] as const;

/** What each mode of the key asks for. */
export const SETUP_HYBRID_COMMANDS = setupKeyCommands(SETUP_HYBRID_MODES, SETUP_HYBRID_ADJUSTMENTS, {
  "hys-boost": one("hybrid.boost"),
  "hys-regen": one("hybrid.regenerate"),
  "hys-no-boost": one("hybrid.noBoost"),
});

/** What a turn of the dial asks for, per value turned. */
export const SETUP_HYBRID_DIAL_COMMANDS = setupDialCommands(SETUP_HYBRID_DIAL_MODES, SETUP_HYBRID_ADJUSTMENTS);
