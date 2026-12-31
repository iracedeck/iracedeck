/**
 * Per-mode sim-communication catalog (issue #612) — authoritative source.
 *
 * Maps every (action, mode) to how it talks to iRacing: the iRacing API, a key
 * binding (keyboard OR SimHub, possibly resolved from a secondary setting), or
 * a chat command. The PI binding-status line and the docs read the GENERATED
 * `data/action-comms.json`; regenerate it with `pnpm generate:action-comms`
 * after editing this file (a freshness test guards the two staying in sync).
 *
 * An action that has moved to the neutral commands (#714) declares per mode
 * what it asks for, and its entry here is those joined with iRacing's table of
 * routes. This file goes when the last action has moved.
 *
 * Classification is the code-verified audit in
 * `docs/superpowers/specs/2026-05-31-comms-method-audit.md`.
 *
 * Each action entry also records `modeSetting` — the name of the action setting
 * whose value selects the mode — so the PI knows which setting to watch. It is
 * emitted under the reserved `_meta` key inside each action's map.
 *
 * Display-only / internal actions (session-info, telemetry-display, pit-crew,
 * camera-cycle) are intentionally absent: they issue no iRacing command, so they
 * get no status line and no icon warning. Camera Controls carries BOTH surfaces
 * (`camera-focus` keypad, `camera-focus-dial`): almost every camera mode is an
 * SDK command, but two are key bindings. Cycle Sub-Camera taps the sim's own
 * Next / Previous Sub Camera bindings — iRacing's camera switch broadcasts act
 * on the focus and the group only, their `camera` argument never selects a
 * sub-camera (issue #852). Cycle by Track Order taps iRacing's Next / Previous
 * Car, the keys Replay Control's car modes tap, so the sim picks the car ahead /
 * behind on track and gets it right inside a replay (issue #1277).
 */
import {
  type ActionCommMap,
  type CommDescriptor,
  keybind,
  keybindAnyKeys,
  keybindBy,
  keybindFixed,
  keybindKeys,
} from "@iracedeck/deck-core";
import { CAR_CYCLE_BINDING_KEYS } from "@iracedeck/deck-iracing/car-cycle-bindings";
import { IRACING_ROUTES } from "@iracedeck/deck-iracing/intent-routes";

import { AI_SPOTTER_COMMANDS } from "./ai-spotter-controls/ai-spotter-controls-commands.js";
import {
  dialMuteBindingMap,
  dialMuteDriverBindingMap,
  dialSkipCallBindingMap,
  type KeybindDialCategory,
  rotationBindingKeys,
} from "./audio-controls/audio-controls-settings.js";
import { BLACK_BOX_COMMANDS, BLACK_BOX_DIAL_COMMANDS } from "./black-box-selector/black-box-selector-commands.js";
import { SUB_CAMERA_BINDING_KEYS } from "./camera-controls/sub-camera-bindings.js";
import {
  CAMERA_EDITOR_ADJUSTMENT_COMMANDS,
  CAMERA_EDITOR_ADJUSTMENT_DIAL_COMMANDS,
} from "./camera-editor-adjustments/camera-editor-adjustments-commands.js";
import { CAMERA_EDITOR_CONTROL_COMMANDS } from "./camera-editor-controls/camera-editor-controls-commands.js";
import { WIPERS_AND_VISOR_BINDING_KEYS } from "./car-control/wipers-and-visor-bindings.js";
import { COCKPIT_MISC_COMMANDS, COCKPIT_MISC_DIAL_COMMANDS } from "./cockpit-misc/cockpit-misc-commands.js";
import { describeModes } from "./describe-commands.js";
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
import { SETUP_AERO_COMMANDS, SETUP_AERO_DIAL_COMMANDS } from "./setup-aero/setup-aero-modes.js";
import { SETUP_BRAKES_COMMANDS, SETUP_BRAKES_DIAL_COMMANDS } from "./setup-brakes/setup-brakes-modes.js";
import { SETUP_CHASSIS_COMMANDS, SETUP_CHASSIS_DIAL_COMMANDS } from "./setup-chassis/setup-chassis-modes.js";
import { SETUP_ENGINE_COMMANDS, SETUP_ENGINE_DIAL_COMMANDS } from "./setup-engine/setup-engine-modes.js";
import { SETUP_FUEL_COMMANDS, SETUP_FUEL_DIAL_COMMANDS } from "./setup-fuel/setup-fuel-modes.js";
import { SETUP_HYBRID_COMMANDS, SETUP_HYBRID_DIAL_COMMANDS } from "./setup-hybrid/setup-hybrid-modes.js";
import { SETUP_TRACTION_COMMANDS, SETUP_TRACTION_DIAL_COMMANDS } from "./setup-traction/setup-traction-modes.js";
import { SPLITS_COMMANDS, SPLITS_DIAL_COMMANDS } from "./splits-delta-cycle/splits-delta-cycle-commands.js";
import { TIRE_SERVICE_COMMANDS } from "./tire-service/tire-service-commands.js";
import { TOGGLE_UI_COMMANDS } from "./toggle-ui-elements/toggle-ui-elements-commands.js";
import { VIEW_ADJUSTMENT_COMMANDS, VIEW_ADJUSTMENT_TURNS } from "./view-adjustment/view-adjustment-commands.js";

