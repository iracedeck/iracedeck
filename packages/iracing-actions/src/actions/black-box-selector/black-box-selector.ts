/** Black Box Selector: opens iRacing's black boxes, goes through them, and works the controls of the open one. */
import {
  CommonSettings,
  type IDeckDidReceiveSettingsEvent,
  type IDeckKeyDownEvent,
  type IDeckKeyUpEvent,
  type IDeckWillDisappearEvent,
  type SimDialView,
} from "@iracedeck/deck-core";
import decrementControlIconSvg from "@iracedeck/icons/black-box-selector/decrement-control.svg";
import fuelIconSvg from "@iracedeck/icons/black-box-selector/fuel.svg";
import inCarIconSvg from "@iracedeck/icons/black-box-selector/in-car.svg";
import incrementControlIconSvg from "@iracedeck/icons/black-box-selector/increment-control.svg";
import lapTimingIconSvg from "@iracedeck/icons/black-box-selector/lap-timing.svg";
import nextControlIconSvg from "@iracedeck/icons/black-box-selector/next-control.svg";
import nextIconSvg from "@iracedeck/icons/black-box-selector/next.svg";
import pitStopIconSvg from "@iracedeck/icons/black-box-selector/pit-stop.svg";
import previousControlIconSvg from "@iracedeck/icons/black-box-selector/previous-control.svg";
import previousIconSvg from "@iracedeck/icons/black-box-selector/previous.svg";
import quickAccessIconSvg from "@iracedeck/icons/black-box-selector/quick-access.svg";
import radioIconSvg from "@iracedeck/icons/black-box-selector/radio.svg";
import relativeIconSvg from "@iracedeck/icons/black-box-selector/relative.svg";
import standingsIconSvg from "@iracedeck/icons/black-box-selector/standings.svg";
import tireInfoIconSvg from "@iracedeck/icons/black-box-selector/tire-info.svg";
import tiresIconSvg from "@iracedeck/icons/black-box-selector/tires.svg";
import toggleControlIconSvg from "@iracedeck/icons/black-box-selector/toggle-control.svg";
import toggleSizeIconSvg from "@iracedeck/icons/black-box-selector/toggle-size.svg";
import weatherIconSvg from "@iracedeck/icons/black-box-selector/weather.svg";
import type { ILogger } from "@iracedeck/logger";
import z from "zod";

import { BLACK_BOX_SELECTED_CONTROLS, type BlackBoxSelectedControl } from "../../shared/black-box.js";
import { DualSurfaceAction } from "../../shared/dual-surface-action.js";
import { stepWhileHeld } from "../../shared/hold-to-repeat.js";
import { parseKeepingValidFields } from "../../shared/keep-valid-settings.js";
import { pressOf } from "../../shared/press.js";
import { RepeatController } from "../../shared/repeat-controller.js";
import { type KeyFace, staticKeyView } from "../../shared/static-key.js";
import { BLACK_BOX_COMMANDS } from "./black-box-selector-commands.js";
import type { SwitchableRotation } from "./black-box-selector-dial-settings.js";
import {
  BlackBoxDial,
  type BlackBoxDialView,
  blackBoxDialView,
  DialSettings,
  PRESS_BOXES,
} from "./black-box-selector-dial.js";

/** @internal Exported for testing */
export const BlackBoxSelectorSettings = CommonSettings.extend({
  mode: z.enum(["direct", "next", "previous", "toggle-size", "selected-control"]).default("direct"),
  blackBox: z.enum(PRESS_BOXES).default("lap-timing"),
  // Both kept while another mode is chosen, so that switching back restores the user's choice.
  control: z.enum(BLACK_BOX_SELECTED_CONTROLS).default("next"),
  // Under `dial`, so that a key's settings and a dial's can't collide; a broken one leaves the rest as it is.
  dial: DialSettings.catch(() => DialSettings.parse({})),
});

export type BlackBoxSelectorSettings = z.infer<typeof BlackBoxSelectorSettings>;

