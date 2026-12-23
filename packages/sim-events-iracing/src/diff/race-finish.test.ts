/**
 * Unit tests for the self-managed running order (issues #603 / #697).
 *
 * Each car has a last-known on-track score. A car is FROZEN at that score when
 * it goes `NotInWorld` or teleports (a one-tick discontinuous jump — a tow), and
 * is RELEASED back to its live `lc + dp` once it resumes continuous forward
 * motion AND is back on the racing surface (off pit road, per
 * `CarIdxTrackSurface`) — so a car towed into its box is held there until it
 * drives back out, not released the instant it creeps forward in the box (#697).
 * A permanently departed car (disconnect / finish into the garage / retire in
 * the box) stays frozen and is passed naturally.
 */
import { calculateRacePositions, rankRaceScores, type TelemetryData, TrkLoc } from "@iracedeck/iracing-sdk";
import { describe, expect, it } from "vitest";

import { createInitialState, type TranslatorState } from "../state.js";
import {
  type CarProgressMemory,
  LIVE_CAR_PROGRESS_POLICY,
  readCarLineProgress,
  withinCorrectionSpan,
} from "./car-progress.js";
import {
  calculateFrozenRacePositions,
  heldBeforeLeavingWorld,
  TELEPORT_THRESHOLD,
  updatePositionTracking,
} from "./race-finish.js";

/** Build a telemetry tick from raw per-car arrays. */
function mkTel(lapDistPct: number[], opts: { lapCompleted?: number[]; trackSurface?: number[] } = {}): TelemetryData {
  const n = lapDistPct.length;

  return {
    CarIdxLapCompleted: opts.lapCompleted ?? new Array(n).fill(5),
    CarIdxLapDistPct: lapDistPct,
    CarIdxTrackSurface: opts.trackSurface ?? new Array(n).fill(TrkLoc.OnTrack),
  } as unknown as TelemetryData;
}

describe("updatePositionTracking", () => {
  it("seeds an anchor on a car's first in-world sighting", () => {
    const state = createInitialState();

    updatePositionTracking(state, mkTel([0.5, 0.6, 0.7]));

    expect(state.positionLastKnownScores[0]).toBeCloseTo(5.5, 5);
    expect(state.positionLastKnownScores[1]).toBeCloseTo(5.6, 5);
    expect(state.positionLastKnownScores[2]).toBeCloseTo(5.7, 5);
    expect(state.positionFrozen.size).toBe(0);
  });

  it("rolls the anchor forward on continuous on-track motion", () => {
    const state = createInitialState();

    updatePositionTracking(state, mkTel([0.5]));
    updatePositionTracking(state, mkTel([0.51]));
    updatePositionTracking(state, mkTel([0.52]));

    expect(state.positionLastKnownScores[0]).toBeCloseTo(5.52, 5);
    expect(state.positionFrozen.has(0)).toBe(false);
  });

  it("freezes a car at its anchor when it goes NotInWorld", () => {
    const state = createInitialState();

    updatePositionTracking(state, mkTel([0.5]));
    expect(state.positionLastKnownScores[0]).toBeCloseTo(5.5, 5);

    // iRacing snaps lc/dp/ts to -1 the moment the car is NotInWorld.
    updatePositionTracking(state, mkTel([-1], { lapCompleted: [-1], trackSurface: [TrkLoc.NotInWorld] }));

    expect(state.positionFrozen.has(0)).toBe(true);
    // Anchor is preserved across the blink — the player still ranks behind it.
    expect(state.positionLastKnownScores[0]).toBeCloseTo(5.5, 5);
  });

  it("unfreezes when the car returns close to its anchor (brief blink)", () => {
    const state = createInitialState();

    updatePositionTracking(state, mkTel([0.5]));
    updatePositionTracking(state, mkTel([-1], { lapCompleted: [-1], trackSurface: [TrkLoc.NotInWorld] }));
    expect(state.positionFrozen.has(0)).toBe(true);

    // 1-tick blink — comes back essentially where it was.
    updatePositionTracking(state, mkTel([0.501]));

    expect(state.positionFrozen.has(0)).toBe(false);
    expect(state.positionLastKnownScores[0]).toBeCloseTo(5.501, 5);
  });

  it("stays frozen when the car reappears far from its anchor (tow-during-blink)", () => {
    const state = createInitialState();

    // On track at 50% of the lap.
    updatePositionTracking(state, mkTel([0.5]));
    // Blinks out.
    updatePositionTracking(state, mkTel([-1], { lapCompleted: [-1], trackSurface: [TrkLoc.NotInWorld] }));
    // Returns in the pit stall (dp 0.05) — tow happened during the blink.
    updatePositionTracking(state, mkTel([0.05], { trackSurface: [TrkLoc.InPitStall] }));

    expect(state.positionFrozen.has(0)).toBe(true);
    // Anchor stays at the pre-tow on-track location.
    expect(state.positionLastKnownScores[0]).toBeCloseTo(5.5, 5);
  });

  it("freezes on a same-tick teleport (large in-world score jump)", () => {
    const state = createInitialState();

    updatePositionTracking(state, mkTel([0.5]));
    // Live dp teleports without going NotInWorld first.
    updatePositionTracking(state, mkTel([0.05], { trackSurface: [TrkLoc.InPitStall] }));

    expect(state.positionFrozen.has(0)).toBe(true);
    expect(state.positionLastKnownScores[0]).toBeCloseTo(5.5, 5);
  });

  it("normal S/F crossing is continuous (score delta ≈ 0)", () => {
    const state = createInitialState();

    updatePositionTracking(state, mkTel([0.998]));
    updatePositionTracking(state, mkTel([0.002], { lapCompleted: [6] }));

    expect(state.positionFrozen.has(0)).toBe(false);
    expect(state.positionLastKnownScores[0]).toBeCloseTo(6.002, 5);
  });

  it("a never-seen car that's NotInWorld stays absent from the order (no anchor)", () => {
    const state = createInitialState();

    updatePositionTracking(
      state,
      mkTel([-1, 0.5], { lapCompleted: [-1, 5], trackSurface: [TrkLoc.NotInWorld, TrkLoc.OnTrack] }),
    );

    expect(state.positionLastKnownScores[0]).toBeUndefined();
    expect(state.positionFrozen.has(0)).toBe(false);
  });
});

