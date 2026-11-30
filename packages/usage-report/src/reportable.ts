/**
 * The type rule (spec §4): which settings values may be reported, decided by
 * the zod schema they were parsed with, never by a hand list.
 *
 * `reportableValues` walks the schema's object shape (`schema._zod.def`),
 * unwrapping `default`, `prefault`, `catch`, `optional`, `nullable`,
 * `nonoptional` and `readonly` and following a `pipe` to its output, and
 * recurses into nested objects with dotted paths. A leaf is reported only
 * when the schema and the parsed value agree:
 *
 * | Leaf (output side)                                  | Parsed value               | Reported |
 * | --------------------------------------------------- | -------------------------- | -------- |
 * | `boolean`, not piped or piped only from booleans    | a boolean                  | yes      |
 * | a pipe from `boolean` (or a union holding one) into a transform | a boolean      | yes      |
 * | `enum`                                              | a member                   | yes      |
 * | `number` with both bounds, range at most 10 000, not piped or piped only from numbers | a finite number in range | yes, an integer as is, else rounded to one decimal |
 * | anything else (string, literal, record, array, union, a transform, or a boolean or number piped from anything else) | anything | no |
 * | a key not in the shape (passthrough)                | anything                   | no       |
 *
 * "Piped from booleans" means every pipe input on the way to the leaf, traced
 * back through its own pipes to where its value came in, is a `boolean` or a
 * union holding one. So a bit computed from user text,
 * `z.string().transform(…).pipe(z.boolean())`, is never reported, however many
 * boolean steps follow it.
 *
 * "Piped from numbers" is the same rule for a number leaf: every pipe input,
 * traced back the same way, is a `number` or a union holding one, so a number
 * parsed or computed from text, `z.string().transform(Number).pipe(z.number()…)`,
 * is never reported. One shape more is admitted, because every stored slider
 * has it: a `z.preprocess` (a transform at the start of the chain, over the
 * raw stored value) that feeds a `z.coerce.number()`, which reads the
 * slider's stored text as a number. A `z.coerce.number()` leaf with no pipe is
 * a bounded number like any other.
 *
 * `usageMeta.never()` anywhere on a field's chain removes it (a whole subtree
 * for an object), the chain being every schema the walk passes through, both
 * sides of every pipe included; `usageMeta.closedOutput(values)` additionally admits a
 * value that is one of `values`. Every admitted path and string value also
 * satisfies the wire's grammar, or it is left out: the result always
 * validates as an install report's `settings`. A reported number that is not an
 * integer is rounded to one decimal place (`12.3456789` → `12.3`): a bounded
 * range says nothing about precision, and full precision is entropy the rule
 * does not mean to report.
 *
 * Directives are read from each layer of a field's chain, so a
 * `usageMeta` annotation must be applied last (see `usage-meta.ts`): an object
 * or enum derivation written after it drops it, and nothing left on the
 * derived schema says it was there.
 */
import type { z } from "zod";

import { readUsageMeta, type UsageDirective } from "./usage-meta.js";
import { isSettingPath, OTHER, SETTING_VALUE_PATTERN, SLUG_PATTERN } from "./vocabulary.js";

/** The widest range a number field may have and still be reported. */
export const MAX_REPORTABLE_NUMBER_RANGE = 10_000;

/** A reported settings value. */
export type ReportableValue = boolean | number | string;

/** Path → value, the install report's `settings` shape. */
export type ReportableValues = Record<string, ReportableValue>;

type Schema = z.core.$ZodType;

/** The parts of a zod 4 def the walk reads; everything else is ignored. */
type LooseDef = {
  readonly type: string;
  readonly innerType?: Schema;
  readonly in?: Schema;
  readonly out?: Schema;
  readonly shape?: Readonly<Record<string, Schema>>;
  readonly options?: readonly Schema[];
  readonly checks?: readonly {
    readonly _zod: { readonly def: { check?: string; value?: unknown; inclusive?: boolean } };
  }[];
};

const defOf = (schema: Schema): LooseDef => schema._zod.def as unknown as LooseDef;

