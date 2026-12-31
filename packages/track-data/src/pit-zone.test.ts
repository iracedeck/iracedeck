import { describe, expect, it } from "vitest";

import {
  applyPitZoneTrackLength,
  createPitZoneSection,
  dropPitZoneClipsAhead,
  foldPitZoneClip,
  foldPitZoneClips,
  isNewerPitZoneSection,
  isPastPitEntry,
  isPitZoneClipped,
  normalizePitZoneSection,
  PIT_ZONE_CLIP_MAX_AGE_MS,
  PIT_ZONE_CLIPS_CAP,
  PIT_ZONE_DUPLICATE_WINDOW_MS,
  PIT_ZONE_SECTION_VERSION,
  type PitZoneClip,
  type PitZoneSection,
} from "./pit-zone.js";

const T0 = Date.parse("2026-12-27T10:00:00.000Z");
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const LENGTH = "2.61 km";

function clip(overrides: Partial<Omit<PitZoneClip, "at">> & { at?: number } = {}): PitZoneClip {
  const { at = T0, ...rest } = overrides;

  return {
    by: "player",
    subSessionId: 900,
    sessionNum: 0,
    carIdx: 14,
    lap: 3,
    ...rest,
    at: new Date(at).toISOString(),
  };
}

const other = (carIdx: number, overrides: Parameters<typeof clip>[0] = {}): PitZoneClip =>
  clip({ by: "other", carIdx, ...overrides });

/** `clips` folded in one by one; every one of them must be taken. */
function sectionOf(...clips: PitZoneClip[]): PitZoneSection {
  return clips.reduce((section, next) => {
    const result = foldPitZoneClip(section, next);

    if (!result.accepted) throw new Error(`${JSON.stringify(next)}: ${result.reason}`);

    return result.section;
  }, createPitZoneSection(LENGTH));
}

describe("isPitZoneClipped", () => {
  it.each<[string, PitZoneClip[], boolean]>([
    ["nothing", [], false],
    ["the player once", [clip()], false],
    ["the player on two laps", [clip(), clip({ lap: 4, at: T0 + 90_000 })], true],
    [
      "the player on one lap of two sessions",
      [clip(), clip({ sessionNum: 1, at: T0 + HOUR })],
      true,
    ],
    [
      "the player twice on one lap",
      [clip(), clip({ at: T0 + PIT_ZONE_DUPLICATE_WINDOW_MS })],
      false,
    ],
    [
      "the player on one lap number three times, the ends a lap apart",
      [clip(), clip({ at: T0 + 50_000 }), clip({ at: T0 + 100_000 })],
      true,
    ],
    [
      "the player on lap 3 of two offline sessions an hour apart",
      [clip({ subSessionId: 0 }), clip({ subSessionId: 0, at: T0 + HOUR })],
      true,
    ],
    [
      "the player on lap 3 of two offline sessions a week apart",
      [clip({ subSessionId: 0 }), clip({ subSessionId: 0, at: T0 + 7 * DAY })],
      true,
    ],
    ["another car", [other(3)], false],
    ["two other cars in one session", [other(3), other(5, { sessionNum: 1, at: T0 + HOUR })], true],
    ["one other car in two sessions", [other(3), other(3, { subSessionId: 901, at: T0 + HOUR })], false],
    ["two other cars, each in its own session", [other(3), other(5, { subSessionId: 901 })], false],
    [
      "two other cars of two offline sessions a week apart",
      [other(3, { subSessionId: 0 }), other(5, { subSessionId: 0, at: T0 + 7 * DAY })],
      false,
    ],
    ["the player once and another car once", [clip(), other(3)], false],
  ])("%s", (_, clips, known) => {
    expect(isPitZoneClipped(sectionOf(...clips), T0 + 8 * DAY)).toBe(known);
  });

  it.each([
    ["the player's", [clip(), clip({ lap: 4, at: T0 + 90_000 })]],
    ["other cars'", [other(3), other(5, { at: T0 + 90_000 })]],
  ])("stops counting %s clips after 12 months, one by one", (_, clips) => {
    const section = sectionOf(...clips);

    expect(isPitZoneClipped(section, T0 + PIT_ZONE_CLIP_MAX_AGE_MS)).toBe(true);
    expect(isPitZoneClipped(section, T0 + PIT_ZONE_CLIP_MAX_AGE_MS + 1)).toBe(false);
  });
});

