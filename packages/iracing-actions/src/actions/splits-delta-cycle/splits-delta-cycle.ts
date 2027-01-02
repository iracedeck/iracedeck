/** Splits & Reference: cycles the splits and delta displays, and presses what goes with comparing laps. */
import { CommonSettings } from "@iracedeck/deck-core";
import activeResetRunIconSvg from "@iracedeck/icons/splits-delta-cycle/active-reset-run.svg";
import activeResetSetIconSvg from "@iracedeck/icons/splits-delta-cycle/active-reset-set.svg";
import customSectorEndIconSvg from "@iracedeck/icons/splits-delta-cycle/custom-sector-end.svg";
import customSectorStartIconSvg from "@iracedeck/icons/splits-delta-cycle/custom-sector-start.svg";
import displayRefCarIconSvg from "@iracedeck/icons/splits-delta-cycle/display-ref-car.svg";
import nextIconSvg from "@iracedeck/icons/splits-delta-cycle/next.svg";
import previousIconSvg from "@iracedeck/icons/splits-delta-cycle/previous.svg";
import type { ILogger } from "@iracedeck/logger";
import z from "zod";

import { CommandAction } from "../../shared/command-action.js";
import { parseKeepingValidFields } from "../../shared/keep-valid-settings.js";
import type { KeyFace } from "../../shared/static-key.js";
import { SPLITS_COMMANDS } from "./splits-delta-cycle-commands.js";
import { DialSettings, SPLITS_BOX, SPLITS_DIAL } from "./splits-delta-cycle-dial.js";

const MODES = [
  "cycle",
  "toggle-ref-car",
  "custom-sector-start",
  "custom-sector-end",
  "active-reset-set",
  "active-reset-run",
] as const satisfies readonly (keyof typeof SPLITS_COMMANDS)[];

/** @internal Exported for testing */
export const SplitsDeltaCycleSettings = CommonSettings.extend({
  mode: z.enum(MODES).default("cycle"),
  direction: z.enum(["next", "previous"]).default("next"),
  // Under `dial`, so that a key's settings and a dial's can't collide; a broken one leaves the rest as it is.
  dial: DialSettings.catch(() => DialSettings.parse({})),
});

export type SplitsDeltaCycleSettings = z.infer<typeof SplitsDeltaCycleSettings>;

type Mode = SplitsDeltaCycleSettings["mode"];

const CYCLE_FACES: Readonly<Record<SplitsDeltaCycleSettings["direction"], KeyFace>> = {
  next: { iconSvg: nextIconSvg, title: "SPLITS DELTA\nNEXT" },
  previous: { iconSvg: previousIconSvg, title: "SPLITS DELTA\nPREVIOUS" },
};

const FACES: Readonly<Record<Exclude<Mode, "cycle">, KeyFace>> = {
  "toggle-ref-car": { iconSvg: displayRefCarIconSvg, title: "CAR\nREFERENCE" },
  "custom-sector-start": { iconSvg: customSectorStartIconSvg, title: "SECTOR\nSTART" },
  "custom-sector-end": { iconSvg: customSectorEndIconSvg, title: "SECTOR\nEND" },
  "active-reset-set": { iconSvg: activeResetSetIconSvg, title: "RESET POINT\nSET" },
  "active-reset-run": { iconSvg: activeResetRunIconSvg, title: "TO START\nRESET" },
};

export const SPLITS_DELTA_CYCLE_UUID = "com.iracedeck.sd.core.splits-delta-cycle" as const;

export class SplitsDeltaCycle extends CommandAction<SplitsDeltaCycleSettings> {
  constructor(logger?: ILogger) {
    super(
      {
        parse: (raw, onDropped) => parseKeepingValidFields(SplitsDeltaCycleSettings, raw, onDropped),
        key: {
          needs: ({ mode }) => SPLITS_COMMANDS[mode],
          face: ({ mode, direction }) => (mode === "cycle" ? CYCLE_FACES[direction] : FACES[mode]),
          // The sim waits at the reset point until the control is let go, so a driver holding the key gets a moment to prepare (#1028).
          isHeld: ({ mode }) => mode === "active-reset-run",
        },
        dial: SPLITS_DIAL,
        box: SPLITS_BOX,
      },
      logger,
    );
  }
}