describe("calculateFrozenRacePositions", () => {
  it("matches the raw order when no anchors have been seeded", () => {
    const state = createInitialState();
    const tel = mkTel([0.5, 0.6, 0.7]);

    expect(calculateFrozenRacePositions(state, tel)).toEqual(calculateRacePositions(tel));
  });

  it("ranks a frozen car at its anchor instead of its live score", () => {
    const state = createInitialState();
    // Seed an anchor for car2 at lap 5, dp 0.7 (score 5.7).
    updatePositionTracking(state, mkTel([0.5, 0.6, 0.7]));
    // car2 now teleports to the pit (live dp 0.05) — frozen at anchor.
    updatePositionTracking(
      state,
      mkTel([0.5, 0.6, 0.05], { trackSurface: [TrkLoc.OnTrack, TrkLoc.OnTrack, TrkLoc.InPitStall] }),
    );

    expect(state.positionFrozen.has(2)).toBe(true);

    // Frozen car2 still ranked ahead by its anchor (5.7); player (idx0, 5.5) P3.
    const frozen = calculateFrozenRacePositions(
      state,
      mkTel([0.5, 0.6, 0.05], { trackSurface: [TrkLoc.OnTrack, TrkLoc.OnTrack, TrkLoc.InPitStall] }),
    );

    expect(frozen[2]).toBe(1);
    expect(frozen[1]).toBe(2);
    expect(frozen[0]).toBe(3);
  });

  it("does not churn the player's rank during a 1-tick NotInWorld blink of a car ahead (car8 case)", () => {
    const state = createInitialState();
    // Seed: car1 ahead of player at lc6 dp0.142 (the car8 case from the log).
    updatePositionTracking(state, mkTel([0.5, 0.142], { lapCompleted: [5, 6] }));
    const playerRankBefore = calculateFrozenRacePositions(state, mkTel([0.5, 0.142], { lapCompleted: [5, 6] }))[0];

    // car1 blinks NotInWorld for one tick.
    updatePositionTracking(
      state,
      mkTel([0.51, -1], { lapCompleted: [5, -1], trackSurface: [TrkLoc.OnTrack, TrkLoc.NotInWorld] }),
    );

    // Player's rank is unchanged — car1 is held at its anchor.
    const playerRankDuringBlink = calculateFrozenRacePositions(
      state,
      mkTel([0.51, -1], { lapCompleted: [5, -1], trackSurface: [TrkLoc.OnTrack, TrkLoc.NotInWorld] }),
    )[0];

    expect(playerRankDuringBlink).toBe(playerRankBefore);
  });

  it("keeps a finished car ahead until the player also finishes (subsumes the checkered freeze)", () => {
    const state = createInitialState();
    // Seed: leader on the lead lap, player a lap down.
    updatePositionTracking(state, mkTel([0.5, 0.95], { lapCompleted: [4, 5] }));

    // Leader crosses the line (lc5, dp~0) and drives to the garage (vanishes).
    updatePositionTracking(state, mkTel([0.51, 0.001], { lapCompleted: [4, 6] })); // crosses S/F
    updatePositionTracking(
      state,
      mkTel([0.52, -1], { lapCompleted: [4, -1], trackSurface: [TrkLoc.OnTrack, TrkLoc.NotInWorld] }),
    ); // vanishes

    expect(state.positionFrozen.has(1)).toBe(true);
    // Anchor sits at the finishing score (6.001). Player at lc4 can't exceed
    // that until they also finish, so the leader stays counted ahead.
    const frozen = calculateFrozenRacePositions(
      state,
      mkTel([0.99, -1], { lapCompleted: [4, -1], trackSurface: [TrkLoc.OnTrack, TrkLoc.NotInWorld] }),
    );

    expect(frozen[1]).toBe(1); // leader still P1
    expect(frozen[0]).toBe(2); // player still behind
  });

  it("a car towed from behind doesn't push the player back (replaces the −isTowed hack)", () => {
    const state = createInitialState();
    // Seed: player (idx0) at lc5 dp0.50, car1 BEHIND at lc5 dp0.20.
    updatePositionTracking(state, mkTel([0.5, 0.2]));
    expect(calculateFrozenRacePositions(state, mkTel([0.5, 0.2]))[0]).toBe(1); // player P1

    // car1 tows: live dp jumps to the pit stall (0.95) — looks ahead by raw score.
    updatePositionTracking(state, mkTel([0.51, 0.95], { trackSurface: [TrkLoc.OnTrack, TrkLoc.InPitStall] }));

    expect(state.positionFrozen.has(1)).toBe(true);
    // car1 is frozen at its pre-tow score (5.20) — still BEHIND the player.
    const frozen = calculateFrozenRacePositions(
      state,
      mkTel([0.51, 0.95], { trackSurface: [TrkLoc.OnTrack, TrkLoc.InPitStall] }),
    );

    expect(frozen[0]).toBe(1);
    expect(frozen[1]).toBe(2);
  });

  it("omits never-seen NotInWorld cars from the order", () => {
    const state = createInitialState();

    const result = calculateFrozenRacePositions(
      state,
      mkTel([-1, 0.5], { lapCompleted: [-1, 5], trackSurface: [TrkLoc.NotInWorld, TrkLoc.OnTrack] }),
    );

    expect(result[0]).toBe(0); // omitted
    expect(result[1]).toBe(1);
  });
});

