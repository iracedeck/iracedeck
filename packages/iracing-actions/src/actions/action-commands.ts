/**
 * What every mode of every action asks of the sim (#612, #714), by the action's
 * key, and the setting that selects the mode.
 *
 * A mode names the intents it sends, or a descriptor of its own for something
 * only iRacing has (its chat, a black box) or that sends the sim nothing.
 * `describeActions` joins this with one sim's routes into how each mode talks
 * to that sim: `data/action-comms.json`, which the settings page's status line
 * and the docs read. After an edit here, or to a `*-commands.ts` or
 * `*-modes.ts` it reads, run `pnpm generate:action-comms`; a freshness test
 * guards it.
 *
 * Actions that only show something or work within the plugin (Session Info,
 * Telemetry Display, Pit Crew, Camera Cycle) are absent on purpose: they send
 * the sim no command, so they get no status line and no icon warning.
 */
import { type CommDescriptor, keybind, keybindFixed, keybindKeys, type ModeNeeds } from "@iracedeck/deck-core";

import { AI_SPOTTER_COMMANDS } from "./ai-spotter-controls/ai-spotter-controls-commands.js";
import { AUDIO_CONTROLS_COMMANDS, AUDIO_CONTROLS_DIAL_COMMANDS } from "./audio-controls/audio-controls-commands.js";
import { BLACK_BOX_COMMANDS, BLACK_BOX_DIAL_COMMANDS } from "./black-box-selector/black-box-selector-commands.js";
import {
  CAMERA_CONTROLS_COMMANDS,
  CAMERA_DIAL_GESTURE_COMMANDS,
  CAMERA_DIAL_TURN_COMMANDS,
} from "./camera-controls/camera-controls-commands.js";
import {
  CAMERA_EDITOR_ADJUSTMENT_COMMANDS,
  CAMERA_EDITOR_ADJUSTMENT_DIAL_COMMANDS,
} from "./camera-editor-adjustments/camera-editor-adjustments-commands.js";
import { CAMERA_EDITOR_CONTROL_COMMANDS } from "./camera-editor-controls/camera-editor-controls-commands.js";
import { CAR_CONTROL_COMMANDS } from "./car-control/car-control-commands.js";
import { COCKPIT_MISC_COMMANDS, COCKPIT_MISC_DIAL_COMMANDS } from "./cockpit-misc/cockpit-misc-commands.js";
import { FORCE_FEEDBACK_COMMANDS, FORCE_FEEDBACK_DIAL_COMMANDS } from "./force-feedback/force-feedback-commands.js";
import { FUEL_DIAL_GESTURE_COMMANDS, FUEL_SERVICE_COMMANDS } from "./fuel-service/fuel-service-commands.js";
import { LOOK_DIRECTION_COMMANDS } from "./look-direction/look-direction-commands.js";
import { MEDIA_CAPTURE_COMMANDS } from "./media-capture/media-capture-commands.js";
import { PIT_QUICK_ACTIONS_COMMANDS } from "./pit-quick-actions/pit-quick-actions-commands.js";
import {
  REPLAY_CONTROL_COMMANDS,
  REPLAY_DIAL_GESTURE_COMMANDS,
  REPLAY_DIAL_TURN_COMMANDS,
} from "./replay-control/replay-control-commands.js";
import { REPLAY_MARKERS_COMMANDS, REPLAY_MARKERS_DIAL_COMMANDS } from "./replay-markers/replay-markers-commands.js";
import { SETUP_AERO_COMMANDS, SETUP_AERO_DIAL_COMMANDS } from "./setup-aero/setup-aero-modes.js";
import { SETUP_BRAKES_COMMANDS, SETUP_BRAKES_DIAL_COMMANDS } from "./setup-brakes/setup-brakes-modes.js";
import { SETUP_CHASSIS_COMMANDS, SETUP_CHASSIS_DIAL_COMMANDS } from "./setup-chassis/setup-chassis-modes.js";
import { SETUP_ENGINE_COMMANDS, SETUP_ENGINE_DIAL_COMMANDS } from "./setup-engine/setup-engine-modes.js";
import { SETUP_FUEL_COMMANDS, SETUP_FUEL_DIAL_COMMANDS } from "./setup-fuel/setup-fuel-modes.js";
import { SETUP_HYBRID_COMMANDS, SETUP_HYBRID_DIAL_COMMANDS } from "./setup-hybrid/setup-hybrid-modes.js";
import { SETUP_TRACTION_COMMANDS, SETUP_TRACTION_DIAL_COMMANDS } from "./setup-traction/setup-traction-modes.js";
import { SPLITS_COMMANDS, SPLITS_DIAL_COMMANDS } from "./splits-delta-cycle/splits-delta-cycle-commands.js";
import { TELEMETRY_CONTROL_COMMANDS } from "./telemetry-control/telemetry-control-commands.js";
import { TIRE_SERVICE_COMMANDS } from "./tire-service/tire-service-commands.js";
import { TOGGLE_UI_COMMANDS } from "./toggle-ui-elements/toggle-ui-elements-commands.js";
import { VIEW_ADJUSTMENT_COMMANDS, VIEW_ADJUSTMENT_TURNS } from "./view-adjustment/view-adjustment-commands.js";

