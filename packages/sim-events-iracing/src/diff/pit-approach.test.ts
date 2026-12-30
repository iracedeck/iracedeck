/**
 * Unit tests for the player's pit-entry signal, `pitLane.approaching` (issues
 * #476, #634, #650, #1201, #1728): a confirmed entry publishes it once, a
 * racing line that clips the approach zone never does, and the re-entry
 * cooldown gates both paths. The confirm rule itself is tested in
 * `pit-approach-episode.test.ts`.
 *
 * The diff is called directly with an explicit `now`, so a test can move time
 * across the 10 s cooldown.
 */
import { type TelemetryData, TrkLoc } from "@iracedeck/iracing-sdk";
import { NO_PIT_ENTRY_SIGNS, PIT_ENTRY_CONFIRM_M, type PitEntrySigns } from "@iracedeck/track-data";
import { describe, expect, it } from "vitest";

import { createPitApproachState, type PitApproachState } from "../state.js";
import { TrackType } from "../track-type.js";
import { diffPitApproach, PIT_APPROACH_COOLDOWN_MS } from "./pit-approach.js";

const TRACK_M = 4000;
/** Where the approach zone starts, as a lap fraction. */
const ZONE = 0.9;

/** A track whose zone nobody clips. */
const AT_ZONE_EDGE: PitEntrySigns = { atZoneEdge: true, slowing: false };
/** A clipped zone, and the driver slowing for the pits. */
const SLOWING: PitEntrySigns = { atZoneEdge: false, slowing: true };

/** Where the player's car is on a tick. */
type Place = "track" | "grass" | "zone" | "pitRoad" | "stall" | "garage";

const PLACES: Record<Place, Partial<TelemetryData>> = {
  track: { PlayerTrackSurface: TrkLoc.OnTrack },
  grass: { PlayerTrackSurface: TrkLoc.OffTrack },
  zone: { PlayerTrackSurface: TrkLoc.AproachingPits },
  pitRoad: { PlayerTrackSurface: TrkLoc.AproachingPits, OnPitRoad: true },
  stall: { PlayerTrackSurface: TrkLoc.InPitStall, OnPitRoad: true, PlayerCarInPitStall: true },
  garage: { PlayerTrackSurface: TrkLoc.NotInWorld },
};

/** The player's car driven through the diff, one step at a time. */
class Drive {
  readonly slice: PitApproachState = createPitApproachState();
  /** The `now` of each `pitLane.approaching`. */
  readonly calls: number[] = [];

  constructor(
    readonly trackType: TrackType = TrackType.RoadCourse,
    readonly trackLengthM: number | null = TRACK_M,
    readonly signs: PitEntrySigns = NO_PIT_ENTRY_SIGNS,
    readonly confirmDistanceM: number | null = PIT_ENTRY_CONFIRM_M,
  ) {}

  /** One tick at `place` at `ms`, `metres` past the zone's start; returns whether an unconfirmed approach is open. */
  at(ms: number, place: Place, metres = 0, signs = this.signs): boolean {
    return diffPitApproach(
      this.slice,
      {
        OnPitRoad: false,
        PlayerCarInPitStall: false,
        LapDistPct: ZONE + metres / TRACK_M,
        SessionTime: ms / 1000,
        SessionTick: Math.round((ms / 1000) * 60),
        ...PLACES[place],
      } as unknown as TelemetryData,
      this.trackType,
      this.trackLengthM,
      this.confirmDistanceM,
      signs,
      ms,
      () => this.calls.push(ms),
    );
  }
}

describe("diffPitApproach: a clipped approach zone (#1728)", () => {
  it("says nothing lap after lap, and leaves the cooldown and the rearm alone", () => {
    const car = new Drive();

    car.at(0, "track");

    for (let lap = 1; lap <= 5; lap++) {
      const start = lap * 90_000;

      expect(car.at(start, "zone", 0)).toBe(true);
      expect(car.at(start + 500, "zone", 25)).toBe(true);
      expect(car.at(start + 1000, lap % 2 === 0 ? "track" : "grass", 50)).toBe(false);
      car.at(start + 2000, "track", 100);
    }

    expect(car.calls).toEqual([]);
    expect(car.slice.cooldownUntil).toBe(0);
    expect(car.slice.alertFired).toBe(false);
  });

  it("does not keep back the real entry right after it", () => {
    const car = new Drive();

    car.at(0, "track");
    car.at(1000, "zone");
    car.at(1500, "track", 25);
    car.at(2000, "zone", 50);
    car.at(2500, "pitRoad", 75);

    expect(car.calls).toEqual([2500]);
  });
});

