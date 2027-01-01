/**
 * What the modes of a setup action ask the sim for, and the value of the car
 * each is about (#714). One table of adjustments per action, which its keys,
 * its dial and `action-comms.json` all read. Imports no icon, so the generator
 * of that file can load it.
 */
import type { UnitSystem } from "@iracedeck/app-constants";
import { all, bySetting, type ModeCommands, type PlainIntent, type SimState } from "@iracedeck/sim-contract";

import type { ViewReading, ViewSettingId } from "./setup-view.js";

export type AdjustDirection = "increase" | "decrease";

/** What an intent that steps something is called without its direction: `brakes.bias`. */
type StepBase = PlainIntent extends infer Intent ? (Intent extends `${infer Base}.increase` ? Base : never) : never;

/** One thing on the car that is stepped up and down. */
export interface SetupAdjustment {
  /** What moves it one step. */
  readonly steps: Readonly<Record<AdjustDirection, PlainIntent>>;
  /** The mode that shows its value, or none when no sim reports one. */
  readonly view?: ViewSettingId;
  /** The value, in the contract's own unit. */
  readonly level?: (ird: SimState) => number | null;
}

/** An action's adjustments, by the mode each is chosen with. */
export type SetupAdjustments = Readonly<Record<string, SetupAdjustment>>;

/** The adjustment `base` names, with the mode that shows its value where it has one. */
export function adjustment(base: StepBase, view?: ViewSettingId, level?: SetupAdjustment["level"]): SetupAdjustment {
  return {
    steps: { increase: `${base}.increase` as PlainIntent, decrease: `${base}.decrease` as PlainIntent },
    view,
    level,
  };
}

/** The adjustment a mode steps or shows; `undefined` for a mode that does something else. */
export function adjustmentOf(adjustments: SetupAdjustments, setting: string): SetupAdjustment | undefined {
  return adjustments[setting] ?? Object.values(adjustments).find(({ view }) => view === setting);
}

/** A turn of the dial, or a View key's short and long press. */
const bothWays = ({ steps }: SetupAdjustment): ModeCommands => all(steps.increase, steps.decrease);
/** The way the key's own direction says. */
const oneWay = ({ steps }: SetupAdjustment): ModeCommands => bySetting("direction", steps);

function commandsOf<Mode extends string>(
  modes: readonly Mode[],
  adjustments: SetupAdjustments,
  others: Readonly<Record<string, ModeCommands>>,
  ofAdjustment: (mode: Mode, its: SetupAdjustment) => ModeCommands,
): Readonly<Record<Mode, ModeCommands>> {
  const commands = modes.map((mode) => {
    const its = adjustmentOf(adjustments, mode);
    const command = others[mode] ?? (its && ofAdjustment(mode, its));

    if (!command) throw new Error(`Setup mode "${mode}" asks for nothing: add it to the action's adjustments`);

    return [mode, command] as const;
  });

  return Object.fromEntries(commands) as Record<Mode, ModeCommands>;
}

/** What each mode of the key asks for: `others` for the ones that step nothing. */
export function setupKeyCommands<Mode extends string>(
  modes: readonly Mode[],
  adjustments: SetupAdjustments,
  others: Readonly<Record<string, ModeCommands>> = {},
): Readonly<Record<Mode, ModeCommands>> {
  return commandsOf(modes, adjustments, others, (mode, its) => (mode === its.view ? bothWays(its) : oneWay(its)));
}

/** What a turn of the dial asks for, for each setting it can turn. */
export function setupDialCommands<Mode extends string>(
  modes: readonly Mode[],
  adjustments: SetupAdjustments,
): Readonly<Record<Mode, ModeCommands>> {
  return commandsOf(modes, adjustments, {}, (_mode, its) => bothWays(its));
}

/** The driver's choice of units: `auto` follows the sim's own (#953). */
export type UnitsPreference = "auto" | UnitSystem;

/** What the car reports for an adjustment, and the units to show it in. */
export function readingOf(
  ird: SimState | null,
  its: SetupAdjustment | undefined,
  units: UnitsPreference = "auto",
): ViewReading {
  return {
    value: (ird && its?.level?.(ird)) ?? null,
    unitSystem: units === "auto" ? (ird?.display.unitSystem ?? "metric") : units,
  };
}
