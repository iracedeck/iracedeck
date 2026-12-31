/** What sets the dial of Cockpit Misc apart (#805): a turn goes through the pages of a dash display. */
import type { SimState } from "@iracedeck/sim-contract";
import z from "zod";

import type { CommandDialBox } from "../../shared/command-action.js";
import type { CommandDialDefinition } from "../../shared/command-dial-surface.js";
import { dialAppearanceFields } from "../../shared/dial-box.js";
import { formatInteger } from "../../shared/setup-view.js";
import { COCKPIT_MISC_DIAL_COMMANDS, COCKPIT_MISC_TURNS } from "./cockpit-misc-commands.js";

type Turned = keyof typeof COCKPIT_MISC_TURNS;

/** What a turn steps. The feedback's strength is the Force Feedback dial's. */
export const TURNED = Object.keys(COCKPIT_MISC_TURNS) as [Turned, ...Turned[]];
const GESTURES = ["toggle-wipers", "trigger-wipers", "in-lap-mode", "report-latency", "none"] as const;

export const DialSettings = z
  .object({
    setting: z.enum(TURNED).default("dash-page-1"),
    // None in every slot: a driver in VR, who can't see the strip, isn't surprised by a press or a touch.
    pressAction: z.enum(GESTURES).default("none"),
    longPressAction: z.enum(GESTURES).default("none"),
    tapAction: z.enum(GESTURES).default("none"),
    longTouchAction: z.enum(GESTURES).default("none"),
    ...dialAppearanceFields,
  })
  .prefault({});

export type DialSettings = z.infer<typeof DialSettings>;

const PAGES: Readonly<
  Record<
    Turned,
    {
      readonly name: string;
      readonly abbr: string;
      readonly color: string;
      readonly read: (car: SimState["car"]) => number | null;
    }
  >
> = {
  "dash-page-1": { name: "Dash Page 1", abbr: "DASH 1", color: "#3498db", read: ({ dashPage1 }) => dashPage1 },
  "dash-page-2": { name: "Dash Page 2", abbr: "DASH 2", color: "#f39c12", read: ({ dashPage2 }) => dashPage2 },
};

export const COCKPIT_MISC_DIAL: CommandDialDefinition<DialSettings> = {
  name: "Cockpit misc",
  nameCard: { line1: "COCKPIT", line2: "MISC", backgroundColor: "#2a2a3a" },
  commands: COCKPIT_MISC_DIAL_COMMANDS,
  turned: ({ setting }) => setting,
  maxStepsPerTurn: 5,
  turnHint: ({ setting }) => `Cycle ${PAGES[setting].name}`,
  gestureLabels: {
    "toggle-wipers": "Toggle Wipers",
    "trigger-wipers": "Trigger Wipers",
    "in-lap-mode": "In-Lap Mode",
    "report-latency": "Report Latency",
  },
};

export const COCKPIT_MISC_BOX: CommandDialBox<DialSettings> = {
  look: ({ setting }) => ({ abbr: PAGES[setting].abbr, color: PAGES[setting].color }),
  value: (ird, { setting }) => formatInteger(ird && PAGES[setting].read(ird.car)),
};
