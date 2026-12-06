/**
 * The typed metadata a settings schema annotates a field with, for the type
 * rule (spec §4): `.meta(usageMeta.never())` keeps a field the rule would
 * admit out of every report; `.meta(usageMeta.closedOutput(values))` admits a
 * transform field whose output is one of a closed list, and then only a
 * member. Metadata can narrow, or widen to a closed list; it can never admit
 * a free string.
 *
 * **Two keys.** `never` and `closedOutput` are stored under keys of their own
 * ({@link USAGE_META_NEVER_KEY}, {@link USAGE_META_CLOSED_OUTPUT_KEY}), so a
 * later `.meta()` writing one cannot replace the other: zod merges metadata
 * along a clone, key by key, and a repeated key keeps only its last value. The
 * walker honours `never` over any closed list.
 *
 * **Apply `.meta(usageMeta…)` last in the chain**: after `.strict()`,
 * `.extend()`, `.partial()`, `.required()`, `.pick()`, `.omit()`,
 * `.catchall()` / `.passthrough()` on an object, and `.exclude()` /
 * `.extract()` on an enum. zod's registry inherits metadata only along
 * `_zod.parent`, which a check, `.meta()` and `.describe()` set, but these
 * derivations build a new definition and set none, so a directive written
 * before them is gone from the result. The walker cannot detect that: the
 * derived schema's definition is a fresh copy holding no reference to the
 * schema it came from, so nothing on it says a directive ever existed. The
 * loss is pinned by a test, so the limitation stays known.
 *
 * A misspelt helper is a compile error, not a silently ignored annotation, and
 * the directive's type carries a brand no literal can satisfy, so code that
 * holds a `UsageDirective` got it from a helper or from {@link readUsageMeta}.
 * At runtime the reader fails closed: anything under the `never` key reads as
 * `never`, and anything under the closed-output key that is not a well-formed
 * list of slugs reads as `never` too, so a hand-written annotation can only
 * narrow.
 *
 * `GlobalMeta` is deliberately not augmented with the keys: a `declare module
 * "zod"` block is a module reference `scripts/cross-package-reach.test.mjs`
 * cannot follow, and the runtime check already makes a hand-written
 * directive harmless.
 */
import { z } from "zod";

import { SLUG_PATTERN } from "./vocabulary.js";

/** The metadata key `usageMeta.never()` writes. */
export const USAGE_META_NEVER_KEY = "iracedeckUsageNever";

/** The metadata key `usageMeta.closedOutput()` writes. */
export const USAGE_META_CLOSED_OUTPUT_KEY = "iracedeckUsageClosedOutput";

declare const usageDirectiveBrand: unique symbol;

/** A directive the type rule honours. Only {@link usageMeta}'s helpers produce one. */
export type UsageDirective =
  | { readonly kind: "never"; readonly [usageDirectiveBrand]: true }
  | { readonly kind: "closed-output"; readonly values: readonly string[]; readonly [usageDirectiveBrand]: true };

type NeverDirective = Extract<UsageDirective, { kind: "never" }>;
type ClosedOutputDirective = Extract<UsageDirective, { kind: "closed-output" }>;

/** What `.meta()` takes from a helper. */
export type UsageMeta =
  | { readonly [USAGE_META_NEVER_KEY]: NeverDirective }
  | { readonly [USAGE_META_CLOSED_OUTPUT_KEY]: ClosedOutputDirective };

/** A directive's runtime shape; the brand exists only in the type. */
const brand = <T extends UsageDirective>(value: object): T => Object.freeze(value) as unknown as T;

const NEVER_DIRECTIVE = brand<NeverDirective>({ kind: "never" });
const NEVER_META: UsageMeta = Object.freeze({ [USAGE_META_NEVER_KEY]: NEVER_DIRECTIVE });

/** The annotation helpers. Apply them last in a schema's chain (see the module doc). */
export const usageMeta = Object.freeze({
  /** Never report this field, whatever its type; beats any closed list on the same field. */
  never(): UsageMeta {
    return NEVER_META;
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

    const directive = brand<ClosedOutputDirective>({ kind: "closed-output", values: Object.freeze([...values]) });

    return Object.freeze({ [USAGE_META_CLOSED_OUTPUT_KEY]: directive });
  },
});

function isClosedList(value: unknown): value is readonly string[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((entry) => typeof entry === "string" && SLUG_PATTERN.test(entry))
  );
}

/**
 * The directives registered on `schema` itself (zod's global registry, which
 * also inherits along a check's or `.meta()`'s clone), `never` first; empty
 * when there are none. Fails closed: any value under the `never` key reads as
 * `never`, and a value under the closed-output key that is not a well-formed
 * list of slugs reads as `never` as well.
 */
export function readUsageMeta(schema: z.core.$ZodType): readonly UsageDirective[] {
  const meta: Record<string, unknown> | undefined = z.globalRegistry.get(schema);

  if (meta === undefined) return [];

  const directives: UsageDirective[] = [];

  if (Object.hasOwn(meta, USAGE_META_NEVER_KEY)) directives.push(NEVER_DIRECTIVE);

  if (Object.hasOwn(meta, USAGE_META_CLOSED_OUTPUT_KEY)) {
    const value: unknown = meta[USAGE_META_CLOSED_OUTPUT_KEY];
    const candidate =
      typeof value === "object" && value !== null ? (value as { kind?: unknown; values?: unknown }) : {};

    if (candidate.kind === "closed-output" && isClosedList(candidate.values)) {
      directives.push(value as ClosedOutputDirective);
    } else if (!directives.includes(NEVER_DIRECTIVE)) {
      directives.unshift(NEVER_DIRECTIVE);
    }
  }

  return directives;
}
