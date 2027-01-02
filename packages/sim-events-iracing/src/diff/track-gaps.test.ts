/**
 * Unit tests for the track-order gaps outside a race (issue #1515).
 *
 * Pins, against a synthetic track with cars at scripted constant speeds (so
 * every crossing time is exact):
 *   - The session gate: practice, warmup, testing and open qualifying in;
 *     a race, a heat race, an empty type and the lone sessions out
 *   - The neighbours: the cars physically ahead and behind by lap distance,
 *     skipping the pace car, spectators, pit road and absent cars, keeping
 *     an OffTrack car, across the line, past 64 cars
 *   - The measurement: the race's crossing time on per-car odometer traces,
 *     whatever `CarIdxLapCompleted` says, cleared by an absence or a pit
 *     visit, the ETA reading behind a crawling car, nothing off the road
 *   - The display trend: the race's chain, reset on a neighbour change
 *   - The pits (issue #2079): the pit-place tracker's answer, so a clip of
 *     the approach zone breaks nothing and a confirmed entry forgets the car
 */
import { type TelemetryData, TrkLoc } from "@iracedeck/iracing-sdk";
import {
  CAR_ABSENCE_GRACE_S,
  type CarTracesState,
  createCarTracesState,
  createNeighborGapsState,
  type NeighborGapsState,
} from "@iracedeck/race-model";
import { PIT_ENTRY_CONFIRM_M } from "@iracedeck/track-data";
import { describe, expect, it } from "vitest";

import { type CarPitPlaceState, createCarPitPlaceState } from "../state.js";
import { stepCarPitPlaces } from "./car-pit-place.js";
import { resolvePaceCars } from "./pace-cars.js";
import { diffTrackGaps, isTrackGapSession } from "./track-gaps.js";

/** What the diff keeps between ticks. */
type Store = { traces: CarTracesState; gaps: NeighborGapsState };

const createStore = (): Store => ({ traces: createCarTracesState(), gaps: createNeighborGapsState() });

const PLAYER = 0;
/** A 90 s lap: 1/90 lap per second, ~44 m/s on a 4 km track. */
const V = 1 / 90;
const TRACK_M = 4000;
/** Tick spacing (s). Coarser than the sim's 60 Hz, fine for linear motion. */
const DT = 0.25;

/** A car at time `t`: its unwrapped position (laps) and surface, or null while it is not in the world. */
type CarFn = (t: number) => { pos: number; surface?: number } | null;

/** A car at constant speed `rate` (laps/s), at `pos0` laps when t = 0. */
function steady(pos0: number, rate = V): CarFn {
  return (t) => ({ pos: pos0 + rate * t });
}

function wrap(pos: number): number {
  return ((pos % 1) + 1) % 1;
}

type RunOptions = {
  sessionType?: string;
  sessionInfo?: Record<string, unknown> | null;
  /** Extra telemetry for every tick of the run. */
  extra?: (t: number) => Partial<TelemetryData>;
  trackLengthMeters?: number | null;
  /** Hands the diff no pit places on these ticks, as when the tracker's step threw. */
  withoutPitPlaces?: (t: number) => boolean;
};

/** The pit-place tracker beside each store, so that a store driven over several runs keeps its own. */
const trackers = new WeakMap<Store, CarPitPlaceState>();

/** One tick's telemetry for a field of `cars` (index = carIdx), every `CarIdxLapCompleted` at -1. */
function telemetryAt(t: number, cars: CarFn[], extra: Partial<TelemetryData> = {}): TelemetryData {
  const pct: number[] = [];
  const surface: number[] = [];
  const laps: number[] = [];

  cars.forEach((car, idx) => {
    const at = car(t);

    pct[idx] = at === null ? -1 : wrap(at.pos);
    surface[idx] = at === null ? TrkLoc.NotInWorld : (at.surface ?? TrkLoc.OnTrack);
    laps[idx] = -1;
  });

  return {
    SessionTime: t,
    IsOnTrack: true,
    PlayerTrackSurface: surface[PLAYER],
    CarIdxLapDistPct: pct,
    CarIdxTrackSurface: surface,
    CarIdxLapCompleted: laps,
    ...extra,
  } as TelemetryData;
}

