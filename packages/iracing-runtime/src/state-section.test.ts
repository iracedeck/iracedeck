import { describe, expect, it } from "vitest";

import { iracingProduct } from "./product.js";

describe("the Telemetry Snapshot's sections before iRacing's parts have started (#1387)", () => {
  // The real readers: no translator and no scenario engine exist here.
  it.each([
    ["sim", iracingProduct.sim.stateSection, "Sim state"],
    ["raceEngineer", iracingProduct.raceEngineer?.stateSection, "Race Engineer"],
  ])("%s says it is not initialized", (_name, section, row) => {
    const state = section?.read();

    expect(state).toEqual({ initialized: false });
    expect(section?.headline?.(state)).toEqual([[row, "not initialized"]]);
  });
});
