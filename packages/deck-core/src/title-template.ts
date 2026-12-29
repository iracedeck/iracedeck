/**
 * Title Template Resolution (issue #899)
 *
 * Resolves Mustache template placeholders ({{variable}} and {{= expression }})
 * in user-entered key title text, against the same combined context Telemetry
 * Display values use (#1736).
 *
 * Lives in deck-core (not @iracedeck/icon-composer) so the icon assembly
 * package stays zero-dependency: title text is resolved before it flows into
 * resolveTitleSettings/assembleIcon.
 */
import { resolveTemplate } from "@iracedeck/template-engine";

import { getTemplateContext } from "./template-context.js";

/**
 * True when user-entered title text contains a template placeholder.
 * The cheap gate that keeps titles without templates at zero overhead.
 */
export function titleHasTemplate(text: string | undefined): boolean {
  return typeof text === "string" && text.includes("{{");
}

/**
 * Resolves {{…}} placeholders in user-entered title text (#899). Text without
 * `{{` is returned as it is. With no sim connected the sim's variables render
 * empty, and an expression with a syntax error stays as typed.
 *
 * Never throws: `BaseAction`'s title tick would lose the rest of that key's
 * work. Nothing below is known to throw; if it does, the text stays as typed.
 */
export function resolveTitleTemplate(text: string): string {
  if (!text.includes("{{")) return text;

  try {
    return resolveTemplate(text, getTemplateContext());
  } catch {
    return text;
  }
}
