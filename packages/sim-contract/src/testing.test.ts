import { describe, expect, it } from "vitest";

import type { SimRouteTable } from "./commander.js";
import { SIM_INTENTS } from "./intents.js";
import type { SimState } from "./state.js";
import { goneSourceProblems, routeTableProblems, stateProblems } from "./testing.js";

const table = Object.fromEntries(
  SIM_INTENTS.map((intent) => [intent, { method: "binding", binding: `key:${intent}` }]),
) as unknown as SimRouteTable;
const car = {
  tractionControlOn: true,
  tractionControl1: 3,
  tractionControl2: null,
  tractionControl3: null,
  tractionControl4: null,
};
const freeze = (state: unknown): SimState => Object.freeze(state) as SimState;

describe("routeTableProblems", () => {
  it("finds none in a table that answers for every intent", () => {
    expect(routeTableProblems(table, (key) => key.startsWith("key:"))).toEqual([]);
  });

  it("names a missing answer, an unknown intent and an unknown binding", () => {
    const { "tractionControl.toggle": _, ...rest } = table;
    const broken = { ...rest, "tractionControl.fly": { method: "api" } } as unknown as SimRouteTable;

    expect(routeTableProblems(broken, (key) => key !== "key:tractionControl.slot1.increase")).toEqual([
      '"tractionControl.fly" is no intent',
      '"tractionControl.toggle" has no answer',
      expect.stringContaining('names the binding "key:tractionControl.slot1.increase"'),
    ]);
  });
});

describe("stateProblems", () => {
  it("finds none in a whole, frozen state", () => {
    expect(stateProblems(freeze({ car: Object.freeze(car) }))).toEqual([]);
  });

  it("names what is not frozen, missing, unknown or no value", () => {
    const { tractionControl4: _, ...rest } = { ...car, tractionControl2: Number.NaN, dcAbs: 1 };

    expect(stateProblems({ car: rest } as unknown as SimState)).toEqual([
      "the state is not frozen",
      '"car" is not frozen',
      '"car.tractionControl2" is NaN, not a value or null',
      '"car.dcAbs" is not in the contract',
      '"car.tractionControl4" is missing',
    ]);
  });

  it("looks into a list and an object, which the catalog has no entry for", () => {
    const wheels = [Object.freeze({ wear: 1 }), { wear: Number.NaN }];

    expect(stateProblems(freeze({ car: Object.freeze({ ...car, wheels }) }))).toEqual([
      '"car.wheels" is not frozen',
      '"car.wheels.1" is not frozen',
      '"car.wheels.1.wear" is NaN, not a value or null',
    ]);
  });
});

describe("goneSourceProblems", () => {
  const source = (current: () => SimState | null) => ({ current, subscribe: () => () => {} });

  it("wants null, not the last state and not a throw", () => {
    expect(goneSourceProblems(source(() => null))).toEqual([]);
    expect(goneSourceProblems(source(() => freeze({ car })))).toHaveLength(1);
    expect(
      goneSourceProblems(
        source(() => {
          throw new Error("gone");
        }),
      ),
    ).toHaveLength(1);
  });
});
