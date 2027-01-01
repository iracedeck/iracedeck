/**
 * The sector comparison (issues #1572, #2251). The pure policy — the reference, the
 * thresholds, the pictures, the selection — is pinned function by function,
 * each threshold on both sides of its value; then the five contracts are
 * driven through the real scenario engine and the real `registerPitCrew`,
 * over hand-built entries in the shape the specs give (a test
 * at the end holds the bundled Default entries to them, with no `skip`) and a
 * manifest of exactly the clips those lines need. The gates, the claim in
 * the gate, the cadence and the order at the line against the lap-time calls
 * each have their positive control beside the refusal.
 */
import defaultScript from "@iracedeck/audio-assets/voice/default/callouts.json" with { type: "json" };
import { AudioBus, AudioChannel } from "@iracedeck/audio-service";
import { createFakeAudio, type FakeAudio } from "@iracedeck/audio-service/testing";
import { type CalloutScript, type CalloutScriptEntry, collectScriptReferences } from "@iracedeck/callout-script";
import { type CalloutIdOf, LAP_TIME_CALLOUTS, SECTOR_COMPARISON_CALLOUTS } from "@iracedeck/callout-settings";
import type { CountedLapCompleted, IEventBus, SessionClass, SimEventName, SimEventOf } from "@iracedeck/event-bus";
import { classifySession } from "@iracedeck/sim-events-iracing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { WEIGHT } from "../../dsl.js";
import type { AudioAssetsManifest } from "../../interpreter.js";
import { _resetAudioScenarios, getScenarioEngine, initializeAudioScenarios } from "../../interpreter.js";
import { descriptionNamesGroup } from "../../reference/pack-reference.js";
import { GAP_JUST_SAID_MS, type RacingClassNeighborsResolver } from "./briefing.js";
import { familyGate } from "./callout-gate.test-util.js";
import { frameFragments } from "./family-references.test-util.js";
import type { FastestLapData } from "./fastest-lap.js";
import { registerPitCrew } from "./index.js";
import type { LapCompletedSnapshot } from "./lap-time.js";
import { _resetLimiterCueEngine } from "./limiter-cue-engine.js";
import { _resetPitExitCueEngine } from "./pit-exit-cue-engine.js";
import { _resetPitSpeedingEngine } from "./pit-speeding-engine.js";
import { _resetRadarEngine } from "./radar-engine.js";
import { _resetSaidAboutCars, recordSaid } from "./said-about-car.js";
import {
  buildSectorComparison,
  LEADER_CONTEXT_MS,
  LEADER_FIGHT_PACE_S,
  leaderPicture,
  leaderShortPicture,
  neighbourPacePicture,
  neighbourPicture,
  PACE_DRIFT_S,
  PACE_DRIFT_SHARE,
  PACE_GAP_MAX_S,
  PACE_LEVEL_S,
  paceGapOf,
  paceLineHolds,
  paceTenths,
  pictureDue,
  readSectorComparisonDebugState,
  resetSectorComparison,
  SCENARIO_ID_TO_SECTOR_COMPARISON_ID,
  SECTOR_BATTLE_GAP_S,
  SECTOR_CALL_MIN_LAPS,
  SECTOR_CHANCE_MIN_S,
  SECTOR_COMPARISON_CLIP_SOURCES,
  SECTOR_COMPARISON_CONTRACT_IDS,
  SECTOR_COMPARISON_SCENARIO_IDS,
  SECTOR_COMPARISON_TRIGGER_DELAY_MS,
  SECTOR_DELTA_MIN_S,
  SECTOR_GAIN_SHAPE_KEYS,
  SECTOR_LOSS_SHAPE_KEYS,
  SECTOR_MOST_SHARE,
  SECTOR_PACE_SHAPE_KEYS,
  SECTOR_RECENT_LAPS,
  SECTOR_REFERENCE_LAPS,
  type SectorCallMemory,
  type SectorCarInput,
  type SectorComparisonDeps,
  type SectorComparisonInput,
  sectorDeltas,
  type SectorLapInput,
  type SectorLine,
  type SectorPicture,
  sectorReference,
  selectSectorCall,
  type SpokenSectorPicture,
  stillTheNamedCar,
} from "./sector-comparison.js";
import { _resetSpotterEngine } from "./spotter-engine.js";

const VOICE = "default";

// ─── Fixtures ────────────────────────────────────────────────────────────────

/** The player's sector times on every lap of the fixtures. Binary fractions throughout, so deltas are exact. */
const P = [30, 40, 50] as const;

/** `count` laps ending at `lastLap`, each with these sector times. */
function lapsOf(sectors: readonly (number | null)[], lastLap: number, count = 3, clean = true): SectorLapInput[] {
  return Array.from({ length: count }, (_, i) => ({ lap: lastLap - count + 1 + i, sectorTimes: [...sectors], clean }));
}

/** A car whose last three laps all ran these sector times. */
function car(
  carIdx: number,
  sectors: readonly number[],
  opts: { carNumber?: string | null; gap?: number | null; lastLap?: number } = {},
): SectorCarInput {
  return {
    carIdx,
    carNumber: opts.carNumber === undefined ? String(carIdx) : opts.carNumber,
    gapSeconds: opts.gap === undefined ? 1 : opts.gap,
    lapsCompleted: opts.lastLap ?? 5,
    recentLaps: lapsOf(sectors, opts.lastLap ?? 5),
  };
}

/** The player on lap `lap`, its last lap clean unless said otherwise. */
function player(lap = 5, sectors: readonly number[] = P, lastClean = true): SectorCarInput {
  const laps = lapsOf(sectors, lap, 4);

  laps[laps.length - 1] = { ...laps[laps.length - 1], clean: lastClean };

  return { carIdx: 0, carNumber: "1", gapSeconds: null, lapsCompleted: lap, recentLaps: laps };
}

function input(overrides: Partial<SectorComparisonInput> = {}): SectorComparisonInput {
  return {
    sectorCount: P.length,
    player: player(),
    classPosition: 3,
    leader: null,
    ahead: null,
    behind: null,
    ...overrides,
  };
}

/** The leader slower picture of the spec's example: most of it in sector two, quicker in sector three (pace 0.5). */
const LEADER_MOST = car(20, [29.875, 39.5, 50.125], { carNumber: "3", gap: null });
/** The leader quicker everywhere by at least the bar (pace 0.625). */
const LEADER_EVERY = car(20, [29.875, 39.75, 49.75], { carNumber: "3", gap: null });
/** The player quicker than the leader by 0.625, the leader quicker in sector two. */
const LEADER_SLOWER_THAN_US = car(20, [30.5, 39.875, 50.25], { carNumber: "3", gap: null });
/** Car twelve ahead, slower than the player in sector two by 0.25. */
const AHEAD_SLOW_S2 = car(12, [30, 40.25, 50], { carNumber: "12", gap: 1.5 });
/** Car seven behind, quicker than the player in sector three by 0.25. */
const BEHIND_QUICK_S3 = car(7, [30, 40, 49.75], { carNumber: "7", gap: 1.2 });

const EMPTY_MEMORY: SectorCallMemory = { spoken: new Map(), lastCallLap: null, lastLeaderAt: null };

type Selectable = (line: SectorLine) => boolean;

const ALL: Selectable = () => true;
/** A voice written before the pace lines (#2251). */
const WITHOUT_PACE: Selectable = (line) => !line.startsWith("pace-");
const only =
  (...lines: SectorLine[]): Selectable =>
  (line) =>
    lines.includes(line);

function memory(
  spoken: Partial<Record<SectorLine, SpokenSectorPicture>>,
  lastCallLap: number | null = null,
  lastLeaderAt: number | null = null,
): SectorCallMemory {
  return { spoken: new Map(Object.entries(spoken) as [SectorLine, SpokenSectorPicture][]), lastCallLap, lastLeaderAt };
}

/** The selection with nothing heard that speaks against a line. */
function select(
  c: SectorComparisonInput,
  lap: number,
  isSelectable: Selectable,
  m: SectorCallMemory,
  options: { now?: number; minLaps?: number; holds?: (p: SectorPicture) => boolean } = {},
): SectorPicture | null {
  return selectSectorCall(c, lap, { isSelectable, memory: m, now: 0, holds: () => true, ...options });
}

// ─── The reference ───────────────────────────────────────────────────────────

