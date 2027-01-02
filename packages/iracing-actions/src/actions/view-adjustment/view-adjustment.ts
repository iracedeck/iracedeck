/** View Adjustment: steps the field of view, horizon, driver height and size of the sim's own screens, recenters VR and brings the pointer to the sim. */
import { CommonSettings } from "@iracedeck/deck-core";
import driverHeightDecreaseIconSvg from "@iracedeck/icons/view-adjustment/driver-height-decrease.svg";
import driverHeightIncreaseIconSvg from "@iracedeck/icons/view-adjustment/driver-height-increase.svg";
import fovDecreaseIconSvg from "@iracedeck/icons/view-adjustment/fov-decrease.svg";
import fovIncreaseIconSvg from "@iracedeck/icons/view-adjustment/fov-increase.svg";
import horizonDecreaseIconSvg from "@iracedeck/icons/view-adjustment/horizon-decrease.svg";
import horizonIncreaseIconSvg from "@iracedeck/icons/view-adjustment/horizon-increase.svg";
import mouseToSimIconSvg from "@iracedeck/icons/view-adjustment/mouse-to-sim.svg";
import recenterVrIconSvg from "@iracedeck/icons/view-adjustment/recenter-vr.svg";
import uiSizeDecreaseIconSvg from "@iracedeck/icons/view-adjustment/ui-size-decrease.svg";
import uiSizeIncreaseIconSvg from "@iracedeck/icons/view-adjustment/ui-size-increase.svg";
import type { ILogger } from "@iracedeck/logger";
import z from "zod";

import { CommandAction } from "../../shared/command-action.js";
import type { CommandDialDefinition } from "../../shared/command-dial-surface.js";
import { parseKeepingValidFields } from "../../shared/keep-valid-settings.js";
import { seedDialFromLegacySetting } from "../../shared/legacy-dial-seed.js";
import { bringPointerToSim } from "../../shared/mouse-to-sim.js";
import type { KeyFace } from "../../shared/static-key.js";
import { VIEW_ADJUSTMENT_COMMANDS, VIEW_ADJUSTMENT_TURNS } from "./view-adjustment-commands.js";
import { DialSettings, TURNED, VIEW_ADJUSTMENT_BOX, VIEW_ADJUSTMENT_DIAL, ViewDial } from "./view-adjustment-dial.js";

/** @internal Exported for testing */
export const ViewAdjustmentSettings = CommonSettings.extend({
  adjustment: z.enum(["fov", "horizon", "driver-height", "recenter-vr", "ui-size", "mouse-to-sim"]).default("fov"),
  direction: z.enum(["increase", "decrease"]).default("increase"),
  // Under `dial`, so that a key's settings and a dial's can't collide; a broken one leaves the rest as it is.
  dial: DialSettings.catch(() => DialSettings.parse({})),
});

export type ViewAdjustmentSettings = z.infer<typeof ViewAdjustmentSettings>;

const POINTER_FACE: KeyFace = { iconSvg: mouseToSimIconSvg, title: "MOUSE\nTO SIM" };
const RECENTER_FACE: KeyFace = { iconSvg: recenterVrIconSvg, title: "VR VIEW\nRECENTER" };

const FACES: Readonly<
  Record<ViewAdjustmentSettings["adjustment"], Readonly<Record<ViewAdjustmentSettings["direction"], KeyFace>>>
> = {
  fov: {
    increase: { iconSvg: fovIncreaseIconSvg, title: "FOV\nINCREASE" },
    decrease: { iconSvg: fovDecreaseIconSvg, title: "FOV\nDECREASE" },
  },
  horizon: {
    increase: { iconSvg: horizonIncreaseIconSvg, title: "HORIZON\nUP" },
    decrease: { iconSvg: horizonDecreaseIconSvg, title: "HORIZON\nDOWN" },
  },
  "driver-height": {
    increase: { iconSvg: driverHeightIncreaseIconSvg, title: "DRIVER HEIGHT\nUP" },
    decrease: { iconSvg: driverHeightDecreaseIconSvg, title: "DRIVER HEIGHT\nDOWN" },
  },
  "recenter-vr": { increase: RECENTER_FACE, decrease: RECENTER_FACE },
  "ui-size": {
    increase: { iconSvg: uiSizeIncreaseIconSvg, title: "UI SIZE\nINCREASE" },
    decrease: { iconSvg: uiSizeDecreaseIconSvg, title: "UI SIZE\nDECREASE" },
  },
  "mouse-to-sim": { increase: POINTER_FACE, decrease: POINTER_FACE },
};

export const VIEW_ADJUSTMENT_UUID = "com.iracedeck.sd.core.view-adjustment" as const;

export class ViewAdjustment extends CommandAction<ViewAdjustmentSettings> {
  constructor(logger?: ILogger) {
    super(
      {
        parse: (raw, onDropped) => parseKeepingValidFields(ViewAdjustmentSettings, raw, onDropped),
        seedDial: (delivered) => seedDialFromLegacySetting(delivered, TURNED, "adjustment"),
        key: {
          needs: ({ adjustment }) => (adjustment === "mouse-to-sim" ? null : VIEW_ADJUSTMENT_COMMANDS[adjustment]),
          face: ({ adjustment, direction }) => FACES[adjustment][direction],
          // As in the camera editor: what has a direction keeps going while its key is down.
          isHeld: ({ adjustment }) => adjustment in VIEW_ADJUSTMENT_TURNS,
        },
        dial: VIEW_ADJUSTMENT_DIAL,
        box: VIEW_ADJUSTMENT_BOX,
      },
      logger,
    );
  }

  protected override async pressKey(contextId: string, settings: ViewAdjustmentSettings): Promise<void> {
    if (settings.adjustment === "mouse-to-sim") bringPointerToSim(this.logger);
    else await super.pressKey(contextId, settings);
  }

  protected override createDialSurface(its: CommandDialDefinition<DialSettings>): ViewDial {
    return new ViewDial(its, this.dialHost());
  }
}
