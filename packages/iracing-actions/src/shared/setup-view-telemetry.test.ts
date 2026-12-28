import { DisplayUnits } from "@iracedeck/iracing-sdk";
import { describe, expect, it } from "vitest";

import { readingOf } from "./setup-view-telemetry.js";
import { NO_READING } from "./setup-view.js";

describe("readingOf", () => {
  it("reads the field a View shows, and the one an adjustment's own View shows", () => {
    expect(readingOf("view-tc-slot-2", { dcTractionControl2: 5 }).value).toBe(5);
    expect(readingOf("tc-slot-2", { dcTractionControl2: 5 }).value).toBe(5);
  });

  it("has no value without telemetry, on a car without the field, or for a mode that shows none", () => {
    expect(readingOf("view-brake-bias", null)).toBe(NO_READING);
    expect(readingOf("view-brake-bias", undefined)).toBe(NO_READING);
    expect(readingOf("view-brake-bias", { dcTractionControl: 3 }).value).toBeNull();
    expect(readingOf("boost-level", { dcTractionControl: 3 })).toBe(NO_READING);
  });

  it("has no value for a spring the car doesn't report (one-sided SRX case, #953)", () => {
    expect(readingOf("view-lr-spring-offset", { dpWeightJackerRight: 157 }).value).toBeNull();
  });

  it("follows iRacing's display units, metric until it has said", () => {
    expect(readingOf("view-lr-spring-offset", { dpWeightJackerLeft: 1 }).unitSystem).toBe("metric");
    expect(
      readingOf("view-lr-spring-offset", { dpWeightJackerLeft: 1, DisplayUnits: DisplayUnits.Metric }).unitSystem,
    ).toBe("metric");
    expect(
      readingOf("view-lr-spring-offset", { dpWeightJackerLeft: 1, DisplayUnits: DisplayUnits.English }).unitSystem,
    ).toBe("imperial");
  });

  it("lets the key's own units win over iRacing's", () => {
    const telemetry = { dpWeightJackerLeft: 1, DisplayUnits: DisplayUnits.English };

    expect(readingOf("view-lr-spring-offset", telemetry, "metric").unitSystem).toBe("metric");
    expect(readingOf("view-lr-spring-offset", telemetry, "auto").unitSystem).toBe("imperial");
  });
});