describe("the reference (decision 5)", () => {
  /** A car with these laps recorded, whose completed-lap count is its newest recorded lap unless given. */
  const laps = (spec: [number, number, boolean][], lapsCompleted?: number | null): SectorCarInput => ({
    carIdx: 3,
    carNumber: "3",
    gapSeconds: 1,
    lapsCompleted: lapsCompleted === undefined ? (spec.at(-1)?.[0] ?? 0) : lapsCompleted,
    recentLaps: spec.map(([lap, t, clean]) => ({ lap, sectorTimes: [t, 2 * t], clean })),
  });

  it("takes the median sector by sector, not the sectors of the median lap", () => {
    // Totals 95, 91 and 94: the median lap is lap 3's [32, 62]; the per-sector medians are [31, 62].
    const c: SectorCarInput = {
      carIdx: 3,
      carNumber: "3",
      gapSeconds: 1,
      lapsCompleted: 3,
      recentLaps: [
        { lap: 1, sectorTimes: [30, 65], clean: true },
        { lap: 2, sectorTimes: [31, 60], clean: true },
        { lap: 3, sectorTimes: [32, 62], clean: true },
      ],
    };

    expect(sectorReference(c, 2)).toEqual([31, 62]);
  });

  it("is the per-sector median of the last three clean laps among the last five", () => {
    // Last five: laps 2..6. Clean among them: 2, 4, 5, 6; the last three: 4, 5, 6.
    const c = laps([
      [1, 10, true],
      [2, 31, true],
      [3, 99, false],
      [4, 30, true],
      [5, 50, true],
      [6, 32, true],
    ]);

    expect(sectorReference(c, 2)).toEqual([32, 64]);
  });

  it("ignores one traffic lap: the median of three takes none of its time", () => {
    const c = laps([
      [1, 30, true],
      [2, 45, true],
      [3, 31, true],
    ]);

    expect(sectorReference(c, 2)).toEqual([31, 62]);
  });

  it("is null with two clean laps among the last five", () => {
    const c = laps([
      [2, 30, true],
      [3, 30, false],
      [4, 30, false],
      [5, 30, false],
      [6, 30, true],
    ]);

    expect(sectorReference(c, 2)).toBeNull();
  });

  it("ignores an older clean lap outside the five — and the same lap inside them counts (the positive control)", () => {
    const outside = laps([
      [1, 30, true],
      [2, 30, false],
      [3, 30, false],
      [4, 30, false],
      [5, 30, true],
      [6, 30, true],
    ]);
    const inside = laps([
      [1, 30, false],
      [2, 30, true],
      [3, 30, false],
      [4, 30, false],
      [5, 30, true],
      [6, 30, true],
    ]);

    expect(sectorReference(outside, 2)).toBeNull();
    expect(sectorReference(inside, 2)).toEqual([30, 60]);
  });

  it("ignores a lap numbered above the completed-lap count: the lap counter stepped back since it was recorded", () => {
    // Laps 20 to 22 from before the counter stepped back to 4; the new run has two clean laps.
    const stale: [number, number, boolean][] = [
      [20, 40, true],
      [21, 40, true],
      [22, 40, true],
      [2, 30, true],
      [3, 30, false],
      [4, 30, true],
    ];

    expect(sectorReference(laps(stale, 4), 2)).toBeNull();
    // The positive control: once the count reaches the old laps they are the car's last ones again.
    expect(sectorReference(laps(stale, 22), 2)).toEqual([40, 80]);
  });

  it("does not use a clean lap with a sector unmeasured, nor one recorded for another sector count", () => {
    const base: SectorLapInput[] = [
      { lap: 2, sectorTimes: [30, 60], clean: true },
      { lap: 3, sectorTimes: [30, 60], clean: true },
    ];
    const withNull = { ...laps([], 4), recentLaps: [...base, { lap: 4, sectorTimes: [30, null], clean: true }] };
    const wrongCount = { ...laps([], 4), recentLaps: [...base, { lap: 4, sectorTimes: [30, 30, 30], clean: true }] };
    const complete = { ...laps([], 4), recentLaps: [...base, { lap: 4, sectorTimes: [30, 60], clean: true }] };

    expect(sectorReference(withNull, 2)).toBeNull();
    expect(sectorReference(wrongCount, 2)).toBeNull();
    expect(sectorReference(complete, 2)).toEqual([30, 60]);
  });

  it("counts the five back from the car's completed laps, not its recorded ones: laps it was not measured on still count", () => {
    // Completed 12 laps; recorded only 2..6 (the timer missed the rest): the
    // last five completed are 8..12, and none of them was recorded.
    const recordedLongAgo = laps(
      [
        [2, 30, true],
        [3, 30, true],
        [4, 30, true],
        [5, 30, true],
        [6, 30, true],
      ],
      12,
    );

    expect(sectorReference(recordedLongAgo, 2)).toBeNull();
    // The positive control: the same laps with the car on lap 6 are its last five.
    expect(sectorReference({ ...recordedLongAgo, lapsCompleted: 6 }, 2)).toEqual([30, 60]);
  });

  it("uses only the window when three clean laps are inside it and older ones outside", () => {
    // Completed 10: the window is 6..10. Laps 1..4 (a slower stint) are outside it.
    const c = laps(
      [
        [1, 40, true],
        [2, 40, true],
        [3, 40, true],
        [4, 40, true],
        [7, 30, true],
        [9, 31, true],
        [10, 32, true],
      ],
      10,
    );

    expect(sectorReference(c, 2)).toEqual([31, 62]);
    // The bound is exact: with laps 9 and 10, lap 6 is inside the window ending at 10 and lap 5 is not.
    const edge = (lap: number) =>
      laps(
        [
          [lap, 50, true],
          [9, 31, true],
          [10, 32, true],
        ],
        10,
      );

    expect(sectorReference(edge(6), 2)).toEqual([32, 64]);
    expect(sectorReference(edge(5), 2)).toBeNull();
  });

  it("is null for a car the sim reports no lap count for (out of the world: retired, in the garage)", () => {
    const retired = laps(
      [
        [3, 30, true],
        [4, 30, true],
        [5, 30, true],
      ],
      null,
    );

    expect(sectorReference(retired, 2)).toBeNull();
    expect(sectorReference({ ...retired, lapsCompleted: 5 }, 2)).toEqual([30, 60]);
  });

  it("holds the player to the same window: no reference once the player's own recorded laps are too old", () => {
    const stale = { ...player(5), lapsCompleted: 11 };

    expect(sectorReference(player(5), 3)).toEqual([...P]);
    expect(sectorReference(stale, 3)).toBeNull();
    expect(select(input({ player: stale, ahead: AHEAD_SLOW_S2 }), 11, ALL, EMPTY_MEMORY)).toBeNull();
  });

  it("uses the window sizes the spec sets", () => {
    expect(SECTOR_REFERENCE_LAPS).toBe(3);
    expect(SECTOR_RECENT_LAPS).toBe(5);
  });

  it("gives the deltas player minus target, positive where the player is slower, and the pace gap as their sum", () => {
    const deltas = sectorDeltas(input({ leader: LEADER_MOST }), LEADER_MOST);

    expect(deltas).toEqual([0.125, 0.5, -0.125]);
    expect(paceGapOf(deltas ?? [])).toBe(0.5);
    // No reference on one side: no deltas.
    expect(sectorDeltas(input({ player: { ...player(), recentLaps: [] } }), LEADER_MOST)).toBeNull();
  });
});

// ─── The pictures and their thresholds ──────────────────────────────────────

describe("the leader's picture", () => {
  const withLeader = (sectors: readonly number[], playerSectors: readonly number[] = P) =>
    leaderPicture({
      sectorCount: playerSectors.length,
      classPosition: 3,
      player: player(5, playerSectors),
      leader: car(20, sectors, { gap: null }),
      ahead: null,
      behind: null,
    });

  it("most of it in sector two, quicker in sector three — the spec's example", () => {
    expect(leaderPicture(input({ leader: LEADER_MOST }))).toEqual({
      line: "leader",
      target: "leader",
      carIdx: 20,
      carNumber: "3",
      shape: "slower",
      pace: 0.5,
      lossShape: "most",
      lossSector: 2,
      gainShape: null,
      gainSector: 3,
      sectorDelta: null,
    });
  });

  it("PACE_LEVEL_S: a pace gap of 0.20 speaks, 0.19 is level and silent, on both sides", () => {
    expect(PACE_LEVEL_S).toBe(0.2);
    expect(withLeader([29.8, 40, 50])?.shape).toBe("slower");
    expect(withLeader([29.81, 40, 50])).toBeNull();
    expect(withLeader([30.2, 40, 50])?.shape).toBe("quicker");
    expect(withLeader([30.19, 40, 50])).toBeNull();
  });

  it("PACE_GAP_MAX_S: a pace gap of 5 s speaks, 5.1 s is not racing and silent", () => {
    expect(PACE_GAP_MAX_S).toBe(5);
    expect(withLeader([25, 40, 50])?.pace).toBe(5);
    expect(withLeader([24.9, 40, 50])).toBeNull();
    expect(withLeader([35.1, 40, 50])).toBeNull();
  });

  it("SECTOR_DELTA_MIN_S on the loss: a sector 0.10 slower is named, 0.09 is not", () => {
    expect(SECTOR_DELTA_MIN_S).toBe(0.1);
    // Three sectors 0.09 slower each: slower by 0.27, but no sector stands out — the pace alone.
    expect(withLeader([29.91, 39.91, 49.91])).toMatchObject({
      shape: "slower",
      lossShape: null,
      lossSector: null,
      gainSector: null,
    });
    expect(withLeader([29.9, 39.91, 49.91])).toMatchObject({ shape: "slower", lossShape: "largest", lossSector: 1 });
  });

  it("SECTOR_DELTA_MIN_S on the gain: a sector 0.10 quicker is named, 0.09 is not", () => {
    expect(withLeader([29.5, 40, 50.1])).toMatchObject({ lossSector: 1, gainSector: 3 });
    expect(withLeader([29.5, 40, 50.09])).toMatchObject({ lossSector: 1, gainSector: null });
  });

  it("SECTOR_MOST_SHARE: the worst sector at half the loss is most, under half is the largest", () => {
    expect(SECTOR_MOST_SHARE).toBe(0.5);
    const four = [30, 40, 50, 20];

    // Losses 0.25 + 0.25 + 0.5 = 1.0, the worst exactly half: most.
    expect(withLeader([29.75, 39.75, 49.5, 20.25], four)).toMatchObject({
      lossShape: "most",
      lossSector: 3,
      gainSector: 4,
    });
    // Losses 0.25 + 0.25 + 0.375, the worst 0.43 of them: the largest.
    expect(withLeader([29.75, 39.75, 49.625, 20.25], four)).toMatchObject({
      lossShape: "largest",
      lossSector: 3,
      gainSector: 4,
    });
  });

  it("slower in every sector: the worst one is named, and `every` never comes (#2251)", () => {
    expect(leaderPicture(input({ leader: LEADER_EVERY }))).toMatchObject({
      shape: "slower",
      lossShape: "largest",
      lossSector: 2,
      gainSector: null,
    });
  });

  it("on a two-sector track both halves slower is most of it in the worse", () => {
    expect(withLeader([29.75, 39.5], [30, 40])).toMatchObject({ lossShape: "most", lossSector: 2, gainSector: null });
  });

  it("quicker than the leader: the shape, the pace and the sector where the leader is quicker", () => {
    expect(leaderPicture(input({ leader: LEADER_SLOWER_THAN_US }))).toEqual({
      line: "leader",
      target: "leader",
      carIdx: 20,
      carNumber: "3",
      shape: "quicker",
      pace: -0.625,
      lossShape: null,
      lossSector: 2,
      gainShape: null,
      gainSector: null,
      sectorDelta: null,
    });
  });

  it("is silent about a leader the sim reports no lap count for (retired, in the garage), however its old laps read", () => {
    expect(leaderPicture(input({ leader: { ...LEADER_MOST, lapsCompleted: null } }))).toBeNull();
    // The positive control: the same leader still running.
    expect(leaderPicture(input({ leader: LEADER_MOST }))?.shape).toBe("slower");
  });

  it("is silent on a track with one sector, with no leader, or with no reference on either side", () => {
    expect(withLeader([29], [30])).toBeNull();
    expect(leaderPicture(input())).toBeNull();
    expect(
      leaderPicture(input({ leader: { ...LEADER_MOST, recentLaps: LEADER_MOST.recentLaps.slice(1) } })),
    ).toBeNull();
  });
});

describe("the neighbours' pictures", () => {
  const ahead = (sectors: readonly number[], gap: number | null = 1) =>
    neighbourPicture(input({ ahead: car(12, sectors, { carNumber: "12", gap }) }), "ahead");
  const behind = (sectors: readonly number[], gap: number | null = 1) =>
    neighbourPicture(input({ behind: car(7, sectors, { carNumber: "7", gap }) }), "behind");

  it("the car ahead: the sector where it is slower than the player by the most", () => {
    expect(neighbourPicture(input({ ahead: AHEAD_SLOW_S2 }), "ahead")).toEqual({
      line: "ahead",
      target: "ahead",
      carIdx: 12,
      carNumber: "12",
      shape: null,
      pace: null,
      lossShape: null,
      lossSector: null,
      gainShape: null,
      gainSector: 2,
      sectorDelta: 0.25,
    });
    expect(ahead([30.25, 40.5, 50])?.gainSector).toBe(2);
  });

  it("the car behind: the sector where it is quicker than the player by the most", () => {
    expect(neighbourPicture(input({ behind: BEHIND_QUICK_S3 }), "behind")).toEqual({
      line: "behind",
      target: "behind",
      carIdx: 7,
      carNumber: "7",
      shape: null,
      pace: null,
      lossShape: null,
      lossSector: 3,
      gainShape: null,
      gainSector: null,
      sectorDelta: 0.25,
    });
  });

  it("SECTOR_CHANCE_MIN_S: 0.15 is a chance, 0.14 is not, on both sides", () => {
    expect(SECTOR_CHANCE_MIN_S).toBe(0.15);
    expect(ahead([30, 40.15, 50])?.gainSector).toBe(2);
    expect(ahead([30, 40.14, 50])).toBeNull();
    expect(behind([30, 40, 49.85])?.lossSector).toBe(3);
    expect(behind([30, 40, 49.86])).toBeNull();
  });

  it("SECTOR_BATTLE_GAP_S: a neighbour 3.0 s away is a fight, 3.1 s or an unknown gap is not", () => {
    expect(SECTOR_BATTLE_GAP_S).toBe(3);
    expect(ahead([30, 40.25, 50], 3)?.gainSector).toBe(2);
    expect(ahead([30, 40.25, 50], 3.1)).toBeNull();
    expect(ahead([30, 40.25, 50], null)).toBeNull();
    expect(behind([30, 40, 49.75], 3)?.lossSector).toBe(3);
    expect(behind([30, 40, 49.75], 3.1)).toBeNull();
  });

  it("names nothing where the neighbour is only quicker (ahead) or only slower (behind)", () => {
    expect(ahead([29.75, 40, 50])).toBeNull();
    expect(behind([30.25, 40, 50])).toBeNull();
  });

  it("is silent on a track with one sector", () => {
    const one = { ...input(), sectorCount: 1, player: player(5, [30]) };

    expect(neighbourPicture({ ...one, ahead: car(12, [30.5]) }, "ahead")).toBeNull();
  });
});

