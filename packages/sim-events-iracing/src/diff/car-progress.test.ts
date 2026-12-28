/**
 * Unit tests for the car-progress step (issue #1572), which since #1742
 * appends the live line-progress step's readings rather than reading itself.
 * Every tick here runs the live step first and hands its readings to the trace
 * step, as the translator does, so the correction and confirmation pins below
 * are the live step's rules seen through the traces.
 *
 * Pins:
 *   - the gate: each of its conditions returns null and leaves the traces
 *     alone, and the same tick with that one condition met is read; a tick
 *     with no readings (the live step threw) is refused too
 *   - a valid tick appends the readings it is handed, not the arrays, and
 *     null for no reading or a non-finite one, which leaves that car's trace
 *     alone
 *   - `traceReset` is true exactly on a sample that reset the car's trace
 *   - the traces grow as `appendProgressSample` dictates, and the tick hands
 *     the slice's own array on
 *   - `previousSessionTime` names the tick read directly before, and is null
 *     whenever a tick in between was refused or threw
 *   - the start/finish correction: a lap counter and a lap fraction that
 *     disagree for a tick at the line read as continuous motion, in either
 *     direction, while every other whole-lap or backwards step stays the
 *     discontinuity it is
 *   - the correction reads only against a confirmed last progress, so a first
 *     reading taken on a disagreeing tick is replaced by the next true one and
 *     never carried on (the player's own first crossing at the race start)
 *   - the live memory runs on through a tick the trace gate refused, so a
 *     crossing on the next traced tick is corrected
 *   - the line-progress core (#1682, #1742): the span, the confirmation rule
 *     and its run length, the live policy, a car's memory before its first
 *     crossing, and the plain sum every reader falls back to
 */
import { readLapFraction, SessionState, type TelemetryData, TrkLoc } from "@iracedeck/iracing-sdk";
import { GAP_TRACE_MAX_STEP, GAP_TRACE_MIN_STEP } from "@iracedeck/race-model";
import { describe, expect, it } from "vitest";

import {
  type CarProgressState,
  createCarProgressState,
  createLineProgressState,
  type LineProgressState,
} from "../state.js";
import { runUnitsDirectly } from "../tick-steps.js";
import {
  CAR_PROGRESS_LINE_GUARD_PCT,
  CAR_PROGRESS_LINE_MAX_SPAN_S,
  CAR_PROGRESS_LINE_MAX_TICK_STEP,
  type CarProgressMemory,
  type CarProgressPolicy,
  carProgressThisTick,
  confirmsCarProgress,
  LIVE_CAR_PROGRESS_POLICY,
  plainCarProgress,
  readCarLineProgress,
  readCarProgress,
  stepCarProgress,
  withinCorrectionSpan,
} from "./car-progress.js";
import { stepLiveProgress } from "./line-progress.js";

const PLAYER = 0;
const ORDER: readonly number[] = [1, 2, 3];

/** A racing tick: three cars at the given progress (laps), the player first. */
function tick(sessionTime: number, progressByCar: number[], overrides: Partial<TelemetryData> = {}): TelemetryData {
  return {
    SessionTime: sessionTime,
    LapCompleted: Math.floor(progressByCar[PLAYER]!),
    SessionState: SessionState.Racing,
    CarIdxLapCompleted: progressByCar.map((p) => Math.floor(p)),
    CarIdxLapDistPct: progressByCar.map((p) => p - Math.floor(p)),
    ...overrides,
  } as unknown as TelemetryData;
}

/** A progress as the step reads it off {@link tick}: the lap count plus the lap fraction, not the literal. */
const at = (progress: number): number => Math.floor(progress) + (progress - Math.floor(progress));

/** What the gate reads besides the telemetry. */
type GateArgs = { isRaceSession: boolean; playerCarIdx: number; frozenPositions: readonly number[] | null };

const OPEN: GateArgs = { isRaceSession: true, playerCarIdx: PLAYER, frozenPositions: ORDER };

/**
 * Each trace slice's live line-progress memory (the `liveProgress` slice),
 * created on first use: the translator keeps the two slices side by side, and
 * a test that holds the trace slice reads its live memory through it.
 */
const liveSlices = new WeakMap<CarProgressState, LineProgressState>();

function liveOf(slice: CarProgressState): LineProgressState {
  let live = liveSlices.get(slice);

  if (live === undefined) {
    live = createLineProgressState();
    liveSlices.set(slice, live);
  }

  return live;
}

/**
 * One live tick as the translator runs it (#1742): the live line-progress step
 * reads every car against its memory, whatever the trace gate says, then the
 * trace step appends its readings under the gate. `policy` is the live step's,
 * for the tests that pin one of its choices.
 */
function step(
  slice: CarProgressState,
  telemetry: TelemetryData,
  args: Partial<GateArgs> & { policy?: CarProgressPolicy } = {},
) {
  const { isRaceSession, playerCarIdx, frozenPositions, policy } = { ...OPEN, ...args };
  const readings = stepLiveProgress(liveOf(slice), telemetry, runUnitsDirectly, policy ?? LIVE_CAR_PROGRESS_POLICY);

  return stepCarProgress(slice, telemetry, isRaceSession, playerCarIdx, frozenPositions, readings);
}

/** The live memory's confirmed progress for a car, `undefined` = none: what its next reading is corrected against. */
function confirmedProgress(slice: CarProgressState, carIdx: number): number | undefined {
  const live = liveOf(slice);

  return live.lastProgressConfirmed[carIdx] === true ? live.lastProgress[carIdx] : undefined;
}

describe("stepCarProgress — the gate", () => {
  const base = (): TelemetryData => tick(100, [2.5, 2.6, 2.4]);
  const without = (key: keyof TelemetryData): TelemetryData => {
    const telemetry = { ...base() } as Record<string, unknown>;

    delete telemetry[key];

    return telemetry as unknown as TelemetryData;
  };

  /** Each condition of the gate as the one thing wrong with an otherwise readable tick. */
  const closed: [string, () => TelemetryData, Partial<GateArgs>][] = [
    ["the session is not a race", base, { isRaceSession: false }],
    ["`CarIdxLapCompleted` is missing", () => without("CarIdxLapCompleted"), {}],
    ["`CarIdxLapDistPct` is missing", () => without("CarIdxLapDistPct"), {}],
    ["`SessionTime` is missing", () => without("SessionTime"), {}],
    ["`SessionTime` is NaN", () => ({ ...base(), SessionTime: Number.NaN }), {}],
    ["`SessionTime` is infinite", () => ({ ...base(), SessionTime: Number.POSITIVE_INFINITY }), {}],
    ["there is no player car index", base, { playerCarIdx: -1 }],
    ["there is no canonical order", base, { frozenPositions: null }],
    ["the green has not flown (parade laps)", () => ({ ...base(), SessionState: SessionState.ParadeLaps }), {}],
    ["the player is not racing (`LapCompleted` below 0)", () => ({ ...base(), LapCompleted: -1 }), {}],
  ];

  it.each(closed)(
    "returns null and records nothing when %s; the same tick with it met is read",
    (_name, make, args) => {
      const slice = createCarProgressState();

      expect(step(slice, make(), args)).toBeNull();
      expect(slice.traces).toEqual([]);

      // The passing twin: the tick with nothing wrong.
      const read = step(slice, base());

      expect(read).not.toBeNull();
      expect(read!.progress).toEqual([at(2.5), at(2.6), at(2.4)]);
      expect(slice.traces.map((trace) => trace?.length)).toEqual([1, 1, 1]);
    },
  );

  it("reads a tick whose `LapCompleted` is missing or zero: only a negative count is 'not racing'", () => {
    expect(step(createCarProgressState(), without("LapCompleted"))).not.toBeNull();
    expect(step(createCarProgressState(), { ...base(), LapCompleted: 0 })).not.toBeNull();
  });

  it("keeps the traces it has when the gate closes", () => {
    const slice = createCarProgressState();

    step(slice, tick(100, [2.5, 2.6, 2.4]));
    step(slice, tick(101, [2.51, 2.61, 2.41]));

    const before = structuredClone(slice.traces);

    expect(step(slice, tick(102, [2.52, 2.62, 2.42]), { isRaceSession: false })).toBeNull();
    expect(slice.traces).toEqual(before);
  });
});

