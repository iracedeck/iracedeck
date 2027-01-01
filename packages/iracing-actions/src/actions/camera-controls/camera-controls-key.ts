/**
 * What a Camera Controls key shows of the sim, and the image it then has
 * (#714). The drawings themselves are `camera-controls-icons.ts`'s.
 */
import type { KeyLook, ModeNeeds } from "@iracedeck/deck-core";
import {
  type CameraState,
  matchCameraGroup,
  resolveCameraGroups,
  type SimState,
  stepCameraGroup,
} from "@iracedeck/sim-contract";

import type { ToggleState } from "../../icons/status-bar.js";
import { autoGroupNames } from "./auto-group-pick.js";
import { CAMERA_CONTROLS_COMMANDS } from "./camera-controls-commands.js";
import { autoGroupKeyState, generateCameraControlsSvg, generateCameraSelectSvg } from "./camera-controls-icons.js";
import {
  type CameraControlsSettings,
  changeCameraGroupName,
  getEnabledGroupNames,
} from "./camera-controls-settings.js";

/** What a key remembers of the plugin's own: whether it runs Auto Group. */
export interface CameraKeyLocal {
  readonly runsAutoGroup: boolean;
}

export interface CameraKeyShown {
  /** The group a Cycle Camera key draws; `null` for the grid of all it steps through. */
  readonly group: string | null;
  /** A press would do nothing in this session (#1653). */
  readonly isUnavailable: boolean;
  readonly autoGroup: ToggleState;
}

const RESTING: CameraKeyShown = { group: null, isUnavailable: false, autoGroup: "off" };

type Groups = Pick<CameraState, "group" | "groups">;

/** Whether the session has none of these groups. While its list isn't known there is nothing to judge by. */
const hasNoneOf = (groups: readonly string[] | null, names: readonly string[]): boolean =>
  groups !== null && resolveCameraGroups(groups, names).indexes.length === 0;

function showCycleCamera({ group, groups }: Groups, settings: CameraControlsSettings): CameraKeyShown {
  const names = getEnabledGroupNames(settings.cameraGroupSubset);

  // With nothing ticked there is no group the session could lack.
  if (settings.cycleIconMode === "current")
    return { ...RESTING, group, isUnavailable: names.length > 0 && hasNoneOf(groups, names) };

  // Without the list a press takes the sim's own next camera, which nobody can name ahead.
  if (groups === null) return RESTING;

  const next = stepCameraGroup(groups, group === null ? -1 : groups.indexOf(group), names, settings.direction);

  return next === null ? RESTING : { ...RESTING, group: groups[next] };
}

export function showKey(
  ird: SimState | null,
  settings: CameraControlsSettings,
  local: CameraKeyLocal | undefined,
): CameraKeyShown {
  switch (settings.target) {
    case "cycle-camera":
      return ird ? showCycleCamera(ird.camera, settings) : RESTING;
    case "change-camera": {
      const groups = ird?.camera.groups ?? null;

      return {
        ...RESTING,
        isUnavailable: groups !== null && matchCameraGroup(groups, changeCameraGroupName(settings)).kind !== "found",
      };
    }
    case "auto-group": {
      const hasNoCandidate = hasNoneOf(ird?.camera.groups ?? null, autoGroupNames(settings.autoGroupSubset));

      return { ...RESTING, autoGroup: autoGroupKeyState(local?.runsAutoGroup === true, hasNoCandidate) };
    }
    default:
      return RESTING;
  }
}

/** What the key's mode needs of the sim; `null` for the one that asks it for nothing. */
export function keyNeeds({ target }: Pick<CameraControlsSettings, "target">): ModeNeeds | null {
  return target === "focus-select-car" ? null : CAMERA_CONTROLS_COMMANDS[target];
}

export function drawKey(shown: CameraKeyShown, settings: CameraControlsSettings, look: KeyLook): string {
  // The look has the templates of the user's title filled in.
  const dressed = { ...settings, ...look };

  return shown.group === null
    ? generateCameraControlsSvg(dressed, look.bindingMissing, shown.isUnavailable, shown.autoGroup)
    : generateCameraSelectSvg(shown.group, dressed, shown.isUnavailable);
}
