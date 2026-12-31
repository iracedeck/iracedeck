import { type TelemetryData, TrkLoc } from "@iracedeck/iracing-sdk";
import { silentLogger } from "@iracedeck/logger";
import { PIT_ENTRY_CONFIRM_M } from "@iracedeck/track-data";
import { beforeEach, describe, expect, it } from "vitest";

import { type CarPitPlaceState, createCarPitPlaceState } from "../state.js";
import { createTickStepBoundary, TickSteps } from "../tick-steps.js";
import {
  type CarPitPlaceTick,
  lastSeenPitPlace,
  PIT_ZONE_CLIP_REJOIN_S,
  PIT_ZONE_CLIP_SETTLE_S,
  stepCarPitPlaces,
} from "./car-pit-place.js";
import { PIT_APPROACH_MAX_ABSENCE_S } from "./pit-approach-episode.js";

const enteredPitLane = (view: CarPitPlaceTick, carIdx: number): boolean => view.confirmed.includes(carIdx);

/**
 * One tick's telemetry: the surfaces, and each car's own pit-road flag, true
 * on a pit surface unless `onPitRoad` says otherwise, so an arrival in the
 * approach zone is confirmed on its own tick.
 */
function tick(surfaces: readonly unknown[] | undefined, onPitRoad?: readonly boolean[]): TelemetryData {
  return {
    CarIdxTrackSurface: surfaces,
    CarIdxOnPitRoad: onPitRoad ?? (surfaces ? Array.from({ length: surfaces.length }, () => true) : undefined),
  } as unknown as TelemetryData;
}

/** The wall clock of a tick, where no test reads it. */
const NOW = Date.parse("2026-12-27T10:00:00Z");

const { OnTrack, OffTrack, AproachingPits, InPitStall, NotInWorld } = TrkLoc;

