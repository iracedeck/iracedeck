/**
 * Unit tests for the line-progress steps, replay (issue #1682) and live (#1742).
 *
 * Pins:
 *   - a crossing whose lap counter and lap fraction disagree for a tick reads
 *     as continuous motion forwards and backwards, the counter leading or
 *     lagging
 *   - a pause on the disagreeing frame neither lengthens the run nor confirms
 *     the frame
 *   - a seek past the span, either way, and a non-finite `SessionTime` reset:
 *     nothing is corrected or confirmed across them
 *   - a first reading inside the band is confirmed by the run of three
 *   - a step that throws leaves no previous tick behind it
 *   - a fraction a hair below zero is the line; `-1` is no reading and drops
 *     the car's memory
 *   - missing arrays give no readings and drop every car's memory
 *
 * And for the live step through the same loop (#1742):
 *   - the live policy confirms a first reading inside the band by a run of
 *     `confirmRun` and corrects a crossing after it; `confirmRun: 0` does not
 *   - forward span only: a tick dated before the last read breaks the chain
 *   - a fraction a hair below zero is the line; `-1` is no reading
 *   - a car whose unit throws reads the plain sum (the replay step: no
 *     reading); one whose fallback throws too has no reading
 *   - a car in the world before its first crossing keeps a memory but no
 *     reading, so its first crossing is corrected; the out-of-world sentinel,
 *     a `NotInWorld` surface and a missing surface keep no memory
 */
import { type TelemetryData, TrkLoc } from "@iracedeck/iracing-sdk";
import { describe, expect, it } from "vitest";

import { createLineProgressState, type LineProgressState } from "../state.js";
import { runUnitsDirectly, type UnitRunner } from "../tick-steps.js";
import { CAR_PROGRESS_LINE_MAX_SPAN_S, type CarProgressPolicy, LIVE_CAR_PROGRESS_POLICY } from "./car-progress.js";
import { REPLAY_CAR_PROGRESS_POLICY, stepLiveProgress, stepReplayProgress } from "./line-progress.js";

const TICK_S = 1 / 60;
const REWIND_S = -0.2;

/** A replay tick: per car its `[lapCompleted, lapDistPct]`. */
function tick(sessionTime: number, cars: readonly (readonly [number, number])[]): TelemetryData {
  return {
    SessionTime: sessionTime,
    CarIdxLapCompleted: cars.map(([lc]) => lc),
    CarIdxLapDistPct: cars.map(([, dp]) => dp),
  } as TelemetryData;
}

/**
 * Steps one car through `readings` (`[lapCompleted, lapDistPct]`), one tick
 * apart by `dt` unless the reading names its own `SessionTime`, and returns the
 * car's progress after each.
 */
function drive(
  slice: LineProgressState,
  readings: readonly (readonly [number, number] | readonly [number, number, number])[],
  start = 100,
  dt = TICK_S,
): (number | null)[] {
  let time = start;

  return readings.map((reading, k) => {
    time = reading.length === 3 ? reading[2] : k === 0 ? start : time + dt;

    return stepReplayProgress(slice, tick(time, [[reading[0], reading[1]]]))![0]!;
  });
}

/** Four readings that confirm a car clear of the band, then three approaching the line. */
const APPROACH: readonly (readonly [number, number])[] = [
  [6, 0.9],
  [6, 0.9002],
  [6, 0.9997],
  [6, 0.9998],
  [6, 0.9999],
];

describe("stepReplayProgress — the policy", () => {
  it("is both directions, confirmed by a run, with a fraction a hair below zero read as the line", () => {
    expect(REPLAY_CAR_PROGRESS_POLICY.span).toBe("both");
    expect(REPLAY_CAR_PROGRESS_POLICY.confirmRun).toBe(3);
    expect(REPLAY_CAR_PROGRESS_POLICY.readLapFraction(-0.00004)).toBe(-0.00004);
    expect(REPLAY_CAR_PROGRESS_POLICY.readLapFraction(-1)).toBeNull();
  });
});

