import { carState, createFakeStateSource } from "@iracedeck/sim-contract/testing";
import { afterEach, describe, expect, it } from "vitest";

import { withSimState } from "./sim-state-wrapper.js";
import { _resetSimState, initializeSimState } from "./sim-state.js";
import type { IDeckActionHandler } from "./types.js";

const MEMBERS = [
  "keyPressShape",
  "dialPressShape",
  "touchPressShape",
  "onWillAppear",
  "onWillDisappear",
  "onDidReceiveSettings",
  "onSendToPlugin",
  "onKeyDown",
  "onKeyUp",
  "onDialDown",
  "onDialUp",
  "onDialRotate",
  "onTouchTap",
] as const satisfies readonly (keyof IDeckActionHandler)[];

type AnyMember = (ev: object) => unknown;

afterEach(() => _resetSimState());

describe("withSimState", () => {
  it.each(MEMBERS)("hands %s the event with the state of that moment, on the handler itself", (member) => {
    const source = createFakeStateSource();
    const seen: { event: Record<string, unknown>; self: unknown }[] = [];
    const answer = Promise.resolve();
    const handler = {
      [member](this: unknown, event: Record<string, unknown>) {
        seen.push({ event, self: this });

        return answer;
      },
    };
    const wrapped = withSimState(handler as unknown as IDeckActionHandler);
    const event = Object.freeze({ action: { id: "key" }, payload: { settings: {} }, isSuperseded: () => true });
    const state = Object.freeze({ car: carState({ tractionControl1: 3 }) });

    initializeSimState(source);

    expect((wrapped[member] as AnyMember)(event)).toBe(answer);

    source.set(state);
    (wrapped[member] as AnyMember)(event);

    expect(seen.map(({ event: { ird } }) => ird)).toEqual([null, state]);
    expect(seen[1].event).toEqual({ ...event, ird: state });
    expect(seen[1].self).toBe(handler);
  });

  it("has only the members the handler has", () => {
    const wrapped = withSimState({ onKeyDown: async () => {} });

    expect(Object.entries(wrapped).filter(([, member]) => member !== undefined)).toEqual([
      ["onKeyDown", expect.any(Function)],
    ]);
  });

  it("lets a throw through", () => {
    const wrapped = withSimState({
      onKeyDown: () => {
        throw new Error("broken");
      },
    });

    expect(() => wrapped.onKeyDown!({} as never)).toThrow("broken");
  });
});
