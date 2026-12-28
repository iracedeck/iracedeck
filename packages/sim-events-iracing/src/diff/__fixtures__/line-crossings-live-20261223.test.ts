/**
 * Live crossings of the start/finish line against the line reading (issue
 * #1742): windows cut from a live offline single-class AI race, around every
 * crossing of every car, the cars inside the line guard band in each. On
 * every one of the 362 crossings the counter steps on the very
 * reading the fraction wraps, so the live line-progress step reads every car
 * as its plain sum, the freeze holds and releases nobody, and the canonical
 * order moves no car for a few ticks and back. A copy of one window with a
 * car's counter held back a tick is the positive control: on plain sums that
 * car freezes and is released, through the readings it does not.
 *
 * The same windows carry #1572's validation checks: no lap is lost at the line
 * (no trace reset), the interpolated line-to-line time agrees with
 * `CarIdxLastLapTime` within 0.02 s on every lap after the first whose two
 * crossings read `OnTrack`, and AI cars read `OffTrack` when they leave the
 * circuit. The sector times of a lap sum to that line-to-line time by
 * construction (`diffSectorTimes` takes each lap's sectors as the differences
 * of crossings between its two line crossings), so the lap-time check is the
 * sum check.
 */
import { calculateRacePositions, type TelemetryData, TrkLoc } from "@iracedeck/iracing-sdk";
import { appendProgressSample, type ProgressTrace } from "@iracedeck/race-model";
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";

import { calculateCanonicalRacePositions } from "../../race-order.js";
import { createInitialState, createLineProgressState } from "../../state.js";
import { runUnitsDirectly } from "../../tick-steps.js";
import { CAR_PROGRESS_LINE_GUARD_PCT, plainCarProgress } from "../car-progress.js";
import { stepLiveProgress } from "../line-progress.js";
import { updatePositionTracking } from "../race-finish.js";

/** One window, column by column: per kept car (outer) its series over the window's ticks (inner). */
type Window = {
  cars: number[];
  sessionTick: number[];
  sessionTime: number[];
  /** As read on the window's first tick, per kept car (line windows only). */
  CarIdxLastLapTime?: number[];
  CarIdxLapCompleted: number[][];
  CarIdxLapDistPct: number[][];
  CarIdxTrackSurface: number[][];
};

type Fixture = { source: string; PlayerCarIdx: number; lineWindows: Window[]; offTrackWindows: Window[] };

const fixture = JSON.parse(
  readFileSync(new URL("./line-crossings-live-20261223.json", import.meta.url), "utf-8"),
) as Fixture;

/** The car slots the race used: 30 cars at indices 0–29. */
const CAR_SLOTS = 30;

/** The longest rank change, in ticks, that counts as a blink rather than a pass. */
const MAX_BLINK_TICKS = 4;

/** #1572's resolution claim for a lap's sector times summed (its spec, *Testing*). */
const LAP_TIME_TOLERANCE_S = 0.02;

/** The telemetry of a window's tick `k`: kept cars at their own index, every other car out of the world. */
function telemetryAt(window: Window, k: number): TelemetryData {
  const lc = new Array<number>(CAR_SLOTS).fill(-1);
  const dp = new Array<number>(CAR_SLOTS).fill(-1);
  const ts = new Array<number>(CAR_SLOTS).fill(TrkLoc.NotInWorld);

  window.cars.forEach((car, j) => {
    lc[car] = window.CarIdxLapCompleted[j]![k]!;
    dp[car] = window.CarIdxLapDistPct[j]![k]!;
    ts[car] = window.CarIdxTrackSurface[j]![k]!;
  });

  return {
    SessionTime: window.sessionTime[k],
    PlayerCarIdx: fixture.PlayerCarIdx,
    CarIdxLapCompleted: lc,
    CarIdxLapDistPct: dp,
    CarIdxTrackSurface: ts,
  } as TelemetryData;
}