describe("foldPitZoneClip", () => {
  it("takes one clip of two deck hosts once, across the start/finish line too", () => {
    const section = sectionOf(clip());

    expect(foldPitZoneClip(section, clip({ lap: 4, at: T0 + 16 }))).toEqual({ accepted: false, reason: "duplicate" });
    expect(foldPitZoneClip(section, clip({ lap: 4, at: T0 - 16 }))).toEqual({ accepted: false, reason: "duplicate" });
    expect(foldPitZoneClip(section, clip({ lap: 4, at: T0 + 20_000 })).accepted).toBe(true);
  });

  it("takes another car once a session, so one clipping every lap doesn't push the rest out", () => {
    const section = sectionOf(other(3), other(5));

    expect(foldPitZoneClip(section, other(3, { sessionNum: 1, lap: 9, at: T0 + HOUR }))).toMatchObject({
      reason: "duplicate",
    });
    expect(foldPitZoneClip(section, other(3, { at: T0 + 2 * DAY })).accepted).toBe(true);
  });

  it("keeps the pair that makes a track known when single cars of later sessions fill the list", () => {
    const pair = [other(3), other(5, { at: T0 + HOUR })];
    const singles = Array.from({ length: PIT_ZONE_CLIPS_CAP }, (_, i) =>
      other(7, { subSessionId: 901 + i, at: T0 + (i + 1) * DAY }),
    );
    const section = sectionOf(...pair, ...singles);

    expect(section.clips).toEqual([...pair, ...singles.slice(2)]);
    expect(isPitZoneClipped(section, T0 + 8 * DAY)).toBe(true);

    // A newer pair takes its place.
    const last = singles.at(-1)!;
    const partner = { ...last, carIdx: 9 };

    expect(sectionOf(...pair, ...singles, partner).clips).toEqual([pair[1], ...singles.slice(2), partner]);
  });

  it("a merge takes a pair into a full list of single cars, which would refuse each alone", () => {
    const pair = [other(3), other(5, { at: T0 + 1 })];
    const singles = Array.from({ length: PIT_ZONE_CLIPS_CAP }, (_, i) =>
      other(7, { subSessionId: 901 + i, at: T0 + (i + 1) * DAY }),
    );
    const full = sectionOf(...singles);

    expect(foldPitZoneClip(full, pair[0]!)).toMatchObject({ reason: "stale" });
    expect(foldPitZoneClips(full, pair)).toMatchObject({
      section: { clips: [...pair, ...singles.slice(2)] },
      added: pair,
    });
    expect(foldPitZoneClips(full, singles).section).toBe(full);
  });

  it("counts no clip a wrong clock dated ahead, and drops it", () => {
    const section = sectionOf(clip(), clip({ lap: 4, at: T0 + 90_000 }));

    expect(isPitZoneClipped(section, T0 - 2 * DAY)).toBe(false);
    expect(dropPitZoneClipsAhead(section, T0 - 2 * DAY).clips).toEqual([]);
    expect(dropPitZoneClipsAhead(section, T0 - HOUR)).toBe(section);
  });

  it("keeps the newest clips of the player and as many of other cars, oldest first", () => {
    const laps = Array.from({ length: PIT_ZONE_CLIPS_CAP + 2 }, (_, i) => clip({ lap: i, at: T0 + i * 60_000 }));
    const cars = Array.from({ length: PIT_ZONE_CLIPS_CAP + 2 }, (_, i) => other(20 + i, { at: T0 + i * 60_000 + 1 }));
    const { clips } = sectionOf(...laps, ...cars);

    expect(clips.filter(({ by }) => by === "player")).toEqual(laps.slice(2));
    expect(clips.filter(({ by }) => by === "other")).toEqual(cars.slice(2));
    expect(clips.map(({ at }) => at)).toEqual(clips.map(({ at }) => at).sort());
    // One that fell out can't come back.
    expect(foldPitZoneClip({ ...createPitZoneSection(LENGTH), clips }, laps[0]!)).toMatchObject({ reason: "stale" });
  });

  it("ends with the same clips whichever process's come first, and folding them again changes nothing", () => {
    const clips = [clip(), clip({ lap: 4, at: T0 + 90_000 }), other(3), other(5, { at: T0 + 5_000 })];
    const forward = sectionOf(...clips);

    expect(sectionOf(...[...clips].reverse())).toEqual(forward);

    for (const again of clips) expect(foldPitZoneClip(forward, again)).toMatchObject({ reason: "duplicate" });
  });

  it.each<[string, Record<string, unknown>]>([
    ["no lap", { lap: Number.NaN }],
    ["no session", { subSessionId: Number.NaN }],
    ["a time that is none", { at: "yesterday" }],
    ["nobody's", { by: "pace car" }],
  ])("refuses a clip with %s", (_, wrong) => {
    expect(foldPitZoneClip(createPitZoneSection(LENGTH), { ...clip(), ...wrong } as PitZoneClip)).toEqual({
      accepted: false,
      reason: "invalid",
    });
  });
});

