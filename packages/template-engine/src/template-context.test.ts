import { describe, expect, it, vi } from "vitest";

import {
  combineTemplateContexts,
  EMPTY_TEMPLATE_CONTEXT,
  isTemplateNamespaceName,
  namespacedContext,
  templateContextFromMaps,
} from "./template-context.js";
import { resolveTemplate } from "./template-resolver.js";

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

describe("isTemplateNamespaceName", () => {
  it.each(["self", "track_ahead", "sessionInfo", "_x", "a1"])("accepts %j", (name) => {
    expect(isTemplateNamespaceName(name)).toBe(true);
  });

  it.each(["", "a.b", "1a", "a-b", "a b", "ä", "a\n"])("refuses %j", (name) => {
    expect(isTemplateNamespaceName(name)).toBe(false);
  });
});

describe("namespacedContext", () => {
  const namespaces = { a: templateContextFromMaps({ "b.c": "1.50" }, { "b.c": 1.5 }) };
  const context = namespacedContext((name) =>
    Object.hasOwn(namespaces, name) ? namespaces[name as keyof typeof namespaces] : undefined,
  );

  it("hands the namespace the rest of the path", () => {
    expect(context.display("a.b.c")).toBe("1.50");
    expect(context.raw("a.b.c")).toEqual({ found: true, value: 1.5 });
  });

  it.each(["a", "nope.b.c", "constructor.name", "__proto__.x", "a.constructor", ""])("has nothing at %j", (path) => {
    expect(context.display(path)).toBeUndefined();
    expect(context.raw(path)).toEqual({ found: false });
  });
});

describe("combineTemplateContexts", () => {
  /** A source over `values`, keyed by full path, with its thunk as a spy. */
  function source(values: Record<string, string>, anyCase?: string[]) {
    return {
      namespaces: new Set(Object.keys(values).map((path) => path.split(".")[0])),
      ...(anyCase ? { anyCase: new Set(anyCase) } : {}),
      context: vi.fn(() => templateContextFromMaps(values, values)),
    };
  }

  it("routes a full path to the source that names its namespace", () => {
    const context = combineTemplateContexts([source({ "a.x": "1" }), source({ "b.x": "2" })]);

    expect(context.display("a.x")).toBe("1");
    expect(context.raw("b.x")).toEqual({ found: true, value: "2" });
  });

  it.each(["c.x", "a", "constructor.name", "A.x"])("has nothing at %j", (path) => {
    const context = combineTemplateContexts([source({ "a.x": "1" })]);

    expect(context.display(path)).toBeUndefined();
    expect(context.raw(path)).toEqual({ found: false });
  });

  it("asks a source for its context once, and only when a lookup reaches it", () => {
    const a = source({ "a.x": "1", "a.y": "2" });
    const b = source({ "b.x": "3" });
    const context = combineTemplateContexts([a, b]);

    expect(a.context).not.toHaveBeenCalled();
    context.display("a.x");
    context.raw("a.y");
    context.display("a.nope");

    expect(a.context).toHaveBeenCalledOnce();
    expect(b.context).not.toHaveBeenCalled();
  });

  it("answers nothing for a source without a context, asking it once", () => {
    const none = { namespaces: new Set(["a"]), context: vi.fn(() => null) };
    const context = combineTemplateContexts([none]);

    expect(context.display("a.x")).toBeUndefined();
    expect(context.raw("a.x")).toEqual({ found: false });
    expect(none.context).toHaveBeenCalledOnce();
  });

  it("reaches a namespace matched in any case however it is typed, and hands it the path as typed", () => {
    const answer = {
      display: vi.fn((path: string) => path),
      raw: vi.fn((path: string) => ({ found: true, value: path })),
    };
    const context = combineTemplateContexts([
      { namespaces: new Set(["ird"]), anyCase: new Set(["ird"]), context: () => answer },
      source({ "self.name": "Player" }),
    ]);

    expect(resolveTemplate("{{ird.a.B}} {{IRD.a.b}} {{= Ird.A.b }} [{{Self.name}}]", context)).toBe(
      "ird.a.B IRD.a.b Ird.A.b []",
    );
  });

  it("refuses two sources with one namespace", () => {
    expect(() => combineTemplateContexts([source({ "a.x": "1" }), source({ "a.y": "2" })])).toThrow(/"a"/);
  });

  it("refuses a name that differs only in case from one matched in any case, in either order", () => {
    const any = source({ "ird.x": "1" }, ["ird"]);
    const exact = source({ "IRD.x": "2" });

    expect(() => combineTemplateContexts([any, exact])).toThrow(/only in case/);
    expect(() => combineTemplateContexts([exact, any])).toThrow(/only in case/);
    expect(() => combineTemplateContexts([source({ "a.x": "1" }), source({ "A.x": "2" })])).not.toThrow();
  });

  it("lets a throw through", () => {
    const boom = () => {
      throw new Error("boom");
    };

    expect(() => combineTemplateContexts([{ namespaces: new Set(["a"]), context: boom }]).display("a.x")).toThrow(
      "boom",
    );
    expect(() =>
      combineTemplateContexts([{ namespaces: new Set(["a"]), context: () => ({ display: boom, raw: boom }) }]).raw(
        "a.x",
      ),
    ).toThrow("boom");
  });
});
