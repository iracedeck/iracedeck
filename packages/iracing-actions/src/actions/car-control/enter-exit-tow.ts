/**
 * What the one key for getting in and out of the car does right now, and how it
 * looks: like the button iRacing itself shows there (#632).
 */
import enterCarIcon from "@iracedeck/icons/car-control/enter-car.svg";
import exitCarIcon from "@iracedeck/icons/car-control/exit-car.svg";
import resetToPitsIcon from "@iracedeck/icons/car-control/reset-to-pits.svg";
import sessionGridIcon from "@iracedeck/icons/car-control/session-grid.svg";
import sessionQualifyIcon from "@iracedeck/icons/car-control/session-qualify.svg";
import sessionRaceIcon from "@iracedeck/icons/car-control/session-race.svg";
import towIcon from "@iracedeck/icons/car-control/tow.svg";
import type { SimState } from "@iracedeck/sim-contract";

import type { KeyFace } from "../../shared/static-key.js";

// The state decides these backgrounds; no colour the user picks replaces them.
const GREEN = "#0fa30f";
const BLUE = "#1f5fd6";
const PURPLE = "#9013f5";
const RED = "#ff0000";

export type EnterExitTowState = "enter-car" | "exit-car" | "reset-to-pits" | "tow";

export function enterExitTowState(ird: SimState | null): EnterExitTowState {
  if (!ird?.car.isDriverIn) return "enter-car";

  if (ird.car.isInPitStall) return "exit-car";

  return ird.session.kind === "race" ? "tow" : "reset-to-pits";
}

export interface EnterExitTowFace extends KeyFace {
  /** `null` for the key's own. */
  readonly background: string | null;
}

/** Everything the key can show: what it does in the car, or the session a press gets into. */
const FACES = {
  "exit-car": { iconSvg: exitCarIcon, title: "EXIT", background: RED },
  "reset-to-pits": { iconSvg: resetToPitsIcon, title: "RESET", background: RED },
  tow: { iconSvg: towIcon, title: "TOW", background: RED },
  test: { iconSvg: enterCarIcon, title: "TEST", background: GREEN },
  practice: { iconSvg: enterCarIcon, title: "PRACTICE", background: BLUE },
  qualifying: { iconSvg: sessionQualifyIcon, title: "QUALIFY", background: PURPLE },
  grid: { iconSvg: sessionGridIcon, title: "GRID", background: GREEN },
  race: { iconSvg: sessionRaceIcon, title: "RACE", background: GREEN },
  "unknown-session": { iconSvg: enterCarIcon, title: "DRIVE", background: null },
} as const satisfies Readonly<Record<string, EnterExitTowFace>>;

export type EnterExitTowLook = keyof typeof FACES;

export function enterExitTowLook(ird: SimState | null): EnterExitTowLook {
  const state = enterExitTowState(ird);

  return state === "enter-car" ? sessionLook(ird) : state;
}

export const enterExitTowFace = (look: EnterExitTowLook): EnterExitTowFace => FACES[look];

/** A race and its warmup are the grid until the start. */
function sessionLook(ird: SimState | null): EnterExitTowLook {
  switch (ird?.session.kind) {
    case "test":
    case "practice":
    case "qualifying":
      return ird.session.kind;
    case "warmup":
    case "race":
      return ird.session.hasStarted ? "race" : "grid";
    default:
      return "unknown-session";
  }
}
