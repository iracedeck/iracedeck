/** What each mode of Force Feedback and each input of its dial asks for (#714). Imports no icon, so the generator of `action-comms.json` reads it too. */
import { all, bySetting, type ModeCommands, one } from "@iracedeck/sim-contract";

export const FORCE_FEEDBACK_COMMANDS = {
  "auto-compute-ffb-force": one("forceFeedback.autoCompute"),
  "ffb-force": bySetting("direction", {
    increase: "forceFeedback.strength.increase",
    decrease: "forceFeedback.strength.decrease",
  }),
  "wheel-lfe": bySetting("direction", {
    increase: "forceFeedback.wheelEffects.increase",
    decrease: "forceFeedback.wheelEffects.decrease",
  }),
  "bass-shaker-lfe": bySetting("direction", {
    increase: "forceFeedback.bassShakerEffects.increase",
    decrease: "forceFeedback.bassShakerEffects.decrease",
  }),
} as const satisfies Readonly<Record<string, ModeCommands>>;

/** A turn needs both ways, where a key needs its own. */
export const FORCE_FEEDBACK_TURNS = {
  "ffb-force": all("forceFeedback.strength.increase", "forceFeedback.strength.decrease"),
  "wheel-lfe": all("forceFeedback.wheelEffects.increase", "forceFeedback.wheelEffects.decrease"),
  "bass-shaker-lfe": all("forceFeedback.bassShakerEffects.increase", "forceFeedback.bassShakerEffects.decrease"),
} as const satisfies Readonly<Record<string, ModeCommands>>;

export const FORCE_FEEDBACK_DIAL_COMMANDS = {
  ...FORCE_FEEDBACK_TURNS,
  "auto-ffb": one("forceFeedback.autoCompute"),
} as const satisfies Readonly<Record<string, ModeCommands>>;