describe("stepCarPitPlaces (#1926)", () => {
  let slice: CarPitPlaceState;

  /** Seeds the tracker on `surfaces`, asserting the seed tick hands on nothing. */
  function seed(surfaces: readonly unknown[]): void {
    expect(stepCarPitPlaces(slice, tick(surfaces), null, null, true, NOW)).toBeNull();
  }

  /** A tick after the seed: the view, which must be there. */
  function step(surfaces: readonly unknown[]): CarPitPlaceTick {
    const view = stepCarPitPlaces(slice, tick(surfaces), null, null, true, NOW);

    expect(view).not.toBeNull();

    return view!;
  }

  beforeEach(() => {
    slice = createCarPitPlaceState();
  });

  it("seeds on its first tick and returns null, then returns the view", () => {
    expect(stepCarPitPlaces(slice, tick([OnTrack, AproachingPits]), null, null, true, NOW)).toBeNull();
    expect(slice.seeded).toBe(true);
    expect(slice.places).toEqual(["circuit", "pitLane"]);

    const view = step([OnTrack, AproachingPits]);

    expect(view.previous).toEqual(["circuit", "pitLane"]);
    expect(view.current).toEqual(["circuit", "pitLane"]);
  });

  it("reads no edge off the seed tick, though a car is already in the pit lane there", () => {
    seed([OnTrack, AproachingPits]);

    expect(enteredPitLane(step([OnTrack, AproachingPits]), 1)).toBe(false);
  });

  it("maps each surface to its place, and NotInWorld and an unreadable value to null", () => {
    seed([OnTrack, OnTrack, OnTrack, OnTrack, OnTrack, OnTrack, OnTrack]);

    const view = step([OnTrack, OffTrack, AproachingPits, InPitStall, NotInWorld, undefined, 42]);

    expect(view.current).toEqual(["circuit", "circuit", "pitLane", "stall", null, null, null]);
  });

  it("leaves previous at the last in-world place through a NotInWorld tick, which lastSeenPitPlace reports", () => {
    seed([OnTrack, OnTrack]);
    step([OnTrack, AproachingPits]);

    const blink = step([OnTrack, NotInWorld]);

    expect(blink.current[1]).toBeNull();
    expect(blink.previous[1]).toBe("pitLane");
    expect(lastSeenPitPlace(blink, 1)).toBe("pitLane");

    // A second blinking tick still holds it.
    const again = step([OnTrack, NotInWorld]);

    expect(again.previous[1]).toBe("pitLane");
    expect(lastSeenPitPlace(again, 1)).toBe("pitLane");
    expect(lastSeenPitPlace(again, 0)).toBe("circuit");
  });

  it("reads null for a car never seen in the world since the seed", () => {
    seed([OnTrack, NotInWorld]);

    const view = step([OnTrack, NotInWorld]);

    expect(view.previous[1]).toBeNull();
    expect(lastSeenPitPlace(view, 1)).toBeNull();
  });

  it("reads an unreadable surface as null now and clears previous on the next tick", () => {
    seed([OnTrack, AproachingPits]);

    const unreadable = step([OnTrack, undefined]);

    expect(unreadable.current[1]).toBeNull();
    expect(unreadable.previous[1]).toBe("pitLane");

    const after = step([OnTrack, AproachingPits]);

    expect(after.previous[1]).toBeNull();
  });

  it("returns null without the surface array and leaves the baseline, so the edge is seen on the next tick", () => {
    seed([OnTrack, OnTrack]);

    expect(stepCarPitPlaces(slice, tick(undefined), null, null, true, NOW)).toBeNull();
    expect(slice.places).toEqual(["circuit", "circuit"]);
    expect(enteredPitLane(step([OnTrack, AproachingPits]), 1)).toBe(true);
  });

  it("stays unseeded on a tick without the surface array", () => {
    expect(stepCarPitPlaces(slice, tick(undefined), null, null, true, NOW)).toBeNull();
    expect(slice.seeded).toBe(false);
  });

  it("sizes the view to this tick's array when the field grows or shrinks", () => {
    seed([OnTrack]);

    const grown = step([OnTrack, AproachingPits]);

    expect(grown.previous).toEqual(["circuit", null]);
    expect(enteredPitLane(grown, 1)).toBe(false);

    const shrunk = step([OnTrack]);

    expect(shrunk.previous).toEqual(["circuit"]);
    expect(shrunk.current).toEqual(["circuit"]);
  });

  it("hands on a view the next tick does not rewrite", () => {
    seed([OnTrack]);

    const first = step([AproachingPits]);

    step([InPitStall]);

    expect(first.previous).toEqual(["circuit"]);
    expect(first.current).toEqual(["pitLane"]);
  });

  describe("a throw", () => {
    /** Surfaces whose read of `carIdx` throws while `fault.on`. */
    function faulty(values: number[], carIdx: number, fault: { on: boolean }): number[] {
      const surfaces = values.slice();

      Object.defineProperty(surfaces, carIdx, {
        get: () => {
          if (fault.on) throw new Error("odd surface row");

          return values[carIdx];
        },
      });

      return surfaces;
    }

    it("hands on null through the translator's fallback and leaves the baseline, so the next tick sees the edge", () => {
      const steps = new TickSteps({
        boundary: createTickStepBoundary({ logger: silentLogger, now: () => 0 }),
        prefix: "translator:",
      });
      const fault = { on: true };

      seed([OnTrack, OnTrack]);

      const thrown = steps.fallbackValue("stepCarPitPlaces", null, () =>
        stepCarPitPlaces(slice, tick(faulty([OnTrack, AproachingPits], 1, fault)), null, null, true, NOW),
      );

      expect(thrown).toBeNull();
      expect(slice.places).toEqual(["circuit", "circuit"]);

      fault.on = false;

      expect(enteredPitLane(step([OnTrack, AproachingPits]), 1)).toBe(true);
    });

    it("in one car's read costs that car only under the translator's unit runner, whose baseline it keeps", () => {
      const steps = new TickSteps({
        boundary: createTickStepBoundary({ logger: silentLogger, now: () => 0 }),
        prefix: "translator:",
      });
      const fault = { on: true };

      seed([OnTrack, OnTrack, AproachingPits]);

      const view = steps.fallbackValue("stepCarPitPlaces", null, () =>
        stepCarPitPlaces(
          slice,
          tick(faulty([AproachingPits, AproachingPits, OnTrack], 1, fault)),
          null,
          null,
          true,
          NOW,
          steps.runUnit,
        ),
      );

      // The other cars are read and advanced: car 0's entry is seen this tick.
      expect(view).not.toBeNull();
      expect(view!.current).toEqual(["pitLane", null, "circuit"]);
      expect(enteredPitLane(view!, 0)).toBe(true);
      expect(enteredPitLane(view!, 1)).toBe(false);
      // The failed car keeps its baseline, so its entry is seen on the next tick.
      expect(slice.places).toEqual(["pitLane", "circuit", "circuit"]);

      fault.on = false;

      const next = step([AproachingPits, AproachingPits, OnTrack]);

      expect(enteredPitLane(next, 1)).toBe(true);
      expect(enteredPitLane(next, 0)).toBe(false);
    });

    it("on the seed tick leaves the tracker unseeded", () => {
      expect(() =>
        stepCarPitPlaces(slice, tick(faulty([OnTrack, OnTrack], 0, { on: true })), null, null, true, NOW),
      ).toThrow("odd surface row");
      expect(slice.seeded).toBe(false);
    });
  });

  it("re-seeds after the replay wipe's fresh slice, reading no edge across the glance", () => {
    seed([OnTrack, OnTrack]);
    step([OnTrack, OnTrack]);

    // The replay wipe recreates the slice (it is not in `preservedAcrossReplay`).
    slice = createCarPitPlaceState();

    expect(stepCarPitPlaces(slice, tick([OnTrack, AproachingPits]), null, null, true, NOW)).toBeNull();
    expect(enteredPitLane(step([OnTrack, AproachingPits]), 1)).toBe(false);
  });
});

