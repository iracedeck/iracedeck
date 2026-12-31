/**
 * A hold always ends (#714, decision 12): when the key or dial is let go, when
 * it leaves the screen and when the sim goes away, whichever comes first. No
 * action has to see to any of it. {@link holdIntent} remembers who holds,
 * {@link withHoldsEnded} hears the key or dial let go, and
 * {@link onSimPresenceChange} tells when the sim is gone: for good, not for a
 * connection that drops for a moment under the driver's finger.
 *
 * A wrapper rather than `BaseAction`'s own `onKeyUp`, which most actions
 * override without calling it.
 *
 * Only what `sendIntent` holds is ended here. A binding held through
 * `holdBinding` stays its action's to release.
 */
import type { SendOutcome } from "@iracedeck/sim-contract";

import { getSimCommander } from "./sim-commander.js";
import { onSimPresenceChange } from "./sim-connection.js";
import type { IDeckActionHandler } from "./types.js";

/** Keys and dials that hold something now, as far as is known. */
const holding = new Set<string>();

/** Those on the screen that have held something: each is released again when let go and as it leaves, in case a release failed. */
const haveHeld = new Set<string>();

/** Those let go, or gone from the screen, since they were last pressed. */
const letGo = new Set<string>();

let endSimWatch: (() => void) | null = null;

/**
 * Sends a hold, and sees to it that it ends. One whose key was let go before
 * the action got as far as sending it is ended at once.
 */
export function holdIntent(contextId: string, send: () => Promise<SendOutcome>): Promise<SendOutcome> {
  holding.add(contextId);
  haveHeld.add(contextId);
  endSimWatch ??= onSimPresenceChange(endAllWithoutSim);

  const sending = send();

  if (letGo.has(contextId)) void endHold(contextId);

  return sending;
}

/** Listened to only while something is held. */
function endAllWithoutSim(isAbsent: boolean): void {
  if (!isAbsent) return;

  for (const contextId of [...holding]) void endHold(contextId);
}

async function endHold(contextId: string): Promise<void> {
  if (holding.delete(contextId) && holding.size === 0) {
    endSimWatch?.();
    endSimWatch = null;
  }

  await getSimCommander().release(contextId);
}

function onPressed(contextId: string): void {
  letGo.delete(contextId);
}

async function onLetGo(contextId: string): Promise<void> {
  letGo.add(contextId);

  if (haveHeld.has(contextId)) await endHold(contextId);
}

async function onGone(contextId: string): Promise<void> {
  letGo.add(contextId);

  if (haveHeld.delete(contextId)) await endHold(contextId);
}

/** Every member present as a key, so a member added to the interface fails the build here until it is forwarded. */
type EveryHandlerMember<H> = { [K in keyof Required<H>]: H[K] | undefined };

/** Runs the handler at once, and is done when the hold's end is too, whether or not the handler failed. */
async function alongside(end: Promise<void>, handle: () => Promise<void> | void | undefined): Promise<void> {
  try {
    await handle();
  } finally {
    await end;
  }
}

/**
 * Wraps `handler` so that what a key or dial holds ends when it is let go or
 * leaves the screen. Those three members are there whether or not the handler
 * has them; every other one is handed on unchanged.
 */
export function withHoldsEnded<T>(handler: IDeckActionHandler<T>): IDeckActionHandler<T> {
  const wrapped: EveryHandlerMember<IDeckActionHandler<T>> = {
    keyPressShape: handler.keyPressShape ? (ev) => handler.keyPressShape!(ev) : undefined,
    dialPressShape: handler.dialPressShape ? (ev) => handler.dialPressShape!(ev) : undefined,
    touchPressShape: handler.touchPressShape ? (ev) => handler.touchPressShape!(ev) : undefined,
    onWillAppear: handler.onWillAppear ? (ev) => handler.onWillAppear!(ev) : undefined,
    onWillDisappear: (ev) => alongside(onGone(ev.action.id), () => handler.onWillDisappear?.(ev)),
    onDidReceiveSettings: handler.onDidReceiveSettings ? (ev) => handler.onDidReceiveSettings!(ev) : undefined,
    onSendToPlugin: handler.onSendToPlugin ? (ev) => handler.onSendToPlugin!(ev) : undefined,
    onKeyDown: handler.onKeyDown
      ? (ev) => {
          onPressed(ev.action.id);

          return handler.onKeyDown!(ev);
        }
      : undefined,
    onKeyUp: (ev) => alongside(onLetGo(ev.action.id), () => handler.onKeyUp?.(ev)),
    onDialDown: handler.onDialDown
      ? (ev) => {
          onPressed(ev.action.id);

          return handler.onDialDown!(ev);
        }
      : undefined,
    onDialUp: (ev) => alongside(onLetGo(ev.action.id), () => handler.onDialUp?.(ev)),
    onDialRotate: handler.onDialRotate ? (ev) => handler.onDialRotate!(ev) : undefined,
    onTouchTap: handler.onTouchTap ? (ev) => handler.onTouchTap!(ev) : undefined,
  };

  return wrapped;
}

/** @internal For tests. */
export function _resetIntentHolds(): void {
  endSimWatch?.();
  endSimWatch = null;
  holding.clear();
  haveHeld.clear();
  letGo.clear();
}
