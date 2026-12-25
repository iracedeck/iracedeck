/**
 * Unit tests for the pit-lane diff: the player's pit-road and stall edges. The
 * pit-entry signal, `pitLane.approaching`, is tested in `pit-approach.test.ts`.
 */
import { type TelemetryData, TrkLoc } from "@iracedeck/iracing-sdk";
import { describe, expect, it } from "vitest";

import { createInitialState } from "../state.js";
import { diffPitLane } from "./pit-lane.js";
import type { PendingEvent } from "./types.js";

function tick(overrides: Partial<TelemetryData> = {}): TelemetryData {
  return {
    OnPitRoad: false,
    PlayerCarInPitStall: false,
    PlayerTrackSurface: TrkLoc.OnTrack,
    ...overrides,
  } as unknown as TelemetryData;
}

function collect(): { events: PendingEvent[]; emit: (e: PendingEvent) => void } {
  const events: PendingEvent[] = [];

  return { events, emit: (e) => events.push(e) };
}

describe("diffPitLane — the stall edges (#1742)", () => {
  const stall = tick({ OnPitRoad: true, PlayerCarInPitStall: true, PlayerTrackSurface: TrkLoc.InPitStall });
  const stallEvents = (events: PendingEvent[]): string[] =>
    events.filter((e) => e.event.startsWith("pitStall.")).map((e) => e.event);

  it("reads a tick without the stall flag whose surface says the box as still in the stall", () => {
    const state = createInitialState();
    const { events, emit } = collect();

    diffPitLane(state, stall, emit); // seed: in the stall
    diffPitLane(
      state,
      tick({ OnPitRoad: true, PlayerCarInPitStall: undefined, PlayerTrackSurface: TrkLoc.InPitStall }),
      emit,
    );
    diffPitLane(state, stall, emit);

    expect(stallEvents(events)).toEqual([]);
    expect(state.lastInPitStall).toBe(true);
  });

  it("reads a tick without the stall flag off the stall surface as the departure", () => {
    const state = createInitialState();
    const { events, emit } = collect();

    diffPitLane(state, stall, emit); // seed: in the stall
    diffPitLane(
      state,
      tick({ OnPitRoad: true, PlayerCarInPitStall: undefined, PlayerTrackSurface: TrkLoc.AproachingPits }),
      emit,
    );

    expect(stallEvents(events)).toEqual(["pitStall.departed"]);
  });
});
