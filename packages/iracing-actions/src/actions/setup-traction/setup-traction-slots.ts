/**
 * Setup Traction's four TC slots (#714): what each mode asks the sim for, and
 * the level each slot is at. Imports no icon, so the generator of
 * `action-comms.json` reads it too.
 */
import { all, bySetting, type CarState, type ModeCommands, one, type SimState } from "@iracedeck/sim-contract";

import type { ViewReading } from "../../shared/setup-view.js";

export const TC_SLOTS = ["tc-slot-1", "tc-slot-2", "tc-slot-3", "tc-slot-4"] as const;
export type TcSlot = (typeof TC_SLOTS)[number];

export type AdjustDirection = "increase" | "decrease";

/** What turns traction control on and off. */
export const TC_TOGGLE = "tractionControl.toggle" as const;

/** What moves a slot one step. */
export const SLOT_STEPS = {
  "tc-slot-1": { increase: "tractionControl.slot1.increase", decrease: "tractionControl.slot1.decrease" },
  "tc-slot-2": { increase: "tractionControl.slot2.increase", decrease: "tractionControl.slot2.decrease" },
  "tc-slot-3": { increase: "tractionControl.slot3.increase", decrease: "tractionControl.slot3.decrease" },
  "tc-slot-4": { increase: "tractionControl.slot4.increase", decrease: "tractionControl.slot4.decrease" },
} as const;

const SLOT_LEVELS = {
  "tc-slot-1": "tractionControl1",
  "tc-slot-2": "tractionControl2",
  "tc-slot-3": "tractionControl3",
  "tc-slot-4": "tractionControl4",
} as const satisfies Readonly<Record<TcSlot, keyof CarState>>;

/** A slot stepped both ways: a turn of the dial, or a View key's short and long press. */
const bothWays = (slot: TcSlot): ModeCommands => all(SLOT_STEPS[slot].increase, SLOT_STEPS[slot].decrease);
/** A slot stepped the way the key's own direction says. */
const oneWay = (slot: TcSlot): ModeCommands => bySetting("direction", SLOT_STEPS[slot]);

/** What each mode of the key asks for. */
export const SETUP_TRACTION_COMMANDS = {
  "view-tc-slot-1": bothWays("tc-slot-1"),
  "view-tc-slot-2": bothWays("tc-slot-2"),
  "view-tc-slot-3": bothWays("tc-slot-3"),
  "view-tc-slot-4": bothWays("tc-slot-4"),
  "tc-toggle": one(TC_TOGGLE),
  "tc-slot-1": oneWay("tc-slot-1"),
  "tc-slot-2": oneWay("tc-slot-2"),
  "tc-slot-3": oneWay("tc-slot-3"),
  "tc-slot-4": oneWay("tc-slot-4"),
} as const satisfies Readonly<Record<string, ModeCommands>>;

/** What a turn of the dial asks for, per rotation setting, and its one gesture. */
export const SETUP_TRACTION_DIAL_COMMANDS = {
  "tc-slot-1": bothWays("tc-slot-1"),
  "tc-slot-2": bothWays("tc-slot-2"),
  "tc-slot-3": bothWays("tc-slot-3"),
  "tc-slot-4": bothWays("tc-slot-4"),
  "toggle-tc": one(TC_TOGGLE),
} as const satisfies Readonly<Record<string, ModeCommands>>;

/** The slot a mode of the key is about, its View included; `undefined` for the toggle. */
export function slotOf(setting: keyof typeof SETUP_TRACTION_COMMANDS): TcSlot | undefined {
  return TC_SLOTS.find((slot) => setting === slot || setting === `view-${slot}`);
}

/** The slot's level as the car reports it. A level has no unit, so either unit system will do. */
export function slotReading(ird: SimState | null, slot: TcSlot): ViewReading {
  return { value: ird?.car[SLOT_LEVELS[slot]] ?? null, unitSystem: "metric" };
}
