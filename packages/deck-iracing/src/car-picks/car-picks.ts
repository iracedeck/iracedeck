/**
 * Every car pick, one implementation each (#1806, spec decision 2): which car
 * the camera watches, chosen by Camera Controls' and Replay Control's keys and
 * dials alike. Two picks used to exist twice with different send paths — Focus
 * Your Car / Jump to My Car, and Cycle by Car # / Car # Next-Previous — and
 * each pair is one function here, with one player-car source and one argument
 * form, so the two actions cannot drift apart again.
 *
 * Every function here that sends is a **named send**: the calling action
 * invokes it lexically inside the callback it hands its own camera-switch
 * requester (`requestCameraSwitch`, through the action's wrapper), so each
 * action keeps its waiter label and `stillValid`. None takes a requester and
 * calls it: `replay-engine`'s `camera-switch-waiter.single-policy.test.ts`
 * holds a send to running only inside a waiter callback, or inside a named
 * function every use of which is. Each send reads the telemetry and session
 * info it needs when it goes out, through the caller's {@link CarPickReads},
 * since a switch can wait behind a replay jump.
 *
 * The argument forms (group and camera numbers after the car):
 * - **a car by number, the step and my car**: `switchNum(raw, 0, 0)` — `0, 0`
 *   is "keep the current group and camera" (`CameraCommand`), so the send
 *   needs no telemetry at all;
 * - **the focus one-shots and Switch by Position / Car Number**: the group and
 *   camera on screen when the send goes out, `1` for a number telemetry lacks;
 *   with no telemetry at all when it goes out, nothing is sent.
 *
 * While Auto Group is on, a send that names a car takes the next
 * camera group along instead ({@link carPickGroup}, #1989).
 */
import {
  getAllCarNumbers,
  getCarNumberFromSessionInfo,
  getCarNumberRawByCarNumber,
  getCarNumberRawFromSessionInfo,
  isReplayOnlySession,
  REPLAY_LIVE_EDGE_MAX_FRAMES,
  type TelemetryData,
} from "@iracedeck/iracing-sdk";
import type { ILogger } from "@iracedeck/logger";
import { type CarWalkDirection, walkCars } from "@iracedeck/race-model";
import { NO_CAR_IDX } from "@iracedeck/replay-engine";

import { getCommands } from "../sdk-singleton.js";
import { carPickGroup } from "./car-pick-group.js";

/**
 * The highest race position Switch by Position sends (#1840). iRacing's camera
 * broadcast carries the position in a 16-bit word: `irsdk_broadcastMsg` packs
 * it as the high word of `MAKELONG(msg, var1)`, so a larger number arrives as
 * another one — P65537 as P1, and anything from P32768 up as a negative
 * number, where iRacing's director focus modes live (`FocusAtLeader` is -2).
 * The press refuses a position above this ({@link canSwitchByPosition}); the
 * settings schema (`PositionField`) has no maximum, since a stored value read
 * as P1 would be a stored choice silently rewritten.
 */
export const MAX_SWITCH_POSITION = 32_767;

/** What a car pick reads, at the moment its send goes out: the calling action's logger and SDK reads. */
export interface CarPickReads {
  readonly logger: ILogger;
  telemetry(): TelemetryData | null;
  sessionInfo(): unknown;
}

/** A car a pick resolved: the raw number the camera broadcast takes, and the display number. */
export interface CarPickTarget {
  readonly carNumberRaw: number;
  readonly carNumber: string;
}

/** The player's car: its raw number, and its display number where the roster spells one. */
export interface MyCarTarget {
  readonly carNumberRaw: number;
  readonly carNumber: string | null;
}

/** Why a pick has no car: logged, and nothing is sent. */
export interface CarPickMiss {
  readonly miss: string;
}

/** iRacing's director one-shots: the camera to a car iRacing chooses. */
export const FOCUS_ON_TARGETS = ["focus-on-leader", "focus-on-incident", "focus-on-most-exciting"] as const;