describe("the pace against a neighbour (#2251)", () => {
  const pace = (side: "ahead" | "behind", sectors: readonly number[], gap: number | null = 20) =>
    neighbourPacePicture(input({ [side]: car(12, sectors, { gap }) }), side);

  it("a car 20 s away, and one whose gap can't be read: the pace and the sector most of it is in", () => {
    for (const gap of [20, null]) {
      expect(pace("ahead", [30, 40.5, 50], gap)).toEqual({
        line: "pace-ahead",
        target: "ahead",
        carIdx: 12,
        carNumber: "12",
        shape: "quicker",
        pace: -0.5,
        lossShape: null,
        lossSector: null,
        gainShape: "most",
        gainSector: 2,
        sectorDelta: null,
      });
    }

    expect(pace("behind", [30, 39.5, 50])).toMatchObject({
      line: "pace-behind",
      shape: "slower",
      pace: 0.5,
      lossShape: "most",
      lossSector: 2,
      gainShape: null,
      gainSector: null,
    });
  });

  it("names one sector in the direction of the line and no exception to it", () => {
    // Quicker by 0.5 in sector two, slower by 0.25 in sector one.
    expect(pace("ahead", [29.75, 40.5, 50])).toMatchObject({ gainSector: 2, lossSector: null });
    expect(pace("behind", [30.25, 39.5, 50])).toMatchObject({ lossSector: 2, gainSector: null });
  });

  it("half of the time in one sector is most of it, under half the largest part, in both directions", () => {
    expect(pace("ahead", [30.25, 40.5, 50.25])).toMatchObject({ gainShape: "most", gainSector: 2 });
    expect(pace("ahead", [30.25, 40.375, 50.25])).toMatchObject({ gainShape: "largest", gainSector: 2 });
    expect(pace("behind", [29.75, 39.5, 49.75])).toMatchObject({ lossShape: "most", lossSector: 2 });
    expect(pace("behind", [29.75, 39.625, 49.75])).toMatchObject({ lossShape: "largest", lossSector: 2 });
  });

  it("no sector at the bar: the pace alone", () => {
    expect(pace("ahead", [30.09, 40.09, 50.09])).toMatchObject({ shape: "quicker", gainShape: null, gainSector: null });
    expect(pace("ahead", [30.1, 40.09, 50.09])).toMatchObject({ gainShape: "largest", gainSector: 1 });
  });

  it("is level under 0.2 s and too far apart above 5 s", () => {
    expect(pace("ahead", [30.2, 40, 50])).not.toBeNull();
    expect(pace("ahead", [30.19, 40, 50])).toBeNull();
    expect(pace("behind", [25, 40, 50])).not.toBeNull();
    expect(pace("behind", [24.9, 40, 50])).toBeNull();
  });

  it("is silent with no such car, a retired one, or one sector", () => {
    expect(neighbourPacePicture(input(), "ahead")).toBeNull();
    expect(
      neighbourPacePicture(input({ ahead: { ...car(12, [31, 40, 50]), lapsCompleted: null } }), "ahead"),
    ).toBeNull();
    expect(
      neighbourPacePicture({ ...input(), sectorCount: 1, player: player(5, [30]), ahead: car(12, [31]) }, "ahead"),
    ).toBeNull();
  });
});

// ─── The selection ───────────────────────────────────────────────────────────

describe("the selection", () => {
  const everyoneDue = input({ leader: LEADER_MOST, ahead: AHEAD_SLOW_S2, behind: BEHIND_QUICK_S3 });

  it("serves ahead, then behind, then the leader, and for one neighbour the sector call before the pace", () => {
    const order: SectorLine[] = ["ahead", "pace-ahead", "behind", "pace-behind", "leader"];

    order.forEach((line, i) => {
      expect(select(everyoneDue, 5, only(...order.slice(i)), EMPTY_MEMORY)?.line).toBe(line);
    });
    expect(select(everyoneDue, 5, only(), EMPTY_MEMORY)).toBeNull();
  });

  it("the pace line may speak about a car whose sector call has nothing new", () => {
    const m = memory({ ahead: { picture: neighbourPicture(everyoneDue, "ahead") as SectorPicture, lap: 3 } }, 3);

    expect(select({ ...everyoneDue, behind: null }, 5, ALL, m)?.line).toBe("pace-ahead");
    expect(select({ ...everyoneDue, behind: null }, 5, WITHOUT_PACE, m)?.line).toBe("leader");
  });

  it("the neighbour last spoken of goes second, whichever of its lines it was", () => {
    const ahead = neighbourPacePicture(everyoneDue, "ahead") as SectorPicture;
    const behind = neighbourPicture(everyoneDue, "behind") as SectorPicture;
    const spokenOfAhead = { "pace-ahead": { picture: ahead, lap: 3 } };

    expect(select(everyoneDue, 5, ALL, EMPTY_MEMORY)?.line).toBe("ahead");
    expect(select(everyoneDue, 5, ALL, memory(spokenOfAhead, 3))?.line).toBe("behind");
    expect(
      select(everyoneDue, 7, ALL, memory({ ...spokenOfAhead, behind: { picture: behind, lap: 5 } }, 5))?.line,
    ).toBe("ahead");
  });

  it("a voice without the pace contracts keeps the sector calls, and nothing is starved for it", () => {
    const far = input({ leader: LEADER_MOST, ahead: { ...AHEAD_SLOW_S2, gapSeconds: 20 } });

    expect(select(far, 5, ALL, EMPTY_MEMORY)?.line).toBe("pace-ahead");
    expect(select(far, 5, WITHOUT_PACE, EMPTY_MEMORY)?.line).toBe("leader");
  });

  it("a line that what was just heard speaks against gives way to the next one", () => {
    const holds = (p: SectorPicture) => p.line !== "pace-ahead";
    const far = input({ ahead: { ...AHEAD_SLOW_S2, gapSeconds: 20 }, behind: { ...BEHIND_QUICK_S3, gapSeconds: 20 } });

    expect(select(far, 5, ALL, EMPTY_MEMORY)?.line).toBe("pace-ahead");
    expect(select(far, 5, ALL, EMPTY_MEMORY, { holds })?.line).toBe("pace-behind");
  });

  it("keeps two laps between calls, whichever line", () => {
    expect(SECTOR_CALL_MIN_LAPS).toBe(2);
    const afterLeader = memory({}, 5);

    expect(select(everyoneDue, 6, ALL, afterLeader)).toBeNull();
    expect(select(everyoneDue, 7, ALL, afterLeader)?.target).toBe("ahead");
    // The positive control: with the spacing removed, the next lap's due line speaks.
    expect(select(everyoneDue, 6, ALL, afterLeader, { minLaps: 0 })?.target).toBe("ahead");
  });

  it("an empty selection when nothing is due", () => {
    const said = (picture: SectorPicture | null) => ({ picture: picture as SectorPicture, lap: 3 });
    const pictures = {
      ahead: said(neighbourPicture(everyoneDue, "ahead")),
      "pace-ahead": said(neighbourPacePicture(everyoneDue, "ahead")),
      behind: said(neighbourPicture(everyoneDue, "behind")),
      "pace-behind": said(neighbourPacePicture(everyoneDue, "behind")),
      leader: said(leaderPicture(everyoneDue)),
    };

    expect(select(everyoneDue, 5, ALL, memory(pictures, 3))).toBeNull();
  });

  it("is silent on a track with one sector", () => {
    const one: SectorComparisonInput = {
      sectorCount: 1,
      classPosition: 3,
      player: player(5, [30]),
      leader: car(20, [29]),
      ahead: car(12, [31]),
      behind: car(7, [29]),
    };

    expect(select(one, 5, ALL, EMPTY_MEMORY)).toBeNull();
  });
});

describe("when a line is due again", () => {
  /** The pace line about car 12, 20 s ahead and `pace` s a lap quicker (negative: slower), all in one sector. */
  const paceAhead = (pace: number, sector = 1, carIdx = 12): SectorPicture =>
    neighbourPacePicture(
      input({
        ahead: car(
          carIdx,
          P.map((t, k) => (k === sector - 1 ? t - pace : t)),
          { gap: 20 },
        ),
      }),
      "ahead",
    ) as SectorPicture;
  const due = (picture: SectorPicture, last: SectorPicture) =>
    pictureDue(picture, 0, memory({ [picture.line]: { picture: last, lap: 1 } }));

  it("a series of 4.2, 3.1, 2.4 and 1.8 is said at 4.2 and 2.4", () => {
    const said: number[] = [];
    let m = EMPTY_MEMORY;

    for (const pace of [4.2, 3.1, 2.4, 1.8]) {
      const picture = paceAhead(pace);

      if (!pictureDue(picture, 0, m)) continue;

      said.push(pace);
      m = memory({ "pace-ahead": { picture, lap: 1 } });
    }

    expect(said).toEqual([4.2, 2.4]);
  });

  it("needs both 0.3 s and a third of what was said", () => {
    expect(PACE_DRIFT_S).toBe(0.3);
    expect(PACE_DRIFT_SHARE).toBeCloseTo(1 / 3);
    // A third of 0.6 is 0.2: the 0.3 s decides.
    expect(due(paceAhead(0.9), paceAhead(0.6))).toBe(true);
    expect(due(paceAhead(0.89), paceAhead(0.6))).toBe(false);
    // A third of 1.5 is 0.5: the share decides.
    expect(due(paceAhead(2), paceAhead(1.5))).toBe(true);
    expect(due(paceAhead(1.99), paceAhead(1.5))).toBe(false);
    expect(due(paceAhead(1), paceAhead(1.5))).toBe(true);
  });

  it("another car or the other direction is news, another sector alone is not", () => {
    expect(due(paceAhead(0.5), paceAhead(0.5))).toBe(false);
    expect(due(paceAhead(0.5, 2), paceAhead(0.5, 1))).toBe(false);
    expect(due(paceAhead(0.5, 1, 14), paceAhead(0.5))).toBe(true);
    expect(due(paceAhead(0.2), paceAhead(-0.2))).toBe(true);
  });

  it("the full leader comparison goes by the same rule and never repeats unchanged", () => {
    const leader = leaderPicture(input({ leader: LEADER_MOST })) as SectorPicture;

    expect(due(leader, leader)).toBe(false);
    expect(due({ ...leader, lossSector: 1 }, leader)).toBe(false);
    expect(due({ ...leader, pace: 0.8 }, leader)).toBe(true);
  });

  it("a sector call is due for another car or another sector, never for its size", () => {
    const ahead = neighbourPicture(input({ ahead: AHEAD_SLOW_S2 }), "ahead") as SectorPicture;

    expect(due(ahead, ahead)).toBe(false);
    expect(due({ ...ahead, sectorDelta: 2 }, ahead)).toBe(false);
    expect(due({ ...ahead, gainSector: 3 }, ahead)).toBe(true);
    expect(due({ ...ahead, carIdx: 99 }, ahead)).toBe(true);
  });

  it("a gap moving back and forth over 3 s repeats neither line", () => {
    const near = input({ ahead: AHEAD_SLOW_S2 });
    const far = input({ ahead: { ...AHEAD_SLOW_S2, gapSeconds: 3.5 } });
    const spoken: Partial<Record<SectorLine, SpokenSectorPicture>> = {};
    const heard: (SectorLine | null)[] = [];

    [near, far, near, far, near].forEach((c, i) => {
      const lap = 5 + 2 * i;
      // The cars keep their five recorded laps: only the gap moves here.
      const picture = select(c, lap, ALL, memory(spoken));

      heard.push(picture?.line ?? null);

      if (picture !== null) spoken[picture.line] = { picture, lap };
    });

    expect(heard).toEqual(["ahead", "pace-ahead", null, null, null]);
  });
});

