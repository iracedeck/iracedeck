import { describe, expect, it } from "vitest";

import {
  createLapRateChain,
  GAP_LAP_RATE_WINDOW_SAMPLES,
  type LapRateChain,
  readLapRate,
  resetLapRateChain,
  updateLapRateChain,
} from "./lap-rate.js";

const STEP = 0.02;

/** Checkpoints from lap 2 for `laps`, the gap read from `gapAt(progress)`. */
function fed(laps: number, gapAt: (progress: number) => number): LapRateChain {
  const chain = createLapRateChain();
  const count = Math.round(laps / STEP);

  for (let i = 0; i <= count; i++) updateLapRateChain(chain, 2 + i * STEP, gapAt(2 + i * STEP));

  return chain;
}

describe("the lap rate", () => {
  it("cancels what the pair gains and loses within a lap", () => {
    const swinging = (p: number): number => 5 + Math.sin(2 * Math.PI * p) - 0.7 * p;

    expect(readLapRate(fed(0.98, swinging))).toBeNull();
    expect(readLapRate(fed(1.5, swinging))).toBeCloseTo(-0.7, 6);
  });

  it("keeps a lap of history and the latest changes only", () => {
    const chain = fed(3, () => 5);

    expect(chain.history.length).toBeLessThanOrEqual(Math.round(1 / STEP) + 2);
    expect(chain.changes).toHaveLength(GAP_LAP_RATE_WINDOW_SAMPLES);
  });

  it("goes dark where the readings a lap back have a hole", () => {
    const chain = fed(0.2, () => 5);

    for (let p = 2.5; p < 3.3; p += STEP) updateLapRateChain(chain, p, 4);

    // 3.3 looks back at 2.3, inside the hole from 2.2 to 2.5.
    updateLapRateChain(chain, 3.3, 4);
    expect(readLapRate(chain)).toBeNull();
  });

  it("starts the changes again after a hole, though the readings a lap back are whole", () => {
    const chain = fed(1.3, () => 5);

    // Lap 3.3 to 3.5 unread; then four changes of -2 are too few to say.
    for (let i = 0; i < 4; i++) updateLapRateChain(chain, 3.5 + i * STEP, 3);

    expect(readLapRate(chain)).toBeNull();

    updateLapRateChain(chain, 3.58, 3);
    expect(readLapRate(chain)).toBeCloseTo(-2, 6);
  });

  it("starts again on a jump backwards, and ignores the same checkpoint again", () => {
    const chain = fed(1.5, () => 5);
    const before = structuredClone(chain);

    updateLapRateChain(chain, chain.history.at(-1)!.progress, 9);
    expect(chain).toEqual(before);

    updateLapRateChain(chain, 2.1, 9);
    expect(chain).toEqual({ history: [{ progress: 2.1, gapSeconds: 9 }], changes: [] });
  });

  it("skips an absurd change", () => {
    const chain = fed(1.5, () => 5);
    const before = [...chain.changes];

    updateLapRateChain(chain, chain.history.at(-1)!.progress + STEP, 50);
    expect(chain.changes).toEqual(before);
  });

  it("clears a full chain with new arrays and leaves an empty one as it is", () => {
    const chain = fed(1.5, () => 5);
    const { history, changes } = chain;

    resetLapRateChain(chain);
    expect(chain).toEqual(createLapRateChain());
    expect(history.length).toBeGreaterThan(0);
    expect(changes.length).toBeGreaterThan(0);

    const empty = chain.history;

    resetLapRateChain(chain);
    expect(chain.history).toBe(empty);
  });
});
