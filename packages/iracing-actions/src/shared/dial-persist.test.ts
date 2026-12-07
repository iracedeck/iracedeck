import { describe, expect, it } from "vitest";

import { dialPatchUpdate } from "./dial-persist.js";

describe("dialPatchUpdate", () => {
  it("merges the patch over the dial half, keeping every other key as stored", () => {
    const current = { unit: "l", mode: "toggle-fuel-fill", dial: { mode: "add-amount", stepSize: 5 } };

    expect(dialPatchUpdate({ mode: "fill-to" })(current)).toEqual({
      unit: "l",
      mode: "toggle-fuel-fill",
      dial: { mode: "fill-to", stepSize: 5 },
    });
  });

  it("never changes the record it is handed", () => {
    const current = Object.freeze({ dial: Object.freeze({ mode: "add-amount" }) });

    const next = dialPatchUpdate({ mode: "fill-to" })(current);

    expect(next).not.toBe(current);
    expect(current).toEqual({ dial: { mode: "add-amount" } });
  });

  it("leaves unset keys unset, so they keep following the schema's defaults", () => {
    const next = dialPatchUpdate({ setting: "rr-spring" })({ setting: "differential-preload", dial: {} });

    expect(next).toEqual({ setting: "differential-preload", dial: { setting: "rr-spring" } });
    expect(Object.keys(next?.dial as object)).toEqual(["setting"]);
  });

  it("builds the dial half when the record has none", () => {
    expect(dialPatchUpdate({ setting: "rr-spring" })({ setting: "differential-preload" })).toEqual({
      setting: "differential-preload",
      dial: { setting: "rr-spring" },
    });
  });

  it("writes onto an empty record", () => {
    expect(dialPatchUpdate({ rotation: "adjust-control" })({})).toEqual({ dial: { rotation: "adjust-control" } });
  });

  it.each([
    ["null", null],
    ["an array", ["adjust-control"]],
    ["a string", "select-control"],
    ["a number", 3],
  ])("treats a dial that is %s as empty", (_label, dial) => {
    expect(dialPatchUpdate({ rotation: "adjust-control" })({ keyStyle: "split", dial })).toEqual({
      keyStyle: "split",
      dial: { rotation: "adjust-control" },
    });
  });

  it("returns undefined when the record's dial already holds the patch", () => {
    const update = dialPatchUpdate({ mode: "fill-to" });

    expect(update({ unit: "l", dial: { mode: "fill-to", stepSize: 5 } })).toBeUndefined();
  });

  it("writes when only some of the patch's keys are already present", () => {
    const update = dialPatchUpdate({ mode: "fill-to", stepSize: 5 });

    expect(update({ dial: { mode: "fill-to", stepSize: 1 } })).toEqual({ dial: { mode: "fill-to", stepSize: 5 } });
  });

  it("does not count the same value at the top level as present in the dial", () => {
    // A keypad `mode` that happens to match is not the dial's.
    expect(dialPatchUpdate({ mode: "fill-to" })({ mode: "fill-to" })).toEqual({
      mode: "fill-to",
      dial: { mode: "fill-to" },
    });
  });
});
