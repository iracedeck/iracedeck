/** The bindings each mode of Black Box Selector and each input of its dial taps: black boxes are iRacing's own (#714, decision 13). Imports no icon, so the generator of `action-comms.json` reads it too. */
import { type CommDescriptor, keybind, keybindBy, keybindKeys } from "@iracedeck/deck-core";

import {
  BLACK_BOX_GLOBAL_KEYS,
  BLACK_BOX_SELECTED_CONTROL_KEYS,
  BLACK_BOX_CONTROL_KEYS as CONTROLS,
} from "../../shared/black-box.js";
import type { DialRotation } from "./black-box-selector-dial-settings.js";

export const BLACK_BOX_COMMANDS = {
  // Pressing the box that is open closes it.
  direct: keybindBy("blackBox", BLACK_BOX_GLOBAL_KEYS),
  next: keybind(CONTROLS.cycleNext),
  previous: keybind(CONTROLS.cyclePrevious),
  "toggle-size": keybind(CONTROLS.toggleSize),
  "selected-control": keybindBy("control", BLACK_BOX_SELECTED_CONTROL_KEYS),
} as const satisfies Readonly<Record<string, CommDescriptor>>;

/** What a turn taps, clockwise first (#1585). */
export const BLACK_BOX_TURNS: Readonly<Record<DialRotation, CommDescriptor>> = {
  boxes: keybindKeys([CONTROLS.cycleNext, CONTROLS.cyclePrevious]),
  "select-control": keybindKeys([CONTROLS.selectNextControl, CONTROLS.selectPreviousControl]),
  "adjust-control": keybindKeys([CONTROLS.incrementControl, CONTROLS.decrementControl]),
};

/** What the dial's gestures tap. The one that switches what the dial turns sends nothing, so it isn't here. */
export const BLACK_BOX_GESTURES = {
  "open-selected-box": keybindBy("dial.pressBox", BLACK_BOX_GLOBAL_KEYS),
  "toggle-size": keybind(CONTROLS.toggleSize),
  "toggle-control": keybind(CONTROLS.toggleControl),
  "next-control": keybind(CONTROLS.selectNextControl),
  "previous-control": keybind(CONTROLS.selectPreviousControl),
} as const satisfies Readonly<Record<string, CommDescriptor>>;

export const BLACK_BOX_DIAL_COMMANDS = { ...BLACK_BOX_TURNS, ...BLACK_BOX_GESTURES };
