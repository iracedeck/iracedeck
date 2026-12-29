/**
 * Unit tests for the cars around the player on the road (issue #1981), on cars
 * at scripted speeds over real traces, so every crossing time is exact, and on
 * the recorded two-class Monza race.
 */
import { type TelemetryData, TrkLoc } from "@iracedeck/iracing-sdk";
import {
  appendProgressSample,
  createRoadCarsState,
  type ProgressTrace,
  resetRoadCarsForReplay,
  ROAD_APPROACH_RELEASE_S,
  ROAD_FASTER_WINDOW_S,
  type RoadCar,
  type RoadCars,
} from "@iracedeck/race-model";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { resolvePaceCarIdx } from "./pace-cars.js";
import { stepRoadCars } from "./road-cars.js";
import { resolveRoadRoster } from "./road-roster.js";
import { isPitLaneSurface } from "./track-surface.js";
import { resolveTrafficClassInfo } from "./traffic-arrival.js";

/** A 100 s lap, 40 m/s on a 4 km track: a gap of 0.01 lap is one second. */
const V = 1 / 100;
const TRACK_M = 4000;
const DT = 0.1;
const SLOW = 1;
const FAST = 2;

/** Where a car is at `t`: laps driven, and its surface; null while it is not in the world. */
type CarAt = { pos: number; surface?: number; pitRoad?: boolean } | null;
type CarFn = (t: number) => CarAt;

const steady =
  (pos0: number, rate = V): CarFn =>
  (t) => ({ pos: pos0 + rate * t });

type Field = {
  cars: CarFn[];
  classes?: number[];
  users?: (t: number) => number[];
  drivers?: object[];
  /** Cars the caller has no progress for. */
  unread?: number[];
};

/** The step on a field of scripted cars; car 0 is the player. */
class Road {
  slice = createRoadCarsState();
  traces: (ProgressTrace | undefined)[] = [];
  ids = 0;
  t = 0;
  private infos = new Map<string, Record<string, unknown>>();

  constructor(private readonly field: Field) {}

  /** Runs to session time `until`, handing each tick's answer to `each`. */
  to(until: number, each?: (live: RoadCars | null, t: number) => void, extra: Partial<TelemetryData> = {}): this {
    for (; this.t <= until + 1e-9; this.t = Math.round((this.t + DT) * 10) / 10) {
      this.tick(extra);
      each?.(this.slice.live, this.t);
    }

    return this;
  }

  tick(extra: Partial<TelemetryData> = {}): void {
    const { cars, classes = cars.map(() => SLOW) } = this.field;
    const at = cars.map((car) => car(this.t));
    const progress = at.map((a, i) => (a === null || this.field.unread?.includes(i) ? null : a.pos));

    at.forEach((a, i) => {
      if (a !== null && progress[i] !== null) appendProgressSample((this.traces[i] ??= []), a.pos, this.t);
    });

    const surface = at.map((a) => (a === null ? TrkLoc.NotInWorld : (a.surface ?? TrkLoc.OnTrack)));
    const sessionInfo = this.info();
    const telemetry = {
      SessionTime: this.t,
      IsOnTrack: true,
      CarIdxLapDistPct: at.map((a) => (a === null ? -1 : ((a.pos % 1) + 1) % 1)),
      CarIdxTrackSurface: surface,
      CarIdxOnPitRoad: at.map((a) => a?.pitRoad ?? false),
      CarIdxClass: classes,
      ...extra,
    } as TelemetryData;

    stepRoadCars(this.slice, { sessionTime: this.t, progress, traces: this.traces }, telemetry, {
      playerCarIdx: 0,
      playerInPitLane: isPitLaneSurface(surface[0]) || at[0]?.pitRoad === true,
      paceCarIdx: resolvePaceCarIdx(sessionInfo),
      roster: resolveRoadRoster(sessionInfo),
      classes: resolveTrafficClassInfo(sessionInfo),
      trackLengthMeters: TRACK_M,
      nextApproachId: () => ++this.ids,
    });
  }

  private info(): Record<string, unknown> {
    const { cars, classes = cars.map(() => SLOW), users, drivers = [] } = this.field;
    const ids = users?.(this.t) ?? cars.map((_, i) => 100 + i);
    const key = ids.join();
    const known = this.infos.get(key);

    if (known) return known;

    const Drivers = cars.map((_, CarIdx) => ({
      CarIdx,
      UserID: ids[CarIdx],
      CarClassID: classes[CarIdx],
      CarClassEstLapTime: classes[CarIdx] === FAST ? 88 : 100,
      ...drivers[CarIdx],
    }));
    const info = { DriverInfo: { Drivers } };

    this.infos.set(key, info);

    return info;
  }

