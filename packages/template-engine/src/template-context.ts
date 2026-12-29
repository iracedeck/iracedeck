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

/**
 * Whether `name` can be a namespace: one segment that both a {{a.b}}
 * placeholder and an expression can reach.
 */
export function isTemplateNamespaceName(name: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(name);
}

/**
 * Routes a full path by its first segment to `namespaceOf(name)`, which
 * answers the rest of the path. A path with no dot, or whose namespace is
 * undefined, is absent. Keeping a built namespace is the caller's choice.
 */
export function namespacedContext(namespaceOf: (name: string) => TemplateContext | undefined): TemplateContext {
  return {
    display: (path) => {
      const dot = path.indexOf(".");

      return dot < 0 ? undefined : namespaceOf(path.slice(0, dot))?.display(path.slice(dot + 1));
    },
    raw: (path) => {
      const dot = path.indexOf(".");

      return (dot < 0 ? undefined : namespaceOf(path.slice(0, dot))?.raw(path.slice(dot + 1))) ?? NOT_FOUND;
    },
  };
}

/** Some of a combined context's namespaces, and where their values come from. */
export interface TemplateSource {
  /** The first path segments this source answers. */
  readonly namespaces: ReadonlySet<string>;
  /** Those of {@link namespaces} it answers however their upper and lower case are typed. */
  readonly anyCase?: ReadonlySet<string>;
  /**
   * Called at most once per combined context, on the first lookup routed to this
   * source, never before. It receives full paths as typed. Null answers every one absent.
   */
  readonly context: () => TemplateContext | null;
}

/**
 * One context over disjoint sources.
 *
 * Pure: it catches nothing, so a throw from a source's `context` or from one of
 * its lookups reaches whoever called `display` or `raw`. Isolation is the
 * caller's policy.
 *
 * @throws Error when a name could mean two namespaces: two sources name the
 *   same one, or one matched in any case differs from another only in case
 */
export function combineTemplateContexts(sources: readonly TemplateSource[]): TemplateContext {
  const exact = new Map<string, () => TemplateContext | null>();
  const folded = new Map<string, () => TemplateContext | null>();

  for (const source of sources) {
    let context: TemplateContext | null | undefined;
    const contextOnce = () => (context === undefined ? (context = source.context()) : context);

    for (const name of source.namespaces) {
      if (exact.has(name)) throw new Error(`Two template sources answer the namespace "${name}"`);

      exact.set(name, contextOnce);

      if (source.anyCase?.has(name)) folded.set(name.toLowerCase(), contextOnce);
    }
  }

  if (folded.size > 0) {
    const seen = new Set<string>();

    for (const name of exact.keys()) {
      const key = name.toLowerCase();

      if (seen.has(key) && folded.has(key)) {
        throw new Error(`The template namespace "${name}" differs only in case from one matched in any case`);
      }

      seen.add(key);
    }
  }

  const contextFor = (path: string): TemplateContext | null | undefined => {
    const dot = path.indexOf(".");

    if (dot < 0) return undefined;

    const name = path.slice(0, dot);

    return (exact.get(name) ?? (folded.size > 0 ? folded.get(name.toLowerCase()) : undefined))?.();
  };

  return {
    display: (path) => contextFor(path)?.display(path),
    raw: (path) => contextFor(path)?.raw(path) ?? NOT_FOUND,
  };
}
