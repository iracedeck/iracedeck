/**
 * The counting wrapper (spec §5.3), the shape of `deck-core`'s
 * `withPressSounds`: every `IDeckActionHandler` member is forwarded unchanged,
 * as a method call on the original handler (so `this` is the original
 * instance), with the same event, and its result returned as it is: the same
 * promise, or the same synchronous throw.
 *
 * Before forwarding, and synchronously, the wrapper records, inside its own
 * `try`/`catch`: a throw in the recorder never reaches the handler, and the
 * press always happens.
 *
 * - `onWillAppear` and `onDidReceiveSettings` register the context: its action
 *   key, its mode (the key or dial mode field's closed value, `other`, or `-`),
 *   its surface (`isDial()`), `deviceType`, `deviceId` and reportable settings.
 * - `onWillDisappear` forgets it.
 * - `onKeyDown`, `onDialDown` and `onTouchTap` count a press on their surface;
 *   `onDialRotate` adds the absolute ticks. A press on a context the recorder
 *   has not seen appear (usage data was switched on after it appeared)
 *   registers it from the press's own event first.
 * - While usage data is off, each event costs one read of
 *   `recorder.enabled`, and nothing else is touched.
 *
 * The seven members that record are always defined, so an event is counted
 * whether or not the handler has that member; where it has none, the wrapper
 * resolves at once (the adapters call every member through optional chaining,
 * so a defined member changes nothing for them). The shape members, `onKeyUp`
 * and `onDialUp` stay `undefined` where the handler lacks them, as in
 * `withPressSounds`.
 *
 * `plugin-runtime`'s `registerActions` wraps outermost, so a press whose focus
 * fails still counts.
 */
import type { IDeckActionHandler, IDeckEvent } from "@iracedeck/deck-core";
import {
  type LayoutSurface,
  NO_MODE,
  type PressSurface,
  reportableValues,
  reportedEnumValue,
} from "@iracedeck/usage-report";

import type { ContextAppearance, UsageCounter } from "./recorder.js";
import type { KeyedUsageActionDescriptor } from "./types.js";

/**
 * Every member of {@link IDeckActionHandler}, each required as a key. Typing
 * the wrapper with it makes a member added to the interface later a compile
 * error here until the wrapper forwards it.
 */
type EveryHandlerMember<H> = { [K in keyof Required<H>]: H[K] | undefined };

/** The value at a dotted path of a parsed settings object; undefined when any step is missing. */
function valueAt(settings: unknown, path: string): unknown {
  let node: unknown = settings;

  for (const segment of path.split(".")) {
    if (typeof node !== "object" || node === null || !Object.hasOwn(node, segment)) return undefined;

    node = (node as Record<string, unknown>)[segment];
  }

  return node;
}

/**
 * The mode path of `surface`: a dial's own, `null` for a dial with no mode
 * field, the key's when the descriptor names no dial path.
 */
function modePathOf(descriptor: KeyedUsageActionDescriptor, surface: LayoutSurface): string | null | undefined {
  if (surface === "dial" && descriptor.dialMode !== undefined) return descriptor.dialMode;

  return descriptor.mode;
}

/**
 * The context an event describes, under `descriptor`: settings migrated by the
 * action's own migration when it has one, then parsed by its schema (a value
 * that does not parse reports no settings and an `other` mode), the mode read
 * from the surface's mode path (`-` without one). A throwing migration throws
 * here, inside the wrapper's `try`/`catch`.
 */
export function describeContext<T>(ev: IDeckEvent<T>, descriptor: KeyedUsageActionDescriptor): ContextAppearance {
  const { action } = ev;
  const surface: LayoutSurface = action.isDial() ? "dial" : "key";
  const raw: unknown = ev.payload.settings ?? {};
  const input = descriptor.migrate === undefined ? raw : descriptor.migrate(raw, surface);
  const parsed = descriptor.settings.safeParse(input ?? {});
  const settings = parsed.success ? parsed.data : undefined;
  const modePath = modePathOf(descriptor, surface);
  const mode =
    modePath === undefined || modePath === null
      ? NO_MODE
      : reportedEnumValue(descriptor.settings, modePath, valueAt(settings, modePath));

  return {
    context: action.id,
    action: descriptor.key,
    mode,
    surface,
    deviceType: action.deviceType,
    deviceId: action.deviceId,
    settings: settings === undefined ? {} : reportableValues(descriptor.settings, settings),
  };
}

/**
 * Wrap `handler` so its presses, dial turns and layout are counted into
 * `recorder` under `descriptor.key`. See the module doc for what each member
 * records.
 */
export function withUsageCounting<T>(
  handler: IDeckActionHandler<T>,
  descriptor: KeyedUsageActionDescriptor,
  recorder: UsageCounter,
): IDeckActionHandler<T> {
  /** Run `count` when usage data is on, containing any throw. */
  const record = (count: () => void): void => {
    if (!recorder.enabled) return;

    try {
      count();
    } catch (err) {
      recorder.countingFailed(err);
    }
  };

  const register = (ev: IDeckEvent<T>): void => recorder.contextAppeared(describeContext(ev, descriptor));

  const ensureKnown = (ev: IDeckEvent<T>): void => {
    if (!recorder.knowsContext(ev.action.id)) register(ev);
  };

  const countPress = (ev: IDeckEvent<T>, surface: PressSurface): void =>
    record(() => {
      ensureKnown(ev);
      recorder.press(ev.action.id, surface);
    });

  const wrapped: EveryHandlerMember<IDeckActionHandler<T>> = {
    keyPressShape: handler.keyPressShape ? (ev) => handler.keyPressShape!(ev) : undefined,

    dialPressShape: handler.dialPressShape ? (ev) => handler.dialPressShape!(ev) : undefined,

    touchPressShape: handler.touchPressShape ? (ev) => handler.touchPressShape!(ev) : undefined,

    onWillAppear(ev) {
      record(() => register(ev));

      return handler.onWillAppear ? handler.onWillAppear(ev) : Promise.resolve();
    },

    onWillDisappear(ev) {
      record(() => recorder.contextDisappeared(ev.action.id));

      return handler.onWillDisappear ? handler.onWillDisappear(ev) : Promise.resolve();
    },

    onDidReceiveSettings(ev) {
      record(() => register(ev));

      return handler.onDidReceiveSettings ? handler.onDidReceiveSettings(ev) : Promise.resolve();
    },

    onKeyDown(ev) {
      countPress(ev, "key");

      return handler.onKeyDown ? handler.onKeyDown(ev) : Promise.resolve();
    },

    onKeyUp: handler.onKeyUp ? (ev) => handler.onKeyUp!(ev) : undefined,

    onDialRotate(ev) {
      record(() => {
        ensureKnown(ev);
        recorder.dialTicks(ev.action.id, ev.payload.ticks);
      });

      return handler.onDialRotate ? handler.onDialRotate(ev) : Promise.resolve();
    },

    onDialDown(ev) {
      countPress(ev, "dial");

      return handler.onDialDown ? handler.onDialDown(ev) : Promise.resolve();
    },

    onDialUp: handler.onDialUp ? (ev) => handler.onDialUp!(ev) : undefined,

    onTouchTap(ev) {
      countPress(ev, "touch");

      return handler.onTouchTap ? handler.onTouchTap(ev) : Promise.resolve();
    },
  };

  return wrapped;
}
