/**
 * The replay order across the start/finish line against what iRacing reported
 * (issue #1682): windows of a saved replay, camera on car 6, around the nine
 * ticks where the raw lap-progress ranking made the camera car blink
 * P5 → P6 → P5 — car 4's crossing on pit road among them — and one rewind in
 * which four cars cross the line backwards. Through the replay step and the
 * canonical order no car changes rank for a few ticks and back.
 *
 * The eight forward windows are also stepped as live ticks through the live
 * line-progress step (issue #1742; the rewind window is left out, since live
 * never rewinds): none of the nine crossings is a discontinuity in its
 * readings. These are replay frames read as live ones, so they prove the rule,
 * not how often live telemetry disagrees.
 */
import { calculateRacePositions, type TelemetryData } from "@iracedeck/iracing-sdk";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { calculateCanonicalRacePositions } from "../../race-order.js";
import { createInitialState, createLineProgressState } from "../../state.js";
import { runUnitsDirectly } from "../../tick-steps.js";
import {
  CAR_PROGRESS_LINE_MAX_TICK_STEP,
  type CarProgressPolicy,
  LIVE_CAR_PROGRESS_POLICY,
  plainCarProgress,
} from "../car-progress.js";
import { REPLAY_CAR_PROGRESS_POLICY, stepLiveProgress, stepReplayProgress } from "../line-progress.js";

type Tick = TelemetryData & {
  sessionTime: number;
  ReplayFrameNum: number;
  CamCarIdx: number;
  CarIdxLapCompleted: number[];
  CarIdxLapDistPct: number[];
};

type Fixture = { source: string; windows: Tick[][] };

const fixture = JSON.parse(
  readFileSync(new URL("./replay-order-line-20261110.json", import.meta.url), "utf-8"),
) as Fixture;

/** The replay frames the raw ranking blinked the camera car on, the first being car 4's pit-lane crossing. */
const BLINK_FRAMES = [113102, 111209, 111240, 111352, 111617, 111872, 111877, 111905, 111941];

/** The longest rank change, in ticks, that counts as a blink rather than a pass. */
const MAX_BLINK_TICKS = 4;

const CAMERA_CAR = 6;
const CAR_COUNT = 29;
/** The window that rewinds: every other one plays forwards. */
const REWIND_WINDOW = 1;

/** Each blink frame's crossing car, from the fixture README: the car whose counter stepped early there. */
const CROSSINGS: readonly (readonly [frame: number, car: number])[] = [
  [113102, 4],
  [111209, 27],
  [111240, 8],
  [111352, 21],
  [111617, 2],
  [111872, 17],
  [111877, 28],
  [111905, 5],
  [111941, 23],
];

/** The live lap-fraction test before #1742: finite and non-negative. */
const nonNegativeFraction = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;

/** The live policy before #1742, for the positive control: forward, no run, a `>= 0` fraction. */
const OLD_LIVE_POLICY: CarProgressPolicy = { span: "forward", confirmRun: 0, readLapFraction: nonNegativeFraction };

/** A tick as the translator receives it: the capture's `sessionTime` is the telemetry's `SessionTime`. */
const telemetryOf = (tick: Tick): TelemetryData => ({ ...tick, SessionTime: tick.sessionTime }) as TelemetryData;

/** Every window's order, tick by tick: raw, or through the replay step against one state kept across windows. */
function rawOrders(window: readonly Tick[]): number[][] {
  return window.map((tick) => calculateRacePositions(telemetryOf(tick)));
}

function replayOrders(policy: CarProgressPolicy = REPLAY_CAR_PROGRESS_POLICY): number[][][] {
  const state = createInitialState();

  return fixture.windows.map((window) =>
    window.map((tick) => {
      const telemetry = telemetryOf(tick);
      const progress = stepReplayProgress(state.replayProgress, telemetry, runUnitsDirectly, policy);

      return calculateCanonicalRacePositions(
        state,
        telemetry,
        null,
        true,
        progress === null ? null : { source: "replay", progress },
      ).positions;
    }),
  );
}

/** Every car's blinks through the replay step under `policy`, as `car <n> at <frame>`. */
function allBlinks(policy: CarProgressPolicy = REPLAY_CAR_PROGRESS_POLICY): string[] {
  const orders = replayOrders(policy);
  const found: string[] = [];

  for (let car = 0; car < CAR_COUNT; car++) {
    fixture.windows.forEach((w, i) => {
      for (const frame of blinks(w, orders[i]!, car)) found.push(`car ${car} at ${frame}`);
    });
  }

  return found;
}

/** The frames on which a car's rank left its value and came back within {@link MAX_BLINK_TICKS} ticks. */
function blinks(window: readonly Tick[], orders: readonly number[][], car: number): number[] {
  const frames: number[] = [];

  for (let k = 1; k < orders.length; k++) {
    const before = orders[k - 1]![car];

    if (orders[k]![car] === before) continue;

    for (let len = 1; len <= MAX_BLINK_TICKS && k + len < orders.length; len++) {
      if (orders[k + len]![car] === before) {
        frames.push(window[k]!.ReplayFrameNum);
        break;
      }
    }
  }

  return frames;
}

