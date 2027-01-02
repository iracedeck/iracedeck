/**
 * The camera commands of iRacing's table (#714): each asks at the press
 * whether there is anything to send, then goes through the replay engine's one
 * camera-switch waiter (#1467), which holds it while a replay jump is under
 * way. A press with nothing to send never reaches the waiter, so it replaces
 * no switch that waits there. The picks themselves are `car-picks/`, the
 * switches that keep the car `camera-group-switches.ts`.
 */
import { type BindingGuard, getBindingDispatcher } from "@iracedeck/deck-core";
import type { ILogger } from "@iracedeck/logger";
import type { CarWalkDirection } from "@iracedeck/race-model";
import { createReplayMomentReader, isMidSeek, isMoving, requestCameraSwitch } from "@iracedeck/replay-engine";
import type { CommandOrigin, SendOptions, SendOptionsFor, SendOutcome } from "@iracedeck/sim-contract";

import {
  canKeepCar,
  canStepCameraGroup,
  findCameraGroup,
  sendCameraGroup,
  sendCameraGroupStep,
  sendDrivingCameraStep,
} from "./camera-group-switches.js";
import { CAR_CYCLE_BINDING_KEYS } from "./car-cycle-bindings.js";
import { noteCameraKeyTap } from "./car-picks/car-cycle-focus.js";
import {
  canAskFocusOn,
  canAskMyCar,
  canStepCarNumber,
  canSwitchByPosition,
  type CarPickReads,
  FOCUS_ON_SWITCH_NAMES,
  type FocusOnTarget,
  resolveSwitchCarNumberRaw,
  sendCarNumber,
  sendCarNumberStep,
  sendFocusOn,
  sendMyCar,
  sendSwitchByCarNumber,
  sendSwitchByPosition,
} from "./car-picks/car-picks.js";
import { type RaceOrderReading, type RaceOrderTarget, raceOrderTarget } from "./car-picks/race-order-step.js";
import { cancelTrackOrderSteps, stepTrackOrder } from "./car-picks/track-order-steps.js";
import { reportFailedPress } from "./command-progress.js";
import { getController } from "./sdk-singleton.js";

type Sent = SendOutcome | Promise<SendOutcome>;
type Sender = (options: SendOptions) => Sent;

/** What the camera's commands need of the sim beside the SDK. */
export interface CameraSenderReads {
  /** The race order the plugin ranks, by car index, or `null` with none. */
  readonly racePositions: () => readonly number[] | null;
}

/** Whether it is a dial being turned: one camera step per detent, which may be many at once. */
const isTurn = ({ isDial, isRepeat }: CommandOrigin): boolean => isDial === true && isRepeat === true;