/** Wrappers that change presence or fallback, never the output type. */
const TRANSPARENT_WRAPPERS = new Set([
  "default",
  "prefault",
  "catch",
  "optional",
  "nullable",
  "nonoptional",
  "readonly",
]);

/** One field's schema with its wrappers and pipes taken off. */
type Resolved = {
  /** The output-side leaf. */
  readonly leaf: Schema;
  /** The input side of every pipe followed on the way to the leaf, outermost first. */
  readonly pipeInputs: readonly Schema[];
  /** Every directive met on the way, input sides included. */
  readonly directives: readonly UsageDirective[];
};

/**
 * Every directive on a pipe's input side: on each schema it is made of,
 * through its wrappers and both sides of every pipe nested in it, so a
 * `never()` in the middle of `a.pipe(b.meta(never())).pipe(c)` is found.
 */
function chainDirectives(schema: Schema, into: UsageDirective[]): void {
  into.push(...readUsageMeta(schema));

  const def = defOf(schema);

  if (TRANSPARENT_WRAPPERS.has(def.type) && def.innerType !== undefined) {
    chainDirectives(def.innerType, into);
  } else if (def.type === "pipe") {
    if (def.in !== undefined) chainDirectives(def.in, into);

    if (def.out !== undefined) chainDirectives(def.out, into);
  }
}

function resolve(schema: Schema): Resolved {
  const directives: UsageDirective[] = [];
  const pipeInputs: Schema[] = [];
  let node = schema;

  for (;;) {
    directives.push(...readUsageMeta(node));

    const def = defOf(node);

    if (TRANSPARENT_WRAPPERS.has(def.type) && def.innerType !== undefined) {
      node = def.innerType;
    } else if (def.type === "pipe" && def.in !== undefined && def.out !== undefined) {
      // A `never()` written on the input side must not be lost: an annotation
      // placed one call too early, or on a middle step, still narrows.
      chainDirectives(def.in, directives);
      pipeInputs.push(def.in);
      node = def.out;
    } else {
      return { leaf: node, pipeInputs, directives };
    }
  }
}

/**
 * Whether what `schema` outputs came in as a boolean: `boolean`, or a union
 * with a `boolean` member, through wrappers; for a pipe, whatever its own
 * input side came in as. A transform alone says nothing about its input, so
 * it does not count.
 */
function fromBoolean(schema: Schema): boolean {
  let node = schema;
  let def = defOf(node);

  while (TRANSPARENT_WRAPPERS.has(def.type) && def.innerType !== undefined) {
    node = def.innerType;
    def = defOf(node);
  }

  if (def.type === "boolean") return true;

  if (def.type === "union") return (def.options ?? []).some(fromBoolean);

  if (def.type === "pipe" && def.in !== undefined) return fromBoolean(def.in);

  return false;
}

/** Whether every pipe on the way to the leaf took a boolean in; true when there is no pipe. */
function pipedFromBooleans(resolved: Resolved): boolean {
  return resolved.pipeInputs.every(fromBoolean);
}

/** `schema` with its transparent wrappers taken off. */
function unwrapped(schema: Schema): Schema {
  let node = schema;
  let def = defOf(node);

  while (TRANSPARENT_WRAPPERS.has(def.type) && def.innerType !== undefined) {
    node = def.innerType;
    def = defOf(node);
  }

  return node;
}

/** Whether `schema` is a `z.coerce.number()`, through wrappers. */
function isCoercedNumber(schema: Schema): boolean {
  const def = defOf(unwrapped(schema)) as LooseDef & { readonly coerce?: boolean };

  return def.type === "number" && def.coerce === true;
}

/**
 * Whether what `schema` outputs came in as a number: `number`, or a union
 * with a `number` member, through wrappers; for a pipe, whatever its own
 * input side came in as. A transform is where a chain starts only as a
 * `z.preprocess` over the raw stored value, and it counts only when what it
 * feeds (`feedsCoercion`) is a `z.coerce.number()`: a stored slider's text
 * read as a number.
 */