  get live(): RoadCars | null {
    return this.slice.live;
  }

  approach(idx: number): number {
    return this.slice.cars[idx]!.approachId;
  }
}

describe("stepRoadCars: the gap", () => {
  it("is the crossing time to the nearest car on each side", () => {
    const { live } = new Road({ cars: [steady(0.5), steady(0.53), steady(0.55), steady(0.46), steady(0.4)] }).to(20);

    expect(live?.ahead).toMatchObject({ carIdx: 1, side: "ahead", gapSeconds: expect.closeTo(3, 3) });
    expect(live?.behind).toMatchObject({ carIdx: 3, side: "behind", gapSeconds: expect.closeTo(4, 3) });
    expect(live?.fasterBehind).toEqual([]);
  });

  it("holds across the start/finish line and for cars laps up and down", () => {
    const { live } = new Road({ cars: [steady(4.9), steady(2.95), steady(7.86)] }).to(12);

    // The player is past the line by now, the car behind is not.
    expect(live?.ahead).toMatchObject({ carIdx: 1, gapSeconds: expect.closeTo(5, 3) });
    expect(live?.behind).toMatchObject({ carIdx: 2, gapSeconds: expect.closeTo(4, 3) });

    const crossing = new Road({ cars: [steady(4.9), steady(2.95), steady(7.86)] });

    crossing.to(20, (now, t) => {
      if (t < 5) return;

      expect(now?.ahead?.gapSeconds).toBeCloseTo(5, 3);
      expect(now?.behind?.gapSeconds).toBeCloseTo(4, 3);
    });
  });

  it("measures a faster class by when it gets there, not by its own reference lap", () => {
    // 0.08 lap behind: the player passed there 8 s ago, though the fast car needs 7.
    const { live } = new Road({
      cars: [steady(0.5 - V * 20), steady(0.42 - (V / 0.88) * 20, V / 0.88)],
      classes: [SLOW, FAST],
    }).to(20);

    expect(live?.fasterBehind).toMatchObject([live!.behind!]);
    expect(live?.behind?.gapSeconds).toBeCloseTo(8, 2);
  });

  it("is unknown until the front car's trace reaches back to the car behind", () => {
    const road = new Road({ cars: [steady(0.5), steady(0.45)] }).to(4);

    expect(road.live?.behind).toMatchObject({ carIdx: 1, gapSeconds: null, trend: null });
    expect(road.to(6).live?.behind?.gapSeconds).toBeCloseTo(5, 3);
  });

  it("is the time to reach a crawling car, which the car behind is closing on", () => {
    const crash = 20;
    const { live } = new Road({
      cars: [steady(0.4), (t) => ({ pos: t < crash ? 0.5 + V * t : 0.7 })],
    }).to(crash + 5);

    // 0.05 lap apart now, at 0.01 lap a second.
    expect(live?.ahead).toMatchObject({ carIdx: 1, leaderCrawling: true, trend: "closing" });
    expect(live?.ahead?.gapSeconds).toBeCloseTo(5, 1);
  });
});

