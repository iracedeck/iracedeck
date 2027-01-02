/**
 * What a Replay Markers key shows (#1162): its mode, greyed where a press would
 * do nothing (#1454), with a badge saying where the marker it acts on came from
 * (#1854), a flash after an Add or a Delete, and the mark of a jump being
 * worked on (#1437).
 */
import {
  assembleIcon,
  type BusyMark,
  getGlobalBorderSettings,
  getGlobalGraphicSettings,
  getGlobalTitleSettings,
  type KeyLook,
  type ModeNeeds,
  resolveBorderSettings,
  resolveGraphicSettings,
  resolveIconColors,
  resolveTitleSettings,
} from "@iracedeck/deck-core";
import addIconSvg from "@iracedeck/icons/replay-markers/add.svg";
import confirmAddedIconSvg from "@iracedeck/icons/replay-markers/confirm-added.svg";
import confirmDeletedIconSvg from "@iracedeck/icons/replay-markers/confirm-deleted.svg";
import deleteIncidentIconSvg from "@iracedeck/icons/replay-markers/delete-incident.svg";
import deleteManualIconSvg from "@iracedeck/icons/replay-markers/delete-manual.svg";
import deleteIconSvg from "@iracedeck/icons/replay-markers/delete.svg";
import nextIncidentIconSvg from "@iracedeck/icons/replay-markers/next-incident.svg";
import nextManualIconSvg from "@iracedeck/icons/replay-markers/next-manual.svg";
import nextIconSvg from "@iracedeck/icons/replay-markers/next.svg";
import previousIncidentIconSvg from "@iracedeck/icons/replay-markers/previous-incident.svg";
import previousManualIconSvg from "@iracedeck/icons/replay-markers/previous-manual.svg";
import previousIconSvg from "@iracedeck/icons/replay-markers/previous.svg";
import { getGlobalColors } from "@iracedeck/settings";
import type { MarkerOrigin, MarkerPick, SimState } from "@iracedeck/sim-contract";

import { unavailableLook } from "../../shared/unavailable-look.js";
import { originBadgeTemplateValues } from "./marker-origin.js";
import { REPLAY_MARKERS_COMMANDS } from "./replay-markers-commands.js";
import type { ReplayMarkersMode, ReplayMarkersSettings } from "./replay-markers-settings.js";

/** What a key draws: its mode, or for Add / Delete whichever of the two a press would do. */
export type MarkerLook = Exclude<ReplayMarkersMode, "add-delete">;

/** Title text for each look (format: "subLabel\nmainLabel"). */
const REPLAY_MARKERS_TITLES: Record<MarkerLook, string> = {
  add: "MARKER\nADD",
  delete: "MARKER\nDELETE",
  next: "MARKER\nNEXT",
  previous: "MARKER\nPREVIOUS",
};

/** The origin of the marker an Add press makes, drawn on every Add look. */
const ADDED_ORIGIN: MarkerOrigin = { kind: "manual" };

const REPLAY_MARKERS_ICONS: Record<MarkerLook, string> = {
  add: addIconSvg,
  delete: deleteIconSvg,
  next: nextIconSvg,
  previous: previousIconSvg,
};

/**
 * The icons that carry the origin badge (#1854): the look's own artwork with
 * a band across the marker, in the Graphic 2 colour, holding the incident's
 * count or a pressing hand. Each kind has its own default colour (red and
 * blue); a Graphic 2 colour the user sets applies to both. Add's one icon has
 * the hand, since the marker it makes is always a manual one.
 */
const ORIGIN_ICONS: Record<Exclude<MarkerLook, "add">, Record<MarkerOrigin["kind"], string>> = {
  delete: { incident: deleteIncidentIconSvg, manual: deleteManualIconSvg },
  next: { incident: nextIncidentIconSvg, manual: nextManualIconSvg },
  previous: { incident: previousIncidentIconSvg, manual: previousManualIconSvg },
};

/** The confirmation a successful Add or Delete flashes on the key. */
export type MarkerConfirmation = "added" | "deleted";

const CONFIRMATION_ICONS: Record<MarkerConfirmation, string> = {
  added: confirmAddedIconSvg,
  deleted: confirmDeletedIconSvg,
};

const CONFIRMATION_TITLES: Record<MarkerConfirmation, string> = {
  added: "MARKER\nADDED",
  deleted: "MARKER\nDELETED",
};

/** What the action remembers for one key. */
export interface MarkerKeyLocal {
  /** The flash of an Add or a Delete that has just been made, and what the key showed when it was pressed. */
  readonly flash?: { readonly confirmation: MarkerConfirmation; readonly look: MarkerLook };
  /** How far the key's own jump has come. */
  readonly busy?: BusyMark;
}

export interface MarkerKeyShown {
  readonly mode: ReplayMarkersMode;
  /** What a press does. Behind a flash it stays what it was: the key has not said anything else yet. */
  readonly look: MarkerLook;
  readonly isUnavailable: boolean;
  /** Where the marker the press acts on came from; `null` for none. */
  readonly origin: MarkerOrigin | null;
  readonly confirmation: MarkerConfirmation | null;
  readonly busy: BusyMark | undefined;
}

