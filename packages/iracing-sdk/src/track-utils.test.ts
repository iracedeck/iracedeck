import { describe, expect, it } from "vitest";

import {
  carInWorld,
  carLapPosition,
  findNearestCarOnTrack,
  forwardGapMeters,
  LAP_FRACTION_LINE_TOLERANCE,
  nearestCarGapMeters,
  readLapFraction,
} from "./track-utils.js";
import type { TelemetryData } from "./types.js";
import { TrkLoc } from "./types.js";

function makeTelemetry(
  refCarIdx: number,
  cars: Array<{ idx: number; laps: number; dist: number; trackSurface?: TrkLoc }>,
) {
  const maxIdx = Math.max(...cars.map((c) => c.idx), refCarIdx, 0);
  const lapCompleted = new Array(maxIdx + 1).fill(-1);
  const lapDistPct = new Array(maxIdx + 1).fill(-1);
  // Empty slots default to NotInWorld; listed cars default to OnTrack unless overridden.
  const trackSurface = new Array(maxIdx + 1).fill(TrkLoc.NotInWorld);

  for (const car of cars) {
    lapCompleted[car.idx] = car.laps;
    lapDistPct[car.idx] = car.dist;
    trackSurface[car.idx] = car.trackSurface ?? TrkLoc.OnTrack;
  }

  return {
    CarIdxLapCompleted: lapCompleted,
    CarIdxLapDistPct: lapDistPct,
    CarIdxTrackSurface: trackSurface,
  };
}

describe("carInWorld", () => {
  /** Per-car telemetry arrays; index 0 is unused padding. */
  function telemetry(cars: Array<{ idx: number; dist: number; surface?: TrkLoc; laps?: number }>): TelemetryData {
    const size = 8;
    const lapDistPct = new Array<number>(size).fill(-1);
    const trackSurface = new Array<number>(size).fill(TrkLoc.NotInWorld);
    const lapCompleted = new Array<number>(size).fill(-1);

    for (const car of cars) {
      lapDistPct[car.idx] = car.dist;
      trackSurface[car.idx] = car.surface ?? TrkLoc.OnTrack;
      lapCompleted[car.idx] = car.laps ?? -1;
    }

    return {
      CarIdxLapDistPct: lapDistPct,
      CarIdxTrackSurface: trackSurface,
      CarIdxLapCompleted: lapCompleted,
    } as unknown as TelemetryData;
  }

  it("counts a car with a valid distance and an in-world surface as present", () => {
    expect(carInWorld(telemetry([{ idx: 2, dist: 0.4, laps: 7 }]))(2)).toBe(true);
  });

  it("counts a car that has completed no laps as present (the #307 / #968 rule)", () => {
    // Formation lap: valid distance, on track, but CarIdxLapCompleted is still -1.
    // Lap count must not enter this test.
    expect(carInWorld(telemetry([{ idx: 2, dist: 0.4, laps: -1 }]))(2)).toBe(true);
  });

  it("rejects a car whose surface is NotInWorld even with stale valid lap telemetry (#885)", () => {
    expect(carInWorld(telemetry([{ idx: 2, dist: 0.4, surface: TrkLoc.NotInWorld, laps: 7 }]))(2)).toBe(false);
  });

  it("rejects a car with no valid lap distance", () => {
    expect(carInWorld(telemetry([{ idx: 2, dist: -1 }]))(2)).toBe(false);
  });

  it("counts a car a hair below zero as at the line, and one at -1 as nowhere (#1742)", () => {
    // The near-zero fraction a car can read the tick after crossing the line is
    // a reading (readLapFraction); the -1 sentinel is not.
    const field = telemetry([
      { idx: 2, dist: -0.00004 },
      { idx: 3, dist: -1 },
    ]);

    expect(carInWorld(field)(2)).toBe(true);
    expect(carInWorld(field)(3)).toBe(false);
  });

  it("accepts every off-track-but-in-world surface (a car in the pits is still there)", () => {
    for (const surface of [TrkLoc.OffTrack, TrkLoc.InPitStall, TrkLoc.AproachingPits] as const) {
      expect(carInWorld(telemetry([{ idx: 2, dist: 0.4, surface }]))(2), `surface ${surface}`).toBe(true);
    }
  });

  it("counts every car as present when the per-car arrays are missing (out of session)", () => {
    expect(carInWorld(null)(2)).toBe(true);
    expect(carInWorld({} as unknown as TelemetryData)(2)).toBe(true);
  });

  it("rejects a carIdx past the end of the per-car arrays", () => {
    // The competitor list can outrun the telemetry arrays (a sparse / shorter
    // capture); an out-of-range slot is absence, not a pass.
    expect(carInWorld(telemetry([{ idx: 2, dist: 0.4 }]))(99)).toBe(false);
  });

  it("treats a missing track-surface array as no evidence of absence", () => {
    const noSurface = { CarIdxLapDistPct: [0.1, 0.2, 0.3] } as unknown as TelemetryData;

    expect(carInWorld(noSurface)(1)).toBe(true);
  });
});

