/** What sets the dial of View Adjustment apart (#806): a turn steps one part of the view. */
import type { SettingsWriter } from "@iracedeck/deck-core";
import z from "zod";

import type { CommandDialBox } from "../../shared/command-action.js";
import {
  type CommandDialContext,
  type CommandDialDefinition,
  CommandDialSurface,
} from "../../shared/command-dial-surface.js";
import { dialAppearanceFields } from "../../shared/dial-box.js";
import { bringPointerToSim } from "../../shared/mouse-to-sim.js";
import { VIEW_ADJUSTMENT_COMMANDS, VIEW_ADJUSTMENT_TURNS } from "./view-adjustment-commands.js";

type Turned = keyof typeof VIEW_ADJUSTMENT_TURNS;

/** What a turn steps. Recentering has no direction, so it is a gesture. */
export const TURNED = Object.keys(VIEW_ADJUSTMENT_TURNS) as [Turned, ...Turned[]];
const GESTURES = ["recenter-vr", "mouse-to-sim", "none"] as const;

export const DialSettings = z
  .object({
    setting: z.enum(TURNED).default("fov"),
    // Recentering is safe without looking (#806). The other slots default to None: a driver in VR, who can't see
    // the strip, isn't surprised by a touch.
    pressAction: z.enum(GESTURES).default("recenter-vr"),
    longPressAction: z.enum(GESTURES).default("none"),
    tapAction: z.enum(GESTURES).default("none"),
    longTouchAction: z.enum(GESTURES).default("none"),
    ...dialAppearanceFields,
  })
  .prefault({});

export type DialSettings = z.infer<typeof DialSettings>;

const NAMES: Readonly<Record<Turned, string>> = {
  fov: "FOV",
  horizon: "Horizon",
  "driver-height": "Driver Height",
  "ui-size": "UI Size",
};

const LOOKS: Readonly<Record<Turned, { readonly abbr: string; readonly color: string }>> = {
  fov: { abbr: "FOV", color: "#3498db" },
  horizon: { abbr: "HORIZON", color: "#2ecc71" },
  "driver-height": { abbr: "HEIGHT", color: "#f39c12" },
  "ui-size": { abbr: "UI SIZE", color: "#9b59b6" },
};

export const VIEW_ADJUSTMENT_DIAL: CommandDialDefinition<DialSettings> = {
  name: "View adjustment",
  nameCard: { line1: "VIEW", line2: "ADJUST", backgroundColor: "#1a2a3a" },
  commands: { ...VIEW_ADJUSTMENT_TURNS, "recenter-vr": VIEW_ADJUSTMENT_COMMANDS["recenter-vr"] },
  turned: ({ setting }) => setting,
  maxStepsPerTurn: 5,
  turnHint: ({ setting }) => `Adjust ${NAMES[setting]}`,
  gestureLabels: { "recenter-vr": "Recenter VR", "mouse-to-sim": "Mouse to Sim" },
};

/** The sim tells none of these, so the box shows a name alone. */
export const VIEW_ADJUSTMENT_BOX: CommandDialBox<DialSettings> = {
  look: ({ setting }) => ({ ...LOOKS[setting], identityLabelScale: 0.24 }),
};

/** One of the gestures moves the pointer instead of asking the sim for anything. */
export class ViewDial extends CommandDialSurface<DialSettings> {
  protected override async runGesture(
    ctx: CommandDialContext<DialSettings>,
    gesture: string,
    write: SettingsWriter,
  ): Promise<void> {
    if (gesture === "mouse-to-sim") bringPointerToSim(this.host.logger);
    else await super.runGesture(ctx, gesture, write);
  }
}
