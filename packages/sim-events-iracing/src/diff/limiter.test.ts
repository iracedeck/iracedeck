/**
 * Unit tests for the pit limiter warnings.
 *
 * Pins how the diff reads the player's stall (#1742): through
 * `isPlayerInPitStall`, the one stall reader, so a tick that does not send
 * `PlayerCarInPitStall` but whose surface says `InPitStall` is in the stall,
 * and every warning holds there. The broader warning behaviour is covered
 * end to end in `limiter-toggle.translator.test.ts` and `translator.test.ts`.
 */
import { EngineWarnings, type TelemetryData, TrkLoc } from "@iracedeck/iracing-sdk";
import { describe, expect, it } from "vitest";

import { createInitialState, type TranslatorState } from "../state.js";
import { diffLimiter } from "./limiter.js";
import type { PendingEvent } from "./types.js";

/** 60 kph, the posted pit speed limit. */
const LIMIT = 60 / 3.6;

/** Well over the limit and the speeding margin, and far above creeping. */
const OVER_LIMIT = LIMIT + 5;

function tick(overrides: Partial<TelemetryData> = {}): TelemetryData {
  return {
    IsOnTrack: true,
    OnPitRoad: true,
    PlayerCarInPitStall: false,
    PlayerTrackSurface: TrkLoc.AproachingPits,
    EngineWarnings: 0,
    Speed: 0,
    ...overrides,
  } as TelemetryData;
}

function run(state: TranslatorState, t: TelemetryData, now: number): string[] {
  const events: PendingEvent[] = [];

  diffLimiter(state, t, LIMIT, now, (e) => events.push(e));

  return events.map((e) => e.event);
}

/** A state that has seen the car on the circuit and then on pit road, limiter on. */
function onPitRoadWithLimiter(): TranslatorState {
  const state = createInitialState();

  expect(run(state, tick({ OnPitRoad: false, PlayerTrackSurface: TrkLoc.OnTrack }), 0)).toEqual([]);
  expect(run(state, tick({ EngineWarnings: EngineWarnings.PitSpeedLimiter, Speed: LIMIT - 2 }), 100)).toEqual([]);

  return state;
}

describe("diffLimiter — the player's stall (#1742)", () => {
  it("warns of speeding on pit road outside the stall, so the silence below is the stall's", () => {
    const state = onPitRoadWithLimiter();

    expect(run(state, tick({ Speed: OVER_LIMIT, EngineWarnings: EngineWarnings.PitSpeedLimiter }), 10_000)).toEqual([
      "limiter.speeding",
    ]);
  });

  it("holds every warning in the stall told by its surface, on a tick without the stall flag", () => {
    const state = onPitRoadWithLimiter();
    // The limiter drops and the car reads over the limit: on pit road out of
    // the stall that is `limiter.dropped`, and then `limiter.speeding`.
    const inBoxWithoutFlag = tick({
      PlayerCarInPitStall: undefined,
      PlayerTrackSurface: TrkLoc.InPitStall,
      Speed: OVER_LIMIT,
    });

    expect(run(state, inBoxWithoutFlag, 10_000)).toEqual([]);
    expect(run(state, inBoxWithoutFlag, 20_000)).toEqual([]);
  });

  it("holds every warning in the stall told by the flag", () => {
    const state = onPitRoadWithLimiter();

    expect(run(state, tick({ PlayerCarInPitStall: true, Speed: OVER_LIMIT }), 10_000)).toEqual([]);
  });

  it("reads the flag sent false as out of the stall, whatever the surface says", () => {
    const state = onPitRoadWithLimiter();

    expect(
      run(
        state,
        tick({
          PlayerCarInPitStall: false,
          PlayerTrackSurface: TrkLoc.InPitStall,
          Speed: OVER_LIMIT,
          EngineWarnings: EngineWarnings.PitSpeedLimiter,
        }),
        10_000,
      ),
    ).toEqual(["limiter.speeding"]);
  });
});
