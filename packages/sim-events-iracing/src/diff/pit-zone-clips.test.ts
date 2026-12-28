/** Unit tests for the memory of cars clipping the pit approach zone (issue #1728). */
import { describe, expect, it } from "vitest";

import { createPitZoneClips, recordPitZoneClips } from "./pit-zone-clips.js";

const PLAYER = 0;
const TRACK = 202;

describe("recordPitZoneClips (#1728)", () => {
  it("settles on one clip by the player", () => {
    const memory = createPitZoneClips();

    recordPitZoneClips(memory, [PLAYER], PLAYER, TRACK, "unknown");

    expect(memory.clipped).toBe(true);
  });

  it("settles on two different rivals, not on one rival twice", () => {
    const memory = createPitZoneClips();

    recordPitZoneClips(memory, [3], PLAYER, TRACK, "unknown");
    recordPitZoneClips(memory, [3], PLAYER, TRACK, "unknown");
    expect(memory.clipped).toBe(false);

    recordPitZoneClips(memory, [5], PLAYER, TRACK, "unknown");
    expect(memory.clipped).toBe(true);
  });

  it("stays settled", () => {
    const memory = createPitZoneClips();

    recordPitZoneClips(memory, [3, 5], PLAYER, TRACK, "unknown");
    recordPitZoneClips(memory, [], PLAYER, TRACK, "unknown");

    expect(memory.clipped).toBe(true);
  });

  it("starts over at another track, and not while the track is unknown", () => {
    const memory = createPitZoneClips();

    recordPitZoneClips(memory, [PLAYER], PLAYER, null, "unknown");
    recordPitZoneClips(memory, [], PLAYER, TRACK, "unknown");
    recordPitZoneClips(memory, [], PLAYER, null, "unknown");
    expect(memory.clipped).toBe(true);

    recordPitZoneClips(memory, [3], PLAYER, TRACK + 1, "unknown");
    expect(memory).toEqual({ trackId: TRACK + 1, clipped: false, rivals: [3] });
  });

  it("takes no clip from the player well below their usual speed, and still a rival's beside it (#2066)", () => {
    const memory = createPitZoneClips();

    recordPitZoneClips(memory, [PLAYER, 3], PLAYER, TRACK, "slow");
    expect(memory).toMatchObject({ clipped: false, rivals: [3] });

    recordPitZoneClips(memory, [PLAYER], PLAYER, TRACK, "usual");
    expect(memory.clipped).toBe(true);
  });
});
