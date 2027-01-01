/**
 * Setup Brakes's dial (#775): turning adjusts one brake value, and pressing runs a
 * gesture, by default the ABS toggle.
 * The rest is every setup action's (`setup-dial-surface.ts`).
 */
import z from "zod";

import { toggleStateOf } from "../../icons/status-bar.js";
import { dialAppearanceFields } from "../../shared/dial-box.js";
import { type SetupDialDefinition, toggleOutcome } from "../../shared/setup-dial-surface.js";
import { SETUP_BRAKES_ADJUSTMENTS, SETUP_BRAKES_DIAL_COMMANDS, SETUP_BRAKES_DIAL_MODES } from "./setup-brakes-modes.js";

/** Gesture slots. `toggle-abs` asks for what the keypad's ABS Toggle asks for. */
const GESTURE_ACTIONS = ["toggle-abs", "none"] as const;

/**
 * Dial-surface settings, stored under the `dial` root key of the action settings.
 * All fields default, so a keypad-only instance (or a fresh dial) parses `{}` to a
 * full object.
 */
export const DialSettings = z
  .object({
    setting: z.enum(SETUP_BRAKES_DIAL_MODES).default("brake-bias"),
    pressAction: z.enum(GESTURE_ACTIONS).default("toggle-abs"),
    longPressAction: z.enum(GESTURE_ACTIONS).default("none"),
    tapAction: z.enum(GESTURE_ACTIONS).default("none"),
    longTouchAction: z.enum(GESTURE_ACTIONS).default("none"),
    // Dash-box appearance overrides (colors, issue #811).
    ...dialAppearanceFields,
  })
  .prefault({});

export const SETUP_BRAKES_DIAL: SetupDialDefinition = {
  name: "Setup brakes",
  nameCard: { line2: "BRAKES", backgroundColor: "#3a2a1a" },
  adjustments: SETUP_BRAKES_ADJUSTMENTS,
  commands: SETUP_BRAKES_DIAL_COMMANDS,
  modes: {
    "brake-bias": { abbr: "BB", color: "#e74c3c", label: "Brake Bias" },
    "brake-bias-fine": { abbr: "BBF", color: "#e67e22", label: "Brake Bias Fine" },
    "peak-brake-bias": { abbr: "PEAK", color: "#9b59b6", label: "Peak Brake Bias" },
    "brake-misc": { abbr: "MISC", color: "#3498db", label: "Brake Misc" },
    "engine-braking": { abbr: "ENG", color: "#2ecc71", label: "Engine Braking" },
    "abs-adjust": { abbr: "ABS", color: "#f39c12", label: "ABS" },
  } satisfies Record<(typeof SETUP_BRAKES_DIAL_MODES)[number], unknown>,
  gestures: {
    "toggle-abs": {
      label: "Toggle ABS",
      intent: "abs.toggle",
      outcome: (ird) => toggleOutcome("ABS", toggleStateOf(ird?.car.absOn)),
    },
  },
  identityLabelScale: 0.24,
};