describe("stepReplayProgress — crossings forwards", () => {
  it("reads the counter stepping a tick before the fraction wraps as continuous", () => {
    const slice = createLineProgressState();
    const progress = drive(slice, [...APPROACH, [7, 1.0], [7, 0.0001]]);

    expect(progress.at(-2)).toBeCloseTo(7.0, 10);
    expect(progress.at(-1)).toBeCloseTo(7.0001, 10);
  });

  it("reads the counter stepping a tick after the fraction wraps as continuous", () => {
    const slice = createLineProgressState();
    const progress = drive(slice, [...APPROACH, [6, 0.0001], [7, 0.0002]]);

    expect(progress.at(-2)).toBeCloseTo(7.0001, 10);
    expect(progress.at(-1)).toBeCloseTo(7.0002, 10);
  });
});

describe("stepReplayProgress — crossings backwards (a rewind)", () => {
  /** Confirmed clear of the band, then rewinding toward the line from just past it. */
  const LEAVING: readonly (readonly [number, number])[] = [
    [7, 0.1],
    [7, 0.0998],
    [7, 0.0003],
    [7, 0.0002],
  ];

  it("corrects a counter that has not yet stepped back as the fraction wraps", () => {
    const slice = createLineProgressState();
    const progress = drive(slice, [...LEAVING, [7, 0.9999], [6, 0.9998]], 100, REWIND_S);

    expect(progress.at(-2)).toBeCloseTo(6.9999, 10);
    expect(progress.at(-1)).toBeCloseTo(6.9998, 10);
  });

  it("corrects a counter that steps back a tick before the fraction wraps", () => {
    const slice = createLineProgressState();
    const progress = drive(slice, [...LEAVING, [6, 0.0001], [6, 0.9999]], 100, REWIND_S);

    expect(progress.at(-2)).toBeCloseTo(7.0001, 10);
    expect(progress.at(-1)).toBeCloseTo(6.9999, 10);
  });

  it("corrects nothing under the live forward span, which a rewind tick lies outside", () => {
    const slice = createLineProgressState();
    const forwardOnly = { ...REPLAY_CAR_PROGRESS_POLICY, span: "forward" as const };
    let time = 100;
    let last: number | null = null;

    for (const [lc, dp] of [...LEAVING, [7, 0.9999] as const]) {
      last = stepReplayProgress(slice, tick(time, [[lc, dp]]), runUnitsDirectly, forwardOnly)![0]!;
      time += REWIND_S;
    }

    expect(last).toBeCloseTo(7.9999, 10);
  });
});