/**
 * Drive the diff from `t0` to `t1` inclusive, one tick every {@link DT}, with
 * the real pit-place tracker ahead of it. The tracker's seed tick, which has no
 * view, is spent on the first tick's telemetry before the diff sees any.
 */
function run(store: Store, cars: CarFn[], t0: number, t1: number, opts: RunOptions = {}): void {
  const steps = Math.round((t1 - t0) / DT);

  const sessionInfo = opts.sessionInfo ?? { DriverInfo: { Drivers: [] } };
  // As `handleTick` does, once for both gap diffs.
  const paceCars = resolvePaceCars(sessionInfo);
  const trackLengthMeters = opts.trackLengthMeters === undefined ? TRACK_M : opts.trackLengthMeters;
  const stepPlaces = (tracker: CarPitPlaceState, telemetry: TelemetryData) =>
    stepCarPitPlaces(tracker, telemetry, trackLengthMeters, PIT_ENTRY_CONFIRM_M, true, 0);
  let tracker = trackers.get(store);

  if (!tracker) {
    tracker = createCarPitPlaceState();
    trackers.set(store, tracker);
    stepPlaces(tracker, telemetryAt(t0, cars, opts.extra?.(t0)));
  }

  for (let k = 0; k <= steps; k++) {
    const t = t0 + k * DT;
    const telemetry = telemetryAt(t, cars, opts.extra?.(t));

    diffTrackGaps(
      store.traces,
      store.gaps,
      telemetry,
      opts.sessionType ?? "Practice",
      sessionInfo,
      PLAYER,
      paceCars,
      trackLengthMeters,
      opts.withoutPitPlaces?.(t) ? null : stepPlaces(tracker, telemetry),
    );
  }
}

function ahead(store: Store) {
  return store.gaps.ahead.live;
}

function behind(store: Store) {
  return store.gaps.behind.live;
}

describe("isTrackGapSession (issue #1515, Decision 1)", () => {
  it.each(["Practice", "Warmup", "Offline Testing", "Open Qualify"])("lets %s in", (type) => {
    expect(isTrackGapSession(type)).toBe(true);
  });

  it.each(["Race", "Heat Race", "", "Lone Qualify", "Lone Practice", "Something New"])("keeps %j out", (type) => {
    expect(isTrackGapSession(type)).toBe(false);
  });
});

describe("diffTrackGaps — the session gate", () => {
  const field = [steady(0.5), steady(0.55), steady(0.42)];

  it.each(["Practice", "Warmup", "Offline Testing", "Open Qualify"])("produces gaps in %s", (sessionType) => {
    const store = createStore();

    run(store, field, 0, 20, { sessionType });

    expect(ahead(store)).toMatchObject({ carIdx: 1, gapSeconds: expect.closeTo(4.5, 6), lapDelta: 0 });
    expect(behind(store)?.gapSeconds).toBeCloseTo(7.2, 6);
  });

  it.each(["Race", "Heat Race", "", "Lone Qualify", "Lone Practice"])("produces nothing in %j", (sessionType) => {
    const store = createStore();

    run(store, field, 0, 20, { sessionType });

    expect(ahead(store)).toBeNull();
    expect(behind(store)).toBeNull();
    expect(store.traces.cars).toEqual([]);
  });

  it("drops the whole store when the session leaves the gate", () => {
    const store = createStore();

    run(store, field, 0, 20);
    expect(store.traces.cars.length).toBe(3);

    run(store, field, 20.25, 21, { sessionType: "Race" });

    expect(store.traces.cars).toEqual([]);
    expect(store.traces.cars).toEqual([]);
    expect(ahead(store)).toBeNull();
    expect(store.gaps.ahead.carIdx).toBe(-1);
  });
});