describe("TELEPORT_THRESHOLD", () => {
  it("is large enough to allow racing motion and a natural S/F crossing", () => {
    // ~0.0003 lap/tick at racing speed; ~0.002 at S/F. Threshold is 0.05 — well
    // above both, well below any plausible tow / teleport (which jumps by
    // tenths of a lap).
    expect(TELEPORT_THRESHOLD).toBeGreaterThan(0.01);
    expect(TELEPORT_THRESHOLD).toBeLessThan(0.5);
  });
});

describe("tow / teleport release (issue #697)", () => {
  it("keeps a frozen car held while it is on pit road, releasing only once it is back on track", () => {
    const state = createInitialState();
    // Racing on track at lap 5, dp 0.5.
    updatePositionTracking(state, mkTel([0.5]));
    // Tow: teleports into the pit stall (dp 0.05) — frozen at the pre-tow score.
    updatePositionTracking(state, mkTel([0.05], { trackSurface: [TrkLoc.InPitStall] }));
    expect(state.positionFrozen.has(0)).toBe(true);
    expect(state.positionLastKnownScores[0]).toBeCloseTo(5.5, 5);

    // Creeps forward while STILL on pit road (being serviced) — stays frozen at
    // the pre-tow anchor, not released to the pit-box score (#697 refined: hold
    // through the pit visit, not "release on the first motion, wherever it is").
    updatePositionTracking(state, mkTel([0.06], { trackSurface: [TrkLoc.InPitStall] }));
    expect(state.positionFrozen.has(0)).toBe(true);
    expect(state.positionLastKnownScores[0]).toBeCloseTo(5.5, 5);

    // Drives back out onto the track and is moving → released, anchor rolls to live.
    updatePositionTracking(state, mkTel([0.07], { trackSurface: [TrkLoc.OnTrack] }));
    expect(state.positionFrozen.has(0)).toBe(false);
    expect(state.positionLastKnownScores[0]).toBeCloseTo(5.07, 5);
  });

  it("holds a NotInWorld-towed car until it moves again (the player-tow case)", () => {
    const state = createInitialState();
    updatePositionTracking(state, mkTel([0.5], { lapCompleted: [20] })); // racing, score 20.5
    // Towed out of the world for a couple of ticks.
    updatePositionTracking(state, mkTel([-1], { lapCompleted: [-1], trackSurface: [TrkLoc.NotInWorld] }));
    updatePositionTracking(state, mkTel([-1], { lapCompleted: [-1], trackSurface: [TrkLoc.NotInWorld] }));
    expect(state.positionFrozen.has(0)).toBe(true);

    // Reappears in the pit far from the anchor — still held (jumped, not moving yet).
    updatePositionTracking(state, mkTel([0.05], { lapCompleted: [20], trackSurface: [TrkLoc.InPitStall] }));
    expect(state.positionFrozen.has(0)).toBe(true);
    expect(state.positionLastKnownScores[0]).toBeCloseTo(20.5, 5);

    // Drives back out onto the track and is moving → released to its live (dropped-back) score.
    updatePositionTracking(state, mkTel([0.06], { lapCompleted: [20], trackSurface: [TrkLoc.OnTrack] }));
    expect(state.positionFrozen.has(0)).toBe(false);
    expect(state.positionLastKnownScores[0]).toBeCloseTo(20.06, 5);
  });

  it("does NOT freeze a car that merely stops on track (freeze is teleport-only)", () => {
    const state = createInitialState();
    updatePositionTracking(state, mkTel([0.5]));
    // Spins to a halt — same score, no teleport jump. Stays live (so it loses
    // places to cars still racing) and is never frozen.
    updatePositionTracking(state, mkTel([0.5]));
    updatePositionTracking(state, mkTel([0.5]));

    expect(state.positionFrozen.has(0)).toBe(false);
  });

  it("ranks a released (post-tow) car at its live score, not the stale anchor", () => {
    const state = createInitialState();
    // Player idx0 at 5.50; rival idx1 just behind at 5.20.
    updatePositionTracking(state, mkTel([0.5, 0.2]));
    // Player tows to the pits → frozen at 5.50 (anchor still "ahead" of idx1).
    updatePositionTracking(state, mkTel([0.05, 0.25], { trackSurface: [TrkLoc.InPitStall, TrkLoc.OnTrack] }));
    // idx1 races past where the player really is while the player is serviced.
    updatePositionTracking(state, mkTel([0.05, 0.3], { trackSurface: [TrkLoc.InPitStall, TrkLoc.OnTrack] }));
    // Player rejoins behind idx1 and is moving → released to its live 5.10.
    updatePositionTracking(state, mkTel([0.1, 0.35]));

    const order = calculateFrozenRacePositions(state, mkTel([0.1, 0.35]));

    expect(order[1]).toBe(1); // idx1 genuinely ahead now (5.35)
    expect(order[0]).toBe(2); // player correctly behind at live 5.10 — not pinned ahead at 5.50
  });
});

