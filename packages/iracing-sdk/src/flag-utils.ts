import { RACE_FLAG_LOOKS, type RaceFlag, type RaceFlagLook } from "@iracedeck/app-constants";
import { Flags } from "@iracedeck/iracing-native";

import { hasAnyFlag, hasFlag } from "./utils.js";

/** The bits each multi-bit flag below answers to, built once rather than per check. */
const BLACK_FLAGS = [Flags.Black, Flags.Disqualify] as const;

/** Every yellow-ish bit: a local yellow or a full-course caution, standing or waving. */
export const YELLOW_FLAGS = [Flags.Yellow, Flags.YellowWaving, Flags.Caution, Flags.CautionWaving] as const;

/**
 * Flag definitions in priority order (highest priority first).
 * When multiple flags are active, the first match wins for resolveActiveFlag.
 */
export const FLAG_DEFINITIONS: ReadonlyArray<{ flag: RaceFlag; check: (flags: number) => boolean }> = [
  { flag: "red", check: (f) => hasFlag(f, Flags.Red) },
  { flag: "black", check: (f) => hasAnyFlag(f, BLACK_FLAGS) },
  { flag: "repair", check: (f) => hasFlag(f, Flags.Repair) },
  { flag: "yellow", check: (f) => hasAnyFlag(f, YELLOW_FLAGS) },
  { flag: "blue", check: (f) => hasFlag(f, Flags.Blue) },
  { flag: "white", check: (f) => hasFlag(f, Flags.White) },
  { flag: "checkered", check: (f) => hasFlag(f, Flags.Checkered) },
  { flag: "green", check: (f) => hasFlag(f, Flags.Green) },
];

/**
 * The flags shown, in priority order. iRacing sets blue together with green at
 * a race start, where it isn't a real blue: a faster car approaching never has
 * green beside it. So blue is left out while green is there.
 */
function shownFlags(sessionFlags: number | undefined): RaceFlag[] {
  if (sessionFlags === undefined) return [];

  const shown = FLAG_DEFINITIONS.filter((definition) => definition.check(sessionFlags)).map(({ flag }) => flag);

  return shown.includes("green") ? shown.filter((flag) => flag !== "blue") : shown;
}

/** The highest-priority flag shown in the session flags bitfield, or `null` when none is. */
export function resolveActiveFlag(sessionFlags: number | undefined): RaceFlag | null {
  return shownFlags(sessionFlags)[0] ?? null;
}

/** How every flag shown in the session flags bitfield looks, in priority order. */
export function resolveAllActiveFlags(sessionFlags: number | undefined): RaceFlagLook[] {
  return shownFlags(sessionFlags).map((flag) => RACE_FLAG_LOOKS[flag]);
}
