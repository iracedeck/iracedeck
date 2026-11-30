/**
 * The typed metadata a settings schema annotates a field with, for the type
 * rule (spec §4): `.meta(usageMeta.never())` keeps a field the rule would
 * admit out of every report; `.meta(usageMeta.closedOutput(values))` admits a
 * transform field whose output is one of a closed list, and then only a
 * member. Metadata can narrow, or widen to a closed list; it can never admit
 * a free string.
 *
 * A misspelt helper is a compile error, not a silently ignored annotation, and
 * the directive's type carries a brand no literal can satisfy, so code that
 * holds a `UsageDirective` got it from a helper or from {@link readUsageMeta}.
 * At runtime the reader fails closed: anything under the key that is not a
 * well-formed directive (a misspelt kind, a closed list with a non-slug)
 * reads as `never`, so a hand-written annotation can only narrow.
 *
 * `GlobalMeta` is deliberately not augmented with the key: a `declare module
 * "zod"` block is a module reference `scripts/cross-package-reach.test.mjs`
 * cannot follow, and the runtime check already makes a hand-written
 * directive harmless.
 */
import { z } from "zod";

import { SLUG_PATTERN } from "./vocabulary.js";

/** The one metadata key the walker reads. */
export const USAGE_META_KEY = "iracedeckUsage";

declare const usageDirectiveBrand: unique symbol;

/** A directive the type rule honours. Only {@link usageMeta}'s helpers produce one. */
export type UsageDirective =
  | { readonly kind: "never"; readonly [usageDirectiveBrand]: true }
  | { readonly kind: "closed-output"; readonly values: readonly string[]; readonly [usageDirectiveBrand]: true };

/** What `.meta()` takes from a helper. */
export type UsageMeta = { readonly [USAGE_META_KEY]: UsageDirective };

/** A directive's runtime shape; the brand exists only in the type. */
function directive(value: { kind: "never" } | { kind: "closed-output"; values: readonly string[] }): UsageMeta {
  return Object.freeze({ [USAGE_META_KEY]: Object.freeze(value) as unknown as UsageDirective });
}

const NEVER: UsageMeta = directive({ kind: "never" });

/** The annotation helpers. */
export const usageMeta = Object.freeze({
  /** Never report this field, whatever its type. */
  never(): UsageMeta {
    return NEVER;
  },
  /**
   * Report this field when its parsed value is one of `values`: a transform
   * whose output is a closed list (`focusIRacingWindow`'s mode). Each value
   * must be a slug, so the list cannot itself carry free text.
   *
   * @throws RangeError for an empty list or a value that is not a slug.
   */
  closedOutput(values: readonly string[]): UsageMeta {
    if (values.length === 0) throw new RangeError("usageMeta.closedOutput needs at least one value");

    for (const value of values) {
      if (!SLUG_PATTERN.test(value)) {
        throw new RangeError(`usageMeta.closedOutput value is not a slug: ${JSON.stringify(value)}`);
      }
    }

    return directive({ kind: "closed-output", values: Object.freeze([...values]) });
  },
});

const NEVER_DIRECTIVE = NEVER[USAGE_META_KEY];

/**
 * The directive registered on `schema` itself (zod's global registry, which
 * also inherits along a check's clone), or `undefined` when there is none.
 * A value under the key that is not a well-formed directive reads as `never`.
 */
export function readUsageMeta(schema: z.core.$ZodType): UsageDirective | undefined {
  const meta: Record<string, unknown> | undefined = z.globalRegistry.get(schema);

  if (meta === undefined || !Object.hasOwn(meta, USAGE_META_KEY)) return undefined;

  const value: unknown = meta[USAGE_META_KEY];

  if (typeof value !== "object" || value === null) return NEVER_DIRECTIVE;

  const candidate = value as { kind?: unknown; values?: unknown };

  if (candidate.kind === "never") return NEVER_DIRECTIVE;

  if (
    candidate.kind === "closed-output" &&
    Array.isArray(candidate.values) &&
    candidate.values.length > 0 &&
    candidate.values.every((entry) => typeof entry === "string" && SLUG_PATTERN.test(entry))
  ) {
    return value as UsageDirective;
  }

  return NEVER_DIRECTIVE;
}