const api: CommDescriptor = { method: "api" };
const chat: CommDescriptor = { method: "chat" };

/** Build a `{ mode: <descriptor> }` map for a list of same-method modes. */
function allApi(modes: string[]): ActionCommMap {
  return Object.fromEntries(modes.map((m) => [m, api]));
}
function allChat(modes: string[]): ActionCommMap {
  return Object.fromEntries(modes.map((m) => [m, chat]));
}

/** Per-action metadata carried alongside the mode map. */
export interface ActionCommMeta {
  /** Name of the action setting whose value selects the mode. */
  modeSetting: string;
}

/**
 * An action's mode map plus its `_meta`. The PI reads both from the JSON.
 *
 * The index signature has to admit `ActionCommMeta`, because `_meta` is a real
 * key of this object rather than a sibling of it — that shape is fixed by the
 * generated `data/action-comms.json`, which the PI reads as
 * `__comms._meta.modeSetting` alongside the mode keys. Writing this as
 * `ActionCommMap & { _meta: ActionCommMeta }` looked tidier but was
 * uninhabitable: the intersection required `_meta` to satisfy the
 * `CommDescriptor` index signature too, so no value could ever produce one.
 * Nothing caught it because this package had no `tsconfig.json` (#1078).
 */
export type ActionCommEntry = {
  [mode: string]: CommDescriptor | ActionCommMeta;
  _meta: ActionCommMeta;
};

function entry(modeSetting: string, modes: ActionCommMap): ActionCommEntry {
  return { _meta: { modeSetting }, ...modes };
}

/**
 * Setup `view-*` mode: nudges-and-reads via the adjustment's increase AND
 * decrease keys (both required — warn if either is unset).
 */
function pair(increase: string, decrease: string): CommDescriptor {
  return keybindKeys([increase, decrease]);
}

/**
 * The Audio Controls dial's rotation descriptor for a keybind category, taken
 * from the settings module's own binding table (the surface dispatches from
 * that table, so the PI status line can't describe a different key).
 */
function dialRotation(category: KeybindDialCategory): CommDescriptor {
  return keybindKeys(rotationBindingKeys(category));
}

