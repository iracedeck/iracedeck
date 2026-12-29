/**
 * Replay Control dial — the camera gestures (#801, #1806): the gesture slots
 * that move the camera to a car rather than the replay. Jump to My Car puts
 * the player's car on camera, the switch the keypad's Jump to My Car makes;
 * Focus on Leader, Incident and Most Exciting hand the pick to iRacing's
 * director, the one-shots Camera Controls' Focus keys and gestures send
 * (`sendFocusOn`, `deck-iracing/src/car-picks/car-picks.ts`), which moved here with the car picks.
 * A Focus gesture counts for Auto Group's director rule (#1656) as a key's
 * does: `CameraCommand` records the focus it sends, whichever action sends it.
 *
 * - **Through the engine's one camera-switch waiter** (`requestCameraSwitch`,
 *   #1467), as a Track Order, Car # or Position turn goes: only a Jump to
 *   Fastest Lap or Jump to Race Start walk is interrupted, never a record
 *   jump's run, a marker jump's or the paced search's, and during a position
 *   jump the switch waits for it to land as the one switch that waits for the
 *   whole plugin, so whichever of a turn, a gesture or a camera key was asked
 *   for last goes out.
 * - **They work live** (#1806, decision 3 of
 *   `docs/superpowers/specs/2026-11-28-issue-1806-replay-control-owns-car-picks.md`):
 *   a camera switch is iRacing's live as in a replay, so the surface lets a
 *   camera gesture through with telemetry alone, and with no jump to wait for
 *   the switch goes out at once.
 *
 * Each send is made lexically inside the callback handed to the waiter, which
 * `replay-engine`'s `camera-switch-waiter.single-policy.test.ts` holds every
 * camera send to. None sends a replay command, so none passes an origin token
 * nor draws anything of #1437's.
 */
import {
  canAskFocusOn,
  FOCUS_ON_SWITCH_NAMES,
  type FocusOnTarget,
  sendFocusOn,
} from "@iracedeck/deck-iracing/car-picks";
import { requestCameraSwitch } from "@iracedeck/replay-engine";

import type { ReplayDialStepIo } from "./replay-control-dial-mode.js";

/** What a gesture tells the waiter about its switch. */
interface GestureSwitch {
  /** The name it interrupts a walk under. */
  readonly by: string;
  /** The switch, in the log. */
  readonly name: string;
  /** The gesture that asked, in the log. */
  readonly asked: string;
}

/**
 * Asks the engine's one camera-switch waiter for the switch `send` makes,
 * with the dial's own jump reads and its on-screen check. Resolves when the
 * switch has gone out or been dropped.
 */
function requestGestureSwitch(io: ReplayDialStepIo, gesture: GestureSwitch, send: () => unknown): Promise<void> {
  return requestCameraSwitch(send, {
    by: gesture.by,
    label: "Replay control dial",
    name: gesture.name,
    asked: gesture.asked,
    surface: "the dial",
    stillValid: () => io.isStillOnScreen(),
    jumps: { isUnderWay: () => io.isJumpUnderWay(), waitToSettle: () => io.waitForJumpsToSettle() },
    logger: io.logger,
  });
}

/**
 * The dial's Jump to My Car gesture (#801): the camera to the player's car,
 * the keypad's switch (`io.jumpToMyCar`, the shared my-car send). With no car
 * of the player's at the gesture (`io.canJumpToMyCar`, the check its hold
 * preview makes) it warns and asks nothing of the waiter, so the gesture never
 * replaces a switch waiting behind a jump nor interrupts a walk, as a Camera
 * Controls Focus Your Car press or a Replay Control Jump to My Car key does;
 * the send resolves the car again when it goes out.
 */
export function jumpToMyCarFromDial(io: ReplayDialStepIo): Promise<void> {
  if (!io.canJumpToMyCar()) {
    io.logger.warn("Jump to My Car: no player's car in the session info");

    return Promise.resolve();
  }

  return requestGestureSwitch(io, { by: "dial-jump-to-my-car", name: "my car", asked: "Jump to My Car" }, () =>
    io.jumpToMyCar(),
  );
}

/**
 * A Focus gesture (#1806): Focus on Leader, Incident or Most Exciting, the
 * camera to the car iRacing's director picks, at the angle on screen when the
 * switch goes out (`sendFocusOn`, read through the dial's `io` then). It needs
 * telemetry as the keys do, checked at the gesture (`canAskFocusOn`, which
 * logs why): without it nothing is asked of the waiter, so no walk is
 * interrupted for a switch that would send nothing. `asked` is the gesture's
 * label, for the log.
 */
export function focusOnFromDial(io: ReplayDialStepIo, target: FocusOnTarget, asked: string): Promise<void> {
  if (!canAskFocusOn(io)) return Promise.resolve();

  return requestGestureSwitch(io, { by: `dial-${target}`, name: FOCUS_ON_SWITCH_NAMES[target], asked }, () =>
    sendFocusOn(target, io),
  );
}