describe("readLapFraction (#1682)", () => {
  it("returns a fraction on the lap as it stands", () => {
    expect(readLapFraction(0)).toBe(0);
    expect(readLapFraction(0.5)).toBe(0.5);
    expect(readLapFraction(0.9999)).toBe(0.9999);
    expect(readLapFraction(1.0)).toBe(1.0);
  });

  it("returns a fraction a hair below zero unclamped: the car is at the line", () => {
    expect(readLapFraction(-0.00004)).toBe(-0.00004);
    expect(7 + readLapFraction(-0.00004)!).toBeCloseTo(6.99996, 10);
  });

  it("reads the tolerance's own boundary as nowhere", () => {
    expect(LAP_FRACTION_LINE_TOLERANCE).toBe(0.001);
    expect(readLapFraction(-LAP_FRACTION_LINE_TOLERANCE)).toBeNull();
    expect(readLapFraction(-0.0009)).toBe(-0.0009);
  });

  it("returns a fraction past 1 unclamped: the car is just over the line (#2108)", () => {
    expect(readLapFraction(1.0000126)).toBe(1.0000126);
  });

  it("reads iRacing's not-in-world sentinel as nowhere", () => {
    expect(readLapFraction(-1)).toBeNull();
  });

  it("reads a non-finite or non-numeric value as nowhere", () => {
    expect(readLapFraction(Number.NaN)).toBeNull();
    expect(readLapFraction(Number.POSITIVE_INFINITY)).toBeNull();
    expect(readLapFraction(undefined)).toBeNull();
    expect(readLapFraction(null)).toBeNull();
    expect(readLapFraction("0.5")).toBeNull();
  });
});

