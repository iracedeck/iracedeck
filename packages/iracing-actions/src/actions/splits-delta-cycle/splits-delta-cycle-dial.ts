/** What sets the dial of Splits & Reference apart (#807): a turn cycles the splits and delta displays, and there is nothing else to turn. */
import z from "zod";

import type { CommandDialBox } from "../../shared/command-action.js";
import type { CommandDialDefinition } from "../../shared/command-dial-surface.js";
import { dialAppearanceFields } from "../../shared/dial-box.js";
import { SPLITS_DIAL_COMMANDS, SPLITS_ONE_SHOT_COMMANDS } from "./splits-delta-cycle-commands.js";

/** Every mode of a key but `cycle`, each as a momentary press: a dial's press is told from a long one when it ends, so none lasts. */
const ONE_SHOTS = Object.keys(SPLITS_ONE_SHOT_COMMANDS) as (keyof typeof SPLITS_ONE_SHOT_COMMANDS)[];
const GESTURES = [...ONE_SHOTS, "none"] as const;

/** Worded as the settings page's Mode dropdown. */
const GESTURE_LABELS: Readonly<Record<(typeof ONE_SHOTS)[number], string>> = {
  "toggle-ref-car": "Toggle Reference Car",
  "custom-sector-start": "Custom Sector Start",
  "custom-sector-end": "Custom Sector End",
  "active-reset-set": "Set Active Reset Point",
  "active-reset-run": "Reset to Start Point",
};

export const DialSettings = z
  .object({
    // The reference car goes with cycling, and showing it surprises nobody. The other slots default to None:
    // a driver in VR, who can't see the strip, isn't surprised by a touch.
    pressAction: z.enum(GESTURES).default("toggle-ref-car"),
    longPressAction: z.enum(GESTURES).default("none"),
    tapAction: z.enum(GESTURES).default("none"),
    longTouchAction: z.enum(GESTURES).default("none"),
    ...dialAppearanceFields,
  })
  .prefault({});

export type DialSettings = z.infer<typeof DialSettings>;

export const SPLITS_DIAL: CommandDialDefinition<DialSettings> = {
  name: "Splits & Reference",
  nameCard: { line1: "SPLITS", line2: "DELTA", backgroundColor: "#412244" },
  commands: SPLITS_DIAL_COMMANDS,
  turned: () => "cycle",
  maxStepsPerTurn: 5,
  turnHint: () => "Cycle splits / delta mode",
  gestureLabels: GESTURE_LABELS,
};

/** No sim tells which display is on, so the box shows a name alone. */
export const SPLITS_BOX: CommandDialBox<DialSettings> = {
  look: () => ({ abbr: "DELTA", color: "#9b59b6" }),
};
