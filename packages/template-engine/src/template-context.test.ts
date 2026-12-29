import { describe, expect, it } from "vitest";

import { EMPTY_TEMPLATE_CONTEXT, templateContextFromMaps } from "./template-context.js";

describe("EMPTY_TEMPLATE_CONTEXT", () => {
  it("is empty and frozen, so a shared fallback cannot be mutated by one consumer", () => {
    expect(Object.isFrozen(EMPTY_TEMPLATE_CONTEXT)).toBe(true);
    expect(EMPTY_TEMPLATE_CONTEXT.display("self.name")).toBeUndefined();
    expect(EMPTY_TEMPLATE_CONTEXT.raw("self.name")).toEqual({ found: false });
    expect(EMPTY_TEMPLATE_CONTEXT.display("constructor")).toBeUndefined();
    expect(EMPTY_TEMPLATE_CONTEXT.raw("toString")).toEqual({ found: false });
  });
});

describe("templateContextFromMaps", () => {
  it("answers full paths from each map, own keys only", () => {
    const context = templateContextFromMaps({ "a.b": "1.50" }, { "a.b": 1.5 });

    expect(context.display("a.b")).toBe("1.50");
    expect(context.raw("a.b")).toEqual({ found: true, value: 1.5 });
    expect(context.display("constructor")).toBeUndefined();
    expect(context.raw("constructor")).toEqual({ found: false });
  });
});
