/** Camera Editor Controls: the switches of iRacing's camera tool, and what it does with its cameras. */
import {
  CommonSettings,
  ConnectionStateAwareAction,
  type IDeckDialDownEvent,
  type IDeckKeyDownEvent,
} from "@iracedeck/deck-core";
import acquireEndIconSvg from "@iracedeck/icons/camera-editor-controls/acquire-end.svg";
import acquireStartIconSvg from "@iracedeck/icons/camera-editor-controls/acquire-start.svg";
import beyondFenceToggleIconSvg from "@iracedeck/icons/camera-editor-controls/beyond-fence-toggle.svg";
import copyCameraIconSvg from "@iracedeck/icons/camera-editor-controls/copy-camera.svg";
import copyGroupIconSvg from "@iracedeck/icons/camera-editor-controls/copy-group.svg";
import cycleAimTypeIconSvg from "@iracedeck/icons/camera-editor-controls/cycle-aim-type.svg";
import cyclePositionTypeIconSvg from "@iracedeck/icons/camera-editor-controls/cycle-position-type.svg";
import dampeningToggleIconSvg from "@iracedeck/icons/camera-editor-controls/dampening-toggle.svg";
import inCockpitToggleIconSvg from "@iracedeck/icons/camera-editor-controls/in-cockpit-toggle.svg";
import insertCameraIconSvg from "@iracedeck/icons/camera-editor-controls/insert-camera.svg";
import key10xToggleIconSvg from "@iracedeck/icons/camera-editor-controls/key-10x-toggle.svg";
import keyAccelerationToggleIconSvg from "@iracedeck/icons/camera-editor-controls/key-acceleration-toggle.svg";
import limitShotRangeToggleIconSvg from "@iracedeck/icons/camera-editor-controls/limit-shot-range-toggle.svg";
import loadCarCameraIconSvg from "@iracedeck/icons/camera-editor-controls/load-car-camera.svg";
import loadTrackCameraIconSvg from "@iracedeck/icons/camera-editor-controls/load-track-camera.svg";
import manualFocusToggleIconSvg from "@iracedeck/icons/camera-editor-controls/manual-focus-toggle.svg";
import mouseNavigationToggleIconSvg from "@iracedeck/icons/camera-editor-controls/mouse-navigation-toggle.svg";
import openCameraToolIconSvg from "@iracedeck/icons/camera-editor-controls/open-camera-tool.svg";
import parabolicMicToggleIconSvg from "@iracedeck/icons/camera-editor-controls/parabolic-mic-toggle.svg";
import pasteCameraIconSvg from "@iracedeck/icons/camera-editor-controls/paste-camera.svg";
import pasteGroupIconSvg from "@iracedeck/icons/camera-editor-controls/paste-group.svg";
import pitchGyroToggleIconSvg from "@iracedeck/icons/camera-editor-controls/pitch-gyro-toggle.svg";
import removeCameraIconSvg from "@iracedeck/icons/camera-editor-controls/remove-camera.svg";
import rollGyroToggleIconSvg from "@iracedeck/icons/camera-editor-controls/roll-gyro-toggle.svg";
import saveCarCameraIconSvg from "@iracedeck/icons/camera-editor-controls/save-car-camera.svg";
import saveTrackCameraIconSvg from "@iracedeck/icons/camera-editor-controls/save-track-camera.svg";
import shotSelectionToggleIconSvg from "@iracedeck/icons/camera-editor-controls/shot-selection-toggle.svg";
import showCameraToggleIconSvg from "@iracedeck/icons/camera-editor-controls/show-camera-toggle.svg";
import temporaryEditsToggleIconSvg from "@iracedeck/icons/camera-editor-controls/temporary-edits-toggle.svg";
import zoomToggleIconSvg from "@iracedeck/icons/camera-editor-controls/zoom-toggle.svg";
import z from "zod";

import { debugDroppedFields, parseKeepingValidFields } from "../../shared/keep-valid-settings.js";
import { pressOf } from "../../shared/press.js";
import { type KeyFace, staticKeyView } from "../../shared/static-key.js";
import {
  CAMERA_EDITOR_CONTROL_COMMANDS,
  CAMERA_EDITOR_CONTROLS,
  type CameraEditorControl,
} from "./camera-editor-controls-commands.js";

