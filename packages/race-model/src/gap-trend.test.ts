import { describe, expect, it } from "vitest";

import { classifyTrendChain, createTrendChain, resetTrendChain, updateTrendChain } from "./gap-trend.js";

/** A chain fed `count` checkpoints from progress 5, the gap changing by `perLap` seconds a lap. */
function fed(count: number, perLap: number) {
  const chain = createTrendChain();

  for (let i = 0; i < count; i++) updateTrendChain(chain, 5 + i * 0.02, 10 + i * 0.02 * perLap);

  return chain;
}

describe("the display trend", () => {
  it("reads nothing until it has five rates, then the direction", () => {
    expect(classifyTrendChain(fed(5, -1))).toBeNull();
    expect(classifyTrendChain(fed(6, -1))).toBe("closing");
    expect(classifyTrendChain(fed(6, 1))).toBe("opening");
    expect(classifyTrendChain(fed(6, 0.1))).toBe("steady");
  });

  it("starts again after a step backwards or a wide one", () => {
    for (const progress of [4.5, 5.5]) {
      const chain = fed(8, -1);

      updateTrendChain(chain, progress, 9);
      expect(chain).toEqual({ lastCheckpoint: { progress, gapSeconds: 9 }, ema: null, samples: 0 });
    }
  });

  it("ignores the same checkpoint again and skips an absurd rate", () => {
    const chain = fed(8, -1);
    const before = structuredClone(chain);

    updateTrendChain(chain, chain.lastCheckpoint!.progress, 3);
    expect(chain).toEqual(before);

    updateTrendChain(chain, chain.lastCheckpoint!.progress + 0.02, 3);
    expect(chain.ema).toBe(before.ema);
    expect(chain.samples).toBe(before.samples);
  });

  it("lets a caller allow a faster rate, counted as the ordinary bound", () => {
    const chain = createTrendChain();

    updateTrendChain(chain, 5, 10, 100);
    updateTrendChain(chain, 5.02, 9, 100);
    expect(chain.ema).toBe(-20);
  });

  it("clears in place", () => {
    const chain = fed(8, -1);

    resetTrendChain(chain);
    expect(chain).toEqual(createTrendChain());
  });
});
