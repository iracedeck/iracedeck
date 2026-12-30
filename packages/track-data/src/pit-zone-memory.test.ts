import { describe, expect, it, vi } from "vitest";

import { LOAD_RETRY_MS } from "./load-retry.js";
import type { PitZoneEntryPace } from "./pit-entry-pace.js";
import type { PitLaneTrackIdentity } from "./pit-lane-landmarks.js";
import {
  createPitZoneMemory,
  isPitZoneClippedNow,
  loadPitZoneMemory,
  PIT_ZONE_UNAVAILABLE,
  type PitZoneLoader,
  type PitZoneMemory,
  recordPitZoneClips,
  takePitZoneClips,
} from "./pit-zone-memory.js";
import { createPitZoneSection, type PitZoneClip, type PitZoneSection } from "./pit-zone.js";

const T0 = Date.parse("2026-12-27T10:00:00.000Z");
const TRACK: PitLaneTrackIdentity = {
  sim: "iracing",
  trackId: 202,
  trackName: "oranpark gp",
  trackConfigName: "",
  trackLength: "2.61 km",
  trackLengthM: 2610,
  trackVersion: null,
};

const player = (lap: number): PitZoneClip => ({
  by: "player",
  subSessionId: 900,
  sessionNum: 0,
  carIdx: 14,
  lap,
  at: new Date(T0 + lap * 90_000).toISOString(),
});
const other = (carIdx: number): PitZoneClip => ({ ...player(1), by: "other", carIdx });
const stored = (...clips: PitZoneClip[]): PitZoneSection => ({ ...createPitZoneSection(TRACK.trackLength), clips });

/** A memory at {@link TRACK}, with nothing stored unless a loader is given. */
function loaded(loader: PitZoneLoader | null = null): PitZoneMemory {
  const memory = createPitZoneMemory();

  loadPitZoneMemory(memory, TRACK, loader, T0);

  return memory;
}

describe("recordPitZoneClips: what settles the session (#1728)", () => {
  it.each<[string, PitZoneClip[][], PitZoneEntryPace, boolean]>([
    ["one clip by the player", [[player(1)]], "usual", true],
    ["one while the usual speed is unknown", [[player(1)]], "unknown", true],
    ["one well below it, a mistake (#2066)", [[player(1)]], "slow", false],
    ["one other car, twice", [[other(3)], [other(3)]], "unknown", false],
    ["two other cars", [[other(3)], [other(5)]], "unknown", true],
    [
      "two other cars, in the practice and the race of one event",
      [[other(3)], [{ ...other(5), sessionNum: 2 }]],
      "unknown",
      true,
    ],
    ["two other cars of two events", [[other(3)], [{ ...other(5), subSessionId: 901 }]], "unknown", false],
    ["another car beside a mistake of the player's", [[player(1), other(3)], [other(5)]], "slow", true],
  ])("%s", (_, ticks, pace, clipped) => {
    const memory = loaded();

    for (const clips of ticks) recordPitZoneClips(memory, clips, pace);

    expect(memory.clipped).toBe(clipped);
  });

  it("stays settled", () => {
    const memory = loaded();

    recordPitZoneClips(memory, [player(1)], "usual");
    recordPitZoneClips(memory, [player(2)], "slow");
    expect(memory.clipped).toBe(true);
  });
});

describe("recordPitZoneClips: what is saved (#2067)", () => {
  it.each<[PitZoneEntryPace, number]>([
    ["usual", 1],
    ["unknown", 0],
    ["slow", 0],
  ])("a clip by the player at their %s speed: %d", (pace, count) => {
    expect(recordPitZoneClips(loaded(), [player(3)], pace)).toHaveLength(count);
  });

  it("goes on after the session is settled, and names each clip once", () => {
    const memory = loaded();

    expect(recordPitZoneClips(memory, [player(3)], "usual")).toEqual([player(3)]);
    expect(recordPitZoneClips(memory, [player(4), other(3)], "usual")).toEqual([player(4), other(3)]);
    expect(recordPitZoneClips(memory, [player(4), other(3)], "usual")).toEqual([]);
    expect(memory.section?.clips).toHaveLength(3);
  });

  it("saves nothing while no track is known, and still settles", () => {
    const memory = createPitZoneMemory();

    expect(recordPitZoneClips(memory, [player(3)], "usual")).toEqual([]);
    expect(memory.clipped).toBe(true);

    // It was seen at the track that is named next.
    loadPitZoneMemory(memory, TRACK, null, T0);
    expect(memory.clipped).toBe(true);
  });

  it("a clip whose lap could not be read settles, and is not saved", () => {
    const memory = loaded();

    expect(recordPitZoneClips(memory, [{ ...player(3), lap: Number.NaN }], "usual")).toEqual([]);
    expect(memory.clipped).toBe(true);
  });
});