describe("findNearestCarOnTrack", () => {
  it("should find the physically closest car ahead", () => {
    const telemetry = makeTelemetry(2, [
      { idx: 1, laps: 5, dist: 0.8 },
      { idx: 2, laps: 5, dist: 0.5 },
      { idx: 3, laps: 5, dist: 0.2 },
    ]);

    expect(findNearestCarOnTrack(telemetry, 2, "ahead")).toBe(1);
  });

  it("should find the physically closest car behind", () => {
    const telemetry = makeTelemetry(2, [
      { idx: 1, laps: 5, dist: 0.8 },
      { idx: 2, laps: 5, dist: 0.5 },
      { idx: 3, laps: 5, dist: 0.2 },
    ]);

    expect(findNearestCarOnTrack(telemetry, 2, "behind")).toBe(3);
  });

  it("should wrap around at start/finish when looking ahead", () => {
    const telemetry = makeTelemetry(1, [
      { idx: 1, laps: 5, dist: 0.95 },
      { idx: 2, laps: 5, dist: 0.5 },
      { idx: 3, laps: 5, dist: 0.05 },
    ]);

    expect(findNearestCarOnTrack(telemetry, 1, "ahead")).toBe(3);
  });

  it("should wrap around at start/finish when looking behind", () => {
    const telemetry = makeTelemetry(3, [
      { idx: 1, laps: 5, dist: 0.95 },
      { idx: 2, laps: 5, dist: 0.5 },
      { idx: 3, laps: 5, dist: 0.05 },
    ]);

    expect(findNearestCarOnTrack(telemetry, 3, "behind")).toBe(1);
  });

  it("should use physical proximity regardless of lap count", () => {
    const telemetry = makeTelemetry(2, [
      { idx: 1, laps: 6, dist: 0.2 },
      { idx: 2, laps: 5, dist: 0.9 },
      { idx: 3, laps: 5, dist: 0.1 },
    ]);

    expect(findNearestCarOnTrack(telemetry, 2, "ahead")).toBe(3);
    expect(findNearestCarOnTrack(telemetry, 2, "behind")).toBe(1);
  });

  it("should skip cars with no track position", () => {
    const telemetry = makeTelemetry(3, [
      { idx: 1, laps: 5, dist: 0.8 },
      { idx: 2, laps: 5, dist: -1 },
      { idx: 3, laps: 5, dist: 0.2 },
    ]);

    expect(findNearestCarOnTrack(telemetry, 3, "ahead")).toBe(1);
  });

  it("should skip cars flagged as NotInWorld even with a stale track position", () => {
    const telemetry = makeTelemetry(3, [
      { idx: 1, laps: 5, dist: 0.8 },
      { idx: 2, laps: 5, dist: 0.5, trackSurface: TrkLoc.NotInWorld },
      { idx: 3, laps: 5, dist: 0.2 },
    ]);

    expect(findNearestCarOnTrack(telemetry, 3, "ahead")).toBe(1);
  });

  it("should include cars during a warmup/pace lap (CarIdxLapCompleted still -1)", () => {
    // Real scenario from telemetry-snapshot-20260417-081043: everyone is on the formation
    // lap, so CarIdxLapCompleted is -1 for all cars even though CarIdxLapDistPct is valid.
    const telemetry = makeTelemetry(14, [
      { idx: 1, laps: -1, dist: 0.8173747 },
      { idx: 11, laps: -1, dist: 0.8009607 },
      { idx: 14, laps: -1, dist: 0.8019581 },
      { idx: 17, laps: -1, dist: 0.8063871 },
    ]);

    expect(findNearestCarOnTrack(telemetry, 14, "ahead")).toBe(17);
    expect(findNearestCarOnTrack(telemetry, 14, "behind")).toBe(11);
  });

  it("should apply skipIdx filter", () => {
    const telemetry = makeTelemetry(3, [
      { idx: 1, laps: 5, dist: 0.8 },
      { idx: 2, laps: 5, dist: 0.3 },
      { idx: 3, laps: 5, dist: 0.2 },
    ]);

    // Skip idx 2, so ahead should be idx 1 instead
    expect(findNearestCarOnTrack(telemetry, 3, "ahead", { skipIdx: (idx) => idx === 2 })).toBe(1);
  });

  it("should include cars flagged as on pit road", () => {
    const telemetry = makeTelemetry(3, [
      { idx: 1, laps: 5, dist: 0.8 },
      { idx: 2, laps: 5, dist: 0.3 },
      { idx: 3, laps: 5, dist: 0.2 },
    ]);

    (telemetry as Record<string, unknown>).CarIdxOnPitRoad = [false, false, true, false];
    expect(findNearestCarOnTrack(telemetry, 3, "ahead")).toBe(2);
  });

  it("should return null when telemetry is null", () => {
    expect(findNearestCarOnTrack(null, 0, "ahead")).toBeNull();
  });

  it("should return null when referenceCarIdx is negative", () => {
    const telemetry = makeTelemetry(0, [{ idx: 0, laps: 5, dist: 0.5 }]);

    expect(findNearestCarOnTrack(telemetry, -1, "ahead")).toBeNull();
  });

  it("should return null when no candidates exist", () => {
    const telemetry = makeTelemetry(1, [{ idx: 1, laps: 5, dist: 0.5 }]);

    expect(findNearestCarOnTrack(telemetry, 1, "ahead")).toBeNull();
    expect(findNearestCarOnTrack(telemetry, 1, "behind")).toBeNull();
  });

  it("should return the only candidate for both directions", () => {
    const telemetry = makeTelemetry(1, [
      { idx: 1, laps: 5, dist: 0.5 },
      { idx: 2, laps: 5, dist: 0.8 },
    ]);

    expect(findNearestCarOnTrack(telemetry, 1, "ahead")).toBe(2);
    expect(findNearestCarOnTrack(telemetry, 1, "behind")).toBe(2);
  });

  it("should navigate from inactive reference car using its track position", () => {
    const telemetry = makeTelemetry(5, [
      { idx: 1, laps: 5, dist: 0.8 },
      { idx: 2, laps: 5, dist: 0.5 },
      { idx: 5, laps: -1, dist: 0.6 },
    ]);

    expect(findNearestCarOnTrack(telemetry, 5, "ahead")).toBe(1);
    expect(findNearestCarOnTrack(telemetry, 5, "behind")).toBe(2);
  });

  it("should fall back to car closest to S/F when reference has no position", () => {
    const telemetry = makeTelemetry(5, [
      { idx: 1, laps: 5, dist: 0.1 },
      { idx: 2, laps: 5, dist: 0.5 },
      { idx: 3, laps: 5, dist: 0.95 },
    ]);

    expect(findNearestCarOnTrack(telemetry, 5, "ahead")).toBe(3);
    expect(findNearestCarOnTrack(telemetry, 5, "behind")).toBe(3);
  });

  it("should fall back when reference car has no lap data", () => {
    const telemetry = makeTelemetry(99, [
      { idx: 1, laps: 5, dist: 0.8 },
      { idx: 2, laps: 5, dist: 0.5 },
    ]);

    expect(findNearestCarOnTrack(telemetry, 99, "ahead")).toBe(1);
    expect(findNearestCarOnTrack(telemetry, 99, "behind")).toBe(1);
  });

  // Real telemetry data from telemetry-snapshot-20260328-211129.json
  const snapshot211129 = [
    { idx: 2, laps: 11, dist: 0.38954538106918335 },
    { idx: 3, laps: 12, dist: 0.5192081332206726 },
    { idx: 5, laps: 9, dist: 0.48601317405700684 },
    { idx: 6, laps: 12, dist: 0.43214255571365356 },
    { idx: 8, laps: 12, dist: 0.14112484455108643 },
    { idx: 9, laps: 12, dist: 0.5137969255447388 },
    { idx: 11, laps: 12, dist: 0.44958096742630005 },
    { idx: 12, laps: 12, dist: 0.2255899459123611 },
    { idx: 13, laps: 12, dist: 0.2612520456314087 },
    { idx: 14, laps: 12, dist: 0.36889901757240295 },
    { idx: 15, laps: 12, dist: 0.265424907207489 },
    { idx: 16, laps: 4, dist: 0.04441389814019203 },
    { idx: 17, laps: 12, dist: 0.26450181007385254 },
    { idx: 18, laps: 12, dist: 0.45216333866119385 },
    { idx: 19, laps: 12, dist: 0.3390771448612213 },
    { idx: 20, laps: 12, dist: 0.39654332399368286 },
    { idx: 22, laps: 12, dist: 0.25014644861221313 },
    { idx: 23, laps: 5, dist: 0.05720538645982742 },
    { idx: 24, laps: 12, dist: 0.5042067170143127 },
  ];

  it("should match real telemetry — camera on #15 Niklas", () => {
    const telemetry = makeTelemetry(15, snapshot211129);

    expect(findNearestCarOnTrack(telemetry, 15, "ahead")).toBe(19);
    expect(findNearestCarOnTrack(telemetry, 15, "behind")).toBe(17);
  });

  it("should match real telemetry — camera on #16 near start/finish", () => {
    const telemetry = makeTelemetry(16, snapshot211129);

    expect(findNearestCarOnTrack(telemetry, 16, "ahead")).toBe(23);
    expect(findNearestCarOnTrack(telemetry, 16, "behind")).toBe(3);
  });

  it("should match real telemetry — disconnected #10 falls back to closest to S/F", () => {
    const telemetry = makeTelemetry(10, [
      { idx: 3, laps: 2, dist: 0.9950405955314636 },
      { idx: 11, laps: 1, dist: 0.08401884138584137 },
      { idx: 12, laps: 0, dist: 0.9472545981407166 },
      { idx: 14, laps: 2, dist: 0.15486976504325867 },
      { idx: 16, laps: 1, dist: 0.08401890844106674 },
    ]);

    expect(findNearestCarOnTrack(telemetry, 10, "ahead")).toBe(3);
    expect(findNearestCarOnTrack(telemetry, 10, "behind")).toBe(3);
  });

  describe("a reference car a hair below zero is at the line (#1742)", () => {
    // Reference car 1 reads -0.00004, which sits at 0.99996 on the lap. Car 2
    // is just ahead across the line, car 3 a little behind, car 4 near the
    // start/finish line on the far side (the fallback would pick it).
    const field = makeTelemetry(1, [
      { idx: 1, laps: 5, dist: -0.00004 },
      { idx: 2, laps: 5, dist: 0.01 },
      { idx: 3, laps: 4, dist: 0.95 },
      { idx: 4, laps: 4, dist: 0.999 },
    ]);

    it("measures round the lap from it rather than falling back", () => {
      expect(findNearestCarOnTrack(field, 1, "ahead")).toBe(2);
      // Behind, car 4 at 0.999 is 0.00096 back; without a reference position
      // the fallback would pick it for both directions.
      expect(findNearestCarOnTrack(field, 1, "behind")).toBe(4);
    });

    it("places a candidate a hair below zero just short of the line, from a reference past it", () => {
      const short = makeTelemetry(1, [
        { idx: 1, laps: 5, dist: 0.99999 },
        { idx: 2, laps: 5, dist: 0.5 },
        { idx: 3, laps: 6, dist: -0.00004 },
      ]);

      // Car 3 at -0.00004 sits at 0.99996, 0.00003 behind the reference.
      expect(findNearestCarOnTrack(short, 1, "behind")).toBe(3);
      expect(findNearestCarOnTrack(short, 1, "ahead")).toBe(2);
    });

    it("still finds that candidate ahead when it is the only one, round the lap", () => {
      const alone = makeTelemetry(1, [
        { idx: 1, laps: 5, dist: 0.99999 },
        { idx: 3, laps: 6, dist: -0.00004 },
      ]);

      // Ahead it is 0.99997 round the lap. A raw (x - y + 1) % 1 reads
      // -0.00003, which the dist > 0 test drops, leaving no car at all.
      expect(findNearestCarOnTrack(alone, 1, "ahead")).toBe(3);
    });

    it("falls back when the reference reads -1", () => {
      const gone = makeTelemetry(1, [
        { idx: 1, laps: 5, dist: -1 },
        { idx: 2, laps: 5, dist: 0.3 },
        { idx: 3, laps: 4, dist: 0.99 },
      ]);

      expect(findNearestCarOnTrack(gone, 1, "ahead")).toBe(3);
      expect(findNearestCarOnTrack(gone, 1, "behind")).toBe(3);
    });

    it("takes a candidate a hair below zero as nearest the line in the fallback", () => {
      const fallback = makeTelemetry(1, [
        { idx: 1, laps: 5, dist: -1 },
        { idx: 2, laps: 5, dist: 0.002 },
        { idx: 3, laps: 4, dist: -0.00004 },
      ]);

      expect(findNearestCarOnTrack(fallback, 1, "ahead")).toBe(3);
    });
  });
});