describe("diffPitApproach: a confirmed entry (#1728)", () => {
  it("is published once at the pit-road line on a short approach, and arms the cooldown there", () => {
    const car = new Drive();

    car.at(0, "track");
    expect(car.at(1000, "zone")).toBe(true);
    expect(car.calls).toEqual([]);
    expect(car.at(2000, "pitRoad", 39)).toBe(false);
    car.at(3000, "pitRoad", 60);
    car.at(9000, "stall", 200);

    expect(car.calls).toEqual([2000]);
    expect(car.slice.cooldownUntil).toBe(2000 + PIT_APPROACH_COOLDOWN_MS);
  });

  it("is published 100 m into a long approach, before the pit-road line, and once", () => {
    const car = new Drive();

    car.at(0, "track");
    car.at(1000, "zone");
    car.at(2000, "zone", 60);
    expect(car.at(3000, "zone", 120)).toBe(false);
    car.at(9000, "zone", 400);
    // Past the cooldown, still the same entry.
    car.at(20_000, "pitRoad", 443);

    expect(car.calls).toEqual([3000]);
  });

  it("says nothing for a line that stays in the zone for over 100 m where no distance counts (#2227)", () => {
    const car = new Drive(TrackType.RoadCourse, TRACK_M, NO_PIT_ENTRY_SIGNS, null);

    for (let lap = 0; lap < 3; lap++) {
      const start = lap * 45_000;

      car.at(start, "track");
      expect(car.at(start + 1000, "zone", 0)).toBe(true);
      expect(car.at(start + 3000, "zone", 100)).toBe(true);
      expect(car.at(start + 3700, "zone", 135)).toBe(true);
      expect(car.at(start + 3800, "track", 140)).toBe(false);
    }

    expect(car.calls).toEqual([]);

    // Then a real stop, at the line.
    car.at(136_000, "zone", 0);
    car.at(139_000, "zone", 120);
    car.at(140_000, "pitRoad", 144);
    expect(car.calls).toEqual([140_000]);
  });

  it("waits for the pit-road line when the track length is unknown", () => {
    const car = new Drive(TrackType.RoadCourse, null);

    car.at(0, "track");
    car.at(1000, "zone");
    car.at(8000, "zone", 400);
    expect(car.calls).toEqual([]);
    car.at(9000, "pitRoad", 443);

    expect(car.calls).toEqual([9000]);
  });

  it.each([TrackType.Unknown, TrackType.RoadCourse])("takes the zone path on track type %s", (trackType) => {
    const car = new Drive(trackType);

    car.at(0, "track");
    car.at(1000, "zone");
    car.at(2000, "pitRoad", 39);

    expect(car.calls).toEqual([2000]);
  });
});