describe("stepReplayProgress — confirmation", () => {
  it("confirms a first reading inside the band by the third continuing reading at a distinct SessionTime", () => {
    const slice = createLineProgressState();

    drive(slice, [
      [6, 0.996],
      [6, 0.997],
      [6, 0.998],
    ]);
    expect(slice.lastProgressConfirmed[0]).toBe(false);
    expect(slice.continuingRun[0]).toBe(2);

    const progress = drive(
      slice,
      [
        [6, 0.9985, 100 + 3 * TICK_S],
        [7, 0.999, 100 + 4 * TICK_S],
      ],
      100 + 3 * TICK_S,
    );

    expect(slice.continuingRun[0]).toBe(4);
    // Confirmed at 6.9985, so the disagreeing 7.999 is corrected to 6.999.
    expect(progress[1]).toBeCloseTo(6.999, 10);
  });

  it("does not confirm a disagreeing frame the replay pauses on: a repeated SessionTime adds nothing to the run", () => {
    const slice = createLineProgressState();

    // A first reading inside the band, then the counter steps early: unconfirmed, not corrected.
    drive(slice, [
      [6, 0.9997],
      [6, 0.9998],
    ]);

    const t = 100 + 2 * TICK_S;
    const paused = drive(
      slice,
      [
        [7, 0.9999, t],
        [7, 0.9999, t],
        [7, 0.9999, t],
        [7, 0.9999, t],
        [7, 0.9999, t],
      ],
      t,
    );

    expect(paused.every((p) => Math.abs(p! - 7.9999) < 1e-9)).toBe(true);
    expect(slice.continuingRun[0]).toBe(0);
    expect(slice.lastProgressConfirmed[0]).toBe(false);

    // Play resumes: the true reading is taken as it stands, not "corrected" onto the wrong lap.
    const [resumed] = drive(slice, [[7, 0.0001, t + TICK_S]], t + TICK_S);

    expect(resumed).toBeCloseTo(7.0001, 10);
  });

  it("does not confirm a disagreeing frame whose arrays stand still while SessionTime runs on (an in-session replay paused at its live edge)", () => {
    const slice = createLineProgressState();

    drive(slice, [
      [6, 0.9997],
      [6, 0.9998],
    ]);

    // The clock advances every tick, but the frame (and so the reading) repeats.
    const t = 100 + 2 * TICK_S;
    const paused = drive(
      slice,
      [
        [7, 0.9999],
        [7, 0.9999],
        [7, 0.9999],
        [7, 0.9999],
        [7, 0.9999],
      ],
      t,
    );

    expect(paused.every((p) => Math.abs(p! - 7.9999) < 1e-9)).toBe(true);
    expect(slice.continuingRun[0]).toBe(0);
    expect(slice.lastProgressConfirmed[0]).toBe(false);

    const [resumed] = drive(slice, [[7, 0.0001, t + 5 * TICK_S]], t + 5 * TICK_S);

    expect(resumed).toBeCloseTo(7.0001, 10);
  });

  it("does not confirm two disagreeing frames stepped back and forth: a reversal restarts the run", () => {
    const slice = createLineProgressState();
    // Two consecutive frames that both read a lap high, stepped A, B, A, B.
    const A: readonly [number, number, number] = [7, 0.9998, 100];
    const B: readonly [number, number, number] = [7, 0.9999, 100 + TICK_S];

    drive(slice, [A, B, A, B], 100);

    expect(Math.abs(slice.continuingRun[0]!)).toBeLessThan(3);
    expect(slice.lastProgressConfirmed[0]).toBe(false);

    // The next true frame is taken as it stands, not "corrected" onto the wrong lap.
    const [next] = drive(slice, [[7, 0.0001, 100 + 2 * TICK_S]], 100 + 2 * TICK_S);

    expect(next).toBeCloseTo(7.0001, 10);
  });

  it("confirms a run that rewinds steadily, its run counted backwards", () => {
    const slice = createLineProgressState();

    drive(
      slice,
      [
        [7, 0.004],
        [7, 0.003],
        [7, 0.002],
        [7, 0.001],
      ],
      100,
      REWIND_S,
    );

    expect(slice.continuingRun[0]).toBe(-3);
    expect(slice.lastProgressConfirmed[0]).toBe(true);
  });

  it("keeps a confirmed car corrected while the replay pauses on its disagreeing frame", () => {
    const slice = createLineProgressState();

    drive(slice, APPROACH);

    const t = 100 + APPROACH.length * TICK_S;
    const paused = drive(
      slice,
      [
        [7, 1.0, t],
        [7, 1.0, t],
        [7, 1.0, t],
      ],
      t,
    );

    for (const p of paused) expect(p).toBeCloseTo(7.0, 10);
  });
});