describe("diffTrackGaps — the neighbours (Decision 2)", () => {
  /** Car 1 just ahead (the one under test), car 2 further ahead, car 3 behind. */
  function fieldWith(car1: CarFn): CarFn[] {
    return [steady(0.5), car1, steady(0.6), steady(0.4)];
  }

  it("skips the pace car", () => {
    const store = createStore();

    run(store, fieldWith(steady(0.52)), 0, 1, { sessionInfo: { DriverInfo: { PaceCarIdx: 1, Drivers: [] } } });

    expect(ahead(store)?.carIdx).toBe(2);
    expect(store.traces.cars[1]?.trace).toBeUndefined();
  });

  it("skips a spectator", () => {
    const store = createStore();

    run(store, fieldWith(steady(0.52)), 0, 1, {
      sessionInfo: { DriverInfo: { Drivers: [{ CarIdx: 1, IsSpectator: 1 }] } },
    });

    expect(ahead(store)?.carIdx).toBe(2);
  });

  it.each([
    ["InPitStall", TrkLoc.InPitStall],
    ["AproachingPits", TrkLoc.AproachingPits],
    ["NotInWorld", TrkLoc.NotInWorld],
  ])("skips a car whose surface is %s", (_name, surface) => {
    const store = createStore();

    run(
      store,
      fieldWith((t) => ({ pos: 0.52 + V * t, surface })),
      0,
      1,
    );

    expect(ahead(store)?.carIdx).toBe(2);
    expect(store.traces.cars[1]?.trace).toBeUndefined();
  });

  it("judges pit road by the surface, never by CarIdxOnPitRoad", () => {
    const store = createStore();

    run(store, fieldWith(steady(0.52)), 0, 1, {
      extra: () => ({ CarIdxOnPitRoad: [false, true, false, false] }) as Partial<TelemetryData>,
    });

    expect(ahead(store)?.carIdx).toBe(1);
  });

  it("keeps an OffTrack car — a car spun off ahead is traffic", () => {
    const store = createStore();

    run(
      store,
      fieldWith((t) => ({ pos: 0.52 + V * t, surface: TrkLoc.OffTrack })),
      0,
      1,
    );

    expect(ahead(store)?.carIdx).toBe(1);
  });

  it("finds the car ahead across the start/finish line", () => {
    const store = createStore();

    run(store, [steady(0.98, 0), steady(0.02, 0), steady(0.5, 0)], 0, 0);

    expect(ahead(store)?.carIdx).toBe(1);
    expect(behind(store)?.carIdx).toBe(2);
  });

  it("walks a field longer than 64 entries to its end", () => {
    const cars: CarFn[] = Array.from({ length: 70 }, () => () => null);

    cars[PLAYER] = steady(0.5);
    cars[68] = steady(0.55);

    const store = createStore();

    run(store, cars, 0, 20);

    expect(ahead(store)).toMatchObject({ carIdx: 68, gapSeconds: expect.closeTo(4.5, 6), lapDelta: 0 });
    expect(behind(store)?.carIdx).toBe(68);
  });

  it("shows one other car on both sides, a lap minus the gap behind", () => {
    const store = createStore();

    run(store, [steady(0.5), steady(0.75)], 0, 80);

    expect(ahead(store)).toMatchObject({ carIdx: 1, gapSeconds: expect.closeTo(22.5, 6) });
    expect(behind(store)).toMatchObject({ carIdx: 1, gapSeconds: expect.closeTo(67.5, 6) });
  });

  it("leaves both sides null with no other car on the road", () => {
    const store = createStore();

    run(store, [steady(0.5), (t) => ({ pos: 0.6 + V * t, surface: TrkLoc.InPitStall })], 0, 10);

    expect(ahead(store)).toBeNull();
    expect(behind(store)).toBeNull();
  });
});

