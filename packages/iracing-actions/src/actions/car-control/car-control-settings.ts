import { CommonSettings } from "@iracedeck/deck-core";
import z from "zod";

import { PitSpeedUnitField } from "./pit-speed-display.js";
import { WipersOnTapField } from "./wipers-and-visor.js";

export const CarControlSettings = CommonSettings.extend({
  control: z
    .enum([
      "pit-speed-limiter",
      "push-to-pass",
      "drs",
      "headlight-flash",
      "tear-off-visor",
      "wipers-and-visor",
      "ignition",
      "starter",
      "enter-exit-tow",
      "escape",
      "pause-sim",
      "handbrake",
      "second-clutch",
      "second-up-shift",
      "second-down-shift",
    ])
    .default("pit-speed-limiter"),
  /** Escape: a press lasts a moment by itself, however short it was. */
  autoHold: z
    .union([z.boolean(), z.string()])
    .transform((val) => val === true || val === "true")
    .default(false),
  /** Enter/Exit/Tow: the same, for each of what the key does in the car. */
  autoHoldStates: z
    .array(z.enum(["exit-car", "reset-to-pits", "tow"]))
    .default([])
    .transform((arr) => [...new Set(arr)]),
  /** Wipers and Visor (#1463): what a tap does in a car with wipers; a long press does the other. */
  wipersOnTap: WipersOnTapField,
  /** Pit Speed Limiter (#1476): the unit the limit is drawn in; `auto` follows the sim. */
  pitSpeedUnit: PitSpeedUnitField,
});

export type CarControlSettings = z.infer<typeof CarControlSettings>;

export type CarControlType = CarControlSettings["control"];