describe("stepReplayProgress — resets", () => {
  for (const [label, jump] of [
    ["forwards", CAR_PROGRESS_LINE_MAX_SPAN_S + 0.01],
    ["backwards", -(CAR_PROGRESS_LINE_MAX_SPAN_S + 0.01)],
  ] as const) {
    it(`a seek ${label} past the span corrects and confirms nothing`, () => {
      const slice = createLineProgressState();

      drive(slice, APPROACH);

      const t = 100 + (APPROACH.length - 1) * TICK_S + jump;
      const [after] = drive(slice, [[7, 1.0, t]], t);

      expect(after).toBe(8);
      expect(slice.lastProgressConfirmed[0]).toBe(false);
      expect(slice.continuingRun[0]).toBe(0);
    });
  }

  it("a seek of exactly the span still corrects, either way", () => {
    for (const jump of [CAR_PROGRESS_LINE_MAX_SPAN_S, -CAR_PROGRESS_LINE_MAX_SPAN_S]) {
      const slice = createLineProgressState();

      drive(slice, APPROACH, 100);

      const t = 100 + (APPROACH.length - 1) * TICK_S + jump;
      const [after] = drive(slice, [[7, 1.0, t]], t);

      expect(after).toBeCloseTo(7.0, 10);
    }
  });

  it("a non-finite SessionTime reads every car as it stands, and leaves no previous tick", () => {
    const slice = createLineProgressState();

    drive(slice, APPROACH);

    const odd = stepReplayProgress(slice, tick(Number.NaN, [[7, 1.0]]));

    expect(odd).toEqual([8]);
    expect(slice.lastReadSessionTime).toBeNull();
    expect(slice.lastProgressConfirmed[0]).toBe(false);

    const [next] = drive(slice, [[7, 1.0, 101]], 101);

    expect(next).toBe(8);
  });

  it("a step that throws mid-loop leaves no previous tick: the next one corrects nothing", () => {
    const slice = createLineProgressState();

    drive(slice, APPROACH);
    expect(slice.lastReadSessionTime).not.toBeNull();

    const broken = tick(100 + APPROACH.length * TICK_S, [
      [6, 0.9999],
      [6, 0.5],
    ]);
    Object.defineProperty(broken.CarIdxLapCompleted as number[], 1, {
      get() {
        throw new Error("odd telemetry");
      },
    });

    expect(() => stepReplayProgress(slice, broken)).toThrow("odd telemetry");
    expect(slice.lastReadSessionTime).toBeNull();

    const [next] = drive(slice, [[7, 1.0, 100 + (APPROACH.length + 1) * TICK_S]], 100);

    expect(next).toBe(8);
  });

  it("runs each car as a unit: a car whose unit throws has no reading and no memory, the others keep theirs", () => {
    /** A runner like the translator's `steps.runUnit`: it catches a unit's throw and reports it failed. */
    const catching: UnitRunner = (emit, unit) => {
      try {
        unit(emit);

        return true;
      } catch {
        return false;
      }
    };
    const slice = createLineProgressState();
    const cars = (k: number): [number, number][] => [
      [6, 0.9995 + k * 0.0001],
      [5, 0.5 + k * 0.001],
    ];

    APPROACH.forEach((_, k) => stepReplayProgress(slice, tick(100 + k * TICK_S, cars(k)), catching));
    expect(slice.lastProgressConfirmed[0]).toBe(true);

    // Car 1's entry throws on the disagreeing tick of car 0.
    const t = 100 + APPROACH.length * TICK_S;
    const broken = tick(t, [
      [7, 0.9999],
      [5, 0.51],
    ]);

    Object.defineProperty(broken.CarIdxLapDistPct as number[], 1, {
      get() {
        throw new Error("odd telemetry");
      },
    });

    const readings = stepReplayProgress(slice, broken, catching)!;

    // Car 0 is still corrected; car 1 has no reading and no memory.
    expect(readings[0]).toBeCloseTo(6.9999, 10);
    expect(readings[1]).toBeNull();
    expect(slice.lastProgress[1]).toBeUndefined();
    expect(slice.lastProgressConfirmed[1]).toBe(false);
    expect(slice.lastReadSessionTime).toBe(t);

    // Next tick car 1 is a first reading again; car 0 carries on corrected.
    const next = stepReplayProgress(
      slice,
      tick(t + TICK_S, [
        [7, 0.0001],
        [5, 0.511],
      ]),
      catching,
    )!;

    expect(next[0]).toBeCloseTo(7.0001, 10);
    expect(next[1]).toBeCloseTo(5.511, 10);
    expect(slice.continuingRun[1]).toBe(0);
  });

  it("missing arrays give no readings and drop every car's memory", () => {
    const slice = createLineProgressState();

    drive(slice, APPROACH);

    expect(stepReplayProgress(slice, { SessionTime: 101 } as TelemetryData)).toBeNull();
    expect(slice.lastProgress).toEqual([]);
    expect(slice.lastProgressConfirmed).toEqual([]);
    expect(slice.continuingRun).toEqual([]);
    expect(slice.lastReadSessionTime).toBeNull();
  });
});

