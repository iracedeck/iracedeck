/**
 * The cars around the player on neutral input: what depends on the rate a sim
 * sends positions at, on its clock and on what it leaves out. How gaps, trends
 * and approaches behave on a full field is tested where a sim's telemetry is
 * read (`road-cars.test.ts` in `sim-events-iracing`).
 */
import { describe, expect, it } from "vitest";

import { appendProgressSample, type ProgressTrace } from "./gap-utils.js";
import { createRoadCarsState, resetRoadCarsForReplay, type RoadCars, type RoadCarsState } from "./road-cars-state.js";
import { type RoadCarReading, type RoadCarsInput, stepRoadCars } from "./road-cars.js";

/** A 100 s lap: a gap of 0.01 lap is one second. */
const V = 1 / 100;

/** What one car reads at `t`, from how many seconds it is behind the player; null = not in the world. */
type CarAt = (t: number) => ({ behind: number } & Partial<RoadCarReading>) | null;

/** A scripted field read `perSecond` times a second; car 0 is the player. */
class Field {
  slice: RoadCarsState = createRoadCarsState();
  traces: (ProgressTrace | undefined)[] = [];
  ids = 0;

  constructor(
    private readonly others: CarAt[],
    private readonly perSecond: number,
    private readonly classLapSeconds = 100,
  ) {}

  run(from: number, to: number, each?: (live: RoadCars | null, t: number) => void): this {
    const readings = Math.round((to - from) * this.perSecond);

    for (let i = 0; i <= readings; i++) {
      const t = from + i / this.perSecond;

      this.read(t);
      each?.(this.slice.live, t);
    }

    return this;
  }

  /** Car `idx` as it reads at `t`; its trace takes the sample. */
  reading(idx: number, t: number): RoadCarReading {
    const at: CarAt = idx === 0 ? () => ({ behind: 0 }) : this.others[idx - 1]!;
    const { behind, ...change } = at(t) ?? { behind: 0, lapReading: null };
    const progress = 1.5 + V * (t - behind);

    if (change.lapReading !== null) appendProgressSample((this.traces[idx] ??= []), progress, t);

    return {
      lapReading: progress % 1,
      progress,
      trace: this.traces[idx],
      onRacingSurface: true,
      onPitRoad: false,
      classId: 1,
      classLapSeconds: this.classLapSeconds,
      driverId: idx,
      ...change,
    };
  }

  read(t: number): void {
    const cars = Array.from({ length: this.others.length + 1 }, (_, idx) => this.reading(idx, t));

    stepRoadCars(this.slice, {
      sessionTime: t,
      cars,
      playerCarIdx: 0,
      playerInPitLane: false,
      playerOutOfCar: false,
      trackLengthMeters: 4000,
      nextApproachId: () => ++this.ids,
    });
  }

  approach(idx: number): number {
    return this.slice.cars[idx]!.approachId;
  }
}

