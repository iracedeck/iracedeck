/**
 * What Replay Markers asks of the sim (#714). Imports no icon, so the generator
 * of `action-comms.json` reads it too. Adding and deleting a marker are not
 * here: iRaceDeck keeps the markers, and the sim hears nothing of either.
 */
import { all, type ModeCommands, one } from "@iracedeck/sim-contract";

export const REPLAY_MARKERS_COMMANDS = {
  next: one("replay.nextMarker"),
  previous: one("replay.previousMarker"),
} as const satisfies Readonly<Record<string, ModeCommands>>;

/** What a turn of the dial asks for, clockwise first. */
export const REPLAY_MARKERS_DIAL_COMMANDS = {
  step: all("replay.nextMarker", "replay.previousMarker"),
} as const satisfies Readonly<Record<string, ModeCommands>>;