describe("stepReplayProgress — readings", () => {
  it("reads a fraction a hair below zero as the line: the plain sum, continuing the car's run", () => {
    const slice = createLineProgressState();
    const progress = drive(slice, [...APPROACH, [7, 0.0], [7, -0.00004], [7, 0.0001]]);

    expect(progress.at(-2)).toBeCloseTo(6.99996, 10);
    expect(progress.at(-1)).toBeCloseTo(7.0001, 10);
    expect(slice.lastProgressConfirmed[0]).toBe(true);
  });

  it("reads -1 (not in the world) as no reading and drops the car's memory", () => {
    const slice = createLineProgressState();

    drive(slice, APPROACH);

    const readings = stepReplayProgress(slice, tick(101, [[-1, -1]]));

    expect(readings).toEqual([null]);
    expect(slice.lastProgress[0]).toBeUndefined();
    expect(slice.lastProgressConfirmed[0]).toBe(false);
    expect(slice.continuingRun[0]).toBe(0);
  });

  it("sizes the readings to the shorter array and forgets cars past it", () => {
    const slice = createLineProgressState();

    stepReplayProgress(
      slice,
      tick(100, [
        [3, 0.5],
        [4, 0.5],
        [5, 0.5],
      ]),
    );

    const narrower = {
      SessionTime: 100 + TICK_S,
      CarIdxLapCompleted: [3, 4, 5],
      CarIdxLapDistPct: [0.501, 0.501],
    } as TelemetryData;

    expect(stepReplayProgress(slice, narrower)).toEqual([3.501, 4.501]);
    expect(slice.lastProgress).toHaveLength(2);
    expect(slice.lastProgressConfirmed).toHaveLength(2);
    expect(slice.continuingRun).toHaveLength(2);
  });

  it("reads every car independently", () => {
    const slice = createLineProgressState();

    APPROACH.forEach(([lc, dp], k) => {
      stepReplayProgress(
        slice,
        tick(100 + k * TICK_S, [
          [lc, dp],
          [5, 0.5 + k * 0.001],
        ]),
      );
    });

    const last = stepReplayProgress(
      slice,
      tick(100 + APPROACH.length * TICK_S, [
        [7, 1.0],
        [5, 0.6],
      ]),
    );

    expect(last![0]).toBeCloseTo(7.0, 10);
    // Car 1 jumped 0.095 lap in a tick: no line disagreement, read as it stands.
    expect(last![1]).toBeCloseTo(5.6, 10);
  });
});

/** A live tick: per car its `[lapCompleted, lapDistPct]` and, when given, its `CarIdxTrackSurface`. */
function liveTick(
  sessionTime: number,
  cars: readonly (readonly [number, number])[],
  surfaces?: readonly number[],
): TelemetryData {
  return { ...tick(sessionTime, cars), ...(surfaces ? { CarIdxTrackSurface: [...surfaces] } : {}) } as TelemetryData;
}

/**
 * Steps one car through `readings` (`[lapCompleted, lapDistPct]`) as live
 * ticks one `TICK_S` apart, its surface `surface` (none when `undefined`), and
 * returns the car's reading after each.
 */
function driveLive(
  slice: LineProgressState,
  readings: readonly (readonly [number, number])[],
  options: { start?: number; surface?: number; policy?: CarProgressPolicy } = {},
): (number | null)[] {
  const { start = 100, surface, policy = LIVE_CAR_PROGRESS_POLICY } = options;

  return readings.map(([lc, dp], k) => {
    const telemetry = liveTick(start + k * TICK_S, [[lc, dp]], surface === undefined ? undefined : [surface]);

    return stepLiveProgress(slice, telemetry, runUnitsDirectly, policy)![0]!;
  });
}

/** The largest step between consecutive readings, `Infinity` across a hole. */
function largestStep(readings: readonly (number | null)[]): number {
  let largest = 0;

  for (let k = 1; k < readings.length; k++) {
    const [a, b] = [readings[k - 1], readings[k]];

    if (a === null || b === null) return Number.POSITIVE_INFINITY;

    largest = Math.max(largest, Math.abs(b - a));
  }

  return largest;
}

describe("stepLiveProgress — the policy", () => {
  it("defaults to the live policy: forward, a run of three, a hair below zero read as the line", () => {
    expect(LIVE_CAR_PROGRESS_POLICY).toEqual({ span: "forward", confirmRun: 3, readLapFraction: expect.any(Function) });
  });
});

