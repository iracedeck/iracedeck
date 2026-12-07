import { describe, expect, it } from "vitest";

import { dialPatchUpdate } from "./dial-persist.js";

// The values each key accepts, as a surface hands them from its schema.
const MODES = ["add-amount", "fill-to"];
const SETTINGS = ["differential-preload", "front-arb", "rear-arb", "lr-spring", "rr-spring"];
const ROTATIONS = ["boxes", "select-control", "adjust-control"];
const STEPS = [1, 2, 5];

const spring = (from: string, to: string) => ({ from, to, accepts: SETTINGS });
const rotation = (from: string, to: string) => ({ from, to, accepts: ROTATIONS });

describe("dialPatchUpdate", () => {
  const toFillTo = { mode: { from: "add-amount", to: "fill-to", accepts: MODES } };

  it("merges the patch over the dial half, keeping every other key as stored", () => {
    const current = { unit: "l", mode: "toggle-fuel-fill", dial: { mode: "add-amount", stepSize: 5 } };

    expect(dialPatchUpdate(toFillTo)(current)).toEqual({
      unit: "l",
      mode: "toggle-fuel-fill",
      dial: { mode: "fill-to", stepSize: 5 },
    });
  });

  it("never changes the record it is handed", () => {
    const current = Object.freeze({ dial: Object.freeze({ mode: "add-amount" }) });

    const next = dialPatchUpdate(toFillTo)(current);

    expect(next).not.toBe(current);
    expect(current).toEqual({ dial: { mode: "add-amount" } });
  });

  it("leaves unset keys unset, so they keep following the schema's defaults", () => {
    const next = dialPatchUpdate({ setting: spring("lr-spring", "rr-spring") })({
      setting: "differential-preload",
      dial: { setting: "lr-spring" },
    });

    expect(next).toEqual({ setting: "differential-preload", dial: { setting: "rr-spring" } });
    expect(Object.keys(next?.dial as object)).toEqual(["setting"]);
  });

  it("writes an unset key, whatever the gesture read as its from", () => {
    const update = dialPatchUpdate({ setting: spring("differential-preload", "lr-spring") });

    expect(update({ setting: "differential-preload", dial: {} })).toEqual({
      setting: "differential-preload",
      dial: { setting: "lr-spring" },
    });
    expect(update({ dial: { setting: undefined } })).toEqual({ dial: { setting: "lr-spring" } });
  });

  it("builds the dial half when the record has none", () => {
    expect(dialPatchUpdate({ setting: spring("lr-spring", "rr-spring") })({ setting: "front-arb" })).toEqual({
      setting: "front-arb",
      dial: { setting: "rr-spring" },
    });
  });

  it("writes onto an empty record", () => {
    expect(dialPatchUpdate({ rotation: rotation("select-control", "adjust-control") })({})).toEqual({
      dial: { rotation: "adjust-control" },
    });
  });

  it.each([
    ["null", null],
    ["an array", ["adjust-control"]],
    ["a string", "select-control"],
    ["a number", 3],
  ])("treats a dial that is %s as empty", (_label, dial) => {
    const update = dialPatchUpdate({ rotation: rotation("select-control", "adjust-control") });

    expect(update({ keyStyle: "split", dial })).toEqual({ keyStyle: "split", dial: { rotation: "adjust-control" } });
  });

  it("returns undefined when the record's dial already holds the patch", () => {
    expect(dialPatchUpdate(toFillTo)({ unit: "l", dial: { mode: "fill-to", stepSize: 5 } })).toBeUndefined();
  });

  it("writes when only some of the patch's keys are already present", () => {
    const update = dialPatchUpdate({
      mode: { from: "add-amount", to: "fill-to", accepts: MODES },
      stepSize: { from: 1, to: 5, accepts: STEPS },
    });

    expect(update({ dial: { mode: "fill-to", stepSize: 1 } })).toEqual({ dial: { mode: "fill-to", stepSize: 5 } });
  });

  it("does not count the same value at the top level as present in the dial", () => {
    // A keypad `mode` that happens to match is not the dial's.
    expect(dialPatchUpdate(toFillTo)({ mode: "fill-to" })).toEqual({ mode: "fill-to", dial: { mode: "fill-to" } });
  });

  describe("a newer choice of the same key (#1929)", () => {
    const toRearSpring = { setting: spring("lr-spring", "rr-spring") };

    it("yields when the key holds a third value: a newer PI choice is not overwritten", () => {
      expect(dialPatchUpdate(toRearSpring)({ setting: "front-arb", dial: { setting: "rear-arb" } })).toBeUndefined();
    });

    it("writes when the key still holds the value the gesture read", () => {
      expect(dialPatchUpdate(toRearSpring)({ dial: { setting: "lr-spring", units: "metric" } })).toEqual({
        dial: { setting: "rr-spring", units: "metric" },
      });
    });

    it("writes nothing when the key already holds the gesture's value", () => {
      expect(dialPatchUpdate(toRearSpring)({ dial: { setting: "rr-spring" } })).toBeUndefined();
    });

    it("yields a whole multi-key patch when any one key holds a third value", () => {
      const update = dialPatchUpdate({
        mode: { from: "add-amount", to: "fill-to", accepts: MODES },
        stepSize: { from: 1, to: 5, accepts: STEPS },
      });

      expect(update({ dial: { mode: "add-amount", stepSize: 2 } })).toBeUndefined();
      expect(update({ dial: { mode: "fill-to", stepSize: 2 } })).toBeUndefined();
      expect(update({ dial: { mode: "add-amount", stepSize: 1 } })).toEqual({ dial: { mode: "fill-to", stepSize: 5 } });
    });

    it.each([
      ['""', ""],
      ["an unknown value", "lf-mystery"],
      ["null", null],
      ["undefined", undefined],
    ])("writes over a key holding %s, which the dial does not accept", (_label, stored) => {
      // The surface parses such a value as the key's default, so yielding to it
      // would make every gesture on the dial yield forever.
      expect(dialPatchUpdate(toRearSpring)({ dial: { setting: stored, units: "auto" } })).toEqual({
        dial: { setting: "rr-spring", units: "auto" },
      });
    });

    it("yields to every accepted third value, and only those", () => {
      const update = dialPatchUpdate({ rotation: rotation("select-control", "adjust-control") });

      expect(update({ dial: { rotation: "boxes" } })).toBeUndefined();
      expect(update({ dial: { rotation: "cycle-everything" } })).toEqual({ dial: { rotation: "adjust-control" } });
    });
  });
});