export type FocusOnTarget = (typeof FOCUS_ON_TARGETS)[number];

/** What a focus one-shot's switch is called in the waiter's log. */
export const FOCUS_ON_SWITCH_NAMES: Readonly<Record<FocusOnTarget, string>> = {
  "focus-on-leader": "leader",
  "focus-on-incident": "incident",
  "focus-on-most-exciting": "most exciting car",
};

export function isFocusOnTarget(value: string): value is FocusOnTarget {
  return (FOCUS_ON_TARGETS as readonly string[]).includes(value);
}

/** The group and camera on screen, the angle a one-shot or a Switch by keeps; `1` for what telemetry lacks. */
function angleOf(telemetry: TelemetryData | null): { groupNum: number; cameraNum: number } {
  return { groupNum: telemetry?.CamGroupNumber ?? 1, cameraNum: telemetry?.CamCameraNumber ?? 1 };
}

/**
 * Whether a focus one-shot may be asked for at the press: iRacing's director
 * focus is sent with the angle on screen, so without telemetry there is
 * nothing to send. Logs the refusal.
 */
export function canAskFocusOn(reads: CarPickReads): boolean {
  if (reads.telemetry()) return true;

  reads.logger.warn("No telemetry available for camera focus");

  return false;
}

/**
 * A focus one-shot's switch (Focus on Leader, Incident or Most Exciting):
 * iRacing's director picks the car, at the angle on screen when it goes out.
 * Without telemetry it warns and sends nothing. Like every send here, it
 * returns what the SDK returned, `false` when nothing was sent.
 */
export function sendFocusOn(target: FocusOnTarget, reads: CarPickReads): boolean {
  const telemetry = reads.telemetry();

  if (!telemetry) {
    reads.logger.warn("No telemetry available for camera focus");

    return false;
  }

  const { groupNum, cameraNum } = angleOf(telemetry);
  const camera = getCommands().camera;

  switch (target) {
    case "focus-on-leader": {
      const success = camera.focusOnLeader(groupNum, cameraNum);
      reads.logger.info("Focus on leader executed");
      reads.logger.debug(`Result: ${success}`);

      return success;
    }
    case "focus-on-incident": {
      const success = camera.focusOnIncident(groupNum, cameraNum);
      reads.logger.info("Focus on incident executed");
      reads.logger.debug(`Result: ${success}`);

      return success;
    }
    case "focus-on-most-exciting": {
      const success = camera.focusOnMostExciting(groupNum, cameraNum);
      reads.logger.info("Focus on most exciting executed");
      reads.logger.debug(`Result: ${success}`);

      return success;
    }
  }
}

/**
 * The player's car (Focus Your Car, Jump to My Car, and the hold preview of
 * each): `DriverInfo.DriverCarIdx` from the session info, which a spectator's
 * or a replay's session states as well as a driver's, so no telemetry is
 * needed. A missing or negative index, or a car the roster gives no raw
 * number, is a miss.
 */
export function resolveMyCar(sessionInfo: unknown): MyCarTarget | CarPickMiss {
  const driverInfo = (sessionInfo as { DriverInfo?: { DriverCarIdx?: unknown } } | null | undefined)?.DriverInfo;
  const driverCarIdx = driverInfo?.DriverCarIdx;

  if (typeof driverCarIdx !== "number" || driverCarIdx < 0) {
    return { miss: "No player's car in the session info" };
  }

  const carNumberRaw = getCarNumberRawFromSessionInfo(sessionInfo, driverCarIdx);

  if (carNumberRaw === null) return { miss: "Could not find the car number of the player's car" };

  return { carNumberRaw, carNumber: getCarNumberFromSessionInfo(sessionInfo, driverCarIdx) };
}

