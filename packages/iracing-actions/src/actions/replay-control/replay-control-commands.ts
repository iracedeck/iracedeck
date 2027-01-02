/**
 * What each mode of Replay Control's keys and dial asks for (#714), declared
 * once: the action, its missing-binding warning, the settings page's status
 * line and the docs all read it. No icons, so the generator of `data/action-comms.json`
 * can import it too.
 */
import type { ModeNeeds } from "@iracedeck/deck-core";
import { all, bySetting, type ModeCommands, one, type SimIntent, type SteppedIntent } from "@iracedeck/sim-contract";

import type {
  IncidentTarget,
  ReplayControlDialGesture,
  ReplayControlDialMode,
} from "./replay-control-dial-settings.js";

/**
 * Every mode that talks to the sim. Focus Select Car opens a profile of the
 * deck, so it is not here, as it is not on Camera Controls.
 */
export const REPLAY_CONTROL_COMMANDS = {
  "play-pause": one("replay.playPause"),
  "play-backward": one("replay.playBackward"),
  stop: one("replay.stop"),
  "fast-forward": one("replay.fastForward"),
  rewind: one("replay.rewind"),
  "slow-motion": one("replay.slowMotion"),
  "slow-motion-rewind": one("replay.slowMotionRewind"),
  "frame-forward": one("replay.frameForward"),
  "frame-backward": one("replay.frameBackward"),
  "speed-increase": one("replay.speedUp"),
  "speed-decrease": one("replay.speedDown"),
  "set-speed": one("replay.setSpeed"),
  // It asks for nothing and shows the speed the sim reports.
  "speed-display": { method: "api" },
  "next-session": one("replay.nextSession"),
  "prev-session": one("replay.previousSession"),
  "next-lap": one("replay.nextLap"),
  "prev-lap": one("replay.previousLap"),
  "next-incident": bySetting("incidentTarget", {
    "all-cars": "replay.nextIncident",
    "viewed-car": "replay.viewedCar.incident.next",
    "always-my-car": "replay.myCar.incident.next",
  } satisfies Record<IncidentTarget, SimIntent>),
  "prev-incident": bySetting("incidentTarget", {
    "all-cars": "replay.previousIncident",
    "viewed-car": "replay.viewedCar.incident.previous",
    "always-my-car": "replay.myCar.incident.previous",
  } satisfies Record<IncidentTarget, SimIntent>),
  "jump-to-beginning": one("replay.jumpToBeginning"),
  "jump-to-live": one("replay.jumpToLive"),
  "jump-to-my-car": one("camera.myCar"),
  "jump-to-fastest-lap": bySetting("fastestLapTarget", {
    "viewed-car": "replay.jumpToViewedCarsFastestLap",
    "always-my-car": "replay.jumpToMyFastestLap",
  }),
  "jump-to-race-start": one("replay.jumpToRaceStart"),
  "next-car-number": one("camera.nextCarNumber"),
  "prev-car-number": one("camera.previousCarNumber"),
  "focus-on-leader": one("camera.leader"),
  "focus-on-incident": one("camera.incident"),
  "focus-on-most-exciting": one("camera.mostExciting"),
  "switch-by-position": one("camera.position"),
  "switch-by-car-number": one("camera.carNumber"),
  "next-car": one("camera.nextCar"),
  "prev-car": one("camera.previousCar"),
} satisfies Readonly<Record<string, ModeNeeds>>;

/** The two ways a turn steps. */
export interface TurnSteps<Intent extends SteppedIntent = SteppedIntent> {
  readonly clockwise: Intent;
  readonly counterClockwise: Intent;
}

/** The steps of the dial's Incident mode, by whose incidents they go through (#1641). */
export const REPLAY_DIAL_INCIDENT_STEPS = {
  "all-cars": { clockwise: "replay.nextIncident", counterClockwise: "replay.previousIncident" },
  "viewed-car": { clockwise: "replay.viewedCar.incident.next", counterClockwise: "replay.viewedCar.incident.previous" },
  "always-my-car": { clockwise: "replay.myCar.incident.next", counterClockwise: "replay.myCar.incident.previous" },
} as const satisfies Readonly<Record<IncidentTarget, TurnSteps>>;

/** Every other mode of the dial whose turn takes steps of its own; the rest walk the ladder of speeds. */
export const REPLAY_DIAL_STEPS = {
  "frame-jog": { clockwise: "replay.frameForward", counterClockwise: "replay.frameBackward" },
  lap: { clockwise: "replay.nextLap", counterClockwise: "replay.previousLap" },
  session: { clockwise: "replay.nextSession", counterClockwise: "replay.previousSession" },
  // Next Car is the car ahead on the track.
  "track-order": { clockwise: "camera.nextCar", counterClockwise: "camera.previousCar" },
  // Clockwise the number gets lower, as on every dial that shows one: P4, then P3.
  "car-number": { clockwise: "camera.previousCarNumber", counterClockwise: "camera.nextCarNumber" },
  "race-position": { clockwise: "camera.previousPosition", counterClockwise: "camera.nextPosition" },
} as const satisfies Readonly<Record<string, TurnSteps>>;

const eitherWay = ({ clockwise, counterClockwise }: TurnSteps): ModeCommands => all(clockwise, counterClockwise);

/** Those of every target: a sim sends them all one way. */
const INCIDENT_TURNS: ModeCommands = all(
  ...Object.values(REPLAY_DIAL_INCIDENT_STEPS).flatMap(({ clockwise, counterClockwise }) => [
    clockwise,
    counterClockwise,
  ]),
);

/** What the dial's turns ask for. */
export const REPLAY_DIAL_TURN_COMMANDS = {
  speed: one("replay.setSpeed"),
  "frame-jog": eitherWay(REPLAY_DIAL_STEPS["frame-jog"]),
  lap: eitherWay(REPLAY_DIAL_STEPS.lap),
  session: eitherWay(REPLAY_DIAL_STEPS.session),
  incident: INCIDENT_TURNS,
  "track-order": eitherWay(REPLAY_DIAL_STEPS["track-order"]),
  "car-number": eitherWay(REPLAY_DIAL_STEPS["car-number"]),
  "race-position": eitherWay(REPLAY_DIAL_STEPS["race-position"]),
} satisfies Readonly<Record<ReplayControlDialMode, ModeCommands>>;

/** What its button and touch strip ask for. */
export const REPLAY_DIAL_GESTURE_COMMANDS = {
  "play-pause": all("replay.stop", "replay.setSpeed"),
  "set-1x-play": one("replay.setSpeed"),
  reverse: one("replay.reverse"),
  "jump-to-live": one("replay.jumpToLive"),
  "jump-to-race-start": one("replay.jumpToRaceStart"),
  "jump-to-my-car": one("camera.myCar"),
  "focus-on-leader": one("camera.leader"),
  "focus-on-incident": one("camera.incident"),
  "focus-on-most-exciting": one("camera.mostExciting"),
  // One of the two, by the mode.
  "mode-default": all("camera.myCar", "replay.setSpeed"),
} satisfies Readonly<Record<Exclude<ReplayControlDialGesture, "none">, ModeCommands>>;
