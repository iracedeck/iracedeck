/**
 * The keys and dials `moved-actions.replay.test.ts` puts on its deck (#2146):
 * for each action every choice of its settings, read from the schema so that a
 * new mode is recorded too, and the moments of the sim it is seen in.
 */
import { CommonSettings } from "@iracedeck/deck-core";
import { CameraState, EngineWarnings, SessionState, type TelemetryData } from "@iracedeck/iracing-sdk";

import { AiSpotterControls, AiSpotterControlsSettings } from "./ai-spotter-controls/ai-spotter-controls.js";
import { AudioControlsSettings } from "./audio-controls/audio-controls-settings.js";
import { AudioControls } from "./audio-controls/audio-controls.js";
import { BINDING_SETTING_KEYS } from "./binding-setting-keys.js";
import { BlackBoxSelector, BlackBoxSelectorSettings } from "./black-box-selector/black-box-selector.js";
import { CameraControlsSettings } from "./camera-controls/camera-controls-settings.js";
import { CameraControls } from "./camera-controls/camera-controls.js";
import {
  CameraEditorAdjustments,
  CameraEditorAdjustmentsSettings,
} from "./camera-editor-adjustments/camera-editor-adjustments.js";
import { CameraEditorControls, CameraEditorControlsSettings } from "./camera-editor-controls/camera-editor-controls.js";
import { CarControl, CarControlSettings } from "./car-control/car-control.js";
import { Chat, ChatSettings } from "./chat/chat.js";
import { CockpitMisc, CockpitMiscSettings } from "./cockpit-misc/cockpit-misc.js";
import actionComms from "./data/action-comms.json" with { type: "json" };
import { ForceFeedback, ForceFeedbackSettings } from "./force-feedback/force-feedback.js";
import { LookDirection, LookDirectionSettings } from "./look-direction/look-direction.js";
import { MediaCapture, MediaCaptureSettings } from "./media-capture/media-capture.js";
import type { Scene, Settings } from "./moved-actions-deck.test-support.js";
import { PitCrew, Settings as PitCrewSettings } from "./pit-crew/pit-crew.js";
import { RaceAdmin, RaceAdminSettings } from "./race-admin/race-admin.js";
import { ReplayNavigation, ReplayNavigationSettings } from "./replay-navigation/replay-navigation.js";
import { ReplaySpeed, ReplaySpeedSettings } from "./replay-speed/replay-speed.js";
import { ReplayTransport, ReplayTransportSettings } from "./replay-transport/replay-transport.js";
import { SplitsDeltaCycle, SplitsDeltaCycleSettings } from "./splits-delta-cycle/splits-delta-cycle.js";
import { TelemetryControl, TelemetryControlSettings } from "./telemetry-control/telemetry-control.js";
import { ToggleUiElements, ToggleUiElementsSettings } from "./toggle-ui-elements/toggle-ui-elements.js";
import { ViewAdjustment, ViewAdjustmentSettings } from "./view-adjustment/view-adjustment.js";

export interface MovedAction {
  readonly name: string;
  readonly create: () => unknown;
  readonly keys: readonly Settings[];
  readonly dials: readonly Settings[];
  readonly scenes: Readonly<Record<string, Scene>>;
  /** Every binding the action can ask for. */
  readonly bindings: readonly string[];
  /** Those of them without a key, for the warning. */
  readonly unbound: readonly string[];
}

/** A zod field with its defaults, fallbacks and preprocessing off. */
function core(field: unknown): Record<string, unknown> {
  let schema = field as { unwrap?: () => unknown; def?: { type?: string; out?: unknown }; element?: unknown };

  for (;;) {
    if (schema.def?.type === "pipe") schema = schema.def.out as typeof schema;
    else if (typeof schema.unwrap === "function" && schema.def?.type !== "array")
      schema = schema.unwrap() as typeof schema;
    else return schema as Record<string, unknown>;
  }
}

const shapeOf = (schema: unknown): Record<string, unknown> => core(schema).shape as Record<string, unknown>;

/** Every choice of each field of the action's own that offers some. */
function choicesOf(shape: Record<string, unknown>): Record<string, readonly (string | boolean)[]> {
  return Object.fromEntries(
    Object.entries(shape).flatMap(([name, field]): [string, readonly (string | boolean)[]][] => {
      if (name.startsWith("_") || name in CommonSettings.shape) return [];

      const { options, def } = core(field) as { options?: readonly unknown[]; def?: { type?: string } };

      if (def?.type === "boolean") return [[name, [true, false]]];

      if (def?.type === "enum") return [[name, options as readonly string[]]];

      return [];
    }),
  );
}

