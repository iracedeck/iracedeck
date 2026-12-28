/**
 * What holds a bus back (issue #2109): the list of holds on a bus, and the
 * one question asked of it, whether a hold is in a line's way. Pure: the
 * scheduler owns each bus's list and writes it with these functions.
 *
 * A hold keeps every line lighter than its floor off the bus, unless the
 * line belongs to the hold's owner or passes its kind. It has nothing to do
 * with `pendingHoldMs`, which only delays the drain after a finished line.
 *
 * To add a kind: name it in `HoldKind` and state in `HOLD_KINDS` what ends
 * it. A line that may play through it lists it in `passes`.
 */
import type { ScenarioContract } from "./dsl.js";
import type { ContextChangeReason } from "./pending-queue.js";

/**
 * The kinds of hold. `focus` is the exclusive-focus floor (issue #652) an
 * owner raises with `acquireFocus`: the spotter's, while a car is alongside.
 * `pit-exit` (issue #1999) keeps routine lines back on the way out of the
 * pits, where the pit-exit call is about to come and would cut them.
 */
export type HoldKind = "focus" | "pit-exit";

/** What can end a hold besides its owner lifting it: a context edge, or the master gate's `stopAll`. */
export type HoldEnd = ContextChangeReason | "stop all";

/** What a kind states about itself: which of the events that can end a hold end this one. */
export type HoldRule = { readonly endsOn: Readonly<Record<HoldEnd, boolean>> };

export type HoldRules = Readonly<Record<HoldKind, HoldRule>>;

export const HOLD_KINDS: HoldRules = {
  // The floor describes the sim: it stands through a pause, which freezes the
  // sim and its owner alike, and the owner lifts it when a session ends. Only
  // `stopAll` ends it, or it would block every callout after a re-enable.
  focus: {
    endsOn: { "session changed": false, "live view left": false, "sim paused": false, "stop all": true },
  },
  // It waits for one call about one exit, which none of these leaves worth
  // waiting for: the exit is over, or was interrupted long enough to matter.
  "pit-exit": {
    endsOn: { "session changed": true, "live view left": true, "sim paused": true, "stop all": true },
  },
};

/**
 * The holds that keep the radio free for a call about to come (issue #1999),
 * as against `focus`, which protects one being made. What a line lists in
 * `passes` when the driver must hear it now all the same: the pit limiter
 * and pit speeding warnings, and the answers to a key press.
 */
export const HOLDS_FOR_A_COMING_CALL: readonly HoldKind[] = ["pit-exit"];

/** One hold on a bus. Its owner and kind make it the same hold, so one owner can have two of different kinds. */
export type BusHold = { readonly owner: string; readonly kind: HoldKind; readonly floor: number };

/** What a hold asks of a line: a contract's own fields, or a clip list's `passes`. */
export type HeldLine = Pick<ScenarioContract, "focusOwner" | "passes" | "playsWhilePaused">;

const isSameHold = (a: Pick<BusHold, "owner" | "kind">, b: Pick<BusHold, "owner" | "kind">): boolean =>
  a.owner === b.owner && a.kind === b.kind;

/** The list with `hold` on it. A hold already there takes the new floor and keeps its place. */
export function withHold(holds: readonly BusHold[], hold: BusHold): readonly BusHold[] {
  return holds.some((h) => isSameHold(h, hold)) ? holds.map((h) => (isSameHold(h, hold) ? hold : h)) : [...holds, hold];
}

/** The list without that hold; the same list when it is not there. */
export function withoutHold(holds: readonly BusHold[], hold: Pick<BusHold, "owner" | "kind">): readonly BusHold[] {
  return holds.some((h) => isSameHold(h, hold)) ? holds.filter((h) => !isSameHold(h, hold)) : holds;
}

/** The holds that outlive `end`, by what each kind states. */
export function holdsAfter(holds: readonly BusHold[], end: HoldEnd, rules: HoldRules): readonly BusHold[] {
  return holds.filter((h) => !rules[h.kind].endsOn[end]);
}

/**
 * The first hold in the way of a line of `weight`, or `null`. A hold is in
 * the way when its floor is above the weight, unless it is the line's own
 * (`focusOwner`) or the line passes its kind. While the sim is paused a
 * `playsWhilePaused` line passes every hold (issue #1759): the owners are
 * frozen with the sim, so a hold protects no call until the resume, and a
 * readout the driver asked for would only wait out its max wait behind it.
 * Asked as "not at or above the floor", so a floor that is not a number
 * keeps lines back rather than letting every one through.
 */
export function holdInTheWay(
  holds: readonly BusHold[],
  line: HeldLine,
  weight: number,
  paused: boolean,
): BusHold | null {
  if (paused && line.playsWhilePaused === true) return null;

  return (
    holds.find(
      (hold) => !(weight >= hold.floor) && line.focusOwner !== hold.owner && line.passes?.includes(hold.kind) !== true,
    ) ?? null
  );
}
