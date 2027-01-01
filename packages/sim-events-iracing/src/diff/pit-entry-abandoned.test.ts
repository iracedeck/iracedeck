import { type TelemetryData, TrkLoc } from "@iracedeck/iracing-sdk";
import { createPitEntryAbandonedState } from "@iracedeck/race-model";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { diffPitEntryAbandoned } from "./pit-entry-abandoned.js";
import type { PendingEvent } from "./types.js";

const CALLED: readonly PendingEvent[] = [{ event: "pitLane.approaching", data: {} }];

/** Steps the diff over `ticks`, the entry called on the first, and gives the index of each publish. */
function run(ticks: readonly Partial<TelemetryData>[], pending: readonly PendingEvent[] = CALLED): number[] {
  const slice = createPitEntryAbandonedState();
  const published: number[] = [];

  ticks.forEach((tick, at) => {
    diffPitEntryAbandoned(
      slice,
      { OnPitRoad: false, Speed: 50, ...tick } as TelemetryData,
      (ev) => {
        expect(ev).toEqual({ event: "pitLane.entryAbandoned", data: {} });
        published.push(at);
      },
      at === 0 ? pending : [],
    );
  });

  return published;
}

const zone = (SessionTime: number): Partial<TelemetryData> => ({
  SessionTime,
  PlayerTrackSurface: TrkLoc.AproachingPits,
});
const track = (SessionTime: number): Partial<TelemetryData> => ({ SessionTime, PlayerTrackSurface: TrkLoc.OnTrack });

describe("diffPitEntryAbandoned (issue #2034)", () => {
  it("publishes once the car has been back on the circuit for two seconds, and never again", () => {
    expect(run([zone(10), track(11), track(12), track(13), track(14), track(20)])).toEqual([3]);
  });

  it("publishes as soon as it speeds up there", () => {
    expect(run([zone(10), track(11), { ...track(11.5), Speed: 53 }])).toEqual([2]);
  });

  it("publishes nothing for an entry that was not announced", () => {
    expect(run([zone(10), track(11), track(20)], [{ event: "pitLane.entered", data: {} }])).toEqual([]);
  });

  it.each<[string, Partial<TelemetryData>]>([
    ["pit road", { PlayerTrackSurface: TrkLoc.AproachingPits, OnPitRoad: true }],
    ["pit road read as the circuit", { PlayerTrackSurface: TrkLoc.OnTrack, OnPitRoad: true }],
    ["the stall's surface", { PlayerTrackSurface: TrkLoc.InPitStall }],
    ["the stall's flag", { PlayerTrackSurface: TrkLoc.AproachingPits, PlayerCarInPitStall: true }],
    ["a tow", { PlayerTrackSurface: TrkLoc.NotInWorld }],
    ["no surface at all", {}],
  ])("is closed for good by %s", (_, tick) => {
    expect(run([zone(10), { SessionTime: 11, ...tick }, track(12), track(20), track(30)])).toEqual([]);
  });

  it("opens nothing for an entry announced on pit road: a dirt oval, or one called at the line", () => {
    const onPitRoad = { SessionTime: 10, PlayerTrackSurface: TrkLoc.AproachingPits, OnPitRoad: true };

    // Out again through the zone past the exit, and away.
    expect(run([onPitRoad, { ...onPitRoad, SessionTime: 30 }, zone(40), track(41), track(50)])).toEqual([]);
  });

  it("holds while the car is off the track", () => {
    const wide = (SessionTime: number) => ({ SessionTime, PlayerTrackSurface: TrkLoc.OffTrack });

    expect(run([zone(10), track(11), wide(12), wide(30), zone(31)])).toEqual([]);
  });

  it("goes by the tick count when the session time is missing", () => {
    const tick = (SessionTick: number, PlayerTrackSurface: TrkLoc) => ({ SessionTick, PlayerTrackSurface });
    const { AproachingPits, OnTrack } = TrkLoc;

    expect(run([tick(600, AproachingPits), tick(660, OnTrack), tick(779, OnTrack), tick(780, OnTrack)])).toEqual([3]);
  });

  it("publishes nothing when the speed is not a number", () => {
    expect(run([zone(10), track(11), { ...track(11.5), Speed: Number.NaN }])).toEqual([]);
  });
});

/** `SessionTime`, `Lap`, `LapDistPct`, `Speed`, `PlayerTrackSurface`, `OnPitRoad`, and what the pace test reads. */
type Row = [number, number, number, number, number, 0 | 1, ...number[]];

describe("the laps recorded at Oran Park, every one called at the zone's edge (issue #2034)", () => {
  it.each([
    { name: "pit-entry-oran-park-practice-20261227", stops: [2, 3, 4, 5, 6, 7] },
    { name: "pit-entry-oran-park-race-20261225", stops: [4, 7, 10, 13] },
  ])("$name: every lap he stayed out is off within two seconds, and no stop is", ({ name, stops }) => {
    const rows = JSON.parse(readFileSync(new URL(`./__fixtures__/${name}.json`, import.meta.url), "utf8")) as Row[];
    const slice = createPitEntryAbandonedState();
    const called = new Map<number, number>();
    const offAfter = new Map<number, number>();
    let before = TrkLoc.NotInWorld as number;
    let backAt = 0;

    for (const [time, lap, , speed, surface, pitRoad] of rows) {
      const isCall = surface === TrkLoc.AproachingPits && before === TrkLoc.OnTrack && pitRoad === 0;

      if (isCall) called.set(lap, time);

      if (surface === TrkLoc.OnTrack && before !== TrkLoc.OnTrack) backAt = time;

      diffPitEntryAbandoned(
        slice,
        { SessionTime: time, Speed: speed, PlayerTrackSurface: surface, OnPitRoad: pitRoad === 1 } as TelemetryData,
        () => offAfter.set(lap, time - backAt),
        isCall ? CALLED : [],
      );
      before = surface;
    }

    const passes = [...called.keys()].filter((lap) => !stops.includes(lap));

    expect([...called.keys()].filter((lap) => stops.includes(lap))).toEqual(stops);
    expect(passes.length).toBeGreaterThan(0);
    expect([...offAfter.keys()]).toEqual(passes);

    for (const after of offAfter.values()) expect(after).toBeLessThan(2);
  });
});
