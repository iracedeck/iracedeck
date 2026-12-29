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
 * The highest-priority flag shown in the session flags bitfield, or `null` when none is.
 */
export function resolveActiveFlag(sessionFlags: number | undefined): RaceFlag | null {
  if (sessionFlags === undefined) return null;

  return FLAG_DEFINITIONS.find((definition) => definition.check(sessionFlags))?.flag ?? null;
}

/**
 * How every flag shown in the session flags bitfield looks, in priority order.
 * Blue is suppressed when green is also active — this combination occurs only
 * at race start (rolling/standing start), not mid-race where blue means a
 * faster car is approaching.
 */
export function resolveAllActiveFlags(sessionFlags: number | undefined): RaceFlagLook[] {
  if (sessionFlags === undefined) return [];

  const shown = FLAG_DEFINITIONS.filter((definition) => definition.check(sessionFlags)).map(({ flag }) => flag);

  // Suppress blue when green is active — green only appears at race start
  // (rolling start moment), and iRacing sets both Green + Blue bits together.
  // Mid-race blue (faster car approaching) never has green set.
  const flags = shown.includes("green") ? shown.filter((flag) => flag !== "blue") : shown;

  return flags.map((flag) => RACE_FLAG_LOOKS[flag]);
}