describe("nearestCarGapMeters", () => {
  it("returns the smallest longitudinal gap to another in-world car", () => {
    // ref at 0.100; car 1 at 0.105 (0.005 ≈ 5 m on a 1000 m track), car 2 at 0.300.
    const telemetry = makeTelemetry(0, [
      { idx: 0, laps: 1, dist: 0.1 },
      { idx: 1, laps: 1, dist: 0.105 },
      { idx: 2, laps: 1, dist: 0.3 },
    ]) as unknown as TelemetryData;

    expect(nearestCarGapMeters(telemetry, 0, 1000)).toBeCloseTo(5);
  });

  it("measures the shortest way around the start/finish wrap", () => {
    const telemetry = makeTelemetry(0, [
      { idx: 0, laps: 1, dist: 0.99 },
      { idx: 1, laps: 1, dist: 0.01 },
    ]) as unknown as TelemetryData;

    expect(nearestCarGapMeters(telemetry, 0, 1000)).toBeCloseTo(20); // 0.02 × 1000
  });

  it("ignores cars not in the world", () => {
    const telemetry = makeTelemetry(0, [
      { idx: 0, laps: 1, dist: 0.1 },
      { idx: 1, laps: 1, dist: 0.101, trackSurface: TrkLoc.NotInWorld },
      { idx: 2, laps: 1, dist: 0.3 },
    ]) as unknown as TelemetryData;

    // idx 1 (1 m away) is skipped, so the nearest is idx 2 at 0.2 → 200 m.
    expect(nearestCarGapMeters(telemetry, 0, 1000)).toBeCloseTo(200);
  });

  it("measures from a reference car a hair below zero, and not from one at -1 (#1742)", () => {
    const atLine = makeTelemetry(0, [
      { idx: 0, laps: 1, dist: -0.00004 },
      { idx: 1, laps: 1, dist: 0.005 },
    ]) as unknown as TelemetryData;

    // -0.00004 sits at 0.99996: 0.00504 of a 1000 m lap to car 1.
    expect(nearestCarGapMeters(atLine, 0, 1000)).toBeCloseTo(5.04, 6);

    const gone = makeTelemetry(0, [
      { idx: 0, laps: 1, dist: -1 },
      { idx: 1, laps: 1, dist: 0.005 },
    ]) as unknown as TelemetryData;

    expect(nearestCarGapMeters(gone, 0, 1000)).toBeNull();
  });

  it("never reads a negative gap across the line from a reference just short of it (#1742)", () => {
    const telemetry = makeTelemetry(0, [
      { idx: 0, laps: 1, dist: 0.99999 },
      { idx: 1, laps: 2, dist: -0.00004 },
    ]) as unknown as TelemetryData;

    // Car 1 sits at 0.99996: 0.00003 of the lap, 0.03 m. A raw |x - y| would
    // read 1.00003, folded to -0.00003.
    expect(nearestCarGapMeters(telemetry, 0, 1000)).toBeCloseTo(0.03, 6);
  });

  it("returns null when there are no other cars, no telemetry, or no track length", () => {
    const solo = makeTelemetry(0, [{ idx: 0, laps: 1, dist: 0.1 }]) as unknown as TelemetryData;
    expect(nearestCarGapMeters(solo, 0, 1000)).toBeNull();
    expect(nearestCarGapMeters(null, 0, 1000)).toBeNull();

    const pair = makeTelemetry(0, [
      { idx: 0, laps: 1, dist: 0.1 },
      { idx: 1, laps: 1, dist: 0.2 },
    ]) as unknown as TelemetryData;
    expect(nearestCarGapMeters(pair, 0, 0)).toBeNull();
  });
});

