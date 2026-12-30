import {
  applyGraphicTransform,
  assembleIcon,
  CommonSettings,
  computeGraphicArea,
  type ContextSettingsUpdater,
  DIMMED_OPACITY,
  type EffectiveSettingsValues,
  extractGraphicContent,
  type FirstAppearanceFields,
  generateBorderParts,
  generateTitleText,
  getGlobalBorderSettings,
  getGlobalGraphicSettings,
  getGlobalTitleSettings,
  type IDeckDialDownEvent,
  type IDeckDialRotateEvent,
  type IDeckDialUpEvent,
  type IDeckDidReceiveSettingsEvent,
  type IDeckKeyDownEvent,
  type IDeckTouchTapEvent,
  type IDeckWillAppearEvent,
  type IDeckWillDisappearEvent,
  migrationUpdate,
  parseSvgViewBox,
  type PressShape,
  renderIconTemplate,
  resolveBorderSettings,
  resolveGraphicSettings,
  resolveIconColors,
  resolveTitleSettings,
  svgToDataUri,
} from "@iracedeck/deck-core";
import { getCommands, SimIRacingAction } from "@iracedeck/deck-iracing";
import { carCycleBindingKey } from "@iracedeck/deck-iracing/car-cycle-bindings";
import {
  canAskFocusOn,
  canAskMyCar,
  canStepCarNumber,
  canSwitchByPosition,
  type CarPickReads,
  FOCUS_ON_SWITCH_NAMES,
  type FocusOnTarget,
  noteCameraKeyTap,
  resolveMyCar,
  resolveSwitchCarNumberRaw,
  sendCarNumber,
  sendCarNumberStep,
  sendFocusOn,
  sendMyCar,
  sendSwitchByCarNumber,
  sendSwitchByPosition,
} from "@iracedeck/deck-iracing/car-picks";
// Cycle icons
import cameraNextSvg from "@iracedeck/icons/camera-cycle/camera-next.svg";
import cameraPreviousSvg from "@iracedeck/icons/camera-cycle/camera-previous.svg";
import carNextSvg from "@iracedeck/icons/camera-cycle/car-next.svg";
import carPreviousSvg from "@iracedeck/icons/camera-cycle/car-previous.svg";
import drivingNextSvg from "@iracedeck/icons/camera-cycle/driving-next.svg";
import drivingPreviousSvg from "@iracedeck/icons/camera-cycle/driving-previous.svg";
import subCameraNextSvg from "@iracedeck/icons/camera-cycle/sub-camera-next.svg";
import subCameraPreviousSvg from "@iracedeck/icons/camera-cycle/sub-camera-previous.svg";
import trackPositionAheadSvg from "@iracedeck/icons/camera-cycle/track-position-ahead.svg";
import trackPositionBehindSvg from "@iracedeck/icons/camera-cycle/track-position-behind.svg";
// Focus icons
import autoGroupArtworkSvg from "@iracedeck/icons/camera-focus/auto-group.svg";
import focusOnIncidentSvg from "@iracedeck/icons/camera-focus/focus-on-incident.svg";
import focusOnLeaderSvg from "@iracedeck/icons/camera-focus/focus-on-leader.svg";
import focusOnMostExcitingSvg from "@iracedeck/icons/camera-focus/focus-on-most-exciting.svg";
import focusSelectCarSvg from "@iracedeck/icons/camera-focus/focus-select-car.svg";
import focusYourCarSvg from "@iracedeck/icons/camera-focus/focus-your-car.svg";
import setCameraStateSvg from "@iracedeck/icons/camera-focus/set-camera-state.svg";
import switchByCarNumberSvg from "@iracedeck/icons/camera-focus/switch-by-car-number.svg";
import switchByPositionSvg from "@iracedeck/icons/camera-focus/switch-by-position.svg";
// Camera select icons (per-group icons for cycle-camera preview)
import blimpSvg from "@iracedeck/icons/camera-select/blimp.svg";
import chaseSvg from "@iracedeck/icons/camera-select/chase.svg";
import chopperSvg from "@iracedeck/icons/camera-select/chopper.svg";
import cockpitSvg from "@iracedeck/icons/camera-select/cockpit.svg";
import customGroupSvg from "@iracedeck/icons/camera-select/custom.svg";
import farChaseSvg from "@iracedeck/icons/camera-select/far-chase.svg";
import gearboxSvg from "@iracedeck/icons/camera-select/gearbox.svg";
import gyroSvg from "@iracedeck/icons/camera-select/gyro.svg";
import lfSuspSvg from "@iracedeck/icons/camera-select/lf-susp.svg";
import lrSuspSvg from "@iracedeck/icons/camera-select/lr-susp.svg";
import noseSvg from "@iracedeck/icons/camera-select/nose.svg";
import pitLane2Svg from "@iracedeck/icons/camera-select/pit-lane-2.svg";
import pitLaneSvg from "@iracedeck/icons/camera-select/pit-lane.svg";
import rearChaseSvg from "@iracedeck/icons/camera-select/rear-chase.svg";
import rfSuspSvg from "@iracedeck/icons/camera-select/rf-susp.svg";
import rollBarSvg from "@iracedeck/icons/camera-select/roll-bar.svg";
import rrSuspSvg from "@iracedeck/icons/camera-select/rr-susp.svg";
import scenicSvg from "@iracedeck/icons/camera-select/scenic.svg";
import spectatorSvg from "@iracedeck/icons/camera-select/spectator.svg";
import spotterSvg from "@iracedeck/icons/camera-select/spotter.svg";
import tv1Svg from "@iracedeck/icons/camera-select/tv1.svg";
import tv2Svg from "@iracedeck/icons/camera-select/tv2.svg";
import tv3Svg from "@iracedeck/icons/camera-select/tv3.svg";
import tv4Svg from "@iracedeck/icons/camera-select/tv4.svg";
import tvMixedSvg from "@iracedeck/icons/camera-select/tv-mixed.svg";
import tvStaticSvg from "@iracedeck/icons/camera-select/tv-static.svg";
import {
  type CameraGroup,
  getCameraGroupsFromSessionInfo,
  getCarNumberRawFromSessionInfo,
} from "@iracedeck/iracing-sdk";
import { requestCameraSwitch } from "@iracedeck/replay-engine";
import { getGlobalColors, getGlobalSettings, onGlobalSettingsChange } from "@iracedeck/settings";
import { getLiveRacePositions } from "@iracedeck/sim-events-iracing";
import z from "zod";

import autoGroupTemplate from "../../../icons/camera-controls-auto-group.svg";
import {
  borderColorForState,
  statusBarNA,
  statusBarOff,
  statusBarOn,
  type ToggleState,
} from "../../icons/status-bar.js";
import { carPickFields } from "../../shared/car-pick-settings.js";
import { pressFocusSelectCar } from "../../shared/focus-select-car.js";
import { debugDroppedFields, parseKeepingValidFields } from "../../shared/keep-valid-settings.js";
import { selectorGridProfilesUpdate } from "../../shared/profile-entries.js";
import { cancelTrackOrderSteps, describeCarStep, stepTrackOrder } from "../../shared/track-order-steps.js";
import { unavailableLook } from "../../shared/unavailable-look.js";
import {
  autoGroupNames,
  type AutoGroupPick,
  AutoGroupPickField,
  AutoGroupSubsetField,
  isAutoGroupUnavailable,
} from "./auto-group-pick.js";
import {
  isAutoGroupOwner,
  onAutoGroupChange,
  stopAutoGroup,
  toggleAutoGroup,
  updateAutoGroupSettings,
} from "./auto-group.js";
import { dialModeUpdate, readDialMode, resolvedDialMode, storedDialMode } from "./camera-dial-default.js";
import type { CarouselGlyph } from "./camera-dial-render.js";
import { CameraDialSurface, type DialMode, dialOffersAutoGroup, DialSettings } from "./camera-dial-surface.js";
import {
  CAMERA_GROUPS_SETTING_KEY,
  CHANGE_CAMERA_GROUPS,
  DEFAULT_ENABLED_GROUPS,
  findSessionGroupByNum,
  foldGroupName,
  getNextSelectedGroupEntry,
  matchSessionGroup,
  normalizeGroupName,
  normalizeSessionGroups,
  parseGroupSubset,
  resolveEnabledSessionGroups,
  type SessionGroupMatch,
} from "./camera-groups.js";
import { migrateFocusOnExitingToMostExciting } from "./migrate-focus-on-exiting.js";
import { subCameraBindingKey } from "./sub-camera-bindings.js";
import { type SwitchTargetSettings, switchTargetTemplateValues } from "./switch-target-value.js";

// Re-exported from the shared leaf so existing importers (and tests) keep their
// `camera-controls.js` import path (issue #803 rework).
export {
  CAMERA_GROUPS_SETTING_KEY,
  DEFAULT_CAMERA_GROUPS,
  DEFAULT_ENABLED_GROUPS,
  getNextSelectedGroup,
  parseGroupSubset,
} from "./camera-groups.js";

// Re-exported so consumers (and tests) can reach the keys through the action,
// while `sub-camera-bindings.ts` stays their single definition (issue #852).
export { SUB_CAMERA_BINDING_KEYS } from "./sub-camera-bindings.js";

// --- Target types ---

const CYCLE_TARGET_VALUES = [
  "cycle-camera",
  "cycle-sub-camera",
  "cycle-car",
  "cycle-track-order",
  "cycle-driving",
] as const;

const FOCUS_TARGET_VALUES = [
  "focus-your-car",
  "focus-on-leader",
  "focus-on-incident",
  "focus-on-most-exciting",
  "focus-select-car",
  "switch-by-position",
  "switch-by-car-number",
  "set-camera-state",
] as const;

const CHANGE_CAMERA_TARGET_VALUES = ["change-camera"] as const;

/** Auto Group on Car Change (#1656): a press turns the plugin's one automation on or off. */
const AUTO_GROUP_TARGET_VALUES = ["auto-group"] as const;

const TARGET_VALUES = [
  ...CHANGE_CAMERA_TARGET_VALUES,
  ...CYCLE_TARGET_VALUES,
  ...FOCUS_TARGET_VALUES,
  ...AUTO_GROUP_TARGET_VALUES,
] as const;

type CycleTarget = (typeof CYCLE_TARGET_VALUES)[number];
type Target = (typeof TARGET_VALUES)[number];
type Direction = "next" | "previous";

/** Who asked for a camera switch (#1428 / #1435): the key or dial context, and how the waiter's log names it. */
interface CameraSwitchAsk {
  readonly contextId: string;
  readonly surface: "the key" | "the dial";
  readonly asked: string;
}

/** What a camera switch is, for the waiter: its walk-interrupt name, its log name, and whether it changes the car. */
interface CameraSwitchWhat {
  /** The mode the switch interrupts a lap walk under, after `camera-controls `. */
  readonly by: string;
  readonly name: string;
  /** False for a switch of the camera's angle only, which leaves a lap walk alone. */
  readonly changesCar: boolean;
}

/** What a telemetry-driven cycle step's switch is called in the waiter's log, after its direction. */
const CYCLE_SWITCH_NAMES: Record<Exclude<CycleTarget, "cycle-sub-camera" | "cycle-track-order">, string> = {
  "cycle-camera": "camera group",
  "cycle-car": "car number",
  "cycle-driving": "driving camera",
};

/**
 * The binding key a keypad button depends on, or `null` for the SDK-driven
 * modes (which need no binding). Two modes tap an iRacing key binding: Cycle
 * Sub-Camera (Next / Previous Sub Camera, #852) and Cycle by Track Order (Next
 * / Previous Car, #1277). Drives the per-button missing-binding icon warning
 * (`isBindingMissing`), which is stateless per call so one button's mode never
 * bleeds onto another Camera Controls key.
 */
export function resolveBindingKey(target: Target, direction: Direction = "next"): string | null {
  switch (target) {
    case "cycle-sub-camera":
      return subCameraBindingKey(direction);
    case "cycle-track-order":
      return carCycleBindingKey(direction);
    default:
      return null;
  }
}

function isCycleTarget(target: Target): target is CycleTarget {
  return (CYCLE_TARGET_VALUES as readonly string[]).includes(target);
}

// --- Icon maps ---

/**
 * @internal Exported for testing
 *
 * Cycle icon SVG lookup (target + direction → SVG)
 */
export const CYCLE_ICONS: Record<CycleTarget, Record<Direction, string>> = {
  "cycle-camera": { next: cameraNextSvg, previous: cameraPreviousSvg },
  "cycle-sub-camera": { next: subCameraNextSvg, previous: subCameraPreviousSvg },
  "cycle-car": { next: carNextSvg, previous: carPreviousSvg },
  "cycle-track-order": { next: trackPositionAheadSvg, previous: trackPositionBehindSvg },
  "cycle-driving": { next: drivingNextSvg, previous: drivingPreviousSvg },
};

/**
 * @internal Exported for testing
 *
 * Cycle title configuration (target + direction → title string)
 */
export const CYCLE_TITLES: Record<CycleTarget, Record<Direction, string>> = {
  "cycle-camera": {
    next: "CAMERA\nNEXT",
    previous: "CAMERA\nPREV",
  },
  "cycle-sub-camera": {
    next: "SUB CAM\nNEXT",
    previous: "SUB CAM\nPREV",
  },
  "cycle-car": {
    next: "CAR\nNEXT",
    previous: "CAR\nPREV",
  },
  // Track order (#960) titles the DESTINATION rather than the direction of
  // travel through a list: on a key the whole idea is which car you land on,
  // and "AHEAD" / "BEHIND" also reads distinctly against Cycle Car's
  // NEXT / PREV right beside it. iRacing's Next Car (the tap since #1277)
  // focuses the car ahead on track, Previous Car the car behind.
  "cycle-track-order": {
    next: "CAR\nAHEAD",
    previous: "CAR\nBEHIND",
  },
  "cycle-driving": {
    next: "DRIVING\nNEXT",
    previous: "DRIVING\nPREV",
  },
};

/**
 * Camera group name → camera-select SVG icon, shared by the cycle-camera key
 * (next or current group, #959), its grid, and the dial carousel. Keyed by the
 * canonical name — look it up through `cameraSelectIcon`, never directly.
 */