describe("the leader (#2251, decision 3)", () => {
  /** The leader `pace` s a lap quicker, half in sector one and half in sector two. */
  const leaderBy = (pace: number, carIdx = 20) => car(carIdx, [30 - pace / 2, 40 - pace / 2, 50], { gap: null });
  const at = (classPosition: number | null, pace = 0.5, overrides: Partial<SectorComparisonInput> = {}) =>
    input({ classPosition, leader: leaderBy(pace), ...overrides });
  const line = (c: SectorComparisonInput, isSelectable = ALL, m = EMPTY_MEMORY, now = 0) =>
    select(c, 5, isSelectable, m, { now })?.line ?? null;

  it("P1 hears nothing", () => {
    expect(line(at(1))).toBeNull();
    expect(line(at(1, 0.5, { leader: null }))).toBeNull();
  });

  it("P2 hears nothing extra while a car ahead call is available, whichever of the two", () => {
    const p2 = at(2, 0.5, { ahead: { ...leaderBy(0.5), gapSeconds: 1 } });

    expect(line(p2)).toBe("pace-ahead");
    expect(line(p2, only("ahead", "leader", "leader-short"))).toBeNull();
    expect(line(p2, only("leader", "leader-short"))).toBe("leader");
  });

  it("P3 within a second a lap hears it in full, just above only the pace", () => {
    expect(LEADER_FIGHT_PACE_S).toBe(1);
    expect(line(at(3, 1))).toBe("leader");
    expect(line(at(3, 1.01))).toBe("leader-short");
    expect(line(at(3, -1))).toBe("leader");
  });

  it("P4, and an unknown position, hear the pace alone, without a sector", () => {
    for (const position of [4, 16, null]) {
      expect(select(at(position), 5, ALL, EMPTY_MEMORY)).toMatchObject({
        line: "leader-short",
        shape: "slower",
        pace: 0.5,
        lossShape: null,
        lossSector: null,
        gainSector: null,
      });
    }
  });

  it("says being quicker than the leader too", () => {
    expect(leaderShortPicture(input({ leader: LEADER_SLOWER_THAN_US }))).toMatchObject({
      shape: "quicker",
      pace: -0.625,
      lossSector: null,
    });
  });

  it("the short line waits 15 minutes after the last leader line of either kind", () => {
    expect(LEADER_CONTEXT_MS).toBe(900_000);
    const said = memory({ leader: { picture: leaderPicture(at(3)) as SectorPicture, lap: 1 } }, null, 1000);

    expect(line(at(4), ALL, said, 1000 + LEADER_CONTEXT_MS - 1)).toBeNull();
    expect(line(at(4), ALL, said, 1000 + LEADER_CONTEXT_MS)).toBe("leader-short");
  });

  it("neither a moved pace, a new leader nor a lost place makes it due sooner", () => {
    const said = memory({ "leader-short": { picture: leaderShortPicture(at(4)) as SectorPicture, lap: 1 } }, null, 0);

    expect(line(at(4, 3), ALL, said, 60_000)).toBeNull();
    expect(line(at(4, 0.5, { leader: leaderBy(0.5, 21) }), ALL, said, 60_000)).toBeNull();
    // Third within a second: the full comparison is its own line, and due. Fourth again: silence.
    expect(line(at(3), ALL, said, 60_000)).toBe("leader");
    expect(line(at(4), ALL, said, 120_000)).toBeNull();
  });

  it("gives way to a neighbour and stays due", () => {
    const c = at(4, 0.5, { ahead: { ...AHEAD_SLOW_S2, gapSeconds: 20 } });

    expect(line(c)).toBe("pace-ahead");
    const m = memory({ "pace-ahead": { picture: neighbourPacePicture(c, "ahead") as SectorPicture, lap: 3 } }, 3);

    expect(line(c, ALL, m)).toBe("leader-short");
  });
});

describe("what was just heard about a neighbour (#2251, decision 2)", () => {
  const NOW = 1_000_000;
  const picture = (side: "ahead" | "behind", shape: "slower" | "quicker") =>
    neighbourPacePicture(
      input({ [side]: car(12, shape === "slower" ? [29.5, 40, 50] : [30.5, 40, 50]) }),
      side,
    ) as SectorPicture;
  const racing =
    (side: "ahead" | "behind", trend: "closing" | "opening" | "steady" | null, carIdx = 12) =>
    (): ReturnType<RacingClassNeighborsResolver> => ({ ahead: null, behind: null, [side]: { carIdx, trend } });

  beforeEach(() => _resetSaidAboutCars());
  afterEach(() => _resetSaidAboutCars());

  it.each([
    ["ahead", "quicker", "opening", "closing"],
    ["ahead", "slower", "closing", "opening"],
    ["behind", "slower", "opening", "closing"],
    ["behind", "quicker", "closing", "opening"],
  ] as const)("a car %s we are %s than: a gap %s disagrees, a gap %s does not", (side, shape, against, along) => {
    expect(paceLineHolds(picture(side, shape), NOW, racing(side, against))).toBe(false);
    expect(paceLineHolds(picture(side, shape), NOW, racing(side, along))).toBe(true);
    expect(paceLineHolds(picture(side, shape), NOW, racing(side, "steady"))).toBe(true);
    expect(paceLineHolds(picture(side, shape), NOW, racing(side, null))).toBe(true);
  });

  it("a car that is not racing, in the pits say, gets no pace line; a reader that can't say allows it", () => {
    expect(paceLineHolds(picture("ahead", "quicker"), NOW, () => ({ ahead: null, behind: null }))).toBe(false);
    expect(paceLineHolds(picture("ahead", "quicker"), NOW, racing("ahead", null, 31))).toBe(false);
    expect(paceLineHolds(picture("ahead", "quicker"), NOW, () => null)).toBe(false);
    expect(paceLineHolds(picture("ahead", "quicker"), NOW, () => undefined)).toBe(true);
  });

  it("a gap told 29 s ago keeps the line back, one told 31 s ago or about another car does not", () => {
    const event = { event: "lap.completed", timestamp: 0, telemetry: null, data: {} } as never;
    const holds = () => paceLineHolds(picture("ahead", "quicker"), NOW, () => undefined);

    expect(GAP_JUST_SAID_MS).toBe(30_000);
    recordSaid(event, 12, { gap: 4 }, NOW - 31_000);
    expect(holds()).toBe(true);
    recordSaid(event, 12, { gap: 4 }, NOW - 29_000);
    expect(holds()).toBe(false);
    recordSaid(event, 31, { gap: 4 }, NOW - 29_000);
    expect(holds()).toBe(true);
  });

  it("never keeps a sector call or a leader line back", () => {
    const pits = () => ({ ahead: null, behind: null });

    expect(paceLineHolds(neighbourPicture(input({ ahead: AHEAD_SLOW_S2 }), "ahead") as SectorPicture, NOW, pits)).toBe(
      true,
    );
    expect(paceLineHolds(leaderPicture(input({ leader: LEADER_MOST })) as SectorPicture, NOW, pits)).toBe(true);
  });
});

// ─── Through the engine ─────────────────────────────────────────────────────

const mockLogger = {
  trace: vi.fn(),
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  createScope: vi.fn(),
  withLevel: vi.fn(),
};

function createMockBus(): IEventBus & { publishEvent: (name: SimEventName, data: object) => void } {
  const handlers = new Map<SimEventName, Set<(e: SimEventOf<SimEventName>) => void>>();

  return {
    subscribe: <T extends SimEventName>(name: T, handler: (e: SimEventOf<T>) => void) => {
      let set = handlers.get(name);

      if (!set) {
        set = new Set();
        handlers.set(name, set);
      }

      set.add(handler as (e: SimEventOf<SimEventName>) => void);

      return () => handlers.get(name)?.delete(handler as (e: SimEventOf<SimEventName>) => void);
    },
    unsubscribe: <T extends SimEventName>(name: T, handler: (e: SimEventOf<T>) => void) => {
      handlers.get(name)?.delete(handler as (e: SimEventOf<SimEventName>) => void);
    },
    publish: (event: SimEventOf<SimEventName>) => {
      for (const handler of Array.from(handlers.get(event.event as SimEventName) ?? [])) handler(event);
    },
    publishEvent(name: SimEventName, data: object) {
      this.publish({
        event: name,
        timestamp: Date.now(),
        telemetry: null as unknown,
        data: data as never,
      } as SimEventOf<SimEventName>);
    },
  };
}

/** The Default voice's entries as the specs draw them; the bundled ones must equal them (the last test). */
const LEADER_ENTRY: CalloutScriptEntry = {
  comment: "Pace check against the class leader.",
  test: "Harness → Sectors → Leader pace, most of it with a gain.",
  sequence: [
    {
      case: "sectorComparison.paceShape",
      of: {
        slower: [
          "pool:sector-comparison/leader-slower",
          "{{sectorComparison.paceSeconds}}",
          "{{sectorComparison.paceDecimal}}",
          {
            case: "sectorComparison.lossShape",
            of: {
              most: ["pool:sector-comparison/loss-most", "{{sectorComparison.lossSector}}"],
              largest: ["pool:sector-comparison/loss-largest", "{{sectorComparison.lossSector}}"],
              every: ["pool:sector-comparison/loss-every"],
            },
          },
          { optional: ["pool:sector-comparison/gain", "{{sectorComparison.gainSector}}"] },
        ],
        quicker: [
          "pool:sector-comparison/leader-quicker",
          "{{sectorComparison.paceSeconds}}",
          "{{sectorComparison.paceDecimal}}",
          { optional: ["pool:sector-comparison/leader-gain", "{{sectorComparison.lossSector}}"] },
        ],
      },
    },
  ],
};

/** The driver by first name, else the car by number (#2230). */
const WHO = {
  if: "sectorComparison.hasDriverName",
  then: ["{{sectorComparison.driverName}}"],
  else: ["{{sectorComparison.carNumber}}"],
};

const AHEAD_ENTRY: CalloutScriptEntry = {
  comment: "The car ahead is slower in one sector.",
  test: "Harness → Sectors → Chance on the car ahead.",
  sequence: [
    WHO,
    "pool:sector-comparison/ahead-slower",
    "{{sectorComparison.gainSector}}",
    "pool:sector-comparison/sector-worth",
    "{{sectorComparison.sectorSeconds}}",
    "{{sectorComparison.sectorDecimal}}",
  ],
};

const BEHIND_ENTRY: CalloutScriptEntry = {
  comment: "The car behind is quicker in one sector.",
  test: "Harness → Sectors → Car behind quicker.",
  sequence: [
    WHO,
    "pool:sector-comparison/behind-quicker",
    "{{sectorComparison.lossSector}}",
    "pool:sector-comparison/sector-worth",
    "{{sectorComparison.sectorSeconds}}",
    "{{sectorComparison.sectorDecimal}}",
  ],
};

/** A pace line: the car, which way and by how much, and the one sector that contributes the most. */
function paceEntry(slower: string, quicker: string, test: string): CalloutScriptEntry {
  const branch = (tail: string, shape: string, largest: string, sector: string) => [
    `pool:sector-comparison/${tail}`,
    "{{sectorComparison.paceSeconds}}",
    "{{sectorComparison.paceDecimal}}",
    {
      case: `sectorComparison.${shape}`,
      of: {
        most: ["pool:sector-comparison/loss-most", `{{sectorComparison.${sector}}}`],
        largest: [`pool:sector-comparison/${largest}`, `{{sectorComparison.${sector}}}`],
      },
    },
  ];

  return {
    comment: "The pace against a neighbour.",
    test,
    sequence: [
      WHO,
      {
        case: "sectorComparison.paceShape",
        of: {
          slower: branch(slower, "lossShape", "loss-largest", "lossSector"),
          quicker: branch(quicker, "gainShape", "gain-most", "gainSector"),
        },
      },
    ],
  };
}

const PACE_AHEAD_ENTRY = paceEntry(
  "pace-ahead-quicker",
  "pace-ahead-slower",
  "Harness → Sectors → Pace, car ahead slower.",
);
const PACE_BEHIND_ENTRY = paceEntry(
  "pace-behind-quicker",
  "pace-behind-slower",
  "Harness → Sectors → Pace, car behind quicker.",
);

