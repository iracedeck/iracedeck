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

/** Sends one intent that the sim's own code carries out. */
export type IntentSender = (options: SendOptions) => Promise<SendOutcome> | SendOutcome;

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
      if (!isStillWanted()) return "not-sent";

      const isBound = getBindingDispatcher().isConfigured(binding);

      // Asked for even with nothing bound: the dispatcher's log says what was missing.
      await getBindingDispatcher().hold(origin.contextId, binding);

      return isBound ? "sent" : "not-sent";
    }

    let sent = 0;

    // Each tap waits for the one before it, so they arrive as that many
    // presses; one that is no longer wanted ends the run.
    for (let step = 0; step < steps && isStillWanted(); step++) {
      if (!(await getBindingDispatcher().tap(binding))) break;

      sent++;
    }

    return sent > 0 ? "sent" : "not-sent";
  };

  return {
    routeOf: (intent) => routes[intent],
    send: async (intent, options) => {
      const route: IntentRoute = routes[intent];

      try {
        if (route.method === "binding") return await sendBinding(route.binding, options);

        const sender = senderOf(intent);

        return sender ? await sender(options) : "not-sent";
      } catch (error) {
        logger.warn(`Sending "${intent}" failed: ${String(error)}`);

        return "not-sent";
      }
    },
    release: (contextId) => getBindingDispatcher().release(contextId),
  };
}

/** Whether the sim carries `intent` out through a binding the user has not set. */
function lacksBinding(intent: SimIntent): boolean {
  const route = getSimCommander().routeOf(intent);

  return route.method === "binding" && !getBindingDispatcher().isConfigured(route.binding);
}

/**
 * Whether a key whose mode asks for `commands` can't work for want of a
 * binding: any one missing, or for a mode that works with any of them, all of
 * them. `settings` is what a mode with a second setting reads it from.
 */
export function isAnyBindingMissing(commands: ModeCommands, settings: unknown): boolean {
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