describe("stepCarProgress — a read tick", () => {
  it("reports the session time and every car's progress, and records each in its trace", () => {
    const slice = createCarProgressState();
    const read = step(slice, tick(100, [2.5, 3.25, 1.75]));

    expect(read).toEqual({
      sessionTime: 100,
      previousSessionTime: null,
      progress: [2.5, 3.25, 1.75],
      traceReset: [false, false, false],
      traces: [[{ progress: 2.5, time: 100 }], [{ progress: 3.25, time: 100 }], [{ progress: 1.75, time: 100 }]],
    });
  });

  it("hands on the slice's own traces, as they stand after the tick's samples", () => {
    const slice = createCarProgressState();
    const read = step(slice, tick(100, [2.5, 2.6, 2.4]));

    expect(read!.traces).toBe(slice.traces);
  });

  it.each([
    ["a negative lap count (a car out of the world)", { CarIdxLapCompleted: [2, -1, 2] }],
    ["a negative lap distance", { CarIdxLapDistPct: [0.51, -1, 0.41] }],
    ["a NaN lap count", { CarIdxLapCompleted: [2, Number.NaN, 2] }],
    ["a NaN lap distance", { CarIdxLapDistPct: [0.51, Number.NaN, 0.41] }],
    ["an infinite lap distance", { CarIdxLapDistPct: [0.51, Number.POSITIVE_INFINITY, 0.41] }],
    ["a hole in the lap distances", { CarIdxLapDistPct: [0.51, undefined, 0.41] as unknown as number[] }],
  ])("reports null for %s and leaves that car's trace alone", (_name, overrides) => {
    const slice = createCarProgressState();

    step(slice, tick(100, [2.5, 2.6, 2.4]));

    const read = step(slice, tick(101, [2.51, 2.61, 2.41], overrides as Partial<TelemetryData>));

    expect(read!.progress).toEqual([expect.closeTo(2.51, 10), null, expect.closeTo(2.41, 10)]);
    expect(read!.traceReset).toEqual([false, false, false]);
    expect(slice.traces[1]).toEqual([{ progress: at(2.6), time: 100 }]);
    expect(slice.traces[0]).toHaveLength(2);
    expect(slice.traces[2]).toHaveLength(2);
  });

  it("starts no trace for a car that has never had a valid reading", () => {
    const slice = createCarProgressState();
    const read = step(slice, tick(100, [2.5, 2.6, 2.4], { CarIdxLapCompleted: [2, -1, 2] }));

    expect(read!.progress).toEqual([at(2.5), null, at(2.4)]);
    expect(slice.traces[1]).toBeUndefined();
  });

  it("appends the readings it is handed, not the arrays: the live step's reading is the one traced (#1742)", () => {
    const slice = createCarProgressState();
    // The arrays sum to 2.6 for car 1; the live step read it at 1.6, as on a
    // tick its counter leads its fraction across the line.
    const read = stepCarProgress(slice, tick(100, [2.5, 2.6, 2.4]), true, PLAYER, ORDER, [2.5, 1.6, 2.4]);

    expect(read!.progress).toEqual([2.5, 1.6, 2.4]);
    expect(slice.traces[1]).toEqual([{ progress: 1.6, time: 100 }]);
  });

  it("sizes the tick to the readings, and traces nothing for a null or non-finite one", () => {
    const slice = createCarProgressState();
    const read = stepCarProgress(slice, tick(100, [2.5, 2.6, 2.4]), true, PLAYER, ORDER, [2.5, null, Number.NaN, 2.7]);

    expect(read!.progress).toEqual([2.5, null, null, 2.7]);
    expect(read!.traceReset).toEqual([false, false, false, false]);
    expect(slice.traces[1]).toBeUndefined();
    expect(slice.traces[2]).toBeUndefined();
    expect(slice.traces[3]).toEqual([{ progress: 2.7, time: 100 }]);
  });

  it("refuses a tick with no readings (the live step threw), and traces nothing", () => {
    const slice = createCarProgressState();

    expect(stepCarProgress(slice, tick(100, [2.5, 2.6, 2.4]), true, PLAYER, ORDER, null)).toBeNull();
    expect(slice.traces).toEqual([]);
  });

  it("reads as many cars as the shorter of the two arrays holds", () => {
    const slice = createCarProgressState();
    const read = step(slice, tick(100, [2.5, 2.6, 2.4], { CarIdxLapDistPct: [0.5, 0.6] }));

    expect(read!.progress).toEqual([at(2.5), at(2.6)]);
    expect(read!.traceReset).toEqual([false, false]);
    expect(slice.traces).toHaveLength(2);
  });
});

describe("stepCarProgress — traceReset and the traces", () => {
  /** Car 1 driven from 2.6 by `stepLaps` on the second tick; the player and car 2 advance normally. */
  function second(stepLaps: number) {
    const slice = createCarProgressState();

    step(slice, tick(100, [2.5, 2.6, 2.4]));

    const read = step(slice, tick(101, [2.51, 2.6 + stepLaps, 2.41]));

    return { slice, read: read! };
  }

  it("is false for an appended sample, which grows the trace", () => {
    const { slice, read } = second(0.01);

    expect(read.traceReset).toEqual([false, false, false]);
    expect(slice.traces[1]).toEqual([
      { progress: at(2.6), time: 100 },
      { progress: at(2.6 + 0.01), time: 101 },
    ]);
  });

  it("is false for a skipped sample (under the minimum step), which leaves the trace as it was", () => {
    const { slice, read } = second(GAP_TRACE_MIN_STEP / 2);

    expect(read.progress[1]).toBeCloseTo(2.6 + GAP_TRACE_MIN_STEP / 2, 10);
    expect(read.traceReset).toEqual([false, false, false]);
    expect(slice.traces[1]).toEqual([{ progress: at(2.6), time: 100 }]);
  });

  it("is true for a backwards step, which restarts the trace on this reading", () => {
    const { slice, read } = second(-0.3);

    expect(read.traceReset).toEqual([false, true, false]);
    expect(slice.traces[1]).toEqual([{ progress: at(2.6 - 0.3), time: 101 }]);
    // The other cars' traces are untouched by it.
    expect(slice.traces[0]).toHaveLength(2);
    expect(slice.traces[2]).toHaveLength(2);
  });

  it("is true for a forward step past GAP_TRACE_MAX_STEP, which restarts the trace on this reading", () => {
    const { slice, read } = second(GAP_TRACE_MAX_STEP + 0.01);

    expect(read.traceReset).toEqual([false, true, false]);
    expect(slice.traces[1]).toEqual([{ progress: at(2.6 + (GAP_TRACE_MAX_STEP + 0.01)), time: 101 }]);
  });

  it("is false for a forward step just inside GAP_TRACE_MAX_STEP", () => {
    const { slice, read } = second(GAP_TRACE_MAX_STEP - 0.001);

    expect(read.traceReset).toEqual([false, false, false]);
    expect(slice.traces[1]).toHaveLength(2);
  });

  it("is false again on the tick after a reset", () => {
    const { slice, read } = second(-0.3);

    expect(read.traceReset[1]).toBe(true);

    const next = step(slice, tick(102, [2.52, 2.31, 2.42]));

    expect(next!.traceReset).toEqual([false, false, false]);
    expect(slice.traces[1]).toHaveLength(2);
  });

  it("is false for a car's first reading after ticks without one", () => {
    const slice = createCarProgressState();

    step(slice, tick(100, [2.5, 2.6, 2.4], { CarIdxLapCompleted: [2, -1, 2] }));

    const read = step(slice, tick(101, [2.51, 2.61, 2.41]));

    expect(read!.traceReset).toEqual([false, false, false]);
    expect(slice.traces[1]).toEqual([{ progress: at(2.61), time: 101 }]);
  });
});