const api: CommDescriptor = { method: "api" };
const chat: CommDescriptor = { method: "chat" };

/** The same descriptor for each of `modes`. */
function every(descriptor: CommDescriptor, modes: readonly string[]): Record<string, CommDescriptor> {
  return Object.fromEntries(modes.map((mode) => [mode, descriptor]));
}

/** One surface of an action. */
export interface ActionCommands {
  /** The setting whose value selects the mode, so the page knows which one to watch. */
  readonly modeSetting: string;
  readonly modes: Readonly<Record<string, ModeNeeds>>;
}

function entry(modeSetting: string, modes: ActionCommands["modes"]): ActionCommands {
  return { modeSetting, modes };
}

export const ACTION_COMMANDS: Readonly<Record<string, ActionCommands>> = {
  // One entry for BOTH Fuel Service surfaces (#759): the keypad modes (keyed by
  // the `mode` setting) and the dial gesture-slot values (the dial PI passes its
  // own mode-setting per slot, e.g. `dial.pressAction`) share one map; the keys
  // don't collide.
  "fuel-service": entry("mode", { ...FUEL_SERVICE_COMMANDS, ...FUEL_DIAL_GESTURE_COMMANDS }),

  "tire-service": entry("mode", TIRE_SERVICE_COMMANDS),

  "black-box-selector": entry("mode", BLACK_BOX_COMMANDS),

  "black-box-selector-dial": entry("dial.rotation", BLACK_BOX_DIAL_COMMANDS),

  "splits-delta-cycle": entry("mode", SPLITS_COMMANDS),

  "splits-delta-cycle-dial": entry("dial.rotation", SPLITS_DIAL_COMMANDS),

  "look-direction": entry("direction", LOOK_DIRECTION_COMMANDS),

  "car-control": entry("control", CAR_CONTROL_COMMANDS),

  "view-adjustment": entry("adjustment", VIEW_ADJUSTMENT_COMMANDS),

  "view-adjustment-dial": entry("dial.setting", {
    ...VIEW_ADJUSTMENT_TURNS,
    "recenter-vr": VIEW_ADJUSTMENT_COMMANDS["recenter-vr"],
  }),

  "camera-editor-adjustments": entry("adjustment", CAMERA_EDITOR_ADJUSTMENT_COMMANDS),

  "camera-editor-adjustments-dial": entry("dial.setting", CAMERA_EDITOR_ADJUSTMENT_DIAL_COMMANDS),

  "camera-editor-controls": entry("control", CAMERA_EDITOR_CONTROL_COMMANDS),

  "camera-focus": entry("target", CAMERA_CONTROLS_COMMANDS),

  "camera-focus-dial": entry("dial.mode", { ...CAMERA_DIAL_TURN_COMMANDS, ...CAMERA_DIAL_GESTURE_COMMANDS }),

  "cockpit-misc": entry("control", COCKPIT_MISC_COMMANDS),

  "cockpit-misc-dial": entry("dial.setting", COCKPIT_MISC_DIAL_COMMANDS),

  "force-feedback": entry("mode", FORCE_FEEDBACK_COMMANDS),

  "force-feedback-dial": entry("dial.setting", FORCE_FEEDBACK_DIAL_COMMANDS),

  chat: entry("mode", {
    "open-chat": api,
    reply: api,
    cancel: api,
    "send-message": api,
    macro: api,
    whisper: keybind("chatWhisper"),
    toggle: keybind("chatToggle"),
  }),

  "audio-controls": entry("category", AUDIO_CONTROLS_COMMANDS),

  // The dial of Audio Controls (#782): a turn by `dial.category`, a press by
  // `dial.pressAction`, in one map, since the values don't collide. The page
  // reads from the presses' maps which categories offer each (#863, #1015).
  "audio-controls-dial": entry("dial.category", AUDIO_CONTROLS_DIAL_COMMANDS),

  "toggle-ui-elements": entry("element", TOGGLE_UI_COMMANDS),

  "ai-spotter-controls": entry("control", AI_SPOTTER_COMMANDS),

  // --- Setup actions (mode setting "setting"): view-* modes nudge-and-read via
  // both the increase AND decrease keys; adjust modes pick one by `direction`. ---

  "setup-aero": entry("setting", SETUP_AERO_COMMANDS),

  // The dial surface of the merged Setup Aero action (#799). qualifying-tape
  // rotates too (its strip is label-only — iRacing exposes no tape value); the
  // press gesture can toggle the RF brake ducts.
  "setup-aero-dial": entry("dial.setting", SETUP_AERO_DIAL_COMMANDS),

  "setup-brakes": entry("setting", SETUP_BRAKES_COMMANDS),

  // The dial surface of the merged Setup Brakes action (#775) — consumed only by
  // the dial section of setup-brakes.ejs. It can't share the keypad map above:
  // the same mode names carry different descriptors per surface (keypad
  // `brake-bias` is direction-keyed via `dir`, dial rotation requires BOTH keys
  // via `pair` since the dial has no `direction` setting). The ABS-toggle press
  // gesture is a single keybind. View modes and ABS Toggle as a rotation mode
  // are intentionally absent.
  "setup-brakes-dial": entry("dial.setting", SETUP_BRAKES_DIAL_COMMANDS),

  "setup-chassis": entry("setting", SETUP_CHASSIS_COMMANDS),

  // The dial surface of the merged Setup Chassis action (#800). The LR/RR
  // springs show the pending next-pit-stop offset (#953); shocks rotate too but
  // their strips are label-only (iRacing exposes no telemetry for them).
  "setup-chassis-dial": entry("dial.setting", {
    ...SETUP_CHASSIS_DIAL_COMMANDS,
    // The #818 sequence needs the target box AND a prime box (Lap Timing is
    // the preferred prime) — declare both so the status line can't show a
    // green check while showBlackBox() would skip for want of a prime.
    "show-pit-stop-black-box": keybindKeys(["blackBoxLapTiming", "blackBoxPitStop"]),
    // Plugin-internal flip of dial.setting — no binding needed; declared so
    // the status line renders the explicit confirmation instead of nothing.
    "toggle-spring-side": keybindFixed(),
  }),

  "setup-engine": entry("setting", SETUP_ENGINE_COMMANDS),

  // The dial surface of the merged Setup Engine action (#798). No press gesture;
  // boost-level rotates too (its strip is label-only — iRacing exposes no boost value).
  "setup-engine-dial": entry("dial.setting", SETUP_ENGINE_DIAL_COMMANDS),

  "setup-fuel": entry("setting", SETUP_FUEL_COMMANDS),

  // The dial surface of the merged Setup Fuel action (#797). Rotation adjusts the
  // in-car fuel mixture / cut (distinct from the Fuel Service pit-fuel dial, #759);
  // the press gesture can toggle FCY mode.
  "setup-fuel-dial": entry("dial.setting", SETUP_FUEL_DIAL_COMMANDS),

  "setup-hybrid": entry("setting", SETUP_HYBRID_COMMANDS),

  // The dial surface of the merged Setup Hybrid action (#796). No press gesture
  // (Setup Hybrid has no natural toggle); View modes + HYS holds stay keypad-only.
  "setup-hybrid-dial": entry("dial.setting", SETUP_HYBRID_DIAL_COMMANDS),

  "setup-traction": entry("setting", SETUP_TRACTION_COMMANDS),

  // The dial surface of the merged Setup Traction action (#795) — consumed only
  // by the dial section of setup-traction.ejs. Separate from the keypad map: the
  // same mode names ask for different things per surface (a keypad `tc-slot-N`
  // for one step, a dial for both).
  "setup-traction-dial": entry("dial.setting", SETUP_TRACTION_DIAL_COMMANDS),

  // --- API / chat actions (no binding required) ---

  "media-capture": entry("mode", MEDIA_CAPTURE_COMMANDS),

  "pit-quick-actions": entry("mode", PIT_QUICK_ACTIONS_COMMANDS),

  "replay-control": entry("mode", REPLAY_CONTROL_COMMANDS),

  // The dial surface of Replay Control (#1316). Rotation is keyed by `dial.mode`:
  // The gesture-slot values (dial.pressAction / .longPressAction / .tapAction /
  // .longTouchAction) share the map, as on the other dials. "none" is omitted:
  // it issues no command. Separate from the keypad map above because
  // `play-pause`, `jump-to-live` and `jump-to-race-start` are values of both.
  "replay-control-dial": entry("dial.mode", { ...REPLAY_DIAL_TURN_COMMANDS, ...REPLAY_DIAL_GESTURE_COMMANDS }),

  "replay-navigation": entry(
    "navigation",
    every(api, [
      "next-session",
      "prev-session",
      "next-lap",
      "prev-lap",
      "next-incident",
      "prev-incident",
      "jump-to-start",
      "jump-to-end",
      "set-play-position",
      "search-session-time",
      "erase-tape",
    ]),
  ),

  // Replay Markers (#1162): Next / Previous jump through the shared replay jump
  // sequence (`replay-engine`'s `replay-jump-playback.ts`, #1276) — a pause when the replay
  // is moving, one setPlayPosition and, once it has landed, the speed the Replay
  // jump playback setting asks for — every one a broadcast, so both are `api`.
  // Add and Delete are intentionally omitted — they only write the plugin's own
  // replay store and send nothing to iRacing, so the status line renders nothing
  // for them (like Fuel Service's "switch-mode").
  "replay-markers": entry("mode", REPLAY_MARKERS_COMMANDS),

  // The dial surface of Replay Markers (#1230). Rotation steps through the
  // markers with the same jump sequence as the keypad's Next / Previous, one
  // jump per rotation event, so `step` is `api`; the Add and Delete gesture
  // values are absent, as the keypad's are, because the markers live in
  // iRaceDeck's own store and send nothing to iRacing. `modeSetting` names the
  // (control-less) rotation slot, so the PI's status line falls back to its
  // `default-mode="step"`.
  "replay-markers-dial": entry("dial.rotation", REPLAY_MARKERS_DIAL_COMMANDS),

  "replay-speed": entry("direction", every(api, ["increase", "decrease"])),

  "replay-transport": entry(
    "transport",
    every(api, ["play", "pause", "stop", "fast-forward", "rewind", "slow-motion", "frame-forward", "frame-backward"]),
  ),

  "telemetry-control": entry("mode", TELEMETRY_CONTROL_COMMANDS),

  "race-admin": entry("mode", {
    ...every(chat, [
      "yellow",
      "black-flag",
      "dq-driver",
      "show-dqs-field",
      "show-dqs-driver",
      "clear-penalties",
      "clear-all",
      "wave-around",
      "eol",
      "pit-close",
      "pit-open",
      "pace-laps",
      "single-file-restart",
      "double-file-restart",
      "advance-session",
      "grid-set",
      "grid-start",
      "track-state",
      "grant-admin",
      "revoke-admin",
      "remove-driver",
      "enable-chat-all",
      "enable-chat-driver",
      "disable-chat-all",
      "disable-chat-driver",
      "message-all",
      "rc-message",
    ]),
    // Navigation only (#732) — stores the shared admin target and switches
    // profile; no iRacing command and nothing to configure. With a pending
    // focus intent (#790, set by Camera Controls' focus-select-car mode), the
    // press instead issues a `camera.switchNum` API call and stays on the grid.
    "select-car": keybindFixed(),
  }),
};