describe("applyPitZoneTrackLength", () => {
  it("empties a section of another length, keeps the very one of the same, and starts one where there is none", () => {
    const section = { ...sectionOf(clip()), later: 1 };

    expect(applyPitZoneTrackLength(section, LENGTH)).toBe(section);
    expect(applyPitZoneTrackLength(section, "2.70 km")).toEqual({ ...section, trackLength: "2.70 km", clips: [] });
    expect(section.clips).toHaveLength(1);
    expect(applyPitZoneTrackLength(undefined, LENGTH)).toEqual(createPitZoneSection(LENGTH));
  });
});

describe("normalizePitZoneSection", () => {
  it("keeps unknown keys, drops malformed clips and orders the rest", () => {
    const later = { ...clip({ lap: 4, at: T0 + 90_000 }), weather: "rain" };
    const raw = { version: 1, trackLength: LENGTH, clips: [later, null, { by: "player" }, clip()], source: "x" };

    expect(normalizePitZoneSection(raw)).toEqual({ ...raw, clips: [clip(), later] });
  });

  it.each([
    ["no object", []],
    ["no version", { trackLength: LENGTH, clips: [] }],
    ["version 0", { version: 0, trackLength: LENGTH, clips: [] }],
    ["no track length", { version: 1, clips: [] }],
    ["no list of clips", { version: 1, trackLength: LENGTH, clips: {} }],
    ["a newer version", { version: PIT_ZONE_SECTION_VERSION + 1, trackLength: LENGTH, clips: [] }],
  ])("reads nothing from %s", (_, raw) => {
    expect(normalizePitZoneSection(raw)).toBeNull();
  });

  it("tells a newer version from a malformed one", () => {
    expect(isNewerPitZoneSection({ version: PIT_ZONE_SECTION_VERSION + 1 })).toBe(true);
    expect(isNewerPitZoneSection({ version: PIT_ZONE_SECTION_VERSION })).toBe(false);
    expect(isNewerPitZoneSection({ version: "2" })).toBe(false);
  });
});

describe("isPastPitEntry (#2227)", () => {
  const SPA_M = 7004;

  it("tells a zone painted beyond the pit exit from the pit entry, by the learned pit-road line", () => {
    // Car 14 in the Spa recording left the zone at 0.149; the line is at 0.988.
    expect(isPastPitEntry(0.149, 0.988, SPA_M)).toBe(true);
    // Oran Park South: out of the zone just before the line, and a little past it.
    expect(isPastPitEntry(0.9645, 0.9678, 1638.8)).toBe(false);
    expect(isPastPitEntry(0.9678 + 140 / 1638.8 - 1, 0.9678, 1638.8)).toBe(false);
    // Beyond an exit more than half a lap on, which the shorter way round puts before the line.
    expect(isPastPitEntry(0.6, 0, SPA_M)).toBe(true);
  });

  it.each([
    [null, 0.98, SPA_M],
    [0.149, null, SPA_M],
    [0.149, 0.98, null],
  ])("cannot tell while a value is unknown: %o, %o, %o", (left, line, length) => {
    expect(isPastPitEntry(left, line, length)).toBeNull();
  });
});