describe("stepCarProgress — previousSessionTime", () => {
  it("is null on the first tick", () => {
    expect(step(createCarProgressState(), tick(100, [2.5, 2.6, 2.4]))!.previousSessionTime).toBeNull();
  });

  it("is the first tick's session time on the second of two consecutive read ticks", () => {
    const slice = createCarProgressState();
    const first = step(slice, tick(100, [2.5, 2.6, 2.4]));
    const second = step(slice, tick(100.25, [2.51, 2.61, 2.41]));
    const third = step(slice, tick(100.5, [2.52, 2.62, 2.42]));

    expect(second!.previousSessionTime).toBe(first!.sessionTime);
    expect(third!.previousSessionTime).toBe(second!.sessionTime);
  });

  it("is null on the tick after one the gate refused, and links again from there", () => {
    const slice = createCarProgressState();

    step(slice, tick(100, [2.5, 2.6, 2.4]));
    expect(step(slice, tick(101, [2.51, 2.61, 2.41]), { isRaceSession: false })).toBeNull();
    expect(slice.lastTracedSessionTime).toBeNull();

    const back = step(slice, tick(102, [2.52, 2.62, 2.42]));

    expect(back!.previousSessionTime).toBeNull();
    expect(step(slice, tick(103, [2.53, 2.63, 2.43]))!.previousSessionTime).toBe(102);
  });

  it("is null on the tick after one the step threw on part-way through its cars", () => {
    const slice = createCarProgressState();

    step(slice, tick(100, [2.5, 2.6, 2.4]));

    // Readings whose second entry throws when read: the first car is already appended.
    const readings = [2.51, 2.61, 2.41];

    Object.defineProperty(readings, 1, {
      get: () => {
        throw new Error("reading broke");
      },
    });

    expect(() => stepCarProgress(slice, tick(101, [2.51, 2.61, 2.41]), true, PLAYER, ORDER, readings)).toThrow(
      "reading broke",
    );
    expect(slice.traces[0]).toHaveLength(2);
    expect(slice.lastTracedSessionTime).toBeNull();

    const next = step(slice, tick(102, [2.52, 2.62, 2.42]));

    expect(next!.previousSessionTime).toBeNull();
    expect(next!.sessionTime).toBe(102);
  });

  it("is null on the tick after one with no readings (the live step threw), and links again from there", () => {
    const slice = createCarProgressState();

    step(slice, tick(100, [2.5, 2.6, 2.4]));
    expect(stepCarProgress(slice, tick(100.25, [2.51, 2.61, 2.41]), true, PLAYER, ORDER, null)).toBeNull();
    expect(slice.lastTracedSessionTime).toBeNull();

    expect(step(slice, tick(100.5, [2.52, 2.62, 2.42]))!.previousSessionTime).toBeNull();
    expect(step(slice, tick(100.75, [2.53, 2.63, 2.43]))!.previousSessionTime).toBe(100.5);
  });
});

describe("readCarProgress — the start/finish correction", () => {
  it("is the plain sum with no last progress, and within half a lap of it", () => {
    expect(readCarProgress(undefined, 7, 0.99995)).toBe(7.99995);
    expect(readCarProgress(6.4, 6, 0.41)).toBe(6.41);
    // An ordinary crossing: both arrays moved on the same tick.
    expect(readCarProgress(6.9999, 7, 0.0001)).toBe(7.0001);
  });

  it("reads through a counter that steps a tick before the fraction wraps (6.9999 → 8.0 → 7.0001)", () => {
    const desync = readCarProgress(6.9999, 7, 0.99995);

    expect(desync).toBeCloseTo(6.99995, 10);
    expect(readCarProgress(desync, 7, 0.0001)).toBe(7.0001);
  });

  it("reads through a fraction that wraps a tick before the counter steps (6.9999 → 6.0001 → 7.0002)", () => {
    const desync = readCarProgress(6.9999, 6, 0.0001);

    expect(desync).toBeCloseTo(7.0001, 10);
    expect(readCarProgress(desync, 7, 0.0002)).toBe(7.0002);
  });

  it("leaves a backwards tow far from the line as it reads", () => {
    expect(readCarProgress(6.9, 6, 0.2)).toBe(6.2);
    expect(readCarProgress(6.6, 5, 0.3)).toBe(5.3);
  });

  it("leaves a whole-lap step outside the guard band as it reads, in either direction", () => {
    expect(readCarProgress(6.5, 7, 0.5)).toBe(7.5);
    expect(readCarProgress(6.5, 5, 0.5)).toBe(5.5);
    // Just outside the band on each side of the line.
    expect(readCarProgress(6.07, 7, 0.07)).toBe(7.07);
    expect(readCarProgress(6.93, 5, 0.93)).toBe(5.93);
  });

  it("corrects a whole-lap step at the edge of the guard band", () => {
    expect(readCarProgress(6.05, 7, CAR_PROGRESS_LINE_GUARD_PCT)).toBeCloseTo(6.05, 10);
    expect(readCarProgress(6.95, 5, 1 - CAR_PROGRESS_LINE_GUARD_PCT)).toBeCloseTo(6.95, 10);
  });

  it("leaves a one-tick hop across the line as it reads: a tick's travel bounds the correction, not a sample's", () => {
    // The counter did not move and the fraction jumped the line: 0.04 lap in
    // a tick, which the trace's own 0.05 bound between samples would pass.
    expect(readCarProgress(5.98, 5, 0.02)).toBe(5.02);
    expect(readCarProgress(6.02, 6, 0.98)).toBe(6.98);
    // The same with the counter a lap the other way.
    expect(readCarProgress(5.98, 6, 0.98 + 0.015)).toBe(6 + (0.98 + 0.015));
  });

  it("corrects up to a tick's travel and no further", () => {
    expect(CAR_PROGRESS_LINE_MAX_TICK_STEP).toBe(0.01);
    // 0.009 lap on from 6.995: corrected. 0.011 lap on: not.
    expect(readCarProgress(6.995, 6, 0.004)).toBeCloseTo(7.004, 10);
    expect(readCarProgress(6.995, 6, 0.006)).toBe(6.006);
  });

  it("leaves a step near the line as it reads when the car could not have driven there", () => {
    // Towed from 80% of the lap to a stall just past the line, a lap down.
    expect(readCarProgress(6.8, 5, 0.01)).toBe(5.01);
    // A counter rewound by several laps at the line: the nearest lap is still more than a sample's step away.
    expect(readCarProgress(6.9, 2, 0.99)).toBe(2.99);
  });

  it("corrects only a one-lap disagreement: a counter rewound several laps across the line stays a rewind", () => {
    // Within a tick's travel of 6.999, but the counter says 3: four laps off, not one.
    expect(readCarProgress(6.999, 3, 0.001)).toBe(3.001);
    expect(readCarProgress(6.999, 10, 0.001)).toBe(10.001);
    // The positive control: the same reading one lap off is the line disagreement, corrected.
    expect(readCarProgress(6.999, 6, 0.001)).toBeCloseTo(7.001, 10);
  });
});

/** A tick from each car's raw `[CarIdxLapCompleted, CarIdxLapDistPct]`, the player first. */
function raw(sessionTime: number, cars: [number, number][], overrides: Partial<TelemetryData> = {}): TelemetryData {
  return {
    SessionTime: sessionTime,
    LapCompleted: cars[PLAYER]![0],
    SessionState: SessionState.Racing,
    CarIdxLapCompleted: cars.map(([laps]) => laps),
    CarIdxLapDistPct: cars.map(([, pct]) => pct),
    ...overrides,
  } as unknown as TelemetryData;
}

