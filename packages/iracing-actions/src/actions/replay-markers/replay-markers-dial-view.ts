/**
 * What the screen of a Replay Markers dial shows (#1230): how many markers
 * there are and which one plays, the sides a turn would jump to, and a caption:
 * from the car what a press adds, in a replay where the marker being reviewed
 * came from (#1854). A long press shows its outcome while it is held (#1120),
 * and an Add or a Delete flashes.
 */
import { type SimDialView, svgToDataUri } from "@iracedeck/deck-core";
import type { ReplayMarkersState, SimState } from "@iracedeck/sim-contract";

import {
  type DialCaptionMark,
  type DialSideMarks,
  renderDialBox,
  resolveDialBoxColors,
} from "../../shared/dial-box.js";
import { markerOriginCaption } from "./marker-origin.js";
import { REPLAY_MARKERS_DIAL_COMMANDS } from "./replay-markers-commands.js";
import type { ReplayMarkersDialSettings } from "./replay-markers-settings.js";

export const DIAL_LABEL = "MARKERS";

/** The box's border, label and value, unless the user chose other colours. */
const ACCENT = "#3498db";

/**
 * How near in seconds another marker makes an Add do nothing: a second. The
 * places are frames, 60 to a second, written in seconds, so the last digits of
 * a difference can be off by less than half a frame.
 */
const MARKED_ALREADY_S = 1 + 1 / 120;

/** What the action remembers for one dial. */
export interface MarkerDialLocal {
  /** Whether the button has been held for as long as a long press takes. */
  readonly isHeld?: boolean;
  readonly flash?: string;
  /** How far the dial's own jump has come. */
  readonly mark?: DialCaptionMark;
}

export interface MarkerDialShown {
  /** `null` where the markers can't be told, and nothing can be done with them. */
  readonly readout: {
    readonly value: string;
    readonly sides: DialSideMarks;
    readonly caption: string;
    /** Whether the caption comes and goes, so that its line stays free without it. */
    readonly keepsCaptionLine: boolean;
  } | null;
  /** What letting go now would lead to, or `null` when that is nothing. */
  readonly outcome: string | null;
  readonly flash: string | null;
  readonly mark: DialCaptionMark | undefined;
}

/** What an Add is called; 0 s back carries no sign. */
const addText = (secondsBack: number): string => (secondsBack === 0 ? "ADD 0 s" : `ADD −${secondsBack} s`);

function countText({ places, playing }: ReplayMarkersState): string {
  if (places.length === 0) return "NONE";

  return playing === null ? String(places.length) : `${playing} / ${places.length}`;
}

function captionOf({ replay }: SimState, { reviewed }: ReplayMarkersState, dial: ReplayMarkersDialSettings): string {
  if (!replay.isOnScreen) return dial.pressAction === "add" ? addText(dial.secondsBack) : "";

  return reviewed === null ? "" : markerOriginCaption(reviewed);
}

/** What the long press would do now, or `null` when it would do nothing. */
export function longPressOutcome(
  markers: ReplayMarkersState,
  { longPressAction, secondsBack, deleteWindow }: ReplayMarkersDialSettings,
): string | null {
  const { places, at, canAdd, nearest } = markers;

  if (longPressAction === "add") {
    const place = Math.max(0, at - secondsBack);
    const isMarked = places.some((other) => Math.abs(other - place) <= MARKED_ALREADY_S);

    return canAdd && !isMarked ? addText(secondsBack) : null;
  }

  if (longPressAction === "delete" && nearest !== null && nearest.within <= deleteWindow) {
    return `DELETE ${nearest.number} / ${places.length}`;
  }

  return null;
}

/** What an Add made `secondsBack` before `at` flashes, read from the markers since. */
export function addedText({ places }: ReplayMarkersState, at: number, secondsBack: number): string {
  const place = Math.max(0, at - secondsBack);
  const distances = places.map((other) => Math.abs(other - place));

  return `ADDED ${distances.indexOf(Math.min(...distances)) + 1} / ${places.length}`;
}

export const markersDialView: Required<
  Pick<SimDialView<ReplayMarkersDialSettings, MarkerDialShown, MarkerDialLocal>, "needs" | "view" | "draw">
> = {
  needs: () => REPLAY_MARKERS_DIAL_COMMANDS.step,
  view: (ird, dial, local) => {
    const markers = ird?.replay.markers ?? null;

    return {
      readout:
        ird && markers
          ? {
              value: countText(markers),
              sides: { left: markers.previous !== null, right: markers.next !== null },
              caption: captionOf(ird, markers, dial),
              keepsCaptionLine: ird.replay.isOnScreen,
            }
          : null,
      outcome: local?.isHeld && markers ? longPressOutcome(markers, dial) : null,
      flash: local?.flash ?? null,
      mark: local?.mark,
    };
  },
  draw: ({ readout, outcome, flash, mark }, dial, { canvas }) => {
    const colors = resolveDialBoxColors(dial.colors, ACCENT);
    const box = {
      abbr: DIAL_LABEL,
      colors,
      pending: outcome === null ? null : { text: outcome, color: colors.value },
      captionMark: mark,
    };

    // Without a value the label is drawn larger, over where the side marks would be.
    if (readout === null) {
      return svgToDataUri(renderDialBox(canvas, { ...box, value: flash ?? "", caption: "", dimmed: true }));
    }

    return svgToDataUri(
      renderDialBox(canvas, {
        ...box,
        value: flash ?? readout.value,
        caption: readout.caption,
        reserveCaptionLine: readout.keepsCaptionLine,
        sideMarker: readout.sides,
      }),
    );
  },
};