describe("stepRoadCars: who counts", () => {
  const field = [steady(0.5), steady(0.51), steady(0.55), steady(0.49), steady(0.45)];
  const at = (idx: number, change: object): CarFn[] =>
    field.map((car, i) => (i === idx ? (t) => ({ ...car(t)!, ...change }) : car));

  it.each([
    ["the pit approach", { surface: TrkLoc.AproachingPits }],
    ["its stall", { surface: TrkLoc.InPitStall }],
    ["the grass", { surface: TrkLoc.OffTrack }],
  ])("passes over a car in %s for the nearest", (_, change) => {
    expect(new Road({ cars: at(1, change) }).to(20).live?.ahead?.carIdx).toBe(2);
    expect(new Road({ cars: at(3, change) }).to(20).live?.behind?.carIdx).toBe(4);
  });

  it.each([
    ["the pace car", { CarIsPaceCar: 1 }],
    ["a spectator", { IsSpectator: 1 }],
  ])("passes over %s, as nearest and as a faster class", (_, driver) => {
    const drivers = [{}, {}, {}, driver];
    const { live } = new Road({ cars: field, drivers, classes: [SLOW, SLOW, SLOW, FAST, FAST] }).to(20);

    expect(live?.behind?.carIdx).toBe(4);
    expect(live?.fasterBehind.map((car) => car.carIdx)).toEqual([4]);
  });

  it("passes over a pace car the roster flags at another index than PaceCarIdx", () => {
    const road = new Road({ cars: field, drivers: [{}, { CarIsPaceCar: 1 }] }).to(20);

    expect(road.live?.ahead?.carIdx).toBe(2);
  });

  it("counts every car when the sim gives no surfaces", () => {
    const road = new Road({ cars: field });

    road.to(20, undefined, { CarIdxTrackSurface: undefined });
    expect(road.live?.ahead?.carIdx).toBe(1);
  });

  it("has one car on one side only", () => {
    const { live } = new Road({ cars: [steady(0.5), steady(0.45)] }).to(20);

    expect(live?.behind?.carIdx).toBe(1);
    expect(live?.ahead).toBeNull();
  });

  it("answers nothing while the player is off the road, and never a stranger at the line", () => {
    const pit: CarFn = (t) => ({ pos: 0.5 + V * t, surface: TrkLoc.AproachingPits });

    expect(new Road({ cars: [pit, ...field.slice(1)] }).to(20).live).toBeNull();
    expect(new Road({ cars: [() => null, ...field.slice(1)] }).to(20).live).toBeNull();
    expect(new Road({ cars: field }).to(20, undefined, { IsOnTrack: false }).live).toBeNull();
  });

  it("measures a car behind that has no progress yet, and shows one ahead without a gap", () => {
    const road = new Road({ cars: field, unread: [1, 3] }).to(20);

    expect(road.live?.behind).toMatchObject({ carIdx: 3, gapSeconds: expect.closeTo(1, 3) });
    expect(road.live?.ahead).toMatchObject({ carIdx: 1, gapSeconds: null });
  });

  it("answers nothing without traces, and keeps what it remembers", () => {
    const road = new Road({ cars: field }).to(20);
    const before = road.approach(1);

    stepRoadCars(road.slice, null, { CarIdxLapDistPct: [0.1] } as unknown as TelemetryData, {} as never);
    expect(road.live).toBeNull();
    expect(road.approach(1)).toBe(before);
  });
});

describe("stepRoadCars: faster classes behind", () => {
  it("lists every one in the window, nearest first, and none of the player's class or slower", () => {
    const cars = [0.8, 0.7, 0.75, 0.77, 0.45, 0.85].map((pos) => steady(pos));
    const road = new Road({ cars, classes: [SLOW, FAST, FAST, SLOW, FAST, FAST] }).to(40);

    // Car 4 is 35 s back, car 5 ahead.
    expect(road.live?.fasterBehind.map((car) => car.carIdx)).toEqual([2, 1]);
    expect(ROAD_FASTER_WINDOW_S).toBe(30);
  });

  it("keeps a faster car with two wheels in the grass and drops one in the pit lane", () => {
    const on =
      (surface: number): CarFn =>
      (t) => ({ pos: 0.45 + V * t, surface, pitRoad: surface === TrkLoc.AproachingPits });
    const faster = (surface: number) =>
      new Road({ cars: [steady(0.5), on(surface)], classes: [SLOW, FAST] }).to(20).live?.fasterBehind.length;

    expect(faster(TrkLoc.OffTrack)).toBe(1);
    expect(faster(TrkLoc.AproachingPits)).toBe(0);
  });

  it("counts the cars in between, of any class, and none in the pit lane, out of the world or further back", () => {
    const back =
      (pos: number, extra: Partial<NonNullable<CarAt>> = {}): CarFn =>
      (t) => ({ pos: pos + V * t, ...extra });
    const cars = [
      steady(0.5),
      back(0.4),
      back(0.45),
      back(0.46, { surface: TrkLoc.OffTrack }),
      back(0.47, { surface: TrkLoc.AproachingPits, pitRoad: true }),
      () => null,
      back(0.35),
      back(0.55),
    ];
    const road = new Road({ cars, classes: [SLOW, FAST, SLOW, SLOW, SLOW, SLOW, FAST, SLOW] }).to(20);

    expect(road.live?.fasterBehind.map((car) => [car.carIdx, car.carsBetween])).toEqual([
      [1, 2],
      [6, 3],
    ]);
  });

  it("counts them across the line, and gives what the class gains", () => {
    // At 20 s the player is past the line and the other two short of it.
    const road = new Road({ cars: [steady(0.85), steady(0.7), steady(0.75)], classes: [SLOW, FAST, SLOW] }).to(20);

    expect(road.live?.fasterBehind).toMatchObject([{ carIdx: 1, carsBetween: 1 }]);
    expect(road.live?.fasterBehind[0]?.classClosingRate).toBeCloseTo(12 / 88, 5);
  });

  it("tells the player's own class from another, on either side", () => {
    const cars = [steady(0.5), steady(0.53), steady(0.46)];
    const ownClass = (...classes: number[]): (boolean | undefined)[] => {
      const { live } = new Road({ cars, classes }).to(20);

      return [live?.ahead?.isOwnClass, live?.behind?.isOwnClass];
    };

    expect(ownClass(SLOW, SLOW, FAST)).toEqual([true, false]);
    expect(ownClass(SLOW, FAST, SLOW)).toEqual([false, true]);
  });

  it("has none when the player drives the fastest class", () => {
    const road = new Road({ cars: [steady(0.5), steady(0.45)], classes: [FAST, SLOW] }).to(20);

    expect(road.live?.fasterBehind).toEqual([]);
  });
});