describe("the live step and the trace step — a counter and a fraction that disagree at the line", () => {
  /**
   * Clean ticks that leave car 1 at `6 + first` (t = 100) then `6 + second`
   * (t = 100.1), its last progress confirmed, so the next tick's reading is
   * corrected against it. Two earlier ticks (t = 99.8, 99.9) read the car
   * clear of the line guard band first: a run that began inside the band
   * would never confirm.
   */
  function confirmed(first: number, second: number): CarProgressState {
    const slice = createCarProgressState();
    const clear = Math.min(first - 0.005, 0.949);

    step(
      slice,
      raw(99.8, [
        [6, 0.498],
        [6, clear - 0.005],
      ]),
    );
    step(
      slice,
      raw(99.9, [
        [6, 0.499],
        [6, clear],
      ]),
    );
    expect(confirmedProgress(slice, 1)).toBe(6 + clear);

    step(
      slice,
      raw(100, [
        [6, 0.5],
        [6, first],
      ]),
    );
    step(
      slice,
      raw(100.1, [
        [6, 0.501],
        [6, second],
      ]),
    );

    expect(confirmedProgress(slice, 1)).toBe(6 + second);

    return slice;
  }

  it("takes a reading as it stands after a long gap since the last read, so a whole lap is not hidden", () => {
    // Confirmed at 6.975 / 6.98 by t = 100.1; 90 s later the car is near the
    // line again a lap on, at 7.985. Against the stale progress the
    // correction would read 6.985, a 0.005 step inside the per-tick bound,
    // hiding the lap: only the time bound catches it.
    const slice = confirmed(0.975, 0.98);
    const later = step(
      slice,
      raw(190.1, [
        [6, 0.6],
        [7, 0.985],
      ]),
    );

    expect(later!.progress[1]).toBeCloseTo(7.985, 10);
    expect(later!.traceReset[1]).toBe(true);
  });

  it("takes the first reading after a long gap as a first reading: it confirms nothing, so the next one is not corrected against it", () => {
    // Confirmed at 6.999 just before the line; a lap-long gap later the car
    // is just past the line again, but the counter lags the fraction for a
    // tick, so 8.001 reads as 7.001, two thousandths on from 6.999. Taken as
    // continuing a confirmed reading it would be confirmed, and the synced
    // 8.002 next would be corrected down to 7.002.
    const slice = confirmed(0.994, 0.999);
    const lagging = step(
      slice,
      raw(190.1, [
        [6, 0.6],
        [7, 0.001],
      ]),
    );

    expect(lagging!.progress[1]).toBeCloseTo(7.001, 10);
    expect(confirmedProgress(slice, 1)).toBeUndefined();

    const synced = step(
      slice,
      raw(190.1 + 1 / 60, [
        [6, 0.601],
        [8, 0.002],
      ]),
    );

    expect(synced!.progress[1]).toBeCloseTo(8.002, 10);
  });

  it("withinCorrectionSpan: a read up to the span ago, not longer, not none, not in the future", () => {
    expect(withinCorrectionSpan(100, 100)).toBe(true);
    expect(withinCorrectionSpan(100, 100 + CAR_PROGRESS_LINE_MAX_SPAN_S)).toBe(true);
    expect(withinCorrectionSpan(100, 100 + CAR_PROGRESS_LINE_MAX_SPAN_S + 0.01)).toBe(false);
    expect(withinCorrectionSpan(null, 100)).toBe(false);
    expect(withinCorrectionSpan(100, 99.9)).toBe(false);
  });

  it("still corrects the same reading on the very next tick (the positive control)", () => {
    const slice = confirmed(0.975, 0.98);
    const next = step(
      slice,
      raw(100.1 + CAR_PROGRESS_LINE_MAX_SPAN_S, [
        [6, 0.502],
        [7, 0.985],
      ]),
    );

    expect(next!.progress[1]).toBeCloseTo(6.985, 10);
    expect(next!.traceReset[1]).toBe(false);
  });

  it.each([
    ["the counter leads the fraction", [7, 0.9999] as [number, number], 6.9999],
    ["the fraction leads the counter", [6, 0.0001] as [number, number], 7.0001],
  ])("reads continuous motion when %s for a tick, and resets no trace", (_name, desync, expected) => {
    const slice = confirmed(0.9939, 0.9989);
    const at = step(slice, raw(100.2, [[6, 0.502], desync]));

    expect(at!.progress[1]).toBeCloseTo(expected, 10);
    expect(at!.traceReset).toEqual([false, false]);

    const after = step(
      slice,
      raw(100.3, [
        [6, 0.503],
        [7, 0.0021],
      ]),
    );

    expect(after!.progress[1]).toBe(7.0021);
    expect(after!.traceReset).toEqual([false, false]);
    // One unbroken trace through the crossing, ascending.
    expect(slice.traces[1]!.map((sample) => sample.time)).toEqual([99.8, 99.9, 100, 100.1, 100.3]);
    expect(slice.traces[1]!.map((sample) => sample.progress)).toEqual([6.944, 6.949, 6.9939, 6.9989, 7.0021]);
  });

  it("records the corrected reading in the trace when it is a sample's step on", () => {
    const slice = confirmed(0.989, 0.994);
    // The counter has moved, the fraction has not wrapped: 7.998 as it reads.
    const at = step(
      slice,
      raw(100.2, [
        [6, 0.502],
        [7, 0.998],
      ]),
    );

    expect(at!.progress[1]).toBeCloseTo(6.998, 10);
    expect(at!.traceReset[1]).toBe(false);
    expect(slice.traces[1]!.slice(2)).toEqual([
      { progress: 6.989, time: 100 },
      { progress: 6.994, time: 100.1 },
      { progress: expect.closeTo(6.998, 10), time: 100.2 },
    ]);
  });

  it("still resets the trace on a backwards tow far from the line", () => {
    const slice = confirmed(0.895, 0.9);
    const towed = step(
      slice,
      raw(100.2, [
        [6, 0.502],
        [6, 0.2],
      ]),
    );

    expect(towed!.progress[1]).toBe(6.2);
    expect(towed!.traceReset).toEqual([false, true]);
    expect(slice.traces[1]).toEqual([{ progress: 6.2, time: 100.2 }]);
  });

  it.each([
    ["forwards", [7, 0.5] as [number, number], 7.5],
    ["backwards", [5, 0.5] as [number, number], 5.5],
  ])("still resets the trace on a whole-lap step %s outside the guard band", (_name, stepped, expected) => {
    const slice = confirmed(0.494, 0.499);
    const read = step(slice, raw(100.2, [[6, 0.502], stepped]));

    expect(read!.progress[1]).toBe(expected);
    expect(read!.traceReset).toEqual([false, true]);
  });

  it("corrects nothing across a tick the car had no valid reading on", () => {
    const slice = confirmed(0.9979, 0.9999);

    step(
      slice,
      raw(100.2, [
        [6, 0.502],
        [-1, -1],
      ]),
    );
    expect(liveOf(slice).lastProgress[1]).toBeUndefined();
    expect(liveOf(slice).lastProgressConfirmed[1]).toBe(false);
    expect(confirmedProgress(slice, 1)).toBeUndefined();

    // With the last progress gone, the reading the correction would have taken to 6.99995 is read as it stands.
    const read = step(
      slice,
      raw(100.3, [
        [6, 0.503],
        [7, 0.99995],
      ]),
    );

    expect(read!.progress[1]).toBe(7.99995);
    expect(read!.traceReset[1]).toBe(true);
  });

  it("corrects across a tick the gate refused: the live memory runs on through it (#1742)", () => {
    const slice = confirmed(0.9979, 0.9999);

    expect(liveOf(slice).lastProgress).toEqual([6.501, 6.9999]);
    expect(liveOf(slice).lastProgressConfirmed).toEqual([true, true]);

    expect(
      step(
        slice,
        raw(100.2, [
          [6, 0.502],
          [6, 0.99993],
        ]),
        { isRaceSession: false },
      ),
    ).toBeNull();
    // The live step read the refused tick: the memory went on, still confirmed.
    expect(liveOf(slice).lastProgress).toEqual([6.502, 6.99993]);
    expect(liveOf(slice).lastProgressConfirmed).toEqual([true, true]);

    // The counter leads the fraction on the next traced tick: corrected.
    const read = step(
      slice,
      raw(100.3, [
        [6, 0.503],
        [7, 0.99996],
      ]),
    );

    expect(read!.progress[1]).toBeCloseTo(6.99996, 10);
    expect(read!.traceReset[1]).toBe(false);
  });

  it("positive control: with the live memory dropped at the refused tick, as the trace step's own was before #1742, the crossing stays a lap off", () => {
    const slice = confirmed(0.9979, 0.9999);

    step(
      slice,
      raw(100.2, [
        [6, 0.502],
        [6, 0.99993],
      ]),
      { isRaceSession: false },
    );
    Object.assign(liveOf(slice), createLineProgressState());

    const read = step(
      slice,
      raw(100.3, [
        [6, 0.503],
        [7, 0.99996],
      ]),
    );

    expect(read!.progress[1]).toBe(7.99996);
    expect(read!.traceReset[1]).toBe(true);
  });

  it("drops the last progress of a car the arrays no longer reach", () => {
    const slice = confirmed(0.9979, 0.9999);

    step(slice, raw(100.2, [[6, 0.502]]));

    expect(liveOf(slice).lastProgress).toEqual([6.502]);
    expect(liveOf(slice).lastProgressConfirmed).toEqual([true]);
    expect(confirmedProgress(slice, 1)).toBeUndefined();
  });

  it("still resets the trace on a one-tick hop across the line with the counter unchanged", () => {
    const slice = confirmed(0.975, 0.98);
    const hopped = step(
      slice,
      raw(100.2, [
        [6, 0.502],
        [6, 0.02],
      ]),
    );

    // Not 7.02: the car did not drive 0.04 lap in a tick.
    expect(hopped!.progress[1]).toBe(6.02);
    expect(hopped!.traceReset).toEqual([false, true]);
    expect(slice.traces[1]).toEqual([{ progress: 6.02, time: 100.2 }]);
    expect(confirmedProgress(slice, 1)).toBeUndefined();
  });

  it("keeps each car's last progress as the corrected reading, still confirmed", () => {
    const slice = confirmed(0.9979, 0.9999);

    step(
      slice,
      raw(100.2, [
        [6, 0.502],
        [7, 0.99995],
      ]),
    );

    expect(liveOf(slice).lastProgress[0]).toBe(6.502);
    expect(liveOf(slice).lastProgress[1]).toBeCloseTo(6.99995, 10);
    expect(confirmedProgress(slice, 1)).toBeCloseTo(6.99995, 10);
  });
});

