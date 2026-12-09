/**
 * The one updater for a dial gesture that writes settings plugin-side (Setup
 * Chassis `toggle-spring-side`, #953; Fuel Service `switch-mode`, #957; Black
 * Box Selector `switch-rotation`, #1585). The model it belongs to is rule 10 in
 * `.claude/rules/encoders-and-touchscreen.md`.
 *
 * The write goes through the `SettingsWriter` the owning action binds to the
 * event it handles (`(update) => this.updateSettings(ev, update)`, #1794), so
 * it lands on the plugin's per-context record, carries that event's arrival
 * token, parks behind a newer settings event and re-runs on it. An input
 * event's payload is never read: the record is filled only by `willAppear`,
 * `didReceiveSettings` and the plugin's own writes. A write made later, from a
 * timer, goes through the writer of the event that started the timer; a write
 * with no originating event is not allowed.
 */
import type { ContextSettingsUpdater } from "@iracedeck/deck-core";

/** A settings object as a deck host delivers it: a plain, non-array object. */
function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/**
 * One key a gesture changes: the value it read from the surface's state before
 * flipping (`from`), the value it sets (`to`), and every value the dial accepts
 * for that key (`accepts`), taken from the schema's own enum source, never a
 * hand-copied list.
 */
export type DialKeyChange = {
  readonly from: unknown;
  readonly to: unknown;
  readonly accepts: readonly unknown[];
};

/** Whether `dial` holds nothing at `key`: absent, or `undefined`. */
function isUnset(dial: Readonly<Record<string, unknown>>, key: string): boolean {
  return !Object.hasOwn(dial, key) || dial[key] === undefined;
}

/**
 * The updater that sets each key of `patch` to its `to` in the `dial` half of
 * the context's newest RAW settings, so the keypad half and every key the user
 * never set stay exactly as stored: parsed settings would bank today's schema
 * defaults into them. A `dial` that is not an object counts as `{}`.
 *
 * It returns `undefined`, writing nothing, in two cases:
 *
 * - **Already present:** every patched key already holds its `to`, so a
 *   re-run on settings that carry the change (a parked write meeting the
 *   host's echo) writes nothing.
 * - **A newer choice of the same key** (#1929): any patched key holds a value
 *   the dial accepts for it (a member of its `accepts`) other than its `from`
 *   or its `to`. The gesture's write parked behind a Property Inspector change
 *   that set that key to a third value, and is re-running onto it; writing
 *   would overwrite the user's newer choice with the gesture's, so the gesture
 *   yields to it. A two-valued key can never hold a third value, so this never
 *   fires for one.
 *
 * Anything the dial does not accept takes the patch: absent, `undefined`,
 * `null`, `""`, or a value this build does not know. The surface parses those
 * as the key's default, so the gesture's `from` is that default, and yielding
 * to them would make every gesture on that dial yield forever.
 *
 * Callers pass each key's `from` as they read it before flipping their state.
 */
export function dialPatchUpdate(patch: Readonly<Record<string, DialKeyChange>>): ContextSettingsUpdater {
  return (current) => {
    const dial = asRecord(current.dial) ?? {};
    const changes = Object.entries(patch);

    if (changes.every(([key, { to }]) => !isUnset(dial, key) && Object.is(dial[key], to))) return undefined;

    const overtaken = changes.some(
      ([key, { from, to, accepts }]) =>
        accepts.includes(dial[key]) && !Object.is(dial[key], from) && !Object.is(dial[key], to),
    );

    if (overtaken) return undefined;

    return { ...current, dial: { ...dial, ...Object.fromEntries(changes.map(([key, { to }]) => [key, to])) } };
  };
}
