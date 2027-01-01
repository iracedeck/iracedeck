/**
 * What the translator reads from the SDK controller (issue #1862): exactly the
 * members it calls, so a caller hands over anything that has them — the real
 * `SDKController` in the plugin, the scenario harness's `MockSDKController`
 * in the harness and its tests — without a cast.
 *
 * `SDKController` has private fields, so a structural double can never be
 * assigned to the class itself; until #1862 every harness call site cast its
 * mock `as unknown as SDKController`, and the cast hid a member the mock
 * lacked until the translator called it at runtime. Typed by this `Pick`, a
 * double missing a member fails `pnpm typecheck` instead.
 *
 * This is the one place a new controller member the translator starts to call
 * is added. The replay recorder, which the translator hands the same
 * controller, reads a `Pick` of this type (`ReplayRecorderController`), so a
 * member only the translator needs does not widen what the recorder asks for.
 *
 * The pause members (issue #1759) are picked here like the rest, and the type
 * is also intersected with `SimPauseSource`, the named contract of whatever
 * reports a pause, so a double is held to that contract by name as well as to
 * the class's signature.
 */
import type { SDKController, SimPauseSource } from "@iracedeck/iracing-sdk";

/** The `SDKController` members the translator and its replay recorder call. */
export type TranslatorController = Pick<
  SDKController,
  | "subscribe"
  | "unsubscribe"
  | "getSessionInfo"
  | "getSessionInfoHealth"
  | "getReplayState"
  | "onPauseChange"
  | "getPauseState"
> &
  SimPauseSource;
