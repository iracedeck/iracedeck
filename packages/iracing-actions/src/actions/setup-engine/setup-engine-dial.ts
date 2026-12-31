/**
 * Setup Engine's dial (#798): turning adjusts one engine value. Setup Engine has nothing a press
 * would suit, so it offers no gesture.
 * The rest is every setup action's (`setup-dial-surface.ts`).
 */
import z from "zod";

import { dialAppearanceFields } from "../../shared/dial-box.js";
import { type SetupDialDefinition } from "../../shared/setup-dial-surface.js";
import { SETUP_ENGINE_ADJUSTMENTS, SETUP_ENGINE_DIAL_COMMANDS, SETUP_ENGINE_DIAL_MODES } from "./setup-engine-modes.js";

/** Gesture slots. */
const GESTURE_ACTIONS = ["none"] as const;

/**
 * Dial-surface settings, stored under the `dial` root key of the action settings.
 * All fields default, so a keypad-only instance (or a fresh dial) parses `{}` to a
 * full object.
 */
export const DialSettings = z
  .object({
    setting: z.enum(SETUP_ENGINE_DIAL_MODES).default("engine-power"),
    pressAction: z.enum(GESTURE_ACTIONS).default("none"),
    longPressAction: z.enum(GESTURE_ACTIONS).default("none"),
    tapAction: z.enum(GESTURE_ACTIONS).default("none"),
    longTouchAction: z.enum(GESTURE_ACTIONS).default("none"),
    // Dash-box appearance overrides (colors, issue #811).
    ...dialAppearanceFields,
  })
  .prefault({});

export const SETUP_ENGINE_DIAL: SetupDialDefinition = {
  name: "Setup engine",
  nameCard: { line2: "ENGINE", backgroundColor: "#2a3a1a" },
  adjustments: SETUP_ENGINE_ADJUSTMENTS,
  commands: SETUP_ENGINE_DIAL_COMMANDS,
  modes: {
    "engine-power": { abbr: "POWER", color: "#e74c3c", label: "Engine Power" },
    "throttle-shaping": { abbr: "THR", color: "#3498db", label: "Throttle Shaping" },
    "boost-level": { abbr: "BOOST", color: "#f39c12", label: "Boost Level" },
    "launch-rpm": { abbr: "LAUNCH", color: "#2ecc71", label: "Launch RPM" },
  } satisfies Record<(typeof SETUP_ENGINE_DIAL_MODES)[number], unknown>,
  gestures: {},
  identityLabelScale: 0.24,
};