describe("a towed car stays frozen while it is on pit road (pit-box jump-ahead fix)", () => {
  it("does NOT rank a parked towed car ahead while it sits at a high pit-box dp", () => {
    const state = createInitialState();
    // Player idx0 leads at 5.50; rival idx1 races just behind at 5.20.
    updatePositionTracking(state, mkTel([0.5, 0.2]));
    expect(calculateFrozenRacePositions(state, mkTel([0.5, 0.2]))).toEqual([1, 2]);

    // Rival tows to its pit box just before S/F (dp 0.95) → frozen at the pre-tow 5.20.
    updatePositionTracking(state, mkTel([0.51, 0.95], { trackSurface: [TrkLoc.OnTrack, TrkLoc.InPitStall] }));
    expect(state.positionFrozen.has(1)).toBe(true);

    // Serviced — it creeps forward in the box, STILL on pit road. It must stay
    // frozen at 5.20, NOT release and snap to the high pit-box score 5.96.
    updatePositionTracking(state, mkTel([0.52, 0.96], { trackSurface: [TrkLoc.OnTrack, TrkLoc.InPitStall] }));
    expect(state.positionFrozen.has(1)).toBe(true);
    expect(state.positionLastKnownScores[1]).toBeCloseTo(5.2, 5);

    const order = calculateFrozenRacePositions(
      state,
      mkTel([0.52, 0.96], { trackSurface: [TrkLoc.OnTrack, TrkLoc.InPitStall] }),
    );
    // The parked rival stays behind the still-racing player — no jump-ahead.
    expect(order).toEqual([1, 2]);
  });

  it("releases the towed car once it drives back out of the pit box onto the track", () => {
    const state = createInitialState();
    updatePositionTracking(state, mkTel([0.5, 0.2]));
    // Rival tows to its box (dp 0.30 here, to avoid an S/F wrap) → frozen at 5.20.
    updatePositionTracking(state, mkTel([0.51, 0.3], { trackSurface: [TrkLoc.OnTrack, TrkLoc.InPitStall] }));
    expect(state.positionFrozen.has(1)).toBe(true);

    // Drives back out onto the track (off pit road) and is moving → released to live.
    updatePositionTracking(state, mkTel([0.52, 0.35], { trackSurface: [TrkLoc.OnTrack, TrkLoc.OnTrack] }));
    expect(state.positionFrozen.has(1)).toBe(false);
    expect(state.positionLastKnownScores[1]).toBeCloseTo(5.35, 5);
  });

  it("keeps the towed car frozen while it is on the pit lane (AproachingPits), releasing only once on track", () => {
    const state = createInitialState();
    updatePositionTracking(state, mkTel([0.5, 0.2]));
    // Rival tows to its box → frozen at 5.20.
    updatePositionTracking(state, mkTel([0.51, 0.3], { trackSurface: [TrkLoc.OnTrack, TrkLoc.InPitStall] }));
    expect(state.positionFrozen.has(1)).toBe(true);

    // Drives out of the box onto the pit lane (AproachingPits), still moving. The
    // gate treats the pit lane as on pit road too, so it stays frozen at 5.20 —
    // not released while still at its pit-road position.
    updatePositionTracking(state, mkTel([0.52, 0.32], { trackSurface: [TrkLoc.OnTrack, TrkLoc.AproachingPits] }));
    expect(state.positionFrozen.has(1)).toBe(true);
    expect(state.positionLastKnownScores[1]).toBeCloseTo(5.2, 5);

    // Merges back onto the track and is moving → released to live.
    updatePositionTracking(state, mkTel([0.53, 0.34], { trackSurface: [TrkLoc.OnTrack, TrkLoc.OnTrack] }));
    expect(state.positionFrozen.has(1)).toBe(false);
    expect(state.positionLastKnownScores[1]).toBeCloseTo(5.34, 5);
  });
});