const LOOKS: Settings = {
  titleOverrides: { titleText: "LAP {{telemetry.Lap}}", showTitle: true },
  borderOverrides: { enabled: true },
  colorOverrides: { backgroundColor: "#123456" },
};

/** Every mode, and each other choice beside every mode. */
function keysOf(schema: unknown, modeField: string, extra: readonly Settings[] = []): Settings[] {
  const { [modeField]: modes = [], ...others } = choicesOf(shapeOf(schema));

  return [
    ...modes.map((mode) => ({ [modeField]: mode })),
    ...modes.flatMap((mode) =>
      Object.entries(others).flatMap(([name, choices]) =>
        choices.map((choice) => ({ [modeField]: mode, [name]: choice })),
      ),
    ),
    { [modeField]: modes[0], ...LOOKS },
    ...extra,
  ];
}

const SLOTS = ["pressAction", "longPressAction", "tapAction", "longTouchAction"];

/** Every rotation, every gesture in each of the slots that offer it, and then another one in each slot. */
function dialsOf(schema: unknown, rotationField: string | null, extra: readonly Settings[] = []): Settings[] {
  const choices = choicesOf(shapeOf(shapeOf(schema).dial));
  const rotations = (rotationField && choices[rotationField]) || [];
  const others = Object.entries(choices).filter(([name]) => name !== rotationField && !SLOTS.includes(name));
  const gestures = [...new Set(SLOTS.flatMap((slot) => choices[slot] ?? []))];
  const offered = (gesture: string | boolean): Settings =>
    Object.fromEntries(SLOTS.filter((slot) => choices[slot]?.includes(gesture)).map((slot) => [slot, gesture]));
  const unlike = gestures.map((_, at): Settings =>
    Object.fromEntries(
      SLOTS.flatMap((slot, shift) => {
        const own = choices[slot] ?? [];

        return own.length > 0 ? [[slot, own[(at + shift) % own.length]]] : [];
      }),
    ),
  );

  return [
    {},
    ...rotations.map((rotation) => ({ [rotationField!]: rotation })),
    ...rotations.flatMap((rotation) =>
      others.flatMap(([name, values]) => values.map((value) => ({ [rotationField!]: rotation, [name]: value }))),
    ),
    ...gestures.map((gesture) => offered(gesture)),
    ...unlike,
    { colors: { backgroundColor: "#123456" } },
    ...extra,
  ];
}

/** Every binding that the map of what each mode sends names for these surfaces. */
function bindingsOf(...surfaces: readonly (keyof typeof actionComms)[]): string[] {
  const text = JSON.stringify(surfaces.map((surface) => actionComms[surface]));

  return BINDING_SETTING_KEYS.filter((binding) => text.includes(`"${binding}"`));
}

function moved(
  name: string,
  create: () => unknown,
  parts: Pick<MovedAction, "keys" | "bindings"> & Partial<Pick<MovedAction, "dials" | "scenes">>,
): MovedAction {
  return {
    name,
    create,
    dials: [],
    scenes: { "in the race": {} },
    unbound: parts.bindings.filter((_, index) => index % 5 === 4),
    ...parts,
  };
}

const telemetry = (values: Partial<TelemetryData> & Record<string, unknown>): Partial<TelemetryData> =>
  values as Partial<TelemetryData>;

/** The cameras of a track, some of the settings' groups not among them. */
function withCameras(session: Record<string, Record<string, unknown>>): void {
  const groups = { Nose: ["CamNose"], Cockpit: ["CamCockpit"], TV1: ["CamTV1_00"], TV3: ["CamA", "CamB", "CamC"] };
  const others = { Chopper: ["CamChopper"], Chase: ["CamChase"], Scenic: ["Scenic_01", "Scenic_02"] };

  session.CameraInfo = {
    Groups: Object.entries({ ...groups, ...others }).map(([GroupName, cameras], at) => ({
      GroupNum: at + 1,
      GroupName,
      Cameras: cameras.map((CameraName, index) => ({ CameraNum: index + 1, CameraName })),
    })),
  };
}

/** A stopped replay, seen from the car of the leader. */
const IN_A_REPLAY: Scene = {
  telemetry: telemetry({
    IsReplayPlaying: false,
    ReplayFrameNum: 5_000,
    ReplayFrameNumEnd: 40_000,
    ReplayPlaySpeed: 0,
  }),
};

const session =
  (type: string): Scene["session"] =>
  ({ SessionInfo }) => {
    for (const one of SessionInfo.Sessions as Record<string, unknown>[]) one.SessionType = type;
  };

const OUT_OF_THE_CAR = telemetry({ IsOnTrack: false, IsOnTrackCar: false });