export const COMMS_CATALOG: Record<string, ActionCommEntry> = {
  // One entry for BOTH Fuel Service surfaces (#759): the keypad modes (keyed by
  // the `mode` setting) and the dial gesture-slot values (the dial PI passes its
  // own mode-setting per slot, e.g. `dial.pressAction`) share one map; the keys
  // don't collide.
  "fuel-service": entry(
    "mode",
    describeModes({ ...FUEL_SERVICE_COMMANDS, ...FUEL_DIAL_GESTURE_COMMANDS }, IRACING_ROUTES),
  ),

  "tire-service": entry("mode", describeModes(TIRE_SERVICE_COMMANDS, IRACING_ROUTES)),

  "black-box-selector": entry("mode", describeModes(BLACK_BOX_COMMANDS, IRACING_ROUTES)),

  "black-box-selector-dial": entry("dial.rotation", describeModes(BLACK_BOX_DIAL_COMMANDS, IRACING_ROUTES)),

  "splits-delta-cycle": entry("mode", describeModes(SPLITS_COMMANDS, IRACING_ROUTES)),

  "splits-delta-cycle-dial": entry("dial.rotation", describeModes(SPLITS_DIAL_COMMANDS, IRACING_ROUTES)),

  "look-direction": entry("direction", describeModes(LOOK_DIRECTION_COMMANDS, IRACING_ROUTES)),

  "car-control": entry("control", {
    "pit-speed-limiter": keybind("carControlPitSpeedLimiter"),
    "push-to-pass": keybind("carControlPushToPass"),
    drs: keybind("carControlDrs"),
    "headlight-flash": keybind("carControlHeadlightFlash"),
    "tear-off-visor": keybind("carControlTearOffVisor"),
    // Sends the visor binding in an open-cockpit car and the wiper bindings in a closed
    // one (#1463), so the PI warns only when none of the three is bound: a driver of one
    // kind of car never binds the other side. The key's own warning follows the car.
    "wipers-and-visor": keybindAnyKeys([...WIPERS_AND_VISOR_BINDING_KEYS]),
    ignition: keybind("carControlIgnition"),
    starter: keybind("carControlStarter"),
    "enter-exit-tow": keybind("carControlEnterExitTow"),
    "pause-sim": keybind("carControlPauseSim"),
    handbrake: keybind("carControlHandbrake"),
    "second-clutch": keybind("carControlSecondClutch"),
    "second-up-shift": keybind("carControlSecondUpShift"),
    "second-down-shift": keybind("carControlSecondDownShift"),
    // Hardcoded Escape — no user binding.
    escape: keybindFixed(),
  }),

  "view-adjustment": entry("adjustment", describeModes(VIEW_ADJUSTMENT_COMMANDS, IRACING_ROUTES)),

  "view-adjustment-dial": entry(
    "dial.setting",
    describeModes({ ...VIEW_ADJUSTMENT_TURNS, "recenter-vr": VIEW_ADJUSTMENT_COMMANDS["recenter-vr"] }, IRACING_ROUTES),
  ),

  "camera-editor-adjustments": entry("adjustment", describeModes(CAMERA_EDITOR_ADJUSTMENT_COMMANDS, IRACING_ROUTES)),

  "camera-editor-adjustments-dial": entry(
    "dial.setting",
    describeModes(CAMERA_EDITOR_ADJUSTMENT_DIAL_COMMANDS, IRACING_ROUTES),
  ),

  "camera-editor-controls": entry("control", describeModes(CAMERA_EDITOR_CONTROL_COMMANDS, IRACING_ROUTES)),

  // Camera Controls' KEYPAD surface. Every mode is an SDK camera broadcast
  // (`getCommands().camera.*`) except Cycle Sub-Camera, which taps iRacing's
  // own Next / Previous Sub Camera bindings (#852), and Cycle by Track Order,
  // which taps its Next / Previous Car bindings (#1277) — see the header note.
  // `focus-select-car` opens a Stream Deck profile rather than talking to
  // iRacing, so it is deliberately absent (nothing to report).
  "camera-focus": entry("target", {
    "change-camera": api,
    "cycle-camera": api,
    "cycle-sub-camera": keybindBy("direction", {
      next: SUB_CAMERA_BINDING_KEYS.next,
      previous: SUB_CAMERA_BINDING_KEYS.previous,
    }),
    "cycle-car": api,
    "cycle-track-order": keybindBy("direction", {
      next: CAR_CYCLE_BINDING_KEYS.next,
      previous: CAR_CYCLE_BINDING_KEYS.previous,
    }),
    "cycle-driving": api,
    "focus-your-car": api,
    "focus-on-leader": api,
    "focus-on-incident": api,
    "focus-on-most-exciting": api,
    "switch-by-position": api,
    "switch-by-car-number": api,
    "set-camera-state": api,
    // Auto Group on Car Change (#1656): switches the camera's group through SDK
    // camera broadcasts only, so it needs no binding.
    "auto-group": api,
  }),

  // The dial surface of Camera Controls (#803). Rotation cycles the camera or
  // the focused car and the press gestures center on the player's car / switch
  // camera — all iRacing SDK camera commands (`getCommands().camera.*`) except
  // Sub-Camera rotation, which taps iRacing's sub-camera bindings (#852), and
  // Track Order rotation, which taps its Next / Previous Car bindings (#1277). The
  // dial reuses the keypad's own cycle/focus dispatch, so both surfaces share
  // one mechanism per mode. _meta.modeSetting = "dial.mode".
  "camera-focus-dial": entry("dial.mode", {
    camera: api,
    // Rotation taps BOTH sub-camera bindings depending on direction (#852), so
    // either one unset warns — the `pair` form the other cycle dials use.
    "sub-camera": pair(SUB_CAMERA_BINDING_KEYS.next, SUB_CAMERA_BINDING_KEYS.previous),
    "car-number": api,
    "race-position": api,
    // Clockwise taps Next Car, counter-clockwise Previous Car (#1277) — either
    // one unset warns, as for Sub-Camera.
    "track-order": pair(CAR_CYCLE_BINDING_KEYS.next, CAR_CYCLE_BINDING_KEYS.previous),
    driving: api,
    // Gesture-slot values (dial.pressAction / .longPressAction / .tapAction /
    // .longTouchAction) — each an SDK camera command. "none" is omitted (it
    // issues no command). Kept complete so the catalog documents every gesture.
    "focus-my-car": api,
    "change-camera": api,
    "focus-on-leader": api,
    "focus-on-incident": api,
    "focus-on-most-exciting": api,
    // Auto Group on/off (#1656): the dial's own list, SDK camera broadcasts only.
    "auto-group": api,
  }),

  "cockpit-misc": entry("control", describeModes(COCKPIT_MISC_COMMANDS, IRACING_ROUTES)),

  "cockpit-misc-dial": entry("dial.setting", describeModes(COCKPIT_MISC_DIAL_COMMANDS, IRACING_ROUTES)),

  "force-feedback": entry("mode", describeModes(FORCE_FEEDBACK_COMMANDS, IRACING_ROUTES)),

  "force-feedback-dial": entry("dial.setting", describeModes(FORCE_FEEDBACK_DIAL_COMMANDS, IRACING_ROUTES)),

  chat: entry("mode", {
    "open-chat": api,
    reply: api,
    cancel: api,
    "send-message": api,
    macro: api,
    whisper: keybind("chatWhisper"),
    toggle: keybind("chatToggle"),
  }),

  "audio-controls": entry("category", {
    "push-to-talk": keybind("audioControlsPushToTalk"),
    "voice-chat": keybindBy("action", {
      "volume-up": "audioVoiceChatVolumeUp",
      "volume-down": "audioVoiceChatVolumeDown",
      mute: "audioVoiceChatMute",
      // iRacing's *Mute a Driver* — the per-driver mute (#863).
      "mute-driver": "audioVoiceChatMuteDriver",
    }),
    master: keybindBy("action", {
      "volume-up": "audioMasterVolumeUp",
      "volume-down": "audioMasterVolumeDown",
    }),
    // Plugin audio, not iRacing — no binding.
    "race-engineer": keybindFixed(),
    radar: keybindFixed(),
  }),

  // The dial surface of Audio Controls (#782): rotation is keyed by
  // `dial.category` (BOTH volume keys required for the keybind categories; the
  // internal categories drive plugin audio — no binding), press by
  // `dial.pressAction` — one shared map, the value sets don't collide (the
  // #759 shared-map pattern). A separate entry from the keypad map because
  // the same category values need different descriptors per surface (keypad
  // resolves one key via the `action` setting; dial rotation needs the pair).
  // The spotter category (#809) reuses the AI Spotter Controls bindings —
  // louder/quieter for rotation, silence for Skip Spotter Call. Every keybind
  // descriptor here is DERIVED from the settings module's tables, so the PI
  // status line and the surface's dispatch can't disagree. The PI hides the
  // press status line for internal-category Mute / Unmute (plugin audio,
  // nothing to configure); "none" is omitted so its line renders nothing.
  // Mute a Driver (#863) and Skip Spotter Call (#1015) are presses with their
  // own tables — the PI derives which categories offer each (voice chat only,
  // spotter only) from this entry's keyBy maps.
  "audio-controls-dial": entry("dial.category", {
    "voice-chat": dialRotation("voice-chat"),
    master: dialRotation("master"),
    spotter: dialRotation("spotter"),
    "race-engineer": keybindFixed(),
    radar: keybindFixed(),
    "push-to-talk": keybind("audioControlsPushToTalk"),
    "mute-unmute": keybindBy("dial.category", dialMuteBindingMap()),
    "mute-driver": keybindBy("dial.category", dialMuteDriverBindingMap()),
    "skip-call": keybindBy("dial.category", dialSkipCallBindingMap()),
  }),

  "toggle-ui-elements": entry("element", describeModes(TOGGLE_UI_COMMANDS, IRACING_ROUTES)),

  "ai-spotter-controls": entry("control", describeModes(AI_SPOTTER_COMMANDS, IRACING_ROUTES)),

  // --- Setup actions (mode setting "setting"): view-* modes nudge-and-read via
  // both the increase AND decrease keys; adjust modes pick one by `direction`. ---

  "setup-aero": entry("setting", describeModes(SETUP_AERO_COMMANDS, IRACING_ROUTES)),

  // The dial surface of the merged Setup Aero action (#799). qualifying-tape
  // rotates too (its strip is label-only — iRacing exposes no tape value); the
  // press gesture can toggle the RF brake ducts.
  "setup-aero-dial": entry("dial.setting", describeModes(SETUP_AERO_DIAL_COMMANDS, IRACING_ROUTES)),

  "setup-brakes": entry("setting", describeModes(SETUP_BRAKES_COMMANDS, IRACING_ROUTES)),

  // The dial surface of the merged Setup Brakes action (#775) — consumed only by
  // the dial section of setup-brakes.ejs. It can't share the keypad map above:
  // the same mode names carry different descriptors per surface (keypad
  // `brake-bias` is direction-keyed via `dir`, dial rotation requires BOTH keys
  // via `pair` since the dial has no `direction` setting). The ABS-toggle press
  // gesture is a single keybind. View modes and ABS Toggle as a rotation mode
  // are intentionally absent.
  "setup-brakes-dial": entry("dial.setting", describeModes(SETUP_BRAKES_DIAL_COMMANDS, IRACING_ROUTES)),

  "setup-chassis": entry("setting", describeModes(SETUP_CHASSIS_COMMANDS, IRACING_ROUTES)),

  // The dial surface of the merged Setup Chassis action (#800). The LR/RR
  // springs show the pending next-pit-stop offset (#953); shocks rotate too but
  // their strips are label-only (iRacing exposes no telemetry for them).
  "setup-chassis-dial": entry("dial.setting", {
    ...describeModes(SETUP_CHASSIS_DIAL_COMMANDS, IRACING_ROUTES),
    // The #818 sequence needs the target box AND a prime box (Lap Timing is
    // the preferred prime) — declare both so the status line can't show a
    // green check while showBlackBox() would skip for want of a prime.
    "show-pit-stop-black-box": keybindKeys(["blackBoxLapTiming", "blackBoxPitStop"]),
    // Plugin-internal flip of dial.setting — no binding needed; declared so
    // the status line renders the explicit confirmation instead of nothing.
    "toggle-spring-side": keybindFixed(),
  }),

  "setup-engine": entry("setting", describeModes(SETUP_ENGINE_COMMANDS, IRACING_ROUTES)),

  // The dial surface of the merged Setup Engine action (#798). No press gesture;
  // boost-level rotates too (its strip is label-only — iRacing exposes no boost value).
  "setup-engine-dial": entry("dial.setting", describeModes(SETUP_ENGINE_DIAL_COMMANDS, IRACING_ROUTES)),

  "setup-fuel": entry("setting", describeModes(SETUP_FUEL_COMMANDS, IRACING_ROUTES)),

  // The dial surface of the merged Setup Fuel action (#797). Rotation adjusts the
  // in-car fuel mixture / cut (distinct from the Fuel Service pit-fuel dial, #759);
  // the press gesture can toggle FCY mode.
  "setup-fuel-dial": entry("dial.setting", describeModes(SETUP_FUEL_DIAL_COMMANDS, IRACING_ROUTES)),

  "setup-hybrid": entry("setting", describeModes(SETUP_HYBRID_COMMANDS, IRACING_ROUTES)),

  // The dial surface of the merged Setup Hybrid action (#796). No press gesture
  // (Setup Hybrid has no natural toggle); View modes + HYS holds stay keypad-only.
  "setup-hybrid-dial": entry("dial.setting", describeModes(SETUP_HYBRID_DIAL_COMMANDS, IRACING_ROUTES)),

  "setup-traction": entry("setting", describeModes(SETUP_TRACTION_COMMANDS, IRACING_ROUTES)),

  // The dial surface of the merged Setup Traction action (#795) — consumed only
  // by the dial section of setup-traction.ejs. Separate from the keypad map: the
  // same mode names ask for different things per surface (a keypad `tc-slot-N`
  // for one step, a dial for both).
  "setup-traction-dial": entry("dial.setting", describeModes(SETUP_TRACTION_DIAL_COMMANDS, IRACING_ROUTES)),

  // --- API / chat actions (no binding required) ---

  "media-capture": entry("mode", describeModes(MEDIA_CAPTURE_COMMANDS, IRACING_ROUTES)),

  "pit-quick-actions": entry("mode", describeModes(PIT_QUICK_ACTIONS_COMMANDS, IRACING_ROUTES)),

  // Joined from what the action asks for and how iRacing carries it out (#714).
  "replay-control": entry("mode", describeModes(REPLAY_CONTROL_COMMANDS, IRACING_ROUTES)),

  // The dial surface of Replay Control (#1316). Rotation is keyed by `dial.mode`:
  // The gesture-slot values (dial.pressAction / .longPressAction / .tapAction /
  // .longTouchAction) share the map, as on the other dials. "none" is omitted:
  // it issues no command. Separate from the keypad map above because
  // `play-pause`, `jump-to-live` and `jump-to-race-start` are values of both.
  "replay-control-dial": entry(
    "dial.mode",
    describeModes({ ...REPLAY_DIAL_TURN_COMMANDS, ...REPLAY_DIAL_GESTURE_COMMANDS }, IRACING_ROUTES),
  ),

  "replay-navigation": entry(
    "navigation",
    allApi([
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
  "replay-markers": entry("mode", allApi(["next", "previous"])),

  // The dial surface of Replay Markers (#1230). Rotation steps through the
  // markers with the same jump sequence as the keypad's Next / Previous, one
  // jump per rotation event, so `step` is `api`; the Add and Delete gesture
  // values are absent, as the keypad's are, because the markers live in
  // iRaceDeck's own store and send nothing to iRacing. `modeSetting` names the
  // (control-less) rotation slot, so the PI's status line falls back to its
  // `default-mode="step"`.
  "replay-markers-dial": entry("dial.rotation", { step: api }),

  "replay-speed": entry("direction", allApi(["increase", "decrease"])),

  "replay-transport": entry(
    "transport",
    allApi(["play", "pause", "stop", "fast-forward", "rewind", "slow-motion", "frame-forward", "frame-backward"]),
  ),

  "telemetry-control": entry("mode", {
    "toggle-logging": keybind("telemetryControlToggleLogging"),
    "mark-event": keybind("telemetryControlMarkEvent"),
    ...allApi(["start-recording", "stop-recording", "restart-recording"]),
  }),

  "race-admin": entry("mode", {
    ...allChat([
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