describe("stepRoadCars: the trend", () => {
  const trendOf = (rate: number): RoadCar["trend"] | undefined =>
    new Road({ cars: [steady(0.5), steady(0.35, rate)] }).to(40).live?.behind?.trend;

  it("tells closing, opening and holding apart", () => {
    expect(trendOf(V * 1.05)).toBe("closing");
    expect(trendOf(V * 0.95)).toBe("opening");
    expect(trendOf(V)).toBe("steady");
  });

  it("is unknown at first", () => {
    expect(new Road({ cars: [steady(0.5), steady(0.48, V * 1.05)] }).to(5).live?.behind?.trend).toBeNull();
  });

  it("sees a class that gains more than twenty seconds a lap", () => {
    // 1.4 times the speed on a 100 s lap: 40 s a lap, past the same-class glitch bound.
    const road = new Road({ cars: [steady(0.8), steady(0.55, V * 1.4)], classes: [SLOW, FAST] }).to(35);

    expect(road.live?.fasterBehind[0]).toMatchObject({ carIdx: 1, trend: "closing" });
  });

  it("sees a car closing at more than twice the player's speed", () => {
    // The player limps on at 16 m/s from 40 s; the car behind keeps 40 m/s and
    // reaches that part of the road at 60 s.
    const limping: CarFn = (t) => ({ pos: 0.5 + V * (t < 40 ? t : 40 + (t - 40) * 0.4) });
    const road = new Road({ cars: [limping, steady(0.3)] }).to(58);

    expect(road.live?.behind?.trend).toBe("steady");
    road.to(70);

    expect(road.live?.behind).toMatchObject({ carIdx: 1, trend: "closing", leaderCrawling: false });
  });

  it("keeps the trend of a car whose racing line clips the pit approach", () => {
    const clip: CarFn = (t) => ({
      pos: 0.35 + V * 1.05 * t,
      surface: t > 30 && t < 32 ? TrkLoc.AproachingPits : TrkLoc.OnTrack,
    });
    const road = new Road({ cars: [steady(0.5), clip], classes: [SLOW, FAST] }).to(29);

    road.to(34, (live) => expect(live?.fasterBehind[0]).toMatchObject({ carIdx: 1, trend: "closing" }));
  });

  it("forgets a stop, whichever car stood", () => {
    // Twenty seconds standing from 40 s, then the same pace as the other.
    const stop =
      (pos0: number): CarFn =>
      (t) => ({ pos: pos0 + V * (t < 40 ? t : t < 60 ? 40 : t - 20) });
    const ahead = new Road({ cars: [stop(0.5), steady(0.53)] }).to(80);
    const behind = new Road({ cars: [steady(0.5), stop(0.47)] }).to(80);

    expect(ahead.live?.ahead).toMatchObject({ gapSeconds: expect.closeTo(23, 1), trend: "steady" });
    expect(behind.live?.behind).toMatchObject({ gapSeconds: expect.closeTo(23, 1), trend: "steady" });
  });

  it("turns soon after a car that gained fast stops gaining", () => {
    // Closing at 50 s a lap until 40 s, then falling back at 5 s a lap.
    const car: CarFn = (t) => ({ pos: 0.2 + V * (t < 40 ? 1.5 * t : 60 + 0.95 * (t - 40)) });
    const road = new Road({ cars: [steady(0.5), car] }).to(40);

    expect(road.live?.behind?.trend).toBe("closing");
    expect(road.to(70).live?.behind?.trend).toBe("opening");
  });

  it("starts again when the car has gone by", () => {
    const road = new Road({ cars: [steady(0.5), steady(0.47, V * 1.1)] });
    let first: RoadCar | undefined;

    road.to(60, (live) => (first ??= live?.ahead ?? undefined));
    expect(first?.trend).toBeNull();
    expect(road.live?.ahead?.trend).toBe("opening");
  });
});

