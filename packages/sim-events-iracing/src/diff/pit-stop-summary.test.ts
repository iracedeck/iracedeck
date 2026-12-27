/**
 * The pit-stop summary diff (issue #1883), driven through the real pit-lane and
 * stall-visit steps: what counts as a stop, what a stop did, and what is not
 * published. The committed captures hold neither `Speed` nor `FuelLevel`, so
 * the replays supply the speed and leave the fuel unread.
 */
import { PitSvFlags, type TelemetryData, TrkLoc } from "@iracedeck/iracing-sdk";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { createInitialState } from "../state.js";
import { diffPitLane } from "./pit-lane.js";
import { diffPitStopSummary, REFUEL_MIN_RISE_LITRES } from "./pit-stop-summary.js";
import { updateStallVisit } from "./stall-visit.js";
import type { PendingEvent } from "./types.js";

const ALL_TIRES = PitSvFlags.LFTireChange | PitSvFlags.RFTireChange | PitSvFlags.LRTireChange | PitSvFlags.RRTireChange;

type Summary = { refuelled: boolean | null; tiresChanged: boolean | null };
type Tick = Partial<Record<keyof TelemetryData, unknown>>;

/** A car the chain is run for; returns every event of the ticks it is given. */
function driver() {
  const state = createInitialState();

  return (...ticks: Tick[]): PendingEvent[] =>
    ticks.flatMap((overrides) => {
      const telemetry = {
        IsOnTrack: true,
        OnPitRoad: false,
        PlayerCarInPitStall: false,
        PlayerTrackSurface: TrkLoc.OnTrack,
        PitSvFlags: 0,
        FuelLevel: 10,
        Speed: 20,
        ...overrides,
      } as TelemetryData;
      const pending: PendingEvent[] = [];
      const emit = (event: PendingEvent): void => void pending.push(event);

      diffPitLane(state, telemetry, emit);
      diffPitStopSummary(
        state.pitStopSummary,
        telemetry,
        emit,
        pending,
        updateStallVisit(state.stallVisit, telemetry, pending, false),
      );

      return pending;
    });
}

const summaries = (events: PendingEvent[]): Summary[] =>
  events.flatMap((e) => (e.event === "pitStop.completed" ? [e.data] : []));

const circuit = (overrides: Tick = {}): Tick => overrides;
const lane = (overrides: Tick = {}): Tick => ({
  OnPitRoad: true,
  PlayerTrackSurface: TrkLoc.AproachingPits,
  ...overrides,
});
/** Standing in the box. */
const box = (overrides: Tick = {}): Tick => ({
  OnPitRoad: true,
  PlayerCarInPitStall: true,
  PlayerTrackSurface: TrkLoc.InPitStall,
  Speed: 0,
  ...overrides,
});

/** One trip through the pit lane with `ticks` between the lane's two ends. */
const trip = (...ticks: Tick[]): Tick[] => [circuit(), circuit(), lane(), ...ticks, lane(), circuit()];

const run = (...ticks: Tick[]): Summary[] => summaries(driver()(...ticks));

describe("diffPitStopSummary — what a stop did (issue #1883)", () => {
  it("publishes a stop that did neither, once, behind pitLane.exited", () => {
    const events = driver()(...trip(box(), box()));

    expect(events.map((e) => e.event)).toEqual([
      "pitLane.entered",
      "pitStall.entered",
      "pitStall.departed",
      "pitLane.exited",
      "pitStop.completed",
    ]);
    expect(summaries(events)).toEqual([{ refuelled: false, tiresChanged: false }]);
  });

  it("reads a fuel rise of the threshold as refuelling and a smaller one as none", () => {
    expect(REFUEL_MIN_RISE_LITRES).toBe(0.5);
    expect(run(...trip(box({ FuelLevel: 3 }), box({ FuelLevel: 3.25 }), box({ FuelLevel: 3.5 })))).toEqual([
      { refuelled: true, tiresChanged: false },
    ]);
    expect(run(...trip(box({ FuelLevel: 3 }), box({ FuelLevel: 3.25 }), box({ FuelLevel: 3.49 })))).toEqual([
      { refuelled: false, tiresChanged: false },
    ]);
  });

  it("measures the rise from the lowest level in the box and keeps it once the level drops again", () => {
    expect(run(...trip(box({ FuelLevel: 3 }), box({ FuelLevel: 2.8 }), box({ FuelLevel: 3.3 })))).toMatchObject([
      { refuelled: true },
    ]);
    expect(run(...trip(box({ FuelLevel: 3 }), box({ FuelLevel: 3.6 }), box({ FuelLevel: 3.4 })))).toMatchObject([
      { refuelled: true },
    ]);
  });

  it("ignores a level that differs only outside the box", () => {
    expect(run(circuit(), circuit(), lane({ FuelLevel: 2 }), box(), lane({ FuelLevel: 20 }), circuit())).toMatchObject([
      { refuelled: false },
    ]);
  });

  it("reads tire requests cleared in the box, all at once or one of them, as a change", () => {
    expect(run(...trip(box({ PitSvFlags: ALL_TIRES }), box()))).toEqual([{ refuelled: false, tiresChanged: true }]);
    // Left early: one tire done, three still asked for.
    expect(
      run(...trip(box({ PitSvFlags: ALL_TIRES }), box({ PitSvFlags: ALL_TIRES & ~PitSvFlags.RFTireChange }))),
    ).toMatchObject([{ tiresChanged: true }]);
  });

  it("counts tires asked for while stopped", () => {
    expect(run(...trip(box(), box({ PitSvFlags: PitSvFlags.LFTireChange }), box()))).toMatchObject([
      { tiresChanged: true },
    ]);
  });

  it("reads no change from requests never served, cleared before the box, or other than tires", () => {
    expect(run(...trip(box({ PitSvFlags: ALL_TIRES }), box({ PitSvFlags: ALL_TIRES })))).toMatchObject([
      { tiresChanged: false },
    ]);
    expect(run(circuit(), circuit(), lane({ PitSvFlags: ALL_TIRES }), box(), lane(), circuit())).toMatchObject([
      { tiresChanged: false },
    ]);
    expect(run(...trip(box({ PitSvFlags: PitSvFlags.FuelFill }), box()))).toMatchObject([{ tiresChanged: false }]);
  });

  it("answers both halves for a stop that did both", () => {
    expect(run(...trip(box({ PitSvFlags: ALL_TIRES }), box({ FuelLevel: 15 })))).toEqual([
      { refuelled: true, tiresChanged: true },
    ]);
  });
});

