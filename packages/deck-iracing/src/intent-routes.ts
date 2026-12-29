/**
 * How iRacing carries out each thing a driver can ask for (#714). Plain data
 * and no import that loads the SDK, so the generator of `action-comms.json`
 * reads it too (`@iracedeck/deck-iracing/intent-routes`).
 *
 * A binding's name is a stored setting: never rename one.
 */
import type { SimRouteTable } from "@iracedeck/sim-contract";

import { CAR_CYCLE_BINDING_KEYS } from "./car-cycle-bindings.js";

const binding = (name: string): { readonly method: "binding"; readonly binding: string } => ({
  method: "binding",
  binding: name,
});

const API = { method: "api" } as const;

export const IRACING_ROUTES = {
  "tractionControl.toggle": binding("setupTractionTcToggle"),
  "tractionControl.slot1.increase": binding("setupTractionTcSlot1Increase"),
  "tractionControl.slot1.decrease": binding("setupTractionTcSlot1Decrease"),
  "tractionControl.slot2.increase": binding("setupTractionTcSlot2Increase"),
  "tractionControl.slot2.decrease": binding("setupTractionTcSlot2Decrease"),
  "tractionControl.slot3.increase": binding("setupTractionTcSlot3Increase"),
  "tractionControl.slot3.decrease": binding("setupTractionTcSlot3Decrease"),
  "tractionControl.slot4.increase": binding("setupTractionTcSlot4Increase"),
  "tractionControl.slot4.decrease": binding("setupTractionTcSlot4Decrease"),
  "replay.playPause": API,
  "replay.playBackward": API,
  "replay.stop": API,
  "replay.fastForward": API,
  "replay.rewind": API,
  "replay.slowMotion": API,
  "replay.slowMotionRewind": API,
  "replay.frameForward": API,
  "replay.frameBackward": API,
  "replay.speedUp": API,
  "replay.speedDown": API,
  "replay.setSpeed": API,
  "replay.nextSession": API,
  "replay.previousSession": API,
  "replay.nextLap": API,
  "replay.previousLap": API,
  "replay.nextIncident": API,
  "replay.previousIncident": API,
  "replay.jumpToBeginning": API,
  "replay.jumpToLive": API,
  "replay.jumpToViewedCarsFastestLap": API,
  "replay.jumpToMyFastestLap": API,
  "replay.jumpToRaceStart": API,
  "camera.myCar": API,
  "camera.nextCar": binding(CAR_CYCLE_BINDING_KEYS.next),
  "camera.previousCar": binding(CAR_CYCLE_BINDING_KEYS.previous),
  "camera.nextCarNumber": API,
  "camera.previousCarNumber": API,
  "camera.leader": API,
  "camera.incident": API,
  "camera.mostExciting": API,
  "camera.position": API,
  "camera.carNumber": API,
} satisfies SimRouteTable;
