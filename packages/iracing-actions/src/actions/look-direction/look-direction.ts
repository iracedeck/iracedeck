import {
  CommonSettings,
  ConnectionStateAwareAction,
  type IDeckDialDownEvent,
  type IDeckKeyDownEvent,
} from "@iracedeck/deck-core";
import lookDownIconSvg from "@iracedeck/icons/look-direction/look-down.svg";
import lookLeftIconSvg from "@iracedeck/icons/look-direction/look-left.svg";
import lookRightIconSvg from "@iracedeck/icons/look-direction/look-right.svg";
import lookUpIconSvg from "@iracedeck/icons/look-direction/look-up.svg";
import z from "zod";

import { debugDroppedFields, parseKeepingValidFields } from "../../shared/keep-valid-settings.js";
import { type KeyFace, staticKeyView } from "../../shared/static-key.js";
import { LOOK_DIRECTION_COMMANDS } from "./look-direction-commands.js";

type LookDirectionType = keyof typeof LOOK_DIRECTION_COMMANDS;

const DIRECTION_FACES: Readonly<Record<LookDirectionType, KeyFace>> = {
  "look-left": { iconSvg: lookLeftIconSvg, title: "LOOK\nLEFT" },
  "look-right": { iconSvg: lookRightIconSvg, title: "LOOK\nRIGHT" },
  "look-up": { iconSvg: lookUpIconSvg, title: "LOOK\nUP" },
  "look-down": { iconSvg: lookDownIconSvg, title: "LOOK\nDOWN" },
};

/**
 * @internal Exported for testing
 */
export const LookDirectionSettings = CommonSettings.extend({
  direction: z.enum(["look-left", "look-right", "look-up", "look-down"]).default("look-left"),
});

export type LookDirectionSettings = z.infer<typeof LookDirectionSettings>;

/**
 * Look Direction: holds the driver's view in a direction for as long as the
 * key or dial is pressed.
 */
export const LOOK_DIRECTION_UUID = "com.iracedeck.sd.core.look-direction" as const;

export class LookDirection extends ConnectionStateAwareAction<LookDirectionSettings> {
  protected override readonly keyView = staticKeyView<LookDirectionSettings>({
    readSettings: (stored) => this.parseSettings(stored),
    needs: ({ direction }) => LOOK_DIRECTION_COMMANDS[direction],
    face: ({ direction }) => DIRECTION_FACES[direction],
  });

  override async onKeyDown(ev: IDeckKeyDownEvent<LookDirectionSettings>): Promise<void> {
    this.logger.info("Key down received");
    await this.look(ev);
  }

  override async onDialDown(ev: IDeckDialDownEvent<LookDirectionSettings>): Promise<void> {
    this.logger.info("Dial down received");
    await this.look(ev);
  }

  private parseSettings(settings: unknown): LookDirectionSettings {
    return parseKeepingValidFields(LookDirectionSettings, settings, debugDroppedFields(this.logger));
  }

  private async look({
    action: { id: contextId },
    payload,
  }: IDeckKeyDownEvent<LookDirectionSettings> | IDeckDialDownEvent<LookDirectionSettings>): Promise<void> {
    const { direction } = this.parseSettings(payload.settings);

    await this.sendIntent(LOOK_DIRECTION_COMMANDS[direction].intent, { origin: { contextId }, press: "hold" });
  }
}
