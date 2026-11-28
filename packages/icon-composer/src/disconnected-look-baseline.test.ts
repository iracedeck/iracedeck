import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { DISCONNECTED_LOOK_BASELINE_CASES } from "./disconnected-look-baseline.fixture-cases.js";
import { applyDisconnectedLook, disconnectedOverlay } from "./disconnected-look.js";
import { applyOverlays } from "./overlays.js";

/**
 * `applyDisconnectedLook`'s output, byte for byte, as the implementation before
 * #1813 gave it: the JSON was written by that revision's build over the inputs
 * in `disconnected-look-baseline.fixture-cases.ts`. #1813 moved the decode, the
 * canvas read and the insert into `applyOverlays`; with only the disconnected
 * overlay, nothing a key shows may change.
 */
const BASELINE = JSON.parse(
  readFileSync(new URL("./__fixtures__/disconnected-look-baseline.json", import.meta.url), "utf-8"),
) as Record<string, string>;

const CASES = Object.entries(DISCONNECTED_LOOK_BASELINE_CASES);

describe("applyDisconnectedLook baseline (#1813)", () => {
  it("has a recorded output for every case, and no stale one", () => {
    expect(Object.keys(BASELINE).sort()).toEqual(Object.keys(DISCONNECTED_LOOK_BASELINE_CASES).sort());
    expect(CASES.length).toBeGreaterThanOrEqual(20);
  });

  it("covers both decorated and unchanged inputs", () => {
    const decorated = CASES.filter(([name, input]) => BASELINE[name] !== input);

    expect(decorated.length).toBeGreaterThanOrEqual(10);
    expect(CASES.length - decorated.length).toBeGreaterThanOrEqual(5);
  });

  for (const [name, input] of CASES) {
    it(`is byte-identical to the baseline: ${name}`, () => {
      expect(applyDisconnectedLook(input)).toBe(BASELINE[name]);
    });

    it(`is the same as a one-builder applyOverlays call: ${name}`, () => {
      expect(applyOverlays(input, [disconnectedOverlay()])).toBe(BASELINE[name]);
    });
  }
});
