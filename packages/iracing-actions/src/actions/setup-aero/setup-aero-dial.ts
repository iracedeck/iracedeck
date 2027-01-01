/**
 * Setup Aero's dial (#799): turning adjusts a wing or the qualifying tape, and pressing can
 * toggle the right front brake duct. That toggle shows no preview: no sim reports
 * its state.
 * The rest is every setup action's (`setup-dial-surface.ts`).
 */
import z from "zod";

import { dialAppearanceFields } from "../../shared/dial-box.js";
import { type SetupDialDefinition } from "../../shared/setup-dial-surface.js";
import { SETUP_AERO_ADJUSTMENTS, SETUP_AERO_DIAL_COMMANDS, SETUP_AERO_DIAL_MODES } from "./setup-aero-modes.js";

/** Gesture slots. `toggle-rf-brake` asks for what the keypad's RF Brake asks for. */
const GESTURE_ACTIONS = ["toggle-rf-brake", "none"] as const;

/**
 * Dial-surface settings, stored under the `dial` root key of the action settings.
 * All fields default, so a keypad-only instance (or a fresh dial) parses `{}` to a
 * full object.
 */
export const DialSettings = z
  .object({
    setting: z.enum(SETUP_AERO_DIAL_MODES).default("front-wing"),
    pressAction: z.enum(GESTURE_ACTIONS).default("none"),
    longPressAction: z.enum(GESTURE_ACTIONS).default("none"),
    tapAction: z.enum(GESTURE_ACTIONS).default("none"),
    longTouchAction: z.enum(GESTURE_ACTIONS).default("none"),
    // Dash-box appearance overrides (colors, issue #811).
    ...dialAppearanceFields,
  })
  .prefault({});

export const SETUP_AERO_DIAL: SetupDialDefinition = {
  name: "Setup aero",
  nameCard: { line2: "AERO", backgroundColor: "#1a3a3a" },
  adjustments: SETUP_AERO_ADJUSTMENTS,
  commands: SETUP_AERO_DIAL_COMMANDS,
  modes: {
    "front-wing": { abbr: "FRONT", color: "#3498db", label: "Front Wing" },
    "rear-wing": { abbr: "REAR", color: "#e67e22", label: "Rear Wing" },
    "qualifying-tape": { abbr: "TAPE", color: "#9b59b6", label: "Qualifying Tape" },
  } satisfies Record<(typeof SETUP_AERO_DIAL_MODES)[number], unknown>,
  gestures: {
    "toggle-rf-brake": {
      label: "Toggle RF Brake",
      intent: "aero.toggleRightFrontBrake",
    },
  },
  identityLabelScale: 0.24,
};
