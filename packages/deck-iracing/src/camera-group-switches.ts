/**
 * The switches that change where the camera is and keep the car it is on
 * (#714): to a group by name, a step among some of them, and a step through the
 * driving cameras. As with the car picks (`car-picks/car-picks.ts`), each
 * `can…` or `find…` asks at the press whether there is anything to send, and
 * each `send…` runs inside the callback handed to the camera-switch waiter and
 * works its target out again, since it may have waited behind a replay jump.
 */
import { STANDARD_CAMERA_GROUP_OPTIONS } from "@iracedeck/app-constants";
import { getCarNumberRawFromSessionInfo } from "@iracedeck/iracing-sdk";
import type { CarWalkDirection } from "@iracedeck/race-model";
import { matchCameraGroup, resolveCameraGroups, stepCameraGroup } from "@iracedeck/sim-contract";

import type { CarPickReads } from "./car-picks/car-picks.js";
import { getCommands } from "./sdk-singleton.js";
import { sessionCameraGroups } from "./session-cameras.js";

export interface CameraGroupTarget {
  readonly groupNum: number;
  readonly name: string;
}

/** The number each standard group has on most tracks, for a session whose list can't be read. */
const usualNumberOf = (name: string): number | undefined => {
  const usual = STANDARD_CAMERA_GROUP_OPTIONS.map((option) => option.name);
  const match = matchCameraGroup(usual, name);

  return match.kind === "found" ? STANDARD_CAMERA_GROUP_OPTIONS[match.index].value : undefined;
};

/** The car on camera, or `null` with none: the first of the session's cars is not the one on screen (#1771). */
function carOnCamera(reads: CarPickReads): number | null {
  const carIdx = reads.telemetry()?.CamCarIdx;

  return typeof carIdx === "number" && carIdx >= 0 ? carIdx : null;
}

/** Whether there is a car on camera for the switch to keep. */
export function canKeepCar(asked: string, reads: CarPickReads): boolean {
  if (carOnCamera(reads) !== null) return true;

  reads.logger.info("Camera switch skipped: no car on camera");
  reads.logger.debug(`Asked for ${asked}`);

  return false;
}

/** Never another group than the one named: iRacing numbers its groups by the track, so a guess would be some other camera (#958). */
export function findCameraGroup(name: string, reads: CarPickReads): CameraGroupTarget | null {
  const { logger } = reads;
  const groups = sessionCameraGroups(reads.sessionInfo());

  if (groups === null) {
    const groupNum = usualNumberOf(name);

    if (groupNum !== undefined) return { groupNum, name };

    logger.info("Camera switch skipped: the session's camera groups can't be read");
    logger.debug(`"${name}" is no standard group, so its number isn't known`);

    return null;
  }

  const match = matchCameraGroup(groups.names, name);

  if (match.kind === "found") return { groupNum: groups.numbers[match.index], name: groups.names[match.index] };

  logger.info(
    match.kind === "absent"
      ? "Camera switch skipped: this session has no such camera group"
      : "Camera switch skipped: several camera groups of this session have that name",
  );
  logger.debug(`Group "${name}", ${match.kind}`);

  return null;
}

/** Whether any of the names is a group to go to; without a list it is iRacing that steps. */
export function canStepCameraGroup(names: readonly string[], reads: CarPickReads): boolean {
  const { logger } = reads;
  const groups = sessionCameraGroups(reads.sessionInfo());

  if (groups === null) return true;

  const { indexes, ambiguous } = resolveCameraGroups(groups.names, names);

  if (ambiguous.length > 0) {
    logger.info("Camera step leaves out names that several camera groups of this session have");
    logger.debug(`Names: ${ambiguous.join(", ")}`);
  }

  if (indexes.length > 0) return true;

  logger.info("Camera step skipped: this session has none of the chosen camera groups");

  return false;
}

/** Switches to a group, on the car on camera when it goes out. */
function switchGroup({ groupNum, name }: CameraGroupTarget, reads: CarPickReads): boolean {
  const { logger } = reads;
  const carIdx = carOnCamera(reads);
  // By the car's number: `switchPos` takes a race position, so a car index would go to another car.
  const carNumberRaw = carIdx === null ? null : getCarNumberRawFromSessionInfo(reads.sessionInfo(), carIdx);

  if (carNumberRaw === null) {
    logger.info("Camera switch skipped: no car on camera with a number");
    logger.debug(`Group ${name} (${groupNum}), carIdx=${carIdx}`);

    return false;
  }

  const isSent = getCommands().camera.switchNum(carNumberRaw, groupNum, 0);

  logger.info("Camera group switched");
  logger.debug(`Result: ${isSent}, group ${name} (${groupNum})`);

  return isSent;
}

export function sendCameraGroup(name: string, reads: CarPickReads): boolean {
  const target = findCameraGroup(name, reads);

  return target !== null && switchGroup(target, reads);
}

export function sendCameraGroupStep(
  names: readonly string[],
  direction: CarWalkDirection,
  steps: number,
  reads: CarPickReads,
): boolean {
  const groups = sessionCameraGroups(reads.sessionInfo());
  const telemetry = reads.telemetry();
  const carIdx = carOnCamera(reads);

  if (telemetry === null || carIdx === null) return false;

  if (groups === null) {
    return getCommands().camera.cycleCamera(carIdx, telemetry.CamGroupNumber ?? 1, direction === "next" ? 1 : -1);
  }

  let index: number | null = groups.numbers.indexOf(telemetry.CamGroupNumber ?? -1);

  for (let step = 0; step < steps && index !== null; step++) {
    index = stepCameraGroup(groups.names, index, names, direction);
  }

  return index !== null && switchGroup({ groupNum: groups.numbers[index], name: groups.names[index] }, reads);
}

/** The driving cameras are groups too; which of them comes next is iRacing's to say. */
export function sendDrivingCameraStep(direction: CarWalkDirection, steps: number, reads: CarPickReads): boolean {
  const telemetry = reads.telemetry();
  const carIdx = carOnCamera(reads);

  if (telemetry === null || carIdx === null) return false;

  const from = telemetry.CamGroupNumber ?? 1;
  const carNumberRaw = getCarNumberRawFromSessionInfo(reads.sessionInfo(), carIdx);
  const { camera } = getCommands();

  return carNumberRaw === null
    ? camera.cycleDrivingCamera(carIdx, from, direction === "next" ? 1 : -1)
    : camera.switchNum(carNumberRaw, from + (direction === "next" ? steps : -steps), 0);
}