function fromNumber(schema: Schema, feedsCoercion: boolean): boolean {
  const def = defOf(unwrapped(schema));

  if (def.type === "number") return true;

  if (def.type === "union") return (def.options ?? []).some((option) => fromNumber(option, feedsCoercion));

  if (def.type === "pipe" && def.in !== undefined && def.out !== undefined) {
    return fromNumber(def.in, isCoercedNumber(def.out));
  }

  return def.type === "transform" && feedsCoercion;
}

/**
 * Whether every pipe on the way to the leaf took a number in; true when there
 * is no pipe. Each input feeds the next input on the output side, the last
 * one the leaf.
 */
function pipedFromNumbers(resolved: Resolved): boolean {
  return resolved.pipeInputs.every((input, index) =>
    fromNumber(input, isCoercedNumber(resolved.pipeInputs[index + 1] ?? resolved.leaf)),
  );
}

type Bound = { readonly value: number; readonly inclusive: boolean };

/** The tightest lower and upper bound a number schema's checks declare. */
function numberBounds(schema: Schema): { min: Bound | undefined; max: Bound | undefined } {
  let min: Bound | undefined;
  let max: Bound | undefined;

  for (const check of defOf(schema).checks ?? []) {
    const { check: kind, value, inclusive } = check._zod.def;

    if (typeof value !== "number" || Number.isNaN(value)) continue;

    const bound = { value, inclusive: inclusive === true };

    if (
      kind === "greater_than" &&
      (min === undefined || value > min.value || (value === min.value && !bound.inclusive))
    ) {
      min = bound;
    } else if (
      kind === "less_than" &&
      (max === undefined || value < max.value || (value === max.value && !bound.inclusive))
    ) {
      max = bound;
    }
  }

  return { min, max };
}

function inBounds(value: number, min: Bound, max: Bound): boolean {
  const aboveMin = min.inclusive ? value >= min.value : value > min.value;
  const belowMax = max.inclusive ? value <= max.value : value < max.value;

  return aboveMin && belowMax;
}

/** The base rule of the table: whether the leaf admits `value`, before any directive. */
function leafAdmits(resolved: Resolved, value: unknown): boolean {
  const def = defOf(resolved.leaf);

  switch (def.type) {
    case "boolean":
      // A boolean schema at the end of a pipe holds whatever bit the steps
      // before it computed, so it is judged by where that bit came from.
      return typeof value === "boolean" && pipedFromBooleans(resolved);

    case "enum": {
      const members = resolved.leaf._zod.values;

      return members !== undefined && members.has(value as never) && isWireEnumValue(value);
    }

    case "number": {
      if (typeof value !== "number" || !Number.isFinite(value)) return false;

      const { min, max } = numberBounds(resolved.leaf);

      if (min === undefined || max === undefined) return false;

      if (!Number.isFinite(min.value) || !Number.isFinite(max.value)) return false;

      if (max.value - min.value > MAX_REPORTABLE_NUMBER_RANGE) return false;

      // A bounded number at the end of a pipe holds whatever the steps before
      // it computed, so it is judged by where that number came from.
      return inBounds(value, min, max) && pipedFromNumbers(resolved);
    }

    case "transform":
      // A transform's output type cannot be introspected, so it is judged on
      // the value it produced, and only from inputs that hold a boolean.
      return typeof value === "boolean" && resolved.pipeInputs.length > 0 && pipedFromBooleans(resolved);

    default:
      return false;
  }
}

/** An enum member the wire can carry: a finite number, or a string in the setting-value grammar. */
function isWireEnumValue(value: unknown): value is number | string {
  if (typeof value === "number") return Number.isFinite(value);

  return typeof value === "string" && SETTING_VALUE_PATTERN.test(value);
}

