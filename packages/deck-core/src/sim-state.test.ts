import { createFakeStateSource, simState } from "@iracedeck/sim-contract/testing";
import { afterEach, describe, expect, it, vi } from "vitest";

import { subscribeTemplateRefresh, unsubscribeTemplateRefresh } from "./sim-connection.js";
import { _resetSimState, getSimState, initializeSimState, onSimStateChange } from "./sim-state.js";
import { _resetTemplateNamespaces, registerTemplateNamespace } from "./template-namespace-registry.js";

afterEach(() => _resetSimState());

describe("the installed sim state", () => {
  it("is null before a source is installed, and the source's own object after", () => {
    const state = simState();

    expect(getSimState()).toBeNull();

    initializeSimState(createFakeStateSource(state));

    expect(getSimState()).toBe(state);
  });

  it("refuses a second source", () => {
    initializeSimState(createFakeStateSource());

    expect(() => initializeSimState(createFakeStateSource())).toThrow("already initialized");
  });

  it("makes a subscription that came before the source, and ends it like any other", () => {
    const source = createFakeStateSource();
    const early = vi.fn();
    const ended = vi.fn();
    const endEarly = onSimStateChange(early);

    onSimStateChange(ended)();
    initializeSimState(source);
    source.set(simState());

    expect(early).toHaveBeenCalledTimes(1);
    expect(ended).not.toHaveBeenCalled();

    endEarly();
    source.set(null);

    expect(early).toHaveBeenCalledTimes(1);
    expect(source.listenerCount()).toBe(0);
  });

  it("subscribes on the source once there is one", () => {
    const source = createFakeStateSource();
    const listener = vi.fn();

    initializeSimState(source);

    const end = onSimStateChange(listener);

    source.set(null);
    end();
    source.set(null);

    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("is there for the text on screen that its installing refreshes", () => {
    const state = simState();
    const seen: unknown[] = [];

    subscribeTemplateRefresh("title", () => seen.push(getSimState()));
    initializeSimState(createFakeStateSource(state));
    unsubscribeTemplateRefresh("title");

    expect(seen).toEqual([state]);
  });

  it("is not installed when its template names are taken, so it can be again", () => {
    registerTemplateNamespace("ird", { context: { display: () => undefined, raw: () => ({ found: false }) } });

    expect(() => initializeSimState(createFakeStateSource(simState()))).toThrow("ird");
    expect(getSimState()).toBeNull();

    _resetTemplateNamespaces();
    initializeSimState(createFakeStateSource(simState()));

    expect(getSimState()).not.toBeNull();
  });
});
