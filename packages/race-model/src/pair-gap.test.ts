import { describe, expect, it } from "vitest";

import { createGapStabilityState, stepGapStability } from "./gap-stability.js";
import { appendProgressSample, type ProgressTrace } from "./gap-utils.js";
import { GAP_ETA_LEADER_CRAWL_MPS, readPairGap, readRoadGap } from "./pair-gap.js";

describe("readPairGap (issues #1285, #1274)", () => {
  const TRACK_M = 4000;
  const LEADER = 1;
  const CHASER = 0;

  /** A trace of a car moving at `rate` laps/s, sampled every half second from t0 to t1 (inclusive), at `atT1` progress at t1. */
  function trace(rate: number, atT1: number, t0: number, t1: number): { progress: number; time: number }[] {
    const samples: { progress: number; time: number }[] = [];

    for (let t = t0; t <= t1 + 1e-9; t += 0.5) samples.push({ progress: atT1 - rate * (t1 - t), time: t });

    return samples;
  }

  /** The chaser at 40 m/s (0.01 lap/s) at progress 5.39; the leader `aheadM` metres up the road at `leaderMps`. */
  function pair(leaderMps: number, aheadM: number): { traces: (ProgressTrace | undefined)[]; leaderAt: number } {
    const leaderAt = 5.39 + aheadM / TRACK_M;
    const traces: (ProgressTrace | undefined)[] = [];

    traces[CHASER] = trace(0.01, 5.39, 90, 110);
    traces[LEADER] = trace(leaderMps / TRACK_M, leaderAt, 90, 110);

    return { traces, leaderAt };
  }

  it("reads the chaser's ETA behind a crawling leader — a stopped-ish car 30 m up the road is 0.75 s away, not 6 s", () => {
    const { traces, leaderAt } = pair(5, 30);
    const reading = readPairGap(traces, LEADER, leaderAt, CHASER, 5.39, 110, TRACK_M);

    expect(reading.etaReading).toBe(true);
    expect(reading.gapSeconds).toBeCloseTo(0.75, 5);
  });

  it("keeps the crossing time for a slower leader above the crawl bar", () => {
    // 15 m/s is under half the chaser's 40 m/s but above the crawl bar.
    expect(15).toBeGreaterThan(GAP_ETA_LEADER_CRAWL_MPS);
    const { traces, leaderAt } = pair(15, 70);
    const reading = readPairGap(traces, LEADER, leaderAt, CHASER, 5.39, 110, TRACK_M);

    expect(reading.etaReading).toBe(false);
    expect(reading.gapSeconds).toBeCloseTo(70 / 15, 5);
  });

  it("keeps the crossing time for two cars at the same pace", () => {
    const { traces, leaderAt } = pair(40, 100);
    const reading = readPairGap(traces, LEADER, leaderAt, CHASER, 5.39, 110, TRACK_M);

    expect(reading).toEqual({ gapSeconds: expect.closeTo(2.5, 5), etaReading: false });
  });

  it("never engages the regime without a usable track length", () => {
    const { traces, leaderAt } = pair(5, 30);

    for (const length of [null, 0, Number.NaN]) {
      const reading = readPairGap(traces, LEADER, leaderAt, CHASER, 5.39, 110, length);

      expect(reading.etaReading).toBe(false);
      expect(reading.gapSeconds).toBeCloseTo(6, 5);
    }
  });

  it("is null when the leader's trace does not cover the chaser and the regime does not engage", () => {
    const traces: (ProgressTrace | undefined)[] = [];

    traces[CHASER] = trace(0.01, 5.39, 90, 110);

    expect(readPairGap(traces, LEADER, 5.4, CHASER, 5.39, 110, TRACK_M)).toEqual({
      gapSeconds: null,
      etaReading: false,
    });
  });
});

describe("readRoadGap (issues #1515, #1981)", () => {
  /** A car at 0.01 lap/s on a scale of its own, at `atNow` when the clock reads 110. */
  const car = (atNow: number) => ({
    progress: atNow,
    trace: [90, 95, 100, 105, 110].map((time) => ({ progress: atNow - 0.01 * (110 - time), time })),
  });

  it("reads the crossing time between cars whose lap counts have nothing to do with each other", () => {
    // 0.05 lap apart on the road, the leader counted a lap down.
    expect(readRoadGap(car(3.02), car(3.97), 0.05, 110, 4000)).toEqual({
      gapSeconds: expect.closeTo(5, 5),
      etaReading: false,
    });
  });

  it("is null when the leader's trace does not reach back to the chaser", () => {
    expect(readRoadGap(car(3.02), car(3.5), 0.5, 110, 4000).gapSeconds).toBeNull();
  });
});