/** A crossing of the line by one car between ticks `k - 1` and `k` of a window. */
type Crossing = {
  window: number;
  car: number;
  k: number;
  /** The counter stepped between the two readings. */
  counterStepped: boolean;
  /** The fraction wrapped (from above 0.5 to below it) between the two readings. */
  fractionWrapped: boolean;
  /** The counter before the crossing. */
  from: number;
  /** The counter after it. */
  to: number;
};

/** Every crossing in a window: a counter that changed or a fraction that wrapped between two readings. */
function crossingsOf(window: Window, index: number): Crossing[] {
  const found: Crossing[] = [];

  window.cars.forEach((car, j) => {
    const lc = window.CarIdxLapCompleted[j]!;
    const dp = window.CarIdxLapDistPct[j]!;

    for (let k = 1; k < lc.length; k++) {
      const counterStepped = lc[k] !== lc[k - 1];
      const fractionWrapped = dp[k - 1]! > 0.5 && dp[k]! >= 0 && dp[k]! < 0.5;

      if (counterStepped || fractionWrapped) {
        found.push({ window: index, car, k, counterStepped, fractionWrapped, from: lc[k - 1]!, to: lc[k]! });
      }
    }
  });

  return found;
}

/** What one window's replay left on every tick. */
type WindowReplay = {
  /** The live step's readings, by tick then car index. */
  readings: (number | null)[][];
  /** The canonical order, by tick then car index. */
  orders: number[][];
  /** The cars held by the freeze, by tick. */
  frozen: number[][];
  /** The cars released into `positionJustReleased`, by tick. */
  released: number[][];
};

/**
 * Replay one window through the live line-progress step, the freeze and the
 * canonical order, each window from a fresh state (the windows are seconds
 * apart: the memory and the freeze would read the gap as a teleport).
 * `throughReadings` false hands the freeze no readings, the plain-sum path.
 */
function replay(window: Window, throughReadings = true): WindowReplay {
  const slice = createLineProgressState();
  const state = createInitialState();
  const result: WindowReplay = { readings: [], orders: [], frozen: [], released: [] };

  for (let k = 0; k < window.sessionTick.length; k++) {
    const telemetry = telemetryAt(window, k);
    const readings = stepLiveProgress(slice, telemetry, runUnitsDirectly);
    const handed = throughReadings ? readings : null;

    updatePositionTracking(state, telemetry, handed);
    result.readings.push(readings ?? []);
    result.orders.push(
      calculateCanonicalRacePositions(
        state,
        telemetry,
        null,
        true,
        handed === null ? null : { source: "live", progress: handed },
      ).positions,
    );
    result.frozen.push([...state.positionFrozen]);
    result.released.push([...state.positionJustReleased]);
  }

  return result;
}

/** The ticks (as `sessionTick`) on which a car's rank left its value and came back within {@link MAX_BLINK_TICKS}. */
function blinks(window: Window, orders: readonly number[][], car: number): number[] {
  const ticks: number[] = [];

  for (let k = 1; k < orders.length; k++) {
    const before = orders[k - 1]![car];

    if (orders[k]![car] === before) continue;

    for (let len = 1; len <= MAX_BLINK_TICKS && k + len < orders.length; len++) {
      if (orders[k + len]![car] === before) {
        ticks.push(window.sessionTick[k]!);
        break;
      }
    }
  }

  return ticks;
}

/** Whether a car's progress trace resets anywhere in a series of readings (`appendProgressSample`): a lost lap. */
function traceResets(window: Window, series: readonly (number | null)[]): boolean {
  const trace: ProgressTrace = [];

  return series.some(
    (reading, k) => reading !== null && appendProgressSample(trace, reading, window.sessionTime[k]!) === "reset",
  );
}

/** The window with one car's counter held back a tick at its crossing: it steps a reading after the fraction wraps. */
function withCounterDelayed(window: Window, car: number, k: number): Window {
  const j = window.cars.indexOf(car);
  const lc = window.CarIdxLapCompleted.map((series) => [...series]);

  lc[j]![k] = lc[j]![k - 1]!;

  return { ...window, CarIdxLapCompleted: lc };
}