describe("diffPitStopSummary — what is a stop (issue #1883)", () => {
  it("publishes nothing for driving through the box, or down the lane", () => {
    expect(run(...trip(box({ Speed: 12, PitSvFlags: ALL_TIRES }), box({ Speed: 12 })))).toEqual([]);
    expect(run(...trip())).toEqual([]);
  });

  it("publishes nothing when the speed cannot be read: the car was not seen standing", () => {
    expect(run(...trip(box({ Speed: undefined }), box({ Speed: undefined })))).toEqual([]);
  });

  it("publishes nothing for a car that starts in its box, or is put there from the circuit", () => {
    const outOfWorld = circuit({ PlayerTrackSurface: TrkLoc.NotInWorld });

    expect(run(circuit({ IsOnTrack: false }), box(), box({ FuelLevel: 20 }), lane(), circuit())).toEqual([]);
    expect(run(circuit(), circuit(), outOfWorld, box(), box({ FuelLevel: 20 }), lane(), circuit())).toEqual([]);
    expect(run(circuit(), circuit(), box(), box({ FuelLevel: 20 }), lane(), circuit())).toEqual([]);
  });

  it("makes one stop of leaving the box and coming back on the same trip, with what both visits did", () => {
    expect(
      run(...trip(box({ PitSvFlags: ALL_TIRES }), box(), lane(), box({ FuelLevel: 10 }), box({ FuelLevel: 12 }))),
    ).toEqual([{ refuelled: true, tiresChanged: true }]);
  });

  it("does not take a request the driver cleared between two visits for a change", () => {
    expect(run(...trip(box({ PitSvFlags: ALL_TIRES }), lane({ PitSvFlags: ALL_TIRES }), box()))).toMatchObject([
      { tiresChanged: false },
    ]);
  });

  it("follows the stop through a stall flag that flickers off while the car stands", () => {
    const flicker = box({ PlayerCarInPitStall: false });

    expect(run(...trip(box({ PitSvFlags: ALL_TIRES }), flicker, box()))).toMatchObject([{ tiresChanged: true }]);
    expect(run(...trip(box({ FuelLevel: 3 }), { ...flicker, FuelLevel: 3.3 }, box({ FuelLevel: 3.6 })))).toMatchObject([
      { refuelled: true },
    ]);
  });

  it("publishes nothing for a stop the driver got out in, even after getting back in", () => {
    const out = circuit({ IsOnTrack: false, PlayerTrackSurface: TrkLoc.NotInWorld });

    expect(run(circuit(), circuit(), lane(), box({ PitSvFlags: ALL_TIRES }), box(), out)).toEqual([]);
    expect(run(circuit(), circuit(), lane(), box(), out, box(), box({ FuelLevel: 20 }), lane(), circuit())).toEqual([]);
  });

  it("starts each trip afresh", () => {
    const drive = driver();

    expect(summaries(drive(...trip(box({ PitSvFlags: ALL_TIRES }), box({ FuelLevel: 20 }))))).toEqual([
      { refuelled: true, tiresChanged: true },
    ]);
    expect(summaries(drive(...trip(box({ FuelLevel: 5 }), box({ FuelLevel: 5 }))))).toEqual([
      { refuelled: false, tiresChanged: false },
    ]);
  });
});