describe("stepCarPitPlaces: a pit entry counts once it is confirmed (#1728)", () => {
  const TRACK_M = 4000;
  let slice: CarPitPlaceState;
  let seconds: number;
  let lap: number;

  /** One second on: car 0 on `surface`, `metres` past the zone's start, its pit-road flag as given. */
  function drive(
    surface: TrkLoc,
    metres: number,
    onPitRoad = false,
    firstRacingLapDone = true,
    confirmDistanceM: number | null = PIT_ENTRY_CONFIRM_M,
  ): CarPitPlaceTick | null {
    seconds += 1;

    return stepCarPitPlaces(
      slice,
      {
        CarIdxTrackSurface: [surface],
        CarIdxOnPitRoad: [onPitRoad],
        CarIdxLapDistPct: [surface === NotInWorld ? -1 : 0.5 + metres / TRACK_M],
        CarIdxLap: [lap],
        SessionTime: seconds,
        SessionTick: seconds * 60,
      } as unknown as TelemetryData,
      TRACK_M,
      confirmDistanceM,
      firstRacingLapDone,
      NOW + seconds * 1000,
    );
  }

  /** Every clip named while the car drives on along the track past the settle time, from `metres`. */
  function clipsFrom(metres: number): number[] {
    return Array.from({ length: PIT_ZONE_CLIP_SETTLE_S + 2 }, (_, i) => drive(OnTrack, metres + (i + 1) * 20)!.clipped)
      .flat()
      .map(({ carIdx }) => carIdx);
  }

  beforeEach(() => {
    slice = createCarPitPlaceState();
    seconds = 100;
    lap = 7;
    drive(OnTrack, -50);
  });

  it("names a clip with the lap and the time the car left the zone, not those of the tick it is settled on (#2067)", () => {
    drive(AproachingPits, 0);
    drive(OnTrack, 80);

    const leftAt = NOW + seconds * 1000;

    // Over the start/finish line meanwhile.
    lap = 8;

    for (let i = 1; i < PIT_ZONE_CLIP_SETTLE_S; i++) expect(drive(OnTrack, 80 + i * 20)!.clipped).toEqual([]);

    expect(drive(OnTrack, 80 + PIT_ZONE_CLIP_SETTLE_S * 20)!.clipped).toEqual([
      { carIdx: 0, lap: 7, pct: 0.5 + 80 / TRACK_M, long: false, leftAt },
    ]);
  });

  it("keeps a car that clips the approach zone on the circuit for every reader", () => {
    const zone = drive(AproachingPits, 0);

    expect(zone).toMatchObject({ current: ["circuit"], approaching: [0], confirmed: [], clipped: [] });
    expect(lastSeenPitPlace(zone!, 0)).toBe("circuit");
    expect(drive(AproachingPits, 40)).toMatchObject({ current: ["circuit"], approaching: [0] });
    expect(drive(OnTrack, 80)).toMatchObject({
      current: ["circuit"],
      previous: ["circuit"],
      approaching: [],
      confirmed: [],
      clipped: [],
    });
    expect(clipsFrom(80)).toEqual([0]);
  });

  it("names no clip for a car that left the zone before the first racing lap was done, though it is by the time the clip would count (#2066)", () => {
    drive(AproachingPits, 0, false, false);
    drive(OnTrack, 40, false, false);
    expect(clipsFrom(40)).toEqual([]);

    // The next one counts.
    drive(AproachingPits, 0);
    drive(OnTrack, 40);
    expect(clipsFrom(40)).toEqual([0]);
  });

  it("names no clip for a car that came into the zone on the first lap and left it on the second (#2066)", () => {
    drive(AproachingPits, 0, false, false);
    drive(OnTrack, 40);
    expect(clipsFrom(40)).toEqual([]);
  });

  it("names a car that leaves the zone over the grass as clipping it once it is back on the track", () => {
    drive(AproachingPits, 0);
    expect(drive(TrkLoc.OffTrack, 30)).toMatchObject({ clipped: [] });
    expect(drive(TrkLoc.OffTrack, 60)).toMatchObject({ clipped: [] });
    expect(drive(OnTrack, 90)).toMatchObject({ clipped: [] });
    expect(clipsFrom(90)).toEqual([0]);
  });

  it("names no clip for a car that wavers over the zone's edge on its way into the pits", () => {
    drive(AproachingPits, 0);
    drive(OnTrack, 12);
    drive(OnTrack, 20);
    drive(AproachingPits, 30);
    // Still undecided when the time is up: the open approach decides.
    seconds += PIT_ZONE_CLIP_SETTLE_S;
    expect(drive(AproachingPits, 40)).toMatchObject({ approaching: [0], clipped: [] });
    expect(drive(AproachingPits, 80, true)).toMatchObject({ confirmed: [0], clipped: [] });
    expect(drive(InPitStall, 200)).toMatchObject({ clipped: [] });
    expect(clipsFrom(200)).toEqual([]);
  });

  it("names no clip for a car that left the world before the time was up, wherever it comes back", () => {
    drive(AproachingPits, 0);
    drive(OnTrack, 40);
    drive(NotInWorld, 0);
    seconds += PIT_ZONE_CLIP_SETTLE_S;
    expect(drive(NotInWorld, 0)).toMatchObject({ clipped: [] });
    expect(clipsFrom(300)).toEqual([]);
  });

  it("names no clip for a car that runs over the grass into the pits, is moved, or has just rejoined", () => {
    drive(AproachingPits, 0);
    drive(TrkLoc.OffTrack, 20);
    drive(AproachingPits, 25);
    expect(drive(AproachingPits, 39, true)).toMatchObject({ confirmed: [0], clipped: [] });
    drive(OnTrack, 80);
    drive(AproachingPits, 100);
    expect(clipsFrom(100)).toEqual([]);

    seconds += PIT_ZONE_CLIP_REJOIN_S;
    drive(OnTrack, 160);
    drive(AproachingPits, 170);
    // Half a lap away a second later: moved there.
    expect(clipsFrom(1900)).toEqual([]);

    // The same from the grass beside the zone.
    drive(AproachingPits, 1900);
    drive(TrkLoc.OffTrack, 1910);
    expect(clipsFrom(200)).toEqual([]);

    drive(AproachingPits, 400);
    expect(clipsFrom(430)).toEqual([0]);
  });

  it("confirms at the pit-road flag, once", () => {
    drive(AproachingPits, 0);

    expect(drive(AproachingPits, 39, true)).toMatchObject({
      current: ["pitLane"],
      previous: ["circuit"],
      approaching: [],
      confirmed: [0],
    });
    expect(drive(AproachingPits, 60, true)).toMatchObject({ current: ["pitLane"], confirmed: [], clipped: [] });
  });

  it("confirms by the distance driven in a long zone, before the flag", () => {
    drive(AproachingPits, 0);
    drive(AproachingPits, 60);

    expect(drive(AproachingPits, 120)).toMatchObject({ current: ["pitLane"], confirmed: [0] });
  });

  describe("a racing line that stays in the zone for over 100 m (#2227)", () => {
    /** Through 140 m of the zone, to the tick back on `surface`. */
    function longClip(confirmDistanceM: number | null, surface: TrkLoc = OnTrack): (CarPitPlaceTick | null)[] {
      return [
        ...[0, 45, 90, 135].map((metres) => drive(AproachingPits, metres, false, true, confirmDistanceM)),
        drive(surface, 150, false, true, confirmDistanceM),
      ];
    }

    it("is no entry for any reader where no distance confirms one, and is named as a clip", () => {
      for (const view of longClip(null)) expect(view).toMatchObject({ current: ["circuit"], confirmed: [] });

      expect(clipsFrom(150)).toEqual([0]);
    });

    it.each([null, PIT_ENTRY_CONFIRM_M])("is known to be a long one when the confirm distance is %s", (confirm) => {
      longClip(confirm);
      expect(slice.leftZone[0]).toMatchObject({ long: true });
    });

    it("is known to be a long one over the grass where no distance confirms one", () => {
      longClip(null, OffTrack);
      drive(OnTrack, 180, false, true, null);
      expect(slice.leftZone[0]).toMatchObject({ long: true });
    });

    it.each([null, PIT_ENTRY_CONFIRM_M])("is still a long one after the grass and the zone again, at %s", (confirm) => {
      longClip(confirm, OffTrack);
      drive(AproachingPits, 165, false, true, confirm);
      drive(OnTrack, 180, false, true, confirm);
      expect(slice.leftZone[0]).toMatchObject({ long: true });
    });

    it("is still a long one after wavering over the zone's edge", () => {
      longClip(null);
      drive(OnTrack, 155, false, true, null);
      drive(AproachingPits, 160, false, true, null);
      drive(OnTrack, 170, false, true, null);
      expect(slice.leftZone[0]).toMatchObject({ long: true });
    });

    it.each<[string, () => void]>([
      ["straight into the zone", () => {}],
      [
        "and parked there",
        () => {
          for (let i = 0; i < 25; i++) drive(AproachingPits, 1900, false, true, null);
        },
      ],
      ["after wavering back into the zone", () => drive(AproachingPits, 165, false, true, null)],
    ])("is a short one for a car moved %s after a long one", (_, first) => {
      longClip(null);
      first();
      drive(AproachingPits, 1900, false, true, null);
      drive(OnTrack, 1910, false, true, null);
      expect(slice.leftZone[0]).toMatchObject({ long: false });
    });

    it("is still a long one when the car rolled back in the zone", () => {
      for (const metres of [0, 60, 120, 80, 50]) drive(AproachingPits, metres, false, true, null);

      drive(OnTrack, 45, false, true, null);
      expect(slice.leftZone[0]).toMatchObject({ long: true });
    });

    it.each([OnTrack, AproachingPits])("starts over when the car was moved to surface %s", (surface) => {
      for (const metres of [0, 60, 120]) drive(AproachingPits, metres, false, true, null);

      drive(surface, 1900, false, true, null);
      expect(slice.drivenLong[0]).toBe(false);
    });

    it("starts over when the car was moved from the grass", () => {
      longClip(null, OffTrack);
      drive(OffTrack, 1900, false, true, null);
      expect(slice.drivenLong[0]).toBe(false);
    });

    it("says nothing of the next approach", () => {
      longClip(PIT_ENTRY_CONFIRM_M);
      drive(OnTrack, 180);
      expect(slice.drivenLong[0]).toBe(false);
    });

    it("is no long one when it left the zone sooner", () => {
      for (const metres of [0, 45, 90]) drive(AproachingPits, metres, false, true, null);

      drive(OnTrack, 95, false, true, null);
      expect(slice.leftZone[0]).toMatchObject({ long: false });
    });

    it("is confirmed at the pit-road flag there, however far the car has driven", () => {
      drive(AproachingPits, 0, false, true, null);
      drive(AproachingPits, 80, false, true, null);
      expect(drive(AproachingPits, 160, false, true, null)).toMatchObject({ approaching: [0], confirmed: [] });
      expect(drive(AproachingPits, 200, true, true, null)).toMatchObject({ current: ["pitLane"], confirmed: [0] });
    });

    it("is named as a clip when the distance confirmed it and the car then came back", () => {
      expect(longClip(PIT_ENTRY_CONFIRM_M).flatMap((view) => view!.confirmed)).toEqual([0]);
      expect(clipsFrom(150)).toEqual([0]);

      // It was never in the pits, so the next one counts at once too.
      longClip(PIT_ENTRY_CONFIRM_M);
      expect(clipsFrom(150)).toEqual([0]);
    });

    it("is named as one over the grass too", () => {
      longClip(PIT_ENTRY_CONFIRM_M, OffTrack);
      drive(OnTrack, 180);
      // Still known to be a long one, which has to wait for the pit-road line.
      expect(slice.leftZone[0]).toMatchObject({ long: true });
      expect(clipsFrom(180)).toEqual([0]);
    });

    it.each<[string, () => void]>([
      ["reached pit road", () => drive(AproachingPits, 180, true)],
      ["reached pit road where the surface reads as track", () => drive(OnTrack, 180, true)],
      ["reached its stall", () => drive(InPitStall, 180)],
      [
        "was next seen long after a blink",
        () => {
          drive(NotInWorld, 0);
          seconds += PIT_APPROACH_MAX_ABSENCE_S;
        },
      ],
      [
        "left the world for longer than a blink",
        () => {
          for (let i = 0; i <= PIT_APPROACH_MAX_ABSENCE_S; i++) drive(NotInWorld, 0);
        },
      ],
    ])("is no clip when the car %s after the distance had confirmed it", (_, then) => {
      for (const metres of [0, 60, 120]) drive(AproachingPits, metres);

      then();
      drive(OnTrack, 220);
      expect(clipsFrom(220)).toEqual([]);
    });

    it("is named as one though the car blinked out of the world in between", () => {
      for (const metres of [0, 60, 120]) drive(AproachingPits, metres);

      drive(NotInWorld, 0);
      drive(AproachingPits, 150);
      drive(OnTrack, 170);
      expect(clipsFrom(170)).toEqual([0]);
    });

    it("is named as one though its position could not be read for a tick in between", () => {
      for (const metres of [0, 60, 120]) drive(AproachingPits, metres);

      drive(AproachingPits, Number.NaN);
      drive(OnTrack, 160);
      expect(clipsFrom(160)).toEqual([0]);
    });

    it("is no clip when the car was moved out of the zone", () => {
      for (const metres of [0, 60, 120]) drive(AproachingPits, metres);

      drive(OnTrack, 1900);
      expect(clipsFrom(1900)).toEqual([]);
    });

    it("is no clip before the first racing lap is done", () => {
      for (const metres of [0, 60, 120]) drive(AproachingPits, metres, false, false);

      drive(OnTrack, 150);
      expect(clipsFrom(150)).toEqual([]);
    });

    it("is no clip for a car just out of the pits, however long the zone goes on past the exit", () => {
      drive(InPitStall, 0, true);
      drive(OnTrack, 40);

      // Into the zone 2 s after rejoining, and out of it 28 s after.
      for (let metres = 60; metres <= 840; metres += 30) drive(AproachingPits, metres);

      drive(OnTrack, 870);
      expect(clipsFrom(870)).toEqual([]);
    });

    it("stays open when the track becomes known for it while the car is in the zone", () => {
      drive(AproachingPits, 0);
      drive(AproachingPits, 80);
      expect(drive(AproachingPits, 140, false, true, null)).toMatchObject({ approaching: [0], confirmed: [] });
      drive(OnTrack, 160, false, true, null);
      expect(clipsFrom(160)).toEqual([0]);
    });
  });

  it("confirms at the stall for a car that was out of the world across the pit-road line", () => {
    drive(AproachingPits, 0);

    expect(drive(NotInWorld, 0)).toMatchObject({ current: [null], approaching: [0], confirmed: [], clipped: [] });
    expect(slice.places).toEqual(["circuit"]);
    expect(drive(InPitStall, 80)).toMatchObject({ current: ["stall"], previous: ["circuit"], confirmed: [0] });
  });

  it("reads a car that jumps to its stall as placed there, not as an entry", () => {
    drive(AproachingPits, 0);

    expect(drive(InPitStall, 1500)).toMatchObject({ current: ["stall"], approaching: [], confirmed: [], clipped: [] });
  });

  it("reads the drive out of the stall and a car first seen in the zone as in the pit lane at once", () => {
    drive(InPitStall, 200);
    expect(drive(AproachingPits, 220)).toMatchObject({
      current: ["pitLane"],
      approaching: [],
      confirmed: [],
      clipped: [],
    });

    slice = createCarPitPlaceState();
    drive(NotInWorld, 0);
    expect(drive(AproachingPits, 0)).toMatchObject({
      current: ["pitLane"],
      approaching: [],
      confirmed: [],
      clipped: [],
    });
  });

  it("still names a car whose read threw on its approach, and confirms it on the next tick", () => {
    const steps = new TickSteps({
      boundary: createTickStepBoundary({ logger: silentLogger, now: () => 0 }),
      prefix: "translator:",
    });
    const pcts = Object.defineProperty([0], 0, {
      get: () => {
        throw new Error("odd lap fraction");
      },
    });

    drive(AproachingPits, 0);

    const thrown = steps.fallbackValue("stepCarPitPlaces", null, () =>
      stepCarPitPlaces(
        slice,
        { CarIdxTrackSurface: [AproachingPits], CarIdxLapDistPct: pcts } as unknown as TelemetryData,
        TRACK_M,
        PIT_ENTRY_CONFIRM_M,
        true,
        NOW,
        steps.runUnit,
      ),
    );

    expect(thrown).toMatchObject({
      current: [null],
      previous: ["circuit"],
      approaching: [0],
      confirmed: [],
      clipped: [],
    });
    expect(drive(AproachingPits, 39, true)).toMatchObject({ current: ["pitLane"], confirmed: [0] });
  });
});