describe("the live step and the trace step — a last progress is corrected against only once it is confirmed", () => {
  it("confirms a reading when it continues the one before it, not on the first", () => {
    const slice = createCarProgressState();

    step(
      slice,
      raw(100, [
        [6, 0.5],
        [6, 0.4],
      ]),
    );
    expect(liveOf(slice).lastProgress).toEqual([6.5, 6.4]);
    expect(liveOf(slice).lastProgressConfirmed).toEqual([false, false]);
    expect(confirmedProgress(slice, 0)).toBeUndefined();

    step(
      slice,
      raw(100.1, [
        [6, 0.501],
        [6, 0.401],
      ]),
    );
    expect(liveOf(slice).lastProgressConfirmed).toEqual([true, true]);
    expect(confirmedProgress(slice, 0)).toBe(6.501);
    expect(confirmedProgress(slice, 1)).toBe(6.401);
  });

  it("confirms a run of readings that began inside the line guard band at its third continuing reading", () => {
    const slice = createCarProgressState();

    step(
      slice,
      raw(100, [
        [6, 0.5],
        [6, 0.02],
      ]),
    );
    step(
      slice,
      raw(100.1, [
        [6, 0.501],
        [6, 0.03],
      ]),
    );
    // Two readings that agree, both inside the band: they could both be a lap off.
    expect(liveOf(slice).lastProgress[1]).toBe(6.03);
    expect(confirmedProgress(slice, 1)).toBeUndefined();

    step(
      slice,
      raw(100.2, [
        [6, 0.502],
        [6, 0.035],
      ]),
    );
    expect(confirmedProgress(slice, 1)).toBeUndefined();

    // The third continuing reading, still inside the band: a run of three cannot all be a lap off.
    step(
      slice,
      raw(100.3, [
        [6, 0.503],
        [6, 0.04],
      ]),
    );
    expect(confirmedProgress(slice, 1)).toBe(6 + 0.04);
  });

  it("under a policy with no run (confirmRun 0), does not confirm such a run until one is clear of the band", () => {
    const slice = createCarProgressState();
    const policy: CarProgressPolicy = { ...LIVE_CAR_PROGRESS_POLICY, confirmRun: 0 };

    for (const [time, pct] of [
      [100, 0.02],
      [100.1, 0.03],
      [100.2, 0.035],
      [100.3, 0.04],
      [100.4, 0.045],
    ] as const) {
      step(
        slice,
        raw(time, [
          [6, 0.5],
          [6, pct],
        ]),
        { policy },
      );
      expect(confirmedProgress(slice, 1)).toBeUndefined();
    }

    step(
      slice,
      raw(100.5, [
        [6, 0.5],
        [6, 0.06],
      ]),
      { policy },
    );
    expect(confirmedProgress(slice, 1)).toBe(6 + 0.06);
  });

  it("keeps a confirmed progress confirmed through the guard band", () => {
    const slice = createCarProgressState();

    step(
      slice,
      raw(100, [
        [6, 0.5],
        [6, 0.93],
      ]),
    );
    step(
      slice,
      raw(100.1, [
        [6, 0.501],
        [6, 0.94],
      ]),
    );
    expect(confirmedProgress(slice, 1)).toBe(6 + 0.94);

    step(
      slice,
      raw(100.2, [
        [6, 0.502],
        [6, 0.96],
      ]),
    );
    step(
      slice,
      raw(100.3, [
        [6, 0.503],
        [6, 0.99],
      ]),
    );
    expect(confirmedProgress(slice, 1)).toBe(6 + 0.99);
  });

  it("does not carry on a first reading when the counter leads the fraction for two ticks", () => {
    const slice = createCarProgressState();

    // Car 1 is first read while its counter has stepped and its fraction has
    // not wrapped, and is still so on the next tick: truly at 6.9998 and
    // 6.9999, it reads 7.9998 and 7.9999. The two agree with each other.
    step(
      slice,
      raw(100, [
        [6, 0.5],
        [7, 0.9998],
      ]),
    );

    const second = step(
      slice,
      raw(100.1, [
        [6, 0.501],
        [7, 0.9999],
      ]),
    );

    expect(second!.progress[1]).toBe(7.9999);
    expect(confirmedProgress(slice, 1)).toBeUndefined();

    // The fraction wraps: the true reading, taken as it stands and not a lap high.
    const next = step(
      slice,
      raw(100.2, [
        [6, 0.502],
        [7, 0.0001],
      ]),
    );

    expect(next!.progress[1]).toBe(7.0001);
    expect(next!.traceReset).toEqual([false, true]);

    const readings: (number | null | undefined)[] = [];
    const resets: (boolean | undefined)[] = [];

    for (let k = 1; k <= 30; k++) {
      const read = step(
        slice,
        raw(100.2 + k * 0.1, [
          [6, 0.502 + k * 0.001],
          [7, 0.0001 + k * 0.004],
        ]),
      );

      readings.push(read!.progress[1]);
      resets.push(read!.traceReset[1]);
    }

    expect(readings).toEqual(Array.from({ length: 30 }, (_, i) => 7 + (0.0001 + (i + 1) * 0.004)));
    expect(resets).toEqual(new Array(30).fill(false));
    // Clear of the band by now, and confirmed at the true lap.
    expect(confirmedProgress(slice, 1)).toBe(7 + (0.0001 + 30 * 0.004));
  });

  it("has no confirmed progress for a car it has never read", () => {
    const slice = createCarProgressState();

    expect(confirmedProgress(slice, 3)).toBeUndefined();
    expect(confirmedProgress(slice, -1)).toBeUndefined();
  });

  it("unconfirms a reading that did not continue the one before it, until the next one does", () => {
    const slice = createCarProgressState();

    step(
      slice,
      raw(100, [
        [6, 0.5],
        [6, 0.895],
      ]),
    );
    step(
      slice,
      raw(100.1, [
        [6, 0.501],
        [6, 0.9],
      ]),
    );
    expect(confirmedProgress(slice, 1)).toBe(6.9);

    // Towed back most of a lap: a new start, not a continuation.
    step(
      slice,
      raw(100.2, [
        [6, 0.502],
        [6, 0.2],
      ]),
    );
    expect(liveOf(slice).lastProgress[1]).toBe(6.2);
    expect(confirmedProgress(slice, 1)).toBeUndefined();

    step(
      slice,
      raw(100.3, [
        [6, 0.503],
        [6, 0.201],
      ]),
    );
    expect(confirmedProgress(slice, 1)).toBe(6.201);
  });

  it("does not carry on a first reading taken while the counter led the fraction", () => {
    const slice = createCarProgressState();
    // Car 1 is first read on the very tick its counter has stepped and its
    // fraction has not wrapped: truly at 6.9999, it reads 7.9999.
    const seed = step(
      slice,
      raw(100, [
        [6, 0.5],
        [7, 0.9999],
      ]),
    );

    expect(seed!.progress[1]).toBe(7.9999);

    // The next reading is true, and is taken as it stands: one reset, because
    // the seed was a lap off, and no lap added to this or any later reading.
    const next = step(
      slice,
      raw(100.1, [
        [6, 0.501],
        [7, 0.0001],
      ]),
    );

    expect(next!.progress[1]).toBe(7.0001);
    expect(next!.traceReset).toEqual([false, true]);

    const readings: (number | null | undefined)[] = [];
    const resets: (boolean | undefined)[] = [];

    for (let k = 1; k <= 30; k++) {
      const read = step(
        slice,
        raw(100.1 + k * 0.1, [
          [6, 0.501 + k * 0.001],
          [7, 0.0001 + k * 0.004],
        ]),
      );

      readings.push(read!.progress[1]);
      resets.push(read!.traceReset[1]);
    }

    expect(readings).toEqual(Array.from({ length: 30 }, (_, i) => 7 + (0.0001 + (i + 1) * 0.004)));
    expect(resets).toEqual(new Array(30).fill(false));
    expect(slice.traces[1]![0]).toEqual({ progress: 7.0001, time: 100.1 });
  });

  it("does not carry on a first reading taken while the fraction led the counter", () => {
    const slice = createCarProgressState();
    // First read on the tick its fraction has wrapped and its counter has not
    // stepped: truly at 7.0001, it reads 6.0001.
    const seed = step(
      slice,
      raw(100, [
        [6, 0.5],
        [6, 0.0001],
      ]),
    );

    expect(seed!.progress[1]).toBe(6.0001);

    const next = step(
      slice,
      raw(100.1, [
        [6, 0.501],
        [7, 0.0002],
      ]),
    );

    expect(next!.progress[1]).toBe(7.0002);
    expect(next!.traceReset).toEqual([false, true]);

    const readings: (number | null | undefined)[] = [];
    const resets: (boolean | undefined)[] = [];

    for (let k = 1; k <= 30; k++) {
      const read = step(
        slice,
        raw(100.1 + k * 0.1, [
          [6, 0.501 + k * 0.001],
          [7, 0.0002 + k * 0.004],
        ]),
      );

      readings.push(read!.progress[1]);
      resets.push(read!.traceReset[1]);
    }

    expect(readings).toEqual(Array.from({ length: 30 }, (_, i) => 7 + (0.0002 + (i + 1) * 0.004)));
    expect(resets).toEqual(new Array(30).fill(false));
  });

  it("corrects a later disagreeing tick once two readings have confirmed each other", () => {
    const slice = createCarProgressState();

    // A wrong seed, then the true reading that replaces it, then one that confirms it.
    step(
      slice,
      raw(100, [
        [6, 0.5],
        [7, 0.9999],
      ]),
    );
    step(
      slice,
      raw(100.1, [
        [6, 0.501],
        [7, 0.0001],
      ]),
    );
    expect(confirmedProgress(slice, 1)).toBeUndefined();
    step(
      slice,
      raw(100.2, [
        [6, 0.502],
        [7, 0.0021],
      ]),
    );
    // Continuing, but still inside the guard band, where agreement confirms nothing.
    expect(confirmedProgress(slice, 1)).toBeUndefined();

    // Round the lap to the line again, confirmed once clear of the band.
    let time = 100.2;
    let pct = 0.0021;

    while (pct + 0.04 < 0.9999) {
      pct += 0.04;
      time += 0.1;
      step(
        slice,
        raw(time, [
          [6, 0.5],
          [7, pct],
        ]),
      );
    }

    step(
      slice,
      raw(time + 0.1, [
        [6, 0.5],
        [7, 0.9999],
      ]),
    );

    const desync = step(
      slice,
      raw(time + 0.2, [
        [6, 0.5],
        [8, 0.99995],
      ]),
    );

    expect(desync!.progress[1]).toBeCloseTo(7.99995, 10);
    expect(desync!.traceReset[1]).toBe(false);
  });

  it("reads the player's first crossing at the race start, where the gate opens on the counter's own step", () => {
    const slice = createCarProgressState();

    // On the grid behind the line: the player has completed no lap, so the gate is shut.
    expect(
      step(
        slice,
        raw(99.9, [
          [-1, 0.9998],
          [-1, 0.99],
        ]),
      ),
    ).toBeNull();

    // The player's counter steps to 0 a tick before its fraction wraps: the
    // gate opens on exactly this tick, and the reading is a lap high.
    const opened = step(
      slice,
      raw(100, [
        [0, 0.9999],
        [-1, 0.992],
      ]),
    );

    expect(opened!.progress).toEqual([0.9999, null]);
    expect(confirmedProgress(slice, PLAYER)).toBeUndefined();

    // The fraction wraps: the player is just past the line on lap one, not a lap further on.
    const wrapped = step(
      slice,
      raw(100.1, [
        [0, 0.0001],
        [-1, 0.994],
      ]),
    );

    expect(wrapped!.progress[PLAYER]).toBe(0.0001);
    expect(wrapped!.traceReset[PLAYER]).toBe(true);

    const readings: (number | null | undefined)[] = [];
    const resets: (boolean | undefined)[] = [];

    for (let k = 1; k <= 20; k++) {
      const read = step(
        slice,
        raw(100.1 + k * 0.1, [
          [0, 0.0001 + k * 0.004],
          [-1, 0.994],
        ]),
      );

      readings.push(read!.progress[PLAYER]);
      resets.push(read!.traceReset[PLAYER]);
    }

    expect(readings).toEqual(Array.from({ length: 20 }, (_, i) => 0.0001 + (i + 1) * 0.004));
    expect(resets).toEqual(new Array(20).fill(false));
    // The trace starts at the true reading and runs unbroken from it.
    expect(slice.traces[PLAYER]![0]).toEqual({ progress: 0.0001, time: 100.1 });
    expect(slice.traces[PLAYER]).toHaveLength(21);
  });
});