/**
 * Whether Focus Your Car or Jump to My Car may be asked for at the press or
 * gesture: with no player's car ({@link resolveMyCar}'s miss) there is
 * nothing to send, so nothing is asked of the camera-switch waiter, and a
 * press that would send nothing never replaces the one switch waiting behind
 * a replay jump nor interrupts a walk. Logs the refusal. The send still
 * resolves the car again when it goes out ({@link sendMyCar}).
 */
export function canAskMyCar(reads: CarPickReads): boolean {
  const myCar = resolveMyCar(reads.sessionInfo());

  if (!("miss" in myCar)) return true;

  reads.logger.warn(myCar.miss);

  return false;
}

/**
 * The camera to the player's car, its group and camera kept: Focus Your Car
 * and Jump to My Car, keys and dials. With no player's car it warns and sends
 * nothing.
 */
export function sendMyCar(reads: CarPickReads): boolean {
  const myCar = resolveMyCar(reads.sessionInfo());

  if ("miss" in myCar) {
    reads.logger.warn(myCar.miss);

    return false;
  }

  const success = sendCarNumber(myCar.carNumberRaw);
  reads.logger.info("Focus on my car executed");
  reads.logger.debug(`Result: ${success}, carNumberRaw: ${myCar.carNumberRaw}`);

  return success;
}

/**
 * The camera's car as the car-number step starts from it: `CamCarIdx` when it
 * names a car, else undefined — absent, negative, or iRacing's no-car index —
 * so the step enters the field at an end rather than reading an unknown car
 * as car index 0, a listed competitor in a session with no pace car (#1072).
 */
function stepFromCarIdx(telemetry: TelemetryData): number | undefined {
  const carIdx = telemetry.CamCarIdx;

  return typeof carIdx === "number" && carIdx >= 0 && carIdx !== NO_CAR_IDX ? carIdx : undefined;
}

/**
 * The car beside the camera's car by ascending car number (Cycle by Car #,
 * Car # Next / Previous, keys): every car the session has had, departed ones
 * included (#1281), through the walk the dials share
 * (`walkCars`). Without telemetry the camera's car is unknown,
 * so it is a miss; with a camera on no car it enters the field at an end. A
 * session with no car, or only the camera's, is a miss — there is no fallback
 * to iRacing's own car cycle, which takes a car index for a race position.
 *
 * `steps` is how many cars the step walks: 1 for a key, the detent count for
 * a Car # dial turn (#1840), still one switch; a walk that lands back on the
 * camera's car is a miss too.
 */
export function carNumberStepTarget(
  telemetry: TelemetryData | null,
  sessionInfo: unknown,
  direction: CarWalkDirection,
  steps = 1,
): CarPickTarget | CarPickMiss {
  if (!telemetry) return { miss: "No telemetry available for the car number step" };

  const cars = getAllCarNumbers(sessionInfo, true, true);
  const target = walkCars(stepFromCarIdx(telemetry), cars, direction, steps);

  if (target !== null) return { carNumberRaw: target.carNumberRaw, carNumber: target.carNumber };

  if (cars.length === 0) return { miss: "No cars in the session to step through" };

  return { miss: cars.length === 1 ? "No other car to step to" : `A ${steps}-car step lands back on the camera's car` };
}

/**
 * Whether a car-number step (Cycle by Car #, Car # Next / Previous) may be
 * asked for at the press: with no telemetry, or a session that lists no car
 * to step to from the camera's car, it would send nothing, so nothing is
 * asked of the camera-switch waiter and a press that would send nothing never
 * replaces the one switch waiting behind a replay jump nor interrupts a walk.
 * Warns the refusal. Only whether a step exists is judged here: the car
 * stepped to is still worked out when the switch goes out
 * ({@link sendCarNumberStep}), from the camera's car then. Which way makes no
 * difference: a step that lands back on the camera's car does so either way.
 */
export function canStepCarNumber(reads: CarPickReads, steps = 1): boolean {
  const target = carNumberStepTarget(reads.telemetry(), reads.sessionInfo(), "next", steps);

  if (!("miss" in target)) return true;

  reads.logger.warn(target.miss);

  return false;
}

