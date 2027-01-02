/**
 * What each mode of Pit Quick Actions asks for (#714), declared once: the
 * action, its missing-binding warning, the settings page's status line and the
 * docs all read it. No icons, so the generator of `data/action-comms.json` can
 * import it too.
 */
import { any, type ModeCommands, one } from "@iracedeck/sim-contract";

export const PIT_QUICK_ACTIONS_COMMANDS = {
  "clear-all-checkboxes": one("pit.clearAll"),
  "windshield-tearoff": any("pit.requestTearoff", "pit.cancelTearoff"),
  "request-fast-repair": any("pit.requestFastRepair", "pit.cancelFastRepair"),
  "pit-summary": one("pit.toggleSummary"),
} satisfies Readonly<Record<string, ModeCommands>>;
