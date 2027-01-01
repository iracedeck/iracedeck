/**
 * Which tires a Toggle Tires key asks for: the ones it is set to, or more of
 * them where the car's pit crew can't change one alone.
 */
import type { PitState, TireChangeGranularity } from "@iracedeck/sim-contract";

import type { TireCorner, TireServiceSettings } from "./tire-service-settings.js";

/** Whether each tire is one of a set. */
export type TireSet = Readonly<Record<TireCorner, boolean>>;

/** All four corners, in the canonical order coerced tire sets come out in. */
const ALL_TIRES: readonly TireCorner[] = ["lf", "rf", "lr", "rr"];

/** The other corner on the same side of the car. */
const SIDE_PAIR: Record<TireCorner, TireCorner> = { lf: "lr", lr: "lf", rf: "rr", rr: "rf" };

/** The tires the next stop changes now; one the sim doesn't say is not. */
export function requestedTires(pit: PitState | undefined): TireSet {
  return {
    lf: pit?.leftFrontTireRequested === true,
    rf: pit?.rightFrontTireRequested === true,
    lr: pit?.leftRearTireRequested === true,
    rr: pit?.rightRearTireRequested === true,
  };
}

/**
 * @internal Exported for testing
 *
 * Expands a requested tire set to what the car's pit crew can change (#954).
 *
 * - `"corner"` or `null` (unknown): the set is left as requested — the finest
 *   level wins, and when the telemetry says nothing the request goes out as it
 *   always did.
 * - `"side"`: every requested corner brings its side pair (LF↔LR, RF↔RR).
 * - `"all"`: any non-empty set becomes all four.
 *
 * An empty set stays empty. A coerced set comes out in the canonical LF, RF,
 * LR, RR order, so on a coarse car it is always all four, left or right, and
 * the macro built from it is always one of the `#!t` / `#!l` / `#!r` shorthands.
 */
export function coerceTireRequest(
  tires: readonly TireCorner[],
  granularity: TireChangeGranularity | null,
): TireCorner[] {
  if (tires.length === 0 || granularity === null || granularity === "corner") return [...tires];

  if (granularity === "all") return [...ALL_TIRES];

  const expanded = new Set<TireCorner>();

  for (const tire of tires) {
    expanded.add(tire);
    expanded.add(SIDE_PAIR[tire]);
  }

  return ALL_TIRES.filter((t) => expanded.has(t));
}

/** Whether two tire sets hold the same corners, ignoring order and duplicates. */
export function sameTireSet(a: readonly TireCorner[], b: readonly TireCorner[]): boolean {
  const setA = new Set(a);
  const setB = new Set(b);

  return setA.size === setB.size && [...setA].every((t) => setB.has(t));
}

/**
 * @internal Exported for testing
 *
 * Check if all four tires are selected.
 */
export function areAllTiresOn(settings: Pick<TireServiceSettings, "tires">): boolean {
  return new Set(settings.tires).size === 4;
}

/**
 * @internal Exported for testing
 *
 * Check if exactly the left-side tires (LF + LR) are selected.
 */
export function areLeftTiresOn(settings: Pick<TireServiceSettings, "tires">): boolean {
  return settings.tires.length === 2 && settings.tires.includes("lf") && settings.tires.includes("lr");
}

/**
 * @internal Exported for testing
 *
 * Check if exactly the right-side tires (RF + RR) are selected.
 */
export function areRightTiresOn(settings: Pick<TireServiceSettings, "tires">): boolean {
  return settings.tires.length === 2 && settings.tires.includes("rf") && settings.tires.includes("rr");
}

/**
 * @internal Exported for testing
 *
 * Check if the current tire change flags exactly match the configured tires.
 */
export function doCurrentTiresMatch(settings: Pick<TireServiceSettings, "tires">, tireState: TireSet): boolean {
  const configured = new Set(settings.tires);

  return (
    tireState.lf === configured.has("lf") &&
    tireState.rf === configured.has("rf") &&
    tireState.lr === configured.has("lr") &&
    tireState.rr === configured.has("rr")
  );
}

/**
 * @internal Exported for testing
 *
 * Builds a pit macro string to toggle the configured tires.
 * Uses shorthand macros (#!t, #!l, #!r) when tires match a recognized group pattern.
 * Returns null if no tires are configured.
 */
export function buildTireToggleMacro(settings: Pick<TireServiceSettings, "tires">): string | null {
  if (areAllTiresOn(settings)) return "#!t";

  if (areLeftTiresOn(settings)) return "#!l";

  if (areRightTiresOn(settings)) return "#!r";

  const parts = settings.tires.map((t) => `!${t}`);

  return parts.length > 0 ? `#${parts.join(" ")}` : null;
}
