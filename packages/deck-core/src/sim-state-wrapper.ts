/**
 * Every action gets the sim's state, named `ird`, without asking for it
 * (#714, decision 23): {@link withSimState} puts it on every event a handler
 * is given. It is the innermost wrapper around a registered action, so a press
 * that waited for the sim's window still gets the state of the moment the
 * handler runs, and the adapters and their events don't change.
 */
import type { SimState } from "@iracedeck/sim-contract";

import { getSimState } from "./sim-state.js";
import type { IDeckActionHandler } from "./types.js";

/** An event as a registered action gets it. */
export type WithSimState<Event> = Event & {
  /**
   * The sim's state as the handler is called, frozen; `null` with no sim.
   * Don't keep it: after an `await` or in a timer, ask `simState()` of
   * `BaseAction` for the current one.
   */
  readonly ird: SimState | null;
};

/** Every member present as a key, so a member added to the interface fails the build here until it is forwarded. */
type EveryHandlerMember<H> = { [K in keyof Required<H>]: H[K] | undefined };

function withState<Event extends object>(ev: Event): WithSimState<Event> {
  return { ...ev, ird: getSimState() };
}

/**
 * Wraps `handler` so that every event carries `ird`. Each member is called as
 * a method of the original with its result handed back unchanged, and one the
 * handler lacks stays `undefined`.
 */
export function withSimState<T>(handler: IDeckActionHandler<T>): IDeckActionHandler<T> {
  const wrapped: EveryHandlerMember<IDeckActionHandler<T>> = {
    keyPressShape: handler.keyPressShape ? (ev) => handler.keyPressShape!(withState(ev)) : undefined,
    dialPressShape: handler.dialPressShape ? (ev) => handler.dialPressShape!(withState(ev)) : undefined,
    touchPressShape: handler.touchPressShape ? (ev) => handler.touchPressShape!(withState(ev)) : undefined,
    onWillAppear: handler.onWillAppear ? (ev) => handler.onWillAppear!(withState(ev)) : undefined,
    onWillDisappear: handler.onWillDisappear ? (ev) => handler.onWillDisappear!(withState(ev)) : undefined,
    onDidReceiveSettings: handler.onDidReceiveSettings
      ? (ev) => handler.onDidReceiveSettings!(withState(ev))
      : undefined,
    onSendToPlugin: handler.onSendToPlugin ? (ev) => handler.onSendToPlugin!(withState(ev)) : undefined,
    onKeyDown: handler.onKeyDown ? (ev) => handler.onKeyDown!(withState(ev)) : undefined,
    onKeyUp: handler.onKeyUp ? (ev) => handler.onKeyUp!(withState(ev)) : undefined,
    onDialDown: handler.onDialDown ? (ev) => handler.onDialDown!(withState(ev)) : undefined,
    onDialUp: handler.onDialUp ? (ev) => handler.onDialUp!(withState(ev)) : undefined,
    onDialRotate: handler.onDialRotate ? (ev) => handler.onDialRotate!(withState(ev)) : undefined,
    onTouchTap: handler.onTouchTap ? (ev) => handler.onTouchTap!(withState(ev)) : undefined,
  };

  return wrapped;
}