describe("diffTrackGaps — the measurement (Decision 3)", () => {
  it("reads the crossing times of a constant-speed field across the line, whatever CarIdxLapCompleted says", () => {
    const store = createStore();
    // Everyone near the line: the player crosses at t = 4.5, the car ahead
    // already has, the car behind crosses at t = 11.7. Every lap count reads -1.
    const field = [steady(0.95), steady(1.0), steady(0.87)];

    run(store, field, 0, 3);
    // Cold start: the car ahead's trace does not reach back 4.5 s yet.
    expect(ahead(store)?.gapSeconds).toBeNull();

    // The player has crossed the line; the car ahead now reads, the car behind
    // not yet: the player's own trace does not reach back 7.2 s.
    run(store, field, 3.25, 6);
    expect(ahead(store)).toMatchObject({ carIdx: 1, gapSeconds: expect.closeTo(4.5, 6), lapDelta: 0 });
    expect(behind(store)).toMatchObject({ carIdx: 2, gapSeconds: null });

    let from = 6.25;

    for (const until of [12, 30, 95]) {
      run(store, field, from, until);
      from = until + DT;
      expect(ahead(store)).toMatchObject({ carIdx: 1, gapSeconds: expect.closeTo(4.5, 6), lapDelta: 0 });
      expect(behind(store)).toMatchObject({ carIdx: 2, gapSeconds: expect.closeTo(7.2, 6), lapDelta: 0 });
    }

    // Equal pace: the display trend has warmed up and reads steady.
    expect(ahead(store)?.trend).toBe("steady");
    expect(behind(store)?.trend).toBe("steady");
  });

  it("gives the same gaps whatever the lap counts are", () => {
    const field = [steady(0.95), steady(1.0), steady(0.87)];
    const minusOne = createStore();
    const counted = createStore();

    run(minusOne, field, 0, 30);
    run(counted, field, 0, 30, {
      extra: (t) => ({ CarIdxLapCompleted: [Math.floor(0.95 + V * t) + 4, 12, 0] }) as Partial<TelemetryData>,
    });

    expect(ahead(counted)).toEqual(ahead(minusOne));
    expect(behind(counted)).toEqual(behind(minusOne));
  });

  it("clears a car's trace when it leaves the world and reads – after it returns until its trace covers the lookup", () => {
    const store = createStore();
    const car1: CarFn = (t) => (t > 20 && t < 25 ? null : { pos: 0.55 + V * t });

    run(store, [steady(0.5), car1], 0, 20);
    expect(ahead(store)?.gapSeconds).toBeCloseTo(4.5, 6);

    run(store, [steady(0.5), car1], 20.25, 24.75);
    expect(ahead(store)).toBeNull();
    expect(store.traces.cars[1]?.trace).toBeUndefined();
    expect(store.traces.cars[1]?.progress).toBeUndefined();

    run(store, [steady(0.5), car1], 25, 29);
    expect(ahead(store)).toEqual({ carIdx: 1, gapSeconds: null, lapDelta: 0, trend: null });

    run(store, [steady(0.5), car1], 29.25, 31);
    expect(ahead(store)?.gapSeconds).toBeCloseTo(4.5, 6);
  });

  it("clears a car's trace in the pits, so it is measured afresh when it rejoins", () => {
    const store = createStore();
    const car1: CarFn = (t) => ({ pos: 0.55 + V * t, surface: t > 20 && t < 25 ? TrkLoc.AproachingPits : undefined });

    run(store, [steady(0.5), car1], 0, 24.75);
    expect(ahead(store)).toBeNull();
    expect(store.traces.cars[1]?.trace).toBeUndefined();

    run(store, [steady(0.5), car1], 25, 27);
    expect(ahead(store)?.gapSeconds).toBeNull();

    run(store, [steady(0.5), car1], 27.25, 31);
    expect(ahead(store)?.gapSeconds).toBeCloseTo(4.5, 6);
  });

  it.each([
    ["in the pit stall", {}, TrkLoc.InPitStall],
    ["on pit road", { CarIdxOnPitRoad: [true, false, false] }, TrkLoc.AproachingPits],
    ["out of the car", { IsOnTrack: false }, undefined],
  ])("has no track gaps with the player %s", (_name, extra, playerSurface) => {
    const store = createStore();
    const player: CarFn = (t) => ({ pos: 0.5 + V * t, surface: t > 20 ? playerSurface : undefined });

    run(store, [player, steady(0.55), steady(0.42)], 0, 20);
    expect(ahead(store)?.gapSeconds).toBeCloseTo(4.5, 6);

    run(store, [player, steady(0.55), steady(0.42)], 20.25, 22, {
      extra: () => extra as Partial<TelemetryData>,
    });

    expect(ahead(store)).toBeNull();
    expect(behind(store)).toBeNull();
    expect(store.traces.cars[PLAYER]?.trace).toBeUndefined();
  });

  it("switches to the ETA reading behind a crawling car ahead, and counts down", () => {
    const store = createStore();
    const slow = 5 / TRACK_M;
    // Car 1 runs at the player's pace 0.05 lap ahead, then crawls at 5 m/s from t = 20.
    const car1: CarFn = (t) => ({ pos: t <= 20 ? 0.55 + V * t : 0.55 + V * 20 + slow * (t - 20) });
    const separation = (t: number): number => car1(t)!.pos - (0.5 + V * t);

    run(store, [steady(0.5), car1], 0, 20);
    expect(ahead(store)?.gapSeconds).toBeCloseTo(4.5, 6);

    run(store, [steady(0.5), car1], 20.25, 23.5);
    const first = ahead(store)!;

    expect(first.trend).toBe("closing");
    expect(first.gapSeconds).toBeCloseTo(separation(23.5) / V, 6);

    run(store, [steady(0.5), car1], 23.75, 24);
    const later = ahead(store)!;

    expect(later.gapSeconds).toBeCloseTo(separation(24) / V, 6);
    expect(later.gapSeconds!).toBeLessThan(first.gapSeconds!);
    expect(later.trend).toBe("closing");
  });

  it("keeps the crossing time behind a crawling car when the track length is unknown", () => {
    const store = createStore();
    const slow = 5 / TRACK_M;
    const car1: CarFn = (t) => ({ pos: t <= 20 ? 0.55 + V * t : 0.55 + V * 20 + slow * (t - 20) });

    run(store, [steady(0.5), car1], 0, 23.5, { trackLengthMeters: null });

    // The crossing time: car 1 passed the player's spot before it slowed,
    // so the reading stays frozen at 4.5 s rather than risk a false ETA.
    expect(ahead(store)?.gapSeconds).toBeCloseTo(4.5, 6);
    expect(ahead(store)?.trend).not.toBe("closing");
  });
});

