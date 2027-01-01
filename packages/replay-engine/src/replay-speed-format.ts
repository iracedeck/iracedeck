/** How the engine writes a replay speed in its log. */
import { formatPlaybackSpeed } from "@iracedeck/app-constants";

import { speedMultiplier } from "./replay-jump-speed.js";

/** A speed in iRacing's units as text (`formatPlaybackSpeed`). */
export function formatSpeedDisplay(speed: number, slowMotion: boolean): string {
  return formatPlaybackSpeed(speedMultiplier({ speed, slowMotion }));
}
