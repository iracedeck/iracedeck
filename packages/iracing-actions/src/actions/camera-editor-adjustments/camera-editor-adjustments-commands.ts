/** The bindings each mode of Camera Editor Adjustments and each input of its dial taps, all iRacing's own (#714, decision 13). Imports no icon, so the generator of `action-comms.json` reads it too. */
import { type CommDescriptor, keybind, keybindBy, keybindKeys } from "@iracedeck/deck-core";

import { CAMERA_EDITOR_CONTROL_COMMANDS } from "../camera-editor-controls/camera-editor-controls-commands.js";

const AUTO_MIC_GAIN = keybind("camEditAutoSetMicGain");

/** The two bindings that step each parameter, the increase first. The dial's settings page lists them in this order. */
const STEPS = {
  latitude: ["camEditLatitudeIncrease", "camEditLatitudeDecrease"],
  longitude: ["camEditLongitudeIncrease", "camEditLongitudeDecrease"],
  altitude: ["camEditAltitudeIncrease", "camEditAltitudeDecrease"],
  yaw: ["camEditYawIncrease", "camEditYawDecrease"],
  pitch: ["camEditPitchIncrease", "camEditPitchDecrease"],
  "fov-zoom": ["camEditFovZoomIncrease", "camEditFovZoomDecrease"],
  "f-number": ["camEditFNumberIncrease", "camEditFNumberDecrease"],
  "focus-depth": ["camEditFocusDepthIncrease", "camEditFocusDepthDecrease"],
  "vanish-x": ["camEditVanishXIncrease", "camEditVanishXDecrease"],
  "vanish-y": ["camEditVanishYIncrease", "camEditVanishYDecrease"],
  "blimp-radius": ["camEditBlimpRadiusIncrease", "camEditBlimpRadiusDecrease"],
  "blimp-velocity": ["camEditBlimpVelocityIncrease", "camEditBlimpVelocityDecrease"],
  "key-step": ["camEditKeyStepIncrease", "camEditKeyStepDecrease"],
  "mic-gain": ["camEditMicGainIncrease", "camEditMicGainDecrease"],
} as const satisfies Readonly<Record<string, readonly [increase: string, decrease: string]>>;

/** What a dial can turn. Setting the microphone's gain by itself has no direction, so it is a gesture. */
export type CameraEditorParameter = keyof typeof STEPS;
export type CameraEditorAdjustment = CameraEditorParameter | "auto-set-mic-gain";

export const CAMERA_EDITOR_PARAMETERS = Object.keys(STEPS) as [CameraEditorParameter, ...CameraEditorParameter[]];

const step = (parameter: CameraEditorParameter): CommDescriptor => {
  const [increase, decrease] = STEPS[parameter];

  return keybindBy("direction", { increase, decrease });
};

/** In the order the key's settings page lists them. */
export const CAMERA_EDITOR_ADJUSTMENT_COMMANDS: Readonly<Record<CameraEditorAdjustment, CommDescriptor>> = {
  latitude: step("latitude"),
  longitude: step("longitude"),
  altitude: step("altitude"),
  yaw: step("yaw"),
  pitch: step("pitch"),
  "fov-zoom": step("fov-zoom"),
  "key-step": step("key-step"),
  "vanish-x": step("vanish-x"),
  "vanish-y": step("vanish-y"),
  "blimp-radius": step("blimp-radius"),
  "blimp-velocity": step("blimp-velocity"),
  "mic-gain": step("mic-gain"),
  "auto-set-mic-gain": AUTO_MIC_GAIN,
  "f-number": step("f-number"),
  "focus-depth": step("focus-depth"),
};

/** A turn needs both ways, where a key needs its own. */
const TURNS = Object.fromEntries(
  Object.entries(STEPS).map(([parameter, bindings]) => [parameter, keybindKeys([...bindings])]),
) as Record<CameraEditorParameter, CommDescriptor>;

/** What the dial's gestures tap: the gain, and every control of Camera Editor Controls (#804). */
export const CAMERA_EDITOR_GESTURE_COMMANDS = {
  "auto-mic-gain": AUTO_MIC_GAIN,
  ...CAMERA_EDITOR_CONTROL_COMMANDS,
} as const satisfies Readonly<Record<string, CommDescriptor>>;

export type CameraEditorGesture = keyof typeof CAMERA_EDITOR_GESTURE_COMMANDS;

export const CAMERA_EDITOR_ADJUSTMENT_DIAL_COMMANDS: Readonly<
  Record<CameraEditorParameter | CameraEditorGesture, CommDescriptor>
> = { ...TURNS, ...CAMERA_EDITOR_GESTURE_COMMANDS };
