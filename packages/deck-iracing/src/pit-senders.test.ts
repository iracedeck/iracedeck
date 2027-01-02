import { SIM_INTENTS } from "@iracedeck/sim-contract";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { IRACING_ROUTES } from "./intent-routes.js";
import { PIT_SENDERS } from "./pit-senders.js";

const sim = vi.hoisted(() => ({ sent: [] as string[], answer: true }));

vi.mock("./sdk-singleton.js", () => ({
  getCommands: () => ({
    pit: new Proxy(
      {},
      {
        get: (_, command) => (value?: number) => {
          sim.sent.push(value === undefined ? String(command) : `${String(command)} ${value}`);

          return sim.answer;
        },
      },
    ),
  }),
  getController: () => ({
    getSessionInfo: () => ({
      DriverInfo: {
        DriverTires: [
          { TireIndex: 0, TireCompoundType: "Hard" },
          { TireIndex: 2, TireCompoundType: "Wet" },
        ],
      },
    }),
  }),
}));

const options = { origin: { contextId: "key" } };

beforeEach(() => {
  sim.sent = [];
  sim.answer = true;
});

describe("PIT_SENDERS", () => {
  it("has a sender for every pit intent no binding carries out", () => {
    const own = SIM_INTENTS.filter((intent) => intent.startsWith("pit.") && IRACING_ROUTES[intent].method === "api");

    expect(Object.keys(PIT_SENDERS)).toEqual(own);
  });

  it.each([
    ["pit.clearAll", "clear"],
    ["pit.requestRefuel", "fuel 0"],
    ["pit.cancelRefuel", "clearFuel"],
    ["pit.clearTires", "clearTires"],
    ["pit.requestTearoff", "windshield"],
    ["pit.cancelTearoff", "clearWindshield"],
    ["pit.requestFastRepair", "fastRepair"],
    ["pit.cancelFastRepair", "clearFastRepair"],
  ] as const)("sends %s as %s", (intent, command) => {
    expect(PIT_SENDERS[intent]()).toBe("sent");
    expect(sim.sent).toEqual([command]);

    sim.answer = false;
    expect(PIT_SENDERS[intent]()).toBe("not-sent");
  });

  it("asks for whole litres", () => {
    expect(PIT_SENDERS["pit.setRefuelAmount"]({ ...options, value: 41.6 })).toBe("sent");
    expect(sim.sent).toEqual(["fuel 42"]);
  });

  it("brings the amount down before it takes the refuel off, as iRacing keeps the amount", () => {
    expect(PIT_SENDERS["pit.setRefuelAmount"]({ ...options, value: 0 })).toBe("sent");
    expect(sim.sent).toEqual(["fuel 1", "clearFuel"]);
  });

  it("sends no amount that is no number", () => {
    expect(PIT_SENDERS["pit.setRefuelAmount"]({ ...options, value: Number.NaN })).toBe("not-sent");
    expect(sim.sent).toEqual([]);
  });

  it("asks for tires by iRacing's own index", () => {
    expect(PIT_SENDERS["pit.setTireCompound"]({ ...options, value: "Wet" })).toBe("sent");
    expect(sim.sent).toEqual(["tireCompound 2"]);
  });

  it("sends nothing for tires the car has none of", () => {
    expect(PIT_SENDERS["pit.setTireCompound"]({ ...options, value: "Soft" })).toBe("not-sent");
    expect(sim.sent).toEqual([]);
  });
});
