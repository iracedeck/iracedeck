/**
 * What the screen of a Camera Controls dial shows (#803, #714): the mode's name
 * over what a turn changes, with where a turn leads at the sides. The drawings
 * are `camera-dial-render.ts`'s.
 *
 * The sides follow the turn: on the left what a turn counter-clockwise leads
 * to, on the right the other way, in reverse too. Track Order and Driving show
 * none, since the sim itself picks where those go; the names beside a
 * sub-camera are a guide.
 */
import { type DialCanvasProfile, type DialLook, type SimDialView, svgToDataUri } from "@iracedeck/deck-core";
import { type SimState, stepCameraGroup } from "@iracedeck/sim-contract";

import { type DialBoxColors, resolveDialBoxColors } from "../../shared/dial-box.js";
import type { DialPendingPreview } from "../../shared/dial-preview.js";
import { renderAutoGroupMarker } from "./auto-group-marker.js";
import { CAMERA_DIAL_TURN_COMMANDS } from "./camera-controls-commands.js";
import { resolveGroupGlyph } from "./camera-controls-icons.js";
import { getEnabledGroupNames } from "./camera-controls-settings.js";
import {
  type CarouselSlot,
  type KnobCarouselView,
  renderCameraCarousel,
  renderCarCarousel,
  renderKnobCarousel,
  renderRacePositionCarousel,
  renderSubCameraCarousel,
} from "./camera-dial-render.js";
import type { DialMode, DialSettings, GestureSlot } from "./camera-dial-settings.js";

/** Drawn alone while there is nothing to show of the sim. */
const MODE_IDENTITY: Record<DialMode, string> = {
  camera: "CAMERA",
  "sub-camera": "SUB CAM",
  "car-number": "CAR #",
  "race-position": "POSITION",
  "track-order": "TRACK ORDER",
  driving: "DRIVING",
};

/** The mode's own colour, each part of which the user can change (#811), so that several dials can be told apart. */
const MODE_COLOR: Record<DialMode, string> = {
  camera: "#3498db",
  "sub-camera": "#9b59b6",
  "car-number": "#2ecc71",
  "race-position": "#e74c3c",
  "track-order": "#1abc9c",
  driving: "#e67e22",
};

/**
 * @internal Exported for testing
 *
 * The screen's top line. The corner-badge geometry test measures each one
 * (`shared/dial-corner-badge-geometry.test.ts`).
 */
export const MODE_TITLE: Readonly<Record<DialMode, string>> = {
  camera: "CAMERA",
  "sub-camera": "SUB-CAMERA",
  "car-number": "CAR #",
  "race-position": "POSITION",
  "track-order": "TRACK ORDER",
  driving: "DRIVING CAM",
};

/** What a hold set to Auto Group on/off leads to: on also when it takes the automation over from another key or dial. */
export const AUTO_GROUP_PREVIEW_TEXT = { on: "AUTO ON", off: "AUTO OFF" } as const;

/**
 * The long presses whose outcome can be known before the release. The leader,
 * the incident, the most exciting car and the next camera are the sim's to
 * pick, and a guess drawn as a promise is worse than none (#1120).
 */
export const PREVIEWED_LONG_PRESS: ReadonlySet<GestureSlot> = new Set<GestureSlot>(["focus-my-car", "auto-group"]);

/** What a dial remembers beside the sim. */
export interface CameraDialLocal {
  /** Whether it is held long enough that letting go runs its long press. */
  readonly isHeld: boolean;
  readonly runsAutoGroup: boolean;
}

/** The three texts in a row, each `null` where there is none. */
interface Row {
  readonly center: string | null;
  readonly left: string | null;
  readonly right: string | null;
}

export interface CameraDialShown extends Row {
  /** The race position in the middle, where the mode has one: the car's number then goes below it. */
  readonly position: number | null;
  /** What letting go would lead to, while held. */
  readonly pending: string | null;
  readonly runsAutoGroup: boolean;
}

type Neighbours<T> = { readonly counterClockwise: T; readonly clockwise: T };

const EMPTY: Row & Pick<CameraDialShown, "position"> = { center: null, left: null, right: null, position: null };

/** The middle, and what a turn either way leads to on the side it turns to. */
function row(
  center: string | null,
  neighbours: Neighbours<string | null> | null,
  { reverseRotation }: DialSettings,
): Row & Pick<CameraDialShown, "position"> {
  if (!neighbours) return { ...EMPTY, center };

  const { counterClockwise, clockwise } = neighbours;

  return reverseRotation
    ? { ...EMPTY, center, left: clockwise, right: counterClockwise }
    : { ...EMPTY, center, left: counterClockwise, right: clockwise };
}

function readRow({ camera }: SimState, dial: DialSettings): Row & Pick<CameraDialShown, "position"> {
  const { group, groups, carNumber, position, beside, subCamera, subCamerasBeside } = camera;

  switch (dial.mode) {
    case "camera": {
      const step = (direction: "next" | "previous"): string | null => {
        if (groups === null) return null;

        const current = group === null ? -1 : groups.indexOf(group);
        const index = stepCameraGroup(groups, current, getEnabledGroupNames(undefined), direction);

        return index === null ? null : groups[index];
      };

      return row(group, { counterClockwise: step("previous"), clockwise: step("next") }, dial);
    }
    case "sub-camera":
      return row(
        subCamera,
        subCamerasBeside && { counterClockwise: subCamerasBeside.previous, clockwise: subCamerasBeside.next },
        dial,
      );
    case "car-number":
      return row(
        carNumber,
        beside.byNumber && { counterClockwise: beside.byNumber.next, clockwise: beside.byNumber.previous },
        dial,
      );
    case "race-position": {
      const { byPosition } = beside;
      const sides = byPosition && {
        counterClockwise: String(byPosition.next),
        clockwise: String(byPosition.previous),
      };

      return { ...row(carNumber, sides, dial), position: byPosition && position };
    }
    case "track-order":
      return row(carNumber, null, dial);
    case "driving":
      return row(group, null, dial);
  }
}