describe("stepRoadCars", () => {
  it.each([5, 60])("gives the same gap, trend and approach at %d readings a second", (perSecond) => {
    // Closing from 8 s to 4 s, then away to 39 s: past thirty seconds at 92 s.
    const gap = (t: number): number => (t < 40 ? 8 - t / 10 : 4 + (t - 40) / 2);
    const field = new Field([(t) => ({ behind: gap(t) })], perSecond).run(0, 39);
    const id = field.approach(1);

    expect(field.slice.live?.behind).toMatchObject({ gapSeconds: expect.closeTo(4.1, 1), trend: "closing" });

    let endedAt = Infinity;

    field.run(39 + 1 / perSecond, 110, (_, t) => {
      if (field.approach(1) !== id) endedAt = Math.min(endedAt, t);
    });

    expect(endedAt).toBeGreaterThan(92);
    expect(endedAt).toBeLessThan(92.8);
  });

  it.each([5, 60])("keeps the approach through one bad reading at %d a second", (perSecond) => {
    const bad = 30;
    const far = new Field([(t) => ({ behind: Math.abs(t - bad) < 1e-6 ? 34 : 5 })], perSecond).run(-20, 29);
    const near = new Field([(t) => ({ behind: Math.abs(t - bad) < 1e-6 ? 1 : 35 })], perSecond).run(-20, 29);

    for (const field of [far, near]) {
      const id = field.approach(1);

      expect(field.run(29 + 1 / perSecond, 60).approach(1)).toBe(id);
    }
  });

  it("ignores a repeated reading: a paused sim makes no gap hold", () => {
    const field = new Field([(t) => ({ behind: t < 30 ? 5 : 34 })], 5).run(-20, 30);
    const id = field.approach(1);

    for (let i = 0; i < 100; i++) field.read(30);

    expect(field.approach(1)).toBe(id);
    expect(field.run(30.2, 30.4).approach(1)).not.toBe(id);
  });

  it("is left as it was by the same reading handed over again, at every point of an approach", () => {
    // Closing, then away past the end of the approach, and on into the next one.
    const at: CarAt = (t) => ({ behind: t < 20 ? 8 - t / 5 : 4 + (t - 20) / 2 });
    const once = new Field([at], 5);
    const twice = new Field([at], 5);

    for (let i = 0; i <= 500; i++) {
      once.read(i / 5);
      twice.read(i / 5);
      twice.read(i / 5);
      expect(twice.slice).toEqual(once.slice);
    }

    expect(once.approach(1)).toBeGreaterThan(2);
  });

  it.each([
    ["a hole in the readings", 32],
    ["a clock that went back", 2],
  ])("starts a hold again after %s", (_, back) => {
    const field = new Field([(t) => ({ behind: t < 30 && t > 10 ? 5 : 34 })], 60).run(11, 30);
    const id = field.approach(1);

    field.traces = [];
    field.slice.cars[1]!.farSince = 0;
    field.read(back);

    expect(field.approach(1)).toBe(id);
    expect(field.slice.cars[1]!.farSince).not.toBe(0);
  });

  it.each([
    ["far", 34, 5],
    ["near", 1, 35],
  ])("does not count the time a car was missing as a %s reading that held", (_, bad, usual) => {
    // One bad reading on each side of a blink of 0.2 s.
    const at: CarAt = (t) => {
      if (t > 30.01 && t < 30.19) return null;

      return { behind: t > 29.99 && t < 30.21 ? bad : usual };
    };
    const field = new Field([at], 60).run(-20, 29.95);
    const id = field.approach(1);

    expect(field.run(29.95 + 1 / 60, 60).approach(1)).toBe(id);
  });

  it.each([
    ["no cars at all", null],
    ["the car left out", undefined],
    ["its measurement failing", "throws"],
  ])("does not count time with %s as a hold", (_, missing) => {
    const field = new Field([(t) => ({ behind: Math.abs(t - 30) < 0.01 || t > 30.19 ? 34 : 5 })], 60).run(-20, 30);
    const id = field.approach(1);
    const { slice } = field;
    const input: RoadCarsInput = {
      sessionTime: 30.1,
      cars: [undefined, { ...field.reading(1, 30.1) }],
      playerCarIdx: 0,
      playerInPitLane: false,
      playerOutOfCar: false,
      trackLengthMeters: 4000,
      nextApproachId: () => 99,
    };

    expect(slice.cars[1]!.farSince).not.toBeNull();

    if (missing === "throws") stepRoadCars(slice, input, () => false);
    else stepRoadCars(slice, missing === null ? null : { ...input, cars: [] });

    field.read(30.2);
    expect(field.approach(1)).toBe(id);
  });

  it("measures an absence afresh on a clock that went back, not as one without end", () => {
    const field = new Field([(t) => (t > 30 || t < 10.3 ? null : { behind: 5 })], 10).run(11, 30.2);
    const id = field.approach(1);

    field.run(10, 10.6);
    expect(field.approach(1)).toBe(id);
    expect(field.slice.cars[1]!.absentSince).toBeNull();
  });

  it("counts a car whose surface the sim does not give, and passes over one it puts off the track", () => {
    const beside = (onRacingSurface: boolean | null): number | undefined =>
      new Field([() => ({ behind: 2, onRacingSurface }), () => ({ behind: 4 })], 5).run(0, 20).slice.live?.behind
        ?.carIdx;

    expect(beside(null)).toBe(1);
    expect(beside(true)).toBe(1);
    expect(beside(false)).toBe(2);
  });

  it("has no limit on the number of cars", () => {
    const others = Array.from({ length: 120 }, (_, i): CarAt => () => ({ behind: 0.4 * (i + 1) }));
    const { live } = new Field(others, 5).run(0, 60).slice;

    expect(live?.behind?.carIdx).toBe(1);
  });

  it("lists a faster class with the cars in between, and knows neither without its reference lap", () => {
    const faster = (classLapSeconds: number | null): RoadCars["fasterBehind"] | undefined =>
      new Field([() => ({ behind: 6, classId: 2, classLapSeconds }), () => ({ behind: 3 })], 5).run(0, 20).slice.live
        ?.fasterBehind;

    expect(faster(88)).toMatchObject([{ carIdx: 1, carsBetween: 1, isOwnClass: false }]);
    expect(faster(null)).toEqual([]);
    expect(faster(Number.NaN)).toEqual([]);
    // A class only just faster is still listed, though the two count as the same pace (#2064).
    expect(faster(99)).toMatchObject([{ carIdx: 1, classPace: "same" }]);
  });

  it.each([
    [120, 2, "slower"],
    [88, 2, "faster"],
    [100, 2, "same"],
    [102, 2, "same"],
    [98.1, 2, "same"],
    [102.1, 2, "slower"],
    [97.9, 2, "faster"],
    [null, 2, null],
    [Number.NaN, 2, null],
    [88, 1, "same"],
  ])("compares a car ahead with a reference lap of %s and class %i as %s (#2064)", (classLapSeconds, classId, pace) => {
    const { live } = new Field([() => ({ behind: -3, classId, classLapSeconds })], 5).run(0, 20).slice;

    expect(live?.ahead).toMatchObject({ carIdx: 1, classPace: pace, isOwnClass: classId === 1 });
  });

  it.each([
    [85, 86.7, "same"],
    [86.7, 85, "same"],
    [85, 86.7001, "slower"],
    [86.7001, 85, "faster"],
  ])("compares laps at the margin itself, %s and %s, as %s (#2064)", (own, classLapSeconds, pace) => {
    const { live } = new Field([() => ({ behind: -3, classId: 2, classLapSeconds })], 5, own).run(0, 20).slice;

    expect(live?.ahead).toMatchObject({ classPace: pace });
  });

  it("puts no car further away in the place of one whose measurement failed", () => {
    const field = new Field([() => ({ behind: 2 }), () => ({ behind: 4 })], 5).run(0, 20);
    let measured = 0;

    stepRoadCars(
      field.slice,
      {
        sessionTime: 20.2,
        cars: [0, 2, 4].map((behind, idx) => ({
          lapReading: (1.5 + V * (20.2 - behind)) % 1,
          progress: 1.5 + V * (20.2 - behind),
          trace: field.traces[idx],
          onRacingSurface: true,
          onPitRoad: false,
          classId: 1,
          classLapSeconds: 100,
          driverId: idx,
        })),
        playerCarIdx: 0,
        playerInPitLane: false,
        playerOutOfCar: false,
        trackLengthMeters: 4000,
        nextApproachId: () => 99,
      },
      (measure) => {
        const isFirst = ++measured === 1;

        if (!isFirst) measure();

        return !isFirst;
      },
    );

    expect(field.slice.live?.behind).toBeNull();
  });

  it("keeps the approach through a replay glance", () => {
    const field = new Field([() => ({ behind: 5 })], 5).run(0, 30);
    const id = field.approach(1);

    field.slice = resetRoadCarsForReplay(field.slice);
    field.traces = [];

    expect(field.run(60, 80).approach(1)).toBe(id);
  });
});