const CAMERA_SELECT_ICONS: Record<string, string> = {
  Nose: noseSvg,
  Gearbox: gearboxSvg,
  "Roll Bar": rollBarSvg,
  "LF Susp": lfSuspSvg,
  "LR Susp": lrSuspSvg,
  Gyro: gyroSvg,
  "RF Susp": rfSuspSvg,
  "RR Susp": rrSuspSvg,
  Cockpit: cockpitSvg,
  Scenic: scenicSvg,
  TV1: tv1Svg,
  TV2: tv2Svg,
  TV3: tv3Svg,
  "Pit Lane": pitLaneSvg,
  "Pit Lane 2": pitLane2Svg,
  Chopper: chopperSvg,
  Blimp: blimpSvg,
  Chase: chaseSvg,
  "Far Chase": farChaseSvg,
  "Rear Chase": rearChaseSvg,
  "TV Static": tvStaticSvg,
  "TV Mixed": tvMixedSvg,
  TV4: tv4Svg,
  Spotter: spotterSvg,
  Spectator: spectatorSvg,
};

/** {@link CAMERA_SELECT_ICONS} keyed by folded name, for a name typed in another case. */
const CAMERA_SELECT_ICONS_FOLDED = new Map(
  Object.entries(CAMERA_SELECT_ICONS).map(([name, svg]) => [foldGroupName(name), svg]),
);

/**
 * The camera-select icon for a group name in any spelling the sim uses. An own
 * key only: a camera file may name a group `constructor` or `toString` (#1653),
 * which the map would otherwise answer from its prototype.
 */
function cameraSelectIcon(groupName: string): string | undefined {
  const name = normalizeGroupName(groupName);

  if (Object.hasOwn(CAMERA_SELECT_ICONS, name)) return CAMERA_SELECT_ICONS[name];

  // A standard group typed in another case (#1653) is still that group: the
  // press finds it case-insensitively, so its key shows its own artwork.
  return CAMERA_SELECT_ICONS_FOLDED.get(foldGroupName(name));
}

/**
 * The artwork for any named camera group (#1653, spec decision 9): its own
 * camera-select icon, or the one generic custom-group icon for a name without
 * artwork of its own — a group a camera file defines beyond the 25 standard
 * ones. The group's name is the key's title, so one icon serves them all.
 */
function groupIcon(groupName: string): string {
  return cameraSelectIcon(groupName) ?? customGroupSvg;
}

/**
 * @internal Exported for testing
 *
 * Change Camera's stored value → name and icon SVG, built from the shared
 * `CHANGE_CAMERA_GROUPS` list (camera-groups.ts), which the PI test also reads.
 */
export const CAMERA_GROUP_MAP: Record<number, { name: string; icon: string }> = Object.fromEntries(
  Object.entries(CHANGE_CAMERA_GROUPS).map(([num, name]) => [num, { name, icon: CAMERA_SELECT_ICONS[name] }]),
);

const FOCUS_ICONS: Record<string, string> = {
  "focus-your-car": focusYourCarSvg,
  "focus-on-leader": focusOnLeaderSvg,
  "focus-on-incident": focusOnIncidentSvg,
  "focus-on-most-exciting": focusOnMostExcitingSvg,
  "focus-select-car": focusSelectCarSvg,
  "switch-by-position": switchByPositionSvg,
  "switch-by-car-number": switchByCarNumberSvg,
  "set-camera-state": setCameraStateSvg,
};

const FOCUS_TITLES: Record<string, string> = {
  "focus-your-car": "FOCUS\nYOUR CAR",
  "focus-on-leader": "FOCUS\nLEADER",
  "focus-on-incident": "FOCUS\nINCIDENT",
  "focus-on-most-exciting": "MOST\nEXCITING",
  "focus-select-car": "FOCUS\nPICK CAR",
  "switch-by-position": "SWITCH\nTO POS",
  "switch-by-car-number": "SWITCH\nTO CAR",
  "set-camera-state": "SET\nCAM STATE",
};

/**
 * @internal Exported for testing
 *
 * Auto Group on Car Change's default title (#1656, spec decision 7), in every
 * state. Its template hides it and locks Show title off, as on the Pit Crew
 * toggles: the status bar already reads the state, and the artwork says what
 * the key is. A per-key override can still show it, at the top.
 */
export const AUTO_GROUP_TITLE = "AUTO\nGROUP";

/** Top of the tri-state status bar every toggle key draws over y 100–144 (`status-bar.ts`). */
const STATUS_BAR_TOP = 100;
/** Gap kept between the artwork and the status bar, the Pit Crew toggles' padding. */
const STATUS_BAR_GAP = 8;

const AUTO_GROUP_STATUS_BARS: Record<ToggleState, () => string> = {
  on: statusBarOn,
  off: statusBarOff,
  na: statusBarNA,
};

/**
 * @internal Exported for testing
 *
 * The tri-state an Auto Group on Car Change key shows (#1656): N/A while a
 * loaded session's camera groups hold no candidate of the key's list (an empty
 * list included), whether or not the key owns the run; otherwise on while the
 * key owns the run and off when it does not. N/A wins over on because it is
 * what the run can do on this track, which is nothing; it keeps running, and
 * the bar goes back to on by itself on a track that has a candidate.
 */
export function autoGroupKeyState(owner: boolean, noCandidate: boolean): ToggleState {
  if (noCandidate) return "na";

  return owner ? "on" : "off";
}

/**
 * @internal Exported for testing
 *
 * Draws an Auto Group on Car Change key (#1656) on the tri-state toggle
 * layout of the Pit Crew toggles (Race Engineer, Corner Names): its 144×144
 * chrome template, the artwork scaled into the area above the status bar, the
 * title (hidden unless a per-key override shows it), the full-width ON / OFF /
 * N/A bar, and the key border in the same state colour. The artwork is a
 * standalone snippet, read through its own viewBox like every other Camera
 * Controls icon, and coloured with the template's resolved slots.
 */
export function generateAutoGroupKeySvg(settings: Partial<CommonSettings>, state: ToggleState): string {
  const colors = resolveIconColors(autoGroupTemplate, getGlobalColors(), settings.colorOverrides) as Record<
    string,
    string
  >;
  const graphic = resolveGraphicSettings(getGlobalGraphicSettings(), settings.graphicOverrides);
  const title = resolveTitleSettings(
    autoGroupTemplate,
    getGlobalTitleSettings(),
    settings.titleOverrides,
    AUTO_GROUP_TITLE,
  );

  // The status bar takes y 100–144, so the artwork is fitted above it.
  const fullArea = computeGraphicArea(title);
  const graphicArea = {
    ...fullArea,
    height: Math.min(fullArea.height, STATUS_BAR_TOP - STATUS_BAR_GAP - fullArea.y),
  };
  const bounds = parseSvgViewBox(autoGroupArtworkSvg);
  const artwork = renderIconTemplate(extractGraphicContent(autoGroupArtworkSvg), colors);
  const scaledGraphic =
    title.showGraphics && bounds ? applyGraphicTransform(artwork, bounds, graphicArea, graphic.scale) : "";

  const titleText = title.showTitle
    ? generateTitleText({
        text: title.titleText ?? AUTO_GROUP_TITLE,
        fontSize: title.fontSize,
        bold: title.bold,
        position: title.position,
        customPosition: title.customPosition,
        fill: colors.textColor ?? "#ffffff",
      })
    : "";

  const border = resolveBorderSettings(
    autoGroupTemplate,
    getGlobalBorderSettings(),
    settings.borderOverrides,
    borderColorForState(state),
  );
  const borderSvg = generateBorderParts(border);

  const svg = renderIconTemplate(autoGroupTemplate, {
    iconContent: scaledGraphic + titleText + AUTO_GROUP_STATUS_BARS[state](),
    borderDefs: borderSvg.defs,
    borderContent: borderSvg.rects,
    ...colors,
  });

  return svgToDataUri(svg);
}

// --- Settings schema ---

/**
 * @internal Exported for testing
 *
 * The highest Change Camera value the dropdown can store — derived from the map
 * so the next group added cannot be rejected by a bound nobody remembered (#958).
 */
export const MAX_CAMERA_GROUP = Math.max(...Object.keys(CAMERA_GROUP_MAP).map(Number));

/**
 * @internal Exported for testing
 *
 * Change Camera's stored group. `catch`: `parseSettings` falls back to FULL
 * defaults on any failure, so a value this build does not know (one written by
 * a newer build, say) must degrade this field alone rather than reset the key's
 * mode, direction and subset with it — the reason `dial` carries one too.
 */
export const CameraGroupField = z.coerce.number().int().min(1).max(MAX_CAMERA_GROUP).default(9).catch(9);

/**
 * @internal Exported for testing
 *
 * Change Camera's stored group NAME (#1653, spec decision 5): any camera group
 * a camera file defines. A non-empty name wins over `cameraGroup`; an empty one
 * — every key saved before the field existed — means "read `cameraGroup`
 * through `CHANGE_CAMERA_GROUPS`", exactly as before. `catch`, for the reason
 * `CameraGroupField` carries one: an odd stored value degrades this field
 * alone, to the number, rather than resetting the key.
 */
export const CameraGroupNameField = z.string().trim().default("").catch("");

/**
 * @internal Exported for testing
 *
 * The group a Change Camera key names, in its canonical spelling: its stored
 * name when it has one, else its stored number read through
 * `CHANGE_CAMERA_GROUPS` (Cockpit for a number the map lacks, as the schema
 * would have it). Trimmed here too, since not every caller has parsed.
 */
export function changeCameraGroupName(settings: { cameraGroup?: number; cameraGroupName?: string }): string {
  const name = settings.cameraGroupName?.trim() ?? "";

  if (name !== "") return normalizeGroupName(name);

  return CHANGE_CAMERA_GROUPS[settings.cameraGroup ?? 9] ?? CHANGE_CAMERA_GROUPS[9];
}

/** Whether a Change Camera key stores a group name, rather than only the number every older key has. */
function hasStoredGroupName(settings: { cameraGroupName?: string }): boolean {
  return (settings.cameraGroupName?.trim() ?? "") !== "";
}

/**
 * @internal Exported for testing
 *
 * Whether a Change Camera key's group is missing from the loaded session
 * (#1653, spec decision 8): the session lists its groups and the key's name
 * resolves to none of them, or to several differing only in case. No session,
 * or one whose groups cannot be read, is never "unavailable" — there is
 * nothing to check the name against. Expects `normalizeSessionGroups` output.
 */
export function isChangeCameraUnavailable(groupName: string, sessionGroups: CameraGroup[]): boolean {
  return sessionGroups.length > 0 && matchSessionGroup(sessionGroups, groupName).kind !== "found";
}

/**
 * @internal Exported for testing
 *
 * Whether a Cycle Camera key's enabled subset names no group of the loaded
 * session (#1653, spec decision 8), so a press would cycle nowhere. Like
 * {@link isChangeCameraUnavailable}, never with no session, and never for an
 * empty subset, which has no name to check.
 */
export function isCycleCameraUnavailable(enabledGroupNames: string[], sessionGroups: CameraGroup[]): boolean {
  return (
    sessionGroups.length > 0 &&
    enabledGroupNames.length > 0 &&
    resolveEnabledSessionGroups(enabledGroupNames, sessionGroups).groups.length === 0
  );
}

/**
 * @internal Exported for testing
 *
 * What a Cycle Camera key's icon shows (#959): the group the next press selects
 * (`next`, the behaviour before the setting existed) or the group the sim is on
 * now (`current`). Keypad only — the dial strip already centres the current group.
 */
export const CycleIconModeField = z.enum(["next", "current"]).default("next").catch("next");

// Moved to the shared car picks (#1806), where Replay Control reads the same
// fields; re-exported so existing importers (and tests) keep their
// `camera-controls.js` import path.
export { CarNumberField, normalizeCarNumber } from "../../shared/car-pick-settings.js";
export { resolveSwitchCarNumberRaw } from "@iracedeck/deck-iracing/car-picks";

/**
 * @internal Exported for testing
 *
 * The action's own settings fields, extended onto `CommonSettings` below —
 * exported so a test can parse through the real fields rather than a mock.
 */
export const CameraControlsSettingsFields = {
  target: z.enum(TARGET_VALUES).default("change-camera"),
  // Cycle-specific
  direction: z.enum(["next", "previous"]).default("next"),
  cameraGroupSubset: z.union([z.string(), z.record(z.string(), z.unknown())]).optional(),
  // Focus-specific. The car picks' fields — Switch by Position's `position`,
  // Switch by Car Number's `carNumber`, Focus Select Car's
  // `focusSelectorProfile` and its runtime `_deviceProfiles` — are one
  // definition with Replay Control's (#1806).
  ...carPickFields,
  cameraState: z.coerce.number().int().min(0).default(0),
  // Cycle-camera-specific (#959): what a Cycle Camera key's icon shows.
  cycleIconMode: CycleIconModeField,
  // Change-camera-specific
  cameraGroup: CameraGroupField,
  // #1653: the group by name, any group a camera file defines; wins when set.
  cameraGroupName: CameraGroupNameField,
  // Auto Group on Car Change (#1656, spec decision 6): the key's own list and
  // pick order. Each `.catch`es to its default alone, so junk never resets the
  // key's mode through the full-defaults fallback in parseSettings.
  autoGroupSubset: AutoGroupSubsetField,
  autoGroupPick: AutoGroupPickField,
  // Dial-surface settings (#803), under the `dial` root so the two surfaces'
  // keys can't collide. catch: garbage inside the dial subtree (e.g. a value
  // written by a newer plugin version after a downgrade) degrades to dial
  // defaults instead of failing the whole parse — which would reset a KEYPAD
  // instance's mode via the full-defaults fallback in parseSettings.
  dial: DialSettings.catch(() => DialSettings.parse({})),
};

/**
 * @internal Exported for testing
 *
 * The whole schema a context's stored settings parse through, after the
 * legacy-target migration (`parseSettings`); the deprecation registry's test
 * holds its Camera Controls rows to it (#1813).
 */
export const CameraControlsSettings = CommonSettings.extend(CameraControlsSettingsFields);

type CameraControlsSettings = z.infer<typeof CameraControlsSettings>;

// --- Icon generation ---

/**
 * @internal Exported for testing
 *
 * Generates an SVG data URI icon for the camera controls action.
 *
 * Switch by Car Number and Switch by Position draw their configured target in
 * the artwork (#1352), so `carNumber` / `position` are part of what the icon is
 * drawn from.
 *
 * An Auto Group on Car Change key (#1656) is a tri-state toggle, drawn by
 * {@link generateAutoGroupKeySvg} in `autoGroupState`. It never takes the
 * unavailable look, since its N/A state says the same thing, and it has no
 * binding, so neither `unavailable` nor `bindingMissing` applies to it.
 */
