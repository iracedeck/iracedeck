/**
 * Setup Hybrid's dial (#796): turning adjusts one MGU-K value. Setup Hybrid has nothing a press
 * would suit, so it offers no gesture; its held modes stay the keypad's.
 * The rest is every setup action's (`setup-dial-surface.ts`).
 */
import z from "zod";

import { dialAppearanceFields } from "../../shared/dial-box.js";
import { type SetupDialDefinition } from "../../shared/setup-dial-surface.js";
import { SETUP_HYBRID_ADJUSTMENTS, SETUP_HYBRID_DIAL_COMMANDS, SETUP_HYBRID_DIAL_MODES } from "./setup-hybrid-modes.js";

/** Gesture slots. */
const GESTURE_ACTIONS = ["none"] as const;

/**
 * Dial-surface settings, stored under the `dial` root key of the action settings.
 * All fields default, so a keypad-only instance (or a fresh dial) parses `{}` to a
 * full object.
 */
export const DialSettings = z
  .object({
    setting: z.enum(SETUP_HYBRID_DIAL_MODES).default("mguk-deploy-mode"),
    pressAction: z.enum(GESTURE_ACTIONS).default("none"),
    longPressAction: z.enum(GESTURE_ACTIONS).default("none"),
    tapAction: z.enum(GESTURE_ACTIONS).default("none"),
    longTouchAction: z.enum(GESTURE_ACTIONS).default("none"),
    // Dash-box appearance overrides (colors, issue #811).
    ...dialAppearanceFields,
  })
  .prefault({});

export const SETUP_HYBRID_DIAL: SetupDialDefinition = {
  name: "Setup hybrid",
  nameCard: { line2: "HYBRID", backgroundColor: "#2a1a3a" },
  adjustments: SETUP_HYBRID_ADJUSTMENTS,
  commands: SETUP_HYBRID_DIAL_COMMANDS,
  modes: {
    "mguk-deploy-mode": { abbr: "DEPLOY", color: "#3498db", label: "Deploy Mode" },
    "mguk-regen-gain": { abbr: "REGEN", color: "#2ecc71", label: "Regen Gain" },
    "mguk-fixed-deploy": { abbr: "FIXED", color: "#9b59b6", label: "Fixed Deploy" },
  } satisfies Record<(typeof SETUP_HYBRID_DIAL_MODES)[number], unknown>,
  gestures: {},
  identityLabelScale: 0.24,
};
