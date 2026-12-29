import type { TelemetryData } from "@iracedeck/iracing-sdk";
import { createClassNeighborsState, NEIGHBOR_REOFFER_SECONDS, NEIGHBOR_SETTLE_SECONDS } from "@iracedeck/race-model";
import { describe, expect, it, vi } from "vitest";

import { type ClassNeighborsContext, diffClassNeighbors } from "./class-neighbors.js";

describe("diffClassNeighbors", () => {
  it("offers both cars again a few seconds later when reading one of them threw", () => {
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
          readApproachId: () => null,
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
    expect(tick(NEIGHBOR_SETTLE_SECONDS + NEIGHBOR_REOFFER_SECONDS)).toEqual([1, 2]);
  });
});