describe("stepRoadCars: approaches", () => {
  /** A car whose gap behind the player follows `gap(t)` seconds. */
  const behindBy =
    (gap: (t: number) => number): CarFn =>
    (t) => ({ pos: 0.5 + V * (t - gap(t)) });
  /** From `a` to `b` between `from` and `to`. */
  const ramp = (t: number, from: number, to: number, a: number, b: number): number =>
    a + (b - a) * Math.min(1, Math.max(0, (t - from) / (to - from)));

  it("is one approach while the car stays within thirty seconds, however long", () => {
    const road = new Road({ cars: [steady(0.5), behindBy((t) => 15 + 12 * Math.sin(t / 30))] }).to(20);
    const id = road.approach(1);

    road.to(400, () => expect(road.approach(1)).toBe(id));
  });

  it("is a new one after the car has dropped back past thirty seconds", () => {
    const road = new Road({ cars: [steady(0.5), behindBy((t) => (t < 60 ? 5 : ramp(t, 60, 100, 5, 35)))] }).to(60);
    const id = road.approach(1);

    expect(road.to(93).approach(1)).toBe(id);

    expect(road.to(97).approach(1)).not.toBe(id);

    const settled = road.to(110).approach(1);

    expect(road.to(200).approach(1)).toBe(settled);
  });

  it("keeps the approach from outside the thirty seconds to inside them", () => {
    const road = new Road({ cars: [steady(0.9), steady(0.5, V * 1.1)] }).to(40);
    const id = road.approach(1);

    expect(road.live?.behind?.gapSeconds).toBeGreaterThan(ROAD_APPROACH_RELEASE_S);
    road.to(230, () => expect(road.approach(1)).toBe(id));
    expect(road.live?.behind?.gapSeconds).toBeLessThan(ROAD_APPROACH_RELEASE_S);
  });

  it("is a new one after the car has pulled away ahead", () => {
    const road = new Road({ cars: [steady(0.5), steady(0.45, V * 1.1)] }).to(60);
    const id = road.approach(1);

    expect(road.to(340).approach(1)).toBe(id);
    expect(road.to(400).approach(1)).not.toBe(id);
  });

  it.each([30, 40])("is one approach while the car hovers around %d seconds", (window) => {
    const road = new Road({
      cars: [steady(0.5), behindBy((t) => (t < 60 ? window + 5 - t / 12 : window + Math.sin(t / 5)))],
    }).to(65);
    const id = road.approach(1);

    road.to(400, () => expect(road.approach(1)).toBe(id));
  });

  it("is a new one after a car noticed far back has fallen away without coming near", () => {
    const road = new Road({ cars: [steady(0.5), behindBy((t) => (t < 60 ? 34 : ramp(t, 60, 120, 34, 44)))] }).to(60);
    const id = road.approach(1);

    expect(road.to(120).approach(1)).not.toBe(id);
  });

  it("does not take a stop on the track for a gap", () => {
    // The player stands for 20 s, then drives on with a fast car coming.
    const spun: CarFn = (t) => ({ pos: 0.5 + V * (t < 40 ? t : t < 60 ? 40 : t - 20) });
    const road = new Road({ cars: [spun, steady(0.05, V * 1.2)], classes: [SLOW, FAST] }).to(59);
    const id = road.approach(1);

    road.to(75, (live) => {
      expect(live?.behind?.gapSeconds ?? 0).toBeLessThan(15);
      expect(road.approach(1)).toBe(id);
    });
    expect(road.live?.behind?.gapSeconds).toEqual(expect.any(Number));
  });

  it("does not end on a bad reading or two", () => {
    const road = new Road({ cars: [steady(0.5), behindBy((t) => (t > 50 && t < 50.25 ? 35 : 5))] }).to(50);
    const id = road.approach(1);

    expect(road.to(100).approach(1)).toBe(id);
  });

  it("does not end on a bad near reading of a car that hovers further back", () => {
    const road = new Road({ cars: [steady(0.5), behindBy((t) => (t > 50 && t < 50.25 ? 1 : 35))] }).to(50);
    const id = road.approach(1);

    expect(road.to(100).approach(1)).toBe(id);
  });

  it("does not end between two cars standing still behind each other", () => {
    const stop =
      (pos0: number): CarFn =>
      (t) => ({ pos: pos0 + V * (t < 30 ? t : t < 90 ? 30 : t - 60) });
    const road = new Road({ cars: [steady(0), steady(0)].map((_, i) => stop(0.5 - i * 0.005)) }).to(20);
    const id = road.approach(1);

    expect(road.to(120).approach(1)).toBe(id);
  });

  it("is a new one when someone else drives the car", () => {
    const road = new Road({ cars: [steady(0.5), steady(0.45)], users: (t) => [1, t < 30 ? 2 : 3] }).to(29);
    const id = road.approach(1);

    expect(road.to(31).approach(1)).not.toBe(id);
  });

  it("measures a new driver's approach from the start, not from the last driver's closest", () => {
    // Five seconds back at first, thirty-one from 50 s; the driver changes there.
    const road = new Road({
      cars: [steady(0.5), behindBy((t) => (t < 50 ? 5 : 31))],
      users: (t) => [1, t < 50 ? 2 : 3],
    }).to(50);
    const id = road.approach(1);

    expect(road.to(100).approach(1)).toBe(id);
  });

  it("is a new one after a tow or a disconnect, and not after a blink", () => {
    const gone =
      (from: number, to: number, pos0 = 0.45): CarFn =>
      (t) =>
        t > from && t < to ? null : { pos: pos0 + V * t };
    const after = (car: CarFn, player: CarFn = steady(0.5)): boolean => {
      const road = new Road({ cars: [player, car] }).to(30);
      const id = road.approach(1);

      return road.to(60).approach(1) !== id;
    };

    expect(after(gone(30, 30.4))).toBe(false);
    expect(after(gone(30, 45))).toBe(true);

    // Last missing at half a second, back at six tenths: only the return shows it was too long.
    expect(after(gone(30, 30.65))).toBe(true);
    expect(after(steady(0.45), gone(30, 30.4, 0.5))).toBe(false);
    expect(after(steady(0.45), gone(30, 30.65, 0.5))).toBe(true);
  });

  /** A visit to pit road from 30 s on the clock: ten seconds in the lane, and `standing` more in the box. */
  const stopping =
    (pos0: number, standing = 20): CarFn =>
    (t) => {
      const go = 35 + standing;
      const driven = t < 35 ? t : t < go ? 35 : t - standing;
      const pitting = t >= 30 && t < go + 5;

      return {
        pos: pos0 + V * driven,
        pitRoad: pitting,
        surface: !pitting ? TrkLoc.OnTrack : t >= 35 && t < go ? TrkLoc.InPitStall : TrkLoc.AproachingPits,
      };
    };

  it.each([
    ["kept after a blink", 20.35, true],
    ["a new one after an absence", 20.95, false],
  ])("is %s that ends while the player is not measured", (_, back, isKept) => {
    const car: CarFn = (t) => (t > 20.05 && t < back ? null : { pos: 0.45 + V * t });
    const unread: number[] = [];
    const road = new Road({ cars: [steady(0.5), car], unread }).to(20);
    const id = road.approach(1);

    road.to(back);
    unread.push(0);
    road.to(23);
    unread.pop();

    expect(road.to(24).approach(1) === id).toBe(isKept);
  });

  it.each([
    ["a new one after a stop that puts the two more than thirty seconds apart", 40, false],
    ["the same one after a shorter stop", 20, true],
  ])("is %s, the car's or the player's", (_, standing, isKept) => {
    for (const cars of [
      [steady(0.5), stopping(0.55, standing)],
      [stopping(0.5, standing), steady(0.45)],
    ]) {
      const road = new Road({ cars }).to(25);
      const id = road.approach(1);

      expect(road.to(140).approach(1) === id).toBe(isKept);
    }
  });

  it("never reads a gap over the front car's time on pit road", () => {
    // The car behind is five seconds back as the player leaves pit road, where they stood for twenty.
    const road = new Road({ cars: [stopping(0.5), steady(0.25)], classes: [SLOW, FAST] });
    const gaps: (number | null)[] = [];

    road.to(90, (live, t) => {
      if (t > 60 && live) gaps.push(live.behind?.gapSeconds ?? null);
    });

    expect(gaps[0]).toBeNull();
    expect(gaps.at(-1)).toBeCloseTo(5, 2);
    expect(Math.max(...gaps.map((gap) => gap ?? 0))).toBeLessThan(5.2);
  });

  it("does not take a racing line over the pit approach for a pit stop", () => {
    const clip: CarFn = (t) => ({
      pos: 0.45 + V * t,
      surface: t > 30 && t < 32 ? TrkLoc.AproachingPits : TrkLoc.OnTrack,
    });
    const road = new Road({ cars: [steady(0.5), clip] }).to(29);
    const id = road.approach(1);

    expect(road.to(33).approach(1)).toBe(id);
    expect(road.live?.behind?.gapSeconds).toBeCloseTo(5, 3);
  });

  it("survives a look at the replay, the measurements do not", () => {
    const road = new Road({ cars: [steady(0.5), steady(0.45)] }).to(40);
    const id = road.approach(1);

    road.slice = resetRoadCarsForReplay(road.slice);
    road.traces = [];
    road.t = 70;
    expect(road.slice.live).toBeNull();
    road.to(90);
    expect(road.approach(1)).toBe(id);
    expect(road.live?.behind?.gapSeconds).toBeCloseTo(5, 3);
  });

  it("is a new one when the player comes back from the garage, which the sim reports as a replay", () => {
    const back: CarFn = (t) => ({ pos: 0.5 + V * t, ...(t >= 70 && t < 71 ? { surface: TrkLoc.InPitStall } : {}) });
    const road = new Road({ cars: [back, steady(0.45)] }).to(40);
    const id = road.approach(1);

    road.slice = resetRoadCarsForReplay(road.slice);
    road.traces = [];
    road.t = 70;

    const next = road.to(80).approach(1);

    expect(next).not.toBe(id);
    expect(road.to(120).approach(1)).toBe(next);
  });

  it("never ends on a lap too short to be thirty seconds away", () => {
    const road = new Road({ cars: [steady(0, 1 / 50), steady(0.5, 1 / 45)] }).to(30);
    const id = road.approach(1);

    expect(road.to(400).approach(1)).toBe(id);
  });

  it("isolates one car's fault", () => {
    const road = new Road({ cars: [steady(0.5), steady(0.45), steady(0.42)] }).to(20);
    const telemetry = { SessionTime: 20.1, IsOnTrack: true, CarIdxLapDistPct: [0.701, 0.651, 0.621] };
    const failing = new Proxy([] as number[], {
      get: (target, key) => {
        if (key === "1") throw new Error("broken car");

        return Reflect.get(target, key) as unknown;
      },
    });
    const caught: unknown[] = [];

    stepRoadCars(
      road.slice,
      {
        sessionTime: 20.1,
        progress: new Proxy([0.701, 0.651, 0.621], {
          get: (target, key) => (key === "1" ? failing[1] : (Reflect.get(target, key) as unknown)),
        }),
        traces: road.traces,
      },
      telemetry as unknown as TelemetryData,
      {
        playerCarIdx: 0,
        playerInPitLane: false,
        paceCarIdx: null,
        roster: resolveRoadRoster(null),
        classes: null,
        trackLengthMeters: TRACK_M,
        nextApproachId: () => 99,
      },
      (emit, unit) => {
        try {
          unit(emit);

          return true;
        } catch (error) {
          caught.push(error);

          return false;
        }
      },
    );

    expect(caught).toHaveLength(1);
    expect(road.slice.cars[2]?.absentSince).toBeNull();
    // The car behind it does not take its place.
    expect(road.live?.behind?.carIdx).toBe(1);
  });

  it("leaves no answer standing when the player cannot be read", () => {
    const road = new Road({ cars: [steady(0.5), steady(0.45)] }).to(20);
    const unreadable = new Proxy([0.7, 0.65], {
      get: (target, key) => {
        if (key === "0") throw new Error("broken player");

        return Reflect.get(target, key) as unknown;
      },
    });

    expect(road.live).not.toBeNull();
    expect(() =>
      stepRoadCars(
        road.slice,
        { sessionTime: 20.1, progress: unreadable, traces: road.traces },
        { SessionTime: 20.1, CarIdxLapDistPct: [0.7, 0.65] } as unknown as TelemetryData,
        {
          playerCarIdx: 0,
          playerInPitLane: false,
          paceCarIdx: null,
          roster: resolveRoadRoster(null),
          classes: null,
          trackLengthMeters: TRACK_M,
          nextApproachId: () => 99,
        },
      ),
    ).toThrow("broken player");
    expect(road.live).toBeNull();
  });
});

