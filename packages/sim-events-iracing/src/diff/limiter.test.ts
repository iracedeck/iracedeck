/**
 * Unit tests for the pit limiter warnings.
 *
 * Pins how the diff reads the player's stall (#1742): through
 * `isPlayerInPitStall`, the one stall reader, so a tick that does not send
 * `PlayerCarInPitStall` but whose surface says `InPitStall` is in the stall,
 * and every warning holds there. Also pins the reminder after the box (#1993),
 * whose memory is `race-model`'s `stepBoxDeparture`. The broader warning behaviour is covered
 * end to end in `limiter-toggle.translator.test.ts` and `translator.test.ts`.
 */
import { EngineWarnings, type TelemetryData, TrkLoc } from "@iracedeck/iracing-sdk";
import { describe, expect, it } from "vitest";

import { createLimiterWarningsState, type LimiterWarningsState, resetLimiterWarningsForReplay } from "../state.js";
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

function run(state: LimiterWarningsState, t: TelemetryData, now: number): string[] {
  const events: PendingEvent[] = [];

  diffLimiter(state, t, LIMIT, now, (e) => events.push(e));

  return events.map((e) => e.event);
}

/** A state that has seen the car on the circuit and then on pit road, limiter on. */
function onPitRoadWithLimiter(): LimiterWarningsState {
  const state = createLimiterWarningsState();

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

describe("diffLimiter — leaving the box with the limiter off (#1993)", () => {
  const LIMITER_ON = { EngineWarnings: EngineWarnings.PitSpeedLimiter };
  const inBox = tick({ PlayerCarInPitStall: true, PlayerTrackSurface: TrkLoc.InPitStall });
  const rolling = tick({ Speed: 1 });
  const going = tick({ Speed: 6 });

  /** The events of each tick, for a car that stopped in its box first. */
  function afterTheBox(...ticks: TelemetryData[]): string[][] {
    const state = onPitRoadWithLimiter();

    expect(run(state, inBox, 1_000)).toEqual([]);

    return ticks.map((t, i) => run(state, t, 2_000 + i * 16));
  }

  it("reminds once, when the car that pulled away slowly gets going", () => {
    expect(afterTheBox(rolling, rolling, going, going)).toEqual([[], [], ["limiter.missing"], []]);
  });

  it("stays silent when the limiter comes on in time", () => {
    expect(afterTheBox(rolling, tick({ Speed: 2, ...LIMITER_ON }), tick({ Speed: 6, ...LIMITER_ON }))).toEqual([
      [],
      [],
      [],
    ]);
  });

  it("reminds when the limiter was switched on and off again while the car was still rolling", () => {
    expect(afterTheBox(rolling, tick({ Speed: 2, ...LIMITER_ON }), tick({ Speed: 3 }), going)).toEqual([
      [],
      [],
      [],
      ["limiter.missing"],
    ]);
  });

  it.each([
    ["rolling", [rolling, going], [[], ["limiter.missing"]]],
    ["already going", [going, going], [["limiter.missing"], []]],
  ])("reminds a car that is %s when it is first seen after a replay watched in the box", (_, ticks, expected) => {
    const seen = onPitRoadWithLimiter();

    expect(run(seen, inBox, 1_000)).toEqual([]);

    const state = resetLimiterWarningsForReplay(seen);

    expect(ticks.map((t, i) => run(state, t, 5_000 + i * 16))).toEqual(expected);
  });

  it("starts over when the car stops in a box again", () => {
    expect(afterTheBox(rolling, inBox, rolling, going)).toEqual([[], [], [], ["limiter.missing"]]);
  });

  it("forgets it when the car leaves pit road, or the driver the car", () => {
    expect(afterTheBox(rolling, tick({ OnPitRoad: false, Speed: 6 }))).toEqual([[], []]);
    expect(afterTheBox(rolling, tick({ IsOnTrack: false }), going)).toEqual([[], [], []]);
  });
});
