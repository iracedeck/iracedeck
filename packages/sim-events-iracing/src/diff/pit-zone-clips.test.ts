/** Unit tests for the memory of cars clipping the pit approach zone (issue #1728). */
import { describe, expect, it } from "vitest";

import { createPitZoneClips, recordPitZoneClips } from "./pit-zone-clips.js";

const PLAYER = 0;

describe("recordPitZoneClips (#1728)", () => {
  it("settles on one clip by the player", () => {
    const memory = createPitZoneClips();

    recordPitZoneClips(memory, [PLAYER], PLAYER);

    expect(memory.clipped).toBe(true);
  });

  it("settles on two different rivals, not on one rival twice", () => {
    const memory = createPitZoneClips();

    recordPitZoneClips(memory, [3], PLAYER);
    recordPitZoneClips(memory, [3], PLAYER);
    expect(memory.clipped).toBe(false);

    recordPitZoneClips(memory, [5], PLAYER);
    expect(memory.clipped).toBe(true);
  });

  it("stays settled", () => {
    const memory = createPitZoneClips();

    recordPitZoneClips(memory, [3, 5], PLAYER);
    recordPitZoneClips(memory, [], PLAYER);

    expect(memory.clipped).toBe(true);
  });
});