export function generateCameraControlsSvg(
  settings: {
    target: Target;
    direction?: Direction;
    cameraGroup?: number;
    cameraGroupSubset?: string | Record<string, unknown>;
    cameraGroupName?: string;
  } & SwitchTargetSettings &
    Partial<CommonSettings>,
  bindingMissing = false,
  unavailable = false,
  autoGroupState: ToggleState = "off",
): string {
  const { target, direction = "next" } = settings;

  if (target === "auto-group") return generateAutoGroupKeySvg(settings, autoGroupState);

  let iconSvg: string;
  let defaultTitle: string;

  if (isCycleTarget(target)) {
    if (target === "cycle-camera") {
      const enabledNames = getEnabledGroupNames(settings.cameraGroupSubset);

      return generateCycleCameraGridSvg(
        enabledNames,
        direction,
        settings.colorOverrides,
        settings.titleOverrides,
        settings.borderOverrides,
        settings.graphicOverrides,
        unavailable,
      );
    }

    iconSvg = CYCLE_ICONS[target]?.[direction] || CYCLE_ICONS["cycle-camera"]["next"];
    defaultTitle = CYCLE_TITLES[target]?.[direction] || CYCLE_TITLES["cycle-camera"]["next"];
  } else if (target === "change-camera") {
    const groupName = changeCameraGroupName(settings);
    iconSvg = groupIcon(groupName);
    defaultTitle = `CAMERA\n${groupName.toUpperCase()}`;
  } else {
    iconSvg = FOCUS_ICONS[target] || FOCUS_ICONS["focus-your-car"];
    defaultTitle = FOCUS_TITLES[target] || FOCUS_TITLES["focus-your-car"];
  }

  const colors = resolveIconColors(iconSvg, getGlobalColors(), settings.colorOverrides);
  const title = resolveTitleSettings(iconSvg, getGlobalTitleSettings(), settings.titleOverrides, defaultTitle);
  const border = resolveBorderSettings(iconSvg, getGlobalBorderSettings(), settings.borderOverrides);

  const graphic = resolveGraphicSettings(getGlobalGraphicSettings(), settings.graphicOverrides);
  const templateValues = switchTargetTemplateValues(target, settings);

  return assembleIcon({
    graphicSvg: iconSvg,
    title,
    graphic,
    templateValues,
    bindingMissing,
    // A key whose press would do nothing now (#1653): its own icon, greyed.
    ...(unavailable ? unavailableLook(colors, border) : { colors, border }),
  });
}

/**
 * @internal Exported for testing
 *
 * The settings a Cycle Camera key's telemetry-driven icon is drawn from.
 */
export type CycleCameraKeySettings = {
  direction?: Direction;
  cameraGroupSubset?: string | Record<string, unknown>;
} & Partial<CommonSettings>;

/**
 * @internal Exported for testing
 *
 * Generate an SVG data URI for a specific camera group icon — the group a Cycle
 * Camera key's next press selects, or the group the sim is on now (#959).
 *
 * A group without an icon of its own (a custom group, #1653) draws the generic
 * custom-group icon with its name, since that is what is on screen. Only an
 * empty name — the sim reports a group its session does not list — falls back
 * to the key's own grid icon, drawn from the KEY's subset, direction and
 * appearance overrides: it is a placeholder, and it must look like the key the
 * user configured.
 *
 * `unavailable` (#1653) draws the icon greyed, for a key whose press would
 * cycle nowhere in this session — the group's icon, or the grid placeholder
 * when there is no name to show.
 */
export function generateCameraSelectSvg(
  groupName: string,
  settings: CycleCameraKeySettings,
  unavailable = false,
): string {
  if (groupName === "") return generateCameraControlsSvg({ ...settings, target: "cycle-camera" }, false, unavailable);

  const iconSvg = groupIcon(groupName);
  const colors = resolveIconColors(iconSvg, getGlobalColors(), settings.colorOverrides);
  const title = resolveTitleSettings(
    iconSvg,
    getGlobalTitleSettings(),
    settings.titleOverrides,
    `CAMERA\n${normalizeGroupName(groupName).toUpperCase()}`,
  );
  const border = resolveBorderSettings(iconSvg, getGlobalBorderSettings(), settings.borderOverrides);
  const graphic = resolveGraphicSettings(getGlobalGraphicSettings(), settings.graphicOverrides);

  return assembleIcon({
    graphicSvg: iconSvg,
    title,
    graphic,
    ...(unavailable ? unavailableLook(colors, border) : { colors, border }),
  });
}

/**
 * @internal Exported for testing
 *
 * Extract artwork elements from a camera-select SVG template.
 * Strips the outer SVG, desc, background rect, filter group wrapper, and label text.
 */
export function extractIconArtwork(svgTemplate: string): string {
  return svgTemplate
    .replace(/<svg[^>]*>/g, "")
    .replace(/<\/svg>\s*/g, "")
    .replace(/<desc>[\s\S]*?<\/desc>/g, "")
    .replace(/<rect x="0" y="0" width="144" height="144"[^/]*\/>/g, "")
    .replace(/<g filter="url\(#activity-state\)">/g, "")
    .replace(/<text[^>]*y="138"[^>]*>[\s\S]*?<\/text>/g, "")
    .replace(/<text[^>]*y="116"[^>]*>[\s\S]*?<\/text>/g, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<\/g>\s*$/g, "")
    .trim();
}

/**
 * @internal Exported for testing
 */
export interface ThumbnailPosition {
  x: number;
  y: number;
  size: number;
}

/**
 * @internal Exported for testing
 *
 * Compute grid positions for thumbnail icons within the content area (y=18 to y=86).
 * Returns positions for up to 6 thumbnails (capped at 6 for counts above 6).
 */
export function computeGridPositions(count: number): ThumbnailPosition[] {
  if (count <= 0) return [];

  // 1 icon: full original size and position
  if (count === 1) {
    return [{ x: 0, y: 0, size: 144 }];
  }

  // 2 icons: 70% size, tight and lowered
  if (count === 2) {
    const size = 100;
    const gap = -30;
    const totalWidth = size * 2 + gap;
    const startX = Math.round((144 - totalWidth) / 2);
    const y = 16;

    return [
      { x: startX, y, size },
      { x: startX + size + gap, y, size },
    ];
  }

  // 3 icons: 60% size, 1 on top centered, 2 on bottom with -40 gap
  if (count === 3) {
    const size = 86;
    const topX = Math.round((144 - size) / 2);
    const topY = -2;
    const bottomGap = -15;
    const bottomTotalWidth = size * 2 + bottomGap;
    const bottomStartX = Math.round((144 - bottomTotalWidth) / 2);
    const bottomY = size - 35;

    return [
      { x: topX, y: topY, size },
      { x: bottomStartX, y: bottomY, size },
      { x: bottomStartX + size + bottomGap, y: bottomY, size },
    ];
  }

  // 4 icons: 60% size, 2x2 grid using same positions as 3-icon layout
  if (count === 4) {
    const size = 86;
    const gap = -15;
    const totalWidth = size * 2 + gap;
    const startX = Math.round((144 - totalWidth) / 2);
    const topY = -2;
    const bottomY = size - 35;

    return [
      { x: startX, y: topY, size },
      { x: startX + size + gap, y: topY, size },
      { x: startX, y: bottomY, size },
      { x: startX + size + gap, y: bottomY, size },
    ];
  }

  // 5 icons: 50% size, 2 on top, 3 on bottom
  if (count === 5) {
    const size = 72;
    const topGap = -15;
    const bottomGap = -25;
    const topY = 5;
    const bottomY = size - 20;

    const topTotalWidth = size * 2 + topGap;
    const topStartX = Math.round((144 - topTotalWidth) / 2);

    const bottomTotalWidth = size * 3 + bottomGap * 2;
    const bottomStartX = Math.round((144 - bottomTotalWidth) / 2);

    return [
      { x: topStartX, y: topY, size },
      { x: topStartX + size + topGap, y: topY, size },
      { x: bottomStartX, y: bottomY, size },
      { x: bottomStartX + size + bottomGap, y: bottomY, size },
      { x: bottomStartX + (size + bottomGap) * 2, y: bottomY, size },
    ];
  }

  // 6+ icons: 50% size, 3x2 grid, x from 5's bottom row, y from 5
  {
    const size = 72;
    const gap = -25;
    const topY = 5;
    const bottomY = size - 20;

    const totalWidth = size * 3 + gap * 2;
    const startX = Math.round((144 - totalWidth) / 2);

    return [
      { x: startX, y: topY, size },
      { x: startX + size + gap, y: topY, size },
      { x: startX + (size + gap) * 2, y: topY, size },
      { x: startX, y: bottomY, size },
      { x: startX + size + gap, y: bottomY, size },
      { x: startX + (size + gap) * 2, y: bottomY, size },
    ];
  }
}

/**
 * @internal Exported for testing
 *
 * Generate an SVG data URI showing a grid of miniaturized camera-select icons
 * for the selected camera groups. Used as the default icon for cycle-camera actions.
 *
 * `unavailable` (#1653) draws it in the shared unavailable look: every colour
 * but the background grey, and the thumbnails and label faded as
 * `assembleIcon`'s `dimmed` fades a key — the grid is assembled by hand, so it
 * applies the look itself.
 */
export function generateCycleCameraGridSvg(
  enabledGroupNames: string[],
  direction: Direction,
  colorOverrides?: Record<string, string>,
  titleOverrides?: Partial<CommonSettings>["titleOverrides"],
  borderOverrides?: Partial<CommonSettings>["borderOverrides"],
  graphicOverrides?: Partial<CommonSettings>["graphicOverrides"],
  unavailable = false,
): string {
  // Every named group gets a thumbnail: its own artwork, or the generic
  // custom-group icon (#1653) — a custom group was dropped from the grid before.
  const groupsWithIcons = enabledGroupNames.filter((name) => name !== "");

  // Fall back to static cycle icon if no group is enabled (direct render, no recursion)
  if (groupsWithIcons.length === 0) {
    const iconSvg = CYCLE_ICONS["cycle-camera"][direction];
    const titleText = CYCLE_TITLES["cycle-camera"][direction];
    const colors = resolveIconColors(iconSvg, getGlobalColors(), colorOverrides);
    const title = resolveTitleSettings(iconSvg, getGlobalTitleSettings(), titleOverrides, titleText);
    const border = resolveBorderSettings(iconSvg, getGlobalBorderSettings(), borderOverrides);
    const graphic = resolveGraphicSettings(getGlobalGraphicSettings(), graphicOverrides);

    return assembleIcon({
      graphicSvg: iconSvg,
      title,
      graphic,
      ...(unavailable ? unavailableLook(colors, border) : { colors, border }),
    });
  }

  const displayGroups = groupsWithIcons.slice(0, 6);
  const positions = computeGridPositions(displayGroups.length);

  // Resolve colors from the cycle-camera base icon
  const baseSvg = CYCLE_ICONS["cycle-camera"][direction];
  const colors = gridColors(resolveIconColors(baseSvg, getGlobalColors(), colorOverrides), unavailable);
  const bgColor = colors.backgroundColor || "#2a3a4a";
  const textColor = colors.textColor || "#ffffff";

  // Resolve the label through the shared title pipeline so the grid honors the
  // per-action Title Text override (and show/hide, bold, font size, position)
  // exactly like every other icon. Default label is "CYCLE CAM".
  const title = resolveTitleSettings(baseSvg, getGlobalTitleSettings(), titleOverrides, "CYCLE CAM");
  const label = title.showTitle
    ? generateTitleText({
        text: title.titleText,
        fontSize: title.fontSize,
        bold: title.bold,
        position: title.position,
        customPosition: title.customPosition,
        fill: textColor,
      })
    : "";

  // Build thumbnail SVGs
  let thumbnails = "";

  for (let i = 0; i < displayGroups.length; i++) {
    const groupName = displayGroups[i];
    const iconSvg = groupIcon(groupName);
    const artColors = gridColors(resolveIconColors(iconSvg, getGlobalColors(), colorOverrides), unavailable);
    const rawGraphic = extractGraphicContent(iconSvg);
    const artwork = renderIconTemplate(rawGraphic, artColors);
    const pos = positions[i];

    // Each thumbnail icon is now trimmed to its artwork extent — fit the longer
    // side into a fraction of pos.size (THUMB_FIT) so the artwork doesn't crowd
    // its grid cell. Pre-trim, icons were 144x144 with internal padding so the
    // visible artwork already took up only ~60-70% of pos.size; this constant
    // restores that breathing room.
    const THUMB_FIT = 0.6;
    const viewBox = parseSvgViewBox(iconSvg);
    const sourceW = viewBox?.width ?? 144;
    const sourceH = viewBox?.height ?? 144;
    const scale = (pos.size * THUMB_FIT) / Math.max(sourceW, sourceH);
    const offsetX = (pos.size - sourceW * scale) / 2;
    const offsetY = (pos.size - sourceH * scale) / 2;
    thumbnails += `<g transform="translate(${pos.x + offsetX}, ${pos.y + offsetY}) scale(${scale})">${artwork}</g>`;
  }

  const content = unavailable ? `<g opacity="${DIMMED_OPACITY}">${thumbnails}${label}</g>` : `${thumbnails}${label}`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 144 144"><g><rect x="0" y="0" width="144" height="144" fill="${bgColor}"/>${content}</g></svg>`;

  return svgToDataUri(svg);
}

/**
 * A grid's colour slots, in the unavailable look when asked (#1653). The grid
 * draws no border, so only the look's colours are taken.
 */
function gridColors(colors: Record<string, string>, unavailable: boolean): Record<string, string> {
  return unavailable ? unavailableLook(colors, { borderColor: "" }).colors : colors;
}

// --- Camera group subset helpers ---

/**
 * @internal Exported for testing
 *
 * Get the list of enabled camera group names from per-action settings.
 * Falls back to the legacy global setting (for users upgrading from older versions),
 * then to DEFAULT_ENABLED_GROUPS.
 */
export function getEnabledGroupNames(raw: string | Record<string, unknown> | undefined): string[] {
  // Try per-action setting first
  const fromAction = parseGroupSubset(raw);

  if (fromAction !== undefined) return fromAction;

  // Fall back to legacy global setting (migration path for existing users)
  const globalSettings = getGlobalSettings();
  const globalRaw = globalSettings[CAMERA_GROUPS_SETTING_KEY] as string | Record<string, unknown> | undefined;
  const fromGlobal = parseGroupSubset(globalRaw);

  if (fromGlobal !== undefined) return fromGlobal;

  return DEFAULT_ENABLED_GROUPS;
}