describe("diffTrackGaps — a car closer than one step of the trace (issue #2133)", () => {
  it("shows both rows at every tick with a car 5 m ahead and one 5 m behind", () => {
    // A third of the usual pace, so the traces skip two ticks in three.
    const pace = V / 3;
    const apart = 5 / TRACK_M;
    const cars = [steady(0.1, pace), steady(0.1 + apart, pace), steady(0.1 - apart, pace)];
    const store = createStore();

    run(store, cars, 0, 5);

    for (let t = 5 + DT; t <= 30; t += DT) {
      run(store, cars, t, t);

      expect(ahead(store)).toMatchObject({ carIdx: 1, gapSeconds: expect.closeTo(apart / pace, 5) });
      expect(behind(store)).toMatchObject({ carIdx: 2, gapSeconds: expect.closeTo(apart / pace, 5) });
    }
  });
});

describe("diffTrackGaps — the display trend (Decision 5)", () => {
  /** The player 3 % faster than car 1, 0.05 lap ahead: the gap ahead closes by ~2.8 s a lap. */
  const field = [steady(0.5), steady(0.55, V * 0.97)];

  it("goes live within the race's sample count and reads closing", () => {
    const store = createStore();

    run(store, field, 0, 5);
    expect(ahead(store)?.gapSeconds).not.toBeNull();
    expect(ahead(store)?.trend).toBeNull();

    // A checkpoint every 0.02 lap (1.8 s): five rate samples after the anchor.
    run(store, field, 5.25, 12);
    expect(store.gaps.ahead.trend.samples).toBeLessThan(5);
    expect(ahead(store)?.trend).toBeNull();

    run(store, field, 12.25, 17);
    expect(store.gaps.ahead.trend.samples).toBeGreaterThanOrEqual(5);
    expect(ahead(store)?.trend).toBe("closing");
    expect(store.gaps.ahead.trend.ema).toBeLessThan(-0.15);
  });

  it("resets the side's chain when a different car becomes the neighbour", () => {
    const store = createStore();
    // Car 2 joins the road between the player and car 1 at t = 20.
    const car2: CarFn = (t) => (t < 20 ? null : { pos: 0.52 + V * t });

    run(store, [...field, car2], 0, 19.75);
    expect(ahead(store)?.trend).toBe("closing");

    run(store, [...field, car2], 20, 20);
    expect(ahead(store)).toEqual({ carIdx: 2, gapSeconds: null, lapDelta: 0, trend: null });
    expect(store.gaps.ahead.trend).toEqual({ lastCheckpoint: null, ema: null, samples: 0 });
  });
});