/**
 * The car-number step's switch, worked out when it goes out: the camera to
 * the car beside the one on camera then, group and camera kept. With no such
 * car it warns and sends nothing.
 */
export function sendCarNumberStep(direction: CarWalkDirection, reads: CarPickReads, steps = 1): boolean {
  const target = carNumberStepTarget(reads.telemetry(), reads.sessionInfo(), direction, steps);

  if ("miss" in target) {
    reads.logger.warn(target.miss);

    return false;
  }

  const success = sendCarNumber(target.carNumberRaw);
  reads.logger.info("Car number step executed");
  reads.logger.debug(`Result: ${success}, direction: ${direction}, carNumberRaw: ${target.carNumberRaw}`);

  return success;
}

/**
 * The camera to a car by its raw number, group and camera kept
 * (`switchNum(raw, 0, 0)`): the dials' Car # and Position modes, the Car
 * Selector's focus press, and the shared form of my car and the step. Returns
 * what the SDK returned.
 */
export function sendCarNumber(carNumberRaw: number): boolean {
  return sendCar(carNumberRaw, { groupNum: 0, cameraNum: 0 }, (groupNum, cameraNum) =>
    getCommands().camera.switchNum(carNumberRaw, groupNum, cameraNum),
  );
}

/**
 * The camera to a replay marker's car (#2023), in the marker's camera group or,
 * with null, as {@link sendCarNumber} does. A send of its own rather than a use
 * of that one: it goes out inside the marker's jump, which the camera-switch
 * waiter waits for, so it is the one send here that doesn't go through the
 * waiter. Only the replay engine may call it.
 */
export function sendMarkerView(carNumberRaw: number, groupNum: number | null): boolean {
  return sendCar(
    carNumberRaw,
    { groupNum: groupNum ?? 0, cameraNum: 0 },
    (group, cameraNum) => getCommands().camera.switchNum(carNumberRaw, group, cameraNum),
    groupNum,
  );
}

/**
 * Sends a pick of a car at `angle`, or at the camera group Auto Group
 * wants with it (#1989, {@link carPickGroup}), so the car and the group change
 * in one cut. Every send here that names a car goes through this. A pick whose
 * car is not known (`null`) takes no group along: Auto Group could not tell the
 * change it makes from any other, and answers it once the car shows. A pick
 * with a group of its own (`ownGroup`) keeps it, and Auto Group is told.
 */
function sendCar(
  carNumberRaw: number | null,
  angle: { groupNum: number; cameraNum: number },
  send: (groupNum: number, cameraNum: number) => boolean,
  ownGroup: number | null = null,
): boolean {
  const auto = carPickGroup(carNumberRaw, ownGroup);
  const success =
    ownGroup !== null || auto === null || auto.groupNum === null
      ? send(angle.groupNum, angle.cameraNum)
      : send(auto.groupNum, 0);

  auto?.sent(success);

  return success;
}

/**
 * The raw number of the car in race position `position` by iRacing's official
 * order (`CarIdxPosition`), the order `switchPos` resolves; null when no car
 * or no roster entry is found. Null too in a live session's replay away from
 * its live edge: `CarIdxPosition` there is the live field's, not the one on
 * screen (#1281), so the car iRacing picks may be another.
 */
function carNumberRawInPosition(position: number, telemetry: TelemetryData, sessionInfo: unknown): number | null {
  const { IsReplayPlaying, ReplayFrameNumEnd } = telemetry;

  if (IsReplayPlaying && !isReplayOnlySession(sessionInfo)) {
    const atLiveEdge =
      typeof ReplayFrameNumEnd === "number" &&
      ReplayFrameNumEnd >= 0 &&
      ReplayFrameNumEnd <= REPLAY_LIVE_EDGE_MAX_FRAMES;

    if (!atLiveEdge) return null;
  }

  // 0 is what every car without a position reads, so it names none.
  const carIdx = position > 0 ? (telemetry.CarIdxPosition?.indexOf(position) ?? -1) : -1;

  return carIdx === -1 ? null : getCarNumberRawFromSessionInfo(sessionInfo, carIdx);
}