describe("diffPitApproach: in the zone but not driving in", () => {
  it("says nothing for a car the first tick finds in the zone or on pit road", () => {
    for (const first of ["zone", "pitRoad"] as const) {
      const car = new Drive();

      expect(car.at(0, first)).toBe(false);
      expect(car.at(1000, "zone", 60)).toBe(false);
      expect(car.at(3000, "zone", 160)).toBe(false);
      car.at(4000, "pitRoad", 200);

      expect(car.calls).toEqual([]);
    }
  });

  it("says nothing on the way out through the zone, and calls the next real entry", () => {
    const car = new Drive();

    car.at(0, "stall");
    car.at(1000, "pitRoad");
    expect(car.at(2000, "zone", 50)).toBe(false);
    expect(car.at(5000, "zone", 250)).toBe(false);
    car.at(6000, "track", 300);
    expect(car.calls).toEqual([]);

    car.at(90_000, "zone");
    car.at(91_000, "pitRoad", 39);
    expect(car.calls).toEqual([91_000]);
  });

  it("says nothing for a car placed in the zone from the garage (#1201), and calls the next real entry", () => {
    const car = new Drive();

    car.at(0, "garage");
    expect(car.at(1000, "zone")).toBe(false);
    expect(car.at(4000, "zone", 150)).toBe(false);
    car.at(5000, "pitRoad", 160);
    expect(car.calls).toEqual([]);
    expect(car.slice.cooldownUntil).toBe(0);

    car.at(20_000, "track");
    car.at(30_000, "zone");
    car.at(31_000, "pitRoad", 39);
    expect(car.calls).toEqual([31_000]);
  });

  it("closes the episode when the car leaves the world, and says nothing where it comes back", () => {
    const car = new Drive();

    car.at(0, "track");
    car.at(1000, "zone");
    expect(car.at(2000, "garage")).toBe(false);
    car.at(3000, "zone", 20);
    car.at(4000, "pitRoad", 60);

    expect(car.calls).toEqual([]);
  });

  it("closes the episode when the car is put in its box from the zone", () => {
    const car = new Drive();

    car.at(0, "track");
    car.at(1000, "zone");
    expect(car.at(4000, "stall", 200)).toBe(false);

    expect(car.calls).toEqual([]);
  });

  it("starts the distance again after a jump of the lap position inside the zone, and still calls the entry", () => {
    const car = new Drive();

    car.at(0, "track");
    car.at(1000, "zone");
    expect(car.at(1100, "zone", 94)).toBe(true);
    expect(car.at(3000, "zone", 150)).toBe(true);
    expect(car.calls).toEqual([]);

    car.at(4000, "pitRoad", 180);
    expect(car.calls).toEqual([4000]);
  });
});

describe("diffPitApproach: over the grass onto pit road (#1728)", () => {
  /** Into the zone, out onto the grass at 1500, then `rest`. */
  const wide = (): Drive => {
    const car = new Drive();

    car.at(0, "track");
    car.at(1000, "zone");
    car.at(1500, "grass", 25);

    return car;
  };

  it("calls the entry at the pit-road line, once", () => {
    const car = wide();

    car.at(2000, "pitRoad", 45);
    car.at(2500, "pitRoad", 55);

    expect(car.calls).toEqual([2000]);
  });

  it("calls an entry whose zone was never read, from the circuit straight onto pit road", () => {
    const car = new Drive();

    car.at(0, "track");
    car.at(1000, "pitRoad", 39);
    car.at(1500, "pitRoad", 50);

    expect(car.calls).toEqual([1000]);
  });

  it("calls it once the car is off the grass, when it crossed the line on it", () => {
    const car = wide();

    diffPitApproach(
      car.slice,
      { OnPitRoad: true, PlayerTrackSurface: TrkLoc.OffTrack, LapDistPct: ZONE + 40 / TRACK_M } as TelemetryData,
      TrackType.RoadCourse,
      TRACK_M,
      PIT_ENTRY_CONFIRM_M,
      NO_PIT_ENTRY_SIGNS,
      1800,
      () => car.calls.push(1800),
    );
    car.at(2000, "pitRoad", 45);

    expect(car.calls).toEqual([2000]);
  });

  it("says nothing for a car that runs wide on pit road on its way out of its box", () => {
    const car = new Drive();

    car.at(0, "garage");
    car.at(1000, "stall", 300);
    diffPitApproach(
      car.slice,
      { OnPitRoad: true, PlayerTrackSurface: TrkLoc.OffTrack } as TelemetryData,
      TrackType.RoadCourse,
      TRACK_M,
      PIT_ENTRY_CONFIRM_M,
      NO_PIT_ENTRY_SIGNS,
      2000,
      () => car.calls.push(2000),
    );
    car.at(2500, "pitRoad", 330);

    expect(car.calls).toEqual([]);
  });

  it("says nothing for a car placed in its box, or gone from the world, in between", () => {
    for (const place of ["stall", "garage"] as const) {
      const car = wide();

      car.at(2000, place, 300);
      car.at(2500, "pitRoad", 300);

      expect(car.calls, place).toEqual([]);
    }
  });
});

