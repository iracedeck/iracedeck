/**
 * What Camera Controls stores for a key or a dial, and what is read from it.
 */
import { normalizeCameraGroupName } from "@iracedeck/app-constants";
import { CommonSettings } from "@iracedeck/deck-core";
import { getGlobalSettings } from "@iracedeck/settings";
import z from "zod";

import { carPickFields } from "../../shared/car-pick-settings.js";
import { AutoGroupPickField, AutoGroupSubsetField } from "./auto-group-pick.js";
import { DialSettings } from "./camera-dial-settings.js";
import {
  CAMERA_GROUPS_SETTING_KEY,
  CHANGE_CAMERA_GROUPS,
  DEFAULT_ENABLED_GROUPS,
  parseGroupSubset,
} from "./camera-groups.js";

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

export type CycleTarget = (typeof CYCLE_TARGET_VALUES)[number];

export function isCycleTarget(target: Target): target is CycleTarget {
  return (CYCLE_TARGET_VALUES as readonly string[]).includes(target);
}
export type Target = (typeof TARGET_VALUES)[number];
export type Direction = "next" | "previous";

/**
 * @internal Exported for testing
 *
 * The highest Change Camera value the dropdown can store — derived from the map
 * so the next group added cannot be rejected by a bound nobody remembered (#958).
 */
export const MAX_CAMERA_GROUP = Math.max(...Object.keys(CHANGE_CAMERA_GROUPS).map(Number));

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

  if (name !== "") return normalizeCameraGroupName(name);

  return CHANGE_CAMERA_GROUPS[settings.cameraGroup ?? 9] ?? CHANGE_CAMERA_GROUPS[9];
}

/**
 * @internal Exported for testing
 *
 * What a Cycle Camera key's icon shows (#959): the group the next press selects
 * (`next`, the behaviour before the setting existed) or the group the sim is on
 * now (`current`). Keypad only — the dial strip already centres the current group.
 */
export const CycleIconModeField = z.enum(["next", "current"]).default("next").catch("next");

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

export type CameraControlsSettings = z.infer<typeof CameraControlsSettings>;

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
