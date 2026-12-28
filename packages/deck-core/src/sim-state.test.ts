import { carState, createFakeStateSource } from "@iracedeck/sim-contract/testing";
import { afterEach, describe, expect, it, vi } from "vitest";

import { _resetSimState, getSimState, initializeSimState, onSimStateChange } from "./sim-state.js";

afterEach(() => _resetSimState());

describe("the installed sim state", () => {
  it("is null before a source is installed, and the source's own object after", () => {
    const state = Object.freeze({ car: carState() });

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
    source.set({ car: carState() });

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
});
