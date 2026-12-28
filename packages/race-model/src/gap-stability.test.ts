import { describe, expect, it } from "vitest";

import { createGapStabilityState, resetGapStability, stepGapStability } from "./gap-stability.js";

/** Feeds one gap a reading, `rate` readings a second, and returns the answers. */
function read(rate: number, gaps: readonly (number | null)[], side = createGapStabilityState().ahead): boolean[] {
  return gaps.map((gap, i) => stepGapStability(side, gap, 100 + i / rate));
}

describe("stepGapStability", () => {
  it("holds on the eleventh reading at 60 a second, ten steps after the first", () => {
    expect(
      read(
        60,
        Array.from({ length: 12 }, () => 2),
      ),
    ).toEqual([...Array(10).fill(false), true, true]);
  });

  it("holds on the second reading at 5 a second", () => {
    expect(read(5, [2, 2, 2])).toEqual([false, true, true]);
  });

  it("never holds on a bad reading, at either rate: it jumps on the way in and on the way back", () => {
    expect(read(5, [2.4, 2.4, 0.9, 2.4, 2.4])).toEqual([false, true, false, false, true]);

    const answers = read(60, [...Array(11).fill(2.4), 0.9, 0.9, ...Array(11).fill(2.4)]);

    expect(answers.slice(10, 14)).toEqual([true, false, false, false]);
    expect(answers.at(-1)).toBe(true);
  });

  it("holds on a gap that shrinks fast but evenly, as when the car ahead slows for the pits", () => {
    // Oran Park, 2026-12-25 at 656.8 s, read 5 times a second: over half a second a reading by the end.
    expect(read(5, [4.52, 4.33, 4.135, 3.762, 3.134, 2.5, 1.994, 1.247]).slice(1)).toEqual(Array(7).fill(true));
  });

  it("holds again on a gap that suddenly closes fast and evenly, once two steps agree", () => {
    for (const perSecond of [3, 4.5]) {
      const closing = Array.from({ length: 6 }, (_, i) => 12 - (perSecond * (i + 1)) / 5);

      expect(read(5, [12, 12, ...closing])).toEqual([false, true, false, false, true, true, true, true]);
    }
  });

  it("never holds on a bad reading slow enough to be a real approach", () => {
    expect(read(5, [2.4, 2.4, 1.6, 2.4, 2.4])).toEqual([false, true, false, false, true]);
  });

  it("starts again on a bad reading that arrives over two frames, at either rate", () => {
    for (const rate of [60, 5]) {
      const answers = read(rate, [...Array<number>(12).fill(2.4), 1.92, 0.95]);

      expect(answers.slice(-2)).toEqual([true, false]);
    }
  });

  it("starts again on a bad reading after a stall, whatever the last step before it was", () => {
    const side = createGapStabilityState().ahead;

    for (let i = 0; i < 12; i++) stepGapStability(side, 2, 100 + i / 60);

    expect(stepGapStability(side, 1.96, 100.2)).toBe(true);
    expect(stepGapStability(side, 0.9, 100.6)).toBe(false);
  });

  it("starts again after a hole in the readings, however well the next one fits", () => {
    const side = createGapStabilityState().ahead;

    stepGapStability(side, 2, 100);
    expect(stepGapStability(side, 2.01, 100.2)).toBe(true);
    expect(stepGapStability(side, 2.01, 103)).toBe(false);
    expect(stepGapStability(side, 2.01, 103.2)).toBe(true);
  });

  it("starts again after a missing gap", () => {
    expect(read(5, [2, 2, null, 2, 2])).toEqual([false, true, false, false, true]);
  });

  it("ignores the same positions read again: they add no time and change no answer", () => {
    const side = createGapStabilityState().ahead;

    stepGapStability(side, 2, 100);

    for (let i = 0; i < 20; i++) expect(stepGapStability(side, 2, 100)).toBe(false);

    expect(stepGapStability(side, 2, 100.2)).toBe(true);
    expect(stepGapStability(side, 2, 100.2)).toBe(true);
  });

  it("starts again when the clock goes back", () => {
    const side = createGapStabilityState().ahead;

    stepGapStability(side, 2, 100);
    expect(stepGapStability(side, 2, 100.2)).toBe(true);
    expect(stepGapStability(side, 2, 0)).toBe(false);
    expect(stepGapStability(side, 2, 0.1)).toBe(false);
    expect(stepGapStability(side, 2, 0.2)).toBe(true);
  });

  it("keeps the sides apart, and forgets one on reset", () => {
    const state = createGapStabilityState();

    stepGapStability(state.ahead, 2, 100);
    stepGapStability(state.behind, 3, 100);
    resetGapStability(state.ahead);

    expect(state.ahead).toEqual(createGapStabilityState().ahead);
    expect(state.behind.gapSeconds).toBe(3);
  });
});