describe("diffPitApproach: the re-entry cooldown (#650)", () => {
  it.each([TrackType.Unknown, TrackType.DirtOval])(
    "keeps back a second entry within the window and publishes one at its end, on track type %s",
    (trackType) => {
      const car = new Drive(trackType);

      /** Into the zone and onto pit road at `ms`, back on track after. */
      const enterAt = (ms: number): void => {
        if (trackType !== TrackType.DirtOval) car.at(ms - 100, "zone");

        car.at(ms, "pitRoad", 5);
        car.at(ms + 200, "track", 10);
      };

      car.at(0, "track");
      enterAt(1000);
      enterAt(2000);
      enterAt(1000 + PIT_APPROACH_COOLDOWN_MS);

      expect(car.calls).toEqual([1000, 1000 + PIT_APPROACH_COOLDOWN_MS]);
      expect(car.slice.cooldownUntil).toBe(1000 + 2 * PIT_APPROACH_COOLDOWN_MS);
    },
  );

  it("still counts an entry it kept back as one: no second call from the same approach", () => {
    const car = new Drive();

    car.at(0, "track");
    car.at(900, "zone");
    car.at(1000, "pitRoad", 5);
    car.at(1200, "track", 10);
    car.at(9000, "zone");
    // Confirmed by distance inside the window: kept back.
    car.at(10_500, "zone", 120);
    car.at(14_000, "zone", 300);
    car.at(15_000, "pitRoad", 443);

    expect(car.calls).toEqual([1000]);
  });
});

describe("diffPitApproach: a dirt oval (#634)", () => {
  it("publishes on the drive-in edge, with no zone and no episode", () => {
    const car = new Drive(TrackType.DirtOval);

    car.at(0, "track");
    expect(car.at(1000, "pitRoad")).toBe(false);
    car.at(2000, "stall");

    expect(car.calls).toEqual([1000]);
  });

  it("opens no episode in the zone", () => {
    const car = new Drive(TrackType.DirtOval);

    car.at(0, "track");
    expect(car.at(1000, "zone")).toBe(false);
    expect(car.at(3000, "zone", 150)).toBe(false);

    expect(car.calls).toEqual([]);
  });

  it("stays silent, the cooldown unarmed, for a car put straight in its box", () => {
    const car = new Drive(TrackType.DirtOval);

    car.at(0, "track");
    car.at(1000, "stall");

    expect(car.calls).toEqual([]);
    expect(car.slice.cooldownUntil).toBe(0);
  });

  it("stays silent for a car out of the garage onto pit road, though the stall signals lag a tick (#1201)", () => {
    const car = new Drive(TrackType.DirtOval);

    car.at(0, "garage");
    car.at(1000, "pitRoad");

    expect(car.calls).toEqual([]);
    expect(car.slice.cooldownUntil).toBe(0);
  });
});

