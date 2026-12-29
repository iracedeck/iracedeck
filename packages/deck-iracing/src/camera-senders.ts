/**
 * The camera commands of iRacing's table (#714): each asks at the press
 * whether there is anything to send, then goes through the replay engine's one
 * camera-switch waiter (#1467), which holds it while a replay jump is under
 * way. A press with nothing to send never reaches the waiter, so it replaces
 * no switch that waits there. The picks themselves are `car-picks/`.
 */
import type { BindingGuard } from "@iracedeck/deck-core";
import type { ILogger } from "@iracedeck/logger";
import type { CarWalkDirection } from "@iracedeck/race-model";
import { requestCameraSwitch } from "@iracedeck/replay-engine";
import type { SendOptions, SendOptionsFor, SendOutcome } from "@iracedeck/sim-contract";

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
  sendCarNumberStep,
  sendFocusOn,
  sendMyCar,
  sendSwitchByCarNumber,
  sendSwitchByPosition,
} from "./car-picks/car-picks.js";
import { reportFailedPress } from "./command-progress.js";
import { getController } from "./sdk-singleton.js";

type Sent = SendOutcome | Promise<SendOutcome>;
type Sender = (options: SendOptions) => Sent;

export function createCameraSenders(logger: ILogger) {
  /** Read when a send goes out, never the last tick delivered, since a switch can wait behind a jump. */
  const reads: CarPickReads = {
    logger,
    telemetry: () => getController().getCurrentTelemetry(),
    sessionInfo: () => getController().getSessionInfo(),
  };

  /**
   * Asks for one switch. On a quiet replay `send` runs before this returns.
   * Behind a jump it is the one switch that waits for the whole plugin, and is
   * dropped if by then it is no longer wanted or the sim has gone. A replay
   * left meanwhile does not drop it: iRacing takes a camera switch live too.
   */
  const requestSwitch = (
    name: string,
    { origin: { contextId }, isStillWanted = () => true }: SendOptions,
    send: () => boolean | Promise<SendOutcome>,
  ): Sent => {
    let outcome: Sent = "waiting";
    let hasAnswered = false;

    // The waiter logs a send that fails and never rejects for one.
    void requestCameraSwitch(send, {
      origin: contextId,
      by: name,
      label: "Camera",
      name,
      asked: `${name} asked for`,
      surface: "the key",
      stillValid: () => isStillWanted() && reads.telemetry() !== null,
      onSent: (sending) => {
        const sent = sending.then(
          (result) => (result === false || result === "not-sent" ? "not-sent" : "sent"),
          () => "not-sent" as const,
        );

        outcome = sent;

        // The answer was `waiting`, so this is the only way left to say it came to nothing.
        if (hasAnswered) void sent.then((came) => came === "not-sent" && reportFailedPress(contextId));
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
      canStepCarNumber(reads)
        ? requestSwitch(`${direction} car number`, options, () => sendCarNumberStep(direction, reads))
        : "not-sent";

  /**
   * iRacing's own Next / Previous Car key, which waits as every switch does.
   * Only a tap that goes out ends the director focus the SDK keeps (#1656), so
   * a binding cleared while it waited notes nothing; the note comes before the
   * tap, so a tap that throws still counts as the driver's pick.
   */
  const tapCarKey =
    (direction: CarWalkDirection): BindingGuard =>
    (options, { isBound, press }) =>
      requestSwitch(`${direction} car`, options, async () => {
        if (!isBound()) return "not-sent";

        noteCameraKeyTap(CAR_CYCLE_BINDING_KEYS[direction]);

        return press();
      });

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

  return {
    senders: {
      "camera.myCar": switchToMyCar,
      "camera.nextCarNumber": stepCarNumber("next"),
      "camera.previousCarNumber": stepCarNumber("previous"),
      "camera.leader": focusOn("focus-on-leader"),
      "camera.incident": focusOn("focus-on-incident"),
      "camera.mostExciting": focusOn("focus-on-most-exciting"),
      "camera.position": switchToPosition,
      "camera.carNumber": switchToCarNumber,
    },
    guards: {
      "camera.nextCar": tapCarKey("next"),
      "camera.previousCar": tapCarKey("previous"),
    },
  };
}
