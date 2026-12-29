/**
 * How a sim carries out what the driver asks for (#714): its table of routes,
 * and the interface a button sends through.
 */
import type { IntentValues, PlainIntent, SimIntent } from "./intents.js";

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

/** {@link SendOptions}, with the value for an intent that has one. */
export type SendOptionsFor<Intent extends SimIntent> = [Intent] extends [PlainIntent]
  ? SendOptions
  : SendOptions & { readonly value: IntentValues[Intent & keyof IntentValues] };

/** How far the commands of one key or dial have come. */
export interface CommandProgress {
  /** Whether one waits for something under way to finish. */
  readonly isWaiting: boolean;
  /**
   * When the one the sim is carrying out now began, in ms, or `null` with
   * none: a jump on its way, not a command that is done once it is sent.
   * Another number is another command.
   */
  readonly underWaySince: number | null;
}

/** What a key or dial with nothing going on has. */
export const NO_PROGRESS: CommandProgress = Object.freeze({ isWaiting: false, underWaySince: null });

/** One change in how far the commands of a key or dial have come. */
export interface ProgressChange {
  readonly contextId: string;
  readonly progress: CommandProgress;
  /** Whether one was given up in this change, so that what the driver asked for did not happen. */
  readonly hasFailed: boolean;
}

export interface SimCommander {
  /** How this sim carries the intent out. */
  routeOf(intent: SimIntent): IntentRoute;
  /** Never rejects: a failure is `not-sent`. */
  send<Intent extends SimIntent>(intent: Intent, options: SendOptionsFor<Intent>): Promise<SendOutcome>;
  /** Ends whatever that key or dial holds. Nothing held is no error. */
  release(contextId: string): Promise<void>;
  /** How far the commands of that key or dial have come: what follows a `send` that takes a while. */
  progressOf(contextId: string): CommandProgress;
  /** Calls `listener` after every change of it, for any key or dial. Returns what ends it. */
  onProgress(listener: (change: ProgressChange) => void): () => void;
}
