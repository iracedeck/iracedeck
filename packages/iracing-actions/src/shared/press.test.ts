import type { ModeNeeds } from "@iracedeck/deck-core";
import { all, bySetting, one } from "@iracedeck/sim-contract";
import { describe, expect, it } from "vitest";

import { pressOf, turnOf } from "./press.js";

const keybind = (binding: Record<string, unknown>): ModeNeeds =>
  ({ method: "keybind", binding }) as unknown as ModeNeeds;

describe("pressOf", () => {
  it.each([
    ["the intent of a mode with one", one("view.lookLeft"), {}, { intent: "view.lookLeft" }],
    [
      "the intent the settings pick",
      bySetting("direction", { next: "timing.nextDelta", previous: "timing.previousDelta" }),
      { direction: "previous" },
      { intent: "timing.previousDelta" },
    ],
    ["a binding only this sim has", keybind({ key: "blackBoxFuel" }), {}, { binding: "blackBoxFuel" }],
    [
      "the binding the settings pick",
      keybind({ keyBy: { setting: "direction", map: { increase: "up", decrease: "down" } } }),
      { direction: "decrease" },
      { binding: "down" },
    ],
  ])("is %s", (_case, needs, settings, press) => {
    expect(pressOf(needs, settings)).toEqual(press);
  });

  it.each([
    ["a mode that needs nothing", null, {}],
    ["no mode at all", undefined, {}],
    ["one that needs two things at once", all("timing.nextDelta", "timing.previousDelta"), {}],
    ["one that needs two bindings at once", keybind({ keys: ["up", "down"] }), {}],
    ["a setting it has nothing for", bySetting("direction", { next: "timing.nextDelta" }), { direction: "up" }],
  ])("is nothing for %s", (_case, needs, settings) => {
    expect(pressOf(needs, settings)).toBeNull();
  });
});

describe("turnOf", () => {
  it("is the first of the two clockwise, and the second the other way", () => {
    const intents = all("timing.nextDelta", "timing.previousDelta");
    const bindings = keybind({ keys: ["up", "down"] });

    expect([true, false].map((isClockwise) => turnOf(intents, isClockwise))).toEqual([
      { intent: "timing.nextDelta" },
      { intent: "timing.previousDelta" },
    ]);
    expect([true, false].map((isClockwise) => turnOf(bindings, isClockwise))).toEqual([
      { binding: "up" },
      { binding: "down" },
    ]);
  });

  it("is nothing for a command that has no two ways", () => {
    expect(turnOf(one("view.recenter"), true)).toBeNull();
    expect(turnOf(undefined, true)).toBeNull();
  });
});