const crossings = fixture.lineWindows.flatMap(crossingsOf);

describe("line-crossings-live-20261223 fixture", () => {
  it("is 346 windows of 2831 live ticks, every kept car inside the line guard band and every series a tick long each", () => {
    expect(fixture.lineWindows).toHaveLength(346);
    expect(fixture.lineWindows.reduce((n, w) => n + w.sessionTick.length, 0)).toBe(2831);

    for (const window of fixture.lineWindows) {
      const ticks = window.sessionTick.length;

      expect(window.sessionTime).toHaveLength(ticks);
      expect(window.CarIdxLastLapTime).toHaveLength(window.cars.length);

      for (const series of [window.CarIdxLapCompleted, window.CarIdxLapDistPct, window.CarIdxTrackSurface]) {
        expect(series).toHaveLength(window.cars.length);
        expect(series.every((s) => s.length === ticks)).toBe(true);
      }

      // One live tick per sessionTick, none further apart than three.
      for (let k = 1; k < ticks; k++) {
        expect(window.sessionTick[k]! - window.sessionTick[k - 1]!).toBeGreaterThanOrEqual(1);
        expect(window.sessionTick[k]! - window.sessionTick[k - 1]!).toBeLessThanOrEqual(3);
      }

      window.cars.forEach((car, j) => {
        expect(car).toBeGreaterThanOrEqual(0);
        expect(car).toBeLessThan(CAR_SLOTS);
        expect(
          window.CarIdxLapDistPct[j]!.some(
            (d) => d !== -1 && (d <= CAR_PROGRESS_LINE_GUARD_PCT || d >= 1 - CAR_PROGRESS_LINE_GUARD_PCT),
          ),
        ).toBe(true);
      });
    }
  });

  it("holds 362 crossings, 30 of them a car's first (−1 → 0), on readings 1, 2 or 3 session ticks apart", () => {
    const gaps = new Map<number, number>();

    for (const c of crossings) {
      const window = fixture.lineWindows[c.window]!;
      const gap = window.sessionTick[c.k]! - window.sessionTick[c.k - 1]!;

      gaps.set(gap, (gaps.get(gap) ?? 0) + 1);
    }

    expect(crossings).toHaveLength(362);
    expect(crossings.filter((c) => c.from === -1)).toHaveLength(30);
    expect(Object.fromEntries(gaps)).toEqual({ 1: 348, 2: 13, 3: 1 });
  });

  it("on every crossing the counter steps by one on the very reading the fraction wraps: no disagreement", () => {
    const disagreements = crossings.filter((c) => !(c.counterStepped && c.fractionWrapped) || c.to !== c.from + 1);

    expect(disagreements).toEqual([]);
  });

  it("reads no fraction a hair below zero", () => {
    const belowZero = fixture.lineWindows.flatMap((w) => w.CarIdxLapDistPct.flat().filter((d) => d < 0 && d > -0.5));

    expect(belowZero).toEqual([]);
  });

  it("93 crossings run their fraction past 1 for one to four readings, and counter and fraction then step together", () => {
    // Run lengths, each ended by its car's crossing on the next reading.
    const runs: number[] = [];
    let highest = 0;

    for (const [i, window] of fixture.lineWindows.entries()) {
      window.cars.forEach((car, j) => {
        const dp = window.CarIdxLapDistPct[j]!;
        let run = 0;

        dp.forEach((d, k) => {
          if (d >= 1) {
            run++;
            highest = Math.max(highest, d);

            return;
          }

          if (run === 0) return;

          expect(
            crossings.some((c) => c.window === i && c.car === car && c.k === k),
            `car ${car} at ${window.sessionTick[k]}`,
          ).toBe(true);
          runs.push(run);
          run = 0;
        });

        // No run reaches the end of its window unended.
        expect(run, `car ${car} in window ${i}`).toBe(0);
      });
    }

    expect(runs).toHaveLength(93);
    expect(Math.min(...runs)).toBe(1);
    expect(Math.max(...runs)).toBe(4);
    expect(highest).toBeLessThan(1.00025);
  });
});