const SCRIPT = defaultScript as CalloutScript;

/** The bundled frames, the three lap-time lines the sector call follows, and the sector entries. */
function testScript(sectorEntries: Partial<Record<SectorLine, CalloutScriptEntry>>): CalloutScript {
  const scenarios: Record<string, CalloutScriptEntry> = {
    "pit-crew.fastest-lap-race": SCRIPT.scenarios["pit-crew.fastest-lap-race"],
    "pit-crew.lap-time-best": SCRIPT.scenarios["pit-crew.lap-time-best"],
    "pit-crew.lap-time-last": SCRIPT.scenarios["pit-crew.lap-time-last"],
    "test.holder": { comment: "Holds the bus.", test: "None.", sequence: ["pool:test/holder"] },
  };

  for (const [target, entry] of Object.entries(sectorEntries)) {
    scenarios[SECTOR_COMPARISON_CONTRACT_IDS[target as SectorLine]] = entry;
  }

  return { ...SCRIPT, scenarios, fragments: frameFragments(SCRIPT) };
}

/** A voice written before the pace lines (#2251): it keeps its neighbour calls. */
const WITHOUT_PACE_ENTRIES = { leader: LEADER_ENTRY, ahead: AHEAD_ENTRY, behind: BEHIND_ENTRY };
const ALL_ENTRIES = { ...WITHOUT_PACE_ENTRIES, "pace-ahead": PACE_AHEAD_ENTRY, "pace-behind": PACE_BEHIND_ENTRY };

const manifest: AudioAssetsManifest = {
  clips: [
    "sfx/IRD-tick-open.mp3",
    "sfx/IRD-tick-close.mp3",
    "sfx/IRD-ambient-pit.mp3",
    ...SECTOR_COMPARISON_CLIP_SOURCES.map(({ group, base }) => `voice/${VOICE}/${group}/${base}-01.mp3`),
    // The sector clips stop at ten, as #1573's group does.
    ...Array.from({ length: 10 }, (_, n) => `voice/${VOICE}/sector-comparison-sector/${n + 1}.mp3`),
    ...["3", "7", "12", "20"].map((n) => `voice/${VOICE}/car-number/${n}.mp3`),
    ...Array.from({ length: 60 }, (_, s) => `voice/${VOICE}/lap-time-second/${s}.mp3`),
    ...Array.from({ length: 10 }, (_, d) => `voice/${VOICE}/lap-time-decimal/${d}.mp3`),
    // The three lap lines: 1:23.400 read every way they read it.
    `voice/${VOICE}/fastest-lap/yours-01.mp3`,
    `voice/${VOICE}/lap-time-clock/1m23.mp3`,
    `voice/${VOICE}/lap-time-tenths/4.mp3`,
    `voice/${VOICE}/lap-time-intro/best-lap-yet.mp3`,
    `voice/${VOICE}/lap-time-minute/1.mp3`,
    `voice/${VOICE}/lap-time-last/intro-01.mp3`,
    `voice/${VOICE}/lap-time-thousandths/400.mp3`,
    `voice/${VOICE}/test/holder-01.mp3`,
  ],
  ambientLoop: "sfx/IRD-ambient-pit.mp3",
  ticks: { open: "sfx/IRD-tick-open.mp3", close: "sfx/IRD-tick-close.mp3" },
};

let bus: ReturnType<typeof createMockBus>;
let audio: FakeAudio;
let comparison: SectorComparisonInput | null;
let session: SessionClass | null;
let underCaution: boolean;
let raceFinished: boolean;
let latestLap: LapCompletedSnapshot | null;
/** The sector comparison opt-ins a test switched off. */
let sectorOff: Set<CalloutIdOf<typeof SECTOR_COMPARISON_CALLOUTS>>;
/** Whether the every-lap lap-time call is on; off unless a test puts it on. */
let everyLap: boolean;
/** The class neighbours racing now, as the catalog reads them. */
let racing: ReturnType<RacingClassNeighborsResolver>;
/** How many times the catalog has read the comparison. */
let comparisonReads: number;

/** The deps `registerPitCrew` hands the family, for a test that builds the contracts again. */
function familyDeps(isSelectable: SectorComparisonDeps["isSelectable"]): SectorComparisonDeps {
  return {
    getSectorComparison: () => comparison,
    getSessionClass: () => session,
    getUnderFullCourseCaution: () => underCaution,
    getRaceFinishedFired: () => raceFinished,
    getLapCompletedSnapshot: () => latestLap,
    getRacingClassNeighbors: () => racing,
    isSelectable,
    getCallDriversBy: () => "name",
    getDriverFirstName: () => null,
  };
}

function lapPayload(lap: number, overrides: Partial<CountedLapCompleted> = {}): LapCompletedSnapshot {
  return { lap, lapTime: 83.4, isBest: false, isFirstValid: false, sessionType: "race", ...overrides };
}

function flush(iterations = 60): void {
  for (let i = 0; i < iterations; i++) {
    audio._triggerChannelEnd(AudioChannel.Voice);
    audio._triggerChannelEnd(AudioChannel.SFX);
    vi.advanceTimersByTime(1000);
  }
}

/** That both clips played, `first` before `second`: an order check that a missing clip cannot pass. */
function expectPlayedInOrder(first: string, second: string): void {
  const played = line();

  expect(played).toContain(first);
  expect(played).toContain(second);
  expect(played.indexOf(first)).toBeLessThan(played.indexOf(second));
}

/** The voice clips played, as `<group>/<base>` with a take suffix dropped. */
function line(): string[] {
  return audio._played
    .filter((p) => p.channel === AudioChannel.Voice)
    .map((p) =>
      p.path
        .split(`voice/${VOICE}/`)[1]
        .replace(/\.mp3$/, "")
        .replace(/-01$/, ""),
    );
}

