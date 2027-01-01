/** What each mode of Media Capture asks for (#714). Imports no icon, so the generator of `action-comms.json` reads it too. */
import { type ModeCommands, one } from "@iracedeck/sim-contract";

export const MEDIA_CAPTURE_COMMANDS = {
  "start-stop-video": one("media.toggleVideo"),
  "video-timer": one("media.toggleVideoTimer"),
  // The same as Start / Stop Video: iRacing has one command for both.
  "toggle-video-capture": one("media.toggleVideo"),
  "take-screenshot": one("media.takeScreenshot"),
  "reload-all-textures": one("media.reloadAllTextures"),
  "reload-car-textures": one("media.reloadCarTextures"),
  "take-giant-screenshot": one("media.takeGiantScreenshot"),
} as const satisfies Readonly<Record<string, ModeCommands>>;
