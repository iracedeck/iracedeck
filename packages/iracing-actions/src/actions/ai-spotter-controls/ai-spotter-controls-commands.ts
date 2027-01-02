/** What each control of AI Spotter Controls asks for (#714). Imports no icon, so the generator of `action-comms.json` reads it too. */
import { type ModeCommands, one } from "@iracedeck/sim-contract";

export const AI_SPOTTER_COMMANDS = {
  "damage-report": one("spotter.reportDamage"),
  "weather-report": one("spotter.reportWeather"),
  "toggle-report-laps": one("spotter.toggleLapReports"),
  "announce-leader": one("spotter.reportLeader"),
  louder: one("spotter.volume.increase"),
  quieter: one("spotter.volume.decrease"),
  // Cuts the call that is playing: iRacing has no lasting spotter mute (#1015).
  silence: one("spotter.skipCall"),
} as const satisfies Readonly<Record<string, ModeCommands>>;
