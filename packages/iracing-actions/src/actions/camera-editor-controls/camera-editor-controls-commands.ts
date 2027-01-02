/** The binding each control of Camera Editor Controls taps, one of iRacing's own (#714, decision 13). Imports no icon, so the generator of `action-comms.json` reads it too. */
import { type CommDescriptor, keybind } from "@iracedeck/deck-core";

export const CAMERA_EDITOR_CONTROL_COMMANDS = {
  "open-camera-tool": keybind("camCtrlOpenCameraTool"),
  "key-acceleration-toggle": keybind("camCtrlKeyAccelerationToggle"),
  "key-10x-toggle": keybind("camCtrlKey10xToggle"),
  "parabolic-mic-toggle": keybind("camCtrlParabolicMicToggle"),
  "cycle-position-type": keybind("camCtrlCyclePositionType"),
  "cycle-aim-type": keybind("camCtrlCycleAimType"),
  "acquire-start": keybind("camCtrlAcquireStart"),
  "acquire-end": keybind("camCtrlAcquireEnd"),
  "temporary-edits-toggle": keybind("camCtrlTemporaryEditsToggle"),
  "dampening-toggle": keybind("camCtrlDampeningToggle"),
  "zoom-toggle": keybind("camCtrlZoomToggle"),
  "beyond-fence-toggle": keybind("camCtrlBeyondFenceToggle"),
  "in-cockpit-toggle": keybind("camCtrlInCockpitToggle"),
  "mouse-navigation-toggle": keybind("camCtrlMouseNavigationToggle"),
  "pitch-gyro-toggle": keybind("camCtrlPitchGyroToggle"),
  "roll-gyro-toggle": keybind("camCtrlRollGyroToggle"),
  "limit-shot-range-toggle": keybind("camCtrlLimitShotRangeToggle"),
  "show-camera-toggle": keybind("camCtrlShowCameraToggle"),
  "shot-selection-toggle": keybind("camCtrlShotSelectionToggle"),
  "manual-focus-toggle": keybind("camCtrlManualFocusToggle"),
  "insert-camera": keybind("camCtrlInsertCamera"),
  "remove-camera": keybind("camCtrlRemoveCamera"),
  "copy-camera": keybind("camCtrlCopyCamera"),
  "paste-camera": keybind("camCtrlPasteCamera"),
  "copy-group": keybind("camCtrlCopyGroup"),
  "paste-group": keybind("camCtrlPasteGroup"),
  "save-track-camera": keybind("camCtrlSaveTrackCamera"),
  "load-track-camera": keybind("camCtrlLoadTrackCamera"),
  "save-car-camera": keybind("camCtrlSaveCarCamera"),
  "load-car-camera": keybind("camCtrlLoadCarCamera"),
} as const satisfies Readonly<Record<string, CommDescriptor>>;

export type CameraEditorControl = keyof typeof CAMERA_EDITOR_CONTROL_COMMANDS;

/** In the order the settings page lists them. */
export const CAMERA_EDITOR_CONTROLS = Object.keys(CAMERA_EDITOR_CONTROL_COMMANDS) as [
  CameraEditorControl,
  ...CameraEditorControl[],
];
