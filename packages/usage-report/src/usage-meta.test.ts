import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  readUsageMeta,
  USAGE_META_CLOSED_OUTPUT_KEY,
  USAGE_META_NEVER_KEY,
  type UsageDirective,
  usageMeta,
} from "./usage-meta.js";

const NEVER = { kind: "never" };
const closed = (...values: string[]) => ({ kind: "closed-output", values });

describe("usageMeta", () => {
  it("writes never and closedOutput under two distinct keys", () => {
    expect(usageMeta.never()).toEqual({ [USAGE_META_NEVER_KEY]: NEVER });
    expect(usageMeta.closedOutput(["a"])).toEqual({ [USAGE_META_CLOSED_OUTPUT_KEY]: closed("a") });
    expect(USAGE_META_NEVER_KEY).not.toBe(USAGE_META_CLOSED_OUTPUT_KEY);
  });

  it("writes a closed-output directive with a copy of the list", () => {
    const values = ["always", "required", "never"];
    const meta = usageMeta.closedOutput(values);

    values.push("mutated");

    expect(meta).toEqual({ [USAGE_META_CLOSED_OUTPUT_KEY]: closed("always", "required", "never") });
  });

  it.each([[[]], [["Always"]], [["free text"]], [["ok", ""]], [["a".repeat(65)]]])(
    "refuses a closed list that is empty or holds a non-slug (%j)",
    (values) => {
      expect(() => usageMeta.closedOutput(values)).toThrow(RangeError);
    },
  );

  it("freezes what it returns", () => {
    const meta = usageMeta.closedOutput(["a"]) as Record<string, unknown>;

    expect(Object.isFrozen(usageMeta.never())).toBe(true);
    expect(Object.isFrozen(meta)).toBe(true);
    expect(Object.isFrozen(meta[USAGE_META_CLOSED_OUTPUT_KEY])).toBe(true);
  });
});

describe("readUsageMeta", () => {
  it("reads back each helper's directive", () => {
    expect(readUsageMeta(z.boolean().meta(usageMeta.never()))).toEqual([NEVER]);
    expect(readUsageMeta(z.string().meta(usageMeta.closedOutput(["a", "b"])))).toEqual([closed("a", "b")]);
  });

  it("reads nothing from a schema without the keys, or with other metadata only", () => {
    expect(readUsageMeta(z.boolean())).toEqual([]);
    expect(readUsageMeta(z.boolean().meta({ description: "a toggle" }))).toEqual([]);
  });

  it("keeps never when a later .meta() writes a closed list, and the other way round, never first", () => {
    const neverThenClosed = z
      .string()
      .meta(usageMeta.never())
      .meta(usageMeta.closedOutput(["a"]));
    const closedThenNever = z
      .string()
      .meta(usageMeta.closedOutput(["a"]))
      .meta(usageMeta.never());

    expect(readUsageMeta(neverThenClosed)).toEqual([NEVER, closed("a")]);
    expect(readUsageMeta(closedThenNever)).toEqual([NEVER, closed("a")]);
  });

  it("keeps a directive across a later check, .describe() and unrelated .meta()", () => {
    expect(readUsageMeta(z.number().meta(usageMeta.never()).min(1).max(10))).toEqual([NEVER]);
    expect(readUsageMeta(z.boolean().meta(usageMeta.never()).describe("a toggle"))).toEqual([NEVER]);
    expect(readUsageMeta(z.boolean().meta(usageMeta.never()).meta({ title: "Toggle" }))).toEqual([NEVER]);
  });

  it("does not see a directive on an inner schema from its wrapper", () => {
    // The walker reads each layer itself; this pins that the wrapper has none of its own.
    expect(readUsageMeta(z.boolean().meta(usageMeta.never()).default(false))).toEqual([]);
  });

  it("loses a directive written before an object or enum derivation (the documented limitation)", () => {
    const object = z.object({ a: z.boolean() });
    const options = z.enum(["a", "b", "c"]);

    // Control: written last, the directive is read.
    expect(readUsageMeta(object.strict().meta(usageMeta.never()))).toEqual([NEVER]);
    expect(readUsageMeta(options.exclude(["c"]).meta(usageMeta.never()))).toEqual([NEVER]);

    expect(readUsageMeta(object.meta(usageMeta.never()).strict())).toEqual([]);
    expect(readUsageMeta(object.meta(usageMeta.never()).extend({ b: z.boolean() }))).toEqual([]);
    expect(readUsageMeta(object.meta(usageMeta.never()).partial())).toEqual([]);
    expect(readUsageMeta(options.meta(usageMeta.never()).exclude(["c"]))).toEqual([]);
    expect(readUsageMeta(options.meta(usageMeta.never()).extract(["a"]))).toEqual([]);
  });

  it.each([
    ["any value under the never key", { [USAGE_META_NEVER_KEY]: "nope" }],
    ["null under the never key", { [USAGE_META_NEVER_KEY]: null }],
    ["an unknown kind under the closed-output key", { [USAGE_META_CLOSED_OUTPUT_KEY]: { kind: "always" } }],
    ["a closed list with free text", { [USAGE_META_CLOSED_OUTPUT_KEY]: closed("Free Text!") }],
    ["an empty closed list", { [USAGE_META_CLOSED_OUTPUT_KEY]: closed() }],
    ["a closed list that is not an array", { [USAGE_META_CLOSED_OUTPUT_KEY]: { kind: "closed-output", values: "a" } }],
    ["a string under the closed-output key", { [USAGE_META_CLOSED_OUTPUT_KEY]: "a" }],
  ])("fails closed on %s: reads it as never", (_label, meta) => {
    expect(readUsageMeta(z.boolean().meta(meta))).toEqual([NEVER]);
  });

  it("honours a well-formed hand-written closed list, which can only name slugs", () => {
    expect(readUsageMeta(z.string().meta({ [USAGE_META_CLOSED_OUTPUT_KEY]: closed("a") }))).toEqual([closed("a")]);
  });

  it("makes a misspelt helper, a forged directive or a single closed value a compile error", () => {
    // Never called: the body exists for the type checker, which `pnpm typecheck` runs over this file.
    const compileOnly = (): UsageDirective => {
      // @ts-expect-error -- there is no such helper
      usageMeta.nevr();
      // @ts-expect-error -- closedOutput takes a list, not a single value
      usageMeta.closedOutput("always");
      // @ts-expect-error -- a literal cannot carry the brand only the helpers' directives have
      const forged: UsageDirective = { kind: "never" };

      return forged;
    };

    expect(compileOnly).toBeTypeOf("function");
  });
});
