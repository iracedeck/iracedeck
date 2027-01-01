/**
 * What each mode of Replay Control's dial turns and reads (#714, #1316, #1317,
 * #801, #1448). One row per `dial.mode`; the view draws from it and the surface
 * asks for its turns.
 */
import { formatPlaybackSpeed } from "@iracedeck/app-constants";
import type { ReplayState, SimState } from "@iracedeck/sim-contract";

import type { DialNeighbours, DialSideMarks } from "../../shared/dial-box.js";
import { REPLAY_DIAL_STEPS } from "./replay-control-commands.js";
import {
  REPLAY_DIAL_MODES,
  type ReplayControlDialMode,
  type ReplayControlDialSettings,
  type SpeedStops,
} from "./replay-control-dial-settings.js";
import { formatLapOfLaps, formatPlayCaption, formatReplayClock, formatReplayTime } from "./replay-dial-text.js";
import { buildLadder, canStep, walkLadder } from "./replay-speed-ladder.js";

type StepMode = keyof typeof REPLAY_DIAL_STEPS;
type StepIntent<Mode extends StepMode> = (typeof REPLAY_DIAL_STEPS)[Mode]["clockwise" | "counterClockwise"];

/** An intent of the dial's that steps the replay. */
export type ReplayStep = Extract<StepIntent<StepMode>, `replay.${string}`>;
/** An intent of the dial's that steps the camera from car to car. */
export type CameraStep = Extract<StepIntent<StepMode>, `camera.${string}`>;

/** What a turn asks the sim for. */
export type TurnRequest =
  | { readonly intent: "replay.setSpeed"; readonly value: number }
  | { readonly intent: ReplayStep; readonly steps: number }
  | { readonly intent: CameraStep; readonly steps: number };

/** What the box shows while the dial can do something. */
export interface DialReadout {
  readonly value: string;
  readonly caption: string;
  /** Whether the caption's line is kept while it says nothing, so that the value stays where it is. */
  readonly keepsCaptionLine: boolean;
  /** Which way a turn would do something. */
  readonly sides: DialSideMarks;
  /** What a turn either way leads to. */
  readonly neighbours: DialNeighbours | null;
}

export interface ReplayDialMode {
  /** Drawn on the box, clear of its side marks. */
  readonly label: string;
  /** The turn's name in the host's own hints. */
  readonly rotateDescription: string;
  /** Whether it moves the camera alone, which works live as well as in a replay (#1806). */
  readonly worksLive: boolean;
  /** Whether a turn is a jump or a search, which the box shows being worked on (#1437). */
  readonly turnIsJump: boolean;
  /** Whether its caption, no more than the play state, makes way for the busy mark. */
  readonly captionMakesWay: boolean;
  /** What a turn asks for, or `null` when it leads nowhere. `ticks` is not 0. */
  turn(ticks: number, ird: SimState, dial: ReplayControlDialSettings): TurnRequest | null;
  read(ird: SimState, dial: ReplayControlDialSettings): DialReadout;
}

const BOTH_WAYS: DialSideMarks = { left: true, right: true };

/** Built ladders, by the settings object each was made from: the box is worked out at every change of the replay. */
const ladders = new WeakMap<SpeedStops, readonly number[]>();

function ladderOf({ speedStops }: ReplayControlDialSettings): readonly number[] {
  let ladder = ladders.get(speedStops);

  if (!ladder) {
    ladder = buildLadder(speedStops);
    ladders.set(speedStops, ladder);
  }

  return ladder;
}

/** The speed the replay plays at; one the sim doesn't tell is as good as none. */
export const speedOf = ({ replay }: SimState): number => replay.speed ?? 0;

/** The speed it would be resumed at. */
export const resumeSpeedOf = ({ replay }: SimState): number => replay.resumeSpeed ?? 1;

/** A turn that takes one step a detent, with no limit and nothing sent for each. */
function steps<Mode extends StepMode>(
  mode: Mode,
): (ticks: number) => { readonly intent: StepIntent<Mode>; readonly steps: number } {
  const { clockwise, counterClockwise } = REPLAY_DIAL_STEPS[mode];

  return (ticks) => ({
    intent: (ticks > 0 ? clockwise : counterClockwise) as StepIntent<Mode>,
    steps: Math.abs(ticks),
  });
}

/** What the search has left while it looks for `target`, `+3` or `-2`; otherwise what `otherwise` says. */
function searchCaption(
  { search }: ReplayState,
  target: "lap" | "session" | "incident",
  otherwise: () => string,
): string {
  if (search?.for !== target || search.stepsLeft === 0) return otherwise();

  return search.stepsLeft > 0 ? `+${search.stepsLeft}` : `${search.stepsLeft}`;
}

const replayStep = { worksLive: false, turnIsJump: true, captionMakesWay: false } as const;
const cameraStep = { worksLive: true, turnIsJump: false, captionMakesWay: false } as const;

const numbered = (carNumber: string | null): string => (carNumber === null ? "" : `#${carNumber}`);