describe("loadPitZoneMemory (#2067)", () => {
  it("settles the session at a known track, and asks the store once", () => {
    const loader = vi.fn(() => stored(player(3), player(4)));
    const memory = createPitZoneMemory();

    expect(loadPitZoneMemory(memory, TRACK, loader, T0 + 1_000_000)).toEqual({ kind: "loaded", clips: 2, known: true });
    expect(memory.clipped).toBe(true);
    expect(loadPitZoneMemory(memory, TRACK, loader, T0 + 2_000_000)).toEqual({ kind: "kept" });
    // The session info was read again.
    expect(loadPitZoneMemory(memory, { ...TRACK }, loader, T0 + 2_000_000)).toEqual({ kind: "kept" });
    expect(loadPitZoneMemory(memory, null, loader, T0 + 2_000_000)).toEqual({ kind: "kept" });
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it("one stored clip is not enough, and the next visit's makes two", () => {
    const memory = loaded(() => stored(player(3)));

    expect(memory.clipped).toBe(false);
    expect(recordPitZoneClips(memory, [player(4)], "usual")).toEqual([player(4)]);
    expect(memory.section?.clips).toEqual([player(3), player(4)]);
  });

  it("a new clip settles the session together with the stored ones, as after a restart of the plugin", () => {
    const memory = loaded(() => stored(other(3)));

    expect(memory.clipped).toBe(false);
    recordPitZoneClips(memory, [other(5)], "unknown");
    expect(memory).toMatchObject({ clipped: true, rivals: [] });
  });

  it.each([
    ["track", { trackId: 7 }],
    ["length", { trackLength: "2.70 km", trackLengthM: 2700 }],
  ])("starts over at another %s", (_, changed) => {
    const memory = loaded(() => stored(player(3), player(4)));

    recordPitZoneClips(memory, [other(3)], "unknown");
    loadPitZoneMemory(memory, { ...TRACK, ...changed }, null, T0);
    expect(memory).toMatchObject({ clipped: false, rivals: [], section: { clips: [] } });
  });

  it("keeps what it settled when only the track's version changes", () => {
    const memory = loaded();

    recordPitZoneClips(memory, [player(1)], "unknown");
    loadPitZoneMemory(memory, { ...TRACK, trackVersion: "2026.12.28" }, null, T0);
    expect(memory.clipped).toBe(true);
  });

  it("reads nothing from a section of another length", () => {
    const memory = loaded(() => ({ ...stored(player(3), player(4)), trackLength: "2.70 km" }));

    expect(memory.clipped).toBe(false);
    expect(memory.section).toEqual(stored());
  });

  it("asks again while the store can't read its file, and keeps what was seen meanwhile", () => {
    let readable = false;
    const loader = vi.fn<PitZoneLoader>(() => (readable ? stored(player(3)) : PIT_ZONE_UNAVAILABLE));
    const memory = createPitZoneMemory();

    expect(loadPitZoneMemory(memory, TRACK, loader, T0)).toEqual({
      kind: "unavailable",
      attempt: 1,
      retryInMs: LOAD_RETRY_MS,
    });
    recordPitZoneClips(memory, [player(4)], "usual");

    expect(loadPitZoneMemory(memory, TRACK, loader, T0 + LOAD_RETRY_MS - 1)).toEqual({ kind: "kept" });
    expect(loadPitZoneMemory(memory, TRACK, loader, T0 + LOAD_RETRY_MS)).toMatchObject({ attempt: 2 });

    readable = true;
    expect(loadPitZoneMemory(memory, TRACK, loader, T0 + 10 * LOAD_RETRY_MS)).toEqual({
      kind: "loaded",
      clips: 1,
      known: true,
    });
    expect(memory.section?.clips).toEqual([player(3), player(4)]);
    expect(memory.retry).toBeNull();
  });

  it("a loader that throws is not asked again, and the zone is learned as before", () => {
    const loader = vi.fn<PitZoneLoader>(() => {
      throw new Error("no");
    });
    const memory = createPitZoneMemory();

    expect(loadPitZoneMemory(memory, TRACK, loader, T0)).toMatchObject({ kind: "threw" });
    expect(loadPitZoneMemory(memory, TRACK, loader, T0 + 1_000_000)).toEqual({ kind: "kept" });
    expect(loader).toHaveBeenCalledTimes(1);
    expect(recordPitZoneClips(memory, [player(3)], "usual")).toEqual([player(3)]);
  });
});

describe("takePitZoneClips: a clip as long as an entry, before the pit-road line is known (#2227)", () => {
  const LINE = 0.98;
  const seen = (clip: PitZoneClip, leftAtPct: number | null, long = true) => [{ clip, leftAtPct, long }];

  it.each<[string, PitZoneClip[], PitZoneEntryPace, boolean]>([
    ["one by the player", [player(1)], "usual", true],
    ["one of the player's well below their usual speed", [player(1)], "slow", false],
    ["one other car's", [other(3)], "unknown", false],
    ["two other cars'", [other(3), other(5)], "unknown", true],
    ["two of one car's", [other(3), other(3)], "unknown", false],
    ["two other cars' of two events", [other(3), { ...other(5), subSessionId: 901 }], "unknown", false],
  ])("settles the session for the time being by %s, and saves nothing", (_, clips, pace, clipped) => {
    const memory = loaded();

    for (const clip of clips) expect(takePitZoneClips(memory, seen(clip, 0.97), null, pace)).toEqual([]);

    expect(isPitZoneClippedNow(memory)).toBe(clipped);
    expect(memory.clipped).toBe(false);
  });

  it("adds up with a short one of another car", () => {
    const memory = loaded();

    takePitZoneClips(memory, seen(other(3), 0.97, false), null, "unknown");
    expect(isPitZoneClippedNow(memory)).toBe(false);
    takePitZoneClips(memory, seen(other(5), 0.97), null, "unknown");
    expect(isPitZoneClippedNow(memory)).toBe(true);
  });

  it("takes the held ones in once the line is known, with the pace of their own lap", () => {
    const memory = loaded();

    takePitZoneClips(memory, seen(player(1), 0.97), null, "usual");
    takePitZoneClips(memory, seen(player(2), 0.97), null, "slow");
    expect(takePitZoneClips(memory, [], null, "slow")).toEqual([]);
    expect(takePitZoneClips(memory, [], LINE, "unknown")).toEqual([player(1)]);
    expect(memory).toMatchObject({ clipped: true, held: [] });
  });

  it("forgets the ones past the pit entry then, as a car did at Spa", () => {
    const memory = loaded();

    takePitZoneClips(memory, seen(player(1), 0.15), null, "usual");
    expect(isPitZoneClippedNow(memory)).toBe(true);
    expect(takePitZoneClips(memory, [], LINE, "usual")).toEqual([]);
    expect(isPitZoneClippedNow(memory)).toBe(false);

    // Seen once the line is known, it counts from the start for nothing.
    expect(takePitZoneClips(memory, seen(player(2), 0.15), LINE, "usual")).toEqual([]);
    expect(isPitZoneClippedNow(memory)).toBe(false);
  });

  it("holds a car's clip at the entry beside its earlier one past the exit", () => {
    const memory = loaded();

    for (const leftAtPct of [0.15, 0.97, 0.971]) takePitZoneClips(memory, seen(other(3), leftAtPct), null, "unknown");

    expect(memory.held).toHaveLength(2);
    expect(takePitZoneClips(memory, [], LINE, "unknown")).toEqual([other(3)]);
  });

  it("holds a later short clip too while a held one answers for the zone, since its length is not known", () => {
    const memory = loaded();

    takePitZoneClips(memory, seen(player(1), 0.15), null, "usual");
    expect(takePitZoneClips(memory, seen(player(2), 0.15, false), null, "usual")).toEqual([]);
    expect(memory.clipped).toBe(false);
    expect(takePitZoneClips(memory, [], LINE, "usual")).toEqual([]);
    expect(isPitZoneClippedNow(memory)).toBe(false);
  });

  it("counts a short one at once beside a held one that settles nothing", () => {
    const memory = loaded();

    takePitZoneClips(memory, seen(other(3), 0.15), null, "unknown");
    takePitZoneClips(memory, seen(other(5), 0.97, false), null, "unknown");
    expect(memory.held).toHaveLength(1);
    expect(memory.rivals).toEqual([5]);
  });

  it("counts a short one at once, and never one whose position is missing", () => {
    const memory = loaded();

    takePitZoneClips(memory, seen(player(1), null), null, "usual");
    expect(isPitZoneClippedNow(memory)).toBe(false);
    expect(takePitZoneClips(memory, seen(player(1), null, false), null, "usual")).toEqual([player(1)]);
    expect(memory.clipped).toBe(true);
  });

  it("starts over for another track", () => {
    const memory = loaded();

    takePitZoneClips(memory, seen(player(1), 0.97), null, "usual");
    loadPitZoneMemory(memory, { ...TRACK, trackId: 1 }, null, T0);
    expect(isPitZoneClippedNow(memory)).toBe(false);
  });
});