export function createCameraSenders(logger: ILogger, { racePositions }: CameraSenderReads) {
  /** Read when a send goes out, never the last tick delivered, since a switch can wait behind a jump. */
  const reads: CarPickReads = {
    logger,
    telemetry: () => getController().getCurrentTelemetry(),
    sessionInfo: () => getController().getSessionInfo(),
  };
  const moment = createReplayMomentReader();
  const raceOrder = (): RaceOrderReading => ({ moment: moment(), racePositions: racePositions() });

  /**
   * Asks for one switch. On a quiet replay `send` runs before this returns.
   * Behind a jump it is the one switch that waits for the whole plugin, and is
   * dropped if by then it is no longer wanted or the sim has gone. A replay
   * left meanwhile does not drop it: iRacing takes a camera switch live too.
   * A dial's carries no token of who asked, so its box shows nothing of a wait.
   * One that keeps the car leaves a search through the laps alone.
   */
  const requestSwitch = (
    name: string,
    { origin: { contextId, isDial = false }, isStillWanted = () => true }: SendOptions,
    send: () => boolean | Promise<SendOutcome>,
    { keepsCar = false }: { readonly keepsCar?: boolean } = {},
  ): Sent => {
    let outcome: Sent = "waiting";
    let hasAnswered = false;

    // The waiter logs a send that fails and never rejects for one.
    void requestCameraSwitch(send, {
      ...(!isDial && { origin: contextId }),
      by: name,
      interruptsWalks: !keepsCar,
      label: "Camera",
      name,
      asked: `${name} asked for`,
      surface: isDial ? "the dial" : "the key",
      stillValid: () => isStillWanted() && reads.telemetry() !== null,
      onSent: (sending) => {
        const sent = sending.then(
          (result) => (result === false || result === "not-sent" ? "not-sent" : "sent"),
          () => "not-sent" as const,
        );

        outcome = sent;

        // The answer was `waiting`, so this is the only way left to say it came to nothing.
        if (hasAnswered && !isDial) void sent.then((came) => came === "not-sent" && reportFailedPress(contextId));
      },
      logger,
    });

    hasAnswered = true;

    return outcome;
  };

  const focusOn =
    (target: FocusOnTarget): Sender =>
    (options) =>
      canAskFocusOn(reads)
        ? requestSwitch(FOCUS_ON_SWITCH_NAMES[target], options, () => sendFocusOn(target, reads))
        : "not-sent";

  // The car beside the one on camera when the switch goes out, not at the
  // press: behind a jump the camera may be on another car by then.
  const stepCarNumber =
    (direction: CarWalkDirection): Sender =>
    (options) =>
      canStepCarNumber(reads, options.steps)
        ? requestSwitch(`${direction} car number`, options, () => sendCarNumberStep(direction, reads, options.steps))
        : "not-sent";

  /** The car so many places on in the race order, worked out as the step by number is. */
  const stepPosition =
    (direction: CarWalkDirection): Sender =>
    (options) => {
      const target = (): RaceOrderTarget | null => {
        const found = raceOrderTarget(raceOrder(), direction, options.steps ?? 1);

        if (found === null) logger.debug(`No car to go to by position: ${direction}, steps=${options.steps ?? 1}`);

        return found;
      };
      const now = moment();

      // Where the replay is moving, only its landing says what the order is there.
      if (!isMidSeek(now) && !isMoving(now) && target() === null) return "not-sent";

      return requestSwitch(`${direction} position`, options, () => {
        const found = target();

        if (found === null) return false;

        logger.debug(`To P${found.position}`);

        return sendCarNumber(found.carNumberRaw);
      });
    };

  /**
   * A dial turned through the cars on the track: a tap of iRacing's key per
   * detent, added to those of the turns before it (`track-order-steps.ts`).
   * One whose key is unset still takes back steps owed the other way.
   */
  const turnTrackOrder = (
    direction: CarWalkDirection,
    { steps = 1, isStillWanted = () => true }: SendOptions,
    isBound: boolean,
  ): SendOutcome => {
    const signedSteps = direction === "next" ? steps : -steps;

    if (!isBound) {
      cancelTrackOrderSteps(signedSteps);
      logger.warn("Track order: binding not configured, nothing sent");
      logger.debug(`Track order: binding=${CAR_CYCLE_BINDING_KEYS[direction]}`);

      return "not-sent";
    }

    // The steps log what fails and never reject for it, and may wait for as long as a jump takes.
    void stepTrackOrder(
      {
        by: "track order",
        label: "Track order",
        logger,
        tapCarStep: async (towards, isStepWanted) => {
          const key = CAR_CYCLE_BINDING_KEYS[towards];

          // It may be the other way's than the turn's that asked, or cleared since.
          if (!getBindingDispatcher().isConfigured(key)) return false;

          noteCameraKeyTap(key);

          return getBindingDispatcher().tap(key, isStepWanted);
        },
        stillValid: () => isStillWanted() && reads.telemetry() !== null,
      },
      signedSteps,
      `steps=${signedSteps}`,
    );

    return "waiting";
  };

  /**
   * iRacing's own Next / Previous Car key, which waits as every switch does.
   * The director focus the SDK keeps (#1656) ends as the tap is handed to the
   * binding's queue, not at the press: a switch the waiter drops, or a binding
   * cleared while it waited, notes nothing. The note comes before the tap, so
   * one that then fails, or is no longer wanted when its turn in that queue
   * comes, has ended the focus all the same: the cheaper mistake
   * (`CameraCommand`).
   */
  const tapCarKey =
    (direction: CarWalkDirection): BindingGuard =>
    (options, { isBound, press }) => {
      if (isTurn(options.origin)) return turnTrackOrder(direction, options, isBound());

      // Nothing to wait for: the press says that it is unset.
      if (!isBound()) return press();

      return requestSwitch(`${direction} car`, options, async () => {
        if (!isBound()) return "not-sent";

        noteCameraKeyTap(CAR_CYCLE_BINDING_KEYS[direction]);

        return press();
      });
    };

  /** iRacing's own Next / Previous Sub Camera key: its commands switch a group, never a camera within one (#852). */
  const tapSubCameraKey =
    (direction: CarWalkDirection): BindingGuard =>
    (options, { isBound, press }) =>
      isBound() ? requestSwitch(`${direction} sub-camera`, options, press, { keepsCar: true }) : press();

  const switchToPosition = (options: SendOptionsFor<"camera.position">): Sent => {
    const { value: position } = options;

    if (!canAskFocusOn(reads) || !canSwitchByPosition(position, reads)) return "not-sent";

    return requestSwitch(`position ${position}`, options, () => sendSwitchByPosition(position, reads));
  };

  // The car is resolved through the roster at the press: one that resolves to
  // nothing has nothing to send.
  const switchToCarNumber = (options: SendOptionsFor<"camera.carNumber">): Sent => {
    const { value: carNumber } = options;

    if (!canAskFocusOn(reads)) return "not-sent";

    const carNumberRaw = resolveSwitchCarNumberRaw(reads.sessionInfo(), carNumber);

    if (carNumberRaw === null) {
      logger.info("Switch by car number skipped: car number not found in session info");
      logger.debug(`carNumber: ${carNumber}`);

      return "not-sent";
    }

    return requestSwitch(`car #${carNumber}`, options, () => sendSwitchByCarNumber(carNumberRaw, carNumber, reads));
  };

  const switchToMyCar: Sender = (options) =>
    canAskMyCar(reads) ? requestSwitch("my car", options, () => sendMyCar(reads)) : "not-sent";

  const switchToGroup = (options: SendOptionsFor<"camera.group">): Sent => {
    const { value: asked } = options;
    const found = findCameraGroup(asked, reads);

    return found !== null && canKeepCar(found.name, reads)
      ? requestSwitch(`${found.name} camera`, options, () => sendCameraGroup(asked, reads), { keepsCar: true })
      : "not-sent";
  };

  const stepGroup =
    (direction: CarWalkDirection) =>
    (options: SendOptionsFor<"camera.nextGroup">): Sent => {
      const name = `${direction} camera group`;
      const { value: names, steps = 1 } = options;

      return canStepCameraGroup(names, reads) && canKeepCar(name, reads)
        ? requestSwitch(name, options, () => sendCameraGroupStep(names, direction, steps, reads), { keepsCar: true })
        : "not-sent";
    };

  const stepDrivingCamera =
    (direction: CarWalkDirection): Sender =>
    (options) => {
      const name = `${direction} driving camera`;
      const { steps = 1 } = options;

      return canKeepCar(name, reads)
        ? requestSwitch(name, options, () => sendDrivingCameraStep(direction, steps, reads), { keepsCar: true })
        : "not-sent";
    };

  return {
    senders: {
      "camera.myCar": switchToMyCar,
      "camera.nextCarNumber": stepCarNumber("next"),
      "camera.previousCarNumber": stepCarNumber("previous"),
      "camera.nextPosition": stepPosition("next"),
      "camera.previousPosition": stepPosition("previous"),
      "camera.leader": focusOn("focus-on-leader"),
      "camera.incident": focusOn("focus-on-incident"),
      "camera.mostExciting": focusOn("focus-on-most-exciting"),
      "camera.position": switchToPosition,
      "camera.carNumber": switchToCarNumber,
      "camera.group": switchToGroup,
      "camera.nextGroup": stepGroup("next"),
      "camera.previousGroup": stepGroup("previous"),
      "camera.nextDrivingCamera": stepDrivingCamera("next"),
      "camera.previousDrivingCamera": stepDrivingCamera("previous"),
    },
    guards: {
      "camera.nextCar": tapCarKey("next"),
      "camera.previousCar": tapCarKey("previous"),
      "camera.nextSubCamera": tapSubCameraKey("next"),
      "camera.previousSubCamera": tapSubCameraKey("previous"),
    },
  };
}