const BOX_FACES: Readonly<Record<BlackBoxSelectorSettings["blackBox"], KeyFace>> = {
  "lap-timing": { iconSvg: lapTimingIconSvg, title: "LAP TIMING" },
  standings: { iconSvg: standingsIconSvg, title: "STANDINGS" },
  relative: { iconSvg: relativeIconSvg, title: "RELATIVE" },
  fuel: { iconSvg: fuelIconSvg, title: "FUEL" },
  tires: { iconSvg: tiresIconSvg, title: "TIRES" },
  "tire-info": { iconSvg: tireInfoIconSvg, title: "TIRE INFO" },
  "pit-stop": { iconSvg: pitStopIconSvg, title: "PIT-STOP" },
  "in-car": { iconSvg: inCarIconSvg, title: "IN-CAR" },
  mirror: { iconSvg: quickAccessIconSvg, title: "QUICK ACCESS" },
  radio: { iconSvg: radioIconSvg, title: "RADIO" },
  weather: { iconSvg: weatherIconSvg, title: "WEATHER" },
};

/** A d-pad with one direction, or its centre, lit. */
const CONTROL_FACES: Readonly<Record<BlackBoxSelectedControl, KeyFace>> = {
  next: { iconSvg: nextControlIconSvg, title: "NEXT CTRL" },
  previous: { iconSvg: previousControlIconSvg, title: "PREV CTRL" },
  increment: { iconSvg: incrementControlIconSvg, title: "CTRL +" },
  decrement: { iconSvg: decrementControlIconSvg, title: "CTRL -" },
  toggle: { iconSvg: toggleControlIconSvg, title: "CTRL TOGGLE" },
};

const FACES: Readonly<Record<BlackBoxSelectorSettings["mode"], (settings: BlackBoxSelectorSettings) => KeyFace>> = {
  direct: ({ blackBox }) => BOX_FACES[blackBox],
  next: () => ({ iconSvg: nextIconSvg, title: "NEXT" }),
  previous: () => ({ iconSvg: previousIconSvg, title: "PREVIOUS" }),
  "toggle-size": () => ({ iconSvg: toggleSizeIconSvg, title: "BOX SIZE" }),
  "selected-control": ({ control }) => CONTROL_FACES[control],
};

/**
 * Whether a press repeats while the key is held (#1585): changing a value does,
 * as on every key that steps one. Repeating a selection, a switch or a box
 * would overshoot.
 */
export function repeatsWhileHeld({ mode, control }: BlackBoxSelectorSettings): boolean {
  return mode === "selected-control" && (control === "increment" || control === "decrement");
}

export const BLACK_BOX_SELECTOR_UUID = "com.iracedeck.sd.core.black-box-selector" as const;

export class BlackBoxSelector extends DualSurfaceAction<BlackBoxSelectorSettings, SwitchableRotation> {
  protected override readonly keyView = staticKeyView<BlackBoxSelectorSettings>({
    readSettings: (stored) => this.parseSettings(stored),
    needs: ({ mode }) => BLACK_BOX_COMMANDS[mode],
    face: (settings) => FACES[settings.mode](settings),
  });

  protected override readonly dialView: SimDialView = {
    readSettings: (stored: unknown) => this.parseSettings(stored).dial,
    ...blackBoxDialView,
  } satisfies BlackBoxDialView;

  protected override readonly dialSurface = new BlackBoxDial(this.dialHost());

  private readonly repeat = new RepeatController(this.logger);

  constructor(logger?: ILogger) {
    super({ parse: (raw, onDropped) => parseKeepingValidFields(BlackBoxSelectorSettings, raw, onDropped) }, logger);
  }

  override async onWillDisappear(ev: IDeckWillDisappearEvent<BlackBoxSelectorSettings>): Promise<void> {
    this.repeat.clear(ev.action.id);
    await super.onWillDisappear(ev);
  }

  override async onDidReceiveSettings(ev: IDeckDidReceiveSettingsEvent<BlackBoxSelectorSettings>): Promise<void> {
    await super.onDidReceiveSettings(ev);
    this.repeat.clear(ev.action.id);
  }

  override async onKeyDown(ev: IDeckKeyDownEvent<BlackBoxSelectorSettings>): Promise<void> {
    this.logger.info("Key down received");

    const { id } = ev.action;
    const settings = this.parseSettings(ev.payload.settings);
    const press = pressOf(BLACK_BOX_COMMANDS[settings.mode], settings);

    if (!press) return;

    if (repeatsWhileHeld(settings)) {
      await stepWhileHeld(this.repeat, id, (isRepeat) => this.sendPress(press, id, { isRepeat }));
    } else {
      await this.sendPress(press, id);
    }
  }

  override async onKeyUp(ev: IDeckKeyUpEvent<BlackBoxSelectorSettings>): Promise<void> {
    this.repeat.onKeyUp(ev.action.id);
  }
}
