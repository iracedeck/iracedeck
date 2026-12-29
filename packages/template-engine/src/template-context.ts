/**
 * What a template reads: one dot-notation path at a time (#1339).
 *
 * A context is lazy. It answers the paths a template asks for and nothing
 * else, so whoever builds one can leave a namespace unbuilt until a path in it
 * is read. The engine knows no namespace of its own: a sim's package builds the
 * sim's, and `@iracedeck/deck-core` puts them together with those it owns.
 */
import type { ExpressionValue, VariableLookupResult } from "./expression-evaluator.js";

/** Value type for raw template-context entries. */
export type TemplateValue = ExpressionValue;

/**
 * The raw value at a path. `found: false` means the context has no such path,
 * which an expression reports as an unknown variable; `found: true` with an
 * `undefined` value is a path that exists but holds nothing. The evaluator's
 * lookup result under the context's name: one type, so the two cannot drift.
 */
export type TemplateLookup = VariableLookupResult;

/**
 * Template variables, answered one dot-notation path at a time
 * (e.g. "self.name", "telemetry.Speed"). Both methods are plain closures, so a
 * detached `context.display` still works.
 */
export interface TemplateContext {
  /** Display-formatted string a plain {{path}} renders, or undefined when the path is absent. */
  display(path: string): string | undefined;
  /** Full-precision value a {{= expression }} reads. */
  raw(path: string): TemplateLookup;
}

/** The one answer for an absent path, shared so that a miss allocates nothing. */
export const NOT_FOUND: TemplateLookup = Object.freeze({ found: false });

/**
 * Every path absent: {{variable}} placeholders render empty, an {{= expression }}
 * finds no variable, and a parse error stays visible. Frozen, so a shared
 * fallback cannot be changed by one of its users.
 */
export const EMPTY_TEMPLATE_CONTEXT: TemplateContext = Object.freeze({
  display: () => undefined,
  raw: () => NOT_FOUND,
});

/**
 * A context over two prebuilt maps, keyed by full path. Own keys only, so
 * prototype names such as "constructor" are absent rather than inherited.
 */
export function templateContextFromMaps(
  display: Record<string, string>,
  raw: Record<string, TemplateValue> = {},
): TemplateContext {
  return {
    display: (path) => (Object.hasOwn(display, path) ? display[path] : undefined),
    raw: (path) => (Object.hasOwn(raw, path) ? { found: true, value: raw[path] } : NOT_FOUND),
  };
}
