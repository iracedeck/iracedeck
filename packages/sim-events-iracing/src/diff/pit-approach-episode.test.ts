/**
 * Unit tests for the approach episode (issue #1728): what confirms a car in the
 * pit approach zone as pitting, what closes the episode, and what holds it.
 */
import { TrkLoc } from "@iracedeck/iracing-sdk";
import { PIT_ENTRY_CONFIRM_M } from "@iracedeck/track-data";
import { describe, expect, it } from "vitest";

import type { PitApproachEpisode } from "../state.js";
import {
  openPitApproachEpisode,
  PIT_APPROACH_MAX_ABSENCE_S,
  type PitApproachReading,
  type PitApproachStep,
  readPitApproachClock,
  readPitApproachPct,
  stepPitApproachEpisode,
} from "./pit-approach-episode.js";

const TRACK_M = 4000;
/** Where the zone starts, as a lap fraction. */
const ZONE = 0.9;
const START_S = 100;

/** A tick in the zone, off pit road, `metres` past its start, `seconds` after the arrival. */
function reading(metres: number, seconds: number, overrides: Partial<PitApproachReading> = {}): PitApproachReading {
  return {
    surface: TrkLoc.AproachingPits,
    onPitRoad: false,
    pct: (ZONE + metres / TRACK_M) % 1,
    sessionTime: START_S + seconds,
    sessionTick: Math.round((START_S + seconds) * 60),
    trackLengthM: TRACK_M,
    confirmDistanceM: PIT_ENTRY_CONFIRM_M,
    ...overrides,
  };
}

/** Opens an episode on the first reading and steps the rest until one ends it. */
function drive(...[first, ...rest]: readonly PitApproachReading[]): PitApproachStep["outcome"] {
  let episode: PitApproachEpisode = openPitApproachEpisode(first!);

  for (const next of rest) {
    const step = stepPitApproachEpisode(episode, next);

    if (step.outcome !== "open") return step.outcome;

    episode = step.episode;
  }

  return "open";
}