describe("stepLiveProgress — confirmation by a run", () => {
  /** A first reading inside the band, three more continuing it, then the counter stepping a tick early. */
  const BAND_RUN_THEN_CROSSING: readonly (readonly [number, number])[] = [
    [6, 0.9994],
    [6, 0.9995],
    [6, 0.9996],
    [6, 0.9997],
    [7, 0.9998],
    [7, 0.0001],
  ];

  it("confirms a first reading inside the band after confirmRun continuing readings and corrects the crossing after it", () => {
    const slice = createLineProgressState();
    const readings = driveLive(slice, BAND_RUN_THEN_CROSSING);

    expect(readings.at(-2)).toBeCloseTo(6.9998, 10);
    expect(readings.at(-1)).toBeCloseTo(7.0001, 10);
    expect(largestStep(readings)).toBeLessThan(0.001);
  });

  it("leaves the crossing uncorrected under confirmRun 0 (the positive control)", () => {
    const slice = createLineProgressState();
    const readings = driveLive(slice, BAND_RUN_THEN_CROSSING, {
      policy: { ...LIVE_CAR_PROGRESS_POLICY, confirmRun: 0 },
    });

    expect(readings.at(-2)).toBeCloseTo(7.9998, 10);
    expect(largestStep(readings)).toBeGreaterThan(0.5);
  });

  it("confirms a run of 2 under confirmRun 2 and not under 3", () => {
    const shortRun: readonly (readonly [number, number])[] = [
      [6, 0.9995],
      [6, 0.9996],
      [6, 0.9997],
      [7, 0.9998],
    ];
    const under = (confirmRun: number): number | null =>
      driveLive(createLineProgressState(), shortRun, { policy: { ...LIVE_CAR_PROGRESS_POLICY, confirmRun } }).at(-1)!;

    expect(under(2)).toBeCloseTo(6.9998, 10);
    expect(under(3)).toBeCloseTo(7.9998, 10);
  });

  it("does not correct across a tick dated before the last read: live telemetry never rewinds", () => {
    const slice = createLineProgressState();

    driveLive(slice, BAND_RUN_THEN_CROSSING.slice(0, 4));

    const [back] = stepLiveProgress(slice, liveTick(100 + 2 * TICK_S, [[7, 0.9998]]))!;

    expect(back).toBeCloseTo(7.9998, 10);
    expect(slice.lastProgressConfirmed[0]).toBe(false);
    expect(slice.continuingRun[0]).toBe(0);
  });
});

describe("stepLiveProgress — readings", () => {
  it("reads a fraction a hair below zero as the line, continuing the car's readings", () => {
    const slice = createLineProgressState();
    const readings = driveLive(slice, [...APPROACH, [7, 0.0], [7, -0.00004], [7, 0.0001]]);

    expect(readings.at(-2)).toBeCloseTo(6.99996, 10);
    expect(largestStep(readings.slice(-3))).toBeLessThan(0.001);
    expect(slice.lastProgressConfirmed[0]).toBe(true);
  });

  it("reads -1 (not in the world) as no reading and drops the car's memory", () => {
    const slice = createLineProgressState();

    driveLive(slice, APPROACH, { surface: TrkLoc.OnTrack });

    const readings = stepLiveProgress(slice, liveTick(100 + APPROACH.length * TICK_S, [[-1, -1]], [TrkLoc.OnTrack]));

    expect(readings).toEqual([null]);
    expect(slice.lastProgress[0]).toBeUndefined();
    expect(slice.lastProgressConfirmed[0]).toBe(false);
  });
});

describe("stepLiveProgress — a tick with no finite SessionTime", () => {
  it.each([
    { label: "NaN", sessionTime: Number.NaN },
    { label: "missing", sessionTime: undefined },
  ])(
    "reads every car uncorrected, the plain sum, and leaves no previous tick to correct the next against ($label)",
    ({ sessionTime }) => {
      const slice = createLineProgressState();

      driveLive(slice, APPROACH);

      // The counter stepping a tick early, on a tick with no usable time.
      const telemetry = { ...liveTick(0, [[7, 0.99995]]), SessionTime: sessionTime } as TelemetryData;

      expect(stepLiveProgress(slice, telemetry)![0]).toBeCloseTo(7.99995, 10);
      expect(slice.lastReadSessionTime).toBeNull();

      // The next tick, though one tick after the last timed one, has nothing in span.
      const [next] = stepLiveProgress(slice, liveTick(100 + (APPROACH.length + 1) * TICK_S, [[7, 0.99998]]))!;

      expect(next).toBeCloseTo(7.99998, 10);
    },
  );

  it("positive control: the same crossing on a timed tick is corrected", () => {
    const slice = createLineProgressState();

    driveLive(slice, APPROACH);

    const [crossing] = stepLiveProgress(slice, liveTick(100 + APPROACH.length * TICK_S, [[7, 0.99995]]))!;

    expect(crossing).toBeCloseTo(6.99995, 10);
  });
});

