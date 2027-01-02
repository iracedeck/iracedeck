/** Force Feedback: how strong the wheel and the bass shakers are. */
import { CommonSettings, type IDeckDidReceiveSettingsEvent } from "@iracedeck/deck-core";
import autoComputeFfbForceSvg from "@iracedeck/icons/force-feedback/auto-compute-ffb-force.svg";
import bassShakerLfeDecreaseSvg from "@iracedeck/icons/force-feedback/bass-shaker-lfe-decrease.svg";
import bassShakerLfeIncreaseSvg from "@iracedeck/icons/force-feedback/bass-shaker-lfe-increase.svg";
import ffbForceDecreaseSvg from "@iracedeck/icons/force-feedback/ffb-force-decrease.svg";
import ffbForceIncreaseSvg from "@iracedeck/icons/force-feedback/ffb-force-increase.svg";
import wheelLfeDecreaseSvg from "@iracedeck/icons/force-feedback/wheel-lfe-decrease.svg";
import wheelLfeIncreaseSvg from "@iracedeck/icons/force-feedback/wheel-lfe-increase.svg";
import type { ILogger } from "@iracedeck/logger";
import z from "zod";

import { CommandAction } from "../../shared/command-action.js";
import { parseKeepingValidFields } from "../../shared/keep-valid-settings.js";
import { seedDialFromLegacySetting } from "../../shared/legacy-dial-seed.js";
import type { KeyFace } from "../../shared/static-key.js";
import { FORCE_FEEDBACK_COMMANDS } from "./force-feedback-commands.js";
import { DialSettings, FORCE_FEEDBACK_BOX, FORCE_FEEDBACK_DIAL, TURNED } from "./force-feedback-dial.js";
import { migrateLfeIntensityModes } from "./migrate-lfe-intensity.js";

/** @internal Exported for testing */
export const ForceFeedbackSettings = CommonSettings.extend({
  mode: z
    .enum(["auto-compute-ffb-force", "ffb-force", "wheel-lfe", "bass-shaker-lfe"])
    .default("auto-compute-ffb-force"),
  direction: z.enum(["increase", "decrease"]).default("increase"),
  // Under `dial`, so that a key's settings and a dial's can't collide; a broken one leaves the rest as it is.
  dial: DialSettings.catch(() => DialSettings.parse({})),
});

export type ForceFeedbackSettings = z.infer<typeof ForceFeedbackSettings>;

const AUTO_FACE: KeyFace = { iconSvg: autoComputeFfbForceSvg, title: "AUTO\nFFB FORCE" };

const FACES: Readonly<
  Record<ForceFeedbackSettings["mode"], Readonly<Record<ForceFeedbackSettings["direction"], KeyFace>>>
> = {
  "auto-compute-ffb-force": { increase: AUTO_FACE, decrease: AUTO_FACE },
  "ffb-force": {
    increase: { iconSvg: ffbForceIncreaseSvg, title: "INCREASE\nFFB FORCE" },
    decrease: { iconSvg: ffbForceDecreaseSvg, title: "DECREASE\nFFB FORCE" },
  },
  "wheel-lfe": {
    increase: { iconSvg: wheelLfeIncreaseSvg, title: "LOUDER\nWHEEL LFE" },
    decrease: { iconSvg: wheelLfeDecreaseSvg, title: "QUIETER\nWHEEL LFE" },
  },
  "bass-shaker-lfe": {
    increase: { iconSvg: bassShakerLfeIncreaseSvg, title: "LOUDER\nBASS SHAKER" },
    decrease: { iconSvg: bassShakerLfeDecreaseSvg, title: "QUIETER\nBASS SHAKER" },
  },
};

export const FORCE_FEEDBACK_UUID = "com.iracedeck.sd.core.force-feedback" as const;

export class ForceFeedback extends CommandAction<ForceFeedbackSettings> {
  constructor(logger?: ILogger) {
    super(
      {
        // The retired intensity modes read as the ones they duplicated (#848), whether or not they have been rewritten.
        parse: (raw, onDropped) =>
          parseKeepingValidFields(ForceFeedbackSettings, migrateLfeIntensityModes(raw).migrated, onDropped),
        migrate: migrateLfeIntensityModes,
        seedDial: (delivered) => seedDialFromLegacySetting(delivered, TURNED, "mode"),
        key: {
          needs: ({ mode }) => FORCE_FEEDBACK_COMMANDS[mode],
          face: ({ mode, direction }) => FACES[mode][direction],
        },
        dial: FORCE_FEEDBACK_DIAL,
        box: FORCE_FEEDBACK_BOX,
      },
      logger,
    );
  }

  override async onDidReceiveSettings(ev: IDeckDidReceiveSettingsEvent<ForceFeedbackSettings>): Promise<void> {
    await super.onDidReceiveSettings(ev);
    // An imported key can bring a retired mode while it is on screen.
    await this.migrate(ev);
  }
}
