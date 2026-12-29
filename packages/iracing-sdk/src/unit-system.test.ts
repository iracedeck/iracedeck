import { DisplayUnits } from "@iracedeck/iracing-native";
import { describe, expect, it } from "vitest";

import { unitSystemOf } from "./unit-system.js";

describe("unitSystemOf (#1662)", () => {
  it("maps Metric to the metric unit system", () => {
    expect(unitSystemOf(DisplayUnits.Metric)).toBe("metric");
    expect(unitSystemOf(1)).toBe("metric");
  });

  it("maps English to the imperial unit system", () => {
    expect(unitSystemOf(DisplayUnits.English)).toBe("imperial");
    expect(unitSystemOf(0)).toBe("imperial");
  });

  it("maps an unknown or undefined value to imperial, as every DisplayUnits function treats it", () => {
    expect(unitSystemOf(undefined)).toBe("imperial");
    expect(unitSystemOf(7)).toBe("imperial");
  });
});
