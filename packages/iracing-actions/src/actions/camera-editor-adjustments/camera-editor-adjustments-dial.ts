/** What sets the dial of Camera Editor Adjustments apart (#804): a turn steps one parameter of iRacing's camera tool. */
import z from "zod";

import type { CommandDialBox } from "../../shared/command-action.js";
import type { CommandDialDefinition } from "../../shared/command-dial-surface.js";
import { dialAppearanceFields } from "../../shared/dial-box.js";
import {
  CAMERA_EDITOR_ADJUSTMENT_DIAL_COMMANDS,
  CAMERA_EDITOR_GESTURE_COMMANDS,
  CAMERA_EDITOR_PARAMETERS,
  type CameraEditorGesture,
  type CameraEditorParameter,
} from "./camera-editor-adjustments-commands.js";

export const GESTURE_ACTIONS = [
  ...(Object.keys(CAMERA_EDITOR_GESTURE_COMMANDS) as [CameraEditorGesture, ...CameraEditorGesture[]]),
  "none",
] as const;

export const DialSettings = z
  .object({
    setting: z.enum(CAMERA_EDITOR_PARAMETERS).default("latitude"),
    pressAction: z.enum(GESTURE_ACTIONS).default("none"),
    longPressAction: z.enum(GESTURE_ACTIONS).default("none"),
    tapAction: z.enum(GESTURE_ACTIONS).default("none"),
    longTouchAction: z.enum(GESTURE_ACTIONS).default("none"),
    ...dialAppearanceFields,
  })
  .prefault({});

export type DialSettings = z.infer<typeof DialSettings>;

/** The name on the box and in the host's hints, in mixed case so that the long ones stay readable. One hue per kind. */
export const PARAMETERS: Readonly<Record<CameraEditorParameter, { readonly name: string; readonly color: string }>> = {
  latitude: { name: "Latitude", color: "#3498db" },
  longitude: { name: "Longitude", color: "#2980b9" },
  altitude: { name: "Altitude", color: "#5dade2" },
  yaw: { name: "Yaw", color: "#9b59b6" },
  pitch: { name: "Pitch", color: "#8e44ad" },
  "fov-zoom": { name: "FOV Zoom", color: "#1abc9c" },
  "f-number": { name: "F-number", color: "#16a085" },
  "focus-depth": { name: "Focus Depth", color: "#48c9b0" },
  "vanish-x": { name: "Vanish X", color: "#e67e22" },
  "vanish-y": { name: "Vanish Y", color: "#d35400" },
  "blimp-radius": { name: "Blimp Radius", color: "#2ecc71" },
  "blimp-velocity": { name: "Blimp Velocity", color: "#27ae60" },
  "key-step": { name: "Key Step", color: "#95a5a6" },
  "mic-gain": { name: "Mic Gain", color: "#e74c3c" },
};

const GESTURE_NAMES: Readonly<Record<CameraEditorGesture, string>> = {
  "auto-mic-gain": "Auto Mic Gain",
  "open-camera-tool": "Open Camera Tool",
  "key-acceleration-toggle": "Key Acceleration Toggle",
  "key-10x-toggle": "Key 10x Toggle",
  "parabolic-mic-toggle": "Parabolic Mic Toggle",
  "cycle-position-type": "Cycle Position Type",
  "cycle-aim-type": "Cycle Aim Type",
  "acquire-start": "Acquire Start",
  "acquire-end": "Acquire End",
  "temporary-edits-toggle": "Temporary Edits Toggle",
  "dampening-toggle": "Dampening Toggle",
  "zoom-toggle": "Zoom Toggle",
  "beyond-fence-toggle": "Beyond Fence Toggle",
  "in-cockpit-toggle": "In Cockpit Toggle",
  "mouse-navigation-toggle": "Mouse Navigation Toggle",
  "pitch-gyro-toggle": "Pitch Gyro Toggle",
  "roll-gyro-toggle": "Roll Gyro Toggle",
  "limit-shot-range-toggle": "Limit Shot Range Toggle",
  "show-camera-toggle": "Show Camera Toggle",
  "shot-selection-toggle": "Shot Selection Toggle",
  "manual-focus-toggle": "Manual Focus Toggle",
  "insert-camera": "Insert Camera",
  "remove-camera": "Remove Camera",
  "copy-camera": "Copy Camera",
  "paste-camera": "Paste Camera",
  "copy-group": "Copy Group",
  "paste-group": "Paste Group",
  "save-track-camera": "Save Track Camera",
  "load-track-camera": "Load Track Camera",
  "save-car-camera": "Save Car Camera",
  "load-car-camera": "Load Car Camera",
};

/** The size at which a name of this length fits in the box: nothing here can measure text. */
export function identityLabelScaleFor(name: string): number {
  if (name.length <= 8) return 0.18;

  return name.length <= 11 ? 0.16 : 0.14;
}

export const CAMERA_EDITOR_DIAL: CommandDialDefinition<DialSettings> = {
  name: "Camera editor",
  nameCard: { line1: "CAM EDIT", line2: "ADJUST", backgroundColor: "#1a2a3a" },
  commands: CAMERA_EDITOR_ADJUSTMENT_DIAL_COMMANDS,
  turned: ({ setting }) => setting,
  maxStepsPerTurn: 5,
  turnHint: ({ setting }) => `Adjust ${PARAMETERS[setting].name}`,
  gestureLabels: GESTURE_NAMES,
};

/** The sim tells none of these, so the box shows a name alone. */
export const CAMERA_EDITOR_BOX: CommandDialBox<DialSettings> = {
  look: ({ setting }) => {
    const { name, color } = PARAMETERS[setting];

    return { abbr: name, color, identityLabelScale: identityLabelScaleFor(name) };
  },
};