export const MOVED_ACTIONS: readonly MovedAction[] = [
  moved("look-direction", () => new LookDirection(), {
    keys: keysOf(LookDirectionSettings, "direction"),
    bindings: bindingsOf("look-direction"),
  }),
  moved("ai-spotter-controls", () => new AiSpotterControls(), {
    keys: keysOf(AiSpotterControlsSettings, "control"),
    bindings: bindingsOf("ai-spotter-controls"),
  }),
  moved("splits-delta-cycle", () => new SplitsDeltaCycle(), {
    keys: keysOf(SplitsDeltaCycleSettings, "mode"),
    dials: dialsOf(SplitsDeltaCycleSettings, null),
    bindings: bindingsOf("splits-delta-cycle", "splits-delta-cycle-dial"),
  }),
  moved("black-box-selector", () => new BlackBoxSelector(), {
    keys: keysOf(BlackBoxSelectorSettings, "mode"),
    dials: dialsOf(BlackBoxSelectorSettings, "rotation"),
    bindings: bindingsOf("black-box-selector", "black-box-selector-dial"),
  }),
  moved("view-adjustment", () => new ViewAdjustment(), {
    keys: keysOf(ViewAdjustmentSettings, "adjustment"),
    dials: dialsOf(ViewAdjustmentSettings, "setting"),
    bindings: bindingsOf("view-adjustment", "view-adjustment-dial"),
  }),
  moved("camera-editor-controls", () => new CameraEditorControls(), {
    keys: keysOf(CameraEditorControlsSettings, "control"),
    bindings: bindingsOf("camera-editor-controls"),
  }),
  moved("camera-editor-adjustments", () => new CameraEditorAdjustments(), {
    keys: keysOf(CameraEditorAdjustmentsSettings, "adjustment"),
    dials: dialsOf(CameraEditorAdjustmentsSettings, "setting"),
    bindings: bindingsOf("camera-editor-adjustments", "camera-editor-adjustments-dial"),
  }),
  moved("cockpit-misc", () => new CockpitMisc(), {
    keys: keysOf(CockpitMiscSettings, "control"),
    dials: dialsOf(CockpitMiscSettings, "setting"),
    bindings: bindingsOf("cockpit-misc", "cockpit-misc-dial"),
    scenes: {
      "in a car without pages": { telemetry: telemetry({ dcDashPage: undefined, dcDashPage2: undefined }) },
      "in a car with pages": { telemetry: telemetry({ dcDashPage: 3, dcDashPage2: 0 }), isPressed: false },
    },
  }),
  moved("force-feedback", () => new ForceFeedback(), {
    keys: keysOf(ForceFeedbackSettings, "mode"),
    dials: dialsOf(ForceFeedbackSettings, "setting"),
    bindings: bindingsOf("force-feedback", "force-feedback-dial"),
    scenes: {
      "with a force": { telemetry: telemetry({ SteeringWheelMaxForceNm: 42.37 }) },
      "with another": { telemetry: telemetry({ SteeringWheelMaxForceNm: 8 }), isPressed: false },
      "with none": { telemetry: telemetry({ SteeringWheelMaxForceNm: 0 }), isPressed: false },
    },
  }),
  moved("toggle-ui-elements", () => new ToggleUiElements(), {
    keys: keysOf(ToggleUiElementsSettings, "element"),
    bindings: bindingsOf("toggle-ui-elements"),
    scenes: {
      "with the UI": { telemetry: telemetry({ CamCameraState: 0 }) },
      "without it": { telemetry: telemetry({ CamCameraState: CameraState.UIHidden }) },
    },
  }),
  moved("media-capture", () => new MediaCapture(), {
    keys: keysOf(MediaCaptureSettings, "mode"),
    bindings: bindingsOf("media-capture"),
  }),
  moved("replay-transport", () => new ReplayTransport(), {
    keys: keysOf(ReplayTransportSettings, "transport"),
    bindings: [],
    scenes: { "in a replay": IN_A_REPLAY },
  }),
  moved("replay-speed", () => new ReplaySpeed(), {
    keys: keysOf(ReplaySpeedSettings, "direction"),
    bindings: [],
    scenes: { "in a replay": IN_A_REPLAY },
  }),
  moved("replay-navigation", () => new ReplayNavigation(), {
    keys: keysOf(ReplayNavigationSettings, "navigation"),
    bindings: [],
    scenes: { "in a replay": IN_A_REPLAY },
  }),
  moved("car-control", () => new CarControl(), {
    keys: keysOf(CarControlSettings, "control", [
      { control: "enter-exit-tow", autoHoldStates: [] },
      { control: "enter-exit-tow", autoHoldStates: ["exit-car", "reset-to-pits", "tow"] },
    ]),
    bindings: bindingsOf("car-control"),
    scenes: {
      "on the track": {
        telemetry: telemetry({ EngineWarnings: 0, RPM: 5_000, Voltage: 13.8, DRS_Status: 0, P2P_Status: false }),
      },
      "with all of it on": {
        telemetry: telemetry({
          EngineWarnings: EngineWarnings.PitSpeedLimiter,
          RPM: 5_000,
          Voltage: 13.8,
          DRS_Status: 2,
          P2P_Status: true,
          dcTearOffVisor: false,
          dcHeadlightFlash: true,
        }),
      },
      "with DRS to use, in a car with wipers": {
        telemetry: telemetry({ DRS_Status: 1, dcToggleWindshieldWipers: true, dcTriggerWindshieldWipers: false }),
      },
      "with the engine off": {
        telemetry: telemetry({ EngineWarnings: EngineWarnings.EngineStalled, RPM: 0, Voltage: 12.1 }),
      },
      "with it all off": { telemetry: telemetry({ RPM: 0, Voltage: 0 }), isPressed: false },
      "in the pit stall": { telemetry: telemetry({ PlayerCarInPitStall: true, OnPitRoad: true }) },
      "out of the car": { telemetry: OUT_OF_THE_CAR },
      "out of the car, on the grid": {
        telemetry: telemetry({ ...OUT_OF_THE_CAR, SessionState: SessionState.GetInCar }),
        isPressed: false,
      },
      ...Object.fromEntries(
        ["Practice", "Open Qualify", "Offline Testing"].map((type) => [
          `out of the car, in ${type}`,
          { telemetry: OUT_OF_THE_CAR, session: session(type), isPressed: false },
        ]),
      ),
    },
  }),
  moved("audio-controls", () => new AudioControls(), {
    keys: keysOf(
      AudioControlsSettings,
      "category",
      ["voice-chat", "master", "race-engineer", "radar"].flatMap((category) =>
        ["volume-down", "mute", "mute-driver"].flatMap((action) =>
          ["legacy", "split", "joined-pill"].map((keyStyle) => ({ category, action, keyStyle })),
        ),
      ),
    ),
    dials: dialsOf(AudioControlsSettings, "category"),
    bindings: bindingsOf("audio-controls", "audio-controls-dial"),
  }),
  moved("pit-crew", () => new PitCrew(), {
    keys: keysOf(PitCrewSettings, "mode"),
    bindings: [],
  }),
  moved("telemetry-control", () => new TelemetryControl(), {
    // Without the two that write a file.
    keys: keysOf(TelemetryControlSettings, "mode").filter(
      ({ mode }) => mode !== "snapshot" && mode !== "capture-profile",
    ),
    bindings: bindingsOf("telemetry-control"),
  }),
  moved("chat", () => new Chat(), {
    keys: keysOf(ChatSettings, "mode", [
      { mode: "send-message", message: "Hello {{telemetry.Lap}}", keyText: "HI" },
      { mode: "macro", macroNumber: 7 },
    ]),
    bindings: bindingsOf("chat"),
  }),
  moved("race-admin", () => new RaceAdmin(), {
    keys: keysOf(RaceAdminSettings, "mode", [
      { mode: "black-flag", driverTarget: "specific", carNumber: "7" },
      { mode: "message-all", message: "Lap {{telemetry.Lap}}" },
    ]),
    bindings: [],
  }),
  moved("camera-controls", () => new CameraControls(), {
    keys: keysOf(CameraControlsSettings, "target", [
      { target: "cycle-camera", cameraGroupSubset: { groups: { Cockpit: true, Chase: true } } },
      { target: "switch-by-position", position: 2 },
      { target: "switch-by-car-number", carNumber: "7" },
    ]),
    dials: dialsOf(CameraControlsSettings, "mode"),
    bindings: bindingsOf("camera-focus", "camera-focus-dial"),
    scenes: {
      "in the race": {},
      "from another car": {
        telemetry: telemetry({ CamCarIdx: 5, CamGroupNumber: 4, CamCameraNumber: 2 }),
        session: withCameras,
      },
      "from a group none of its settings name": {
        telemetry: telemetry({ CamCarIdx: 5, CamGroupNumber: 7, CamCameraNumber: 1 }),
        session: withCameras,
      },
      "in a replay": {
        telemetry: { ...IN_A_REPLAY.telemetry, CamCarIdx: 5, CamGroupNumber: 2, CamCameraNumber: 1 },
        session: withCameras,
      },
    },
  }),
];
