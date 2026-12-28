import { silentLogger } from "@iracedeck/logger";
import { SIM_INTENTS } from "@iracedeck/sim-contract";
import { routeTableProblems } from "@iracedeck/sim-contract/testing";
import { describe, expect, it, vi } from "vitest";

import { IRACING_ROUTES } from "./intent-routes.js";
import { createIracingCommander } from "./iracing-commander.js";

const tap = vi.hoisted(() => vi.fn<(key: string) => Promise<boolean>>(async () => true));

vi.mock("@iracedeck/deck-core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@iracedeck/deck-core")>();

  real.initializeBindingDispatcher();
  vi.spyOn(real.getBindingDispatcher(), "tap").mockImplementation((binding) => tap(binding));

  return real;
});

describe("iRacing's commander", () => {
  it("answers for every intent", () => {
    expect(routeTableProblems(IRACING_ROUTES, () => true)).toEqual([]);
  });

  it.each(SIM_INTENTS)("sends %s by its route", async (intent) => {
    const commander = createIracingCommander(silentLogger);

    expect(commander.routeOf(intent)).toBe(IRACING_ROUTES[intent]);
    expect(await commander.send(intent, { origin: { contextId: "key" } })).toBe("sent");
    expect(tap).toHaveBeenLastCalledWith(IRACING_ROUTES[intent].binding);
  });
});
