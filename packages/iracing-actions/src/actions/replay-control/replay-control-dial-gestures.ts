/**
 * What the button and the touch strip of Replay Control's dial can do (#714,
 * #1316, #1354, #801, #1806). One row per gesture.
 */
import type { SimState } from "@iracedeck/sim-contract";

import { DIAL_MODES, resumeSpeedOf, speedOf } from "./replay-control-dial-modes.js";
import type {
  ReplayControlDialGesture,
  ReplayControlDialMode,
  ReplayControlDialSettings,
} from "./replay-control-dial-settings.js";
import { formatPlayCaption } from "./replay-dial-text.js";

/** A gesture that does something itself: not None, and not Mode default, which stands for one of these. */
export type ActiveGesture = Exclude<ReplayControlDialGesture, "none" | "mode-default">;

/** What a gesture asks the sim for. */
export type GestureRequest =
  | { readonly intent: "replay.setSpeed"; readonly value: number }
  | { readonly intent: "replay.stop" | "replay.reverse" | "replay.jumpToLive" | "replay.jumpToRaceStart" }
  | { readonly intent: "camera.myCar" | "camera.leader" | "camera.incident" | "camera.mostExciting" };

export interface DialGesture {
  /** Its name in the host's own hints. */
  readonly label: string;
  /** Whether it moves the camera alone, which works live as well as in a replay (#1806). */
  readonly worksLive: boolean;
  /** What it asks for, of a sim in which it can do something. */
  request(ird: SimState): GestureRequest;
  /**
   * What letting go now would lead to, shown once a hold counts as a long press
   * (#1120), or `null` when it would do nothing. Left out for a gesture whose
   * outcome nobody can tell beforehand: a guess drawn as a promise is worse
   * than a screen that says nothing.
   */
  readonly outcome?: (ird: SimState) => string | null;
}

/** The sim's director picks the car, so there is nothing to tell beforehand. */
const focusOn = (label: string, intent: "camera.leader" | "camera.incident" | "camera.mostExciting"): DialGesture => ({
  label,
  worksLive: true,
  request: () => ({ intent }),
});

/** An outcome that follows from the speed, which has none while that isn't known. */
const fromSpeed =
  (outcome: (speed: number, resumeSpeed: number) => string): NonNullable<DialGesture["outcome"]> =>
  (ird) =>
    ird.replay.speed === null ? null : outcome(ird.replay.speed, resumeSpeedOf(ird));

export const GESTURES: Readonly<Record<ActiveGesture, DialGesture>> = {
  "play-pause": {
    label: "Play/Pause",
    worksLive: false,
    request: (ird) =>
      speedOf(ird) !== 0 ? { intent: "replay.stop" } : { intent: "replay.setSpeed", value: resumeSpeedOf(ird) },
    outcome: fromSpeed((speed, resumeSpeed) => (speed !== 0 ? "PAUSE" : formatPlayCaption(resumeSpeed))),
  },
  // The way back from any speed, either way.
  "set-1x-play": {
    label: "Set 1x and play",
    worksLive: false,
    request: () => ({ intent: "replay.setSpeed", value: 1 }),
    outcome: () => formatPlayCaption(1),
  },
  // A paused replay stays paused, and is resumed the other way.
  reverse: {
    label: "Reverse direction",
    worksLive: false,
    request: () => ({ intent: "replay.reverse" }),
    outcome: fromSpeed((speed, resumeSpeed) => formatPlayCaption(-(speed || resumeSpeed))),
  },
  "jump-to-live": {
    label: "Jump to Live",
    worksLive: false,
    request: () => ({ intent: "replay.jumpToLive" }),
    outcome: () => "LIVE",
  },
  "jump-to-race-start": {
    label: "Jump to Race Start",
    worksLive: false,
    request: () => ({ intent: "replay.jumpToRaceStart" }),
    outcome: ({ replay }) => (replay.hasRace ? "START" : null),
  },
  "jump-to-my-car": {
    label: "Jump to My Car",
    worksLive: true,
    request: () => ({ intent: "camera.myCar" }),
    outcome: ({ camera }) => (camera.canShowMyCar ? "MY CAR" : null),
  },
  "focus-on-leader": focusOn("Focus on Leader", "camera.leader"),
  "focus-on-incident": focusOn("Focus on Incident", "camera.incident"),
  "focus-on-most-exciting": focusOn("Focus on Most Exciting", "camera.mostExciting"),
};

/**
 * What a slot does in `mode`: its own pick, or for Mode default the mode's
 * (#801), the way back to the driver's car where a turn moves the camera away
 * from it, and to playing at 1x elsewhere. `null` for None.
 */
export function resolveDialGesture(
  gesture: ReplayControlDialGesture,
  mode: ReplayControlDialMode,
): ActiveGesture | null {
  if (gesture === "none") return null;

  if (gesture !== "mode-default") return gesture;

  return DIAL_MODES[mode].worksLive ? "jump-to-my-car" : "set-1x-play";
}

/** The gesture a long press of this dial makes, or `null`. */
export const longPressOf = ({ longPressAction, mode }: ReplayControlDialSettings): ActiveGesture | null =>
  resolveDialGesture(longPressAction, mode);

/** Whether the gesture is a jump or a search, which the box shows being worked on (#1437). */
export const gestureIsJump = (gesture: ReplayControlDialGesture): boolean =>
  gesture === "jump-to-live" || gesture === "jump-to-race-start";
