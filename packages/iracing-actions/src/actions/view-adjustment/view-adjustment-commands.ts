/** What each mode of View Adjustment and each input of its dial asks for (#714). Imports no icon, so the generator of `action-comms.json` reads it too. */
import { all, bySetting, type ModeCommands, one } from "@iracedeck/sim-contract";

/** Mouse to Sim is absent: it moves the pointer and asks the sim for nothing (#926). */
export const VIEW_ADJUSTMENT_COMMANDS = {
  fov: bySetting("direction", { increase: "view.fieldOfView.increase", decrease: "view.fieldOfView.decrease" }),
  horizon: bySetting("direction", { increase: "view.horizon.increase", decrease: "view.horizon.decrease" }),
  "driver-height": bySetting("direction", {
    increase: "view.driverHeight.increase",
    decrease: "view.driverHeight.decrease",
  }),
  "recenter-vr": one("view.recenter"),
  "ui-size": bySetting("direction", {
    increase: "view.interfaceSize.increase",
    decrease: "view.interfaceSize.decrease",
  }),
} as const satisfies Readonly<Record<string, ModeCommands>>;

/** A turn needs both ways, where a key needs its own. */
export const VIEW_ADJUSTMENT_TURNS = {
  fov: all("view.fieldOfView.increase", "view.fieldOfView.decrease"),
  horizon: all("view.horizon.increase", "view.horizon.decrease"),
  "driver-height": all("view.driverHeight.increase", "view.driverHeight.decrease"),
  "ui-size": all("view.interfaceSize.increase", "view.interfaceSize.decrease"),
} as const satisfies Readonly<Record<string, ModeCommands>>;
