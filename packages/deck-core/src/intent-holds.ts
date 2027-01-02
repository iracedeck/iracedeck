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
 * {@link toggleTimedHold} is a hold of a set length: letting the key go doesn't
 * end it, the next press does.
 *
 * Only what `sendIntent` holds is ended here. A binding held through
 * `holdBinding` stays its action's to release.
 */
import type { SendOutcome } from "@iracedeck/sim-contract";

import { getSimCommander } from "./sim-commander.js";
import { onSimPresenceChange } from "./sim-connection.js";
import type { IDeckActionHandler } from "./types.js";

/**
 * Keys and dials that have held something. Each is released at every chance,
 * also once it has left the screen, since a release can fail and one with
 * nothing held does nothing.
 */
const haveHeld = new Set<string>();

/** The holds of a set length under way, each with the timer that ends it once its press has gone out. */
const timed = new Map<string, { timer?: ReturnType<typeof setTimeout> }>();

/** Those gone from the screen since they were last pressed. */
const gone = new Set<string>();

/** Those let go, or gone from the screen, since they were last pressed. */
const letGo = new Set<string>();

let endSimWatch: (() => void) | null = null;

/**
 * Sends a hold, and sees to it that it ends. One whose key was let go before
 * the action got as far as sending it is ended at once. It takes the place of
 * a {@link toggleTimedHold} under way, so letting the key go ends it.
 */
export function holdIntent(contextId: string, send: () => Promise<SendOutcome>): Promise<SendOutcome> {
  forgetTimedHold(contextId);
  haveHeld.add(contextId);
  endSimWatch ??= onSimPresenceChange(endAllWithoutSim);

  const sending = send();

  if (letGo.has(contextId)) void endHold(contextId);

  return sending;
}

/**
 * Holds for `holdMs` from when the press went out, or ends that hold where the
 * context has one under way.
 */
export async function toggleTimedHold(
  contextId: string,
  holdMs: number,
  send: () => Promise<SendOutcome>,
): Promise<SendOutcome> {
  if (forgetTimedHold(contextId)) {
    await endHold(contextId);

    return "sent";
  }

  haveHeld.add(contextId);
  endSimWatch ??= onSimPresenceChange(endAllWithoutSim);

  const hold: { timer?: ReturnType<typeof setTimeout> } = {};

  // Under way from here: the press may first wait behind other keys (#1911).
  timed.set(contextId, hold);

  const outcome = await send();

  if (gone.has(contextId)) {
    forgetTimedHold(contextId);
    await endHold(contextId);
  } else if (outcome === "not-sent" && timed.get(contextId) === hold) {
    // Nothing is held, so the next press has nothing to end.
    timed.delete(contextId);
  } else if (timed.get(contextId) === hold) {
    hold.timer = setTimeout(() => {
      timed.delete(contextId);
      void endHold(contextId);
    }, holdMs);
  }

  return outcome;
}

/** Whether the context had a timed hold under way. */
function forgetTimedHold(contextId: string): boolean {
  clearTimeout(timed.get(contextId)?.timer);

  return timed.delete(contextId);
}

function endAllWithoutSim(isAbsent: boolean): void {
  if (!isAbsent) return;

  for (const contextId of [...haveHeld]) {
    forgetTimedHold(contextId);
    void endHold(contextId);
  }
}

function endHold(contextId: string): Promise<void> {
  return getSimCommander().release(contextId);
}

function onPressed(contextId: string): void {
  letGo.delete(contextId);
  gone.delete(contextId);
}

async function onLetGo(contextId: string): Promise<void> {
  letGo.add(contextId);

  if (haveHeld.has(contextId) && !timed.has(contextId)) await endHold(contextId);
}

function onGone(contextId: string): Promise<void> {
  gone.add(contextId);
  forgetTimedHold(contextId);

  return onLetGo(contextId);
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
  haveHeld.clear();
  letGo.clear();
  gone.clear();

  for (const contextId of [...timed.keys()]) forgetTimedHold(contextId);
}