describe("diffTrackGaps — the absence grace", () => {
  const PLAYER_CAR = steady(0.5);
  const BEHIND_CAR = steady(0.42);

  /** Car 1 0.05 lap ahead, out of the world (by `shape`) while `out(t)` holds. */
  function blinking(out: (t: number) => boolean, shape: "not-in-world" | "invalid-dist"): CarFn {
    return (t) => {
      if (!out(t)) return { pos: 0.55 + V * t };

      // `null` reads -1 AND NotInWorld; a NaN position reads an unusable lap
      // distance on an OnTrack surface.
      return shape === "not-in-world" ? null : { pos: Number.NaN };
    };
  }

  it("is a short window", () => {
    expect(CAR_ABSENCE_GRACE_S).toBe(0.5);
  });

  it.each(["not-in-world", "invalid-dist"] as const)(
    "bridges a neighbour's one-tick %s blink: the reading and the trend carry on",
    (shape) => {
      const store = createStore();
      const field = [PLAYER_CAR, blinking((t) => t === 20.25, shape), BEHIND_CAR];

      run(store, field, 0, 20);
      const before = structuredClone(store.gaps.ahead);

      expect(before.live).toEqual({ carIdx: 1, gapSeconds: expect.closeTo(4.5, 6), lapDelta: 0, trend: "steady" });

      // The blink: the row holds exactly as it was, and the car is remembered.
      run(store, field, 20.25, 20.25);
      expect(store.gaps.ahead).toEqual(before);
      expect(store.traces.cars[1]?.trace).toBeDefined();
      expect(behind(store)?.gapSeconds).toBeCloseTo(7.2, 6);

      // Back: no cold start, no trend reset — the odometer continued.
      run(store, field, 20.5, 20.5);
      expect(ahead(store)).toEqual({ carIdx: 1, gapSeconds: expect.closeTo(4.5, 6), lapDelta: 0, trend: "steady" });
      expect(store.gaps.ahead.trend.samples).toBeGreaterThanOrEqual(before.trend.samples);
    },
  );

  it("forgets a car whose absence outlasts the grace, and reads – again until its trace covers the lookup", () => {
    const store = createStore();
    const field = [PLAYER_CAR, blinking((t) => t > 20 && t < 21.75, "not-in-world")];

    run(store, field, 0, 20.5);
    // Inside the grace: held.
    expect(ahead(store)?.gapSeconds).toBeCloseTo(4.5, 6);
    expect(store.traces.cars[1]?.trace).toBeDefined();

    run(store, field, 20.75, 21);
    expect(store.traces.cars[1]?.trace).toBeUndefined();
    expect(store.traces.cars[1]?.progress).toBeUndefined();
    expect(ahead(store)).toBeNull();

    run(store, field, 21.25, 24);
    expect(ahead(store)).toEqual({ carIdx: 1, gapSeconds: null, lapDelta: 0, trend: null });

    run(store, field, 24.25, 27);
    expect(ahead(store)?.gapSeconds).toBeCloseTo(4.5, 6);
  });

  it("forgets a towed car — out of the world for 2 s, then in its pit stall", () => {
    const store = createStore();
    const car1: CarFn = (t) =>
      t <= 20 ? { pos: 0.55 + V * t } : t < 22.25 ? null : { pos: 0.1, surface: TrkLoc.InPitStall };

    run(store, [PLAYER_CAR, car1], 0, 20.25);
    expect(store.traces.cars[1]?.trace).toBeDefined();

    run(store, [PLAYER_CAR, car1], 20.5, 21);
    expect(store.traces.cars[1]?.trace).toBeUndefined();

    run(store, [PLAYER_CAR, car1], 21.25, 23);
    expect(store.traces.cars[1]?.trace).toBeUndefined();
    expect(store.traces.cars[1]?.absentSince).toBeUndefined();
    expect(ahead(store)).toBeNull();
    expect(behind(store)).toBeNull();
  });

  it("holds both rows unchanged through the player's one-tick blink, while the other cars advance", () => {
    const store = createStore();
    const player: CarFn = (t) => (t === 20.25 ? null : { pos: 0.5 + V * t });
    const field = [player, steady(0.55), BEHIND_CAR];

    run(store, field, 0, 20);
    const before = structuredClone({
      ahead: store.gaps.ahead,
      behind: store.gaps.behind,
      lastCheckpoint: store.gaps.lastCheckpoint,
    });
    const car1Odometer = store.traces.cars[1]!.progress;

    expect(before.ahead.live?.gapSeconds).toBeCloseTo(4.5, 6);
    expect(before.behind.live?.gapSeconds).toBeCloseTo(7.2, 6);

    run(store, field, 20.25, 20.25);
    expect({
      ahead: store.gaps.ahead,
      behind: store.gaps.behind,
      lastCheckpoint: store.gaps.lastCheckpoint,
    }).toEqual(before);
    expect(store.traces.cars[1]?.progress).toBeCloseTo(car1Odometer + V * DT, 9);
    expect(store.traces.cars[PLAYER]?.trace).toBeDefined();

    run(store, field, 20.5, 20.5);
    expect(ahead(store)).toMatchObject({ carIdx: 1, gapSeconds: expect.closeTo(4.5, 6), trend: "steady" });
    expect(behind(store)).toMatchObject({ carIdx: 2, gapSeconds: expect.closeTo(7.2, 6), trend: "steady" });
  });

  it("drops both rows once the player's absence outlasts the grace", () => {
    const store = createStore();
    const player: CarFn = (t) => (t > 20 && t < 23 ? null : { pos: 0.5 + V * t });

    run(store, [player, steady(0.55), BEHIND_CAR], 0, 21);

    expect(ahead(store)).toBeNull();
    expect(behind(store)).toBeNull();
    expect(store.traces.cars[PLAYER]?.trace).toBeUndefined();
  });
});