describe("a car closer than one step of the trace (issue #2133)", () => {
  const SPEED = 60;

  /** Two cars `apartM` metres apart at 60 m/s, read `perSecond` times a second for 20 s. */
  function follow(perSecond: number, trackM: number, apartM: number) {
    const traces: ProgressTrace[] = [[], []];
    const sides = { race: createGapStabilityState().ahead, road: createGapStabilityState().ahead };
    const seen = { race: [] as (number | null)[], road: [] as (number | null)[] };
    const held = { race: true, road: true };
    const separation = apartM / trackM;

    for (let i = 0; i <= 20 * perSecond; i++) {
      const time = 100 + i / perSecond;
      const chaser = 5.3 + (SPEED * i) / perSecond / trackM;
      const leader = chaser + separation;

      appendProgressSample(traces[0]!, chaser, time);
      appendProgressSample(traces[1]!, leader, time);

      // The leader's trace has to reach back to where the chaser is.
      if (i < perSecond) continue;

      const gaps = {
        race: readPairGap(traces, 1, leader, 0, chaser, time, trackM).gapSeconds,
        road: readRoadGap(
          { trace: traces[1], progress: leader },
          { trace: traces[0], progress: chaser },
          separation,
          time,
          trackM,
        ).gapSeconds,
      };

      for (const kind of ["race", "road"] as const) {
        const holds = stepGapStability(sides[kind], gaps[kind], time);

        seen[kind].push(gaps[kind]);

        if (i >= 2 * perSecond && !holds) held[kind] = false;
      }
    }

    return { seen, held };
  }

  it.each([
    [5, 2607],
    [60, 2607],
    [5, 7004],
    [60, 7004],
  ])("has a steady gap at every reading, %d a second on a %d m lap", (perSecond, trackM) => {
    for (const apartM of [0, 1, 5, 13]) {
      const { seen, held } = follow(perSecond, trackM, apartM);

      for (const gap of [...seen.race, ...seen.road]) expect(gap).toBeCloseTo(apartM / SPEED, 5);

      expect(held).toEqual({ race: true, road: true });
    }
  });

  it.each([5, 60])("does not count a stop of both cars as gap, at %d readings a second", (perSecond) => {
    const trackM = 7004;
    const apartM = 5;
    let blank = 0;

    // How far past its last sample the leader stops depends on the speed it came with.
    for (const pace of [17, 18, 19, 20, 21, 22, 23]) {
      const traces: ProgressTrace[] = [[], []];
      let chaserM = 35_000;
      let speed = pace;

      for (let i = 0; i <= 45 * perSecond; i++) {
        const t = i / perSecond;

        // Braking from 10 s, standing until 29 s.
        if (t > 10 && t <= 29) speed = Math.max(0, speed - 5 / perSecond);
        else if (t > 29) speed = Math.min(pace, speed + 5 / perSecond);

        chaserM += speed / perSecond;

        const chaser = chaserM / trackM;
        const leader = (chaserM + apartM) / trackM;

        appendProgressSample(traces[0]!, chaser, t);
        appendProgressSample(traces[1]!, leader, t);

        const lastSample = traces[1]!.at(-1)!.progress;

        if (t > 19 && t <= 29 && chaser > lastSample) {
          expect(readPairGap(traces, 1, leader, 0, chaser, t, trackM).gapSeconds).toBeNull();
          expect(readPairGap(traces, 1, leader, 0, chaser, t, null).gapSeconds).toBeNull();
          blank++;
        }
      }
    }

    expect(blank).toBeGreaterThan(0);
  });

  it("does not count a stop as gap for a leader seen for only two seconds", () => {
    const traces: ProgressTrace[] = [[], []];

    appendProgressSample(traces[1]!, 5, 100);
    appendProgressSample(traces[1]!, 5.001, 100.2);

    expect(readPairGap(traces, 1, 5.001, 0, 5.0005, 102, 7004).gapSeconds).toBeNull();
  });

  it("stops reading the gap within two seconds of a hard stop, before the leader's average speed shows it", () => {
    const traces: ProgressTrace[] = [[], []];

    // 50 m/s up to 100 s, then half a step of the trace further and still.
    for (let t = 90; t <= 100; t += 0.5) {
      appendProgressSample(traces[0]!, 5 + ((t - 100) * 50 - 5) / 7000, t);
      appendProgressSample(traces[1]!, 5 + ((t - 100) * 50) / 7000, t);
    }

    const at = (time: number) => readPairGap(traces, 1, 5 + 7 / 7000, 0, 5 + 2 / 7000, time, 7000).gapSeconds;

    expect(at(100.1)).toBeCloseTo(0.0714, 3);
    expect(at(102)).toBeNull();
  });
});