describe("line-crossings-live-20261223 fixture — through the live step, the freeze and the canonical order", () => {
  let replays: WindowReplay[];

  beforeAll(() => {
    replays = fixture.lineWindows.map((window) => replay(window));
  }, 60_000);

  it("the live step reads every car as its plain sum on every tick: nothing to correct", () => {
    const differ: string[] = [];

    for (const [i, window] of fixture.lineWindows.entries()) {
      for (let k = 0; k < window.sessionTick.length; k++) {
        const telemetry = telemetryAt(window, k);

        for (const car of window.cars) {
          const reading = replays[i]!.readings[k]![car] ?? null;

          if (reading !== plainCarProgress(telemetry, car)) differ.push(`car ${car} at ${window.sessionTick[k]}`);
        }
      }
    }

    expect(differ).toEqual([]);
  });

  it("the freeze holds no car and releases none on any tick", () => {
    expect(replays.flatMap((r) => r.frozen.flat())).toEqual([]);
    expect(replays.flatMap((r) => r.released.flat())).toEqual([]);
  });

  it("no car's rank in the canonical order changes for one to four ticks and back", () => {
    const found = fixture.lineWindows.flatMap((window, i) =>
      window.cars.flatMap((car) => blinks(window, replays[i]!.orders, car).map((tick) => `car ${car} at ${tick}`)),
    );

    expect(found).toEqual([]);
  });

  it("#1572: no car's progress trace resets across the line, so no lap is lost there", () => {
    const lost = fixture.lineWindows.flatMap((window, i) =>
      window.cars
        .filter((car) =>
          traceResets(
            window,
            replays[i]!.readings.map((r) => r[car] ?? null),
          ),
        )
        .map((car) => `car ${car} in window ${i}`),
    );

    expect(lost).toEqual([]);
  });

  it("#1572: the line-to-line time matches CarIdxLastLapTime within 0.02 s on all 148 laps after the first whose crossings read OnTrack and whose time a later window reads", () => {
    type Timed = { lap: number; time: number; onTrack: boolean; window: number };
    const byCar = new Map<number, Timed[]>();

    for (const c of crossings) {
      const window = fixture.lineWindows[c.window]!;
      const p0 = replays[c.window]!.readings[c.k - 1]![c.car] ?? null;
      const p1 = replays[c.window]!.readings[c.k]![c.car] ?? null;

      // A first crossing has no reading before it: the car was still at -1.
      if (p0 === null || p1 === null) continue;

      const lap = Math.floor(p1);
      const [t0, t1] = [window.sessionTime[c.k - 1]!, window.sessionTime[c.k]!];
      // The sector timer's interpolation (`diffSectorTimes`), at the line.
      const time = t0 + ((lap - p0) / (p1 - p0)) * (t1 - t0);
      const surface = window.CarIdxTrackSurface[window.cars.indexOf(c.car)]!;
      const onTrack = surface[c.k - 1] === TrkLoc.OnTrack && surface[c.k] === TrkLoc.OnTrack;

      byCar.set(c.car, [...(byCar.get(c.car) ?? []), { lap, time, onTrack, window: c.window }]);
    }

    const compared: { car: number; lap: number; difference: number }[] = [];

    for (const [car, timed] of byCar) {
      for (let n = 1; n + 1 < timed.length; n++) {
        const [start, end, next] = [timed[n - 1]!, timed[n]!, timed[n + 1]!];

        if (end.lap < 2 || end.lap !== start.lap + 1 || next.lap !== end.lap + 1) continue;

        if (!start.onTrack || !end.onTrack) continue;

        // The lap's time, refreshed by the next crossing's window: up to a second after the line.
        const nextWindow = fixture.lineWindows[next.window]!;
        const reported = nextWindow.CarIdxLastLapTime![nextWindow.cars.indexOf(car)]!;

        compared.push({ car, lap: end.lap, difference: end.time - start.time - reported });
      }
    }

    expect(compared).toHaveLength(148);
    expect(compared.filter((c) => Math.abs(c.difference) > LAP_TIME_TOLERANCE_S)).toEqual([]);
  });
});

