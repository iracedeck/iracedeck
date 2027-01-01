import { type CalloutScript, collectScriptReferences, type ScriptReferences } from "@iracedeck/callout-script";

/**
 * The fragments a voice's frames include (`radio-open`, `radio-close`), for a
 * test that narrows a script to a few entries: without them no frame compiles.
 */
export function frameFragments(script: CalloutScript): NonNullable<CalloutScript["fragments"]> {
  const { includes } = collectScriptReferences({ ...script, scenarios: {}, fragments: {} });

  return Object.fromEntries(Object.entries(script.fragments ?? {}).filter(([name]) => includes.includes(name)));
}

/**
 * The references a family's own entries make, for the exact-list assertions in
 * a family's test. A voice's frames and the fragments they include are left
 * out: their open, close and cut steps (for example the `radio/never-mind` cut
 * tail, #1407) belong to every callout and to no family. So is the frame an
 * entry names.
 */
export function familyReferences(script: CalloutScript): ScriptReferences {
  const ofFrames = Object.keys(frameFragments(script));
  const fragments = Object.entries(script.fragments ?? {}).filter(([name]) => !ofFrames.includes(name));

  return collectScriptReferences({ ...script, frames: {}, fragments: Object.fromEntries(fragments) });
}
