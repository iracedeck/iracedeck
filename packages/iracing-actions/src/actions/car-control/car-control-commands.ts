/** What each mode of Car Control asks for (#714). Imports no icon, so the generator of `action-comms.json` reads it too. */
import { any, type ModeCommands, one } from "@iracedeck/sim-contract";

export const CAR_CONTROL_COMMANDS = {
  "pit-speed-limiter": one("controls.togglePitLimiter"),
  "push-to-pass": one("controls.pushToPass"),
  drs: one("controls.drs"),
  "headlight-flash": one("controls.flashHeadlights"),
  "tear-off-visor": one("controls.tearOffVisor"),
  // A car has a visor or wipers, and a driver of one kind never binds the other's, so any of them will do (#1463).
  "wipers-and-visor": any("controls.tearOffVisor", "controls.triggerWipers", "controls.toggleWipers"),
  ignition: one("controls.ignition"),
  starter: one("controls.startEngine"),
  "enter-exit-tow": one("session.enterOrLeaveCar"),
  "pause-sim": one("session.togglePause"),
  handbrake: one("controls.handbrake"),
  "second-clutch": one("controls.clutch"),
  "second-up-shift": one("controls.shiftUp"),
  "second-down-shift": one("controls.shiftDown"),
  escape: one("interface.escape"),
} as const satisfies Readonly<Record<string, ModeCommands>>;
