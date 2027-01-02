/** What each mode of Cockpit Misc and each input of its dial asks for (#714). Imports no icon, so the generator of `action-comms.json` reads it too. */
import { all, bySetting, type ModeCommands, one } from "@iracedeck/sim-contract";

export const COCKPIT_MISC_COMMANDS = {
  "toggle-wipers": one("controls.toggleWipers"),
  "trigger-wipers": one("controls.triggerWipers"),
  "ffb-max-force": bySetting("direction", {
    increase: "forceFeedback.strength.increase",
    decrease: "forceFeedback.strength.decrease",
  }),
  "report-latency": one("session.reportLatency"),
  "dash-page-1": bySetting("direction", {
    increase: "controls.dashPage1.increase",
    decrease: "controls.dashPage1.decrease",
  }),
  "dash-page-2": bySetting("direction", {
    increase: "controls.dashPage2.increase",
    decrease: "controls.dashPage2.decrease",
  }),
  "in-lap-mode": one("controls.toggleInLapMode"),
} as const satisfies Readonly<Record<string, ModeCommands>>;

/** A turn needs both ways, where a key needs its own. */
export const COCKPIT_MISC_TURNS = {
  "dash-page-1": all("controls.dashPage1.increase", "controls.dashPage1.decrease"),
  "dash-page-2": all("controls.dashPage2.increase", "controls.dashPage2.decrease"),
} as const satisfies Readonly<Record<string, ModeCommands>>;

/** A dial's gestures ask for what the keys of the same name do. */
export const COCKPIT_MISC_DIAL_COMMANDS = {
  ...COCKPIT_MISC_TURNS,
  "toggle-wipers": COCKPIT_MISC_COMMANDS["toggle-wipers"],
  "trigger-wipers": COCKPIT_MISC_COMMANDS["trigger-wipers"],
  "in-lap-mode": COCKPIT_MISC_COMMANDS["in-lap-mode"],
  "report-latency": COCKPIT_MISC_COMMANDS["report-latency"],
} as const;
