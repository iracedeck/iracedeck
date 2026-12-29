import { describe, expect, it } from "vitest";

import * as barrel from "./index.js";
import * as testing from "./testing.js";

describe("deck-iracing's testing entry (#1375)", () => {
  it("carries what a test that mocks the barrel needs for real, and no more", () => {
    expect(Object.keys(testing).sort()).toEqual(["COMMAND_PROGRESS", "fuelToDisplayUnits", "reportFailedPress"]);
    expect(testing.fuelToDisplayUnits).toBe(barrel.fuelToDisplayUnits);
    // Only the commander uses it in production.
    expect(barrel).not.toHaveProperty("COMMAND_PROGRESS");
  });
});