describe("diffPitApproach: where no car clips the zone (#1728)", () => {
  const unclipped = (): Drive => {
    const car = new Drive(TrackType.RoadCourse, TRACK_M, AT_ZONE_EDGE);

    car.at(0, "track");

    return car;
  };

  it("calls the entry at the zone's edge, once, and still says it is unconfirmed until the line", () => {
    const car = unclipped();

    expect(car.at(1000, "zone")).toBe(true);
    expect(car.at(2000, "zone", 30)).toBe(true);
    expect(car.at(3000, "pitRoad", 39)).toBe(false);

    expect(car.calls).toEqual([1000]);
  });

  it("does not call it again on an approach longer than the cooldown", () => {
    const car = unclipped();

    car.at(1000, "zone");
    car.at(1000 + PIT_APPROACH_COOLDOWN_MS + 5000, "pitRoad", 90);

    expect(car.calls).toEqual([1000]);
  });

  it("calls the next real entry after one that ended back on the track", () => {
    const car = unclipped();

    car.at(1000, "zone");
    car.at(1500, "track", 25);
    car.at(90_000, "zone");

    expect(car.calls).toEqual([1000, 90_000]);
  });

  it("calls the entry at the line when the cooldown kept the zone's edge quiet", () => {
    const car = unclipped();

    car.at(1000, "zone");
    car.at(1500, "track", 25);
    car.at(10_000, "zone", 50);
    car.at(12_000, "pitRoad", 80);

    expect(car.calls).toEqual([1000, 12_000]);
  });

  it("does not call one entry twice when the car runs over the grass on its way in", () => {
    const back = unclipped();

    back.at(1000, "zone");
    back.at(3000, "grass", 20);
    back.at(20_000, "zone", 25);
    back.at(22_000, "pitRoad", 39);
    expect(back.calls).toEqual([1000]);

    const straightOver = unclipped();

    straightOver.at(1000, "zone");
    straightOver.at(3000, "grass", 20);
    straightOver.at(20_000, "pitRoad", 39);
    expect(straightOver.calls).toEqual([1000]);
  });

  it("calls the next entry of a car that was moved out of the zone, without a tick on the track", () => {
    const car = unclipped();

    car.at(1000, "zone");
    car.at(3000, "garage");
    car.at(20_000, "grass");
    car.at(22_000, "pitRoad", 39);

    expect(car.calls).toEqual([1000, 22_000]);
  });

  it("does not call a car that touches the zone just out of the pits", () => {
    const car = unclipped();

    car.at(1000, "zone");
    car.at(3000, "pitRoad", 39);
    car.at(30_000, "stall", 200);
    car.at(60_000, "pitRoad", 300);
    car.at(62_000, "zone", 310);
    car.at(63_000, "track", 340);
    car.at(64_000, "zone", 360);
    car.at(65_000, "track", 390);
    expect(car.calls).toEqual([1000]);

    car.at(150_000, "zone");
    expect(car.calls).toEqual([1000, 150_000]);
  });

  it("does not call a car whose box flag is up in the zone", () => {
    const car = unclipped();

    car.slice.lastTrackSurface = TrkLoc.OnTrack;
    diffPitApproach(
      car.slice,
      { OnPitRoad: false, PlayerCarInPitStall: true, PlayerTrackSurface: TrkLoc.AproachingPits } as never,
      TrackType.RoadCourse,
      TRACK_M,
      PIT_ENTRY_CONFIRM_M,
      AT_ZONE_EDGE,
      1000,
      () => car.calls.push(1000),
    );
    // Nor once the flag drops and it reaches pit road.
    car.at(2000, "zone", 10);
    car.at(3000, "pitRoad", 39);
    expect(car.calls).toEqual([]);
  });

  it("still says nothing on the way out, or for a car placed in the zone", () => {
    const out = unclipped();

    out.at(1000, "zone");
    out.at(3000, "pitRoad", 39);
    out.at(60_000, "zone", 300);
    expect(out.calls).toEqual([1000]);

    const placed = unclipped();

    placed.at(1000, "garage");
    placed.at(2000, "zone");
    expect(placed.calls).toEqual([]);
  });
});

describe("diffPitApproach: slowing for the pits in a clipped zone (#2066)", () => {
  it("is called on the tick the car slows in the zone, once, and not again at the line", () => {
    const car = new Drive();

    car.at(0, "track");
    car.at(1000, "zone");
    expect(car.at(1500, "zone", 20, SLOWING)).toBe(true);
    car.at(1600, "zone", 25, SLOWING);
    car.at(3000, "pitRoad", 80, SLOWING);

    expect(car.calls).toEqual([1500]);
  });

  it("is called on the first tick in the zone when the car is already slowing", () => {
    const car = new Drive();

    car.at(0, "track");
    car.at(1000, "zone", 0, SLOWING);

    expect(car.calls).toEqual([1000]);
  });

  it("is never called before the zone, nor within 20 s of leaving pit road", () => {
    const car = new Drive();

    car.at(0, "track");
    car.at(1000, "track", -20, SLOWING);
    expect(car.calls).toEqual([]);

    car.at(2000, "pitRoad", 80);
    car.at(3000, "track", 300);
    expect(car.calls).toEqual([2000]);

    // Past the cooldown, inside the rejoin wait.
    car.at(20_000, "zone", 0, SLOWING);
    expect(car.calls).toEqual([2000]);
  });

  it("keeps the 10 s cooldown", () => {
    const car = new Drive();

    car.at(0, "track");
    car.at(1000, "zone", 0, SLOWING);
    car.at(2000, "track", 60);
    car.at(5000, "zone", 0, SLOWING);

    expect(car.calls).toEqual([1000]);
  });

  it("leaves everything but the call to the confirmation", () => {
    const car = new Drive();

    car.at(0, "track");
    expect(car.at(1000, "zone", 0, SLOWING)).toBe(true);
    expect(car.slice.alertFired).toBe(false);
    expect(car.at(2000, "zone", 120, SLOWING)).toBe(false);
    expect(car.slice.alertFired).toBe(true);
  });
});
