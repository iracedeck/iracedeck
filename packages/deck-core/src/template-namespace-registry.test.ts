import { EMPTY_TEMPLATE_CONTEXT } from "@iracedeck/template-engine";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  _resetTemplateNamespaces,
  claimSimTemplateNamespaces,
  deckTemplateNamespaces,
  onTemplateNamespacesChange,
  registerTemplateNamespace,
  releaseSimTemplateNamespaces,
  simTemplateNamespaces,
} from "./template-namespace-registry.js";

const NAMESPACE = { context: EMPTY_TEMPLATE_CONTEXT };
const ANY_CASE = { context: EMPTY_TEMPLATE_CONTEXT, anyCase: true };

afterEach(() => {
  _resetTemplateNamespaces();
  releaseSimTemplateNamespaces();
});

describe("registerTemplateNamespace", () => {
  it("registers a namespace, and removes it with the function it returns", () => {
    const remove = registerTemplateNamespace("simhub", NAMESPACE);

    expect(deckTemplateNamespaces().get("simhub")).toBe(NAMESPACE);

    remove();
    expect(deckTemplateNamespaces().size).toBe(0);
  });

  it("a remover called again leaves a later registration of the name alone", () => {
    const remove = registerTemplateNamespace("simhub", NAMESPACE);
    remove();
    const later = { context: EMPTY_TEMPLATE_CONTEXT };
    registerTemplateNamespace("simhub", later);
    remove();

    expect(deckTemplateNamespaces().get("simhub")).toBe(later);
  });

  it("a remover called again leaves the same namespace, registered again, alone", () => {
    const remove = registerTemplateNamespace("simhub", NAMESPACE);
    remove();
    registerTemplateNamespace("simhub", NAMESPACE);
    remove();

    expect(deckTemplateNamespaces().get("simhub")).toBe(NAMESPACE);

    _resetTemplateNamespaces();
    const removeLater = registerTemplateNamespace("simhub", NAMESPACE);
    _resetTemplateNamespaces();
    registerTemplateNamespace("simhub", NAMESPACE);
    removeLater();

    expect(deckTemplateNamespaces().get("simhub")).toBe(NAMESPACE);
  });

  it.each(["", "a.b", "1a", "a b"])("refuses %j, which no template can reach", (name) => {
    expect(() => registerTemplateNamespace(name, NAMESPACE)).toThrow(/cannot be a template namespace/);
  });

  it("refuses a name already registered", () => {
    registerTemplateNamespace("simhub", NAMESPACE);

    expect(() => registerTemplateNamespace("simhub", NAMESPACE)).toThrow(/clashes/);
  });

  it("refuses a name the sim answers", () => {
    claimSimTemplateNamespaces(["self"]);

    expect(() => registerTemplateNamespace("self", NAMESPACE)).toThrow(/the sim answers/);
    expect(deckTemplateNamespaces().size).toBe(0);
  });

  it("tells names apart by case, unless one is matched in any case", () => {
    claimSimTemplateNamespaces(["self"]);
    registerTemplateNamespace("simhub", NAMESPACE);

    expect(() => registerTemplateNamespace("SimHub", NAMESPACE)).not.toThrow();
    expect(() => registerTemplateNamespace("SIMHUB", ANY_CASE)).toThrow(/clashes/);
    expect(() => registerTemplateNamespace("Self", ANY_CASE)).toThrow(/the sim answers/);

    registerTemplateNamespace("ird", ANY_CASE);
    expect(() => registerTemplateNamespace("IRD", NAMESPACE)).toThrow(/clashes/);
  });
});

describe("claimSimTemplateNamespaces", () => {
  it("holds the names until they are released", () => {
    claimSimTemplateNamespaces(["self", "telemetry"]);
    expect([...simTemplateNamespaces()]).toEqual(["self", "telemetry"]);

    releaseSimTemplateNamespaces();
    expect(simTemplateNamespaces().size).toBe(0);
  });

  it.each([
    ["a name no template can reach", ["self", "a.b"], /cannot be a template namespace/],
    ["a name listed twice", ["self", "self"], /twice/],
    ["a registered name", ["self", "simhub"], /clashes/],
    ["a name that differs only in case from one matched in any case", ["self", "IRD"], /clashes/],
  ])("refuses %s, and claims nothing", (_what, names, message) => {
    registerTemplateNamespace("simhub", NAMESPACE);
    registerTemplateNamespace("ird", ANY_CASE);

    expect(() => claimSimTemplateNamespaces(names)).toThrow(message);
    expect(simTemplateNamespaces().size).toBe(0);
  });
});

describe("onTemplateNamespacesChange", () => {
  it("hears a registration and a removal, until it is removed itself", () => {
    const listener = vi.fn();
    const stop = onTemplateNamespacesChange(listener);
    const remove = registerTemplateNamespace("simhub", NAMESPACE);

    expect(listener).toHaveBeenLastCalledWith("simhub", NAMESPACE);

    remove();
    expect(listener).toHaveBeenLastCalledWith("simhub", undefined);

    stop();
    registerTemplateNamespace("simhub", NAMESPACE);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("hears a reset", () => {
    registerTemplateNamespace("simhub", NAMESPACE);
    const listener = vi.fn();
    onTemplateNamespacesChange(listener);
    _resetTemplateNamespaces();

    expect(listener).toHaveBeenCalledExactlyOnceWith("simhub", undefined);
  });
});