describe("stepLiveProgress — a car before its first crossing (#1742, decision 1)", () => {
  /**
   * In the world with its counter at -1, confirmed by a run inside the band,
   * then the spec's sequence: -1/0.9998 → 0/0.9999 → 0/0.0002 → 0/0.0004, the
   * counter leading on the second tick.
   */
  const FIRST_CROSSING: readonly (readonly [number, number])[] = [
    [-1, 0.999],
    [-1, 0.9993],
    [-1, 0.9996],
    [-1, 0.9998],
    [0, 0.9999],
    [0, 0.0002],
    [0, 0.0004],
  ];
  /** Index of the spec's first tick, -1/0.9998. */
  const FIRST = 3;

  it("gives no reading before the crossing and continuous readings after it", () => {
    const slice = createLineProgressState();
    const readings = driveLive(slice, FIRST_CROSSING, { surface: TrkLoc.OnTrack });

    expect(readings.slice(0, FIRST + 1)).toEqual([null, null, null, null]);
    expect(slice.lastProgress[0]).toBeCloseTo(0.0004, 10);

    const after = readings.slice(FIRST + 1);

    expect(after[0]).toBeCloseTo(-0.0001, 10);
    expect(after[1]).toBeCloseTo(0.0002, 10);
    expect(after[2]).toBeCloseTo(0.0004, 10);
    expect(largestStep(after)).toBeLessThan(0.001);
  });

  it("keeps the memory, flagged, while the counter is -1", () => {
    const slice = createLineProgressState();

    driveLive(slice, FIRST_CROSSING.slice(0, FIRST + 1), { surface: TrkLoc.OnTrack });

    expect(slice.lastProgress[0]).toBeCloseTo(-0.0002, 10);
    expect(slice.lastProgressConfirmed[0]).toBe(true);
    expect(slice.continuingRun[0]).toBe(3);
  });

  it("corrects a counter that lags the wrap: its reading stays null until the counter steps", () => {
    const slice = createLineProgressState();
    const readings = driveLive(slice, [...FIRST_CROSSING.slice(0, FIRST + 1), [-1, 0.0001], [0, 0.0003]], {
      surface: TrkLoc.OnTrack,
    });

    expect(readings.at(-2)).toBeNull();
    expect(slice.lastProgress[0]).toBeCloseTo(0.0003, 10);
    expect(readings.at(-1)).toBeCloseTo(0.0003, 10);
  });

  it("on plain sums the same ticks jump a lap at the crossing (the positive control)", () => {
    const plain = FIRST_CROSSING.slice(FIRST + 1).map(([lc, dp]) => lc + dp);

    expect(largestStep(plain)).toBeGreaterThan(0.5);
  });

  for (const [label, readings, surface] of [
    ["a fraction of -1", [[-1, -1]], TrkLoc.OnTrack],
    ["a NotInWorld surface", [[-1, 0.9997]], TrkLoc.NotInWorld],
    ["no surface array", [[-1, 0.9997]], undefined],
  ] as const) {
    it(`keeps no memory for a counter of -1 with ${label}, so the crossing after it is not corrected`, () => {
      const slice = createLineProgressState();

      // Confirmed in the world first, then the tick under test, then the counter leading at the line.
      driveLive(slice, FIRST_CROSSING.slice(0, FIRST + 1), { surface: TrkLoc.OnTrack });

      const t = 100 + (FIRST + 1) * TICK_S;
      const [none] = stepLiveProgress(slice, liveTick(t, readings, surface === undefined ? undefined : [surface]))!;

      expect(none).toBeNull();
      expect(slice.lastProgress[0]).toBeUndefined();
      expect(slice.lastProgressConfirmed[0]).toBe(false);

      const [crossing] = stepLiveProgress(slice, liveTick(t + TICK_S, [[0, 0.9999]], [TrkLoc.OnTrack]))!;

      expect(crossing).toBeCloseTo(0.9999, 10);
    });
  }

  it("on a replay too: the replay step keeps the same memory through the shared loop", () => {
    const slice = createLineProgressState();
    const readings = FIRST_CROSSING.map(
      ([lc, dp], k) => stepReplayProgress(slice, liveTick(100 + k * TICK_S, [[lc, dp]], [TrkLoc.OnTrack]))![0]!,
    );

    expect(readings.slice(0, FIRST + 1)).toEqual([null, null, null, null]);
    expect(readings[FIRST + 1]).toBeCloseTo(-0.0001, 10);
  });
});