describe("stepPitApproachEpisode (#1728)", () => {
  it("closes when the car is back on the racing surface before anything confirmed it", () => {
    expect(drive(reading(0, 0), reading(40, 1), reading(60, 1.5, { surface: TrkLoc.OnTrack }))).toBe("closed");
    expect(drive(reading(0, 0), reading(40, 1, { surface: TrkLoc.OffTrack }))).toBe("closed");
  });

  it("times an absence from the last tick in the world, not from the last position", () => {
    const blind = [1, 2, 3, 4, 5, 6].map((s) => reading(0, s, { pct: null }));
    const blink = reading(0, 6.1, { surface: TrkLoc.NotInWorld, pct: null });

    expect(drive(reading(0, 0), ...blind, blink, reading(40, 6.2, { surface: TrkLoc.InPitStall }))).toBe("confirmed");
  });

  it("closes on a surface that cannot be read", () => {
    expect(drive(reading(0, 0), reading(10, 0.5, { surface: undefined }))).toBe("closed");
  });

  it("is confirmed by the car's own pit-road flag, whatever its surface reads", () => {
    expect(drive(reading(0, 0), reading(39, 1, { onPitRoad: true }))).toBe("confirmed");
    expect(drive(reading(0, 0), reading(39, 1, { onPitRoad: true, surface: TrkLoc.OnTrack }))).toBe("confirmed");
  });

  it("is confirmed by the stall", () => {
    expect(drive(reading(0, 0), reading(80, 4, { surface: TrkLoc.InPitStall }))).toBe("confirmed");
  });

  it("is confirmed by the distance driven in the zone, and not a metre before", () => {
    expect(drive(reading(0, 0), reading(50, 1), reading(PIT_ENTRY_CONFIRM_M - 1, 2))).toBe("open");
    expect(drive(reading(0, 0), reading(50, 1), reading(PIT_ENTRY_CONFIRM_M + 1, 2))).toBe("confirmed");
  });

  it("is confirmed by no distance where none counts, only at the line or the stall (#2227)", () => {
    const none = { confirmDistanceM: null };
    const inZone = [reading(0, 0, none), reading(100, 2, none), reading(200, 4, none)];

    expect(drive(...inZone, reading(400, 8, none))).toBe("open");
    expect(drive(...inZone, reading(210, 4.2, { ...none, onPitRoad: true }))).toBe("confirmed");
    expect(drive(...inZone, reading(300, 8, { ...none, surface: TrkLoc.InPitStall }))).toBe("confirmed");
    expect(drive(...inZone, reading(210, 4.2, { ...none, surface: TrkLoc.OnTrack }))).toBe("closed");
  });

  it("measures the distance across start/finish", () => {
    const over = (metres: number, seconds: number): PitApproachReading =>
      reading(0, seconds, { pct: (0.99 + metres / TRACK_M) % 1 });

    expect(drive(over(0, 0), over(50, 1), over(90, 2))).toBe("open");
    expect(drive(over(0, 0), over(50, 1), over(101, 2))).toBe("confirmed");
  });

  it("measures no distance for a car rolling backwards", () => {
    expect(drive(reading(0, 0), reading(-60, 2), reading(-120, 4))).toBe("open");
  });

  it("asks only the flag, the stall and the surface without a track length", () => {
    const unknown = { trackLengthM: null };

    expect(drive(reading(0, 0, unknown), reading(400, 8, unknown))).toBe("open");
    expect(drive(reading(0, 0, unknown), reading(400, 8, { ...unknown, onPitRoad: true }))).toBe("confirmed");
    expect(drive(reading(0, 0, unknown), reading(400, 8, { ...unknown, surface: TrkLoc.OnTrack }))).toBe("closed");
  });

  it("still takes the entry of a car whose track length or position came back only now", () => {
    const blind = [{ trackLengthM: null }, { pct: null }];

    for (const missing of blind) {
      const ticks = [1, 2, 3, 4, 5].map((s) => reading(60 * s, s, missing));

      expect(drive(reading(0, 0), ...ticks, reading(330, 5.5, { onPitRoad: true }))).toBe("confirmed");
      // A tow into the stall in that gap is still a tow.
      expect(drive(reading(0, 0), ...ticks, reading(900, 5.5, { surface: TrkLoc.InPitStall }))).toBe("closed");
    }
  });

  it("starts the distance at the first position it can read", () => {
    const lost = { pct: null };

    expect(drive(reading(0, 0, lost), reading(60, 1), reading(120, 2))).toBe("open");
    expect(drive(reading(0, 0, lost), reading(60, 1), reading(120, 2), reading(161, 3))).toBe("confirmed");
  });

  it("holds through ticks with no position, and measures on from the last one", () => {
    expect(drive(reading(0, 0), reading(0, 1, { pct: null }), reading(101, 2))).toBe("confirmed");
  });

  it("is held out of the world, and goes on where the car comes back", () => {
    const gone = { surface: TrkLoc.NotInWorld, pct: null };

    expect(drive(reading(0, 0), reading(0, 1, gone), reading(0, 2, gone))).toBe("open");
    expect(drive(reading(0, 0), reading(0, 1, gone), reading(80, 2, { onPitRoad: true }))).toBe("confirmed");
    expect(drive(reading(0, 0), reading(0, 1, gone), reading(80, 2, { surface: TrkLoc.OnTrack }))).toBe("closed");
  });

  it("closes on a move no car can drive, even onto pit road or into the stall", () => {
    expect(drive(reading(0, 0), reading(1000, 0.1, { onPitRoad: true }))).toBe("closed");
    expect(drive(reading(0, 0), reading(1000, 0.1, { surface: TrkLoc.InPitStall }))).toBe("closed");
    // The control: a move in time a car can drive it in.
    expect(drive(reading(0, 0), reading(600, 20, { surface: TrkLoc.InPitStall }))).toBe("confirmed");
  });

  it("starts the distance again where a jump inside the zone lands", () => {
    expect(drive(reading(0, 0), reading(300, 0.1), reading(390, 2))).toBe("open");
    expect(drive(reading(0, 0), reading(300, 0.1), reading(390, 2), reading(401, 2.5))).toBe("confirmed");
  });

  it("takes a repeated position that catches up in one tick as driven, at the line too", () => {
    const tick = 1 / 60;

    expect(
      drive(reading(0, 0), reading(0, tick), reading(0, 2 * tick), reading(3, 3 * tick, { onPitRoad: true })),
    ).toBe("confirmed");
  });

  it("judges a frozen position that catches up over the freeze, at the pit-road line too", () => {
    const frozen = Array.from({ length: 42 }, (_, i) => reading(0, i / 60));

    expect(drive(...frozen, reading(30, 0.7, { onPitRoad: true }))).toBe("confirmed");
    // A car that stood still longer is given no more than that much time.
    expect(drive(reading(0, 0), reading(0, 30), reading(300, 30.1, { onPitRoad: true }))).toBe("closed");
  });

  it("closes on a tow into the stall, though it took a second or two", () => {
    const gone = { surface: TrkLoc.NotInWorld, pct: null };

    expect(drive(reading(0, 0), reading(0, 1, gone), reading(250, 2, { surface: TrkLoc.InPitStall }))).toBe("closed");
  });

  it("closes once the car has been out of the world longer than a blink, so a tow is no entry", () => {
    const gone = { surface: TrkLoc.NotInWorld, pct: null };
    const stall = { surface: TrkLoc.InPitStall };
    const blink = PIT_APPROACH_MAX_ABSENCE_S - 0.5;

    expect(drive(reading(0, 0), reading(0, 1, gone), reading(0, blink, gone), reading(150, blink, stall))).toBe(
      "confirmed",
    );
    expect(drive(reading(0, 0), reading(0, PIT_APPROACH_MAX_ABSENCE_S + 0.1, gone))).toBe("closed");
    // Timed from the last tick in the world, not from the arrival.
    expect(drive(reading(0, 0), reading(40, 10), reading(0, 10 + blink, gone))).toBe("open");
  });

  it("times the absence on the tick the car comes back too, but no gap between two ticks in the world", () => {
    const gone = { surface: TrkLoc.NotInWorld, pct: null };
    const back = (surface: TrkLoc): PitApproachReading => reading(150, 6, { surface });

    expect(drive(reading(0, 0), reading(0, 1, gone), back(TrkLoc.InPitStall))).toBe("closed");
    expect(drive(reading(0, 0), back(TrkLoc.InPitStall))).toBe("confirmed");
    // Back in the zone, it starts again there.
    expect(drive(reading(0, 0), reading(0, 1, gone), back(TrkLoc.AproachingPits))).toBe("open");
  });

  it("starts the distance at the first tick with a clock", () => {
    const noClock = { sessionTime: Number.NaN, sessionTick: Number.NaN };

    expect(drive(reading(0, 0, noClock), reading(10, 1), reading(105, 3))).toBe("open");
    expect(drive(reading(0, 0, noClock), reading(10, 1), reading(111, 3))).toBe("confirmed");
  });

  it("proves no distance by a move it cannot time, and judges the next from the last position it could", () => {
    const stopped = { sessionTime: START_S, sessionTick: START_S * 60 };

    expect(drive(reading(0, 0), reading(150, 0, stopped))).toBe("open");
    expect(drive(reading(0, 0), reading(150, 0, stopped), reading(155, 2))).toBe("confirmed");
  });

  it("times a move by SessionTick while SessionTime repeats", () => {
    expect(drive(reading(0, 0), reading(120, 2, { sessionTime: START_S }))).toBe("confirmed");
  });

  it("returns a new episode and leaves the one it was handed as it was", () => {
    const episode = openPitApproachEpisode(reading(0, 0));
    const before = structuredClone(episode);

    stepPitApproachEpisode(episode, reading(50, 1));

    expect(episode).toEqual(before);
  });
});

describe("the readings of an episode (#1728)", () => {
  it("reads iRacing's -1 and anything that is no number as no position", () => {
    expect(readPitApproachPct(0)).toBe(0);
    expect(readPitApproachPct(0.5)).toBe(0.5);
    expect([-1, Number.NaN, undefined, "0.5"].map(readPitApproachPct)).toEqual([null, null, null, null]);
  });

  it("reads a missing clock as NaN", () => {
    expect(readPitApproachClock({ SessionTime: 5, SessionTick: 300 })).toEqual({ sessionTime: 5, sessionTick: 300 });
    expect(readPitApproachClock({} as never)).toEqual({ sessionTime: Number.NaN, sessionTick: Number.NaN });
  });
});
