import type { TelemetryData } from "@iracedeck/iracing-sdk";
import { describe, expect, it } from "vitest";

import { readCarState } from "./state-groups.js";

const NONE = {
  tractionControlOn: null,
  tractionControl1: null,
  tractionControl2: null,
  tractionControl3: null,
  tractionControl4: null,
};

describe("readCarState", () => {
  it("hands on each traction control as the car shows it, 0 included", () => {
    const telemetry = {
      dcTractionControl: 0,
      dcTractionControl2: 1.5,
      dcTractionControl3: 7,
      dcTractionControl4: 12,
    } as TelemetryData;

    expect(readCarState(telemetry)).toEqual({
      tractionControlOn: false,
      tractionControl1: 0,
      tractionControl2: 1.5,
      tractionControl3: 7,
      tractionControl4: 12,
    });
  });

  it("has traction control on while the first control is above 0", () => {
    expect(readCarState({ dcTractionControl: 1 } as TelemetryData).tractionControlOn).toBe(true);
  });

  it("is null for a control the car lacks, a reading that is no number, and no telemetry", () => {
    expect(readCarState({} as TelemetryData)).toEqual(NONE);
    expect(readCarState({ dcTractionControl: Number.NaN } as TelemetryData)).toEqual(NONE);
    expect(readCarState(null)).toEqual(NONE);
  });
});
