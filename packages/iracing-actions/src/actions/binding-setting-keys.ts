/**
 * Every global binding setting the settings window renders a row for (#1277),
 * read from `data/key-bindings.json`, the same source the window's Key
 * Bindings accordions are built from at template time.
 *
 * Usage data (#1814) reports each of these keys only as unbound, keyboard or
 * SimHub; the list keeps that report to the bindings iRaceDeck knows, so a
 * passthrough key of any other shape never reaches it.
 */
import keyBindings from "./data/key-bindings.json" with { type: "json" };

interface KeyBindingRow {
  readonly setting: string;
}

/** Each row's `setting`, once, in file order. */
export const BINDING_SETTING_KEYS: readonly string[] = Object.freeze([
  ...new Set(
    Object.values(keyBindings as Record<string, readonly KeyBindingRow[]>).flatMap((rows) =>
      rows.map((row) => row.setting),
    ),
  ),
]);
