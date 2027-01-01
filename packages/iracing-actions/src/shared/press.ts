/**
 * What one press of a key or one step of a dial sends (#2146), read from the
 * same table of commands as the settings page's status line, the warning and
 * the docs.
 */
import { type ModeNeeds, resolveBindingKeys } from "@iracedeck/deck-core";
import type { PlainIntent, SimIntent } from "@iracedeck/sim-contract";

/** An intent, or a binding only this sim has (#714, decision 13). */
export type Press = { readonly intent: PlainIntent } | { readonly binding: string };

/** The intents a table of commands names all carry no value: a press has none to give. */
const asking = (intent: SimIntent | undefined): Press | null =>
  intent === undefined ? null : { intent: intent as PlainIntent };

const tapping = (binding: string | undefined): Press | null => (binding === undefined ? null : { binding });

/** What a press with these settings sends; `null` for a mode that needs more than one thing, or none. */
export function pressOf(needs: ModeNeeds | null | undefined, settings: object): Press | null {
  if (!needs) return null;

  const values = settings as Record<string, unknown>;

  if ("method" in needs) {
    const bindings = resolveBindingKeys(needs.binding, values);

    return bindings.length === 1 ? tapping(bindings[0]) : null;
  }

  if (needs.kind === "one") return asking(needs.intent);

  if (needs.kind === "by-setting") return asking(needs.intents[String(values[needs.setting])]);

  return null;
}

/** What a dial's turn sends, which needs two things: the first clockwise, the second the other way. */
export function turnOf(needs: ModeNeeds | undefined, isClockwise: boolean): Press | null {
  const at = isClockwise ? 0 : 1;

  if (!needs) return null;

  if ("method" in needs) return tapping(resolveBindingKeys(needs.binding, {})[at]);

  return needs.kind === "all" ? asking(needs.intents[at]) : null;
}