describe("diffTrackGaps — the pits (issue #2079)", () => {
  const AHEAD = 1;
  const BEHIND = 2;
  /** The gaps of {@link fieldWith}'s cars, in seconds. */
  const GAP_AHEAD = 4.5;
  const GAP_BEHIND = 7.2;

  /** The player, car 1 ahead and car 2 behind at one pace, with `surface` deciding the surface of `idx` alone. */
  function fieldWith(idx: number, surface: (t: number) => number | undefined): CarFn[] {
    return [0.5, 0.55, 0.42].map((pos0, i) => (t) => ({
      pos: pos0 + V * t,
      surface: i === idx ? surface(t) : undefined,
    }));
  }

  /** `CarIdxOnPitRoad` with `idx` on pit road while `on(t)` holds. */
  function pitRoad(idx: number, on: (t: number) => boolean): RunOptions {
    return { extra: (t) => ({ CarIdxOnPitRoad: [0, 1, 2].map((i) => i === idx && on(t)) }) as Partial<TelemetryData> };
  }

  /** Both rows as they read while nothing breaks them. */
  function expectBothRows(store: Store): void {
    expect(ahead(store)).toEqual({
      carIdx: AHEAD,
      gapSeconds: expect.closeTo(GAP_AHEAD, 6),
      lapDelta: 0,
      trend: "steady",
    });
    expect(behind(store)).toEqual({
      carIdx: BEHIND,
      gapSeconds: expect.closeTo(GAP_BEHIND, 6),
      lapDelta: 0,
      trend: "steady",
    });
  }

  it.each([
    ["the car ahead", AHEAD],
    ["the car behind", BEHIND],
    ["the player", PLAYER],
  ])("keeps both gaps and trends on every tick while %s clips the approach zone", (_name, idx) => {
    const store = createStore();
    // 1.75 s in the zone, 67 m from the first tick to the last: a clip.
    const field = fieldWith(idx, (t) => (t > 30 && t < 32 ? TrkLoc.AproachingPits : undefined));

    run(store, field, 0, 30);

    for (let t = 30.25; t <= 36; t += DT) {
      run(store, field, t, t);
      expectBothRows(store);
    }
  });

  const isIn = (t: number): boolean => t > 30;

  it.each([
    ["the pit-road flag", TrkLoc.AproachingPits, 30.25, pitRoad(AHEAD, isIn)],
    ["its stall", TrkLoc.InPitStall, 30.25, {}],
    // 11.1 m a tick from the first tick in the zone: past 100 m on the ninth after it.
    ["the distance driven in the zone", TrkLoc.AproachingPits, 32.5, {}],
  ] as const)("forgets the car ahead on the tick its entry is confirmed by %s", (_name, surface, confirmedAt, opts) => {
    const store = createStore();
    const field = fieldWith(AHEAD, (t) => (isIn(t) ? surface : undefined));

    run(store, field, 0, confirmedAt - DT, opts);
    expectBothRows(store);

    run(store, field, confirmedAt, confirmedAt, opts);
    expect(store.traces.cars[AHEAD]?.trace).toBeUndefined();
    // The next car on the road takes the row.
    expect(ahead(store)?.carIdx).toBe(BEHIND);
    expect(behind(store)?.gapSeconds).toBeCloseTo(GAP_BEHIND, 6);
  });

  it("forgets the car behind when it pits", () => {
    const store = createStore();
    const field = fieldWith(BEHIND, (t) => (isIn(t) ? TrkLoc.AproachingPits : undefined));

    run(
      store,
      field,
      0,
      31,
      pitRoad(BEHIND, (t) => t >= 31),
    );

    expect(store.traces.cars[BEHIND]?.trace).toBeUndefined();
    expect(behind(store)?.carIdx).toBe(AHEAD);
    expect(ahead(store)?.gapSeconds).toBeCloseTo(GAP_AHEAD, 6);
  });

  it("blanks both rows on the tick the player's own entry is confirmed", () => {
    const store = createStore();
    const field = fieldWith(PLAYER, (t) => (isIn(t) ? TrkLoc.AproachingPits : undefined));
    const opts = pitRoad(PLAYER, (t) => t >= 31);

    run(store, field, 0, 30.75, opts);
    expectBothRows(store);

    run(store, field, 31, 31, opts);
    expect(ahead(store)).toBeNull();
    expect(behind(store)).toBeNull();
    expect(store.traces.cars[PLAYER]?.trace).toBeUndefined();
  });

  it("starts a car afresh on the track after the pits, not on the way out", () => {
    const store = createStore();
    // Out of its stall at 35 s, on the exit road until 37 s with the pit-road flag already down.
    const field = fieldWith(AHEAD, (t) =>
      t <= 30 || t >= 37 ? undefined : t < 35 ? TrkLoc.InPitStall : TrkLoc.AproachingPits,
    );

    run(store, field, 0, 36.75);
    expect(store.traces.cars[AHEAD]?.trace).toBeUndefined();
    expect(ahead(store)?.carIdx).toBe(BEHIND);

    run(store, field, 37, 37);
    expect(store.traces.cars[AHEAD]?.trace).toHaveLength(1);
    expect(ahead(store)).toEqual({ carIdx: AHEAD, gapSeconds: null, lapDelta: 0, trend: null });
  });

  it("keeps a car in its stall out of the rows through a tick with an unreadable surface", () => {
    const store = createStore();
    const field = fieldWith(AHEAD, (t) => (t === 30.25 ? 99 : t > 25 ? TrkLoc.InPitStall : undefined));

    run(store, field, 0, 30.25);

    expect(store.traces.cars[AHEAD]?.trace).toBeUndefined();
    expect(ahead(store)?.carIdx).toBe(BEHIND);
  });

  it("holds the row through a one-tick blink out of the world inside the zone", () => {
    const store = createStore();
    const steadyField = fieldWith(AHEAD, (t) => (t > 30 && t < 32 ? TrkLoc.AproachingPits : undefined));
    const field = steadyField.map((car, i): CarFn => (i === AHEAD ? (t) => (t === 30.75 ? null : car(t)) : car));

    run(store, field, 0, 30);

    for (let t = 30.25; t <= 34; t += DT) {
      run(store, field, t, t);
      expectBothRows(store);
    }
  });

  it("blanks both rows for a tick without pit places, records nothing on it and keeps the traces", () => {
    const store = createStore();
    // In the zone on the bad tick: the raw surface must not stand in for the tracker.
    const field = fieldWith(AHEAD, (t) => (t > 30 && t < 32 ? TrkLoc.AproachingPits : undefined));

    run(store, field, 0, 30.5);
    const traces = structuredClone(store.traces.cars);

    run(store, field, 30.75, 30.75, { withoutPitPlaces: () => true });
    expect(ahead(store)).toBeNull();
    expect(behind(store)).toBeNull();
    expect(store.traces.cars).toEqual(traces);

    run(store, field, 31, 31);
    expectBothRows(store);
  });
});