/**
 * The line-progress core (issues #1682, #1742): the span check, the
 * confirmation predicate and the per-car reading every progress step applies,
 * under the live policy and under a replay-shaped one (both directions).
 */
const BOTH_WAYS_POLICY: CarProgressPolicy = { span: "both", confirmRun: 3, readLapFraction };

/** The live policy before #1742, for positive controls: no run, and a `>= 0` fraction. */
const OLD_LIVE_POLICY: CarProgressPolicy = {
  span: "forward",
  confirmRun: 0,
  readLapFraction: (value) => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null),
};

const NONE: CarProgressMemory = { progress: undefined, confirmed: false, run: 0 };
const IN_SPAN = { inSpan: true, distinctSessionTime: true };

describe("withinCorrectionSpan — the span policy (#1682)", () => {
  it("defaults to the live forward span", () => {
    expect(withinCorrectionSpan(100, 100.2)).toBe(withinCorrectionSpan(100, 100.2, "forward"));
    expect(withinCorrectionSpan(100, 99.8, "forward")).toBe(false);
  });

  it("both ways: a read up to the span ago or ahead, not further, not none", () => {
    expect(withinCorrectionSpan(100, 100, "both")).toBe(true);
    expect(withinCorrectionSpan(100, 100 + CAR_PROGRESS_LINE_MAX_SPAN_S, "both")).toBe(true);
    expect(withinCorrectionSpan(100, 100 - CAR_PROGRESS_LINE_MAX_SPAN_S, "both")).toBe(true);
    expect(withinCorrectionSpan(100, 99.8, "both")).toBe(true);
    expect(withinCorrectionSpan(100, 100 + CAR_PROGRESS_LINE_MAX_SPAN_S + 0.01, "both")).toBe(false);
    expect(withinCorrectionSpan(100, 100 - CAR_PROGRESS_LINE_MAX_SPAN_S - 0.01, "both")).toBe(false);
    expect(withinCorrectionSpan(null, 100, "both")).toBe(false);
  });
});

describe("confirmsCarProgress — the one confirmation rule (#1682)", () => {
  const INSIDE_BAND = 0.99;
  const CLEAR_OF_BAND = 0.5;

  it("never confirms a reading that continues nothing", () => {
    for (const policy of [LIVE_CAR_PROGRESS_POLICY, BOTH_WAYS_POLICY]) {
      expect(confirmsCarProgress(false, true, CLEAR_OF_BAND, 99, policy)).toBe(false);
    }
  });

  it("confirms a continuing reading after a confirmed one, or one read clear of the band, under either policy", () => {
    for (const policy of [LIVE_CAR_PROGRESS_POLICY, BOTH_WAYS_POLICY]) {
      expect(confirmsCarProgress(true, true, INSIDE_BAND, 0, policy)).toBe(true);
      expect(confirmsCarProgress(true, false, CLEAR_OF_BAND, 0, policy)).toBe(true);
      expect(confirmsCarProgress(true, false, INSIDE_BAND, 0, policy)).toBe(false);
    }
  });

  it("confirms inside the band by a run of the policy's length, either way, from the third continuing reading under both policies", () => {
    for (const policy of [LIVE_CAR_PROGRESS_POLICY, BOTH_WAYS_POLICY]) {
      expect(policy.confirmRun).toBe(3);
      expect(confirmsCarProgress(true, false, INSIDE_BAND, 2, policy)).toBe(false);
      expect(confirmsCarProgress(true, false, INSIDE_BAND, 3, policy)).toBe(true);
      expect(confirmsCarProgress(true, false, INSIDE_BAND, -3, policy)).toBe(true);
    }
  });

  it("honours the run length the policy names: a run of 2 confirms under confirmRun 2 and not under 3", () => {
    const two: CarProgressPolicy = { ...LIVE_CAR_PROGRESS_POLICY, confirmRun: 2 };
    const three: CarProgressPolicy = { ...LIVE_CAR_PROGRESS_POLICY, confirmRun: 3 };

    expect(confirmsCarProgress(true, false, INSIDE_BAND, 2, two)).toBe(true);
    expect(confirmsCarProgress(true, false, INSIDE_BAND, 2, three)).toBe(false);
    expect(confirmsCarProgress(true, false, INSIDE_BAND, 1, two)).toBe(false);
  });

  it("never confirms by a run under confirmRun 0, however long", () => {
    const none: CarProgressPolicy = { ...LIVE_CAR_PROGRESS_POLICY, confirmRun: 0 };

    expect(confirmsCarProgress(true, false, INSIDE_BAND, 0, none)).toBe(false);
    expect(confirmsCarProgress(true, false, INSIDE_BAND, 100, none)).toBe(false);
    expect(confirmsCarProgress(true, false, INSIDE_BAND, -100, none)).toBe(false);
  });

  it("takes a fraction a hair below zero as inside the band", () => {
    expect(confirmsCarProgress(true, false, -0.00004, 0, BOTH_WAYS_POLICY)).toBe(false);
  });
});

