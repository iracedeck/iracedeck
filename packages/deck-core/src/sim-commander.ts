/**
 * How the deck asks the sim for something (#714): the installed
 * {@link SimCommander}, the commander every sim builds from its table of
 * routes, and the check behind the missing-binding warning.
 */
import type { ILogger } from "@iracedeck/logger";
import type {
  IntentRoute,
  ModeCommands,
  SendOptions,
  SendOutcome,
  SimCommander,
  SimIntent,
  SimRouteTable,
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
export type IntentSender = (options: SendOptions) => Promise<SendOutcome | StartedHold> | SendOutcome | StartedHold;

/** The intents of a table that its own code sends: all but those a binding carries out and those it can't. */
type SentByCode<Table extends SimRouteTable> = {
  [Intent in SimIntent]: Table[Intent] extends { readonly method: "binding" | "none" } ? never : Intent;
}[SimIntent];

/** One sender for every `api` and `chat` intent of the table, checked by the compiler. */
export type IntentSenders<Table extends SimRouteTable> = Readonly<Record<SentByCode<Table>, IntentSender>>;

/**
 * The commander over a table of routes. A binding is tapped or held through
 * the binding dispatcher; anything else goes to its sender. A failure is
 * logged and answered `not-sent`, never thrown.
 */
export function createRoutedCommander<Table extends SimRouteTable>(
  routes: Table,
  senders: IntentSenders<Table>,
  logger: ILogger,
): SimCommander {
  const senderOf = (intent: SimIntent): IntentSender | undefined =>
    (senders as Partial<Record<SimIntent, IntentSender>>)[intent];

  const sendBinding = async (binding: string, options: SendOptions): Promise<SendOutcome> => {
    const { origin, press = "tap", steps = 1, isStillWanted = () => true } = options;

    if (press === "hold") {
      const isSent = await getBindingDispatcher().hold(origin.contextId, binding, isStillWanted);

      return isSent ? "sent" : "not-sent";
    }

    let sent = 0;

    // Each tap waits for the one before it, so they arrive as that many
    // presses; one that is no longer wanted ends the run.
    for (let step = 0; step < steps; step++) {
      if (!(await getBindingDispatcher().tap(binding, isStillWanted))) break;

      sent++;
    }

    return sent > 0 ? "sent" : "not-sent";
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

  const sendByCode = async (sender: IntentSender, options: SendOptions): Promise<SendOutcome> => {
    const { contextId } = options.origin;
    const send = async (): Promise<SendOutcome> => {
      const answer = await sender(options);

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
        if (route.method === "binding") return await sendBinding(route.binding, options);

        const sender = senderOf(intent);

        return sender ? await sendByCode(sender, options) : "not-sent";
      } catch (error) {
        logger.warn(`Sending "${intent}" failed: ${String(error)}`);

        return "not-sent";
      }
    },
    release: async (contextId) => {
      await Promise.all([
        getBindingDispatcher().release(contextId),
        inTurn(contextId, () => endHold(contextId)),
      ]);
    },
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
