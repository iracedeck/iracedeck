/**
 * Setup Fuel's dial (#797): turning adjusts the fuel mixture or the fuel cut in the car (the
 * pit stop's fuel is Fuel Service's dial, #759), and pressing can toggle the full
 * course yellow mode. That toggle shows no preview: no sim reports its state.
 * The rest is every setup action's (`setup-dial-surface.ts`).
 */
import z from "zod";

import { dialAppearanceFields } from "../../shared/dial-box.js";
import { type SetupDialDefinition } from "../../shared/setup-dial-surface.js";
import { SETUP_FUEL_ADJUSTMENTS, SETUP_FUEL_DIAL_COMMANDS, SETUP_FUEL_DIAL_MODES } from "./setup-fuel-modes.js";

/** Gesture slots. `toggle-fcy` asks for what the keypad's FCY Mode Toggle asks for. */
const GESTURE_ACTIONS = ["toggle-fcy", "none"] as const;

/**
 * Dial-surface settings, stored under the `dial` root key of the action settings.
 * All fields default, so a keypad-only instance (or a fresh dial) parses `{}` to a
 * full object.
 */
export const DialSettings = z
  .object({
    setting: z.enum(SETUP_FUEL_DIAL_MODES).default("fuel-mixture"),
    pressAction: z.enum(GESTURE_ACTIONS).default("none"),
    longPressAction: z.enum(GESTURE_ACTIONS).default("none"),
    tapAction: z.enum(GESTURE_ACTIONS).default("none"),
    longTouchAction: z.enum(GESTURE_ACTIONS).default("none"),
    // Dash-box appearance overrides (colors, issue #811).
    ...dialAppearanceFields,
  })
  .prefault({});

export const SETUP_FUEL_DIAL: SetupDialDefinition = {
  name: "Setup fuel",
  nameCard: { line2: "FUEL", backgroundColor: "#1a2a3a" },
  adjustments: SETUP_FUEL_ADJUSTMENTS,
  commands: SETUP_FUEL_DIAL_COMMANDS,
  modes: {
    "fuel-mixture": { abbr: "MIX", color: "#e67e22", label: "Fuel Mixture" },
    "fuel-cut-position": { abbr: "CUT", color: "#3498db", label: "Fuel Cut" },
  } satisfies Record<(typeof SETUP_FUEL_DIAL_MODES)[number], unknown>,
  gestures: {
    "toggle-fcy": {
      label: "Toggle FCY",
      intent: "engine.toggleFullCourseYellowMode",
    },
  },
  identityLabelScale: 0.24,
};