describe("readCarLineProgress — the one per-car reading (#1682)", () => {
  it("reads no car for an unusable lap count or fraction", () => {
    for (const [lc, pct] of [
      [Number.NaN, 0.5],
      [-1, 0.5],
      [7, Number.NaN],
      [7, -1],
      [undefined, 0.5],
      [7, undefined],
    ] as const) {
      expect(readCarLineProgress(lc, pct, NONE, IN_SPAN, LIVE_CAR_PROGRESS_POLICY)).toBeNull();
      expect(readCarLineProgress(lc, pct, NONE, IN_SPAN, BOTH_WAYS_POLICY)).toBeNull();
    }
  });

  it("reads a fraction a hair below zero as the line under the live policy and the replay one, and -1 as no reading", () => {
    for (const policy of [LIVE_CAR_PROGRESS_POLICY, BOTH_WAYS_POLICY]) {
      expect(readCarLineProgress(7, -0.00004, NONE, IN_SPAN, policy)!.progress).toBeCloseTo(6.99996, 10);
      expect(readCarLineProgress(7, -1, NONE, IN_SPAN, policy)).toBeNull();
    }

    // Positive control: the live >= 0 test before #1742 read the hair below zero as no reading.
    expect(readCarLineProgress(7, -0.00004, NONE, IN_SPAN, OLD_LIVE_POLICY)).toBeNull();
  });

  it("takes a first reading as it stands: uncorrected, unconfirmed, no run", () => {
    expect(readCarLineProgress(7, 1.0, NONE, IN_SPAN, BOTH_WAYS_POLICY)).toEqual({
      progress: 8,
      confirmed: false,
      run: 0,
      beforeFirstCrossing: false,
    });
  });

  it("corrects a disagreeing reading against a confirmed last one inside the span", () => {
    const last: CarProgressMemory = { progress: 6.9999, confirmed: true, run: 5 };
    const reading = readCarLineProgress(7, 1.0, last, IN_SPAN, BOTH_WAYS_POLICY)!;

    expect(reading.progress).toBeCloseTo(7, 10);
    expect(reading.confirmed).toBe(true);
    expect(reading.run).toBe(6);
  });

  it("does not correct against an unconfirmed last one, nor outside the span", () => {
    const unconfirmed: CarProgressMemory = { progress: 6.9999, confirmed: false, run: 2 };
    const confirmed: CarProgressMemory = { progress: 6.9999, confirmed: true, run: 5 };

    expect(readCarLineProgress(7, 1.0, unconfirmed, IN_SPAN, BOTH_WAYS_POLICY)).toEqual({
      progress: 8,
      confirmed: false,
      run: 0,
      beforeFirstCrossing: false,
    });
    expect(
      readCarLineProgress(7, 1.0, confirmed, { inSpan: false, distinctSessionTime: true }, BOTH_WAYS_POLICY),
    ).toEqual({ progress: 8, confirmed: false, run: 0, beforeFirstCrossing: false });
  });

  it("grows the run only at a distinct SessionTime, and confirms at the third continuing reading", () => {
    let last: CarProgressMemory = NONE;
    const reads: CarProgressMemory[] = [];

    for (const [dist, distinct] of [
      [0.97, true],
      [0.971, true],
      [0.971, false],
      [0.972, true],
      [0.972, false],
      [0.973, true],
    ] as const) {
      last = readCarLineProgress(6, dist, last, { inSpan: true, distinctSessionTime: distinct }, BOTH_WAYS_POLICY)!;
      reads.push(last);
    }

    expect(reads.map((r) => r.run)).toEqual([0, 1, 1, 2, 2, 3]);
    expect(reads.map((r) => r.confirmed)).toEqual([false, false, false, false, false, true]);
  });

  it("under the live policy confirms a run inside the band at its third continuing reading; under confirmRun 0 never", () => {
    const run = (policy: CarProgressPolicy): boolean[] => {
      let last: CarProgressMemory = NONE;

      return Array.from({ length: 10 }, (_, k) => {
        last = readCarLineProgress(6, 0.97 + k * 0.001, last, IN_SPAN, policy)!;

        return last.confirmed;
      });
    };

    expect(run(LIVE_CAR_PROGRESS_POLICY).indexOf(true)).toBe(3);
    // Positive control: the band-exit rule alone, the live policy before #1742.
    expect(run(OLD_LIVE_POLICY)).toEqual(new Array(10).fill(false));
    expect(
      readCarLineProgress(6, 0.5, { progress: 6.49, confirmed: false, run: 0 }, IN_SPAN, OLD_LIVE_POLICY)!.confirmed,
    ).toBe(true);
  });

  it("starts the run again at a reading that does not continue the last", () => {
    const reading = readCarLineProgress(7, 0.5, { progress: 6.0, confirmed: true, run: 9 }, IN_SPAN, BOTH_WAYS_POLICY)!;

    expect(reading).toEqual({ progress: 7.5, confirmed: false, run: 0, beforeFirstCrossing: false });
  });
});

describe("LIVE_CAR_PROGRESS_POLICY (#1742)", () => {
  it("is forward, confirmed by a run of three, with a fraction a hair below zero read as the line", () => {
    expect(LIVE_CAR_PROGRESS_POLICY.span).toBe("forward");
    expect(LIVE_CAR_PROGRESS_POLICY.confirmRun).toBe(3);
    expect(LIVE_CAR_PROGRESS_POLICY.readLapFraction(-0.00004)).toBe(-0.00004);
    expect(LIVE_CAR_PROGRESS_POLICY.readLapFraction(-1)).toBeNull();
    expect(LIVE_CAR_PROGRESS_POLICY.readLapFraction(0.5)).toBe(0.5);
  });

  it("corrects a disagreeing crossing after a run that began inside the band; under confirmRun 0 the crossing stays", () => {
    const cross = (policy: CarProgressPolicy): number => {
      let last: CarProgressMemory = NONE;

      for (const dist of [0.9994, 0.9995, 0.9996, 0.9997]) {
        last = readCarLineProgress(6, dist, last, IN_SPAN, policy)!;
      }

      // The counter steps a tick before the fraction wraps.
      return readCarLineProgress(7, 0.9998, last, IN_SPAN, policy)!.progress;
    };

    expect(cross(LIVE_CAR_PROGRESS_POLICY)).toBeCloseTo(6.9998, 10);
    expect(cross({ ...LIVE_CAR_PROGRESS_POLICY, confirmRun: 0 })).toBeCloseTo(7.9998, 10);
  });
});

