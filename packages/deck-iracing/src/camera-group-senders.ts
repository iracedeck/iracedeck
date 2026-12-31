/**
 * The commands that change where the camera is and keep the car it is on
 * (#714): a group by name, a step among some of them, and a step through the
 * driving cameras. Each asks at the press whether there is anything to send, so
 * that one with nothing replaces no switch that waits behind a replay jump, and
 * works its target out again when it goes out.
 */
import { STANDARD_CAMERA_GROUP_OPTIONS } from "@iracedeck/app-constants";
import { getCarNumberRawFromSessionInfo } from "@iracedeck/iracing-sdk";
import type { CarWalkDirection } from "@iracedeck/race-model";
import {
  matchCameraGroup,
  resolveCameraGroups,
  type SendOptions,
  type SendOptionsFor,
  type SendOutcome,
  stepCameraGroup,
} from "@iracedeck/sim-contract";

import type { CarPickReads } from "./car-picks/car-picks.js";
import { getCommands } from "./sdk-singleton.js";
import { sessionCameraGroups } from "./session-cameras.js";

type Sent = SendOutcome | Promise<SendOutcome>;

/** Hands a switch that keeps the car to the replay engine's one camera-switch waiter. */
export type RequestAngle = (name: string, options: SendOptions, send: () => boolean) => Sent;

interface Target {
  readonly groupNum: number;
  readonly name: string;
}

/** The number each standard group has on most tracks, for a session whose list can't be read. */
const usualNumberOf = (name: string): number | undefined => {
  const usual = STANDARD_CAMERA_GROUP_OPTIONS.map((option) => option.name);
  const match = matchCameraGroup(usual, name);

  return match.kind === "found" ? STANDARD_CAMERA_GROUP_OPTIONS[match.index].value : undefined;
};

export function createCameraGroupSenders(reads: CarPickReads, requestAngle: RequestAngle) {
  const { logger } = reads;

  /** The car on camera, or `null` with none: the first of the session's cars is not the one on screen (#1771). */
  const carOnCamera = (): number | null => {
    const carIdx = reads.telemetry()?.CamCarIdx;

    return typeof carIdx === "number" && carIdx >= 0 ? carIdx : null;
  };

  const hasCarToKeep = (name: string): boolean => {
    if (carOnCamera() !== null) return true;

    logger.info("Camera switch skipped: no car on camera");
    logger.debug(`Asked for ${name}`);

    return false;
  };

  /** Switches to a group, on the car on camera when it goes out. */
  const switchGroup = ({ groupNum, name }: Target): boolean => {
    const carIdx = carOnCamera();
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
  };

  /** Never another group than the one named: iRacing numbers its groups by the track, so a guess would be some other camera (#958). */
  const findGroup = (name: string): Target | null => {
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
  };

  const switchToGroup = (options: SendOptionsFor<"camera.group">): Sent => {
    const found = findGroup(options.value);

    if (found === null || !hasCarToKeep(found.name)) return "not-sent";

    return requestAngle(`${found.name} camera`, options, () => {
      const target = findGroup(options.value);

      return target !== null && switchGroup(target);
    });
  };

  /** Whether any of the names is a group to go to; without a list it is iRacing that steps. */
  const canStepAmong = (names: readonly string[]): boolean => {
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
  };

  const sendGroupStep = (names: readonly string[], direction: CarWalkDirection, steps: number): boolean => {
    const groups = sessionCameraGroups(reads.sessionInfo());
    const telemetry = reads.telemetry();
    const carIdx = carOnCamera();

    if (telemetry === null || carIdx === null) return false;

    if (groups === null) {
      return getCommands().camera.cycleCamera(carIdx, telemetry.CamGroupNumber ?? 1, direction === "next" ? 1 : -1);
    }

    let index: number | null = groups.numbers.indexOf(telemetry.CamGroupNumber ?? -1);

    for (let step = 0; step < steps && index !== null; step++) {
      index = stepCameraGroup(groups.names, index, names, direction);
    }

    return index !== null && switchGroup({ groupNum: groups.numbers[index], name: groups.names[index] });
  };

  const stepGroup =
    (direction: CarWalkDirection) =>
    (options: SendOptionsFor<"camera.nextGroup">): Sent => {
      const name = `${direction} camera group`;
      const { value: names, steps = 1 } = options;

      return canStepAmong(names) && hasCarToKeep(name)
        ? requestAngle(name, options, () => sendGroupStep(names, direction, steps))
        : "not-sent";
    };

  /** The driving cameras are groups too; which of them comes next is iRacing's to say. */
  const sendDrivingStep = (direction: CarWalkDirection, steps: number): boolean => {
    const telemetry = reads.telemetry();
    const carIdx = carOnCamera();

    if (telemetry === null || carIdx === null) return false;

    const from = telemetry.CamGroupNumber ?? 1;
    const carNumberRaw = getCarNumberRawFromSessionInfo(reads.sessionInfo(), carIdx);
    const { camera } = getCommands();

    return carNumberRaw === null
      ? camera.cycleDrivingCamera(carIdx, from, direction === "next" ? 1 : -1)
      : camera.switchNum(carNumberRaw, from + (direction === "next" ? steps : -steps), 0);
  };

  const stepDrivingCamera =
    (direction: CarWalkDirection) =>
    (options: SendOptions): Sent => {
      const name = `${direction} driving camera`;

      return hasCarToKeep(name)
        ? requestAngle(name, options, () => sendDrivingStep(direction, options.steps ?? 1))
        : "not-sent";
    };

  return {
    "camera.group": switchToGroup,
    "camera.nextGroup": stepGroup("next"),
    "camera.previousGroup": stepGroup("previous"),
    "camera.nextDrivingCamera": stepDrivingCamera("next"),
    "camera.previousDrivingCamera": stepDrivingCamera("previous"),
  };
}
