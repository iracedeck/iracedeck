/**
 * What the screen of Replay Control's dial shows (#714, #1316): the mode's
 * label over what it reads, dimmed where a turn can do nothing, with the
 * outcome of a long press in the value's place while one is held (#1120) and
 * the mark of a jump being worked on beside the caption (#1437).
 */
import { type DeckTriggerDescription, type SimDialView, svgToDataUri } from "@iracedeck/deck-core";
import type { SimState } from "@iracedeck/sim-contract";

import { type DialCaptionMark, renderDialBox, resolveDialBoxColors } from "../../shared/dial-box.js";
import { REPLAY_DIAL_TURN_COMMANDS } from "./replay-control-commands.js";
import { GESTURES, longPressOf, resolveDialGesture } from "./replay-control-dial-gestures.js";
import { DIAL_MODES, type DialReadout } from "./replay-control-dial-modes.js";
import type { ReplayControlDialGesture, ReplayControlDialSettings } from "./replay-control-dial-settings.js";

/** The box's border, label and value, unless the user chose other colours. */
const ACCENT = "#3498db";

/** What the action remembers for one dial. */
export interface ReplayDialLocal {
  /** Whether the button has been held for as long as a long press takes. */
  readonly isHeld: boolean;
  /** How far the dial's own jump or search has come. */
  readonly mark: DialCaptionMark | undefined;
}

export interface ReplayDialShown {
  /** `null` where a turn can do nothing. */
  readonly readout: DialReadout | null;
  /** What letting go now would lead to, or `null` when nothing is to be said of it. */
  readonly outcome: string | null;
  readonly mark: DialCaptionMark | undefined;
}

/**
 * Whether something that `worksLive` or not can do anything now. A sim ignores
 * what would move the replay while none is on screen.
 */
export function canAct(ird: SimState | null, { worksLive }: { readonly worksLive: boolean }): ird is SimState {
  return ird !== null && (worksLive || ird.replay.isOnScreen);
}

/**
 * Worked out anew for as long as the button is held: the replay can be left
 * meanwhile, and what can't be told at first can be later.
 */
export function longPressOutcome(ird: SimState | null, dial: ReplayControlDialSettings): string | null {
  const gesture = longPressOf(dial);

  if (gesture === null || !canAct(ird, GESTURES[gesture])) return null;

  return GESTURES[gesture].outcome?.(ird) ?? null;
}

export const replayDialView: Required<
  Pick<SimDialView<ReplayControlDialSettings, ReplayDialShown, ReplayDialLocal>, "needs" | "view" | "draw">
> = {
  needs: ({ mode }, { readout }) => (readout === null ? null : REPLAY_DIAL_TURN_COMMANDS[mode]),
  view: (ird, dial, local) => {
    const mode = DIAL_MODES[dial.mode];

    return {
      readout: canAct(ird, mode) ? mode.read(ird, dial) : null,
      outcome: local?.isHeld ? longPressOutcome(ird, dial) : null,
      mark: local?.mark,
    };
  },
  draw: ({ readout, outcome, mark }, dial, { canvas, bindingMissing }) => {
    const { label, captionMakesWay } = DIAL_MODES[dial.mode];
    const colors = resolveDialBoxColors(dial.colors, ACCENT);
    const box = {
      abbr: label,
      colors,
      pending: outcome === null ? null : { text: outcome, color: colors.value },
      captionMark: mark,
    };

    if (readout === null) {
      // Without a value the label is drawn larger, over where the side marks
      // would be. An outcome is dimmed with the rest: the turn still does nothing.
      return svgToDataUri(renderDialBox(canvas, { ...box, value: "", caption: "", dimmed: true }));
    }

    const makesWay = captionMakesWay && mark !== undefined && readout.caption !== "";

    return svgToDataUri(
      renderDialBox(canvas, {
        ...box,
        value: readout.value,
        caption: makesWay ? "" : readout.caption,
        // The value stays where the caption had put it.
        reserveCaptionLine: readout.keepsCaptionLine || makesWay,
        sideMarker: readout.sides,
        neighbours: readout.neighbours,
        bindingMissing,
      }),
    );
  },
};

/** The hints the host shows for the dial, from its current settings. */
export function buildTriggerDescription(dial: ReplayControlDialSettings): DeckTriggerDescription {
  const labelOf = (slot: ReplayControlDialGesture): string | undefined => {
    const gesture = resolveDialGesture(slot, dial.mode);

    return gesture === null ? undefined : GESTURES[gesture].label;
  };

  const push = labelOf(dial.pressAction);
  const hold = labelOf(dial.longPressAction);
  const touch = labelOf(dial.tapAction);
  const longTouch = labelOf(dial.longTouchAction);
  const description: DeckTriggerDescription = { rotate: DIAL_MODES[dial.mode].rotateDescription };

  if (push) {
    description.push = hold ? `${push} (hold: ${hold})` : push;
  } else if (hold) {
    description.push = `Hold: ${hold}`;
  }

  if (touch) description.touch = touch;

  if (longTouch) description.longTouch = longTouch;

  return description;
}
