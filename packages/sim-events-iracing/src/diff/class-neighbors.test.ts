import type { TelemetryData } from "@iracedeck/iracing-sdk";
import { createClassNeighborsState, NEIGHBOR_SETTLE_SECONDS } from "@iracedeck/race-model";
import { describe, expect, it, vi } from "vitest";

import { type ClassNeighborsContext, diffClassNeighbors } from "./class-neighbors.js";

describe("diffClassNeighbors", () => {
  it("offers both cars on the next tick when reading one of them threw", () => {
    const state = createClassNeighborsState();
    const readFirstName = vi.fn((carIdx: number): string | null => `Driver ${carIdx}`);
    const tick = (sessionTime: number) => {
      const emit = vi.fn();
      const progressTick = { progress: [3.5, 3.6, 3.4], traces: [], sessionTime };

      diffClassNeighbors(
        state,
        {} as TelemetryData,
        {
          progressTick: progressTick as unknown as ClassNeighborsContext["progressTick"],
          playerCarIdx: 0,
          neighbors: { aheadIdx: 1, behindIdx: 2 } as ClassNeighborsContext["neighbors"],
          trackLengthMeters: 5000,
          readGap: () => ({ gapSeconds: 2, trend: null }),
          ratings: new Map(),
          readFirstName,
        },
        emit,
      );

      return emit.mock.calls.map(([event]) => event.data.carIdx);
    };

    tick(0);
    readFirstName
      .mockImplementationOnce(() => "Marco")
      .mockImplementationOnce(() => {
        throw new Error("no driver list");
      });

    expect(() => tick(NEIGHBOR_SETTLE_SECONDS)).toThrow("no driver list");
    expect(tick(NEIGHBOR_SETTLE_SECONDS + 1)).toEqual([1, 2]);
    expect(tick(NEIGHBOR_SETTLE_SECONDS + 2)).toEqual([]);
  });
});
