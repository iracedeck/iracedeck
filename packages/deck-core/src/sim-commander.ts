/**
 * How the deck asks the sim for something (#714): the installed
 * {@link SimCommander}, the commander every sim builds from its table of
 * routes, and the check behind the missing-binding warning.
 */
import type { ILogger } from "@iracedeck/logger";
import {
  type IntentRoute,
  type ModeCommands,
  NO_PROGRESS,
  type SendOptions,
  type SendOptionsFor,
  type SendOutcome,
  type SimCommander,
  type SimIntent,
  type SimRouteTable,
} from "@iracedeck/sim-contract";

import { getBindingDispatcher } from "./binding-dispatcher.js";
import { type CommDescriptor, isAnyOfBindingKey, resolveBindingKeys } from "./comm-descriptor.js";

let commander: SimCommander | null = null;

/**
 * Installs the sim's commander.
 *
 * @throws Error on a second call
 */
export function initializeSimCommander(installed: SimCommander): void {
  if (commander) {
    throw new Error("Sim commander already initialized. initializeSimCommander() should only be called once.");
  }

  commander = installed;
}

/** @throws Error before {@link initializeSimCommander} */
export function getSimCommander(): SimCommander {
  if (!commander) throw new Error("Sim commander not initialized. Call initializeSimCommander() first.");

  return commander;
}

/** @internal For tests. */
export function _resetSimCommander(): void {
  commander = null;
}

/** What a sender answers for a hold it has started: how to end it. */
export interface StartedHold {
  readonly release: () => Promise<void> | void;
}

/**
 * Sends one intent that the sim's own code carries out. Asked for a hold, one
 * that starts it answers with how to end it, and any other says what came of it.
 */
export type IntentSender<Intent extends SimIntent = SimIntent> = (
  options: SendOptionsFor<Intent>,
) => Promise<SendOutcome | StartedHold> | SendOutcome | StartedHold;

/** The intents of a table that its own code sends: all but those a binding carries out and those it can't. */
type SentByCode<Table extends SimRouteTable> = {
  [Intent in SimIntent]: Table[Intent] extends { readonly method: "binding" | "none" } ? never : Intent;
}[SimIntent];

/** One sender for every `api` and `chat` intent of the table, checked by the compiler. */
export type IntentSenders<Table extends SimRouteTable> = {
  readonly [Intent in SentByCode<Table>]: IntentSender<Intent>;
};

type BindingRoute = Extract<IntentRoute, { readonly method: "binding" }>;

/** The press of a binding, for a {@link BindingGuard}. */
export interface GuardedPress {
  /** Whether it is bound now, which may have changed while it waited. */
  readonly isBound: () => boolean;
  /**
   * Presses it. Whether it is still wanted is the guard's to ask first, since
   * what it does just before the press must not be for nothing. A hold whose
   * key has been let go meanwhile is not pressed.
   */
  readonly press: () => Promise<SendOutcome>;
}

/**
 * Decides when a binding is pressed, for one that must not go out in the middle
 * of something the sim's own code has under way. Asked for one the user has not
 * set too, whose press says so and presses nothing.
 */
export type BindingGuard = (options: SendOptions, guarded: GuardedPress) => Promise<SendOutcome> | SendOutcome;

/** The intents of a table that a binding carries out. */
type SentByBinding<Table extends SimRouteTable> = {
  [Intent in SimIntent]: Table[Intent] extends { readonly method: "binding" } ? Intent : never;
}[SimIntent];

/** What a sim adds to its routes and senders. */
export interface RoutedCommanderExtras<Table extends SimRouteTable> {
  readonly guards?: Readonly<Partial<Record<SentByBinding<Table>, BindingGuard>>>;
  /** How far a command has come, for a sim with commands that take a while. Without it nothing ever takes any. */
  readonly progress?: Pick<SimCommander, "progressOf" | "onProgress">;
}

/**
 * The commander over a table of routes. A binding is tapped or held through
 * the binding dispatcher; anything else goes to its sender. A failure is
 * logged and answered `not-sent`, never thrown.
 */