export const DIAL_MODES: Readonly<Record<ReplayControlDialMode, ReplayDialMode>> = {
  speed: {
    label: "SPEED",
    rotateDescription: "Replay speed",
    worksLive: false,
    turnIsJump: false,
    captionMakesWay: true,
    turn: (ticks, ird, dial) => {
      const value = walkLadder(ladderOf(dial), speedOf(ird), ticks);

      return value === null ? null : { intent: "replay.setSpeed", value };
    },
    read: (ird, dial) => {
      const speed = speedOf(ird);
      const ladder = ladderOf(dial);

      return {
        value: formatPlaybackSpeed(speed),
        caption: speed === 0 ? formatPlayCaption(resumeSpeedOf(ird)) : "",
        keepsCaptionLine: false,
        sides: { left: canStep(ladder, speed, -1), right: canStep(ladder, speed, 1) },
        neighbours: null,
      };
    },
  },
  "frame-jog": {
    label: "FRAME",
    rotateDescription: "Next / previous frame",
    worksLive: false,
    turnIsJump: false,
    captionMakesWay: true,
    turn: steps("frame-jog"),
    read: (ird) => ({
      value: formatReplayTime(ird.replay.time),
      caption: formatPlaybackSpeed(speedOf(ird)),
      keepsCaptionLine: false,
      sides: BOTH_WAYS,
      neighbours: null,
    }),
  },
  lap: {
    ...replayStep,
    label: "LAP",
    rotateDescription: "Next / previous lap",
    turn: steps("lap"),
    read: ({ replay }) => ({
      value: formatLapOfLaps(replay.lap, replay.lapsTotal),
      caption: searchCaption(replay, "lap", () => formatReplayClock(replay.time)),
      keepsCaptionLine: true,
      sides: { left: replay.canStep.lap.back, right: replay.canStep.lap.forward },
      neighbours: null,
    }),
  },
  session: {
    ...replayStep,
    label: "SESSION",
    rotateDescription: "Next / previous session",
    turn: steps("session"),
    read: ({ replay }) => ({
      value: (replay.sessionName ?? "").toUpperCase(),
      caption: searchCaption(replay, "session", () => formatLapOfLaps(replay.lap, replay.lapsTotal)),
      keepsCaptionLine: true,
      sides: { left: replay.canStep.session.back, right: replay.canStep.session.forward },
      neighbours: null,
    }),
  },
  incident: {
    ...replayStep,
    label: "INCIDENT",
    rotateDescription: "Next / previous incident",
    turn: steps("incident"),
    read: ({ replay }) => ({
      value: formatReplayClock(replay.time),
      caption: searchCaption(replay, "incident", () => ""),
      keepsCaptionLine: true,
      sides: BOTH_WAYS,
      neighbours: null,
    }),
  },
  "track-order": {
    ...cameraStep,
    label: "TRK ORD",
    rotateDescription: "Cycle Cars by Track Order",
    turn: steps("track-order"),
    read: ({ camera: { carNumber, beside } }) => ({
      value: numbered(carNumber),
      caption: "",
      keepsCaptionLine: true,
      sides: BOTH_WAYS,
      neighbours: beside.onTrack && {
        left: numbered(beside.onTrack.behind),
        right: numbered(beside.onTrack.ahead),
      },
    }),
  },
  // On these two the higher number is on the left, where a turn counter-clockwise leads.
  "car-number": {
    ...cameraStep,
    label: "CAR #",
    rotateDescription: "Cycle Cars by Number",
    turn: steps("car-number"),
    read: ({ camera: { carNumber, beside } }) => ({
      value: numbered(carNumber),
      caption: "",
      keepsCaptionLine: true,
      sides: BOTH_WAYS,
      neighbours: beside.byNumber && {
        left: numbered(beside.byNumber.next),
        right: numbered(beside.byNumber.previous),
      },
    }),
  },
  "race-position": {
    ...cameraStep,
    label: "POS",
    rotateDescription: "Cycle Cars by Position",
    turn: steps("race-position"),
    read: ({ camera: { carNumber, position, beside } }) => ({
      // Of the order a turn steps through, as the neighbours are.
      value: `P${(beside.byPosition ? beside.byPosition.current : position) ?? "--"}`,
      caption: numbered(carNumber),
      keepsCaptionLine: true,
      sides: { left: beside.byPosition !== null, right: beside.byPosition !== null },
      neighbours: beside.byPosition && {
        left: `P${beside.byPosition.next}`,
        right: `P${beside.byPosition.previous}`,
      },
    }),
  },
};

/**
 * @internal Exported for testing
 *
 * Every mode's label, in `REPLAY_DIAL_MODES` order: each must clear the side
 * marks on both canvases (`labelClearsSideMarks`, #801).
 */
export const REPLAY_DIAL_MODE_LABELS: readonly string[] = REPLAY_DIAL_MODES.map((mode) => DIAL_MODES[mode].label);