const FACES: Readonly<Record<CameraEditorControl, KeyFace>> = {
  "open-camera-tool": { iconSvg: openCameraToolIconSvg, title: "CAM TOOL\nOPEN" },
  "key-acceleration-toggle": { iconSvg: keyAccelerationToggleIconSvg, title: "TOGGLE\nKEY ACCEL" },
  "key-10x-toggle": { iconSvg: key10xToggleIconSvg, title: "TOGGLE\nKEY 10X" },
  "parabolic-mic-toggle": { iconSvg: parabolicMicToggleIconSvg, title: "TOGGLE\nPARA MIC" },
  "cycle-position-type": { iconSvg: cyclePositionTypeIconSvg, title: "CYCLE\nPOS TYPE" },
  "cycle-aim-type": { iconSvg: cycleAimTypeIconSvg, title: "CYCLE\nAIM TYPE" },
  "acquire-start": { iconSvg: acquireStartIconSvg, title: "ACQUIRE\nACQ START" },
  "acquire-end": { iconSvg: acquireEndIconSvg, title: "ACQUIRE\nACQ END" },
  "temporary-edits-toggle": { iconSvg: temporaryEditsToggleIconSvg, title: "TOGGLE\nTEMP EDIT" },
  "dampening-toggle": { iconSvg: dampeningToggleIconSvg, title: "TOGGLE\nDAMPEN" },
  "zoom-toggle": { iconSvg: zoomToggleIconSvg, title: "TOGGLE\nZOOM" },
  "beyond-fence-toggle": { iconSvg: beyondFenceToggleIconSvg, title: "TOGGLE\nBND FENCE" },
  "in-cockpit-toggle": { iconSvg: inCockpitToggleIconSvg, title: "TOGGLE\nIN COCKPIT" },
  "mouse-navigation-toggle": { iconSvg: mouseNavigationToggleIconSvg, title: "TOGGLE\nMOUSE NAV" },
  "pitch-gyro-toggle": { iconSvg: pitchGyroToggleIconSvg, title: "TOGGLE\nPITCH GYRO" },
  "roll-gyro-toggle": { iconSvg: rollGyroToggleIconSvg, title: "TOGGLE\nROLL GYRO" },
  "limit-shot-range-toggle": { iconSvg: limitShotRangeToggleIconSvg, title: "TOGGLE\nSHOT RNG" },
  "show-camera-toggle": { iconSvg: showCameraToggleIconSvg, title: "TOGGLE\nSHOW CAM" },
  "shot-selection-toggle": { iconSvg: shotSelectionToggleIconSvg, title: "TOGGLE\nSHOT SEL" },
  "manual-focus-toggle": { iconSvg: manualFocusToggleIconSvg, title: "TOGGLE\nMAN FOCUS" },
  "insert-camera": { iconSvg: insertCameraIconSvg, title: "CAMERA\nINSERT" },
  "remove-camera": { iconSvg: removeCameraIconSvg, title: "CAMERA\nREMOVE" },
  "copy-camera": { iconSvg: copyCameraIconSvg, title: "CAMERA\nCOPY" },
  "paste-camera": { iconSvg: pasteCameraIconSvg, title: "CAMERA\nPASTE" },
  "copy-group": { iconSvg: copyGroupIconSvg, title: "GROUP\nCOPY" },
  "paste-group": { iconSvg: pasteGroupIconSvg, title: "GROUP\nPASTE" },
  "save-track-camera": { iconSvg: saveTrackCameraIconSvg, title: "TRACK CAM\nSAVE" },
  "load-track-camera": { iconSvg: loadTrackCameraIconSvg, title: "TRACK CAM\nLOAD" },
  "save-car-camera": { iconSvg: saveCarCameraIconSvg, title: "CAR CAM\nSAVE" },
  "load-car-camera": { iconSvg: loadCarCameraIconSvg, title: "CAR CAM\nLOAD" },
};

/** @internal Exported for testing */
export const CameraEditorControlsSettings = CommonSettings.extend({
  control: z.enum(CAMERA_EDITOR_CONTROLS).default("open-camera-tool"),
});

export type CameraEditorControlsSettings = z.infer<typeof CameraEditorControlsSettings>;

export const CAMERA_EDITOR_CONTROLS_UUID = "com.iracedeck.sd.core.camera-editor-controls" as const;

export class CameraEditorControls extends ConnectionStateAwareAction<CameraEditorControlsSettings> {
  protected override readonly keyView = staticKeyView<CameraEditorControlsSettings>({
    readSettings: (stored) => this.parseSettings(stored),
    needs: ({ control }) => CAMERA_EDITOR_CONTROL_COMMANDS[control],
    face: ({ control }) => FACES[control],
  });

  override async onKeyDown(ev: IDeckKeyDownEvent<CameraEditorControlsSettings>): Promise<void> {
    this.logger.info("Key down received");
    await this.runControl(ev.payload.settings);
  }

  override async onDialDown(ev: IDeckDialDownEvent<CameraEditorControlsSettings>): Promise<void> {
    this.logger.info("Dial down received");
    await this.runControl(ev.payload.settings);
  }

  private parseSettings(settings: unknown): CameraEditorControlsSettings {
    return parseKeepingValidFields(CameraEditorControlsSettings, settings, debugDroppedFields(this.logger));
  }

  private async runControl(stored: unknown): Promise<void> {
    const settings = this.parseSettings(stored);
    const press = pressOf(CAMERA_EDITOR_CONTROL_COMMANDS[settings.control], settings);

    if (press && "binding" in press) await this.tapBinding(press.binding);
  }
}
