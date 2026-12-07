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
 * The updater that merges `patch` over the `dial` half of the context's newest
 * RAW settings, so the keypad half and every key the user never set stay
 * exactly as stored: parsed settings would bank today's schema defaults into
 * them. A `dial` that is not an object counts as `{}`.
 *
 * It returns `undefined` when every key of `patch` already holds its value in
 * the record's `dial`, so a re-run on settings that carry the change (a parked
 * write meeting the host's echo) writes nothing.
 */
export function dialPatchUpdate(patch: Record<string, unknown>): ContextSettingsUpdater {
  return (current) => {
    const dial = asRecord(current.dial) ?? {};

    if (Object.entries(patch).every(([key, value]) => Object.hasOwn(dial, key) && Object.is(dial[key], value))) {
      return undefined;
    }

    return { ...current, dial: { ...dial, ...patch } };
  };
}