describe("readCarLineProgress — a car before its first crossing (#1742)", () => {
  const ON_TRACK = TrkLoc.OnTrack;

  it("reads a car in the world with its counter at -1 as memory only: -1 + fraction, flagged beforeFirstCrossing", () => {
    const reading = readCarLineProgress(-1, 0.9998, NONE, IN_SPAN, LIVE_CAR_PROGRESS_POLICY, ON_TRACK)!;

    expect(reading.progress).toBeCloseTo(-0.0002, 10);
    expect(reading.beforeFirstCrossing).toBe(true);
    expect(reading.confirmed).toBe(false);
  });

  it("confirms such a memory by the same rules: a run inside the band, or a reading clear of it", () => {
    let last: CarProgressMemory = NONE;

    for (const dist of [0.999, 0.9992, 0.9994, 0.9996]) {
      last = readCarLineProgress(-1, dist, last, IN_SPAN, LIVE_CAR_PROGRESS_POLICY, ON_TRACK)!;
    }

    expect(last.confirmed).toBe(true);

    const clear = readCarLineProgress(
      -1,
      0.5,
      { progress: -0.501, confirmed: false, run: 0 },
      IN_SPAN,
      LIVE_CAR_PROGRESS_POLICY,
      ON_TRACK,
    )!;

    expect(clear.confirmed).toBe(true);
  });

  it("corrects the first crossing against it, the counter leading or lagging", () => {
    const confirmed: CarProgressMemory = { progress: -0.0002, confirmed: true, run: 3 };
    const leading = readCarLineProgress(0, 0.9999, confirmed, IN_SPAN, LIVE_CAR_PROGRESS_POLICY, ON_TRACK)!;
    const lagging = readCarLineProgress(-1, 0.0001, confirmed, IN_SPAN, LIVE_CAR_PROGRESS_POLICY, ON_TRACK)!;

    expect(leading.progress).toBeCloseTo(-0.0001, 10);
    expect(leading.beforeFirstCrossing).toBe(false);
    // The counter still reads -1, so the corrected reading is memory only.
    expect(lagging.progress).toBeCloseTo(0.0001, 10);
    expect(lagging.beforeFirstCrossing).toBe(true);
  });

  it("reads iRacing's out-of-world sentinel as no reading: -1 with a fraction of -1, or with a NotInWorld surface", () => {
    expect(readCarLineProgress(-1, -1, NONE, IN_SPAN, LIVE_CAR_PROGRESS_POLICY, ON_TRACK)).toBeNull();
    expect(readCarLineProgress(-1, 0.5, NONE, IN_SPAN, LIVE_CAR_PROGRESS_POLICY, TrkLoc.NotInWorld)).toBeNull();
  });

  it("keeps no memory without a surface to show the car in the world: none given, or not a whole number", () => {
    for (const surface of [undefined, null, Number.NaN, 1.5, "1"]) {
      expect(readCarLineProgress(-1, 0.5, NONE, IN_SPAN, LIVE_CAR_PROGRESS_POLICY, surface)).toBeNull();
    }
  });

  it("reads no other negative lap count, whatever the surface", () => {
    expect(readCarLineProgress(-2, 0.5, NONE, IN_SPAN, LIVE_CAR_PROGRESS_POLICY, ON_TRACK)).toBeNull();
    expect(readCarLineProgress(-0.5, 0.5, NONE, IN_SPAN, LIVE_CAR_PROGRESS_POLICY, ON_TRACK)).toBeNull();
  });

  it("reads a counter of 0 or more as it always has, the surface unread", () => {
    const reading = readCarLineProgress(3, 0.5, NONE, IN_SPAN, LIVE_CAR_PROGRESS_POLICY, TrkLoc.NotInWorld)!;

    expect(reading.progress).toBe(3.5);
    expect(reading.beforeFirstCrossing).toBe(false);
  });
});

describe("plainCarProgress — the fallback on a tick the live step threw on (#1742)", () => {
  const telemetry = {
    CarIdxLapCompleted: [6, 7, -1, -1, 4, Number.NaN],
    CarIdxLapDistPct: [0.9999, -0.00004, 0.9998, -1, -1, 0.5],
    CarIdxTrackSurface: [
      TrkLoc.OnTrack,
      TrkLoc.OnTrack,
      TrkLoc.OnTrack,
      TrkLoc.NotInWorld,
      TrkLoc.OnTrack,
      TrkLoc.OnTrack,
    ],
  } as unknown as TelemetryData;

  it("is the plain sum, uncorrected, with a fraction a hair below zero as the line", () => {
    expect(plainCarProgress(telemetry, 0)).toBeCloseTo(6.9999, 10);
    expect(plainCarProgress(telemetry, 1)).toBeCloseTo(6.99996, 10);
  });

  it("is null for a car before its first crossing, a car out of the world, a fraction of -1 and a non-finite value", () => {
    expect(plainCarProgress(telemetry, 2)).toBeNull();
    expect(plainCarProgress(telemetry, 3)).toBeNull();
    expect(plainCarProgress(telemetry, 4)).toBeNull();
    expect(plainCarProgress(telemetry, 5)).toBeNull();
  });

  it("is null past the arrays, for a negative index and for missing arrays", () => {
    expect(plainCarProgress(telemetry, 6)).toBeNull();
    expect(plainCarProgress(telemetry, -1)).toBeNull();
    expect(plainCarProgress({ CarIdxLapDistPct: [0.5] } as unknown as TelemetryData, 0)).toBeNull();
    expect(plainCarProgress({ CarIdxLapCompleted: [3] } as unknown as TelemetryData, 0)).toBeNull();
  });

  it("does not correct a disagreeing crossing: the counter leading reads a lap ahead", () => {
    const crossing = { CarIdxLapCompleted: [7], CarIdxLapDistPct: [0.9999] } as unknown as TelemetryData;

    expect(plainCarProgress(crossing, 0)).toBeCloseTo(7.9999, 10);
  });
});

/** Five cars on lap 10 (the plain sums 10.5, 10.9, 10.7, 10.4, 10.2). */
const FIVE_CARS = {
  CarIdxLapCompleted: [10, 10, 10, 10, 10],
  CarIdxLapDistPct: [0.5, 0.9, 0.7, 0.4, 0.2],
} as unknown as TelemetryData;

/** A tick of nothing but the given progress arrays. */
function fieldTick(field: { CarIdxLapCompleted?: number[]; CarIdxLapDistPct?: number[] }): TelemetryData {
  return field as unknown as TelemetryData;
}

describe("carProgressThisTick", () => {
  describe("without readings: the plain sum (the fallback)", () => {
    it("is CarIdxLapCompleted + CarIdxLapDistPct", () => {
      expect(carProgressThisTick(FIVE_CARS, 2)).toBeCloseTo(10.7);
      expect(carProgressThisTick(FIVE_CARS, 2, null)).toBeCloseTo(10.7);
    });

    it("reads a car on its first lap at the line as 0, not as missing", () => {
      expect(carProgressThisTick(fieldTick({ CarIdxLapCompleted: [0], CarIdxLapDistPct: [0] }), 0)).toBe(0);
    });

    it("takes a fraction a hair below zero as the line (#1742, decision 6)", () => {
      expect(carProgressThisTick(fieldTick({ CarIdxLapCompleted: [7], CarIdxLapDistPct: [-0.00004] }), 0)).toBeCloseTo(
        6.99996,
      );
    });

    it.each([
      { name: "no CarIdxLapCompleted array", field: { CarIdxLapDistPct: [0.5] } },
      { name: "no CarIdxLapDistPct array", field: { CarIdxLapCompleted: [10] } },
      { name: "a missing CarIdxLapCompleted entry", field: { CarIdxLapCompleted: [], CarIdxLapDistPct: [0.5] } },
      { name: "a missing CarIdxLapDistPct entry", field: { CarIdxLapCompleted: [10], CarIdxLapDistPct: [] } },
      { name: "a negative CarIdxLapCompleted", field: { CarIdxLapCompleted: [-1], CarIdxLapDistPct: [0.5] } },
      { name: "the out-of-world -1 fraction", field: { CarIdxLapCompleted: [10], CarIdxLapDistPct: [-1] } },
      { name: "a NaN CarIdxLapCompleted", field: { CarIdxLapCompleted: [NaN], CarIdxLapDistPct: [0.5] } },
      { name: "a NaN CarIdxLapDistPct", field: { CarIdxLapCompleted: [10], CarIdxLapDistPct: [NaN] } },
    ])("is null for $name", ({ field }) => {
      expect(carProgressThisTick(fieldTick(field), 0)).toBeNull();
    });
  });

  describe("with readings: the car's reading, whatever the arrays say", () => {
    it("is the reading, not the plain sum", () => {
      // The plain sum reads 10.7; the line step read the car at 9.7.
      expect(carProgressThisTick(FIVE_CARS, 2, [10.5, 10.9, 9.7, 10.4, 10.2])).toBe(9.7);
    });

    it("is null for a car with no reading this tick, though its arrays look valid", () => {
      expect(carProgressThisTick(FIVE_CARS, 2, [10.5, 10.9, null, 10.4, 10.2])).toBeNull();
    });

    it("is null for an index past the readings and for a non-finite reading", () => {
      expect(carProgressThisTick(FIVE_CARS, 4, [10.5, 10.9])).toBeNull();
      expect(carProgressThisTick(FIVE_CARS, 0, [NaN])).toBeNull();
    });
  });
});
