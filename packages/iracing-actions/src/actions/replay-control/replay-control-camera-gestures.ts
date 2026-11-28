/**
 * Replay Control dial — the camera gestures (#801, #1806): the gesture slots
 * that move the camera to a car rather than the replay. Jump to My Car puts
 * the player's car on camera, the switch the keypad's Jump to My Car makes.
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
 * of the player's it logs why and sends nothing.
 */
export function jumpToMyCarFromDial(io: ReplayDialStepIo): Promise<void> {
  return requestGestureSwitch(io, { by: "dial-jump-to-my-car", name: "my car", asked: "Jump to My Car" }, () =>
    io.jumpToMyCar(),
  );
}