/**
 * Resolve a camera-group name to its dial-carousel glyph — the colour-resolved
 * inner artwork of the group's camera-select icon, or the generic custom-group
 * icon for a group without one (#1653), plus its source dimensions. Returns
 * null only for an empty name, which the carousel renders name-only. Shared
 * with the keypad cycle-camera preview via `groupIcon`.
 */
function resolveGroupGlyph(groupName: string): CarouselGlyph | null {
  if (groupName === "") return null;

  const iconSvg = groupIcon(groupName);

  const colors = resolveIconColors(iconSvg, {}, undefined);
  const artwork = renderIconTemplate(extractGraphicContent(iconSvg), colors);
  const viewBox = parseSvgViewBox(iconSvg);

  return { artwork, width: viewBox?.width ?? 144, height: viewBox?.height ?? 144 };
}

// --- Action ---

/**
 * Camera Controls
 * Cycles through cameras, sub-cameras, cars, and driving cameras,
 * and focuses on specific targets (your car, leader, incidents,
 * most exciting, positions, car numbers, camera state)
 * via iRacing SDK commands.
 */
export const CAMERA_FOCUS_UUID = "com.iracedeck.sd.core.camera-focus" as const;

export const CAMERA_CONTROLS_UUID = CAMERA_FOCUS_UUID;

/**
 * A look a key can show (#1653 review): what identifies it, so the writer
 * knows whether the key shows it already, and the renderer that draws it. The
 * renderer is registered as the key's regeneration callback once the look is
 * on the key, so regeneration redraws that same look with fresh colours and
 * bindings and never another one the writer has not recorded.
 */
interface KeyLook {
  /** The settings version, the kind, the availability and — for a group icon — its name. */
  id: string;
  /** The settings version the look was drawn for. */
  version: number;
  /** The key's resting icon (its grid, or its group's icon), or a Cycle Camera key's group icon. */
  kind: "rest" | "group";
  /** Drawn unavailable, greyed (#1653). */
  unavailable: boolean;
  /**
   * For a Current camera group icon, the `CamGroupNumber` it was drawn for
   * (#1771): while the group list is unreadable the icon is kept only while
   * the camera is still on that group.
   */
  camGroup?: number;
  render: () => string;
}

type KeyEvent = IDeckWillAppearEvent<CameraControlsSettings> | IDeckDidReceiveSettingsEvent<CameraControlsSettings>;

/** How a failed redraw's log line names the keys whose look follows the sim or the plugin's own state. */
const REDRAWN_KEY_NAMES: Partial<Record<Target, string>> = {
  "change-camera": "Change Camera",
  "cycle-camera": "Cycle Camera",
  "auto-group": "Auto Group",
};

/** Who awaits a settings write: the handler that asked for it. */
interface SettingsWaiter {
  resolve: () => void;
  reject: (err: unknown) => void;
}

/** New settings waiting to reach the key, through the host event that writes the title and image. */
interface SettingsWrite {
  ev: KeyEvent;
  waiters: SettingsWaiter[];
  /** The write is under way: newer settings queue behind it rather than replace it. */
  started: boolean;
}

/**
 * One key's image writer (#1653 review). Every write to a key — new settings,
 * a telemetry tick's icon, the grid put back — goes through it, and at most
 * one runs at a time, so no two writes for one key ever interleave. A request
 * made while a write is out only marks the key for another pass; each pass
 * decides the key's look at the moment it runs, from the current settings,
 * telemetry and session, and writes it unless the key already shows it.
 */
interface KeyRender {
  /** Raised by every settings update, so a look drawn for older settings is never taken for current. */
  settingsVersion: number;
  /** Settings to write before anything else; kept after a refused write, so the next request retries it. */
  settingsWrite: SettingsWrite | null;
  /**
   * The settings write under way, which newer settings no longer point to: the
   * key leaving releases its waiters too, rather than leave them on a host call
   * that may never settle (#1653 review).
   */
  settingsInFlight: SettingsWrite | null;
  /** The look the last successful write put on the key; null when a write failed and the key's look is unknown. */
  written: KeyLook | null;
  running: boolean;
  /** Something asked for a pass while a write was out. */
  requested: boolean;
  /** Waiters of a settings write that went out, released once the pass that follows it is under way. */
  settled: SettingsWaiter[];
}

/**
 * The car the camera is on, or null when the sample names none: `CamCarIdx`
 * missing, or a negative sentinel (#1771). The same test the dial's car badge
 * makes (`focusedCarNumber` in the dial surface).
 */
function focusedCarIdx(telemetry: { CamCarIdx?: number }): number | null {
  const carIdx = telemetry.CamCarIdx;

  return typeof carIdx === "number" && carIdx >= 0 ? carIdx : null;
}

function newKeyRender(): KeyRender {
  return {
    settingsVersion: 0,
    settingsWrite: null,
    settingsInFlight: null,
    written: null,
    running: false,
    requested: false,
    settled: [],
  };
}

export class CameraControls extends SimIRacingAction<CameraControlsSettings> {
  /** Settings per action context for telemetry-driven icon updates */
  private activeContexts = new Map<string, CameraControlsSettings>();

  /**
   * Per dial on screen, the Mode it reads while its settings store none
   * (#1806, spec decision 5): the Mode it resolved to at its appearance — the
   * one it stored, read on its own (a legacy `car` is `car-number`), else the
   * default judged from the settings that appearance delivered, before the
   * base stamped them — and since then the Mode of the newest settings that
   * stored one this build knows. A later write that drops the Mode (a Property
   * Inspector writing its whole form from an older view) then reads the Mode
   * the dial had, never the default over a stored Track Order. A settings
   * event never writes it back on its own (spec decision 5): the Mode is
   * written at the dial's appearance while the settings store none, and
   * again only with a re-written stamp (#1794, below
   * {@link firstAppearanceUpdate}), onto the newest settings and only while
   * they store none, so no older Mode lands after a newer one. Recorded as
   * each event arrives, before the base re-runs the writes parked behind it,
   * together with {@link dialModeDelivered}: a held stamp re-run on later
   * settings then never reads a Mode older than the flag says, and a handler
   * that resumes after the event order's wait limit (#1824) never records its
   * older Mode over a newer one.
   */
  private dialModes = new Map<string, DialMode>();

  /**
   * The dials on screen that have been delivered settings storing a Mode this
   * build knows since their appearance — the appearance's own, or any settings
   * event's, a superseded one included (#1806 review). The default the
   * appearance persists ({@link persistDialDefault}) expires for such a dial:
   * its write may be parked behind newer settings and re-run on a later
   * delivery, and a delivery that dropped the Mode after one that stored it
   * would otherwise get the appearance's default written over the Mode the
   * dial remembers. Set before the base re-runs parked writes, cleared at each
   * appearance and at disappearance.
   */
  private dialModeDelivered = new Set<string>();

  /** Per key, its image writer (#1653 review): every write to a key goes through it. */
  private keyRenders = new Map<string, KeyRender>();

  /**
   * The session's normalised camera groups, read once per session-info update
   * for the Change Camera keys' per-tick availability check (#1653). The SDK
   * hands back the same session-info object until iRacing publishes a new one,
   * so its identity says when the group list may have changed.
   */
  private sessionGroupsCache: {
    sessionInfo: unknown;
    groups: CameraGroup[];
    /** Per group name, whether it is unavailable in this session; filled on first ask (#1653 review). */
    unavailable: Map<string, boolean>;
    /** Per Auto Group list (its names as JSON), whether it leaves no candidate in this session (#1656). */
    autoGroupUnavailable: Map<string, boolean>;
  } | null = null;

  /**
   * The dial half of the action (#803); all IDeck dial events route here.
   * Rotation reuses the keypad's own `executeCycle` / focus dispatch — the dial
   * duplicates no camera logic. `isBindingMissing` is delegated for the strip's
   * #612 warning (Sub-Camera is binding-driven since #852, Track Order since
   * #1277).
   */
  private readonly dialSurface = new CameraDialSurface({
    logger: this.logger,
    setDialImage: (action, image) => this.setDialImage(action, image),
    setDialNameCard: (action, image) => this.setDialNameCard(action, image),
    getTelemetry: () => this.sdkController.getCurrentTelemetry(),
    getSessionInfo: () => this.sdkController.getSessionInfo(),
    // Canonical live race order (race-positions.md) — the dial's race-position
    // mode consumes it, official CarIdxPosition only as the fallback.
    getRacePositions: () => getLiveRacePositions(),
    // The camera-carousel preview walks the SAME global subset the dial rotation
    // honors: executeCycle("cycle-camera", …) passes no per-action subset, so
    // both resolve through getEnabledGroupNames(undefined) → the global setting.
    getEnabledCameraGroups: () => getEnabledGroupNames(undefined),
    getGroupGlyph: (groupName) => resolveGroupGlyph(groupName),
    // Every dispatch below is the keypad's own, through the engine's camera
    // waiter (#1428 / #1435): the waiter logs a send that fails and never
    // rejects for one, so nothing here catches.
    cycle: (target, direction, contextId) =>
      this.executeCycle(target, direction, this.dialAsk(contextId, `${target} ${direction}`)),
    isBindingMissing: (keys) => this.isBindingMissing(keys),
    focusCarNumber: (carNumberRaw, contextId) =>
      this.focusCarNumber(carNumberRaw, this.dialAsk(contextId, `car number ${carNumberRaw}`)),
    focusMyCar: (contextId) => this.focusMyCar(this.dialAsk(contextId, "focus my car")),
    // The hold preview names the car Focus My Car switches to: the same shared
    // resolver (#1806).
    myCarNumber: () => {
      const myCar = resolveMyCar(this.sdkController.getSessionInfo());

      return "miss" in myCar ? null : myCar.carNumber;
    },
    changeCamera: (contextId) => this.executeCycle("cycle-camera", "next", this.dialAsk(contextId, "change camera")),
    focusOnLeader: (contextId) => this.focusOnFromDial("focus-on-leader", contextId, "focus on leader"),
    focusOnIncident: (contextId) => this.focusOnFromDial("focus-on-incident", contextId, "focus on incident"),
    focusOnMostExciting: (contextId) =>
      this.focusOnFromDial("focus-on-most-exciting", contextId, "focus on most exciting"),
    // Auto Group on/off (#1656, spec decision 9): the key's press, with the
    // dial as the owner and its own list and pick order.
    toggleAutoGroup: (contextId, dial) => this.toggleAutoGroupFor(contextId, dial.autoGroupSubset, dial.autoGroupPick),
    isAutoGroupOwner: (contextId) => isAutoGroupOwner(contextId),
  });

  /**
   * Keeps the dial strips' dash-box appearance (#811) live: telemetry ticks
   * only arrive while iRacing is connected, so without this a color override
   * saved with the sim closed would leave the strip stale until the next
   * connect. The subscription lives for the plugin's lifetime.
   */
  private readonly unsubscribeGlobalSettings = onGlobalSettingsChange(() => this.dialSurface.refreshAll());

  /**
   * Redraws this instance's Auto Group keys whenever the automation's owner
   * changes (#1656, spec decision 2): a start, a takeover or a stop. The owner
   * is module state shared by every Camera Controls instance (the camera-focus
   * action and the legacy camera-cycle UUID), so each instance hears every
   * change and redraws only its own contexts. Lives for the plugin's lifetime,
   * like the global-settings listener above.
   */
  private readonly unsubscribeAutoGroup = onAutoGroupChange(() => this.onAutoGroupOwnerChange());

  /**
   * Removes this instance's global-settings and Auto Group listeners.
   * Production instances listen for the plugin's lifetime and never call this;
   * a test that constructs many instances calls it in `afterEach`, because
   * the Auto Group listener set is module state that outlives each test.
   *
   * @internal Exported for testing
   */
  _dispose(): void {
    this.unsubscribeGlobalSettings();
    this.unsubscribeAutoGroup();
  }

  override async onWillAppear(ev: IDeckWillAppearEvent<CameraControlsSettings>): Promise<void> {
    // The Mode the dial resolves to (#1806): the one it stores, else Cycle
    // Camera on a new dial and Cycle by Car # on an old one. Judged BEFORE
    // super, from the settings as the host delivered them: the base stamps a
    // missing `addedWithVersion` into the record, after which a dial placed
    // just now would no longer read as empty.
    const dialMode = ev.action.isDial() ? resolvedDialMode(ev.payload.settings) : undefined;

    // A new appearance starts the dial's record afresh: a Mode delivered before
    // it says nothing about this one, and the appearance's own stored Mode is
    // delivered with it.
    this.dialModeDelivered.delete(ev.action.id);

    if (dialMode !== undefined) {
      // The default for a dial storing no Mode; the stored Mode otherwise.
      // Recorded before super, with the delivery flag ({@link dialModes}): a
      // settings event that arrives while the appearance is still awaiting
      // then records its newer Mode over this one, never the reverse.
      this.dialModes.set(ev.action.id, dialMode);
      this.noteDeliveredDialMode(ev.action.id, ev.payload.settings);
    }

    await super.onWillAppear(ev);

    if (ev.action.isDial()) {
      // AFTER super: the record `updateSettings` writes through exists only
      // once the base has taken the appearance's settings, and this write then
      // merges onto the stamp rather than racing it. An unstamped dial's Mode
      // already went in the stamp's write ({@link firstAppearanceUpdate},
      // #1840), so this writes only where the base wrote no stamp now: a
      // dial stamped before.
      await this.persistDialDefault(ev);

      const settings = this.parseSettings(this.getContextSettings(ev.action.id) ?? ev.payload.settings, ev.action.id);
      await this.dialSurface.willAppear(ev.action, settings.dial);
      this.sdkController.subscribe(ev.action.id, (telemetry) => {
        this.dialSurface.onTelemetry(ev.action.id, telemetry);
      });

      // Last, once the dial's Mode is settled (#1864 decision 6): a PI that
      // stayed open across the appearance is told the Mode this one uses.
      await this.publishEffectiveSettings(ev);

      return;
    }

    await this.migrateSettings(ev);
    // Read before the profile-list write below: it changes only
    // `_deviceProfiles`, which this handler never reads (#1794).
    const settings = this.parseSettings(this.getContextSettings(ev.action.id) ?? ev.payload.settings);
    this.activeContexts.set(ev.action.id, settings);
    await this.pushDeviceProfiles(ev);

    // A fresh writer for this placement; one left from an earlier placement of
    // the same context stops at its next step.
    this.dropKeyRender(ev.action.id);
    this.keyRenders.set(ev.action.id, newKeyRender());

    // The settings are queued first, so the writer's first pass writes them —
    // the subscription below may tick at once, inside subscribe, and a pass that
    // tick started would otherwise draw a telemetry look before the key has its
    // settings (#1653 review). It subscribes before that write is awaited, so a
    // first write the host refuses is retried by the next tick and the key
    // recovers. The writer draws the telemetry-driven look right after the
    // settings' own.
    const settingsWritten = this.requestSettingsWrite(ev);

    this.sdkController.subscribe(ev.action.id, () => {
      this.requestRender(ev.action.id);
    });

    await settingsWritten;
  }

