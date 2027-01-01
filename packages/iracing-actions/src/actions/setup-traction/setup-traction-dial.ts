/**
 * Setup Traction's dial (#795): turning adjusts one TC slot, and pressing runs a
 * gesture, by default the TC toggle. The rest is every setup action's
 * (`setup-dial-surface.ts`).
 */
import z from "zod";

import { toggleStateOf } from "../../icons/status-bar.js";
import { dialAppearanceFields } from "../../shared/dial-box.js";
import { type SetupDialDefinition, toggleOutcome } from "../../shared/setup-dial-surface.js";
import {
  SETUP_TRACTION_ADJUSTMENTS,
  SETUP_TRACTION_DIAL_COMMANDS,
  SETUP_TRACTION_DIAL_MODES,
  TC_TOGGLE,
} from "./setup-traction-modes.js";

/** Gesture slots. `toggle-tc` asks for what the keypad's TC Toggle asks for. */
const GESTURE_ACTIONS = ["toggle-tc", "none"] as const;

/**
 * Dial-surface settings, stored under the `dial` root key of the action settings.
 * All fields default, so a keypad-only instance (or a fresh dial) parses `{}` to a
 * full object.
 */
export const DialSettings = z
  .object({
    setting: z.enum(SETUP_TRACTION_DIAL_MODES).default("tc-slot-1"),
    pressAction: z.enum(GESTURE_ACTIONS).default("toggle-tc"),
    longPressAction: z.enum(GESTURE_ACTIONS).default("none"),
    tapAction: z.enum(GESTURE_ACTIONS).default("none"),
    longTouchAction: z.enum(GESTURE_ACTIONS).default("none"),
    // Dash-box appearance overrides (colors, issue #811).
    ...dialAppearanceFields,
  })
  .prefault({});

export const SETUP_TRACTION_DIAL: SetupDialDefinition = {
  name: "Setup traction",
  nameCard: { line2: "TRACTION", backgroundColor: "#1a3a2a" },
  adjustments: SETUP_TRACTION_ADJUSTMENTS,
  commands: SETUP_TRACTION_DIAL_COMMANDS,
  modes: {
    "tc-slot-1": { abbr: "TC1", color: "#3498db", label: "TC 1" },
    "tc-slot-2": { abbr: "TC2", color: "#2ecc71", label: "TC 2" },
    "tc-slot-3": { abbr: "TC3", color: "#f39c12", label: "TC 3" },
    "tc-slot-4": { abbr: "TC4", color: "#9b59b6", label: "TC 4" },
  } satisfies Record<(typeof SETUP_TRACTION_DIAL_MODES)[number], unknown>,
  gestures: {
    "toggle-tc": {
      label: "Toggle TC",
      intent: TC_TOGGLE,
      outcome: (ird) => toggleOutcome("TC", toggleStateOf(ird?.car.tractionControlOn)),
    },
  },
  identityLabelScale: 0.24,
};
