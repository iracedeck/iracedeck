import { describe, expect, it } from "vitest";

import type { SimRouteTable } from "./commander.js";
import { SIM_INTENTS } from "./intents.js";
import type { SimState } from "./state.js";
import { goneSourceProblems, routeTableProblems, simState, stateProblems } from "./testing.js";

const table = Object.fromEntries(
  SIM_INTENTS.map((intent) => [intent, { method: "binding", binding: `key:${intent}` }]),
) as unknown as SimRouteTable;
const whole = simState({ car: { tractionControlOn: true, tractionControl1: 3 } });
const { car } = whole;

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
    expect(stateProblems(whole)).toEqual([]);
  });

  it("names what is not frozen, missing, unknown or no value", () => {
    const { tractionControl4: _, ...rest } = { ...car, tractionControl2: Number.NaN, dcAbs: 1 };

    expect(stateProblems({ ...whole, car: rest } as unknown as SimState)).toEqual([
      "the state is not frozen",
      '"car" is not frozen',
      '"car.tractionControl2" is NaN, not a value or null',
      '"car.dcAbs" is not in the contract',
      '"car.tractionControl4" is missing',
    ]);
  });

  it("looks into a list and an object", () => {
    const usedPerLap = Object.freeze([2.1, Number.NaN]);
    const gapAhead = { seconds: 1.2, laps: 0, trend: null };
    const state = simState({ fuel: { usedPerLap }, race: { gapAhead } });

    expect(stateProblems(state)).toEqual([
      '"race.gapAhead" is not frozen',
      '"fuel.usedPerLap.1" is NaN, not a value or null',
    ]);
  });
});

describe("simState", () => {
  it("is whole and frozen, with only what a test names set", () => {
    const state = simState({ replay: { speed: 0 } });

    expect(stateProblems(state)).toEqual([]);
    expect(state.replay).toMatchObject({ speed: 0, hasRace: null, isOnScreen: false });
    expect(state.car.tractionControl1).toBeNull();
  });
});

describe("goneSourceProblems", () => {
  const source = (current: () => SimState | null) => ({ current, subscribe: () => () => {} });

  it("wants null, not the last state and not a throw", () => {
    expect(goneSourceProblems(source(() => null))).toEqual([]);
    expect(goneSourceProblems(source(() => whole))).toHaveLength(1);
    expect(
      goneSourceProblems(
        source(() => {
          throw new Error("gone");
        }),
      ),
    ).toHaveLength(1);
  });
});
