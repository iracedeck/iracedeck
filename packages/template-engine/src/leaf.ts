/** How a value becomes a template variable: the per-leaf format, and a namespace that walks an object. */
import { EMPTY_TEMPLATE_CONTEXT, NOT_FOUND, type TemplateContext, type TemplateLookup } from "./template-context.js";

/** One leaf, formatted for a plain {{path}} (`display`) and for an expression (`raw`). */
export interface LeafEntry {
  display: string;
  raw: TemplateLookup;
}

/**
 * The default per-leaf rule: a boolean shows as Yes or No, an integer as it
 * is, any other number to two decimals and a string verbatim, while the raw
 * value keeps its type and its full precision. Undefined for what is not a
 * leaf: null, undefined, objects and arrays.
 */
export function formatScalarLeaf(value: unknown): LeafEntry | undefined {
  if (value === null || value === undefined || typeof value === "object") return undefined;

  if (typeof value === "boolean") return { display: value ? "Yes" : "No", raw: { found: true, value } };

  if (typeof value === "number") {
    return { display: Number.isInteger(value) ? String(value) : value.toFixed(2), raw: { found: true, value } };
  }

  if (typeof value === "string") return { display: value, raw: { found: true, value } };

  // Exotic primitive (e.g. bigint): display only, not a valid expression value.
  return { display: String(value), raw: NOT_FOUND };
}

export interface WalkOptions {
  /** A key for which this returns true is absent, asked at every depth. */
  skipKey?: (key: string) => boolean;
  /** The per-leaf rule, given the leaf's own key; defaults to {@link formatScalarLeaf}. */
  formatLeaf?: (key: string, value: unknown) => LeafEntry | undefined;
}

/**
 * Walks `root` along a dot-separated path and formats the leaf it ends at.
 *
 * Every step must be an own key (so prototype names are absent), a path through
 * or ending at an array is absent, and one ending at an object, null or
 * undefined is absent. A key that itself contains a dot cannot be addressed.
 */
function leafAt(root: object, path: string, { skipKey, formatLeaf }: WalkOptions): LeafEntry | undefined {
  let current: object = root;
  let start = 0;

  for (;;) {
    const dot = path.indexOf(".", start);
    const key = dot < 0 ? path.slice(start) : path.slice(start, dot);

    if (skipKey?.(key)) return undefined;

    if (!Object.hasOwn(current, key)) return undefined;

    const value = (current as Record<string, unknown>)[key];

    if (dot < 0) return formatLeaf ? formatLeaf(key, value) : formatScalarLeaf(value);

    if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;

    current = value;
    start = dot + 1;
  }
}

/** A namespace answered by walking `root` on each lookup, with no flattened copy of it; a null or array root answers nothing. */
export function walkingNamespace(root: object | null, options: WalkOptions = {}): TemplateContext {
  if (!root || Array.isArray(root)) return EMPTY_TEMPLATE_CONTEXT;

  return {
    display: (path) => leafAt(root, path, options)?.display,
    raw: (path) => leafAt(root, path, options)?.raw ?? NOT_FOUND,
  };
}
