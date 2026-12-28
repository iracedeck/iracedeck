import { createPitZoneMemory, loadPitZoneMemory, type PitLaneTrackIdentity } from "@iracedeck/track-data";
import { describe, expect, it, vi } from "vitest";

import { diffPitZoneClips, type PitZoneClipContext } from "./pit-zone-clips.js";

const NOW = Date.parse("2026-12-27T10:00:00.000Z");
const TRACK: PitLaneTrackIdentity = {
  sim: "iracing",
  trackId: 202,
  trackName: "oranpark gp",
  trackConfigName: "",
  trackLength: "2.61 km",
  trackLengthM: 2610,
  trackVersion: null,
};
const CONTEXT: PitZoneClipContext = {
  playerCarIdx: 14,
  paceCars: new Set([0]),
  subSessionId: 900,
  sessionNum: 2,
  playerPace: "usual",
};

// What the clips add up to is tested in track-data, and the whole path in `pit-entry-pace.translator.test.ts`.
describe("diffPitZoneClips", () => {
  it("names the player and the others, and leaves out a pace car", () => {
    const memory = createPitZoneMemory();
    const emit = vi.fn();

    loadPitZoneMemory(memory, TRACK, null, NOW);
    diffPitZoneClips(
      memory,
      [
        { carIdx: 0, lap: 3, leftAt: NOW },
        { carIdx: 5, lap: 3, leftAt: NOW },
      ],
      CONTEXT,
      emit,
    );
    expect(memory).toMatchObject({ clipped: false, rivals: [5] });

    diffPitZoneClips(memory, [{ carIdx: 14, lap: 4, leftAt: NOW }], CONTEXT, emit);
    expect(emit.mock.calls.map(([{ data }]) => [data.clip.by, data.clip.carIdx])).toEqual([
      ["other", 5],
      ["player", 14],
    ]);
  });

  it("takes in nothing while the player's car is unknown", () => {
    const memory = createPitZoneMemory();
    const emit = vi.fn();

    loadPitZoneMemory(memory, TRACK, null, NOW);
    diffPitZoneClips(memory, [{ carIdx: 14, lap: 4, leftAt: NOW }], { ...CONTEXT, playerCarIdx: -1 }, emit);
    expect(memory.rivals).toEqual([]);
    expect(emit).not.toHaveBeenCalled();
  });

  it.each([{ subSessionId: null }, { sessionNum: null }])(
    "publishes nothing it can't tell the session of: %o",
    (gap) => {
      const memory = createPitZoneMemory();
      const emit = vi.fn();

      loadPitZoneMemory(memory, TRACK, null, NOW);
      diffPitZoneClips(memory, [{ carIdx: 14, lap: 4, leftAt: NOW }], { ...CONTEXT, ...gap }, emit);
      // It still settles the running session.
      expect(memory.clipped).toBe(true);
      expect(emit).not.toHaveBeenCalled();
    },
  );
});
