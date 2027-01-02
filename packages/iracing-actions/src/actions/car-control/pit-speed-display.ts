/** The pit road's speed limit as the Pit Speed Limiter key draws it (#1476). */
import type { UnitSystem } from "@iracedeck/app-constants";
import z from "zod";

/** The limit the key shows, in km/h, before a session gives one. */
const DEFAULT_LIMIT_KMH = 80;

const KMH_PER_MPS = 3.6;

/** Exact, by the definition of the mile. */
const KMH_PER_MPH = 1.609344;

/** @internal Exported for testing */
export const PIT_SPEED_UNIT_OPTIONS = ["auto", "kmh", "mph"] as const;

export type PitSpeedUnit = (typeof PIT_SPEED_UNIT_OPTIONS)[number];

/**
 * The key's Unit setting. A value this version does not know, one a later
 * version adds, reads as `auto`: failing the parse would reset the key's other
 * settings.
 */
export const PitSpeedUnitField = z.enum(PIT_SPEED_UNIT_OPTIONS).default("auto").catch("auto");

/**
 * The whole number the key draws for a limit in m/s. Only the result is
 * rounded: a limit of 45 mph is published as 72.42 km/h, which is 44.9997 mph
 * and must draw `45`. `auto` follows the units the sim shows.
 */
export function displayedPitSpeedLimit(
  limit: number | null,
  unit: PitSpeedUnit,
  unitSystem: UnitSystem | null | undefined,
): number {
  const kmh = limit === null ? DEFAULT_LIMIT_KMH : limit * KMH_PER_MPS;
  const isInMiles = unit === "mph" || (unit === "auto" && unitSystem === "imperial");

  return Math.round(isInMiles ? kmh / KMH_PER_MPH : kmh);
}
