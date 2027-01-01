import {
  CommonSettings,
  ConnectionStateAwareAction,
  type IDeckDialDownEvent,
  type IDeckKeyDownEvent,
} from "@iracedeck/deck-core";
import dashBoxIconSvg from "@iracedeck/icons/toggle-ui-elements/dash-box.svg";
import displayRefCarIconSvg from "@iracedeck/icons/toggle-ui-elements/display-ref-car.svg";
import drivingLineIconSvg from "@iracedeck/icons/toggle-ui-elements/driving-line.svg";
import fpsNetworkDisplayIconSvg from "@iracedeck/icons/toggle-ui-elements/fps-network-display.svg";
import minimalDriveUiIconSvg from "@iracedeck/icons/toggle-ui-elements/minimal-drive-ui.svg";
import radioDisplayIconSvg from "@iracedeck/icons/toggle-ui-elements/radio-display.svg";
import replayUiIconSvg from "@iracedeck/icons/toggle-ui-elements/replay-ui.svg";
import speedGearPedalsIconSvg from "@iracedeck/icons/toggle-ui-elements/speed-gear-pedals.svg";
import uiEditModeIconSvg from "@iracedeck/icons/toggle-ui-elements/ui-edit-mode.svg";
import virtualMirrorIconSvg from "@iracedeck/icons/toggle-ui-elements/virtual-mirror.svg";
import weatherRadarIconSvg from "@iracedeck/icons/toggle-ui-elements/weather-radar.svg";
import z from "zod";

import { debugDroppedFields, parseKeepingValidFields } from "../../shared/keep-valid-settings.js";
import { type KeyFace, staticKeyView } from "../../shared/static-key.js";
import { TOGGLE_UI_COMMANDS } from "./toggle-ui-elements-commands.js";

/** Every `element` value, in one place: the settings enum and the faces below derive from it. */
const UI_ELEMENTS = [
  "dash-box",
  "speed-gear-pedals",
  "radio-display",
  "fps-network-display",
  "weather-radar",
  "virtual-mirror",
  "ui-edit-mode",
  "driving-line",
  "minimal-drive-ui",
  "display-ref-car",
  "replay-ui",
] as const;

type UiElement = (typeof UI_ELEMENTS)[number];

const ELEMENT_FACES: Readonly<Record<UiElement, KeyFace>> = {
  "dash-box": { iconSvg: dashBoxIconSvg, title: "TOGGLE\nDASH BOX" },
  "speed-gear-pedals": { iconSvg: speedGearPedalsIconSvg, title: "TOGGLE\nINPUTS" },
  "radio-display": { iconSvg: radioDisplayIconSvg, title: "DISPLAY\nRADIO" },
  "fps-network-display": { iconSvg: fpsNetworkDisplayIconSvg, title: "METERS\nSYSTEM" },
  "weather-radar": { iconSvg: weatherRadarIconSvg, title: "RADAR\nWEATHER" },
  "virtual-mirror": { iconSvg: virtualMirrorIconSvg, title: "MIRROR\nVIRTUAL" },
  "ui-edit-mode": { iconSvg: uiEditModeIconSvg, title: "MODE\nUI EDIT" },
  "driving-line": { iconSvg: drivingLineIconSvg, title: "TOGGLE\nDRIVING LINE" },
  "minimal-drive-ui": { iconSvg: minimalDriveUiIconSvg, title: "MINIMAL\nDRIVE UI" },
  "display-ref-car": { iconSvg: displayRefCarIconSvg, title: "CAR\nREFERENCE" },
  "replay-ui": { iconSvg: replayUiIconSvg, title: "TOGGLE\nREPLAY UI" },
};

/**
 * @internal Exported for testing
 */
export const ToggleUiElementsSettings = CommonSettings.extend({
  element: z.enum(UI_ELEMENTS).default("dash-box"),
});

export type ToggleUiElementsSettings = z.infer<typeof ToggleUiElementsSettings>;

/** Toggle UI Elements: shows or hides one part of what the sim draws over the picture. */
export const TOGGLE_UI_ELEMENTS_UUID = "com.iracedeck.sd.core.toggle-ui-elements" as const;

export class ToggleUiElements extends ConnectionStateAwareAction<ToggleUiElementsSettings> {
  protected override readonly keyView = staticKeyView<ToggleUiElementsSettings>({
    readSettings: (stored) => this.parseSettings(stored),
    needs: ({ element }) => TOGGLE_UI_COMMANDS[element],
    face: ({ element }) => ELEMENT_FACES[element],
  });

  override async onKeyDown(ev: IDeckKeyDownEvent<ToggleUiElementsSettings>): Promise<void> {
    this.logger.info("Key down received");
    await this.press(ev);
  }

  override async onDialDown(ev: IDeckDialDownEvent<ToggleUiElementsSettings>): Promise<void> {
    this.logger.info("Dial down received");
    await this.press(ev);
  }

  private parseSettings(settings: unknown): ToggleUiElementsSettings {
    return parseKeepingValidFields(ToggleUiElementsSettings, settings, debugDroppedFields(this.logger));
  }

  private async press({
    action: { id: contextId },
    payload,
  }: IDeckKeyDownEvent<ToggleUiElementsSettings> | IDeckDialDownEvent<ToggleUiElementsSettings>): Promise<void> {
    const { element } = this.parseSettings(payload.settings);

    await this.sendIntent(TOGGLE_UI_COMMANDS[element].intent, { origin: { contextId } });
  }
}