describe("line-crossings-live-20261223 fixture — #1572: AI cars off the circuit", () => {
  it("five windows, each an AI car whose surface turns from OnTrack to OffTrack", () => {
    expect(fixture.offTrackWindows.map((w) => w.cars)).toEqual([[13], [1], [1], [25], [7]]);

    for (const window of fixture.offTrackWindows) {
      expect(window.cars[0]).not.toBe(fixture.PlayerCarIdx);

      const surface = window.CarIdxTrackSurface[0]!;
      const k = surface.findIndex((s) => s === TrkLoc.OffTrack);

      expect(k).toBeGreaterThan(0);
      expect(surface[k - 1]).toBe(TrkLoc.OnTrack);
    }
  });
});

describe("line-crossings-live-20261223 fixture — the positive control: a counter held back one tick", () => {
  // A crossing on the circuit after the first, with four readings before it in
  // its window (enough for the live step to confirm the car by a run of
  // three), and other cars in the window to rank against.
  const control = crossings.find((c) => {
    const window = fixture.lineWindows[c.window]!;
    const surface = window.CarIdxTrackSurface[window.cars.indexOf(c.car)]!;

    return (
      c.from >= 0 &&
      c.k >= 4 &&
      c.k + 3 < window.sessionTick.length &&
      window.cars.length >= 3 &&
      surface.every((s) => s === TrkLoc.OnTrack)
    );
  })!;
  const original = fixture.lineWindows[control.window]!;
  const delayed = withCounterDelayed(original, control.car, control.k);
  let throughReadings: WindowReplay;
  let onPlainSums: WindowReplay;

  beforeAll(() => {
    throughReadings = replay(delayed);
    onPlainSums = replay(delayed, false);
  });

  it("the disagreement detector sees the delayed crossing as a fraction wrapping before its counter steps", () => {
    const found = crossingsOf(delayed, control.window).filter((c) => c.car === control.car);

    expect(found.map((c) => [c.k, c.counterStepped, c.fractionWrapped])).toEqual([
      [control.k, false, true],
      [control.k + 1, true, false],
    ]);
  });

  it("on plain sums the car freezes on the delayed reading and is released into positionJustReleased", () => {
    expect(onPlainSums.frozen[control.k]).toContain(control.car);
    expect(onPlainSums.released.flat()).toContain(control.car);
  });

  it("on plain sums the car's trace resets (a lost lap) and its raw rank blinks", () => {
    const plain = Array.from({ length: delayed.sessionTick.length }, (_, k) =>
      plainCarProgress(telemetryAt(delayed, k), control.car),
    );
    const rawOrders = Array.from({ length: delayed.sessionTick.length }, (_, k) =>
      calculateRacePositions(telemetryAt(delayed, k)),
    );

    expect(traceResets(delayed, plain)).toBe(true);
    expect(blinks(delayed, rawOrders, control.car)).not.toEqual([]);
  });

  it("through the readings the car is neither frozen nor released, and reads the undelayed sums on every tick", () => {
    expect(throughReadings.frozen.flat()).toEqual([]);
    expect(throughReadings.released.flat()).toEqual([]);

    for (let k = 0; k < delayed.sessionTick.length; k++) {
      expect(throughReadings.readings[k]![control.car]).toBe(plainCarProgress(telemetryAt(original, k), control.car));
    }
  });

  it("through the readings no car blinks and the trace runs on", () => {
    const found = delayed.cars.flatMap((car) => blinks(delayed, throughReadings.orders, car));

    expect(found).toEqual([]);
    expect(
      traceResets(
        delayed,
        throughReadings.readings.map((r) => r[control.car] ?? null),
      ),
    ).toBe(false);
  });
});
