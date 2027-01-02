/**
 * Every image of Camera Controls' keys, from the settings and what the key
 * shows alone, and the artwork its dial shows of a camera group.
 */
import { foldCameraGroupName, normalizeCameraGroupName } from "@iracedeck/app-constants";
import {
  applyGraphicTransform,
  assembleIcon,
  type CommonSettings,
  computeGraphicArea,
  DIMMED_OPACITY,
  extractGraphicContent,
  generateBorderParts,
  generateTitleText,
  getGlobalBorderSettings,
  getGlobalGraphicSettings,
  getGlobalTitleSettings,
  parseSvgViewBox,
  renderIconTemplate,
  resolveBorderSettings,
  resolveGraphicSettings,
  resolveIconColors,
  resolveTitleSettings,
  svgToDataUri,
} from "@iracedeck/deck-core";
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
import { getGlobalColors } from "@iracedeck/settings";

import autoGroupTemplate from "../../../icons/camera-controls-auto-group.svg";
import {
  borderColorForState,
  statusBarNA,
  statusBarOff,
  statusBarOn,
  type ToggleState,
} from "../../icons/status-bar.js";
import { unavailableLook } from "../../shared/unavailable-look.js";
import {
  changeCameraGroupName,
  type CycleTarget,
  type Direction,
  getEnabledGroupNames,
  isCycleTarget,
  type Target,
} from "./camera-controls-settings.js";
import type { CarouselGlyph } from "./camera-dial-render.js";
import { CHANGE_CAMERA_GROUPS } from "./camera-groups.js";
import { type SwitchTargetSettings, switchTargetTemplateValues } from "./switch-target-value.js";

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
  Object.entries(CAMERA_SELECT_ICONS).map(([name, svg]) => [foldCameraGroupName(name), svg]),
);

/**
 * The camera-select icon for a group name in any spelling the sim uses. An own
 * key only: a camera file may name a group `constructor` or `toString` (#1653),
 * which the map would otherwise answer from its prototype.
 */
function cameraSelectIcon(groupName: string): string | undefined {
  const name = normalizeCameraGroupName(groupName);

  if (Object.hasOwn(CAMERA_SELECT_ICONS, name)) return CAMERA_SELECT_ICONS[name];

  // A standard group typed in another case (#1653) is still that group: the
  // press finds it case-insensitively, so its key shows its own artwork.
  return CAMERA_SELECT_ICONS_FOLDED.get(foldCameraGroupName(name));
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
    `CAMERA\n${normalizeCameraGroupName(groupName).toUpperCase()}`,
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
 * Resolve a camera-group name to its dial-carousel glyph — the colour-resolved
 * inner artwork of the group's camera-select icon, or the generic custom-group
 * icon for a group without one (#1653), plus its source dimensions. Returns
 * null only for an empty name, which the carousel renders name-only. Shared
 * with the keypad cycle-camera preview via `groupIcon`.
 */
export function resolveGroupGlyph(groupName: string): CarouselGlyph | null {
  if (groupName === "") return null;

  const iconSvg = groupIcon(groupName);

  const colors = resolveIconColors(iconSvg, {}, undefined);
  const artwork = renderIconTemplate(extractGraphicContent(iconSvg), colors);
  const viewBox = parseSvgViewBox(iconSvg);

  return { artwork, width: viewBox?.width ?? 144, height: viewBox?.height ?? 144 };
}