/**
 * Whether Switch by Position may be asked for at the press (#1840): a
 * position above {@link MAX_SWITCH_POSITION} would arrive at iRacing as
 * another position or a director focus mode, so nothing is asked of the
 * camera-switch waiter, and the refused press never replaces the one switch
 * waiting behind a replay jump. Warns the refusal.
 */
export function canSwitchByPosition(position: number, reads: CarPickReads): boolean {
  if (position <= MAX_SWITCH_POSITION) return true;

  reads.logger.warn(
    `Switch by position refused: P${position} is above P${MAX_SWITCH_POSITION}, the highest iRacing's camera broadcast carries`,
  );

  return false;
}

/**
 * Switch by Position's switch: iRacing's `switchPos`, its official order, at
 * the angle on screen when it goes out. Without telemetry then (lost while it
 * waited behind a replay jump) it warns and sends nothing, as
 * {@link sendFocusOn} does. A position {@link canSwitchByPosition} refuses is
 * refused here too, so no caller can send one the broadcast would wrap.
 */
export function sendSwitchByPosition(position: number, reads: CarPickReads): boolean {
  if (!canSwitchByPosition(position, reads)) return false;

  const telemetry = reads.telemetry();

  if (!telemetry) {
    reads.logger.warn("No telemetry available for switch by position");

    return false;
  }

  const carNumberRaw = carNumberRawInPosition(position, telemetry, reads.sessionInfo());
  const success = sendCar(carNumberRaw, angleOf(telemetry), (groupNum, cameraNum) =>
    getCommands().camera.switchPos(position, groupNum, cameraNum),
  );
  reads.logger.info("Switch by position executed");
  reads.logger.debug(`Result: ${success}, position: ${position}`);

  return success;
}

/**
 * The number a Switch by Car Number press sends for the parsed `carNumber`
 * setting, or `null` to send nothing (#1353). iRacing's camera broadcast takes
 * `CarNumberRaw`, which the session's roster states for every car, so the
 * roster is asked first. A number without a leading zero that the roster does
 * not list is sent as the integer it is — the raw number of such a car, and
 * what the key sent before — which covers a roster that has not caught up. It
 * is sent only up to four digits, the longest a raw number gets: the broadcast
 * carries it in 16 bits, and a longer one would arrive as some other number.
 * A number with a leading zero that the roster does not list is not sent.
 */
export function resolveSwitchCarNumberRaw(sessionInfo: unknown, carNumber: string): number | null {
  const fromRoster = getCarNumberRawByCarNumber(sessionInfo, carNumber);

  if (fromRoster !== null) return fromRoster;

  return /^(0|[1-9][0-9]{0,3})$/.test(carNumber) ? Number(carNumber) : null;
}

/**
 * Switch by Car Number's switch: the car the press resolved
 * ({@link resolveSwitchCarNumberRaw}), at the angle on screen when it goes out.
 * Without telemetry then it warns and sends nothing, as {@link sendFocusOn}
 * does.
 */
export function sendSwitchByCarNumber(carNumberRaw: number, carNumber: string, reads: CarPickReads): boolean {
  const telemetry = reads.telemetry();

  if (!telemetry) {
    reads.logger.warn("No telemetry available for switch by car number");

    return false;
  }

  const success = sendCar(carNumberRaw, angleOf(telemetry), (groupNum, cameraNum) =>
    getCommands().camera.switchNum(carNumberRaw, groupNum, cameraNum),
  );
  reads.logger.info("Switch by car number executed");
  reads.logger.debug(`Result: ${success}, carNumber: ${carNumber}, carNumberRaw: ${carNumberRaw}`);

  return success;
}
