/** Camera Editor Adjustments: steps the parameters of iRacing's camera tool. */
import { CommonSettings } from "@iracedeck/deck-core";
import altitudeDecreaseIconSvg from "@iracedeck/icons/camera-editor-adjustments/altitude-decrease.svg";
import altitudeIncreaseIconSvg from "@iracedeck/icons/camera-editor-adjustments/altitude-increase.svg";
import autoSetMicGainDecreaseIconSvg from "@iracedeck/icons/camera-editor-adjustments/auto-set-mic-gain-decrease.svg";
import autoSetMicGainIncreaseIconSvg from "@iracedeck/icons/camera-editor-adjustments/auto-set-mic-gain-increase.svg";
import blimpRadiusDecreaseIconSvg from "@iracedeck/icons/camera-editor-adjustments/blimp-radius-decrease.svg";
import blimpRadiusIncreaseIconSvg from "@iracedeck/icons/camera-editor-adjustments/blimp-radius-increase.svg";
import blimpVelocityDecreaseIconSvg from "@iracedeck/icons/camera-editor-adjustments/blimp-velocity-decrease.svg";
import blimpVelocityIncreaseIconSvg from "@iracedeck/icons/camera-editor-adjustments/blimp-velocity-increase.svg";
import fNumberDecreaseIconSvg from "@iracedeck/icons/camera-editor-adjustments/f-number-decrease.svg";
import fNumberIncreaseIconSvg from "@iracedeck/icons/camera-editor-adjustments/f-number-increase.svg";
import focusDepthDecreaseIconSvg from "@iracedeck/icons/camera-editor-adjustments/focus-depth-decrease.svg";
import focusDepthIncreaseIconSvg from "@iracedeck/icons/camera-editor-adjustments/focus-depth-increase.svg";
import fovZoomDecreaseIconSvg from "@iracedeck/icons/camera-editor-adjustments/fov-zoom-decrease.svg";
import fovZoomIncreaseIconSvg from "@iracedeck/icons/camera-editor-adjustments/fov-zoom-increase.svg";
import keyStepDecreaseIconSvg from "@iracedeck/icons/camera-editor-adjustments/key-step-decrease.svg";
import keyStepIncreaseIconSvg from "@iracedeck/icons/camera-editor-adjustments/key-step-increase.svg";
import latitudeDecreaseIconSvg from "@iracedeck/icons/camera-editor-adjustments/latitude-decrease.svg";
import latitudeIncreaseIconSvg from "@iracedeck/icons/camera-editor-adjustments/latitude-increase.svg";
import longitudeDecreaseIconSvg from "@iracedeck/icons/camera-editor-adjustments/longitude-decrease.svg";
import longitudeIncreaseIconSvg from "@iracedeck/icons/camera-editor-adjustments/longitude-increase.svg";
import micGainDecreaseIconSvg from "@iracedeck/icons/camera-editor-adjustments/mic-gain-decrease.svg";
import micGainIncreaseIconSvg from "@iracedeck/icons/camera-editor-adjustments/mic-gain-increase.svg";
import pitchDecreaseIconSvg from "@iracedeck/icons/camera-editor-adjustments/pitch-decrease.svg";
import pitchIncreaseIconSvg from "@iracedeck/icons/camera-editor-adjustments/pitch-increase.svg";
import vanishXDecreaseIconSvg from "@iracedeck/icons/camera-editor-adjustments/vanish-x-decrease.svg";
import vanishXIncreaseIconSvg from "@iracedeck/icons/camera-editor-adjustments/vanish-x-increase.svg";
import vanishYDecreaseIconSvg from "@iracedeck/icons/camera-editor-adjustments/vanish-y-decrease.svg";
import vanishYIncreaseIconSvg from "@iracedeck/icons/camera-editor-adjustments/vanish-y-increase.svg";
import yawDecreaseIconSvg from "@iracedeck/icons/camera-editor-adjustments/yaw-decrease.svg";
import yawIncreaseIconSvg from "@iracedeck/icons/camera-editor-adjustments/yaw-increase.svg";
import type { ILogger } from "@iracedeck/logger";
import z from "zod";

import { CommandAction } from "../../shared/command-action.js";
import { parseKeepingValidFields } from "../../shared/keep-valid-settings.js";
import { seedDialFromLegacySetting } from "../../shared/legacy-dial-seed.js";
import type { KeyFace } from "../../shared/static-key.js";
import {
  CAMERA_EDITOR_ADJUSTMENT_COMMANDS,
  CAMERA_EDITOR_PARAMETERS,
  type CameraEditorAdjustment,
} from "./camera-editor-adjustments-commands.js";
import { CAMERA_EDITOR_BOX, CAMERA_EDITOR_DIAL, DialSettings } from "./camera-editor-adjustments-dial.js";