export function createRoutedCommander<Table extends SimRouteTable>(
  routes: Table,
  senders: IntentSenders<Table>,
  logger: ILogger,
  { guards, progress }: RoutedCommanderExtras<Table> = {},
): SimCommander {
  const senderOf = (intent: SimIntent): IntentSender<never> | undefined =>
    (senders as Partial<Record<SimIntent, IntentSender<never>>>)[intent];
  const guardOf = (intent: SimIntent): BindingGuard | undefined =>
    (guards as Partial<Record<SimIntent, BindingGuard>> | undefined)?.[intent];

  const sendBinding = async (route: BindingRoute, options: SendOptions): Promise<SendOutcome> => {
    const { press = "tap", steps = 1, isStillWanted = () => true } = options;

    if (press === "hold") return (await holdBinding(route, options)) ? "sent" : "not-sent";

    // Asked for all at once, so a press made right after them does not land
    // between them (#1911); the binding's queue sends them one by one, as that
    // many presses. One no longer wanted ends the run; one whose
    // send fails does not, since the next is on its way by the time it is known.
    let hasEnded = false;
    const isWanted = (): boolean => {
      hasEnded ||= !isStillWanted();

      return !hasEnded;
    };

    const results = await Promise.all(
      Array.from({ length: steps }, () => getBindingDispatcher().tap(route.binding, isWanted)),
    );

    return results.includes(true) ? "sent" : "not-sent";
  };

  /** The hold of each key or dial that waits for its guard, which the dispatcher doesn't know of yet. */
  const waitingHolds = new Map<string, { isReleased: boolean }>();

  const dropWaitingHold = (contextId: string): void => {
    const waiting = waitingHolds.get(contextId);

    if (waiting) waiting.isReleased = true;

    waitingHolds.delete(contextId);
  };

  const sendGuarded = (guard: BindingGuard, route: BindingRoute, options: SendOptions) => {
    const { origin, press, isStillWanted = () => true } = options;
    const hold = { isReleased: false };

    if (press === "hold") {
      dropWaitingHold(origin.contextId);
      waitingHolds.set(origin.contextId, hold);
    }

    return guard(
      { ...options, isStillWanted: () => !hold.isReleased && isStillWanted() },
      {
        isBound: () => getBindingDispatcher().isConfigured(route.binding),
        press: async () => {
          if (hold.isReleased) return "not-sent";

          // From here on a release finds the hold in the dispatcher.
          if (waitingHolds.get(origin.contextId) === hold) waitingHolds.delete(origin.contextId);

          return sendBinding(route, { ...options, isStillWanted: undefined });
        },
      },
    );
  };

  /** When each key's or dial's press of a binding that must last a while went out, once it has. */
  const lastingHolds = new Map<string, { readonly pressedAt: Promise<number>; readonly minHoldMs: number }>();

  /** Holds a binding, and remembers it when it must last a while. */
  const holdBinding = ({ binding, minHoldMs = 0 }: BindingRoute, options: SendOptions): Promise<boolean> => {
    const { origin, isStillWanted = () => true } = options;
    const press = getBindingDispatcher().hold(origin.contextId, binding, isStillWanted);

    lastingHolds.delete(origin.contextId);

    if (minHoldMs > 0) lastingHolds.set(origin.contextId, { pressedAt: press.then(Date.now, Date.now), minHoldMs });

    return press;
  };

  /** Lets a binding go, once its press has lasted as long as it must. */
  const releaseBinding = async (contextId: string): Promise<void> => {
    const lasting = lastingHolds.get(contextId);

    if (lasting) {
      const endsAt = (await lasting.pressedAt) + lasting.minHoldMs;
      const leftMs = endsAt - Date.now();

      if (leftMs > 0) await new Promise((resolve) => setTimeout(resolve, leftMs));

      // A press made meanwhile is the user's to let go.
      if (lastingHolds.get(contextId) !== lasting) return;

      lastingHolds.delete(contextId);
    }

    await getBindingDispatcher().release(contextId);
  };

  /** What each key or dial holds through a sender. */
  const held = new Map<string, StartedHold>();
  /** The last of each key's or dial's holds and releases, which wait for each other. */
  const turns = new Map<string, Promise<unknown>>();

  /** Runs `work` once every earlier hold and release of the context has finished. */
  const inTurn = async <Result>(contextId: string, work: () => Promise<Result>): Promise<Result> => {
    const turn = (turns.get(contextId) ?? Promise.resolve()).then(work, work);

    turns.set(contextId, turn);

    try {
      return await turn;
    } finally {
      if (turns.get(contextId) === turn) turns.delete(contextId);
    }
  };

  /** Ends what the context holds, and answers whether it did. One that can't be ended is kept, for the next to try again. */
  const endHold = async (contextId: string): Promise<boolean> => {
    const hold = held.get(contextId);

    if (!hold) return true;

    try {
      await hold.release();
      held.delete(contextId);

      return true;
    } catch (error) {
      logger.warn(`Ending a hold failed: ${String(error)}`);

      return false;
    }
  };

  const sendByCode = async (sender: IntentSender<never>, options: SendOptions): Promise<SendOutcome> => {
    const { contextId } = options.origin;
    const send = async (): Promise<SendOutcome> => {
      // The table's own type has paired the sender with its intent's options.
      const answer = await sender(options as never);

      if (typeof answer === "string") return answer;

      held.set(contextId, answer);

      return "sent";
    };

    if (options.press !== "hold") return send();

    // Not beside one that is still on: the way to end that would be lost.
    return inTurn(contextId, async () => ((await endHold(contextId)) ? send() : "not-sent"));
  };

  return {
    routeOf: (intent) => routes[intent],
    send: async (intent, options) => {
      const route: IntentRoute = routes[intent];

      try {
        if (route.method === "binding") {
          const guard = guardOf(intent);

          return guard ? await sendGuarded(guard, route, options) : await sendBinding(route, options);
        }

        const sender = senderOf(intent);

        return sender ? await sendByCode(sender, options) : "not-sent";
      } catch (error) {
        logger.warn(`Sending "${intent}" failed: ${String(error)}`);

        return "not-sent";
      }
    },
    release: async (contextId) => {
      dropWaitingHold(contextId);

      const ended = async (what: string, end: () => Promise<unknown>): Promise<void> => {
        try {
          await end();
        } catch (error) {
          logger.warn(`Ending ${what} failed: ${String(error)}`);
        }
      };

      await Promise.all([
        ended("a held binding", () => releaseBinding(contextId)),
        ended("a hold", () => inTurn(contextId, () => endHold(contextId))),
      ]);
    },
    progressOf: (contextId) => progress?.progressOf(contextId) ?? NO_PROGRESS,
    onProgress: (listener) => progress?.onProgress(listener) ?? (() => {}),
  };
}