  override async onWillDisappear(ev: IDeckWillDisappearEvent<CameraControlsSettings>): Promise<void> {
    await super.onWillDisappear(ev);
    this.sdkController.unsubscribe(ev.action.id);
    this.dialSurface.willDisappear(ev.action.id);
    this.dialModes.delete(ev.action.id);
    this.dialModeDelivered.delete(ev.action.id);
    this.activeContexts.delete(ev.action.id);
    this.dropKeyRender(ev.action.id);
  }

  override async onDidReceiveSettings(ev: IDeckDidReceiveSettingsEvent<CameraControlsSettings>): Promise<void> {
    // Before super, which re-runs the writes parked behind these settings: a
    // Mode they store expires the appearance's default for every later run,
    // even when this event is itself superseded and the write parks again.
    // Settings that store a Mode are the dial's newest: recorded, and never
    // written over. Recorded here, as the event arrives, with the delivery
    // flag ({@link dialModes}): a held stamp the base re-runs on these or later
    // settings reads this Mode, and a handler resuming after the event order's
    // wait limit cannot record an older one after it. Settings that dropped it
    // — a Property Inspector writing its whole form from an older view — read
    // the Mode the dial had, and this handler writes nothing (spec decision
    // 5), since a write here could be parked behind newer settings and land an
    // older Mode after a newer one. The one exception is the base's held
    // stamp, re-written in super when such settings dropped it too: it carries
    // the remembered Mode ({@link firstAppearanceUpdate}, #1794). The Mode is
    // read on its own, so a sibling field this build refuses never records the
    // schema's default over it; one this build does not know keeps the Mode
    // recorded before.
    if (ev.action.isDial()) {
      const stored = storedDialMode(ev.payload.settings);

      if (this.dialModes.has(ev.action.id) && stored !== undefined) {
        this.dialModes.set(ev.action.id, stored);
      }

      this.noteDeliveredDialMode(ev.action.id, ev.payload.settings);
    }

    await super.onDidReceiveSettings(ev);

    if (ev.action.isDial()) {
      const settings = this.parseSettings(this.getContextSettings(ev.action.id) ?? ev.payload.settings, ev.action.id);

      // The running automation's own dial: its edited list and pick order
      // apply at once (spec decision 2); any other dial's edit is ignored. An
      // owning dial with no slot left on the gesture could never stop it, so
      // the edit stops it.
      if (dialOffersAutoGroup(settings.dial)) {
        updateAutoGroupSettings(
          ev.action.id,
          autoGroupNames(settings.dial.autoGroupSubset),
          settings.dial.autoGroupPick,
        );
      } else {
        this.stopAutoGroupOffered(ev.action.id, "dial");
      }

      await this.dialSurface.didReceiveSettings(ev.action, settings.dial);

      // Last, as at the appearance (#1864 decision 6): settings that stored a
      // new Mode moved the one the dial uses; settings that dropped it leave
      // it, and the channel then sends nothing.
      await this.publishEffectiveSettings(ev);

      return;
    }

    await this.migrateSettings(ev);
    // Read before the profile-list write below: it changes only
    // `_deviceProfiles`, which this handler never reads (#1794).
    const settings = this.parseSettings(this.getContextSettings(ev.action.id) ?? ev.payload.settings);
    this.activeContexts.set(ev.action.id, settings);

    // The running automation's own key: its edited list and pick order apply
    // at once (spec decision 2). Any other key's edit waits for its press. An
    // owning key moved to another mode could never stop it, so the edit stops it.
    if (settings.target === "auto-group") {
      updateAutoGroupSettings(ev.action.id, autoGroupNames(settings.autoGroupSubset), settings.autoGroupPick);
    } else {
      this.stopAutoGroupOffered(ev.action.id, "key");
    }

    await this.pushDeviceProfiles(ev);
    await this.requestSettingsWrite(ev);
  }

  override async onKeyDown(ev: IDeckKeyDownEvent<CameraControlsSettings>): Promise<void> {
    this.logger.info("Key down received");
    const settings = this.parseSettings(ev.payload.settings);

    if (settings.target === "focus-select-car") {
      // The shared press (#1806), the one Replay Control's key makes.
      await pressFocusSelectCar(ev.action, settings.focusSelectorProfile, this.logger);

      return;
    }

    if (settings.target === "auto-group") {
      this.toggleAutoGroupFor(ev.action.id, settings.autoGroupSubset, settings.autoGroupPick);

      return;
    }

    const ask = this.keyAsk(ev.action.id, settings.target);

    if (isCycleTarget(settings.target)) {
      this.executeCycle(settings.target, settings.direction, ask, settings.cameraGroupSubset);
    } else if (settings.target === "change-camera") {
      this.executeChangeCamera(settings, ask);
    } else {
      this.executeFocus(settings, ask);
    }
  }

  override async onDialRotate(ev: IDeckDialRotateEvent<CameraControlsSettings>): Promise<void> {
    const settings = this.parseSettings(ev.payload.settings, ev.action.id);
    this.dialSurface.rotate(ev.action, settings.dial, ev.payload.ticks, ev.payload.pressed === true);
  }

  /**
   * The press shape of a dial press (#269), from the dial surface, which
   * classifies the release.
   */
  dialPressShape(ev: IDeckDialDownEvent<CameraControlsSettings>): PressShape {
    return this.dialSurface.pressShape(ev.action, this.parseSettings(ev.payload.settings, ev.action.id).dial);
  }

  /** The press shape of a touch on the strip (#269), from the dial surface. */
  touchPressShape(ev: IDeckTouchTapEvent<CameraControlsSettings>): PressShape {
    return this.dialSurface.touchShape(
      ev.action,
      this.parseSettings(ev.payload.settings, ev.action.id).dial,
      ev.payload.hold === true,
    );
  }

  override async onDialDown(ev: IDeckDialDownEvent<CameraControlsSettings>): Promise<void> {
    const settings = this.parseSettings(ev.payload.settings, ev.action.id);
    this.dialSurface.down(ev.action, settings.dial);
  }

  override async onDialUp(ev: IDeckDialUpEvent<CameraControlsSettings>): Promise<void> {
    await this.dialSurface.up(ev.action.id);
  }

  override async onTouchTap(ev: IDeckTouchTapEvent<CameraControlsSettings>): Promise<void> {
    const settings = this.parseSettings(ev.payload.settings, ev.action.id);
    await this.dialSurface.touchTap(ev.action, settings.dial, ev.payload.hold === true);
  }

  /**
   * What a context uses where its Property Inspector cannot tell from the
   * stored settings (#1864, spec decision 6): for a dial on screen, the Mode
   * it rotates by, {@link readDialMode} over its newest settings and the Mode
   * it remembers ({@link dialModes}) — the remembered one when settings
   * dropped `dial.mode` or store one this build does not know, where the PI
   * would draw the default. Nothing for a key, nor for a dial that has not
   * appeared. Pure: the channel reads it on every answer and every push.
   */
  protected override effectiveSettings(contextId: string): EffectiveSettingsValues {
    const remembered = this.dialModes.get(contextId);

    if (remembered === undefined) return {};

    return { "dial.mode": readDialMode(this.getContextSettings(contextId), remembered) };
  }

  /**
   * The action's settings, parsed. Read for a dial, `dial.mode` is
   * {@link readDialMode}, put over the parse: the Mode the settings store,
   * else the Mode the dial resolved to ({@link dialModes}; #1806), so every
   * read agrees with the one its appearance persists, before that write lands
   * or should it fail; a dial with no record of its own (read before it
   * appeared) is judged from the settings in hand. Put over the parse, so the
   * `dial` schema's whole-subtree `catch` — fired by a gesture this build does
   * not know — never turns the dial to Cycle by Car #. The raw settings are
   * never written. A key's read is untouched.
   *
   * @param settings - The context's settings: its newest record, or as delivered
   * @param dialContextId - The dial's context, when read for a dial
   */
  private parseSettings(settings: unknown, dialContextId?: string): CameraControlsSettings {
    const { migrated } = migrateFocusOnExitingToMostExciting(settings);
    const data = parseKeepingValidFields(CameraControlsSettings, migrated, debugDroppedFields(this.logger));

    if (dialContextId === undefined) return data;

    return { ...data, dial: { ...data.dial, mode: readDialMode(settings, this.dialModes.get(dialContextId)) } };
  }

  /**
   * Store the Mode the dial resolved to at its appearance ({@link dialModes}:
   * the Mode it stored, else the default; #1806, spec decision 5), through
   * `updateSettings` (#1761): written only while the dial's newest settings
   * still store no Mode, so a stored Mode — the user's or this write's own —
   * is never rewritten, and an echo of it writes nothing. A write behind newer
   * settings is re-run on them, and expires once any settings delivered to the
   * dial have stored a Mode ({@link dialModeDelivered}): re-run on a later
   * delivery that dropped it, it would otherwise write the appearance's Mode
   * over the newer one the dial remembers. Called from the appearance alone: a
   * settings event that drops the Mode reads the remembered one and writes
   * nothing. A failed write is warned there and never thrown: every read
   * resolves the same Mode meanwhile.
   */
  private async persistDialDefault(ev: IDeckWillAppearEvent<CameraControlsSettings>): Promise<void> {
    const contextId = ev.action.id;
    const mode = this.dialModes.get(contextId);

    if (mode === undefined) return;

    if (await this.updateSettings(ev, this.dialDefaultUpdate(contextId, mode))) {
      this.logger.debug(`Dial ${contextId} stores no Mode; persisted its Mode "${mode}"`);
    }
  }

  /**
   * An unstamped dial's Mode goes in the base's `addedWithVersion` stamp
   * write itself (#1840): written apart, a host that took the stamp and
   * refused the Mode would leave an old dial stamped with this release and no
   * Mode, which its next appearance reads as new — Cycle Camera over its
   * Cycle by Car #. Asked inside `super.onWillAppear`, so the appearance's
   * Mode is judged, as {@link onWillAppear} judges it, from the settings the
   * host delivered before the stamp. A dial already stamped is left to
   * {@link persistDialDefault}, and a key adds nothing.
   *
   * The stamp is a held seed (#1794), re-written whenever a Property Inspector
   * whole-form write from an older view drops it, and the Mode must ride with
   * it every time, or the dial is left stamped with this release and no Mode
   * again. So, unlike {@link persistDialDefault}'s write, this update never
   * expires: run on settings that store no Mode, it writes the Mode the dial
   * reads ({@link stampDialModeUpdate}), the newest one delivered since the
   * appearance, else the appearance's own. This relaxes #1806's spec decision
   * 5 (the Mode written only at the appearance) for the re-written stamp
   * alone; the decision is recorded in docs/superpowers/specs/2026-11-29-issue-1794-settings-writes-onto-newest.md (§1).
   *
   * `dial.mode` is a declared fill (#1794): `isDialModeUnset` reads a
   * stored `""` or `null` as no Mode, as every reader of the key does, so
   * the update fills one, and the stamp's add-only check must allow that or
   * it would refuse the Mode and push it back to a write of its own.
   */
  protected override firstAppearanceUpdate(
    ev: IDeckWillAppearEvent<CameraControlsSettings>,
  ): FirstAppearanceFields | undefined {
    if (!ev.action.isDial()) return undefined;

    return {
      update: this.stampDialModeUpdate(ev.action.id, resolvedDialMode(ev.payload.settings)),
      fills: ["dial.mode"],
    };
  }

  /**
   * The Mode field of the stamp's write ({@link firstAppearanceUpdate}): the
   * Mode the dial reads into `dial.mode` while the settings it runs on store
   * none ({@link dialModeUpdate}). Once settings storing a Mode have reached
   * the dial since its appearance ({@link dialModeDelivered}) that is the
   * newest of them ({@link dialModes}); before, `appearanceMode`. Never
   * expires, and writes only where the newest settings store no Mode, so it
   * never lands over a Mode stored since. Reads state only, so it stays pure
   * for the re-runs a held seed gets.
   */
  private stampDialModeUpdate(contextId: string, appearanceMode: DialMode): ContextSettingsUpdater {
    return (current) => {
      const mode = this.dialModeDelivered.has(contextId)
        ? (this.dialModes.get(contextId) ?? appearanceMode)
        : appearanceMode;

      return dialModeUpdate(mode)(current);
    };
  }

  /**
   * The write that stores `mode` while the dial's settings store none
   * ({@link dialModeUpdate}), expired once settings storing a Mode have
   * reached the dial since its appearance ({@link dialModeDelivered}). Reads
   * state only, so it stays pure for the re-runs `updateSettings` may make.
   */
  private dialDefaultUpdate(contextId: string, mode: DialMode): ContextSettingsUpdater {
    const write = dialModeUpdate(mode);

    return (current) => (this.dialModeDelivered.has(contextId) ? undefined : write(current));
  }

  /** Records that settings storing a Mode this build knows reached the dial ({@link dialModeDelivered}). */
  private noteDeliveredDialMode(contextId: string, settings: unknown): void {
    if (storedDialMode(settings) !== undefined) this.dialModeDelivered.add(contextId);
  }

  /**
   * Rewrite a legacy `target: "focus-on-exiting"` to
   * `target: "focus-on-most-exciting"` in the stored settings, so the legacy
   * value is permanently dropped (#1794). Whether it applies is decided on the
   * settings this event delivered; the rewrite is applied onto the context's
   * newest record, so it keeps the stamp and any newer Property Inspector
   * change, and the profile-list write after it merges onto the migrated
   * record. A failed write is warned by `updateSettings` and never thrown: the
   * runtime always reads through `parseSettings`, which migrates too.
   */
  private async migrateSettings(
    ev: IDeckWillAppearEvent<CameraControlsSettings> | IDeckDidReceiveSettingsEvent<CameraControlsSettings>,
  ): Promise<void> {
    const update = migrationUpdate(ev.payload.settings, migrateFocusOnExitingToMostExciting);

    if (update) await this.updateSettings(ev, update);
  }

