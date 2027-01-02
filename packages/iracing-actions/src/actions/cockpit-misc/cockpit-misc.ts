/** Cockpit Misc: wipers, the pages of the dash displays, in-lap mode and the latency report. */
import { CommonSettings } from "@iracedeck/deck-core";
import dashPage1DecreaseSvg from "@iracedeck/icons/cockpit-misc/dash-page-1-decrease.svg";
import dashPage1IncreaseSvg from "@iracedeck/icons/cockpit-misc/dash-page-1-increase.svg";
import dashPage2DecreaseSvg from "@iracedeck/icons/cockpit-misc/dash-page-2-decrease.svg";
import dashPage2IncreaseSvg from "@iracedeck/icons/cockpit-misc/dash-page-2-increase.svg";
import inLapModeSvg from "@iracedeck/icons/cockpit-misc/in-lap-mode.svg";
import reportLatencySvg from "@iracedeck/icons/cockpit-misc/report-latency.svg";
import toggleWipersSvg from "@iracedeck/icons/cockpit-misc/toggle-wipers.svg";
import triggerWipersSvg from "@iracedeck/icons/cockpit-misc/trigger-wipers.svg";
import ffbForceDecreaseSvg from "@iracedeck/icons/force-feedback/ffb-force-decrease.svg";
import ffbForceIncreaseSvg from "@iracedeck/icons/force-feedback/ffb-force-increase.svg";
import type { ILogger } from "@iracedeck/logger";
import z from "zod";

import { CommandAction } from "../../shared/command-action.js";
import { parseKeepingValidFields } from "../../shared/keep-valid-settings.js";
import { seedDialFromLegacySetting } from "../../shared/legacy-dial-seed.js";
import type { KeyFace } from "../../shared/static-key.js";
import { COCKPIT_MISC_COMMANDS } from "./cockpit-misc-commands.js";
import { COCKPIT_MISC_BOX, COCKPIT_MISC_DIAL, DialSettings, TURNED } from "./cockpit-misc-dial.js";

/** @internal Exported for testing */
export const CockpitMiscSettings = CommonSettings.extend({
  control: z
    .enum([
      "toggle-wipers",
      "trigger-wipers",
      // Kept for the keys that store it; the settings page offers Force Feedback's own mode instead (#827).
      "ffb-max-force",
      "report-latency",
      "dash-page-1",
      "dash-page-2",
      "in-lap-mode",
    ])
    .default("toggle-wipers"),
  direction: z.enum(["increase", "decrease"]).default("increase"),
  // Under `dial`, so that a key's settings and a dial's can't collide; a broken one leaves the rest as it is.
  dial: DialSettings.catch(() => DialSettings.parse({})),
});

export type CockpitMiscSettings = z.infer<typeof CockpitMiscSettings>;

const alike = (face: KeyFace): Readonly<Record<CockpitMiscSettings["direction"], KeyFace>> => ({
  increase: face,
  decrease: face,
});

const FACES: Readonly<
  Record<CockpitMiscSettings["control"], Readonly<Record<CockpitMiscSettings["direction"], KeyFace>>>
> = {
  "toggle-wipers": alike({ iconSvg: toggleWipersSvg, title: "TOGGLE\nWIPERS" }),
  "trigger-wipers": alike({ iconSvg: triggerWipersSvg, title: "TRIGGER\nWIPERS" }),
  "ffb-max-force": {
    increase: { iconSvg: ffbForceIncreaseSvg, title: "INCREASE\nFFB FORCE" },
    decrease: { iconSvg: ffbForceDecreaseSvg, title: "DECREASE\nFFB FORCE" },
  },
  "report-latency": alike({ iconSvg: reportLatencySvg, title: "REPORT\nLATENCY" }),
  "dash-page-1": {
    increase: { iconSvg: dashPage1IncreaseSvg, title: "NEXT\nDASH PG 1" },
    decrease: { iconSvg: dashPage1DecreaseSvg, title: "PREVIOUS\nDASH PG 1" },
  },
  "dash-page-2": {
    increase: { iconSvg: dashPage2IncreaseSvg, title: "NEXT\nDASH PG 2" },
    decrease: { iconSvg: dashPage2DecreaseSvg, title: "PREVIOUS\nDASH PG 2" },
  },
  "in-lap-mode": alike({ iconSvg: inLapModeSvg, title: "MODE\nIN LAP" }),
};

export const COCKPIT_MISC_UUID = "com.iracedeck.sd.core.cockpit-misc" as const;

export class CockpitMisc extends CommandAction<CockpitMiscSettings> {
  constructor(logger?: ILogger) {
    super(
      {
        parse: (raw, onDropped) => parseKeepingValidFields(CockpitMiscSettings, raw, onDropped),
        seedDial: (delivered) => seedDialFromLegacySetting(delivered, TURNED, "control"),
        key: {
          needs: ({ control }) => COCKPIT_MISC_COMMANDS[control],
          face: ({ control, direction }) => FACES[control][direction],
        },
        dial: COCKPIT_MISC_DIAL,
        box: COCKPIT_MISC_BOX,
      },
      logger,
    );
  }
}