describe("heldBeforeLeavingWorld (issue #943)", () => {
  const OUT = mkTel([0.53, -1], { lapCompleted: [5, -1], trackSurface: [TrkLoc.OnTrack, TrkLoc.NotInWorld] });

  it("is true for a car towed to its box that then leaves the world: held at its pre-tow anchor", () => {
    const state = createInitialState();
    updatePositionTracking(state, mkTel([0.5, 0.2]));
    // Tows to its box (dp 0.30) and sits there, held at 5.20.
    updatePositionTracking(state, mkTel([0.51, 0.3], { trackSurface: [TrkLoc.OnTrack, TrkLoc.InPitStall] }));
    updatePositionTracking(state, mkTel([0.52, 0.3], { trackSurface: [TrkLoc.OnTrack, TrkLoc.InPitStall] }));
    expect(heldBeforeLeavingWorld(state, 1)).toBe(true);

    // Its driver quits from the box.
    updatePositionTracking(state, OUT);
    expect(state.positionFrozen.has(1)).toBe(true);
    expect(heldBeforeLeavingWorld(state, 1)).toBe(true);
  });

  it("is false for a car that drove into its box and then left the world: held where it was last seen", () => {
    const state = createInitialState();
    updatePositionTracking(state, mkTel([0.5, 0.2]));
    updatePositionTracking(state, mkTel([0.51, 0.21], { trackSurface: [TrkLoc.OnTrack, TrkLoc.AproachingPits] }));
    updatePositionTracking(state, mkTel([0.52, 0.22], { trackSurface: [TrkLoc.OnTrack, TrkLoc.InPitStall] }));
    updatePositionTracking(state, mkTel([0.52, 0.22], { trackSurface: [TrkLoc.OnTrack, TrkLoc.InPitStall] }));
    expect(heldBeforeLeavingWorld(state, 1)).toBe(false);

    updatePositionTracking(state, OUT);
    expect(state.positionFrozen.has(1)).toBe(true);
    expect(heldBeforeLeavingWorld(state, 1)).toBe(false);
  });

  it("is false for a car that is not held, and for one never seen", () => {
    const state = createInitialState();
    updatePositionTracking(state, mkTel([0.5, 0.2]));

    expect(heldBeforeLeavingWorld(state, 1)).toBe(false);
    expect(heldBeforeLeavingWorld(state, 7)).toBe(false);
  });
});