  /** A key's ask for a camera switch: its context, and how the waiter's log names the press. */
  private keyAsk(contextId: string, target: Target): CameraSwitchAsk {
    return { contextId, surface: "the key", asked: `${target} pressed` };
  }

  /** A dial's ask for a camera switch: its context, and how the waiter's log names the input. */
  private dialAsk(contextId: string, asked: string): CameraSwitchAsk {
    return { contextId, surface: "the dial", asked: `dial ${asked}` };
  }

  /**
   * Auto Group on Car Change's press (#1656, spec decision 2), from a key or a
   * dial gesture alike: off when `owner` runs the automation, otherwise on with
   * its own list and pick order, taking it over from any other key or dial.
   * The module logs what the press did. A start can fail only when the SDK
   * controller refuses the telemetry subscription; that is logged here and
   * leaves the automation off.
   */
  private toggleAutoGroupFor(
    owner: string,
    subset: string | Record<string, unknown> | undefined,
    pick: AutoGroupPick,
  ): void {
    try {
      toggleAutoGroup({ owner, names: autoGroupNames(subset), pick, logger: this.logger });
    } catch (err) {
      this.logger.warn(`Auto group could not start: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /**
   * Stops the automation when `contextId` owns it and its settings no longer
   * offer Auto Group (#1656): a key moved to another mode, a dial with no slot
   * left on the gesture. Nothing else could stop it then. The listener redraws
   * every key and dial as for any stop; a non-owner's edit changes nothing.
   */
  private stopAutoGroupOffered(contextId: string, control: "key" | "dial"): void {
    if (!isAutoGroupOwner(contextId)) return;

    this.logger.info(`Auto group stopped: its ${control} no longer offers it`);
    stopAutoGroup();
  }

  /**
   * The automation's owner changed: every Auto Group key of this instance
   * redraws its on or off look, and every dial its on marker.
   */
  private onAutoGroupOwnerChange(): void {
    for (const [contextId, settings] of this.activeContexts) {
      if (settings.target === "auto-group") this.requestRender(contextId);
    }

    this.dialSurface.refreshAutoGroup();
  }

  /** Whether a key or dial context of this action is still on screen. */
  private isOnScreen(contextId: string): boolean {
    return this.activeContexts.has(contextId) || this.dialSurface.isOnScreen(contextId);
  }

  /** Whether a switch may still go out: its key or dial is on screen, and the sim is there. */
  private isStillValid(ask: CameraSwitchAsk): boolean {
    return this.isOnScreen(ask.contextId) && this.sdkController.getCurrentTelemetry() !== null;
  }

  /**
   * Every camera switch this action's keypad and dial make (#1428 / #1435,
   * `docs/superpowers/specs/2026-10-24-issue-1428-camera-keys-during-replay-jump.md`)
   * goes through the replay engine's one camera-switch waiter, as Replay
   * Control's do: on a quiet replay, and outside a replay, `send` runs at
   * once, in this call; behind a position jump it waits for the landing as the
   * one switch that waits for the whole plugin, and is dropped if the wait
   * gives up, or if by then its key or dial has left the screen or the sim has
   * gone (no telemetry). A replay left meanwhile does not drop it: iRacing
   * takes a camera switch live as in a replay, so it goes out as a live press
   * would (#1840), the rule Replay Control's dial already kept (`canAct`).
   * A switch of the camera's car interrupts a Jump to Fastest
   * Lap or Jump to Race Start walk, which puts the replay back first; one of
   * the angle only (`interruptsWalks: false`) leaves a walk alone.
   *
   * `send` works out its target when it runs, from the camera then, so a
   * switch that waited steps from the car the jump left on screen. The waiter
   * logs a send that fails and never rejects for one, and the promise may stay
   * pending for as long as a jump takes, so it is not awaited.
   */
  private requestSwitch(ask: CameraSwitchAsk, what: CameraSwitchWhat, send: () => unknown): void {
    void requestCameraSwitch(send, {
      by: `camera-controls ${what.by}`,
      interruptsWalks: what.changesCar,
      label: "Camera controls",
      name: what.name,
      asked: ask.asked,
      surface: ask.surface,
      stillValid: () => this.isStillValid(ask),
      logger: this.logger,
    });
  }

  /**
   * One cycle step, keypad and dial alike, through {@link requestSwitch}.
   * Cycle by Car # and Cycle by Track Order change the camera's car; Cycle
   * Camera, Cycle Driving Cam and Cycle Sub-Camera change only its angle.
   */
  private executeCycle(
    target: CycleTarget,
    direction: Direction,
    ask: CameraSwitchAsk,
    cameraGroupSubset?: string | Record<string, unknown>,
  ): void {
    // The two binding-driven modes are dispatched BEFORE the telemetry guard:
    // they tap an iRacing key binding (Sub-Camera #852, Track Order #1277) and
    // read no telemetry at all, so a momentary gap in the SDK feed (reconnect
    // window, menus, a stalled tick) must not swallow the press — every other
    // keyboard-driven action taps unconditionally, and the plugin-wide offline
    // handling already gates presses while iRacing is not running.
    if (target === "cycle-sub-camera") {
      this.cycleSubCamera(direction, ask);

      return;
    }

    if (target === "cycle-track-order") {
      this.cycleTrackOrder(direction, ask);

      return;
    }

    // A Cycle Camera press whose subset names no group of this session has
    // nothing to send, and never replaces a switch waiting behind a jump.
    if (target === "cycle-camera" && !this.cycleCameraHasTarget(cameraGroupSubset)) return;

    // Nor does a Cycle Camera or Cycle Driving Cam press with no car in focus
    // (#1771): the step keeps the camera on its car, and there is none.
    if ((target === "cycle-camera" || target === "cycle-driving") && !this.pressHasFocusedCar("Camera cycle skipped")) {
      return;
    }

    // Nor does a Cycle by Car # press with no telemetry or no car to step to
    // (`canStepCarNumber`, which warns): the step itself is worked out again
    // when the switch goes out.
    if (target === "cycle-car" && !canStepCarNumber(this.carPickReads())) return;

    // Cycle by Car # is the shared car-number step (#1806), the one Replay
    // Control's Car # Next / Previous keys make: worked out when the switch
    // goes out, and with no car to step to nothing is sent — there is no
    // fallback to iRacing's own car cycle.
    this.requestSwitch(
      ask,
      { by: target, name: `${direction} ${CYCLE_SWITCH_NAMES[target]}`, changesCar: target === "cycle-car" },
      () =>
        target === "cycle-car"
          ? sendCarNumberStep(direction, this.carPickReads())
          : this.sendCycle(target, direction, cameraGroupSubset),
    );
  }

  /** A Cycle Camera or Cycle Driving Cam step, from the camera as it is when the switch goes out. */
  private sendCycle(
    target: Exclude<CycleTarget, "cycle-sub-camera" | "cycle-track-order" | "cycle-car">,
    direction: Direction,
    cameraGroupSubset?: string | Record<string, unknown>,
  ): void {
    const telemetry = this.sdkController.getCurrentTelemetry();

    if (!telemetry) {
      this.logger.warn("No telemetry available for camera cycle");

      return;
    }

    // No focused car in this sample: nothing to keep the camera on, and the
    // car at roster index 0 is not the car on screen (#1771).
    const carIdx = focusedCarIdx(telemetry);

    if (carIdx === null) {
      this.logger.debug(`Camera cycle skipped: telemetry names no focused car (CamCarIdx: ${telemetry.CamCarIdx})`);

      return;
    }

    const camera = getCommands().camera;
    const groupNum = telemetry.CamGroupNumber ?? 1;
    const dir = direction === "next" ? 1 : -1;

    switch (target) {
      case "cycle-camera": {
        const sessionInfo = this.sdkController.getSessionInfo();
        const sessionGroups = sessionInfo ? normalizeSessionGroups(getCameraGroupsFromSessionInfo(sessionInfo)) : [];

        if (sessionGroups.length === 0) {
          const success = camera.cycleCamera(carIdx, groupNum, dir);
          this.logger.info("Camera group cycled (fallback)");
          this.logger.debug(`Result: ${success}, direction: ${direction}`);
          break;
        }

        const enabledNames = getEnabledGroupNames(cameraGroupSubset);
        const nextEntry = getNextSelectedGroupEntry(groupNum, enabledNames, sessionGroups, dir);

        if (nextEntry === null) {
          this.logger.warn("No enabled camera groups found in session");
          break;
        }

        // Use switchNum with car number to keep focus on the same car.
        // switchPos takes race position (not carIdx), so using it would
        // switch to whatever car is at that position.
        const carNumberRaw = getCarNumberRawFromSessionInfo(sessionInfo, carIdx);

        if (carNumberRaw !== null) {
          const success = camera.switchNum(carNumberRaw, nextEntry.groupNum, 0);
          this.logger.info("Camera group switched");
          this.logger.debug(`Result: ${success}, direction: ${direction}, targetGroup: ${nextEntry.groupNum}`);
        } else {
          // No number for the focused car (#1653 review). The sim's own cycle
          // would ignore the enabled groups and take the car index for a race
          // position, so nothing is sent; the next press, once the car has a
          // number, switches as usual.
          this.logger.info("Camera group switch skipped: the focused car has no car number");
          this.logger.debug(`carIdx: ${carIdx}, targetGroup: ${nextEntry.groupNum}`);
        }

        break;
      }
      case "cycle-driving": {
        // Driving cameras are camera groups too, so keep focus on the CURRENTLY
        // focused car by number and advance the group — the same
        // switchNum-not-switchPos correction cycle-camera / cycle-sub-camera use.
        // cycleDrivingCamera's switchPos(carIdx, group ± 1) treats the car INDEX
        // as a race POSITION, which the pace car has none of, stalling the cycle
        // (issue #803). Fall back to the raw cycle helper only when the car
        // number can't be resolved (out of session).
        const sessionInfo = this.sdkController.getSessionInfo();
        const carNumberRaw = sessionInfo ? getCarNumberRawFromSessionInfo(sessionInfo, carIdx) : null;

        if (carNumberRaw !== null) {
          const success = camera.switchNum(carNumberRaw, groupNum + dir, 0);
          this.logger.info("Driving camera switched");
          this.logger.debug(`Result: ${success}, direction: ${direction}, carNumberRaw: ${carNumberRaw}`);
        } else {
          const success = camera.cycleDrivingCamera(carIdx, groupNum, dir);
          this.logger.info("Driving camera cycled (car number fallback)");
          this.logger.debug(`Result: ${success}, direction: ${direction}`);
        }

        break;
      }
    }
  }

  /**
   * Step one sub-camera within the focused camera group.
   *
   * Keyboard-only by necessity (issue #852). iRacing's camera switch broadcasts
   * act on the FOCUS and the camera GROUP; their `camera` argument does not
   * select a sub-camera, so no SDK dispatch can step one — four rounds of live
   * testing across three dispatch shapes never moved the camera, and the
   * pre-#803 "working" behavior was the focus jumping to another car (carIdx
   * passed where a race position belongs), which makes the sim re-pick the
   * in-group shot. iRacing exposes the real function only as a key binding, so
   * tap it: the sim owns the stepping and the wrap, which also makes this
   * independent of the focus target (pace car, scenic view, or a classified car
   * all behave the same).
   *
   * Shared by the keypad Cycle Sub-Camera mode and the dial's Sub-Camera mode.
   */
  private cycleSubCamera(direction: Direction, ask: CameraSwitchAsk): void {
    this.tapCycleBinding(subCameraBindingKey(direction), direction, "Sub-camera", ask, {
      by: "cycle-sub-camera",
      name: `${direction} sub-camera`,
      changesCar: false,
    });
  }

  /**
   * Focus the car ahead of / behind the focused car on track — the keypad
   * Cycle by Track Order mode (CAR AHEAD / CAR BEHIND) and the dial's Track
   * Order mode.
   *
   * Keyboard-driven since #1277: iRacing's own Next Car (`next`, the car ahead
   * on track) / Previous Car (`previous`, the car behind) bindings pick the
   * car. Computing the neighbour ourselves read the LIVE car placement, so in
   * a replay watched inside a still-connected session it followed the live
   * field rather than the replay the driver sees — the sim's control follows
   * the replay. The binding keys are the ones Replay Control's Next Car /
   * Previous Car modes tap (`deck-iracing/src/car-picks/car-cycle-bindings.ts`): one sim control,
   * one setting.
   *
   * A key press is one tap. A dial's rotate event is one step whatever its
   * ticks (kept by #1840 for this moved mode), made by the bounded steps Replay
   * Control's Track Order dial shares (`shared/track-order-steps.ts`, #1911): a
   * fast spin leaves at most five behind it, and a newer press ends them.
   */
  private cycleTrackOrder(direction: Direction, ask: CameraSwitchAsk): void {
    const settingKey = carCycleBindingKey(direction);
    const what = "Track order car";
    const by = "cycle-track-order";

    if (ask.surface === "the key") {
      this.tapCycleBinding(settingKey, direction, what, ask, {
        by,
        name: describeCarStep(direction),
        changesCar: true,
      });

      return;
    }

    const step = direction === "next" ? 1 : -1;

    if (this.warnIfUnbound(settingKey, direction, what)) {
      cancelTrackOrderSteps(step);

      return;
    }

    const steps = {
      by: `camera-controls ${by}`,
      label: "Camera controls",
      logger: this.logger,
      tapCarStep: (tapped: Direction, isStillWanted: () => boolean) =>
        this.tapCycleKey(carCycleBindingKey(tapped), tapped, what, isStillWanted),
      stillValid: () => this.isStillValid(ask),
    };

    // The steps log what fails and never reject for it, and may wait for as long as a jump takes.
    void stepTrackOrder(steps, step, ask.asked);
  }

  /**
   * Taps one of the binding-driven cycle modes' iRacing key bindings through
   * {@link requestSwitch}, or warns when it is unset. The binding is checked
   * at the press: an unset one has nothing to send, so it never replaces a
   * switch waiting behind a jump. It is checked again as the waiter sends,
   * since it can be cleared while the switch waits: then nothing is tapped,
   * and nothing is noted, as iRacing's commander does for Replay Control's keys.
   */
  private tapCycleBinding(
    settingKey: string,
    direction: Direction,
    what: string,
    ask: CameraSwitchAsk,
    switchWhat: CameraSwitchWhat,
  ): void {
    if (this.warnIfUnbound(settingKey, direction, what)) return;

    this.requestSwitch(ask, switchWhat, () => this.tapCycleKey(settingKey, direction, what));
  }

  /** The send of a binding-driven cycle step. Answers whether the tap went out. */
  private async tapCycleKey(
    settingKey: string,
    direction: Direction,
    what: string,
    isStillWanted?: () => boolean,
  ): Promise<boolean> {
    if (this.warnIfUnbound(settingKey, direction, what, ", cleared while the switch waited")) return false;

    // A Next / Previous Car tap picks the car past the SDK's camera
    // commands, so it ends the director focus they keep (#1656).
    noteCameraKeyTap(settingKey);

    const isSent = await this.tapBinding(settingKey, isStillWanted);

    this.logger.info(`${what} cycled`);
    this.logger.debug(`direction: ${direction}, binding: ${settingKey}, result: ${isSent}`);

    return isSent;
  }

  /**
   * Whether the binding is unset, which it warns about: without this check an
   * unset binding logs a successful cycle and a support log hides the real cause.
   */
  private warnIfUnbound(settingKey: string, direction: Direction, what: string, note = ""): boolean {
    if (!this.isBindingMissing(settingKey)) return false;

    this.logger.warn(`${what} binding not configured — nothing sent`);
    this.logger.debug(`direction: ${direction}, binding: ${settingKey}${note}`);

    return true;
  }

  /**
   * What the shared car picks read when their send goes out (#1806): this
   * action's logger and SDK reads.
   */
  private carPickReads(): CarPickReads {
    return {
      logger: this.logger,
      telemetry: () => this.sdkController.getCurrentTelemetry(),
      sessionInfo: () => this.sdkController.getSessionInfo(),
    };
  }

  /**
   * Center the camera on the player's own car — the Focus Your Car mode. Shared
   * by the keypad `focus-your-car` mode and the dial's Focus My Car press
   * gesture (#803). The car is the shared pick Replay Control's Jump to My Car
   * makes too (#1806): `DriverCarIdx` from the session info, so no telemetry
   * is needed, sent with the group and camera kept. With no player's car the
   * press warns and asks nothing of the waiter (`canAskMyCar`), so it never
   * replaces a switch waiting behind a replay jump; the send resolves the car
   * again when it goes out.
   */
  private focusMyCar(ask: CameraSwitchAsk): void {
    if (!canAskMyCar(this.carPickReads())) return;

    this.requestSwitch(ask, { by: "focus-your-car", name: "my car", changesCar: true }, () =>
      sendMyCar(this.carPickReads()),
    );
  }

  /**
   * Focus a car by its raw car number — the dial's car-number cycle target,
   * and also its race-position target (#803 rework review): race-position
   * resolves to a car number via the SAME canonical-first order the carousel
   * preview uses, rather than dispatching a bare position through `switchPos`
   * (which iRacing resolves against its own OFFICIAL position order — a
   * mismatch in tow/finish/freeze cases would otherwise focus a different car
   * than the one previewed).
   *
   * The car is the one the dial resolved at the detent, from the order its
   * strip previewed. The send is the shared one Replay Control's dials make
   * (#1806), `switchNum(raw, 0, 0)`: the group and camera on screen are kept
   * by iRacing itself, so it needs no telemetry.
   */
  private focusCarNumber(carNumberRaw: number, ask: CameraSwitchAsk): void {
    this.requestSwitch(ask, { by: "focus-car-number", name: `car number ${carNumberRaw}`, changesCar: true }, () => {
      const success = sendCarNumber(carNumberRaw);
      this.logger.info("Camera dial focus by car number");
      this.logger.debug(`Result: ${success}, carNumberRaw: ${carNumberRaw}`);
    });
  }

  /**
   * The parameterless focus one-shots (leader / incident / most-exciting) —
   * shared by the keypad focus modes and the dial's focus gestures (#803), and
   * with Replay Control (#1806): the send is the shared `sendFocusOn`, its
   * angle read when it goes out.
   */
  private focusOn(target: FocusOnTarget, ask: CameraSwitchAsk): void {
    this.requestSwitch(ask, { by: target, name: FOCUS_ON_SWITCH_NAMES[target], changesCar: true }, () =>
      sendFocusOn(target, this.carPickReads()),
    );
  }

  /**
   * A dial focus gesture (leader / incident / most exciting): the keypad's
   * press-time telemetry check ({@link executeFocus}), then the shared
   * {@link focusOn}, as Replay Control's dial does (`focusOnFromDial`). With no
   * telemetry the send could not go out, so the gesture warns and asks nothing
   * of the waiter: it never replaces a switch waiting behind a replay jump
   * (#1840). The check is here rather than in `focusOn`, which the keypad
   * reaches already checked, so a press warns once.
   */
  private focusOnFromDial(target: FocusOnTarget, contextId: string, asked: string): void {
    if (!canAskFocusOn(this.carPickReads())) return;

    this.focusOn(target, this.dialAsk(contextId, asked));
  }

  /**
   * The focus modes' press. Every mode but Focus Your Car keeps its
   * telemetry check at the press, as before; Focus Your Car reads the session
   * info, so it needs none (#1806, the my-car pick shared with Replay Control),
   * and checks there is a player's car instead ({@link focusMyCar}).
   */
  private executeFocus(settings: CameraControlsSettings, ask: CameraSwitchAsk): void {
    if (settings.target !== "focus-your-car" && !canAskFocusOn(this.carPickReads())) return;

    switch (settings.target) {
      case "focus-your-car": {
        this.focusMyCar(ask);

        break;
      }
      case "focus-on-leader":
      case "focus-on-incident":
      case "focus-on-most-exciting": {
        // Shared with the dial's focus gestures (#803) so both surfaces use one dispatch.
        this.focusOn(settings.target, ask);
        break;
      }
      case "switch-by-position": {
        // A position iRacing's broadcast would wrap is refused here, before
        // the waiter, so it never replaces a switch waiting behind a jump (#1840).
        const { position } = settings;

        if (!canSwitchByPosition(position, this.carPickReads())) break;

        this.requestSwitch(ask, { by: "switch-by-position", name: `position ${position}`, changesCar: true }, () =>
          sendSwitchByPosition(position, this.carPickReads()),
        );
        break;
      }
      case "switch-by-car-number": {
        // The car is the key's setting, resolved through the roster at the
        // press: one that resolves to nothing has nothing to send, and never
        // replaces a switch waiting behind a jump.
        const { carNumber } = settings;
        const carNumberRaw = resolveSwitchCarNumberRaw(this.sdkController.getSessionInfo(), carNumber);

        if (carNumberRaw === null) {
          this.logger.info("Switch by car number skipped: car number not found in session info");
          this.logger.debug(`carNumber: ${carNumber}`);
          break;
        }

        this.requestSwitch(ask, { by: "switch-by-car-number", name: `car #${carNumber}`, changesCar: true }, () =>
          sendSwitchByCarNumber(carNumberRaw, carNumber, this.carPickReads()),
        );
        break;
      }
      case "set-camera-state": {
        // Not a camera target but flags on the camera (UI hidden and so on),
        // which nothing says a seek drops: sent at once, never through the
        // waiter (#1428 / #1435).
        const camera = getCommands().camera;
        const success = camera.setState(settings.cameraState);
        this.logger.info("Set camera state executed");
        this.logger.debug(`Result: ${success}, state: ${settings.cameraState}`);
        break;
      }
    }
  }

  /**
   * Push the device's selector grids for the focus-select-car PI dropdown
   * (#790; grids only since #1840, `selectorGridProfilesUpdate`, which never
   * writes the stored pick), through `updateSettings` (#1761): the list is merged onto the
   * context's newest settings, never the event's, and only while those
   * settings are still in Focus Pick Car, so a Mode change that arrived after
   * this event is never reverted. Nothing is written when the list is already
   * stored; a failed write is warned there and never thrown.
   */
  private async pushDeviceProfiles(
    ev: IDeckWillAppearEvent<CameraControlsSettings> | IDeckDidReceiveSettingsEvent<CameraControlsSettings>,
  ): Promise<void> {
    await this.updateSettings(
      ev,
      selectorGridProfilesUpdate(
        ev.action.deviceType,
        (current) => this.parseSettings(current).target === "focus-select-car",
      ),
    );
  }

  /**
   * Whether a Cycle Camera press has a group to go to (#1653): the session's
   * groups cannot be read (the raw cycle fallback then runs), or the enabled
   * subset resolves to at least one of them. Logs, at the press and never per
   * tick, the names it had to skip as ambiguous and a press it skips.
   */
  private cycleCameraHasTarget(cameraGroupSubset?: string | Record<string, unknown>): boolean {
    const sessionGroups = this.readSessionGroupsFresh();

    if (sessionGroups.length === 0) return true;

    const resolved = resolveEnabledSessionGroups(getEnabledGroupNames(cameraGroupSubset), sessionGroups);

    if (resolved.ambiguous.length > 0) {
      this.logger.info("Camera cycle skipped group names that match more than one group in this session");
      this.logger.debug(`Ambiguous camera group names: ${resolved.ambiguous.join(", ")}`);
    }

    if (resolved.groups.length > 0) return true;

    this.logger.info("Camera cycle skipped: no enabled camera group in this session");

    return false;
  }

  /**
   * Whether a press that keeps the camera on its car has a car to keep it on
   * (#1771). Checked at press time, so a press with none never replaces a
   * switch waiting behind a replay jump; the send checks again, since the
   * camera may lose its car while the switch waits. With no telemetry at all
   * the press goes on, and the send says so, as before.
   */
  private pressHasFocusedCar(skipped: string): boolean {
    const telemetry = this.sdkController.getCurrentTelemetry();

    if (!telemetry || focusedCarIdx(telemetry) !== null) return true;

    this.logger.info(`${skipped}: no car in focus`);
    this.logger.debug(`CamCarIdx: ${telemetry.CamCarIdx}`);

    return false;
  }

  /**
   * Change Camera, through {@link requestSwitch}: a switch of the angle only, so
   * it leaves a lap walk alone. A key whose group the session lacks has nothing
   * to send (#1653), and never replaces a switch waiting behind a jump; the
   * group is resolved again when the switch goes out, since a switch that
   * waited may meet another camera file.
   */
  private executeChangeCamera(settings: CameraControlsSettings, ask: CameraSwitchAsk): void {
    const target = this.resolveChangeCameraTarget(settings);

    if (target === null) return;

    if (!this.pressHasFocusedCar("Camera change skipped")) return;

    this.requestSwitch(ask, { by: "change-camera", name: `${target.displayName} camera`, changesCar: false }, () =>
      this.sendChangeCamera(settings),
    );
  }

  /**
   * The group number a Change Camera key sends, and the group's name as the
   * session spells it, or null — logged — when it sends nothing.
   *
   * Resolved by NAME against the session (#958, #1653 decision 6): the sim
   * numbers its groups per content, so our stored number is only an index into
   * `CHANGE_CAMERA_GROUPS`. The raw stored number is sent only for a key with no
   * stored name whose session's groups cannot be read; a stored name has no
   * number of its own to fall back to.
   */
  private resolveChangeCameraTarget(
    settings: CameraControlsSettings,
  ): { groupNum: number; displayName: string } | null {
    const groupName = changeCameraGroupName(settings);
    const sessionGroups = this.readSessionGroupsFresh();

    if (sessionGroups.length === 0) {
      if (!hasStoredGroupName(settings)) return { groupNum: settings.cameraGroup, displayName: groupName };

      this.logger.info("Camera change skipped: the session's camera groups cannot be read");
      this.logger.debug(`Group "${groupName}" is stored by name and has no number to fall back to`);

      return null;
    }

    const match = matchSessionGroup(sessionGroups, groupName);

    if (match.kind === "found") return { groupNum: match.group.groupNum, displayName: match.group.groupName };

    this.logChangeCameraSkip(groupName, settings.cameraGroup, match);

    return null;
  }

  /** Logs a Change Camera press that names no group of the session, or more than one. */
  private logChangeCameraSkip(
    groupName: string,
    cameraGroup: number,
    match: Exclude<SessionGroupMatch, { kind: "found" }>,
  ): void {
    // The session lists its groups and this one is not among them (TV4 on road
    // content, a custom group of another track's camera file). Our own number
    // would pick an unrelated camera, so the press does nothing rather than
    // something wrong (#958).
    if (match.kind === "absent") {
      this.logger.info("Camera change skipped: group not in this session");
      this.logger.debug(`Group "${groupName}" (${cameraGroup}) is not in the session's camera groups`);

      return;
    }

    this.logger.info("Camera change skipped: group name matches more than one group in this session");
    this.logger.debug(
      `Group "${groupName}" matches ${match.candidates.map((g) => `"${g.groupName}" (${g.groupNum})`).join(", ")}`,
    );
  }

  /** Change Camera's switch, onto the car the camera is on when it goes out. */
  private sendChangeCamera(settings: CameraControlsSettings): void {
    const telemetry = this.sdkController.getCurrentTelemetry();

    if (!telemetry) {
      this.logger.warn("No telemetry available for change camera");

      return;
    }

    const target = this.resolveChangeCameraTarget(settings);

    if (target === null) return;

    // No focused car in this sample: switching would land on the car at
    // roster index 0 rather than the car on screen, so nothing is sent (#1771).
    const carIdx = focusedCarIdx(telemetry);

    if (carIdx === null) {
      this.logger.debug(`Camera change skipped: telemetry names no focused car (CamCarIdx: ${telemetry.CamCarIdx})`);

      return;
    }

    const camera = getCommands().camera;
    const sessionInfo = this.sdkController.getSessionInfo();
    const carNumberRaw = sessionInfo ? getCarNumberRawFromSessionInfo(sessionInfo, carIdx) : null;

    if (carNumberRaw !== null) {
      const success = camera.switchNum(carNumberRaw, target.groupNum, 0);
      this.logger.info("Camera changed");
      this.logger.debug(`Result: ${success}, cameraGroup: ${target.groupNum} (${target.displayName})`);
    } else {
      this.logger.warn("Cannot change camera: car number not found in session info");
    }
  }

  /** The session's normalised camera groups, read now; empty with no session or no readable group list. */
  private readSessionGroupsFresh(): CameraGroup[] {
    const sessionInfo = this.sdkController.getSessionInfo();

    return sessionInfo ? normalizeSessionGroups(getCameraGroupsFromSessionInfo(sessionInfo)) : [];
  }

  /**
   * The session's normalised camera groups for a per-tick check, re-read only
   * when the session info is a new object — that is, when iRacing has
   * published an update.
   */
  private readSessionGroupsCached(): CameraGroup[] {
    const sessionInfo = this.sdkController.getSessionInfo();

    if (!sessionInfo) return [];

    if (this.sessionGroupsCache?.sessionInfo !== sessionInfo) {
      this.sessionGroupsCache = {
        sessionInfo,
        groups: normalizeSessionGroups(getCameraGroupsFromSessionInfo(sessionInfo)),
        unavailable: new Map(),
        autoGroupUnavailable: new Map(),
      };
    }

    return this.sessionGroupsCache.groups;
  }

  /**
   * Whether a Change Camera key's group is missing from the session, computed
   * once per name per session-info update: the per-tick check of every key
   * would otherwise re-run the name lookup, case-folding every group of a
   * 40-50 group file, on each tick for an answer that changes only with the
   * session info.
   */
  private isChangeCameraUnavailableCached(groupName: string): boolean {
    const groups = this.readSessionGroupsCached();
    const cache = this.sessionGroupsCache;

    // No session: never unavailable, and nothing to cache against.
    if (cache === null || groups.length === 0) return false;

    let unavailable = cache.unavailable.get(groupName);

    if (unavailable === undefined) {
      unavailable = isChangeCameraUnavailable(groupName, groups);
      cache.unavailable.set(groupName, unavailable);
    }

    return unavailable;
  }

  /**
   * Whether an Auto Group key's list leaves no candidate in the session (#1656,
   * spec decision 5): an empty list included, never with no session. Computed
   * once per list per session-info update, as for a Change Camera key's group,
   * since the key is drawn on every tick.
   */
  private isAutoGroupUnavailableCached(names: readonly string[]): boolean {
    const groups = this.readSessionGroupsCached();
    const cache = this.sessionGroupsCache;

    if (cache === null || groups.length === 0) return false;

    const key = JSON.stringify(names);
    let unavailable = cache.autoGroupUnavailable.get(key);

    if (unavailable === undefined) {
      unavailable = isAutoGroupUnavailable(names, groups);
      cache.autoGroupUnavailable.set(key, unavailable);
    }

    return unavailable;
  }

  /**
   * Write new settings to the key (#1653 review): its title and resting icon,
   * then — in the same pass — whatever telemetry-driven look the settings call
   * for. Resolves once the settings reached the key and the pass after them is
   * under way; rejects when the host refused the write, which the next tick
   * then retries. Newer settings that arrive before this write starts replace
   * it and take over its waiters.
   */
  private requestSettingsWrite(ev: KeyEvent): Promise<void> {
    const contextId = ev.action.id;
    let render = this.keyRenders.get(contextId);

    if (!render) {
      render = newKeyRender();
      this.keyRenders.set(contextId, render);
    }

    const state = render;
    state.settingsVersion++;

    return new Promise<void>((resolve, reject) => {
      const queued = state.settingsWrite;
      const waiters = queued && !queued.started ? queued.waiters : [];
      waiters.push({ resolve, reject });
      state.settingsWrite = { ev, waiters, started: false };
      this.requestRender(contextId);
    });
  }

  /** Forget a key's writer, releasing anyone still awaiting its settings. */
  private dropKeyRender(contextId: string): void {
    const render = this.keyRenders.get(contextId);

    if (!render) return;

    this.keyRenders.delete(contextId);
    const waiters = [
      ...render.settled.splice(0),
      ...(render.settingsInFlight?.waiters.splice(0) ?? []),
      ...(render.settingsWrite?.waiters.splice(0) ?? []),
    ];

    for (const waiter of waiters) waiter.resolve();
  }

  /**
   * Ask for a pass of the key's writer: a telemetry tick, or new settings. A
   * pass already running takes the request as a reason for one more pass.
   */
  private requestRender(contextId: string): void {
    const render = this.keyRenders.get(contextId);

    if (!render) return;

    if (render.running) {
      render.requested = true;

      return;
    }

    void this.runRenders(contextId, render);
  }

  /**
   * The key's single writer. Each pass writes pending settings first, or else
   * decides the key's look now and writes it unless the key shows it already.
   * It stops when the key shows its look, when its writer was replaced (the key
   * left), or after a refused write unless something asked again meanwhile — a
   * host that keeps refusing gets one write per request, not a busy loop.
   */
  private async runRenders(contextId: string, render: KeyRender): Promise<void> {
    render.running = true;

    try {
      for (;;) {
        render.requested = false;

        const settingsWrite = render.settingsWrite;
        let write: Promise<boolean>;

        if (settingsWrite) {
          write = this.writeSettingsLook(contextId, render, settingsWrite);
        } else {
          const look = this.computeLook(contextId, render);

          if (look === null || look.id === render.written?.id) return;

          write = this.writeLook(contextId, render, look);
        }

        // The next write is out: a settings handler awaiting an earlier one may go on.
        this.releaseSettled(render);
        const written = await write;

        if (this.keyRenders.get(contextId) !== render) return;

        if (!written && !render.requested) return;
      }
    } finally {
      render.running = false;
      this.releaseSettled(render);
    }
  }

  private releaseSettled(render: KeyRender): void {
    for (const waiter of render.settled.splice(0)) waiter.resolve();
  }

  /**
   * Write pending settings: the title cleared and the resting icon, through
   * the host event — which also gives the key its context, so no other write
   * can land before it. A refused write leaves the settings pending for the
   * next request and the key's look unknown.
   */
  private async writeSettingsLook(contextId: string, render: KeyRender, write: SettingsWrite): Promise<boolean> {
    write.started = true;

    const settings = this.activeContexts.get(contextId);

    if (!settings) {
      if (render.settingsWrite === write) render.settingsWrite = null;

      render.settled.push(...write.waiters.splice(0));

      return true;
    }

    const look = this.restingLook(contextId, settings, render.settingsVersion);
    render.settingsInFlight = write;

    try {
      await write.ev.action.setTitle("");

      // The key left while the title was out, and may be back under the same
      // context with a writer of its own (#1653 review): this write's settings
      // are no longer the key's, so its image never goes out.
      if (this.keyRenders.get(contextId) !== render) return true;

      await this.setKeyImage(write.ev, look.render());
    } catch (err) {
      write.started = false;
      render.written = null;

      for (const waiter of write.waiters.splice(0)) waiter.reject(err);

      return false;
    } finally {
      if (render.settingsInFlight === write) render.settingsInFlight = null;
    }

    if (render.settingsWrite === write) render.settingsWrite = null;

    render.settled.push(...write.waiters.splice(0));

    if (this.keyRenders.get(contextId) !== render) return true;

    render.written = look;
    this.setRegenerateCallback(contextId, look.render);

    return true;
  }

  /**
   * Write a look to the key. Only a write that went out records the look and
   * registers it for regeneration; a refused one leaves the key's look unknown,
   * so the next pass draws it again — or the grid, where there is no group to
   * judge by.
   */
  private async writeLook(contextId: string, render: KeyRender, look: KeyLook): Promise<boolean> {
    let written: boolean;

    try {
      written = await this.updateKeyImage(contextId, look.render());
    } catch (err) {
      // Debug, not warn: a host that keeps refusing would log this every tick.
      const target = this.activeContexts.get(contextId)?.target;
      const which = (target && REDRAWN_KEY_NAMES[target]) ?? "Camera Controls";
      this.logger.debug(`Failed to redraw a ${which} key: ${err instanceof Error ? err.message : err}`);
      written = false;
    }

    if (this.keyRenders.get(contextId) !== render) return false;

    if (written === false) {
      render.written = null;

      return false;
    }

    render.written = look;
    this.setRegenerateCallback(contextId, look.render);

    return true;
  }

  /**
   * The look the key should show now, or null to leave it as it is.
   *
   * A Change Camera key shows its icon, drawn unavailable while the session
   * lacks its group (#1653, spec decision 8); any other key but Cycle Camera
   * its resting icon. A Cycle Camera key shows the group the next press
   * selects, or — with Icon Shows = Current camera (#959) — the group the sim
   * is on now, even outside the key's enabled subset, since that is still
   * what is on screen; and its configured grid with no telemetry, or with no
   * group to preview.
   */
  private computeLook(contextId: string, render: KeyRender): KeyLook | null {
    const settings = this.activeContexts.get(contextId);

    if (!settings) return null;

    const version = render.settingsVersion;

    if (settings.target !== "cycle-camera") return this.restingLook(contextId, settings, version);

    const telemetry = this.sdkController.getCurrentTelemetry();

    // Connection lost: the grid, in place of a telemetry-driven icon — greyed
    // for a Current camera key whose enabled groups the session still lists
    // none of, since a press stays unusable (#1653 review). An unreadable list
    // and the next-group look keep the normal grid.
    if (!telemetry) {
      if (settings.cycleIconMode !== "current") return this.restingLook(contextId, settings, version);

      const groups = this.readSessionGroupsFresh();
      const unusable = isCycleCameraUnavailable(getEnabledGroupNames(settings.cameraGroupSubset), groups);

      return unusable ? this.groupLook(settings, version, "", true) : this.restingLook(contextId, settings, version);
    }

    const sessionGroups = this.readSessionGroupsFresh();

    if (sessionGroups.length === 0) {
      // No readable group list, so nothing to judge availability by (#1653
      // review). In Current camera mode, a group icon drawn available stays
      // until there is a list to judge it by, but only while the camera is
      // still on the group it was drawn for (#1771): then it still says what
      // is on screen. Once the camera moves there is no list to name the new
      // group by, so the key shows its configured grid. A next-group preview
      // never stays — the next press takes the sim's own cycle, not the
      // previewed group — and anything else, a greyed icon or a look the key
      // may not show after a refused write, goes back to the grid too.
      const shown = render.written;

      if (
        settings.cycleIconMode === "current" &&
        shown?.kind === "group" &&
        !shown.unavailable &&
        shown.version === version &&
        shown.camGroup === telemetry.CamGroupNumber
      ) {
        return null;
      }

      return this.restingLook(contextId, settings, version);
    }

    if (settings.cycleIconMode === "current") {
      // A group number the telemetry does not report, or the session does not
      // list, has no name to show; the empty name draws the key's placeholder
      // rather than a guess. With no enabled group in this session the key
      // shows what is on screen greyed, since a press would cycle nowhere.
      const camGroup = telemetry.CamGroupNumber;
      const name = camGroup === undefined ? "" : (findSessionGroupByNum(sessionGroups, camGroup)?.groupName ?? "");
      const unavailable = isCycleCameraUnavailable(getEnabledGroupNames(settings.cameraGroupSubset), sessionGroups);

      return this.groupLook(settings, version, name, unavailable, camGroup);
    }

    const groupNum = telemetry.CamGroupNumber ?? 1;
    const dir = settings.direction === "next" ? 1 : -1;
    const enabledNames = getEnabledGroupNames(settings.cameraGroupSubset);
    const nextEntry = getNextSelectedGroupEntry(groupNum, enabledNames, sessionGroups, dir);

    // No enabled group in this session, so no next group to preview (#1653
    // review): a press does nothing, and the key shows its configured grid.
    if (!nextEntry) return this.restingLook(contextId, settings, version);

    return this.groupLook(settings, version, nextEntry.groupName, false);
  }

  /**
   * A key's resting icon. A Change Camera key's is drawn unavailable while the
   * session lacks its group (#1653); the binding state is read when it is drawn.
   *
   * An Auto Group key's (#1656) is its tri-state toggle: on only while this key
   * owns the running automation, N/A while its list leaves no candidate in the
   * session (owner or not), off otherwise. Ownership and the N/A condition are
   * both in the look's id, so an owner change, which redraws the key, and a
   * session update that flips the candidates each write it once.
   */
  private restingLook(contextId: string, settings: CameraControlsSettings, version: number): KeyLook {
    const { unavailable, autoGroupOwner, autoGroupNoCandidate } = this.restingState(contextId, settings);
    const autoGroupState = autoGroupKeyState(autoGroupOwner, autoGroupNoCandidate);

    return {
      id: `rest:${version}:${unavailable ? 1 : 0}:${autoGroupOwner ? 1 : 0}:${autoGroupNoCandidate ? 1 : 0}`,
      version,
      kind: "rest",
      unavailable,
      render: () => {
        // Per-BUTTON missing-binding state (#612): computed from this button's
        // own mode, so one unbound Cycle Sub-Camera key never marks the
        // SDK-driven camera keys around it.
        const bindingMissing = this.isBindingMissing(resolveBindingKey(settings.target, settings.direction));

        return generateCameraControlsSvg(settings, bindingMissing, unavailable, autoGroupState);
      },
    };
  }

  /**
   * What a key's resting icon depends on beyond its settings, read now. An
   * Auto Group key is never `unavailable` (#1656): its N/A state is the
   * tri-state toggle's own answer to the same condition.
   */
  private restingState(
    contextId: string,
    settings: CameraControlsSettings,
  ): { unavailable: boolean; autoGroupOwner: boolean; autoGroupNoCandidate: boolean } {
    switch (settings.target) {
      case "change-camera":
        return {
          unavailable: this.isChangeCameraUnavailableCached(changeCameraGroupName(settings)),
          autoGroupOwner: false,
          autoGroupNoCandidate: false,
        };
      case "auto-group":
        return {
          unavailable: false,
          autoGroupOwner: isAutoGroupOwner(contextId),
          autoGroupNoCandidate: this.isAutoGroupUnavailableCached(autoGroupNames(settings.autoGroupSubset)),
        };
      default:
        return { unavailable: false, autoGroupOwner: false, autoGroupNoCandidate: false };
    }
  }

  /** A Cycle Camera key's group icon. */
  private groupLook(
    settings: CameraControlsSettings,
    version: number,
    name: string,
    unavailable: boolean,
    camGroup?: number,
  ): KeyLook {
    return {
      // The group number is in the id so that a move between two groups that
      // draw the same icon still records which group the key is showing.
      id: `group:${version}:${unavailable ? 1 : 0}:${camGroup ?? ""}:${name}`,
      version,
      kind: "group",
      unavailable,
      camGroup,
      render: () => generateCameraSelectSvg(name, settings, unavailable),
    };
  }
}

// Backward-compatible alias
export { CameraControls as CameraFocus };