describe("forwardGapMeters", () => {
  /** Three cars on a 1000 m lap: 0 at 100 m, 1 at 130 m, 2 at 900 m. */
  const field = makeTelemetry(0, [
    { idx: 0, laps: 1, dist: 0.1 },
    { idx: 1, laps: 1, dist: 0.13 },
    { idx: 2, laps: 1, dist: 0.9 },
  ]) as unknown as TelemetryData;

  it("measures forward from one named car to another", () => {
    expect(forwardGapMeters(field, 0, 1, 1000)).toBeCloseTo(30);
  });

  it("is directional — the same pair the other way round is the rest of the lap", () => {
    expect(forwardGapMeters(field, 1, 0, 1000)).toBeCloseTo(970);
  });

  it("goes forward across the start/finish line", () => {
    // From 900 m to 100 m: 200 m ahead, not 800 m behind.
    expect(forwardGapMeters(field, 2, 0, 1000)).toBeCloseTo(200);
  });

  it("measures to the car it is given, not to the nearest one", () => {
    // Car 1 is 30 m ahead of car 0; the gap asked for is the one to car 2.
    expect(forwardGapMeters(field, 0, 2, 1000)).toBeCloseTo(800);
    expect(nearestCarGapMeters(field, 0, 1000)).toBeCloseTo(30);
  });

  it("reads zero for two cars level on the lap, and never the full lap length", () => {
    const level = makeTelemetry(0, [
      { idx: 0, laps: 1, dist: 0.4 },
      { idx: 1, laps: 1, dist: 0.4 },
    ]) as unknown as TelemetryData;

    expect(forwardGapMeters(level, 0, 1, 1000)).toBe(0);
    expect(forwardGapMeters(field, 0, 2, 1000)).toBeLessThan(1000);
  });

  it("scales with the track length", () => {
    expect(forwardGapMeters(field, 0, 1, 2381.5)).toBeCloseTo(0.03 * 2381.5);
  });

  it("returns null when either car is not in the world", () => {
    const gone = makeTelemetry(0, [
      { idx: 0, laps: 1, dist: 0.1 },
      // A stale but valid lap distance on a car that has left: the surface is what rejects it.
      { idx: 1, laps: 1, dist: 0.13, trackSurface: TrkLoc.NotInWorld },
      { idx: 2, laps: 1, dist: 0.9 },
    ]) as unknown as TelemetryData;

    expect(forwardGapMeters(gone, 0, 1, 1000)).toBeNull();
    expect(forwardGapMeters(gone, 1, 2, 1000)).toBeNull();
    // The positive control: the pair that IS in the world still measures.
    expect(forwardGapMeters(gone, 0, 2, 1000)).toBeCloseTo(800);
  });

  it("returns null for a car with no lap distance, or one the arrays do not carry", () => {
    const partial = makeTelemetry(0, [
      { idx: 0, laps: 1, dist: 0.1 },
      { idx: 3, laps: 1, dist: 0.2 },
    ]) as unknown as TelemetryData;

    expect(forwardGapMeters(partial, 0, 1, 1000)).toBeNull(); // slot 1 is empty: -1
    expect(forwardGapMeters(partial, 0, 9, 1000)).toBeNull(); // beyond the arrays
    expect(forwardGapMeters(partial, 0, 3, 1000)).toBeCloseTo(100);
  });

  it("measures a car a hair below zero as at the line, inside [0, trackLength) (#1742)", () => {
    const line = makeTelemetry(0, [
      { idx: 0, laps: 1, dist: -0.00004 },
      { idx: 1, laps: 1, dist: 0.99999 },
      { idx: 2, laps: 1, dist: 0.1 },
    ]) as unknown as TelemetryData;

    // 0.99996 → 0.99999 is 0.00003 forward; 0.99999 → 0.99996 the rest of the lap.
    expect(forwardGapMeters(line, 0, 1, 1000)).toBeCloseTo(0.03, 6);
    expect(forwardGapMeters(line, 1, 0, 1000)).toBeCloseTo(999.97, 6);
    expect(forwardGapMeters(line, 0, 2, 1000)).toBeCloseTo(100.04, 6);
    expect(forwardGapMeters(line, 1, 0, 1000)).toBeLessThan(1000);
  });

  it("takes the tick's in-world predicate from a caller that has already built it, and answers the same", () => {
    const inWorld = carInWorld(field);

    expect(forwardGapMeters(field, 0, 1, 1000, inWorld)).toBe(forwardGapMeters(field, 0, 1, 1000));
    expect(forwardGapMeters(field, 2, 0, 1000, inWorld)).toBe(forwardGapMeters(field, 2, 0, 1000));
  });

  it("asks the predicate it was handed, of both cars, and builds none of its own", () => {
    const asked: number[] = [];
    const present = (carIdx: number): boolean => {
      asked.push(carIdx);

      return carIdx !== 1;
    };

    expect(forwardGapMeters(field, 0, 2, 1000, present)).toBeCloseTo(800);
    expect(forwardGapMeters(field, 0, 1, 1000, present)).toBeNull();
    expect(asked).toEqual([0, 2, 0, 1]);
  });

  it("returns null for the same car twice, a negative index, no telemetry or no usable track length", () => {
    expect(forwardGapMeters(field, 0, 0, 1000)).toBeNull();
    expect(forwardGapMeters(field, -1, 1, 1000)).toBeNull();
    expect(forwardGapMeters(field, 0, -1, 1000)).toBeNull();
    expect(forwardGapMeters(null, 0, 1, 1000)).toBeNull();
    expect(forwardGapMeters({} as TelemetryData, 0, 1, 1000)).toBeNull();
    expect(forwardGapMeters(field, 0, 1, 0)).toBeNull();
    expect(forwardGapMeters(field, 0, 1, null)).toBeNull();
    expect(forwardGapMeters(field, 0, 1, Number.NaN)).toBeNull();
  });
});

describe("carLapPosition", () => {
  const field = makeTelemetry(0, [
    { idx: 0, laps: 1, dist: 0.25 },
    { idx: 1, laps: 1, dist: -0.00004 },
    { idx: 2, laps: 1, dist: 0.5, trackSurface: TrkLoc.NotInWorld },
  ]) as unknown as TelemetryData;

  it("gives a car's place round the lap, a hair below zero just short of the line", () => {
    expect(carLapPosition(field, 0)).toBe(0.25);
    expect(carLapPosition(field, 1)).toBeCloseTo(0.99996);
  });

  it("is null for a car that is not in the world, an empty slot, and a tick with no lap distances", () => {
    expect(carLapPosition(field, 2)).toBeNull();
    expect(carLapPosition(field, 9)).toBeNull();
    expect(carLapPosition(field, -1)).toBeNull();
    expect(carLapPosition({} as TelemetryData, 0)).toBeNull();
    expect(carLapPosition(null, 0)).toBeNull();
  });
});
