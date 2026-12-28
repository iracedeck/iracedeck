/**
 * How a sim carries out what the driver asks for (#714): its table of routes,
 * and the interface a button sends through.
 */
import type { SimIntent } from "./intents.js";

/**
 * How a sim carries out one intent:
 *
 * - `api`: a command of the sim's own.
 * - `binding`: a key or role the user has bound, stored under `binding`.
 * - `chat`: a text sent to the sim's chat.
 * - `none`: this sim can't.
 */
export type IntentRoute =
  | { readonly method: "api" }
  | { readonly method: "binding"; readonly binding: string }
  | { readonly method: "chat" }
  | { readonly method: "none" };

/** A sim's answer for every intent. Plain data, so a generator can load it. */
export type SimRouteTable = Readonly<Record<SimIntent, IntentRoute>>;

/**
 * What came of a command:
 *
 * - `sent`: it went out.
 * - `waiting`: it goes out once something under way has finished.
 * - `ignored`: the sim's side chose not to send it, because of what is under way.
 * - `not-sent`: it could not go out: nothing bound, no sim, a refused send, or no longer wanted.
 */
export type SendOutcome = "sent" | "waiting" | "ignored" | "not-sent";

/** Where a command came from. */
export interface CommandOrigin {
  /** The key or dial pressed. */
  readonly contextId: string;
  /** Whether it is a held key repeating rather than a new press. */
  readonly isRepeat?: boolean;
}

export interface SendOptions {
  readonly origin: CommandOrigin;
  /** `hold` keeps it down until {@link SimCommander.release} is called for the same key. `tap` by default. */
  readonly press?: "tap" | "hold";
  /** How many steps to take: one command where the sim's own takes a number, that many taps of a binding. 1 by default. */
  readonly steps?: number;
  /** Asked right before anything is sent, for a command that had to wait. */
  readonly isStillWanted?: () => boolean;
}

export interface SimCommander {
  /** How this sim carries the intent out. */
  routeOf(intent: SimIntent): IntentRoute;
  /** Never rejects: a failure is `not-sent`. */
  send(intent: SimIntent, options: SendOptions): Promise<SendOutcome>;
  /** Ends whatever that key or dial holds. Nothing held is no error. */
  release(contextId: string): Promise<void>;
}