describe("stepLiveProgress — a car whose unit throws (#1742)", () => {
  /** A runner like the translator's `steps.runUnit`: it catches a unit's throw and reports it failed. */
  const catching: UnitRunner = (emit, unit) => {
    try {
      unit(emit);

      return true;
    } catch {
      return false;
    }
  };
  /** The live policy, except that reading car 1's fraction of 0.51 throws: a unit throw the plain sum does not share. */
  const throwingOn051: CarProgressPolicy = {
    ...LIVE_CAR_PROGRESS_POLICY,
    readLapFraction: (value) => {
      if (value === 0.51) throw new Error("odd reading");

      return LIVE_CAR_PROGRESS_POLICY.readLapFraction(value);
    },
  };
  const cars = (k: number): [number, number][] => [
    [6, 0.9995 + k * 0.0001],
    [5, 0.5 + k * 0.001],
  ];

  /** Runs the approach under `policy`, then the tick on which car 0 disagrees and car 1's unit throws. */
  function brokenTick(
    step: typeof stepLiveProgress,
    policy: CarProgressPolicy,
  ): { slice: LineProgressState; readings: (number | null)[]; t: number } {
    const slice = createLineProgressState();

    APPROACH.forEach((_, k) => step(slice, tick(100 + k * TICK_S, cars(k)), catching, policy));

    const t = 100 + APPROACH.length * TICK_S;
    const readings = step(
      slice,
      tick(t, [
        [7, 0.9999],
        [5, 0.51],
      ]),
      catching,
      policy,
    )!;

    return { slice, readings, t };
  }

  it("reads that car as the plain sum, as on a tick the whole step threw on, and drops its memory", () => {
    const { slice, readings, t } = brokenTick(stepLiveProgress, throwingOn051);

    // Car 0 is still corrected; car 1 is the plain sum, not absent.
    expect(readings[0]).toBeCloseTo(6.9999, 10);
    expect(readings[1]).toBeCloseTo(5.51, 10);
    // The memory is still dropped: the car's next reading is a first one.
    expect(slice.lastProgress[1]).toBeUndefined();
    expect(slice.lastProgressConfirmed[1]).toBe(false);
    expect(slice.continuingRun[1]).toBe(0);
    expect(slice.lastReadSessionTime).toBe(t);
  });

  it("positive control: the replay step reads the same throw as no reading", () => {
    const { readings } = brokenTick(stepReplayProgress, { ...throwingOn051, span: "both" });

    expect(readings[0]).toBeCloseTo(6.9999, 10);
    expect(readings[1]).toBeNull();
  });

  it("leaves the car with no reading when its fallback throws too, and every other car keeps its own", () => {
    const slice = createLineProgressState();

    APPROACH.forEach((_, k) => stepLiveProgress(slice, tick(100 + k * TICK_S, cars(k)), catching));

    const t = 100 + APPROACH.length * TICK_S;
    const broken = tick(t, [
      [7, 0.9999],
      [5, 0.51],
    ]);

    Object.defineProperty(broken.CarIdxLapDistPct as number[], 1, {
      get() {
        throw new Error("odd telemetry");
      },
    });

    const readings = stepLiveProgress(slice, broken, catching)!;

    expect(readings[0]).toBeCloseTo(6.9999, 10);
    expect(readings[1]).toBeNull();
    expect(slice.lastReadSessionTime).toBe(t);
  });
});
