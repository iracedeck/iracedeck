/**
 * What each key mode of Replay Control asks for (#714), declared once: the
 * key, its missing-binding warning, the settings page's status line and the
 * docs all read it. No icons, so the generator of `data/action-comms.json`
 * can import it too.
 */
import type { ModeNeeds } from "@iracedeck/deck-core";
import { bySetting, one } from "@iracedeck/sim-contract";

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
  "next-incident": one("replay.nextIncident"),
  "prev-incident": one("replay.previousIncident"),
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
