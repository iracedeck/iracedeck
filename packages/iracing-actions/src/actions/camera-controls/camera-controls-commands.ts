/**
 * What each mode of Camera Controls' keys and dial asks for (#714), declared
 * once: the action, its missing-binding warning, the settings page's status
 * line and the docs all read it. No icons, so the generator of `data/action-comms.json`
 * can import it too.
 */
import type { ModeNeeds } from "@iracedeck/deck-core";
import { all, bySetting, one } from "@iracedeck/sim-contract";

import type { CameraControlsSettings } from "./camera-controls-settings.js";
import type { DialMode, GestureSlot } from "./camera-dial-settings.js";

/**
 * Every mode of a key that talks to the sim. Focus Car, pick from grid opens a
 * profile of the deck, so it is not here.
 */
export const CAMERA_CONTROLS_COMMANDS = {
  "change-camera": one("camera.group"),
  "cycle-camera": bySetting("direction", { next: "camera.nextGroup", previous: "camera.previousGroup" }),
  "cycle-sub-camera": bySetting("direction", { next: "camera.nextSubCamera", previous: "camera.previousSubCamera" }),
  "cycle-car": bySetting("direction", { next: "camera.nextCarNumber", previous: "camera.previousCarNumber" }),
  "cycle-track-order": bySetting("direction", { next: "camera.nextCar", previous: "camera.previousCar" }),
  "cycle-driving": bySetting("direction", {
    next: "camera.nextDrivingCamera",
    previous: "camera.previousDrivingCamera",
  }),
  "focus-your-car": one("camera.myCar"),
  "focus-on-leader": one("camera.leader"),
  "focus-on-incident": one("camera.incident"),
  "focus-on-most-exciting": one("camera.mostExciting"),
  "switch-by-position": one("camera.position"),
  "switch-by-car-number": one("camera.carNumber"),
  // The flags of iRacing's camera tool, which no other sim has.
  "set-camera-state": { method: "api" },
  // Works against iRacing's own director, so it goes on in this sim's own terms (`auto-group.ts`).
  "auto-group": { method: "api" },
} as const satisfies Readonly<Partial<Record<CameraControlsSettings["target"], ModeNeeds>>>;

/**
 * What a turn asks for, clockwise first. Next Car is the car ahead on the
 * track. Where the strip shows a number the clockwise turn lowers it: P4, then
 * P3 (#884, #973).
 */
export const CAMERA_DIAL_TURN_COMMANDS = {
  camera: all("camera.nextGroup", "camera.previousGroup"),
  "sub-camera": all("camera.nextSubCamera", "camera.previousSubCamera"),
  "car-number": all("camera.previousCarNumber", "camera.nextCarNumber"),
  "race-position": all("camera.previousPosition", "camera.nextPosition"),
  "track-order": all("camera.nextCar", "camera.previousCar"),
  driving: all("camera.nextDrivingCamera", "camera.previousDrivingCamera"),
} as const satisfies Readonly<Record<DialMode, ModeNeeds>>;

/** What its button and touch strip ask for. */
export const CAMERA_DIAL_GESTURE_COMMANDS = {
  "focus-my-car": one("camera.myCar"),
  "change-camera": one("camera.nextGroup"),
  "focus-on-leader": one("camera.leader"),
  "focus-on-incident": one("camera.incident"),
  "focus-on-most-exciting": one("camera.mostExciting"),
  "auto-group": { method: "api" },
} as const satisfies Readonly<Record<Exclude<GestureSlot, "none">, ModeNeeds>>;
