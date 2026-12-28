import { keybindAnyKeys } from "@iracedeck/deck-core";
import { all, any, bySetting, one, SIM_INTENTS, type SimIntent, type SimRouteTable } from "@iracedeck/sim-contract";
import { describe, expect, it } from "vitest";

import { describeCommands, describeModes } from "./describe-commands.js";

const UP = "tractionControl.slot1.increase";
const DOWN = "tractionControl.slot1.decrease";

/** A sim that binds every intent under its own name, but for what `others` says. */
const routes = (others: Partial<SimRouteTable> = {}): SimRouteTable =>
  ({
    ...Object.fromEntries(SIM_INTENTS.map((intent) => [intent, { method: "binding", binding: `key ${intent}` }])),
    ...others,
  }) as SimRouteTable;

const both = (method: "api" | "chat" | "none"): SimRouteTable => routes({ [UP]: { method }, [DOWN]: { method } });

describe("describeCommands", () => {
  it("names the bindings in the shape each kind has in the file", () => {
    const up = `key ${UP}`;
    const down = `key ${DOWN}`;

    expect(describeCommands(one(UP), routes())).toEqual({ method: "keybind", binding: { scope: "global", key: up } });
    expect(describeCommands(all(UP, DOWN), routes())).toEqual({
      method: "keybind",
      binding: { scope: "global", keys: [up, down] },
    });
    expect(describeCommands(any(UP, DOWN), routes())).toEqual({
      method: "keybind",
      binding: { scope: "global", keys: [up, down], require: "any" },
    });
    expect(describeCommands(bySetting("direction", { increase: UP, decrease: DOWN }), routes())).toEqual({
      method: "keybind",
      binding: { scope: "global", keyBy: { setting: "direction", map: { increase: up, decrease: down } } },
    });
  });

  it("names the method alone for a sim that needs no binding", () => {
    expect(describeCommands(all(UP, DOWN), both("api"))).toEqual({ method: "api" });
    expect(describeCommands(one(UP), both("chat"))).toEqual({ method: "chat" });
  });

  it("refuses a mode whose commands go different ways, and one with none", () => {
    expect(() => describeCommands(all(UP, DOWN), routes({ [UP]: { method: "api" } }))).toThrow("api, binding");
    expect(() => describeCommands(all(...([] as SimIntent[])), routes())).toThrow();
  });
});

describe("describeModes", () => {
  it("leaves out a mode the sim can't carry out", () => {
    const modes = { up: one(UP), toggle: one("tractionControl.toggle") };

    expect(Object.keys(describeModes(modes, routes({ [UP]: { method: "none" } })))).toEqual(["toggle"]);
  });

  it("keeps a mode's own descriptor, for what only one sim has", () => {
    const own = keybindAnyKeys(["blackBoxLap", "blackBoxFuel"]);

    expect(describeModes({ own, up: one(UP) }, both("api"))).toEqual({ own, up: { method: "api" } });
  });
});