/**
 * The freeze and the ranking on the line reading (issue #1742, decision 4).
 *
 * The readings come from the one per-car core (`readCarLineProgress`) under
 * the live policy, with a memory per car and a 60 Hz `SessionTime`, as the
 * live line-progress step reads them; a car with no reading drops its memory.
 */
describe("the line reading (#1742)", () => {
  type Tick = { lapCompleted: number[]; lapDistPct: number[]; trackSurface?: number[] };

  const NO_MEMORY: CarProgressMemory = { progress: undefined, confirmed: false, run: 0 };

  /** A live line-progress reader: hand it each tick's telemetry in order, it returns that tick's readings. */
  function lineReader(): (telemetry: TelemetryData) => (number | null)[] {
    const memory: CarProgressMemory[] = [];
    let sessionTime = 100;
    let lastRead: number | null = null;

    return (telemetry) => {
      sessionTime += 1 / 60;

      const tick = { inSpan: withinCorrectionSpan(lastRead, sessionTime, "forward"), distinctSessionTime: true };
      const lc = telemetry.CarIdxLapCompleted as number[];
      const dp = telemetry.CarIdxLapDistPct as number[];
      const ts = telemetry.CarIdxTrackSurface as number[];

      lastRead = sessionTime;

      return lc.map((_, i) => {
        const reading = readCarLineProgress(
          lc[i],
          dp[i],
          memory[i] ?? NO_MEMORY,
          tick,
          LIVE_CAR_PROGRESS_POLICY,
          ts[i],
        );

        memory[i] = reading === null ? NO_MEMORY : reading;

        return reading === null || reading.beforeFirstCrossing ? null : reading.progress;
      });
    };
  }

  function toTel(tick: Tick): TelemetryData {
    return mkTel(tick.lapDistPct, { lapCompleted: tick.lapCompleted, trackSurface: tick.trackSurface });
  }

  type Step = { readings: (number | null)[] | null; frozen: number[]; released: number[]; order: number[] };

  /** Drive ticks through the freeze and the ranking, with the line readings or (`withReadings: false`) without. */
  function drive(ticks: Tick[], withReadings: boolean, state: TranslatorState = createInitialState()): Step[] {
    const read = lineReader();

    return ticks.map((tick) => {
      const tel = toTel(tick);
      // Read on every tick either way, so the memory is the same in both runs.
      const lineReadings = read(tel);
      const readings = withReadings ? lineReadings : null;

      updatePositionTracking(state, tel, readings);

      return {
        readings: lineReadings,
        frozen: [...state.positionFrozen].sort(),
        released: [...state.positionJustReleased].sort(),
        order: calculateFrozenRacePositions(state, tel, readings),
      };
    });
  }

  /**
   * Car 0 drives up to the line clear of the guard band (so its line memory
   * is confirmed), then crosses on the four ticks given. Car 1 runs behind it
   * at lap 6 + 0.90, car 2 ahead at lap 7 + 0.30, both creeping on.
   */
  function crossing(car0: Array<[number, number]>): Tick[] {
    const leadIn: Array<[number, number]> = [
      [6, 0.94],
      [6, 0.949],
      [6, 0.96],
      [6, 0.99],
    ];

    return [...leadIn, ...car0].map(([lc, dp], t) => ({
      lapCompleted: [lc, 6, 7],
      lapDistPct: [dp, 0.9 + t * 0.0002, 0.3 + t * 0.0002],
    }));
  }

  const LEAD_IN = 4;

  describe.each([
    {
      name: "the counter leads: 6.9999 -> 7.9999 -> 7.0001 -> 7.0003",
      car0: [
        [6, 0.9999],
        [7, 0.9999],
        [7, 0.0001],
        [7, 0.0003],
      ] as Array<[number, number]>,
      corrected: [6.9999, 6.9999, 7.0001, 7.0003],
    },
    {
      name: "the counter lags: 6.9999 -> 6.0001 -> 7.0002 -> 7.0004",
      car0: [
        [6, 0.9999],
        [6, 0.0001],
        [7, 0.0002],
        [7, 0.0004],
      ] as Array<[number, number]>,
      corrected: [6.9999, 7.0001, 7.0002, 7.0004],
    },
  ])("a crossing on which the arrays disagree for a tick — $name", ({ car0, corrected }) => {
    it("is read by the line core as a continuous step", () => {
      const readings = drive(crossing(car0), true)
        .slice(LEAD_IN)
        .map((step) => step.readings?.[0]);

      readings.forEach((reading, t) => expect(reading).toBeCloseTo(corrected[t], 6));
    });

    it("through the readings: no freeze, nothing released, the ranking unchanged on every tick", () => {
      for (const step of drive(crossing(car0), true)) {
        expect(step.frozen).toEqual([]);
        expect(step.released).toEqual([]);
        // Car 2 leads, car 0 second, car 1 third.
        expect(step.order).toEqual([2, 3, 1]);
      }
    });

    it("positive control: on plain sums the car freezes for two ticks and is released into positionJustReleased", () => {
      const steps = drive(crossing(car0), false).slice(LEAD_IN);

      expect(steps.map((step) => step.frozen)).toEqual([[], [0], [0], []]);
      expect(steps.map((step) => step.released)).toEqual([[], [], [], [0]]);
    });
  });

  /** Car 0 alone, read clear of the line first so its memory is confirmed. */
  function alone(car0: Array<[number, number, number?]>): Tick[] {
    return car0.map(([lc, dp, ts]) => ({
      lapCompleted: [lc],
      lapDistPct: [dp],
      trackSurface: [ts ?? TrkLoc.OnTrack],
    }));
  }

  describe("what the freeze still catches through the readings", () => {
    it("a tow through NotInWorld", () => {
      const steps = drive(
        alone([
          [5, 0.49],
          [5, 0.5],
          [-1, -1, TrkLoc.NotInWorld],
          [5, 0.05, TrkLoc.InPitStall],
          [5, 0.06, TrkLoc.InPitStall],
        ]),
        true,
      );

      expect(steps[2].readings).toEqual([null]);
      expect(steps[3].readings?.[0]).toBeCloseTo(5.05, 6);
      expect(steps.slice(2).map((step) => step.frozen)).toEqual([[0], [0], [0]]);
      expect(steps.flatMap((step) => step.released)).toEqual([]);
    });

    it("a reset to the stall, without leaving the world", () => {
      const state = createInitialState();
      const steps = drive(
        alone([
          [5, 0.49],
          [5, 0.5],
          [5, 0.05, TrkLoc.InPitStall],
        ]),
        true,
        state,
      );

      expect(steps[2].readings?.[0]).toBeCloseTo(5.05, 6);
      expect(steps[2].frozen).toEqual([0]);
      expect(state.positionLastKnownScores[0]).toBeCloseTo(5.5, 6);
    });

    it("a hop across the line with the counter unchanged (5.98 -> 5.02)", () => {
      const state = createInitialState();
      const steps = drive(
        alone([
          [5, 0.94],
          [5, 0.949],
          [5, 0.97],
          [5, 0.98],
          [5, 0.02],
        ]),
        true,
        state,
      );

      // Not one tick's travel from 5.98, so the core leaves the plain sum.
      expect(steps[4].readings?.[0]).toBeCloseTo(5.02, 6);
      expect(steps[4].frozen).toEqual([0]);
      expect(state.positionLastKnownScores[0]).toBeCloseTo(5.98, 6);
    });

    it("accepted edge (decision 4): a tow from within 0.01 lap before the line to a box within 0.01 lap after it, never leaving the world, reads as a crossing", () => {
      const state = createInitialState();
      const steps = drive(
        alone([
          [5, 0.94],
          [5, 0.949],
          [5, 0.96],
          [5, 0.98],
          [5, 0.995],
          [5, 0.004, TrkLoc.InPitStall],
        ]),
        true,
        state,
      );

      // The counter did not step, but the core reads the pair as a crossing a lap on.
      expect(steps[5].readings?.[0]).toBeCloseTo(6.004, 6);
      expect(steps[5].frozen).toEqual([]);
      expect(state.positionLastKnownScores[0]).toBeCloseTo(6.004, 6);
    });
  });

  describe("a surface reading NotInWorld while the arrays look valid", () => {
    // Car 0 is seen at 5.5, car 1 at 5.7. Then car 0's surface reads
    // NotInWorld while its arrays, and so its reading, say 5.9.
    const seen = mkTel([0.5, 0.7]);
    const stale = mkTel([0.9, 0.71], { trackSurface: [TrkLoc.NotInWorld, TrkLoc.OnTrack] });
    const staleReadings = [5.9, 5.71];

    it("is held at its anchor by updatePositionTracking", () => {
      const state = createInitialState();

      updatePositionTracking(state, seen, [5.5, 5.7]);
      updatePositionTracking(state, stale, staleReadings);

      expect(state.positionFrozen.has(0)).toBe(true);
      expect(state.positionLastKnownScores[0]).toBeCloseTo(5.5, 6);
      // The gap is measured from where the car vanished, not from the stale reading.
      expect(state.positionPrevScore[0]).toBeCloseTo(5.5, 6);
    });

    it("is ranked at its anchor by calculateFrozenRacePositions, not at its stale reading", () => {
      const state = createInitialState();

      updatePositionTracking(state, seen, [5.5, 5.7]);
      updatePositionTracking(state, stale, staleReadings);

      // At its stale 5.9 it would lead; at its anchor 5.5 it is behind car 1.
      expect(calculateFrozenRacePositions(state, stale, staleReadings)).toEqual([2, 1]);
    });

    it("a never-seen car is omitted from the ranking, not ranked on its reading", () => {
      const state = createInitialState();

      updatePositionTracking(state, mkTel([0.7, 0.71]), [null, 5.71]);
      updatePositionTracking(state, stale, staleReadings);

      expect(state.positionLastKnownScores[0]).toBeUndefined();
      expect(calculateFrozenRacePositions(state, stale, staleReadings)).toEqual([0, 1]);
    });
  });

  describe("the fast path (no anchors yet)", () => {
    // The plain sums put car 0 ahead (7.9999 against 7.5); its reading puts it behind.
    const tel = mkTel([0.9999, 0.5], { lapCompleted: [7, 7] });

    it("ranks the readings", () => {
      const readings = [6.9999, 7.5];

      expect(calculateFrozenRacePositions(createInitialState(), tel, readings)).toEqual(rankRaceScores(readings));
      expect(calculateFrozenRacePositions(createInitialState(), tel, readings)).toEqual([2, 1]);
    });

    it("with no readings ranks calculateRacePositions", () => {
      expect(calculateFrozenRacePositions(createInitialState(), tel)).toEqual(calculateRacePositions(tel));
      expect(calculateFrozenRacePositions(createInitialState(), tel, null)).toEqual([1, 2]);
    });
  });

  describe("without readings: the plain sum through the one core", () => {
    it("takes a fraction a hair below zero as the line, so the car is neither frozen nor released", () => {
      const state = createInitialState();
      const ticks: TelemetryData[] = [
        mkTel([0.9998], { lapCompleted: [6] }),
        mkTel([-0.00004], { lapCompleted: [7] }),
        mkTel([0.0002], { lapCompleted: [7] }),
      ];

      for (const tel of ticks) {
        updatePositionTracking(state, tel);

        expect(state.positionFrozen.size).toBe(0);
        expect(state.positionJustReleased.size).toBe(0);
        expect(calculateFrozenRacePositions(state, tel)).toEqual([1]);
      }

      expect(state.positionLastKnownScores[0]).toBeCloseTo(7.0002, 6);
    });

    it("a fraction of -1 is no reading: the car is held at its anchor", () => {
      const state = createInitialState();

      updatePositionTracking(state, mkTel([0.5], { lapCompleted: [6] }));
      updatePositionTracking(state, mkTel([-1], { lapCompleted: [6] }));

      expect(state.positionFrozen.has(0)).toBe(true);
    });
  });
});