describe("replay-order-line-20261110 fixture", () => {
  it("is nine windows of replay ticks, the camera on car 6 throughout", () => {
    expect(fixture.windows).toHaveLength(9);
    expect(fixture.windows.flat()).toHaveLength(142);

    for (const tick of fixture.windows.flat()) {
      expect(tick.CamCarIdx).toBe(CAMERA_CAR);
      expect(tick.CarIdxLapCompleted).toHaveLength(CAR_COUNT);
      expect(tick.CarIdxLapDistPct).toHaveLength(CAR_COUNT);
    }
  });

  it("plays forwards through every blink and rewinds 0.2 s a tick in the rewind window, each pausing a tick now and then", () => {
    const steps = (w: readonly Tick[]): number[] => w.slice(1).map((tick, k) => tick.sessionTime - w[k]!.sessionTime);
    const forward = fixture.windows.filter((_, i) => i !== REWIND_WINDOW).flatMap(steps);
    const rewind = steps(fixture.windows[REWIND_WINDOW]!);

    expect(forward.every((d) => d >= 0 && d < 0.1)).toBe(true);
    expect(forward.some((d) => d === 0)).toBe(true);
    expect(rewind.every((d) => d === 0 || (d > -0.21 && d < -0.19))).toBe(true);
    expect(rewind.some((d) => d === 0)).toBe(true);
  });

  it("rewind window: four cars' lap counts step back across the line, the arrays agreeing on every tick", () => {
    const window = fixture.windows[REWIND_WINDOW]!;
    const crossed: number[] = [];

    for (let k = 1; k < window.length; k++) {
      for (let car = 0; car < CAR_COUNT; car++) {
        const before = window[k - 1]!;
        const after = window[k]!;

        if (after.CarIdxLapCompleted[car]! < before.CarIdxLapCompleted[car]!) {
          crossed.push(car);
          // Rewinding across the line, the sum stays continuous: no disagreement to correct.
          const sumBefore = before.CarIdxLapCompleted[car]! + before.CarIdxLapDistPct[car]!;
          const sumAfter = after.CarIdxLapCompleted[car]! + after.CarIdxLapDistPct[car]!;

          expect(Math.abs(sumAfter - sumBefore)).toBeLessThan(0.01);
        }
      }
    }

    expect(crossed).toEqual([23, 5, 28, 17]);
  });

  it("raw: the camera car blinks at exactly the nine frames (the positive control)", () => {
    const frames = fixture.windows.flatMap((w) => blinks(w, rawOrders(w), CAMERA_CAR));

    expect(frames.sort()).toEqual([...BLINK_FRAMES].sort());
  });

  it("raw: car 4 reads a fraction a hair below zero the tick after its pit-lane crossing", () => {
    const window = fixture.windows[0]!;
    const k = window.findIndex((tick) => tick.ReplayFrameNum === 113102);

    expect(window[k]!.CarIdxLapCompleted[4]).toBe(7);
    expect(window[k + 1]!.CarIdxLapDistPct[4]).toBeLessThan(0);
    expect(window[k + 1]!.CarIdxLapDistPct[4]).toBeGreaterThan(-0.001);
    // A `>= 0` test reads no fraction there, so it drops the car for that tick.
    expect(nonNegativeFraction(window[k + 1]!.CarIdxLapDistPct[4])).toBeNull();
  });

  it("through the replay step: the camera car never blinks", () => {
    const orders = replayOrders();
    const frames = fixture.windows.flatMap((w, i) => blinks(w, orders[i]!, CAMERA_CAR));

    expect(frames).toEqual([]);
  });

  it("through the replay step: no car changes rank for one to four ticks and back", () => {
    expect(allBlinks()).toEqual([]);
  });

  it("without the run of three, nothing confirms a crossing car read inside the band from its window's start: all nine blink again", () => {
    const noRun = replayOrders({ ...REPLAY_CAR_PROGRESS_POLICY, confirmRun: 0 });
    const frames = fixture.windows.flatMap((w, i) => blinks(w, noRun[i]!, CAMERA_CAR));

    expect(frames.sort()).toEqual([...BLINK_FRAMES].sort());
  });

  it("with the old live >= 0 fraction test, car 4 drops out for the tick it reads below zero and two cars move up", () => {
    const liveFraction = { ...REPLAY_CAR_PROGRESS_POLICY, readLapFraction: nonNegativeFraction };

    expect(allBlinks(liveFraction)).toEqual(["car 4 at 113103", "car 12 at 113103", "car 26 at 113103"]);
  });

  it("through the replay step: car 4 stays ranked across the tick its fraction reads below zero", () => {
    const orders = replayOrders();
    const window = fixture.windows[0]!;
    const k = window.findIndex((tick) => tick.ReplayFrameNum === 113102);

    expect(orders[0]![k + 1]![4]).toBeGreaterThan(0);
    expect(orders[0]![k + 1]![4]).toBe(orders[0]![k + 2]![4]);
  });
});