/** The full rule for one leaf: directives first, then the table. */
function admits(resolved: Resolved, value: unknown): boolean {
  if (resolved.directives.some((directive) => directive.kind === "never")) return false;

  if (leafAdmits(resolved, value)) return true;

  return resolved.directives.some(
    (directive) => directive.kind === "closed-output" && typeof value === "string" && directive.values.includes(value),
  );
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function walk(schema: Schema, parsed: unknown, prefix: string, into: Array<[string, ReportableValue]>): void {
  const resolved = resolve(schema);
  const def = defOf(resolved.leaf);

  if (def.type !== "object" || def.shape === undefined || !isPlainObject(parsed)) return;

  if (prefix === "" && resolved.directives.length > 0) {
    // At the root, any directive is misplaced: `never()` empties the result,
    // and a closed list cannot describe an object.
    return;
  }

  for (const [key, field] of Object.entries(def.shape)) {
    const path = prefix === "" ? key : `${prefix}.${key}`;

    if (!isSettingPath(path) || !Object.hasOwn(parsed, key)) continue;

    const value = parsed[key];
    const child = resolve(field);

    if (child.directives.some((directive) => directive.kind === "never")) continue;

    if (defOf(child.leaf).type === "object") {
      // A closed list describes a leaf's output; on an object it is a
      // misplaced annotation, and the walk fails closed on the subtree.
      if (child.directives.some((directive) => directive.kind === "closed-output")) continue;

      walk(field, value, path, into);
    } else if (admits(child, value)) {
      into.push([path, coarsened(value as ReportableValue)]);
    }
  }
}

/**
 * A number as the report carries it: an integer as it is, anything else
 * rounded to one decimal place, so a bounded number holds no more entropy than
 * a slider shows (`12.3456789` → `12.3`). `-0` becomes `0`.
 */
function coarsened(value: ReportableValue): ReportableValue {
  if (typeof value !== "number" || Number.isInteger(value)) return value;

  const rounded = Math.round(value * 10) / 10;

  return rounded === 0 ? 0 : rounded;
}

/**
 * The settings values a report may carry: for each leaf of `schema`'s object
 * shape that the type rule admits, its dotted path and its value in `parsed`
 * (the output of `schema.parse`). Keys of `parsed` outside the shape are never
 * read. A schema that is not an object, or a `parsed` that is not one, gives
 * an empty result.
 */
export function reportableValues(schema: Schema, parsed: unknown): ReportableValues {
  const entries: Array<[string, ReportableValue]> = [];

  walk(schema, parsed, "", entries);

  return Object.fromEntries(entries);
}

/**
 * The closed values of the leaf at a dotted `path` in `schema`'s object shape:
 * an enum's string members, or a `usageMeta.closedOutput` list. `null` when the
 * path does not resolve to a leaf with a closed list, or the leaf carries
 * `usageMeta.never()`. Every value returned is a slug.
 */
export function closedValuesAt(schema: Schema, path: string): readonly string[] | null {
  let node = schema;

  for (const segment of path.split(".")) {
    const resolved = resolve(node);
    const def = defOf(resolved.leaf);

    if (resolved.directives.some((directive) => directive.kind === "never")) return null;

    if (def.type !== "object" || def.shape === undefined || !Object.hasOwn(def.shape, segment)) return null;

    node = def.shape[segment];
  }

  const resolved = resolve(node);

  if (resolved.directives.some((directive) => directive.kind === "never")) return null;

  const closedOutput = resolved.directives.find((directive) => directive.kind === "closed-output");

  if (closedOutput !== undefined && closedOutput.kind === "closed-output") return closedOutput.values;

  if (defOf(resolved.leaf).type === "enum") {
    const members = [...(resolved.leaf._zod.values ?? [])].filter(
      (member): member is string => typeof member === "string" && SLUG_PATTERN.test(member),
    );

    return members.length > 0 ? members : null;
  }

  return null;
}

/**
 * The value to report for a closed field, such as an action's mode: `value`
 * when it is one of {@link closedValuesAt}'s values at `path`, otherwise
 * {@link OTHER}, including when the path resolves to no closed list.
 */
export function reportedEnumValue(schema: Schema, path: string, value: unknown): string {
  const values = closedValuesAt(schema, path);

  return values !== null && typeof value === "string" && values.includes(value) ? value : OTHER;
}