/** Whether the sim carries `intent` out through a binding the user has not set. */
function lacksBinding(intent: SimIntent): boolean {
  const route = getSimCommander().routeOf(intent);

  return route.method === "binding" && !getBindingDispatcher().isConfigured(route.binding);
}

/**
 * What a mode needs of the sim: its intents, or a descriptor of its own for a
 * mode that only one sim has or that sends nothing to the sim.
 */
export type ModeNeeds = ModeCommands | CommDescriptor;

function lacksOwnBinding({ binding }: CommDescriptor, settings: Record<string, unknown>): boolean {
  const keys = resolveBindingKeys(binding, settings);
  const isUnset = (key: string): boolean => !getBindingDispatcher().isConfigured(key);

  return binding && isAnyOfBindingKey(binding) ? keys.length > 0 && keys.every(isUnset) : keys.some(isUnset);
}

/**
 * Whether a key whose mode needs `needs` can't work for want of a binding: any
 * one missing, or for a mode that works with any of them, all of them.
 * `settings` is what a mode with a second setting reads it from.
 */
export function isAnyBindingMissing(needs: ModeNeeds, settings: unknown): boolean {
  if ("method" in needs) return lacksOwnBinding(needs, (settings ?? {}) as Record<string, unknown>);

  return lacksIntentBinding(needs, settings);
}

function lacksIntentBinding(commands: ModeCommands, settings: unknown): boolean {
  switch (commands.kind) {
    case "one":
      return lacksBinding(commands.intent);
    case "all":
      return commands.intents.some(lacksBinding);
    case "any":
      return commands.intents.length > 0 && commands.intents.every(lacksBinding);
    case "by-setting": {
      const chosen = (settings as Record<string, unknown> | null | undefined)?.[commands.setting];
      const intent = typeof chosen === "string" ? commands.intents[chosen] : undefined;

      return intent !== undefined && lacksBinding(intent);
    }
  }
}
