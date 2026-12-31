/**
 * How a sim carries out what the driver asks for (#714): its table of routes,
 * and the interface a button sends through.
 */
import type { IntentValues, PlainIntent, ReplayIntent, SimIntent, SteppedIntent } from "./intents.js";

/**
 * How a sim carries out one intent:
 *
 * - `api`: a command of the sim's own.
 * - `binding`: a key or role the user has bound, stored under `binding`. A hold
 *   of it lasts at least `minHoldMs`, for a sim that would miss a shorter press.
 * - `fixed-key`: a key of the sim's own that the user can't change, so there is nothing to bind.
 * - `chat`: a text sent to the sim's chat.
 * - `none`: this sim can't.
 */
export type IntentRoute =
  | { readonly method: "api" }
  | { readonly method: "binding"; readonly binding: string; readonly minHoldMs?: number }
  | { readonly method: "fixed-key" }
  | { readonly method: "chat" }
  | { readonly method: "none" };

/** A sim's answer for every intent. Plain data, so a generator can load it. */
export type SimRouteTable = Readonly<Record<SimIntent, IntentRoute>>;

/**
 * What came of a command:
 *
 * - `sent`: it went out.
 * - `waiting`: it goes out once something under way has finished. A dial's turn that joins the ones
 *   before it answers this too, also when it can go out at once.
 * - `not-sent`: nothing went out and nothing will: nothing bound, no sim, a refused send, no longer
 *   wanted, or nothing to do beside what is under way.
 */
export type SendOutcome = "sent" | "waiting" | "not-sent";

/** Where a command came from. */
export interface CommandOrigin {
  /** The key or dial pressed. */
  readonly contextId: string;
  /**
   * Whether it goes on from the press before it rather than being a new one: a
   * held key repeating, or a dial being turned.
   */
  readonly isRepeat?: boolean;
  /** Whether it is a dial. A turn repeats too; without that it is the dial's button or touch strip. */
  readonly isDial?: boolean;
}

/** Everything a sender may be handed. What a caller may pass for an intent is {@link SendOptionsFor}. */
export interface SendOptions {
  readonly origin: CommandOrigin;
  /** `hold` keeps it down until {@link SimCommander.release} is called for the same key. `tap` by default. */
  readonly press?: "tap" | "hold";
  /** How many steps to take: one command where the sim's own takes a number, that many taps of a binding. 1 by default. */
  readonly steps?: number;
  /** Asked right before anything is sent, for a command that had to wait. */
  readonly isStillWanted?: () => boolean;
}

/**
 * {@link SendOptions} as `Intent` takes them, so that a caller can only ask
 * for what every sim then does: its value, where it has one; `steps` only for
 * a {@link SteppedIntent}; and no `isStillWanted` for a {@link ReplayIntent},
 * which once asked for is carried out whether or not its key is still shown.
 */
export type SendOptionsFor<Intent extends SimIntent> = SendOptions &
  ([Intent] extends [PlainIntent] ? unknown : { readonly value: IntentValues[Intent & keyof IntentValues] }) &
  ([Intent] extends [SteppedIntent] ? unknown : { readonly steps?: undefined }) &
  ([Extract<Intent, ReplayIntent>] extends [never] ? unknown : { readonly isStillWanted?: undefined });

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
  /** Whether one was given up or turned away in this change, so that what the driver asked for did not happen. */
  readonly hasFailed: boolean;
}

export interface SimCommander {
  /** How this sim carries the intent out. */
  routeOf(intent: SimIntent): IntentRoute;
  /** Never rejects: a failure is `not-sent`. */
  send<Intent extends SimIntent>(intent: Intent, options: SendOptionsFor<Intent>): Promise<SendOutcome>;
  /** Ends whatever that key or dial holds. Nothing held is no error. Never rejects: one that can't be ended can be asked again. */
  release(contextId: string): Promise<void>;
  /** How far the commands of that key or dial have come: what follows a `send` that takes a while. */
  progressOf(contextId: string): CommandProgress;
  /** Calls `listener` after every change of it, for any key or dial. Returns what ends it. */
  onProgress(listener: (change: ProgressChange) => void): () => void;
}
