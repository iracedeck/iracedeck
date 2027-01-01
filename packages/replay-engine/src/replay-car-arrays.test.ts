import { REPLAY_LIVE_EDGE_MAX_FRAMES, type TelemetryData } from "@iracedeck/iracing-sdk";
import { describe, expect, it } from "vitest";

import { areCarArraysOnScreen } from "./replay-car-arrays.js";

describe("areCarArraysOnScreen", () => {
  const reading = (isSavedReplay: boolean, telemetry: TelemetryData | null, isOnScreen = true) => ({
    isSavedReplay,
    isOnScreen,
    telemetry,
  });

  it("trusts a saved replay wherever the cursor is", () => {
    expect(areCarArraysOnScreen(reading(true, { ReplayFrameNumEnd: 500_000 } as TelemetryData))).toBe(true);
    expect(areCarArraysOnScreen(reading(true, null))).toBe(true);
  });

  it(`trusts an in-session replay only within ${REPLAY_LIVE_EDGE_MAX_FRAMES} frames of the end of the tape`, () => {
    expect(REPLAY_LIVE_EDGE_MAX_FRAMES).toBe(120);
    expect(areCarArraysOnScreen(reading(false, { ReplayFrameNumEnd: 0 } as TelemetryData))).toBe(true);
    expect(areCarArraysOnScreen(reading(false, { ReplayFrameNumEnd: 120 } as TelemetryData))).toBe(true);
    expect(areCarArraysOnScreen(reading(false, { ReplayFrameNumEnd: 121 } as TelemetryData))).toBe(false);
    expect(areCarArraysOnScreen(reading(false, { ReplayFrameNumEnd: 1_201 } as TelemetryData))).toBe(false);
    expect(areCarArraysOnScreen(reading(false, { ReplayFrameNumEnd: -1 } as TelemetryData))).toBe(false);
    expect(areCarArraysOnScreen(reading(false, {} as TelemetryData))).toBe(false);
    expect(areCarArraysOnScreen(reading(false, null))).toBe(false);
  });

  it("trusts the arrays outside a replay, where they are the live field on screen (#1806)", () => {
    // Whatever the tape's end reads live: the arrays are not a replay's at all.
    expect(areCarArraysOnScreen(reading(false, { ReplayFrameNumEnd: 1_201 } as TelemetryData, false))).toBe(true);
    expect(areCarArraysOnScreen(reading(false, {} as TelemetryData, false))).toBe(true);
  });
});