/** @internal Exported for testing */
export const CameraEditorAdjustmentsSettings = CommonSettings.extend({
  adjustment: z
    .enum(Object.keys(CAMERA_EDITOR_ADJUSTMENT_COMMANDS) as [CameraEditorAdjustment, ...CameraEditorAdjustment[]])
    .default("latitude"),
  direction: z.enum(["increase", "decrease"]).default("increase"),
  // Under `dial`, so that a key's settings and a dial's can't collide; a broken one leaves the rest as it is.
  dial: DialSettings.catch(() => DialSettings.parse({})),
});

export type CameraEditorAdjustmentsSettings = z.infer<typeof CameraEditorAdjustmentsSettings>;

/** A large plus or minus in the artwork tells the direction, so a title is the parameter's name alone. */
const FACES: Readonly<
  Record<CameraEditorAdjustment, { readonly title: string; readonly increase: string; readonly decrease: string }>
> = {
  latitude: { title: "LATITUDE", increase: latitudeIncreaseIconSvg, decrease: latitudeDecreaseIconSvg },
  longitude: { title: "LONGITUDE", increase: longitudeIncreaseIconSvg, decrease: longitudeDecreaseIconSvg },
  altitude: { title: "ALTITUDE", increase: altitudeIncreaseIconSvg, decrease: altitudeDecreaseIconSvg },
  yaw: { title: "YAW", increase: yawIncreaseIconSvg, decrease: yawDecreaseIconSvg },
  pitch: { title: "PITCH", increase: pitchIncreaseIconSvg, decrease: pitchDecreaseIconSvg },
  "fov-zoom": { title: "FOV ZOOM", increase: fovZoomIncreaseIconSvg, decrease: fovZoomDecreaseIconSvg },
  "key-step": { title: "KEY STEP", increase: keyStepIncreaseIconSvg, decrease: keyStepDecreaseIconSvg },
  "vanish-x": { title: "VANISH X", increase: vanishXIncreaseIconSvg, decrease: vanishXDecreaseIconSvg },
  "vanish-y": { title: "VANISH Y", increase: vanishYIncreaseIconSvg, decrease: vanishYDecreaseIconSvg },
  "blimp-radius": { title: "BLIMP RAD", increase: blimpRadiusIncreaseIconSvg, decrease: blimpRadiusDecreaseIconSvg },
  "blimp-velocity": {
    title: "BLIMP VEL",
    increase: blimpVelocityIncreaseIconSvg,
    decrease: blimpVelocityDecreaseIconSvg,
  },
  "mic-gain": { title: "MIC GAIN", increase: micGainIncreaseIconSvg, decrease: micGainDecreaseIconSvg },
  "auto-set-mic-gain": {
    title: "MIC GAIN\nAUTO",
    increase: autoSetMicGainIncreaseIconSvg,
    decrease: autoSetMicGainDecreaseIconSvg,
  },
  "f-number": { title: "F-NUMBER", increase: fNumberIncreaseIconSvg, decrease: fNumberDecreaseIconSvg },
  "focus-depth": { title: "FOCUS DEPTH", increase: focusDepthIncreaseIconSvg, decrease: focusDepthDecreaseIconSvg },
};

const faceOf = ({ adjustment, direction }: CameraEditorAdjustmentsSettings): KeyFace => {
  const { title, ...icons } = FACES[adjustment];

  return { title, iconSvg: icons[direction] };
};

export const CAMERA_EDITOR_ADJUSTMENTS_UUID = "com.iracedeck.sd.core.camera-editor-adjustments" as const;

export class CameraEditorAdjustments extends CommandAction<CameraEditorAdjustmentsSettings> {
  constructor(logger?: ILogger) {
    super(
      {
        parse: (raw, onDropped) => parseKeepingValidFields(CameraEditorAdjustmentsSettings, raw, onDropped),
        seedDial: (delivered) => seedDialFromLegacySetting(delivered, CAMERA_EDITOR_PARAMETERS, "adjustment"),
        key: {
          needs: ({ adjustment }) => CAMERA_EDITOR_ADJUSTMENT_COMMANDS[adjustment],
          face: faceOf,
          // The sim keeps moving the camera while its key is down; a single tap hardly moves it.
          isHeld: ({ adjustment }) => adjustment !== "auto-set-mic-gain",
        },
        dial: CAMERA_EDITOR_DIAL,
        box: CAMERA_EDITOR_BOX,
      },
      logger,
    );
  }
}
