/** What each mode of Splits & Reference and each input of its dial asks for (#714). Imports no icon, so the generator of `action-comms.json` reads it too. */
import { all, bySetting, type ModeCommands, one } from "@iracedeck/sim-contract";

/** The modes that ask for one thing, which are the dial's gestures too. */
export const SPLITS_ONE_SHOT_COMMANDS = {
  "toggle-ref-car": one("timing.toggleReferenceCar"),
  "custom-sector-start": one("timing.startCustomSector"),
  "custom-sector-end": one("timing.endCustomSector"),
  "active-reset-set": one("practice.setResetPoint"),
  "active-reset-run": one("practice.returnToResetPoint"),
} as const satisfies Readonly<Record<string, ModeCommands>>;

export const SPLITS_COMMANDS = {
  cycle: bySetting("direction", { next: "timing.nextDelta", previous: "timing.previousDelta" }),
  ...SPLITS_ONE_SHOT_COMMANDS,
} as const satisfies Readonly<Record<string, ModeCommands>>;

/** A turn needs both ways, where a key needs its own. */
export const SPLITS_DIAL_COMMANDS = {
  cycle: all("timing.nextDelta", "timing.previousDelta"),
  ...SPLITS_ONE_SHOT_COMMANDS,
} as const satisfies Readonly<Record<string, ModeCommands>>;