function pendingOf(
  ird: SimState | null,
  dial: DialSettings,
  { isHeld, runsAutoGroup }: CameraDialLocal,
): string | null {
  if (!isHeld) return null;

  switch (dial.longPressAction) {
    case "auto-group":
      return runsAutoGroup ? AUTO_GROUP_PREVIEW_TEXT.off : AUTO_GROUP_PREVIEW_TEXT.on;
    case "focus-my-car":
      return ird?.camera.canShowMyCar && ird.car.number !== null ? `#${ird.car.number}` : null;
    default:
      return null;
  }
}

const NOT_HELD: CameraDialLocal = { isHeld: false, runsAutoGroup: false };

export function showDial(ird: SimState | null, dial: DialSettings, local: CameraDialLocal = NOT_HELD): CameraDialShown {
  return {
    ...(ird ? readRow(ird, dial) : EMPTY),
    pending: pendingOf(ird, dial, local),
    runsAutoGroup: local.runsAutoGroup,
  };
}

/** The camera group as the camera modes draw it: its icon and its name. */
const slotOf = (group: string | null): CarouselSlot | null =>
  group === null ? null : { name: group, glyph: resolveGroupGlyph(group) };

const positionOf = (text: string | null): number | null => (text === null ? null : Number(text));

/** The touch strip of a Stream Deck+. */
function renderStrip(
  shown: CameraDialShown,
  mode: DialMode,
  colors: DialBoxColors,
  pending: DialPendingPreview | null,
  bindingMissing: boolean,
): string {
  const { center, left, right, position } = shown;
  const base = {
    width: 200,
    height: 100,
    colors,
    title: MODE_TITLE[mode],
    identityLabel: MODE_IDENTITY[mode],
    pending,
  } as const;

  switch (mode) {
    case "camera":
    case "driving":
      return renderCameraCarousel({ ...base, current: slotOf(center), left: slotOf(left), right: slotOf(right) });
    case "car-number":
    case "track-order":
      return renderCarCarousel({ ...base, center, left, right, bindingMissing });
    case "race-position":
      return renderRacePositionCarousel({
        ...base,
        centerPosition: position,
        centerCarNumber: center,
        leftPosition: positionOf(left),
        rightPosition: positionOf(right),
      });
    case "sub-camera":
      return renderSubCameraCarousel({ ...base, current: center, left, right, bindingMissing });
  }
}

type KnobSlots = Pick<KnobCarouselView, "centre" | "left" | "right">;

function knobSlots({ center, left, right, position }: CameraDialShown, mode: DialMode): KnobSlots {
  const each = <T>(slot: (text: string) => T): { centre: T | null; left: T | null; right: T | null } => ({
    centre: center === null ? null : slot(center),
    left: left === null ? null : slot(left),
    right: right === null ? null : slot(right),
  });

  switch (mode) {
    case "camera":
    case "driving":
      return each((name) => ({ text: name.toUpperCase(), glyph: resolveGroupGlyph(name) }));
    case "car-number":
    case "track-order":
      return each((number) => ({ text: `#${number}` }));
    case "race-position":
      return {
        ...each((side) => ({ text: `P${side}` })),
        // A car without a position, such as the pace car, shows its number alone.
        centre:
          center === null
            ? null
            : position === null
              ? { text: `#${center}` }
              : { text: `P${position}`, sub: `#${center}` },
      };
    case "sub-camera":
      // Neighbouring names do not fit a knob's corner.
      return { ...each((name) => ({ text: name.toUpperCase() })), left: null, right: null };
  }
}

/** The screen above a knob (#1013). */
function renderKnob(
  shown: CameraDialShown,
  mode: DialMode,
  colors: DialBoxColors,
  pending: DialPendingPreview | null,
  bindingMissing: boolean,
): string {
  return renderKnobCarousel({
    colors,
    title: MODE_TITLE[mode],
    identityLabel: MODE_IDENTITY[mode],
    pending,
    bindingMissing,
    ...knobSlots(shown, mode),
  });
}

const RENDERERS: Record<DialCanvasProfile["id"], typeof renderStrip> = {
  "sd-plus-strip": renderStrip,
  "stream-dock-knob": renderKnob,
};

export function drawDial(
  shown: CameraDialShown,
  { mode, colors: overrides }: DialSettings,
  { canvas, bindingMissing }: DialLook,
): string {
  const colors = resolveDialBoxColors(overrides, MODE_COLOR[mode]);
  const pending = shown.pending === null ? null : { text: shown.pending, color: colors.value };
  const drawing = RENDERERS[canvas.id](shown, mode, colors, pending, bindingMissing);

  if (!shown.runsAutoGroup) return svgToDataUri(drawing);

  const end = drawing.lastIndexOf("</svg>");

  return svgToDataUri(`${drawing.slice(0, end)}${renderAutoGroupMarker(canvas, colors)}${drawing.slice(end)}`);
}

/** The view of the action's dials, but for how it reads their settings. */
export const cameraDialView = {
  needs: ({ mode }) => CAMERA_DIAL_TURN_COMMANDS[mode],
  view: showDial,
  draw: drawDial,
} satisfies Pick<SimDialView<DialSettings, CameraDialShown, CameraDialLocal>, "needs" | "view" | "draw">;
