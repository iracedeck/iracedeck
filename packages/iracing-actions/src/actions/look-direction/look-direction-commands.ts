/** What each direction of Look Direction asks for (#714). Imports no icon, so the generator of `action-comms.json` reads it too. */
import { type ModeCommands, one } from "@iracedeck/sim-contract";

export const LOOK_DIRECTION_COMMANDS = {
  "look-left": one("view.lookLeft"),
  "look-right": one("view.lookRight"),
  "look-up": one("view.lookUp"),
  "look-down": one("view.lookDown"),
} as const satisfies Readonly<Record<string, ModeCommands>>;