describe("enteredPitLane (#1926)", () => {
  const view = (previous: CarPitPlaceTick["previous"], current: CarPitPlaceTick["current"]): CarPitPlaceTick => ({
    previous,
    current,
    approaching: [],
    confirmed: [],
    clipped: [],
  });

  it("is true for exactly the cars whose entry was confirmed on this tick (#1728)", () => {
    const tickView: CarPitPlaceTick = { ...view(["circuit", "circuit"], ["pitLane", "stall"]), confirmed: [0, 1] };

    expect(enteredPitLane(tickView, 0)).toBe(true);
    expect(enteredPitLane(tickView, 1)).toBe(true);
    expect(enteredPitLane(tickView, 2)).toBe(false);
  });

  it("is false for a change of place alone: the drive out of the stall (#1212), and a car placed in its stall", () => {
    expect(enteredPitLane(view(["stall"], ["pitLane"]), 0)).toBe(false);
    expect(enteredPitLane(view([null], ["stall"]), 0)).toBe(false);
    expect(enteredPitLane(view([null], ["pitLane"]), 0)).toBe(false);
  });

  it("is false out of the world and past the array", () => {
    expect(enteredPitLane(view(["circuit"], [null]), 0)).toBe(false);
    expect(enteredPitLane(view(["circuit"], ["pitLane"]), 5)).toBe(false);
  });

  it("reads a car that blinked out on the way in through the tracker: circuit, NotInWorld, pit lane", () => {
    const slice = createCarPitPlaceState();

    stepCarPitPlaces(slice, tick([OnTrack]), null, null, true, NOW);
    stepCarPitPlaces(slice, tick([NotInWorld]), null, null, true, NOW);

    expect(enteredPitLane(stepCarPitPlaces(slice, tick([AproachingPits]), null, null, true, NOW)!, 0)).toBe(true);
  });

  it("never reads a towed car's drive out as an entry: circuit, NotInWorld, stall, pit lane", () => {
    const slice = createCarPitPlaceState();
    const seen: boolean[] = [];

    stepCarPitPlaces(slice, tick([OnTrack]), null, null, true, NOW);

    for (const surface of [NotInWorld, InPitStall, AproachingPits, OnTrack]) {
      seen.push(enteredPitLane(stepCarPitPlaces(slice, tick([surface]), null, null, true, NOW)!, 0));
    }

    expect(seen).toEqual([false, false, false, false]);
  });
});

describe("lastSeenPitPlace (#1926)", () => {
  it("is current when in the world, else previous, else null", () => {
    const view: CarPitPlaceTick = {
      previous: ["circuit", "stall", null],
      current: ["pitLane", null, null],
      approaching: [],
      confirmed: [],
      clipped: [],
    };

    expect(lastSeenPitPlace(view, 0)).toBe("pitLane");
    expect(lastSeenPitPlace(view, 1)).toBe("stall");
    expect(lastSeenPitPlace(view, 2)).toBeNull();
    expect(lastSeenPitPlace(view, 9)).toBeNull();
  });
});
