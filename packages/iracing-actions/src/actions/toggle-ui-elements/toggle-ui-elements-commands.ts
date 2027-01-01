/** What each element of Toggle UI Elements asks for (#714). Imports no icon, so the generator of `action-comms.json` reads it too. */
import { type ModeCommands, one } from "@iracedeck/sim-contract";

export const TOGGLE_UI_COMMANDS = {
  "dash-box": one("interface.toggleDashBox"),
  "speed-gear-pedals": one("interface.toggleInputs"),
  "radio-display": one("interface.toggleRadio"),
  "fps-network-display": one("interface.toggleSystemMeters"),
  "weather-radar": one("interface.toggleWeatherRadar"),
  "virtual-mirror": one("interface.toggleVirtualMirror"),
  "ui-edit-mode": one("interface.toggleEditMode"),
  "driving-line": one("interface.toggleDrivingLine"),
  "minimal-drive-ui": one("interface.toggleMinimal"),
  // A legacy element, which Splits & Reference offers now.
  "display-ref-car": one("timing.toggleReferenceCar"),
  "replay-ui": one("interface.toggleReplayControls"),
} as const satisfies Readonly<Record<string, ModeCommands>>;