describe("diffPitStopSummary — missing readings are never a no (issue #1883)", () => {
  it.each([
    ["never readable", [box({ FuelLevel: null, PitSvFlags: null }), box({ FuelLevel: null, PitSvFlags: null })]],
    ["missing on one tick", [box(), box({ FuelLevel: undefined, PitSvFlags: undefined }), box()]],
  ])("answers null: %s", (_name, ticks) => {
    expect(run(...trip(...ticks))).toEqual([{ refuelled: null, tiresChanged: null }]);
  });

  it.each(["PlayerTrackSurface", "IsOnTrack"])("keeps the stop through a tick without %s, and says no no", (field) => {
    const unread = box({ [field]: undefined });

    expect(run(...trip(box(), unread, box()))).toEqual([{ refuelled: null, tiresChanged: null }]);
    expect(run(...trip(box({ PitSvFlags: ALL_TIRES }), unread, box({ FuelLevel: 20 })))).toEqual([
      { refuelled: true, tiresChanged: true },
    ]);
  });

  it.each(["PlayerTrackSurface", "IsOnTrack"])("keeps a stop whose first tick in the box lacks %s", (field) => {
    expect(run(...trip(box({ [field]: undefined }), box(), box()))).toEqual([{ refuelled: null, tiresChanged: null }]);
  });

  it("misses a tick of a stall flicker without a speed, and compares the requests across it", () => {
    const flicker = box({ PlayerCarInPitStall: false, Speed: undefined, PitSvFlags: 0 });

    expect(run(...trip(box(), flicker, box()))).toEqual([{ refuelled: null, tiresChanged: null }]);
    expect(run(...trip(box({ PitSvFlags: ALL_TIRES }), flicker, box()))).toEqual([
      { refuelled: null, tiresChanged: true },
    ]);
  });

  it("ends the trip on a tick that says the driver is out, whatever else it lacks", () => {
    const out = box({ IsOnTrack: false, PlayerTrackSurface: undefined });
    const gone = box({ IsOnTrack: undefined, PlayerTrackSurface: TrkLoc.NotInWorld });

    expect(run(...trip(box(), out, box()))).toEqual([]);
    expect(run(...trip(box(), gone, box()))).toEqual([]);
  });

  it("keeps each half on its own", () => {
    expect(run(...trip(box({ FuelLevel: null, PitSvFlags: ALL_TIRES }), box({ FuelLevel: null })))).toEqual([
      { refuelled: null, tiresChanged: true },
    ]);
  });

  it("keeps a yes that was seen, whatever was missed", () => {
    expect(
      run(...trip(box({ PitSvFlags: ALL_TIRES }), box({ FuelLevel: null, PitSvFlags: null }), box({ FuelLevel: 12 }))),
    ).toEqual([{ refuelled: true, tiresChanged: true }]);
  });
});

describe("diffPitStopSummary — the committed captures (issue #1883)", () => {
  /** Replays a capture; `Speed` is supplied: 0 in the box, except where `drivenThrough` says it was not stopped in. */
  function replay(fixture: string, drivenThrough: number[] = []): Array<{ t: number; summary: Summary }> {
    const ticks = JSON.parse(readFileSync(new URL(`./__fixtures__/${fixture}`, import.meta.url), "utf-8")) as Array<
      Tick & { t: number }
    >;
    const drive = driver();

    return ticks.flatMap(({ t, ...tick }) =>
      summaries(
        drive({
          ...tick,
          FuelLevel: undefined,
          Speed: tick.PlayerCarInPitStall === true && !drivenThrough.includes(t) ? 0 : 20,
        }),
      ).map((summary) => ({ t, summary })),
    );
  }

  it("reads the tire change of the first 2026-09-19 stop, its requests cleared one by one, and none at the second", () => {
    expect(replay("tire-wear-stops-20260919.json")).toEqual([
      { t: 475.55, summary: { refuelled: null, tiresChanged: true } },
      { t: 613.7, summary: { refuelled: null, tiresChanged: false } },
    ]);
  });

  it("reads one stop in the 2026-10-11 capture: not the garage start, the drive through the box or the reset", () => {
    expect(replay("tire-temps-stops-20261011.json", [540.2])).toEqual([
      { t: 352.1, summary: { refuelled: null, tiresChanged: true } },
    ]);
  });

  it("reads the stop of the 2026-10-11 tow capture and not the tow", () => {
    const stops = replay("tire-temps-tow-20261011.json");

    expect(stops.map(({ summary }) => summary)).toEqual([{ refuelled: null, tiresChanged: false }]);
    expect(stops[0]!.t).toBeLessThan(295);
  });
});
