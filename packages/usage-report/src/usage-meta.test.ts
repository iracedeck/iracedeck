import { describe, expect, it } from "vitest";
import { z } from "zod";

import { readUsageMeta, USAGE_META_KEY, type UsageDirective, usageMeta } from "./usage-meta.js";

describe("usageMeta", () => {
  it("writes a never directive under the one key", () => {
    expect(usageMeta.never()).toEqual({ [USAGE_META_KEY]: { kind: "never" } });
  });

  it("writes a closed-output directive with a copy of the list", () => {
    const values = ["always", "required", "never"];
    const meta = usageMeta.closedOutput(values);

    values.push("mutated");

    expect(meta).toEqual({ [USAGE_META_KEY]: { kind: "closed-output", values: ["always", "required", "never"] } });
  });

  it.each([[[]], [["Always"]], [["free text"]], [["ok", ""]], [["a".repeat(65)]]])(
    "refuses a closed list that is empty or holds a non-slug (%j)",
    (values) => {
      expect(() => usageMeta.closedOutput(values)).toThrow(RangeError);
    },
  );

  it("freezes what it returns", () => {
    expect(Object.isFrozen(usageMeta.never())).toBe(true);
    expect(Object.isFrozen(usageMeta.closedOutput(["a"])[USAGE_META_KEY])).toBe(true);
  });
});

describe("readUsageMeta", () => {
  it("reads back each helper's directive", () => {
    expect(readUsageMeta(z.boolean().meta(usageMeta.never()))).toEqual({ kind: "never" });
    expect(readUsageMeta(z.string().meta(usageMeta.closedOutput(["a", "b"])))).toEqual({
      kind: "closed-output",
      values: ["a", "b"],
    });
  });

  it("reads nothing from a schema without the key, or with other metadata only", () => {
    expect(readUsageMeta(z.boolean())).toBeUndefined();
    expect(readUsageMeta(z.boolean().meta({ description: "a toggle" }))).toBeUndefined();
  });

  it("keeps a directive across a later check (zod's metadata inheritance)", () => {
    expect(readUsageMeta(z.number().meta(usageMeta.never()).min(1).max(10))).toEqual({ kind: "never" });
  });

  it("does not see a directive on an inner schema from its wrapper", () => {
    // The walker reads each layer itself; this pins that the wrapper has none of its own.
    expect(readUsageMeta(z.boolean().meta(usageMeta.never()).default(false))).toBeUndefined();
  });

  it.each([
    ["an unknown kind", { kind: "always" }],
    ["a misspelt kind", { kind: "nevr" }],
    ["a closed list with free text", { kind: "closed-output", values: ["Free Text!"] }],
    ["an empty closed list", { kind: "closed-output", values: [] }],
    ["a closed list that is not an array", { kind: "closed-output", values: "a" }],
    ["a string", "never"],
    ["null", null],
  ])("fails closed on %s: reads it as never", (_label, value) => {
    const schema = z.boolean().meta({ [USAGE_META_KEY]: value } as never);

    expect(readUsageMeta(schema)).toEqual({ kind: "never" });
  });

  it("makes a misspelt helper or a forged directive a compile error", () => {
    // Never called: the body exists for the type checker, which `pnpm typecheck` runs over this file.
    const compileOnly = (): UsageDirective => {
      // @ts-expect-error -- there is no such helper
      usageMeta.nevr();
      // @ts-expect-error -- a literal cannot carry the brand only the helpers' directives have
      const forged: UsageDirective = { kind: "never" };

      return forged;
    };

    expect(compileOnly).toBeTypeOf("function");
  });

  it("honours a well-formed hand-written directive only as far as it narrows or names slugs", () => {
    const handWritten = z.string().meta({ [USAGE_META_KEY]: { kind: "closed-output", values: ["a"] } });

    expect(readUsageMeta(handWritten)).toEqual({ kind: "closed-output", values: ["a"] });
  });

  it("refuses a closed list given as a single value at compile time", () => {
    const compileOnly = (): void => {
      // @ts-expect-error -- closedOutput takes a list, not a single value
      usageMeta.closedOutput("always");
    };

    expect(compileOnly).toBeTypeOf("function");
  });
});
