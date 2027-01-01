/** What sets the dial of Force Feedback apart (#802): a turn makes one part of the feedback stronger or weaker. */
import z from "zod";

import type { CommandDialBox } from "../../shared/command-action.js";
import type { CommandDialDefinition } from "../../shared/command-dial-surface.js";
import { dialAppearanceFields } from "../../shared/dial-box.js";
import { FFB_READOUTS, formatFfbReadout } from "../../shared/ffb-readout.js";
import { FORCE_FEEDBACK_DIAL_COMMANDS, FORCE_FEEDBACK_TURNS } from "./force-feedback-commands.js";

type Turned = keyof typeof FORCE_FEEDBACK_TURNS;

export const TURNED = Object.keys(FORCE_FEEDBACK_TURNS) as [Turned, ...Turned[]];
const GESTURES = ["auto-ffb", "none"] as const;

export const DialSettings = z
  .object({
    setting: z.enum(TURNED).default("ffb-force"),
    // None in every slot: Auto FFB overwrites the force the user has tuned (#802).
    pressAction: z.enum(GESTURES).default("none"),
    longPressAction: z.enum(GESTURES).default("none"),
    tapAction: z.enum(GESTURES).default("none"),
    longTouchAction: z.enum(GESTURES).default("none"),
    // What the FFB Force readout shows (#1451). A catch of its own: a value from a newer version falls back to Nm
    // and leaves the gestures and colours, which the catch round the whole `dial` would reset.
    ffbReadout: z.enum(FFB_READOUTS).default("max-force").catch("max-force"),
    ...dialAppearanceFields,
  })
  .prefault({});

export type DialSettings = z.infer<typeof DialSettings>;

const NAMES: Readonly<Record<Turned, string>> = {
  "ffb-force": "FFB Force",
  "wheel-lfe": "Wheel LFE",
  "bass-shaker-lfe": "Bass Shaker LFE",
};

const LOOKS: Readonly<Record<Turned, { readonly abbr: string; readonly color: string }>> = {
  "ffb-force": { abbr: "FFB", color: "#4fc3f7" },
  "wheel-lfe": { abbr: "WHEEL", color: "#2ecc71" },
  "bass-shaker-lfe": { abbr: "SHAKER", color: "#9b59b6" },
};

export const FORCE_FEEDBACK_DIAL: CommandDialDefinition<DialSettings> = {
  name: "Force feedback",
  nameCard: { line1: "FORCE", line2: "FEEDBACK", backgroundColor: "#2a2a4a" },
  commands: FORCE_FEEDBACK_DIAL_COMMANDS,
  turned: ({ setting }) => setting,
  maxStepsPerTurn: 5,
  turnHint: ({ setting }) => `Adjust ${NAMES[setting]}`,
  gestureLabels: { "auto-ffb": "Auto FFB" },
};

export const FORCE_FEEDBACK_BOX: CommandDialBox<DialSettings> = {
  look: ({ setting }) => ({ ...LOOKS[setting], identityLabelScale: 0.24 }),
  // The effects have no reading, so their box shows a name alone.
  value: (ird, { setting, ffbReadout }) =>
    setting === "ffb-force" ? formatFfbReadout(ird?.car.steeringMaxForce, ffbReadout) : "",
};