/** The forward windows, each with its index in the fixture. */
const FORWARD_WINDOWS = fixture.windows.map((w, i) => [w, i] as const).filter(([, i]) => i !== REWIND_WINDOW);

/**
 * Every forward window's readings, tick by tick, stepped as live ticks
 * through `stepLiveProgress` under `policy`, against one slice kept across
 * the windows (the forward span breaks its chain between them), keyed by the
 * window's index in the fixture.
 */
function liveReadings(policy: CarProgressPolicy = LIVE_CAR_PROGRESS_POLICY): Map<number, (number | null)[][]> {
  const slice = createLineProgressState();

  return new Map(
    FORWARD_WINDOWS.map(([w, i]) => [
      i,
      w.map((tick) => stepLiveProgress(slice, telemetryOf(tick), runUnitsDirectly, policy)!),
    ]),
  );
}

/** Every forward window's plain sums, tick by tick (`plainCarProgress`), keyed like {@link liveReadings}. */
function plainReadings(): Map<number, (number | null)[][]> {
  return new Map(
    FORWARD_WINDOWS.map(([w, i]) => [
      i,
      w.map((tick) => tick.CarIdxLapCompleted.map((_, car) => plainCarProgress(telemetryOf(tick), car))),
    ]),
  );
}

/**
 * The largest step a car's readings take from two ticks before its crossing
 * frame to two after it (`Infinity` across a hole): a crossing read as the
 * continuous motion it is steps no more than a tick's travel.
 */
function stepAroundCrossing(readings: Map<number, (number | null)[][]>, frame: number, car: number): number {
  const i = fixture.windows.findIndex((w) => w.some((tick) => tick.ReplayFrameNum === frame));
  const k = fixture.windows[i]!.findIndex((tick) => tick.ReplayFrameNum === frame);
  const series = readings
    .get(i)!
    .slice(k - 2, k + 3)
    .map((r) => r[car] ?? null);
  let largest = 0;

  for (let j = 1; j < series.length; j++) {
    const [a, b] = [series[j - 1], series[j]];

    if (a === null || b === null) return Number.POSITIVE_INFINITY;

    largest = Math.max(largest, Math.abs(b - a));
  }

  return largest;
}

describe("replay-order-line-20261110 fixture — the forward windows as live ticks (#1742)", () => {
  it("names a crossing car for every blink frame, and the crossing lies inside a forward window", () => {
    expect(CROSSINGS.map(([frame]) => frame).sort()).toEqual([...BLINK_FRAMES].sort());

    for (const [frame] of CROSSINGS) {
      expect(FORWARD_WINDOWS.some(([w]) => w.some((tick) => tick.ReplayFrameNum === frame))).toBe(true);
    }
  });

  it("on plain sums every one of the nine crossings jumps (the positive control)", () => {
    const plain = plainReadings();

    for (const [frame, car] of CROSSINGS) {
      expect(stepAroundCrossing(plain, frame, car), `car ${car} at ${frame}`).toBeGreaterThan(0.5);
    }
  });

  it("through the live step none of the nine crossings is a discontinuity, car 4's pit-lane crossing included", () => {
    const live = liveReadings();

    for (const [frame, car] of CROSSINGS) {
      expect(stepAroundCrossing(live, frame, car), `car ${car} at ${frame}`).toBeLessThanOrEqual(
        CAR_PROGRESS_LINE_MAX_TICK_STEP,
      );
    }
  });

  it("through the live step no car's readings jump or blink out anywhere in the forward windows", () => {
    const live = liveReadings();
    const breaks: string[] = [];

    for (const [w, i] of FORWARD_WINDOWS) {
      const readings = live.get(i)!;

      for (let car = 0; car < CAR_COUNT; car++) {
        for (let k = 1; k < w.length; k++) {
          const [a, b] = [readings[k - 1]![car] ?? null, readings[k]![car] ?? null];

          if (a === null && b === null) continue;

          if (a === null || b === null || Math.abs(b - a) > CAR_PROGRESS_LINE_MAX_TICK_STEP) {
            breaks.push(`car ${car} at ${w[k]!.ReplayFrameNum}`);
          }
        }
      }
    }

    expect(breaks).toEqual([]);
  });

  it("under the old live policy (no run, >= 0) car 4's pit-lane crossing still jumps (the positive control)", () => {
    expect(stepAroundCrossing(liveReadings(OLD_LIVE_POLICY), 113102, 4)).toBeGreaterThan(0.5);
  });
});