/** What the key's mode needs of the sim; `null` for one that only changes the markers. */
export function keyNeeds({ mode }: Pick<ReplayMarkersSettings, "mode">): ModeNeeds | null {
  return mode === "next" || mode === "previous" ? REPLAY_MARKERS_COMMANDS[mode] : null;
}

/**
 * Whether an Add / Delete key passes over the markers added at an incident: from
 * the car it does (#1854). Such a marker lands five seconds back, inside the
 * default window, so the key would turn to Delete right as a driver presses it
 * to mark the crash, and a deleted one is not added again. A Delete key still
 * reaches it.
 */
export function sparesIncidents(ird: SimState | null, mode: ReplayMarkersMode): boolean {
  return mode === "add-delete" && ird?.replay.isOnScreen !== true;
}

/** The marker a press would jump to or delete, or `null` when it would do neither. */
function targetOf(ird: SimState | null, { mode, deleteWindow }: ReplayMarkersSettings): MarkerPick | null {
  const markers = ird?.replay.markers;

  if (!markers) return null;

  if (mode === "next" || mode === "previous") return markers[mode];

  const nearest = sparesIncidents(ird, mode) ? markers.nearestOwn : markers.nearest;

  return nearest !== null && nearest.within <= deleteWindow ? nearest : null;
}

/** The state is gone once the view has run, so what is drawn from it is copied. */
function copyOf(origin: MarkerOrigin | null | undefined): MarkerOrigin | null {
  if (!origin) return null;

  return origin.kind === "incident" ? { kind: "incident", count: origin.count } : { kind: "manual" };
}

export function showKey(
  ird: SimState | null,
  settings: ReplayMarkersSettings,
  { flash, busy }: MarkerKeyLocal = {},
): MarkerKeyShown {
  const { mode } = settings;
  const base = { mode, busy, confirmation: flash?.confirmation ?? null };
  const adds: MarkerKeyShown = { ...base, look: "add", isUnavailable: false, origin: null };

  if (flash) return { ...adds, look: flash.look };

  if (mode === "add") return adds;

  const target = targetOf(ird, settings);

  if (mode === "add-delete" && target === null) return adds;

  return {
    ...base,
    look: mode === "add-delete" ? "delete" : mode,
    isUnavailable: target === null,
    origin: copyOf(target?.origin),
  };
}

/**
 * The key's image.
 *
 * - The flash keeps the key's title styling but not its colours or its title
 *   text: a fixed green or red signal, so it reads the same on every key.
 * - An unavailable key is the key's own icon, overrides and all, greyed and
 *   faded, so a customised one still reads as itself, only switched off.
 * - The busy mark takes the artwork's place, in the key's own colours. It beats
 *   both: the press is what the user is looking at.
 * - An Add key always carries the hand: the marker it makes is one placed by
 *   hand. The badge is part of the artwork, so it greys and gives way with it.
 */
export function drawKey(shown: MarkerKeyShown, _settings: ReplayMarkersSettings, look: KeyLook): string {
  const { confirmation, busy } = shown;

  if (confirmation !== null && !busy) return drawConfirmation(confirmation, look);

  const origin = shown.look === "add" ? ADDED_ORIGIN : shown.origin;
  const graphicSvg =
    shown.look !== "add" && origin ? ORIGIN_ICONS[shown.look][origin.kind] : REPLAY_MARKERS_ICONS[shown.look];
  const colors = resolveIconColors(graphicSvg, getGlobalColors(), look.colorOverrides);
  const border = resolveBorderSettings(graphicSvg, getGlobalBorderSettings(), look.borderOverrides);

  return assembleIcon({
    graphicSvg,
    title: resolveTitleSettings(
      graphicSvg,
      getGlobalTitleSettings(),
      look.titleOverrides,
      REPLAY_MARKERS_TITLES[shown.look],
    ),
    graphic: resolveGraphicSettings(getGlobalGraphicSettings(), look.graphicOverrides),
    busy,
    ...(origin && { templateValues: originBadgeTemplateValues(origin, colors.graphic2Color) }),
    ...(shown.isUnavailable && !busy ? unavailableLook(colors, border) : { colors, border }),
  });
}

function drawConfirmation(confirmation: MarkerConfirmation, look: KeyLook): string {
  const graphicSvg = CONFIRMATION_ICONS[confirmation];
  const { titleText: _ignored, ...titleStyle } = look.titleOverrides ?? {};

  return assembleIcon({
    graphicSvg,
    colors: resolveIconColors(graphicSvg, getGlobalColors(), undefined),
    title: resolveTitleSettings(
      graphicSvg,
      getGlobalTitleSettings(),
      { ...titleStyle, showTitle: true },
      CONFIRMATION_TITLES[confirmation],
    ),
    border: resolveBorderSettings(graphicSvg, getGlobalBorderSettings(), look.borderOverrides),
    graphic: resolveGraphicSettings(getGlobalGraphicSettings(), look.graphicOverrides),
  });
}