/** Only the sector-comparison call's own clips (its group, the car numbers and the sectors), in order. */
function sectorLine(): string[] {
  return line().filter((c) => /^(sector-comparison|car-number|sector-comparison-sector)\//.test(c));
}

/** The player's lap `lap` completes with the comparison as given; the lap is published and played out. */
function lapDone(lap: number, c: Partial<SectorComparisonInput> = {}, payload: Partial<CountedLapCompleted> = {}) {
  comparison = input({ player: player(lap), ...c });
  latestLap = lapPayload(lap, payload);
  bus.publishEvent("lap.completed", latestLap);
  flush();
}

function setScript(entries: Partial<Record<SectorLine, CalloutScriptEntry>> = ALL_ENTRIES): void {
  getScenarioEngine().setScripts(new Map([[VOICE, testScript(entries)]]));
}

beforeEach(() => {
  vi.useFakeTimers();
  resetSectorComparison();
  comparison = null;
  session = classifySession("Race");
  underCaution = false;
  raceFinished = false;
  latestLap = null;
  // The every-lap call is off unless a test puts it on, so a lap's line is the sector call alone.
  sectorOff = new Set();
  everyLap = false;
  comparisonReads = 0;
  racing = undefined;
  bus = createMockBus();
  audio = createFakeAudio();
  initializeAudioScenarios(bus, audio, manifest, mockLogger as never, () => VOICE);
  registerPitCrew(bus, {
    logger: mockLogger as never,
    getSessionClass: () => session,
    isCalloutEnabled: (key) =>
      familyGate(SECTOR_COMPARISON_CALLOUTS, (id) => !sectorOff.has(id))(key) &&
      familyGate(LAP_TIME_CALLOUTS, (id) => id !== "every-lap" || everyLap)(key),
    getUnderFullCourseCaution: () => underCaution,
    getRaceFinishedFired: () => raceFinished,
    getLapCompletedSnapshot: () => latestLap,
    getRacingClassNeighbors: () => racing,
    getSectorComparison: () => {
      comparisonReads++;

      return comparison;
    },
  });
  getScenarioEngine().defineContract({
    id: "test.holder",
    channel: AudioChannel.Voice,
    bus: AudioBus.Voice,
    base: "voice/{voice}",
    weight: WEIGHT.TRANSIENT,
    family: "test-holder",
  });
  setScript(WITHOUT_PACE_ENTRIES);
});

afterEach(() => {
  _resetAudioScenarios();
  _resetRadarEngine();
  _resetSpotterEngine();
  _resetPitSpeedingEngine();
  _resetPitExitCueEngine();
  _resetLimiterCueEngine();
  resetSectorComparison();
  vi.clearAllMocks();
  vi.useRealTimers();
});

/** What a sector 0.25 s apart is worth, as the sector calls end. */
const WORTH = ["sector-comparison/sector-worth", "lap-time-second/0", "lap-time-decimal/3"];

describe("the lines (the Default shape)", () => {
  it("leader, slower: the pace, most of it in sector two, quicker in sector three", () => {
    lapDone(5, { leader: LEADER_MOST });

    expect(line()).toEqual([
      "sector-comparison/leader-slower",
      "lap-time-second/0",
      "lap-time-decimal/5",
      "sector-comparison/loss-most",
      "sector-comparison-sector/2",
      "sector-comparison/gain",
      "sector-comparison-sector/3",
    ]);
  });

  it("leader, slower: the largest share, on a four-sector track", () => {
    lapDone(5, {
      sectorCount: 4,
      player: player(5, [30, 40, 50, 20]),
      leader: car(20, [29.75, 39.75, 49.625, 20.25], { gap: null }),
    });

    expect(line()).toEqual([
      "sector-comparison/leader-slower",
      "lap-time-second/0",
      "lap-time-decimal/6",
      "sector-comparison/loss-largest",
      "sector-comparison-sector/3",
      "sector-comparison/gain",
      "sector-comparison-sector/4",
    ]);
  });

  it("leader, slower in every sector: the worst one, and no gain clause", () => {
    lapDone(5, { leader: LEADER_EVERY });

    expect(line()).toEqual([
      "sector-comparison/leader-slower",
      "lap-time-second/0",
      "lap-time-decimal/6",
      "sector-comparison/loss-largest",
      "sector-comparison-sector/2",
    ]);
  });

  it("leader, quicker: the pace and the sector where the leader is quicker", () => {
    lapDone(5, { leader: LEADER_SLOWER_THAN_US });

    expect(line()).toEqual([
      "sector-comparison/leader-quicker",
      "lap-time-second/0",
      "lap-time-decimal/6",
      "sector-comparison/leader-gain",
      "sector-comparison-sector/2",
    ]);
  });

  it("ahead: the car, the sector it is slower in and what that is worth", () => {
    lapDone(5, { ahead: AHEAD_SLOW_S2 });

    expect(line()).toEqual([
      "car-number/12",
      "sector-comparison/ahead-slower",
      "sector-comparison-sector/2",
      ...WORTH,
    ]);
  });

  it("behind: the car, the sector it is quicker in and what that is worth", () => {
    lapDone(5, { behind: BEHIND_QUICK_S3 });

    expect(line()).toEqual([
      "car-number/7",
      "sector-comparison/behind-quicker",
      "sector-comparison-sector/3",
      ...WORTH,
    ]);
  });

  it("skips the whole call for a sector with no clip (sector eleven), and speaks sector ten (the positive control)", () => {
    const eleven = Array.from({ length: 11 }, () => 20);
    const slowAt = (k: number) => eleven.map((t, i) => (i === k ? t + 0.25 : t));

    lapDone(5, {
      sectorCount: 11,
      player: player(5, eleven),
      ahead: car(12, slowAt(10), { carNumber: "12" }),
    });
    expect(line()).toEqual([]);

    lapDone(7, {
      sectorCount: 11,
      player: player(7, eleven),
      ahead: car(12, slowAt(9), { carNumber: "12", lastLap: 7 }),
    });
    expect(line()).toEqual([
      "car-number/12",
      "sector-comparison/ahead-slower",
      "sector-comparison-sector/10",
      ...WORTH,
    ]);
  });

  it("skips the call about a car with no number", () => {
    lapDone(5, { ahead: { ...AHEAD_SLOW_S2, carNumber: null } });

    expect(line()).toEqual([]);
  });
});

describe("the gates at the line", () => {
  it("speaks in a race and not in practice or qualifying", () => {
    session = classifySession("Practice");
    lapDone(5, { ahead: AHEAD_SLOW_S2 });
    session = classifySession("Lone Qualify");
    lapDone(5, { ahead: AHEAD_SLOW_S2 });
    expect(line()).toEqual([]);

    session = classifySession("Race");
    lapDone(5, { ahead: AHEAD_SLOW_S2 });
    expect(sectorLine()).toContain("sector-comparison/ahead-slower");
  });

  it("is silent on a lap that carried a caution, and speaks the same lap under green", () => {
    lapDone(5, { ahead: AHEAD_SLOW_S2 }, { wasCaution: true });
    expect(line()).toEqual([]);

    lapDone(5, { ahead: AHEAD_SLOW_S2 });
    expect(sectorLine()).toContain("sector-comparison/ahead-slower");
  });

  it("is silent with a caution out at the line, and nothing is selected or stashed for it", () => {
    underCaution = true;
    lapDone(5, { ahead: AHEAD_SLOW_S2 });

    expect(line()).toEqual([]);
    expect(readSectorComparisonDebugState().pendingSelections).toBe(0);
  });

  it("is silent once the race has finished for the player", () => {
    raceFinished = true;
    lapDone(5, { ahead: AHEAD_SLOW_S2 });

    expect(line()).toEqual([]);
  });

  it("is silent on a lap the sim did not count", () => {
    comparison = input({ ahead: AHEAD_SLOW_S2 });
    latestLap = { lap: 5, isBest: false, isFirstValid: false, lapIsValid: false, sessionType: "race" };
    bus.publishEvent("lap.completed", latestLap);
    flush();

    expect(line()).toEqual([]);
  });

  it("builds the comparison once per lap for the five contracts, and keeps one answer for all", () => {
    lapDone(5, { leader: LEADER_MOST, ahead: AHEAD_SLOW_S2, behind: BEHIND_QUICK_S3 });

    // One build decides for all five contracts; the one call that speaks
    // reads it once more at its gate, to check the named car is still there.
    expect(comparisonReads).toBe(2);
    expect(readSectorComparisonDebugState().pendingSelections).toBe(1);
    expect(sectorLine()[0]).toBe("car-number/12");
  });

  it("keeps a refused lap's answer too, so the other contracts read it without building the comparison again", () => {
    comparison = input({ player: player(5, P, false), ahead: AHEAD_SLOW_S2 });
    latestLap = lapPayload(5);
    bus.publishEvent("lap.completed", latestLap);
    flush();

    expect(comparisonReads).toBe(1);
    expect(readSectorComparisonDebugState().pendingSelections).toBe(1);
    expect(line()).toEqual([]);
  });

  it("speaks nothing about a retired class leader, and the leader call stays silent after it", () => {
    lapDone(5, { leader: { ...LEADER_MOST, lapsCompleted: null } });
    expect(line()).toEqual([]);

    // The positive control: the leader still running is called.
    lapDone(5, { leader: LEADER_MOST });
    expect(sectorLine()[0]).toBe("sector-comparison/leader-slower");
  });

  it("is silent when the player's own lap was not recorded clean, and speaks when it was", () => {
    comparison = input({ player: player(5, P, false), ahead: AHEAD_SLOW_S2 });
    latestLap = lapPayload(5);
    bus.publishEvent("lap.completed", latestLap);
    flush();
    expect(line()).toEqual([]);

    lapDone(5, { ahead: AHEAD_SLOW_S2 });
    expect(sectorLine()).toContain("sector-comparison/ahead-slower");
  });

  it("is silent with no comparison at all (outside a race, no sectors)", () => {
    latestLap = lapPayload(5);
    bus.publishEvent("lap.completed", latestLap);
    flush();

    expect(line()).toEqual([]);
  });

  it("each opt-in silences only its own target, and the next one due speaks", () => {
    sectorOff.add("ahead");
    lapDone(5, { leader: LEADER_MOST, ahead: AHEAD_SLOW_S2, behind: BEHIND_QUICK_S3 });

    expect(sectorLine()).toEqual([
      "car-number/7",
      "sector-comparison/behind-quicker",
      "sector-comparison-sector/3",
      "sector-comparison/sector-worth",
    ]);
  });
});

describe("the cadence", () => {
  const all = { leader: LEADER_MOST, ahead: AHEAD_SLOW_S2, behind: BEHIND_QUICK_S3 };

  it("serves ahead, behind and the leader on every other lap, in that order", () => {
    lapDone(5, all);
    expect(sectorLine()).toEqual([
      "car-number/12",
      "sector-comparison/ahead-slower",
      "sector-comparison-sector/2",
      "sector-comparison/sector-worth",
    ]);

    audio._played.length = 0;
    lapDone(6, all);
    expect(sectorLine()).toEqual([]);

    lapDone(7, all);
    expect(sectorLine()).toEqual([
      "car-number/7",
      "sector-comparison/behind-quicker",
      "sector-comparison-sector/3",
      "sector-comparison/sector-worth",
    ]);

    audio._played.length = 0;
    lapDone(8, all);
    lapDone(9, all);
    expect(sectorLine()[0]).toBe("sector-comparison/leader-slower");

    // Everything said and nothing changed: silence.
    audio._played.length = 0;
    lapDone(11, all);
    lapDone(13, all);
    expect(sectorLine()).toEqual([]);
  });

  it("a car ahead with news on every eligible lap does not keep the car behind from being heard", () => {
    const slowIn = (sector: number, lastLap: number) =>
      car(
        12,
        P.map((t, i) => (i === sector ? t + 0.25 : t)),
        { gap: 1.5, lastLap },
      );
    const quickIn = (sector: number, lastLap: number) =>
      car(
        7,
        P.map((t, i) => (i === sector ? t - 0.25 : t)),
        { gap: 1.2, lastLap },
      );
    const spokenOf = [5, 7, 9, 11].map((lap, i) => {
      audio._played.length = 0;
      lapDone(lap, { player: player(lap), ahead: slowIn(i % 3, lap), behind: quickIn(i % 3, lap) });

      return sectorLine()[0];
    });

    expect(spokenOf).toEqual(["car-number/12", "car-number/7", "car-number/12", "car-number/7"]);
  });

  it("a new car ahead is news on the next lap the spacing allows", () => {
    lapDone(5, { ahead: AHEAD_SLOW_S2 });
    audio._played.length = 0;

    lapDone(7, { ahead: { ...AHEAD_SLOW_S2, carIdx: 14, carNumber: "20" } });

    expect(sectorLine()).toEqual([
      "car-number/20",
      "sector-comparison/ahead-slower",
      "sector-comparison-sector/2",
      "sector-comparison/sector-worth",
    ]);
  });

  it("never repeats the leader's unchanged pace", () => {
    lapDone(5, { leader: LEADER_MOST });
    expect(sectorLine()[0]).toBe("sector-comparison/leader-slower");
    audio._played.length = 0;

    lapDone(13, { leader: LEADER_MOST });
    lapDone(40, { leader: LEADER_MOST });
    expect(sectorLine()).toEqual([]);
  });

  it("a voice that scripts only the behind call hears it on the lap it is due, while the others would be due", () => {
    setScript({ behind: BEHIND_ENTRY });
    lapDone(5, all);

    expect(sectorLine()).toEqual([
      "car-number/7",
      "sector-comparison/behind-quicker",
      "sector-comparison-sector/3",
      "sector-comparison/sector-worth",
    ]);
    expect(Object.keys(readSectorComparisonDebugState().spokenPictures)).toEqual(["behind"]);
  });

  it("forgets everything on a session change, so a new race's laps speak from the start", () => {
    lapDone(30, { ahead: AHEAD_SLOW_S2 });
    expect(readSectorComparisonDebugState().lastCallLap).toBe(30);

    bus.publishEvent("session.changed", { from: 1, to: 2 });
    expect(readSectorComparisonDebugState()).toEqual({
      spokenPictures: {},
      lastCallLap: null,
      lastLeaderAt: null,
      unheard: [],
      pendingSelections: 0,
    });

    audio._played.length = 0;
    lapDone(5, { ahead: AHEAD_SLOW_S2 });
    expect(sectorLine()).toContain("sector-comparison/ahead-slower");
  });
});

describe("the claim is the gate's (#1137, #1138)", () => {
  /** Hold the bus with a light line, so the lap's sector call waits behind it. */
  function holdTheBus(): void {
    getScenarioEngine().fire("test.holder");
  }

  function publishLap(lap: number, c: Partial<SectorComparisonInput>): void {
    comparison = input({ player: player(lap), ...c });
    latestLap = lapPayload(lap);
    bus.publishEvent("lap.completed", latestLap);
    vi.advanceTimersByTime(SECTOR_COMPARISON_TRIGGER_DELAY_MS + 10);
  }

  it("records the picture and the lap only when the call speaks", () => {
    lapDone(5, { ahead: AHEAD_SLOW_S2 });

    const state = readSectorComparisonDebugState();

    expect(state.lastCallLap).toBe(5);
    expect(state.spokenPictures.ahead).toMatchObject({ lap: 5, picture: { carIdx: 12, gainSector: 2 } });
  });

  it("selects in where: without claiming — a call waiting for the radio has recorded nothing yet", () => {
    holdTheBus();
    publishLap(5, { ahead: AHEAD_SLOW_S2 });

    expect(readSectorComparisonDebugState()).toMatchObject({ lastCallLap: null, pendingSelections: 1 });
    expect(readSectorComparisonDebugState().spokenPictures).toEqual({});

    flush();
    expect(sectorLine()).toContain("sector-comparison/ahead-slower");
    expect(readSectorComparisonDebugState().lastCallLap).toBe(5);
  });

  it("a caution out while it waits refuses it at the gate, leaving the target due, and the next lap speaks it", () => {
    holdTheBus();
    publishLap(5, { ahead: AHEAD_SLOW_S2 });
    underCaution = true;
    flush();

    expect(sectorLine()).toEqual([]);
    expect(readSectorComparisonDebugState()).toMatchObject({ lastCallLap: null });
    expect(readSectorComparisonDebugState().spokenPictures).toEqual({});

    underCaution = false;
    lapDone(6, { ahead: AHEAD_SLOW_S2 });
    expect(sectorLine()).toContain("sector-comparison/ahead-slower");
  });

  it("a call still waiting when the next lap completes is dropped, and recorded as nothing", () => {
    holdTheBus();
    publishLap(5, { ahead: AHEAD_SLOW_S2 });
    latestLap = lapPayload(6);
    flush();

    expect(sectorLine()).toEqual([]);
    expect(readSectorComparisonDebugState().lastCallLap).toBeNull();
  });

  it("a passed car is not named: the car ahead changed while the call waited refuses it, leaving the target due", () => {
    holdTheBus();
    publishLap(5, { ahead: AHEAD_SLOW_S2 });
    comparison = input({ player: player(5), ahead: { ...AHEAD_SLOW_S2, carIdx: 31, carNumber: "31" } });
    flush();

    expect(sectorLine()).toEqual([]);
    expect(readSectorComparisonDebugState().lastCallLap).toBeNull();
    expect(readSectorComparisonDebugState().spokenPictures).toEqual({});
  });

  it("the named car out of range by the time it speaks refuses it too", () => {
    holdTheBus();
    publishLap(5, { ahead: AHEAD_SLOW_S2 });
    comparison = input({ player: player(5), ahead: { ...AHEAD_SLOW_S2, gapSeconds: SECTOR_BATTLE_GAP_S + 1 } });
    flush();

    expect(sectorLine()).toEqual([]);
    expect(readSectorComparisonDebugState().lastCallLap).toBeNull();
  });

  it("a waiting call speaks when nothing changed (the positive control)", () => {
    holdTheBus();
    publishLap(5, { ahead: AHEAD_SLOW_S2 });
    flush();

    expect(line()[0]).toBe("test/holder");
    expect(sectorLine()).toContain("sector-comparison/ahead-slower");
  });

  it("the gate admits one call per lap: a second admission for the same lap is turned away", () => {
    const [, ahead] = buildSectorComparison(familyDeps(WITHOUT_PACE)).contracts;

    comparison = input({ ahead: AHEAD_SLOW_S2 });
    latestLap = lapPayload(5);

    const envelope = {
      event: "lap.completed",
      timestamp: 0,
      telemetry: null,
      data: latestLap,
    } as unknown as SimEventOf<SimEventName>;
    const ctx = { event: envelope, now: 0 } as never;

    expect(ahead.when?.where?.(envelope)).toBe(true);
    expect(ahead.speakGate?.admit(ctx)).toBe(true);
    expect(ahead.speakGate?.admit(ctx)).toBe(false);
    // An imperative fire carries no lap and was never selected.
    expect(ahead.speakGate?.admit({ event: null, now: 0 } as never)).toBe(false);
  });
});

describe("the pace lines through the engine (#2251)", () => {
  const FAR_AHEAD = { ...AHEAD_SLOW_S2, gapSeconds: 20 };

  beforeEach(() => {
    _resetSaidAboutCars();
    setScript(ALL_ENTRIES);
  });

  it("a slower car ahead: the pace over a lap and the sector most of it is in", () => {
    lapDone(5, { ahead: FAR_AHEAD });

    expect(line()).toEqual([
      "car-number/12",
      "sector-comparison/pace-ahead-slower",
      "lap-time-second/0",
      "lap-time-decimal/3",
      "sector-comparison/loss-most",
      "sector-comparison-sector/2",
    ]);
  });

  it("a quicker car ahead, and both ways behind", () => {
    lapDone(5, { ahead: car(12, [29.75, 39.625, 49.75], { gap: 20 }) });
    expect(sectorLine()).toEqual([
      "car-number/12",
      "sector-comparison/pace-ahead-quicker",
      "sector-comparison/loss-largest",
      "sector-comparison-sector/2",
    ]);

    audio._played.length = 0;
    lapDone(7, { behind: car(7, [30, 40, 49.5], { gap: 20, lastLap: 7 }) });
    expect(sectorLine()).toEqual([
      "car-number/7",
      "sector-comparison/pace-behind-quicker",
      "sector-comparison/loss-most",
      "sector-comparison-sector/3",
    ]);

    audio._played.length = 0;
    lapDone(9, { behind: car(7, [30.25, 40.375, 50.25], { gap: 20, lastLap: 9 }) });
    expect(sectorLine()).toEqual([
      "car-number/7",
      "sector-comparison/pace-behind-slower",
      "sector-comparison/gain-most",
      "sector-comparison-sector/2",
    ]);
  });

  it("no sector at the bar: the pace alone", () => {
    lapDone(5, { ahead: car(12, [30.09, 40.09, 50.09], { gap: 20 }) });

    expect(line()).toEqual([
      "car-number/12",
      "sector-comparison/pace-ahead-slower",
      "lap-time-second/0",
      "lap-time-decimal/3",
    ]);
  });

  it("the ahead switch covers both lines, and an old voice says nothing about a car far away", () => {
    sectorOff.add("ahead");
    lapDone(5, { ahead: FAR_AHEAD });
    expect(line()).toEqual([]);

    sectorOff.clear();
    setScript(WITHOUT_PACE_ENTRIES);
    lapDone(5, { ahead: FAR_AHEAD });
    expect(line()).toEqual([]);
  });

  it("the short leader line speaks the pace alone, and again 15 minutes later", () => {
    const leader = { classPosition: 8, leader: LEADER_MOST };
    const SHORT = ["sector-comparison/leader-slower", "lap-time-second/0", "lap-time-decimal/5"];

    lapDone(5, leader);
    expect(line()).toEqual(SHORT);

    audio._played.length = 0;
    lapDone(7, leader);
    expect(line()).toEqual([]);

    vi.advanceTimersByTime(LEADER_CONTEXT_MS);
    lapDone(9, { ...leader, leader: { ...LEADER_MOST, lapsCompleted: 5 } });
    expect(line()).toEqual(SHORT);
  });

  it("a line the voice can't say lets the others go first, and is tried again after them", () => {
    const eleven = Array.from({ length: 11 }, () => 20);
    const at = (k: number, by: number) => eleven.map((t, i) => (i === k ? t + by : t));
    const c = (lap: number) => ({
      sectorCount: 11,
      classPosition: 8,
      player: player(lap, eleven),
      // Sector eleven has no clip.
      ahead: car(12, at(10, 0.5), { gap: 20, lastLap: lap }),
      behind: car(7, at(10, -0.5), { gap: 20, lastLap: lap }),
      leader: car(20, at(0, -0.5), { gap: null, lastLap: lap }),
    });

    lapDone(5, c(5));
    lapDone(6, c(6));
    expect(line()).toEqual([]);
    expect(readSectorComparisonDebugState().unheard).toEqual(["pace-ahead", "pace-behind"]);

    lapDone(7, c(7));
    expect(sectorLine()).toEqual(["sector-comparison/leader-slower"]);
    expect(readSectorComparisonDebugState().unheard).toEqual([]);
  });

  it("lines tried and not heard take turns, so one the voice can say again is heard", () => {
    const eleven = Array.from({ length: 11 }, () => 20);
    const at = (k: number, by: number) => eleven.map((t, i) => (i === k ? t + by : t));
    const c = (lap: number, behindSector: number) => ({
      sectorCount: 11,
      classPosition: 1,
      player: player(lap, eleven),
      ahead: car(12, at(10, 0.5), { gap: 20, lastLap: lap }),
      behind: car(7, at(behindSector, -0.5), { gap: 20, lastLap: lap }),
    });

    lapDone(5, c(5, 10));
    lapDone(6, c(6, 10));
    lapDone(7, c(7, 2));
    expect(line()).toEqual([]);

    lapDone(8, c(8, 2));
    expect(sectorLine()[0]).toBe("car-number/7");
  });

  it("begins anew when the laps count from an earlier one: a race started again from the pits", () => {
    const leader = { classPosition: 8, leader: LEADER_MOST };

    lapDone(8, { classPosition: 8, leader: car(20, [29.5, 40, 50], { gap: null, lastLap: 8 }) });
    expect(sectorLine()).toHaveLength(1);
    lapDone(5, leader);
    expect(sectorLine()).toHaveLength(2);
  });

  it("a leader line cut before its end is due again; heard whole, it waits its 15 minutes", () => {
    const leader = { classPosition: 8, leader: LEADER_MOST };

    getScenarioEngine().defineContract({
      id: "test.holder",
      channel: AudioChannel.Voice,
      bus: AudioBus.Voice,
      base: "voice/{voice}",
      weight: WEIGHT.SAFETY,
      interrupt: true,
      family: "test-holder",
    });
    comparison = input(leader);
    latestLap = lapPayload(5);
    bus.publishEvent("lap.completed", latestLap);
    vi.advanceTimersByTime(SECTOR_COMPARISON_TRIGGER_DELAY_MS + 10);
    // Past the opening beep, into the first words.
    audio._triggerChannelEnd(AudioChannel.SFX);
    expect(readSectorComparisonDebugState().lastLeaderAt).not.toBeNull();

    getScenarioEngine().fire("test.holder");
    flush();
    expect(readSectorComparisonDebugState()).toMatchObject({
      spokenPictures: {},
      lastCallLap: 5,
      lastLeaderAt: null,
      unheard: ["leader-short"],
    });

    audio._played.length = 0;
    lapDone(7, leader);
    expect(sectorLine()).toEqual(["sector-comparison/leader-slower"]);
    lapDone(9, leader);
    expect(sectorLine()).toHaveLength(1);
  });

  it("begins anew when the race is started again", () => {
    lapDone(6, { ahead: FAR_AHEAD });
    expect(readSectorComparisonDebugState().lastCallLap).toBe(6);

    bus.publishEvent("position.startSettled", {});
    expect(readSectorComparisonDebugState()).toMatchObject({ spokenPictures: {}, lastCallLap: null });
  });

  it.each([
    ["the gap turned", () => void (racing = { ahead: { carIdx: 12, trend: "opening" }, behind: null })],
    ["the car went into the pits", () => void (racing = { ahead: null, behind: null })],
    [
      "its gap was told",
      () => recordSaid({ event: "lap.completed", data: {} } as never, 12, { gap: 20 }, Date.now()),
    ],
  ])("%s while the line waited: refused, and still due", (_name, change) => {
    getScenarioEngine().fire("test.holder");
    comparison = input({ ahead: FAR_AHEAD });
    latestLap = lapPayload(5);
    bus.publishEvent("lap.completed", latestLap);
    vi.advanceTimersByTime(SECTOR_COMPARISON_TRIGGER_DELAY_MS + 10);
    expect(readSectorComparisonDebugState().pendingSelections).toBe(1);

    change();
    flush(3);
    expect(sectorLine()).toEqual([]);
    expect(readSectorComparisonDebugState()).toMatchObject({
      spokenPictures: {},
      lastCallLap: null,
      unheard: ["pace-ahead"],
    });

    racing = undefined;
    vi.advanceTimersByTime(GAP_JUST_SAID_MS);
    lapDone(6, { ahead: FAR_AHEAD });
    expect(sectorLine()).toContain("sector-comparison/pace-ahead-slower");
  });
});

describe("at the line, after the lap-time calls (decision 8)", () => {
  const FASTEST_LAP_YOURS: FastestLapData = {
    carIdx: 0,
    isPlayer: true,
    lap: 5,
    lapTime: 83.4,
    carNumber: "1",
    position: 2,
    playerPosition: 2,
    playerLapsCompleted: 5,
  };

  /** The tick of a lap that set the fastest lap of the race: `lap.completed`, then its `fastestLap.set`. */
  function fastestLapTick(): void {
    comparison = input({ ahead: AHEAD_SLOW_S2 });
    latestLap = lapPayload(5, { isBest: true, isClassFastestLapOfRace: true });
    bus.publishEvent("lap.completed", latestLap);
    bus.publishEvent("fastestLap.set", FASTEST_LAP_YOURS);
  }

  it("on an idle bus, the fastest-lap line is heard first and the sector call after it", () => {
    fastestLapTick();
    flush();

    const played = line();

    expect(played.slice(0, 3)).toEqual(["fastest-lap/yours", "lap-time-clock/1m23", "lap-time-thousandths/400"]);
    expect(played.slice(3)).toEqual([
      "car-number/12",
      "sector-comparison/ahead-slower",
      "sector-comparison-sector/2",
      ...WORTH,
    ]);
  });

  it("with the delay removed by hand, the sector call takes the idle bus first (the positive control)", () => {
    const engine = getScenarioEngine();

    for (const c of buildSectorComparison(familyDeps((t) => engine.isScripted(SECTOR_COMPARISON_CONTRACT_IDS[t])))
      .contracts) {
      engine.defineContract({ ...c, triggerDelay: 0 });
    }

    setScript();
    fastestLapTick();
    flush();

    expect(line()[0]).toBe("car-number/12");
    expect(line()).toContain("fastest-lap/yours");
    expectPlayedInOrder("sector-comparison-sector/2", "fastest-lap/yours");
  });

  it("uses the delay and the order the spec sets", () => {
    expect(SECTOR_COMPARISON_TRIGGER_DELAY_MS).toBe(500);
  });

  describe("on a held bus, queueBehind keeps it behind each lap line", () => {
    /** Hold the bus, run the lap, and return what waits once the sector call has queued. */
    function heldLap(publish: () => void) {
      getScenarioEngine().fire("test.holder");
      publish();
      vi.advanceTimersByTime(SECTOR_COMPARISON_TRIGGER_DELAY_MS + 10);

      const state = getScenarioEngine().describeState();
      const voice = state.buses.find((b) => b.bus === "Voice");

      return voice?.waiting.map((w) => ({ id: w.id, after: w.after })) ?? [];
    }

    it("the fastest lap of the race", () => {
      const waiting = heldLap(fastestLapTick);

      expect(waiting).toEqual([
        { id: "pit-crew.fastest-lap-race", after: null },
        { id: "pit-crew.sector-comparison-ahead", after: "pit-crew.fastest-lap-race" },
      ]);
      flush();
      expectPlayedInOrder("fastest-lap/yours", "car-number/12");
    });

    it("the best lap", () => {
      const waiting = heldLap(() => {
        comparison = input({ ahead: AHEAD_SLOW_S2 });
        latestLap = lapPayload(5, { isBest: true });
        bus.publishEvent("lap.completed", latestLap);
      });

      expect(waiting).toEqual([
        { id: "pit-crew.lap-time-best", after: null },
        { id: "pit-crew.sector-comparison-ahead", after: "pit-crew.lap-time-best" },
      ]);
      flush();
      expectPlayedInOrder("lap-time-intro/best-lap-yet", "car-number/12");
    });

    it("every lap", () => {
      everyLap = true;

      const waiting = heldLap(() => {
        comparison = input({ ahead: AHEAD_SLOW_S2 });
        latestLap = lapPayload(5);
        bus.publishEvent("lap.completed", latestLap);
      });

      expect(waiting).toEqual([
        { id: "pit-crew.lap-time-last", after: null },
        { id: "pit-crew.sector-comparison-ahead", after: "pit-crew.lap-time-last" },
      ]);
      flush();
      expectPlayedInOrder("lap-time-last/intro", "car-number/12");
    });
  });
});

describe("stillTheNamedCar", () => {
  const picture = (line: SectorLine, carIdx: number): SectorPicture => ({
    line,
    target: line === "ahead" || line === "pace-ahead" ? "ahead" : "leader",
    carIdx,
    carNumber: null,
    shape: null,
    pace: line === "ahead" ? null : 0.5,
    lossShape: null,
    lossSector: null,
    gainShape: null,
    gainSector: 2,
    sectorDelta: null,
  });

  it("holds for a pace line's car at any distance, and not once it is out of the world", () => {
    const far = { ...AHEAD_SLOW_S2, gapSeconds: 40 };

    expect(stillTheNamedCar(picture("pace-ahead", 12), input({ ahead: far }))).toBe(true);
    expect(stillTheNamedCar(picture("pace-ahead", 12), input({ ahead: { ...far, lapsCompleted: null } }))).toBe(false);
    expect(stillTheNamedCar(picture("pace-ahead", 12), input({ ahead: { ...far, carIdx: 31 } }))).toBe(false);
  });

  it("holds for the same car on its side, the leader at any distance", () => {
    expect(stillTheNamedCar(picture("ahead", 12), input({ ahead: AHEAD_SLOW_S2 }))).toBe(true);
    expect(stillTheNamedCar(picture("leader", 20), input({ leader: { ...LEADER_MOST, gapSeconds: 40 } }))).toBe(true);
  });

  it("fails for another car on that side, a neighbour out of range, no car there, or no comparison", () => {
    expect(stillTheNamedCar(picture("ahead", 12), input({ ahead: { ...AHEAD_SLOW_S2, carIdx: 31 } }))).toBe(false);
    expect(stillTheNamedCar(picture("ahead", 12), input({ ahead: { ...AHEAD_SLOW_S2, gapSeconds: 3.5 } }))).toBe(false);
    expect(stillTheNamedCar(picture("ahead", 12), input({ ahead: null }))).toBe(false);
    expect(stillTheNamedCar(picture("leader", 20), input({ leader: { ...LEADER_MOST, carIdx: 21 } }))).toBe(false);
    // A leader retired while the call waited: still first in the frozen order, no lap count.
    expect(stillTheNamedCar(picture("leader", 20), input({ leader: { ...LEADER_MOST, lapsCompleted: null } }))).toBe(
      false,
    );
    expect(stillTheNamedCar(picture("ahead", 12), null)).toBe(false);
  });
});

describe("the contracts", () => {
  const built = buildSectorComparison(familyDeps(() => true));

  it("carry the scheduling decision 8 sets, each its own target's id", () => {
    expect(built.contracts.map((c) => c.id)).toEqual([...SECTOR_COMPARISON_SCENARIO_IDS]);

    for (const c of built.contracts) {
      expect("sequence" in c).toBe(false);
      expect(c.when?.event).toBe("lap.completed");
      expect(c.weight).toBe(WEIGHT.CHATTER);
      expect(c.interrupt).toBe(false);
      expect(c.queueable).toBe(true);
      expect(c.dropWhenCut).toBe(true);
      expect(c.maxQueueWaitMs).toBe(20_000);
      expect(c.triggerDelay).toBe(SECTOR_COMPARISON_TRIGGER_DELAY_MS);
      expect(c.family).toBe("sector-comparison");
      expect(c.supersedeGroup).toBe("sector-comparison");
      expect(c.queueBehind).toEqual(["pit-crew.fastest-lap-race", "pit-crew.lap-time-best", "pit-crew.lap-time-last"]);
      expect(c.frame).toBeUndefined();
      expect(c.channel).toBe(AudioChannel.Voice);
      expect(c.bus).toBe(AudioBus.Voice);
      expect(c.base).toBe("voice/{voice}");
      expect(c.speakGate?.description.length ?? 0).toBeGreaterThan(0);
    }
  });

  it("queue behind contracts the catalog registers", () => {
    const ids = new Set(
      getScenarioEngine()
        .describeState()
        .contracts.map((c) => c.id),
    );

    for (const id of built.contracts[0].queueBehind ?? []) expect(ids.has(id), id).toBe(true);
  });

  it("map their scenarios to the registry's three callouts, a neighbour's two to one", () => {
    expect(SCENARIO_ID_TO_SECTOR_COMPARISON_ID).toEqual({
      "pit-crew.sector-comparison-leader": "leader",
      "pit-crew.sector-comparison-ahead": "ahead",
      "pit-crew.sector-comparison-behind": "behind",
      "pit-crew.pace-comparison-ahead": "ahead",
      "pit-crew.pace-comparison-behind": "behind",
    });
    expect(Object.keys(SECTOR_COMPARISON_CALLOUTS.callouts)).toEqual(["leader", "ahead", "behind"]);
    expect(Object.values(SECTOR_COMPARISON_CALLOUTS.callouts).map((e) => e.key)).toEqual([
      "calloutEnabledSectorComparisonLeader",
      "calloutEnabledSectorComparisonAhead",
      "calloutEnabledSectorComparisonBehind",
    ]);
  });
});

describe("paceTenths", () => {
  it("rounds half up to the tenth, unsigned, through a summing artefact", () => {
    // Sector deltas of 0.2, 0.3 and 0.25 s taken as player minus target
    // times sum to 0.7499999999999964 in binary floating point.
    const pace = 30 - 29.8 + (40 - 39.7) + (25 - 24.75);

    expect(pace).toBeLessThan(0.75);
    expect(paceTenths(pace)).toEqual({ seconds: 0, tenths: 8 });
    expect(paceTenths(-0.5)).toEqual({ seconds: 0, tenths: 5 });
    expect(paceTenths(0.74)).toEqual({ seconds: 0, tenths: 7 });
    expect(paceTenths(1.96)).toEqual({ seconds: 2, tenths: 0 });
  });
});

describe("the vocabulary", () => {
  it("publishes every name the specs list, each described, each var naming its clip group", () => {
    const { vars, conds, cases } = getScenarioEngine().vocabulary();
    const ours = (name: string) => name.startsWith("sectorComparison.");

    expect(vars.filter((v) => ours(v.name)).map((v) => v.name)).toEqual([
      "sectorComparison.carNumber",
      "sectorComparison.driverName",
      "sectorComparison.gainSector",
      "sectorComparison.lossSector",
      "sectorComparison.paceDecimal",
      "sectorComparison.paceSeconds",
      "sectorComparison.sectorDecimal",
      "sectorComparison.sectorSeconds",
    ]);

    const description = (name: string) => vars.find((v) => v.name === name)?.description ?? "";

    expect(descriptionNamesGroup(description("sectorComparison.paceSeconds"), "lap-time-second")).toBe(true);
    expect(descriptionNamesGroup(description("sectorComparison.paceDecimal"), "lap-time-decimal")).toBe(true);
    expect(descriptionNamesGroup(description("sectorComparison.sectorSeconds"), "lap-time-second")).toBe(true);
    expect(descriptionNamesGroup(description("sectorComparison.sectorDecimal"), "lap-time-decimal")).toBe(true);
    expect(descriptionNamesGroup(description("sectorComparison.lossSector"), "sector-comparison-sector")).toBe(true);
    expect(descriptionNamesGroup(description("sectorComparison.gainSector"), "sector-comparison-sector")).toBe(true);
    expect(descriptionNamesGroup(description("sectorComparison.carNumber"), "car-number")).toBe(true);
    // The positive control: a group a var does not draw from is not named.
    expect(descriptionNamesGroup(description("sectorComparison.carNumber"), "sector-comparison-sector")).toBe(false);

    expect(conds.filter((c) => ours(c.name)).map((c) => c.name)).toEqual([
      "sectorComparison.hasDriverName",
      "sectorComparison.hasGain",
    ]);

    const caseKeys = (name: string) => Object.keys(cases.find((c) => c.name === name)?.keys ?? {});

    expect(caseKeys("sectorComparison.paceShape")).toEqual(["slower", "quicker"]);
    expect(caseKeys("sectorComparison.lossShape")).toEqual(["most", "largest", "every"]);
    expect(caseKeys("sectorComparison.gainShape")).toEqual(["most", "largest"]);
    expect(Object.keys(SECTOR_GAIN_SHAPE_KEYS)).toEqual(["most", "largest"]);
    expect(Object.keys(SECTOR_PACE_SHAPE_KEYS)).toEqual(["slower", "quicker"]);
    expect(Object.keys(SECTOR_LOSS_SHAPE_KEYS)).toEqual(["most", "largest", "every"]);

    for (const entry of [...vars, ...conds, ...cases].filter((e) => ours(e.name))) {
      expect(entry.description.length, entry.name).toBeGreaterThan(0);
    }
  });

  it("resolves nothing for an imperative fire, which carries no lap", () => {
    getScenarioEngine().fire("pit-crew.sector-comparison-behind");
    flush();

    expect(line()).toEqual([]);
  });

  it("compiles the drafted entries with nothing skipped", () => {
    expect(mockLogger.warn.mock.calls.map(([m]) => String(m)).filter((m) => m.includes("sector-comparison"))).toEqual(
      [],
    );
  });

  it("lists as clip sources exactly the sector-comparison bases the drafted entries address", () => {
    const refs = (entry: CalloutScriptEntry) =>
      collectScriptReferences({ ...SCRIPT, scenarios: { id: entry }, fragments: {}, frames: {} }).pools;
    const addressed = [...new Set(Object.values(ALL_ENTRIES).flatMap(refs))].sort();

    expect(SECTOR_COMPARISON_CLIP_SOURCES.map(({ group, base }) => `${group}/${base}`).sort()).toEqual(addressed);
  });

  it("the bundled Default entries are the drafted ones this file plays", () => {
    for (const [line, entry] of Object.entries(ALL_ENTRIES)) {
      const id = SECTOR_COMPARISON_CONTRACT_IDS[line as SectorLine];

      expect(SCRIPT.scenarios[id]?.sequence, id).toEqual(entry.sequence);
    }

    for (const id of SECTOR_COMPARISON_SCENARIO_IDS) expect(SCRIPT.scenarios[id]?.skip, id).toBeUndefined();
  });
});