describe("stepRoadCars: the recorded Monza race, two classes (2026-07-28)", () => {
  type Capture = {
    telemetry: TelemetryData & { PlayerCarIdx: number; CarIdxLapCompleted: number[]; CarIdxLapDistPct: number[] };
    sessionInfo: Record<string, unknown> & {
      DriverInfo: { Drivers: { CarIdx: number; CarClassID: number; CarClassEstLapTime: number }[] };
    };
  };
  const { telemetry, sessionInfo } = JSON.parse(
    readFileSync(new URL("./__fixtures__/road-cars-monza-20260728.json", import.meta.url), "utf8"),
  ) as Capture;
  const player = telemetry.PlayerCarIdx;
  const drivers = new Map(sessionInfo.DriverInfo.Drivers.map((driver) => [driver.CarIdx, driver]));
  const GTP = 4029;

  /**
   * The capture is one instant, so the minute before it is driven here: each
   * car at its class's pace up to its recorded place, the cars in the pit
   * lane and out of the world as recorded.
   */
  const run = (seconds: number): RoadCars | null => {
    const slice = createRoadCarsState();
    const traces: ProgressTrace[] = telemetry.CarIdxLapDistPct.map(() => []);
    let ids = 0;

    for (let k = Math.round(seconds / DT); k >= 0; k--) {
      const sessionTime = telemetry.SessionTime! - k * DT;
      const pos = telemetry.CarIdxLapDistPct.map((dist, idx) => {
        const lap = drivers.get(idx)?.CarClassEstLapTime;

        if (dist < 0) return null;

        return telemetry.CarIdxLapCompleted[idx]! + dist - (lap ? (k * DT) / lap : 0);
      });

      pos.forEach((p, idx) => p !== null && appendProgressSample(traces[idx]!, p, sessionTime));
      stepRoadCars(
        slice,
        { sessionTime, progress: pos, traces },
        {
          ...telemetry,
          SessionTime: sessionTime,
          IsOnTrack: true,
          CarIdxLapDistPct: pos.map((p) => (p === null ? -1 : ((p % 1) + 1) % 1)),
        } as TelemetryData,
        {
          playerCarIdx: player,
          playerInPitLane: false,
          paceCarIdx: resolvePaceCarIdx(sessionInfo),
          roster: resolveRoadRoster(sessionInfo),
          classes: resolveTrafficClassInfo(sessionInfo),
          trackLengthMeters: 5750.8,
          nextApproachId: () => ++ids,
        },
      );
    }

    return slice.live;
  };

  /** How far behind the player a car is, in laps. */
  const back = (idx: number): number =>
    (telemetry.CarIdxLapDistPct[player]! - telemetry.CarIdxLapDistPct[idx]! + 1) % 1;

  it("finds the player's neighbours and every GTP car coming, closing", () => {
    const live = run(60);
    const lap = drivers.get(player)!.CarClassEstLapTime;
    const racing = [...drivers.keys()].filter(
      (idx) => idx !== player && idx !== 64 && telemetry.CarIdxTrackSurface![idx] === TrkLoc.OnTrack,
    );
    const nearestBehind = racing.reduce((a, b) => (back(a) < back(b) ? a : b));
    const nearestAhead = racing.reduce((a, b) => (back(a) > back(b) ? a : b));
    const gtps = racing
      .filter((idx) => drivers.get(idx)!.CarClassID === GTP && back(idx) * lap <= ROAD_FASTER_WINDOW_S)
      .sort((a, b) => back(a) - back(b));

    expect(live?.behind?.carIdx).toBe(nearestBehind);
    expect(live?.ahead?.carIdx).toBe(nearestAhead);
    expect(gtps.length).toBeGreaterThan(0);
    expect(live?.fasterBehind.map((car) => car.carIdx)).toEqual(gtps);

    for (const car of live!.fasterBehind) {
      // The player passed where the car is now at the player's own pace.
      expect(car.gapSeconds).toBeCloseTo(back(car.carIdx) * lap, 1);
      expect(car.trend).toBe("closing");
    }
  });
});
