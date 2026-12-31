/** What each mode of Telemetry Control asks for (#714). Imports no icon, so the generator of `action-comms.json` reads it too. */
import { type ModeCommands, one } from "@iracedeck/sim-contract";

/** The two modes left out ask the sim for nothing: Take Snapshot and Capture CPU Profile write iRaceDeck's own files. */
export const TELEMETRY_CONTROL_COMMANDS = {
  "toggle-logging": one("telemetry.toggleLogging"),
  "mark-event": one("telemetry.markEvent"),
  "start-recording": one("telemetry.startRecording"),
  "stop-recording": one("telemetry.stopRecording"),
  "restart-recording": one("telemetry.restartRecording"),
} as const satisfies Readonly<Record<string, ModeCommands>>;
