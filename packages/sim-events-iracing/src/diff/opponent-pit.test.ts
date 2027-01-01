import { TrkLoc } from "@iracedeck/iracing-sdk";
import { type ILogger, silentLogger } from "@iracedeck/logger";
import {
  OPPONENT_PIT_AGGREGATE_WINDOW_S,
  OPPONENT_PIT_CAR_COOLDOWN_S,
  type OpponentPitState,
  resetOpponentPitForReplay,
} from "@iracedeck/race-model";
import { beforeEach, describe, expect, it } from "vitest";

import { createInitialState, type TranslatorState } from "../state.js";
import { createTickStepBoundary, TickSteps } from "../tick-steps.js";
import { stepCarPitPlaces } from "./car-pit-place.js";
import { diffOpponentPit, type OpponentPitRoad } from "./opponent-pit.js";
import type { PendingEvent } from "./types.js";

const PLAYER = 0;

// The tests write their times in ms; the diff takes session time in seconds.
const OPPONENT_PIT_AGGREGATE_WINDOW_MS = OPPONENT_PIT_AGGREGATE_WINDOW_S * 1000;
const OPPONENT_PIT_CAR_COOLDOWN_MS = OPPONENT_PIT_CAR_COOLDOWN_S * 1000;
/** `pitEntryConfirmWaitS`, at a track nobody clips. */
const CONFIRM_WAIT_S = 10;

type MutableField = {
  CarIdxTrackSurface: number[];
  /** Each car's own pit-road flag; left out, a car reads on pit road wherever its surface is a pit one. */
  CarIdxOnPitRoad?: boolean[];
  CarIdxLapCompleted: number[];
  CarIdxLapDistPct: number[];
  CarIdxClass: number[];
};

/** 8-car field: player (carIdx 0) is P4; ranks by carIdx = [4, 1, 2, 3, 5, 6, 7, 8]. */
function makeField(): MutableField {
  const n = 8;

  return {
    CarIdxTrackSurface: Array<number>(n).fill(TrkLoc.OnTrack),
    CarIdxLapCompleted: Array<number>(n).fill(10),
    CarIdxLapDistPct: [0.4, 0.9, 0.8, 0.6, 0.3, 0.2, 0.1, 0.05],
    CarIdxClass: Array<number>(n).fill(100),
  };
}

/** frozenPositions indexed by carIdx (1-based ranks). */
const POSITIONS = [4, 1, 2, 3, 5, 6, 7, 8];

/**
 * The tick with every car on a pit surface past the pit-road line unless the
 * test sets the flags itself, so an arrival is confirmed on its own tick.
 */
function withPitRoad(telemetry: MutableField): MutableField {
  const surfaces = telemetry.CarIdxTrackSurface as number[] | undefined;

  return {
    ...telemetry,
    CarIdxOnPitRoad:
      telemetry.CarIdxOnPitRoad ??
      surfaces?.map((surface) => surface === TrkLoc.AproachingPits || surface === TrkLoc.InPitStall),
  };
}

function run(
  state: TranslatorState,
  telemetry: MutableField,
  now: number,
  opts: Partial<{
    player: number;
    isRace: boolean;
    preGreen: boolean;
    postRace: boolean;
    multi: boolean;
    pace: number | null;
    positions: number[];
    readings: (number | null)[] | null;
    road: OpponentPitRoad;
  }> = {},
): PendingEvent[] {
  const out: PendingEvent[] = [];

  // The translator's order (#1926): the pit-place tracker's step, then the diff on its view.
  diffOpponentPit(
    state.opponentPit,
    stepCarPitPlaces(state.carPitPlace, withPitRoad(telemetry) as never, null, null, true, 0),
    telemetry as never,
    opts.player ?? PLAYER,
    new Set(opts.pace === null || opts.pace === undefined ? [] : [opts.pace]),
    opts.isRace ?? true,
    opts.preGreen ?? false,
    opts.postRace ?? false,
    opts.multi ?? false,
    opts.positions ?? POSITIONS,
    now / 1000,
    CONFIRM_WAIT_S,
    (ev) => out.push(ev),
    undefined,
    opts.readings ?? null,
    opts.road,
  );

  return out;
}

describe("diffOpponentPit", () => {
  let state: TranslatorState;

  beforeEach(() => {
    state = createInitialState();
  });

  it("seeds silently on the first tick, even with a car already approaching", () => {
    const t = makeField();
    t.CarIdxTrackSurface[3] = TrkLoc.AproachingPits;

    expect(run(state, t, 1000)).toEqual([]);
    expect(state.carPitPlace.seeded).toBe(true);

    // Still no emission on the next tick — the car was already approaching at seed.
    expect(run(state, t, 2000)).toEqual([]);
  });

  it("maps effective-position deltas to relations", () => {
    const cases: Array<{ carIdx: number; relation: string; position: number }> = [
      { carIdx: 3, relation: "ahead", position: 3 },
      { carIdx: 4, relation: "behind", position: 5 },
      { carIdx: 2, relation: "nearby", position: 2 },
      { carIdx: 5, relation: "nearby", position: 6 },
      { carIdx: 1, relation: "leader", position: 1 },
    ];

    for (const c of cases) {
      const s = createInitialState();
      run(s, makeField(), 1000);
      const t = makeField();
      t.CarIdxTrackSurface[c.carIdx] = TrkLoc.AproachingPits;

      expect(run(s, t, 2000)).toEqual([
        {
          event: "opponentPit.entered",
          data: { relation: c.relation, carIdx: c.carIdx, position: c.position, isMultiClass: false },
        },
      ]);
    }
  });

  it("ignores cars outside the ±2 window", () => {
    run(state, makeField(), 1000);
    const t = makeField();
    t.CarIdxTrackSurface[6] = TrkLoc.AproachingPits; // P7
    t.CarIdxTrackSurface[7] = TrkLoc.AproachingPits; // P8

    expect(run(state, t, 2000)).toEqual([]);
  });

  it("announces the leader regardless of lap difference", () => {
    const seed = makeField();
    seed.CarIdxLapCompleted[1] = 20;
    run(state, seed, 1000);
    const t = makeField();
    t.CarIdxLapCompleted[1] = 20; // 10 laps ahead of the player
    t.CarIdxTrackSurface[1] = TrkLoc.AproachingPits;

    expect(run(state, t, 2000)).toEqual([
      { event: "opponentPit.entered", data: { relation: "leader", carIdx: 1, position: 1, isMultiClass: false } },
    ]);
  });

  it("suppresses non-leader cars a full lap away, allows sub-lap gaps", () => {
    // carIdx 2 (P2, nearby). Player score 10.4.
    const farSeed = makeField();
    farSeed.CarIdxLapCompleted[2] = 11;
    farSeed.CarIdxLapDistPct[2] = 0.5; // score 11.5 → gap 1.1 ≥ 1.0
    run(state, farSeed, 1000);
    const far = makeField();
    far.CarIdxLapCompleted[2] = 11;
    far.CarIdxLapDistPct[2] = 0.5;
    far.CarIdxTrackSurface[2] = TrkLoc.AproachingPits;

    expect(run(state, far, 2000)).toEqual([]);

    // Same car within a lap: score 11.1 vs 10.4 → gap 0.7 < 1.0 → emits.
    const s2 = createInitialState();
    const nearSeed = makeField();
    nearSeed.CarIdxLapCompleted[2] = 11;
    nearSeed.CarIdxLapDistPct[2] = 0.1;
    run(s2, nearSeed, 1000);
    const near = makeField();
    near.CarIdxLapCompleted[2] = 11;
    near.CarIdxLapDistPct[2] = 0.1;
    near.CarIdxTrackSurface[2] = TrkLoc.AproachingPits;

    expect(run(s2, near, 2000)).toEqual([
      { event: "opponentPit.entered", data: { relation: "nearby", carIdx: 2, position: 2, isMultiClass: false } },
    ]);
  });

  it("multi-class: skips other-class cars, speaks class-space positions", () => {
    // Classes: player (0) + carIdx 2, 3 in class 100; carIdx 1, 4-7 in class 200.
    // Overall ranks [4,1,2,3,5,6,7,8] → class-100 ranks: carIdx2→1, carIdx3→2, player→3.
    const classes = [100, 200, 100, 100, 200, 200, 200, 200];
    const seed = makeField();
    seed.CarIdxClass = classes;
    run(state, seed, 1000, { multi: true });

    // Other-class car directly ahead overall (carIdx 3 is same class here — use carIdx 4, class 200, P5).
    const other = makeField();
    other.CarIdxClass = classes;
    other.CarIdxTrackSurface[4] = TrkLoc.AproachingPits;

    expect(run(state, other, 2000, { multi: true })).toEqual([]);

    // Same-class car: carIdx 2 is the CLASS leader (class rank 1) → leader relation.
    const s2 = createInitialState();
    const seed2 = makeField();
    seed2.CarIdxClass = classes;
    run(s2, seed2, 1000, { multi: true });
    const t2 = makeField();
    t2.CarIdxClass = classes;
    t2.CarIdxTrackSurface[2] = TrkLoc.AproachingPits;

    expect(run(s2, t2, 2000, { multi: true })).toEqual([
      { event: "opponentPit.entered", data: { relation: "leader", carIdx: 2, position: 1, isMultiClass: true } },
    ]);

    // carIdx 3: class rank 2, player class rank 3 → ahead, class-space position 2.
    const s3 = createInitialState();
    const seed3 = makeField();
    seed3.CarIdxClass = classes;
    run(s3, seed3, 1000, { multi: true });
    const t3 = makeField();
    t3.CarIdxClass = classes;
    t3.CarIdxTrackSurface[3] = TrkLoc.AproachingPits;

    expect(run(s3, t3, 2000, { multi: true })).toEqual([
      { event: "opponentPit.entered", data: { relation: "ahead", carIdx: 3, position: 2, isMultiClass: true } },
    ]);
  });

  it("skips a readable other-class car even while the session does not read multi-class (#950, #1274's rule)", () => {
    // No session info yet: isMultiClass reads false, but CarIdxClass already
    // splits the field. carIdx 1 (overall P1) and carIdx 3 (overall P3, which
    // would read "ahead" of the player's P4) are another class; carIdx 4 (P5)
    // is the player's, and still announces as the one behind.
    const classes = [100, 200, 100, 200, 100, 100, 100, 100];
    const seed = makeField();
    seed.CarIdxClass = classes;
    run(state, seed, 1000, { multi: false });

    const t = makeField();
    t.CarIdxClass = classes;
    t.CarIdxTrackSurface[1] = TrkLoc.AproachingPits;
    t.CarIdxTrackSurface[3] = TrkLoc.AproachingPits;
    t.CarIdxTrackSurface[4] = TrkLoc.AproachingPits;

    expect(run(state, t, 2000, { multi: false })).toEqual([
      { event: "opponentPit.entered", data: { relation: "behind", carIdx: 4, position: 5, isMultiClass: false } },
    ]);
  });

  it("skips the player and the pace car", () => {
    run(state, makeField(), 1000, { pace: 4 });
    const t = makeField();
    t.CarIdxTrackSurface[PLAYER] = TrkLoc.AproachingPits;
    t.CarIdxTrackSurface[4] = TrkLoc.AproachingPits;

    expect(run(state, t, 2000, { pace: 4 })).toEqual([]);
  });

  it("skips cars that are not in world", () => {
    run(state, makeField(), 1000);
    const t = makeField();
    t.CarIdxTrackSurface[3] = TrkLoc.AproachingPits;
    t.CarIdxLapCompleted[3] = -1;

    expect(run(state, t, 2000)).toEqual([]);
  });

  describe("the in-world screen is a race-progress reading this tick (#1742)", () => {
    /** The 8-car field's plain sums, as the live line-progress step would read them. */
    const plainReadings = (): (number | null)[] => makeField().CarIdxLapDistPct.map((dp) => 10 + dp);

    function entering(change: (t: MutableField) => void = () => {}): MutableField {
      const t = makeField();

      t.CarIdxTrackSurface[3] = TrkLoc.AproachingPits; // P3 → "ahead"
      change(t);

      return t;
    }

    const AHEAD = {
      event: "opponentPit.entered",
      data: { relation: "ahead", carIdx: 3, position: 3, isMultiClass: false },
    };

    it("a car a hair below the line (-0.00004) has a reading and passes", () => {
      run(state, makeField(), 1000);

      expect(
        run(
          state,
          entering((t) => {
            t.CarIdxLapCompleted[3] = 11;
            t.CarIdxLapDistPct[3] = -0.00004; // 10.99996, 0.6 lap ahead of the player's 10.4
          }),
          2000,
        ),
      ).toEqual([AHEAD]);
    });

    it("a car at the out-of-world -1 is screened out", () => {
      run(state, makeField(), 1000);

      expect(
        run(
          state,
          entering((t) => (t.CarIdxLapDistPct[3] = -1)),
          2000,
        ),
      ).toEqual([]);
    });

    it("with readings: a car with no reading this tick is skipped, though its arrays look valid", () => {
      run(state, makeField(), 1000);

      const readings = plainReadings();

      readings[3] = null;

      expect(run(state, entering(), 2000, { readings })).toEqual([]);
    });

    it("positive control: the same car with its reading announces", () => {
      run(state, makeField(), 1000);

      expect(run(state, entering(), 2000, { readings: plainReadings() })).toEqual([AHEAD]);
    });

    it("with readings: the same-lap test reads them, so a car whose counter leads at the line is on the player's lap", () => {
      // The player at 10.4. Car 3 is at 10.9999 by its line reading, on the
      // tick its counter stepped to 11 before its fraction wrapped, so its
      // arrays sum to 11.9999, more than a lap from the player.
      const atTheLine = (t: MutableField): void => {
        t.CarIdxLapCompleted[3] = 11;
        t.CarIdxLapDistPct[3] = 0.9999; // plain 11.9999, 1.6 laps from the player
      };
      const readings = plainReadings();

      readings[3] = 10.9999;

      run(state, makeField(), 1000);
      expect(run(state, entering(atTheLine), 2000, { readings })).toEqual([AHEAD]);
    });

    it("positive control: on the plain sum the same car is a lap away and stays silent", () => {
      run(state, makeField(), 1000);

      expect(
        run(
          state,
          entering((t) => {
            t.CarIdxLapCompleted[3] = 11;
            t.CarIdxLapDistPct[3] = 0.9999;
          }),
          2000,
        ),
      ).toEqual([]);
    });
  });

  it("suppresses non-leader classification when the player's lap progress is missing", () => {
    // A CarIdxLapDistPct array without the player entry must not default the
    // player's distance to 0 — that could misread a lapped car as same-lap.
    run(state, makeField(), 1000);

    const t = makeField();
    t.CarIdxLapDistPct = [] as number[];
    t.CarIdxTrackSurface[3] = TrkLoc.AproachingPits; // P3 → would be "ahead"
    t.CarIdxTrackSurface[1] = TrkLoc.AproachingPits; // the leader — exempt from the same-lap check

    // The in-world check also reads dp, so give the entering cars their own
    // entries while the PLAYER's stays missing.
    t.CarIdxLapDistPct[3] = 0.6;
    t.CarIdxLapDistPct[1] = 0.9;

    const out = run(state, t, 2000);

    expect(out).toEqual([
      { event: "opponentPit.entered", data: { relation: "leader", carIdx: 1, position: 1, isMultiClass: false } },
    ]);
  });

  it("applies a per-car re-announce cooldown", () => {
    run(state, makeField(), 1000);
    const enter = makeField();
    enter.CarIdxTrackSurface[3] = TrkLoc.AproachingPits;

    expect(run(state, enter, 2000)).toHaveLength(1);

    // Leaves the approach zone, re-enters 5 s later — still cooling down.
    run(state, makeField(), 4000);
    expect(run(state, enter, 7000)).toEqual([]);

    // Re-enters after the cooldown — announces again.
    run(state, makeField(), 2000 + OPPONENT_PIT_CAR_COOLDOWN_MS, {});
    expect(run(state, enter, 2000 + OPPONENT_PIT_CAR_COOLDOWN_MS + 1000)).toHaveLength(1);
  });

  it("does not announce a car leaving its pit stall, however long the stop (#1212)", () => {
    run(state, makeField(), 1000);
    const approach = makeField();
    approach.CarIdxTrackSurface[4] = TrkLoc.AproachingPits;
    const stall = makeField();
    stall.CarIdxTrackSurface[4] = TrkLoc.InPitStall;

    // Arrival from the racing surface — the one announcement.
    expect(run(state, approach, 2000)).toHaveLength(1);
    expect(run(state, stall, 10_000)).toEqual([]);

    // Leaves the stall after the cooldown has expired: the pit lane on the way
    // out reads AproachingPits too, but InPitStall → AproachingPits is an exit.
    const exitAt = 2000 + OPPONENT_PIT_CAR_COOLDOWN_MS + 6000;
    expect(run(state, approach, exitAt)).toEqual([]);
    expect(run(state, makeField(), exitAt + 5000)).toEqual([]);

    // Its next stop, from the racing surface again, still announces.
    expect(run(state, approach, exitAt + 90_000)).toHaveLength(1);
  });

  it("does not announce a car shuffling across its stall boundary (#1212)", () => {
    run(state, makeField(), 1000);
    const approach = makeField();
    approach.CarIdxTrackSurface[4] = TrkLoc.AproachingPits;
    const stall = makeField();
    stall.CarIdxTrackSurface[4] = TrkLoc.InPitStall;

    expect(run(state, approach, 2000)).toHaveLength(1);

    // Well past the cooldown, the car edges in and out of its box.
    let now = 2000 + OPPONENT_PIT_CAR_COOLDOWN_MS * 2;

    for (let i = 0; i < 3; i++) {
      expect(run(state, stall, (now += 500))).toEqual([]);
      expect(run(state, approach, (now += 500))).toEqual([]);
    }
  });

  describe("NotInWorld ticks hold the last in-world surface (#1212)", () => {
    function surfaces(carIdx: number, value: number): MutableField {
      const t = makeField();
      t.CarIdxTrackSurface[carIdx] = value;

      return t;
    }

    const past = 2000 + OPPONENT_PIT_CAR_COOLDOWN_MS + 5000;

    it("does not announce a car that blinks out between its stall and the exit", () => {
      run(state, makeField(), 1000);
      expect(run(state, surfaces(4, TrkLoc.AproachingPits), 2000)).toHaveLength(1);
      run(state, surfaces(4, TrkLoc.InPitStall), 10_000);

      expect(run(state, surfaces(4, TrkLoc.NotInWorld), past)).toEqual([]);
      expect(run(state, surfaces(4, TrkLoc.AproachingPits), past + 100)).toEqual([]);
    });

    it("does not announce a car that blinks out mid pit lane on the way out", () => {
      run(state, makeField(), 1000);
      expect(run(state, surfaces(4, TrkLoc.AproachingPits), 2000)).toHaveLength(1);
      run(state, surfaces(4, TrkLoc.InPitStall), 10_000);
      run(state, surfaces(4, TrkLoc.AproachingPits), past);

      expect(run(state, surfaces(4, TrkLoc.NotInWorld), past + 100)).toEqual([]);
      expect(run(state, surfaces(4, TrkLoc.AproachingPits), past + 200)).toEqual([]);
    });

    it("does not announce a car towed to its stall as it drives out", () => {
      run(state, makeField(), 1000);
      run(state, surfaces(4, TrkLoc.NotInWorld), 2000);
      run(state, surfaces(4, TrkLoc.InPitStall), 2100);

      expect(run(state, surfaces(4, TrkLoc.AproachingPits), past)).toEqual([]);
    });

    it("does not announce a car first seen on pit road", () => {
      // Out of the world at the seed — joined the session or the grid late.
      run(state, surfaces(4, TrkLoc.NotInWorld), 1000);

      expect(run(state, surfaces(4, TrkLoc.AproachingPits), 2000)).toEqual([]);
    });

    it("still announces a car that blinks out on track and reappears at pit entry", () => {
      run(state, makeField(), 1000);
      run(state, surfaces(4, TrkLoc.NotInWorld), 2000);

      expect(run(state, surfaces(4, TrkLoc.AproachingPits), 2100)).toHaveLength(1);
    });
  });

  it("does not re-emit while the car stays in the approach state", () => {
    run(state, makeField(), 1000);
    const t = makeField();
    t.CarIdxTrackSurface[3] = TrkLoc.AproachingPits;

    expect(run(state, t, 2000)).toHaveLength(1);
    expect(run(state, t, 2100)).toEqual([]);
    expect(run(state, t, 2200)).toEqual([]);
  });

  it("collapses the 3rd+ near-simultaneous entries into one aggregate", () => {
    run(state, makeField(), 1000);

    const a = makeField();
    a.CarIdxTrackSurface[3] = TrkLoc.AproachingPits;
    expect(run(state, a, 2000)).toEqual([
      { event: "opponentPit.entered", data: { relation: "ahead", carIdx: 3, position: 3, isMultiClass: false } },
    ]);

    const b = makeField();
    b.CarIdxTrackSurface[3] = TrkLoc.AproachingPits;
    b.CarIdxTrackSurface[4] = TrkLoc.AproachingPits;
    expect(run(state, b, 3000)).toEqual([
      { event: "opponentPit.entered", data: { relation: "behind", carIdx: 4, position: 5, isMultiClass: false } },
    ]);

    const c = makeField();
    c.CarIdxTrackSurface[3] = TrkLoc.AproachingPits;
    c.CarIdxTrackSurface[4] = TrkLoc.AproachingPits;
    c.CarIdxTrackSurface[2] = TrkLoc.AproachingPits;
    expect(run(state, c, 4000)).toEqual([{ event: "opponentPit.entered", data: { relation: "others" } }]);

    // 4th entry inside the window — silent.
    const d = makeField();
    d.CarIdxTrackSurface[3] = TrkLoc.AproachingPits;
    d.CarIdxTrackSurface[4] = TrkLoc.AproachingPits;
    d.CarIdxTrackSurface[2] = TrkLoc.AproachingPits;
    d.CarIdxTrackSurface[5] = TrkLoc.AproachingPits;
    expect(run(state, d, 5000)).toEqual([]);
  });

  it("announces the leader individually even mid-aggregation", () => {
    run(state, makeField(), 1000);

    const t = makeField();
    t.CarIdxTrackSurface[3] = TrkLoc.AproachingPits;
    run(state, t, 2000);
    t.CarIdxTrackSurface[4] = TrkLoc.AproachingPits;
    run(state, t, 3000);
    t.CarIdxTrackSurface[2] = TrkLoc.AproachingPits;
    run(state, t, 4000); // aggregate fired

    t.CarIdxTrackSurface[1] = TrkLoc.AproachingPits;
    expect(run(state, t, 5000)).toEqual([
      { event: "opponentPit.entered", data: { relation: "leader", carIdx: 1, position: 1, isMultiClass: false } },
    ]);
  });

  it("resets the aggregation episode after a quiet window", () => {
    run(state, makeField(), 1000);

    const t = makeField();
    t.CarIdxTrackSurface[3] = TrkLoc.AproachingPits;
    run(state, t, 2000);
    t.CarIdxTrackSurface[4] = TrkLoc.AproachingPits;
    run(state, t, 3000);
    t.CarIdxTrackSurface[2] = TrkLoc.AproachingPits;
    run(state, t, 4000); // aggregate fired

    // Quiet tick past the window — episode ends.
    const quietAt = 4000 + OPPONENT_PIT_AGGREGATE_WINDOW_MS + 1000;
    run(state, makeField(), quietAt);
    expect(state.opponentPit.recentEntries).toEqual([]);
    expect(state.opponentPit.aggregateAnnounced).toBe(false);

    // New entry announces individually again (cooldown for carIdx 5 is fresh).
    const e = makeField();
    e.CarIdxTrackSurface[5] = TrkLoc.AproachingPits;
    expect(run(state, e, quietAt + 1000)).toEqual([
      { event: "opponentPit.entered", data: { relation: "nearby", carIdx: 5, position: 6, isMultiClass: false } },
    ]);
  });

  it("stays silent outside live races and absorbs gated transitions", () => {
    run(state, makeField(), 1000);
    const t = makeField();
    t.CarIdxTrackSurface[3] = TrkLoc.AproachingPits;

    expect(run(state, t, 2000, { isRace: false })).toEqual([]);
    // Baseline advanced during the gate — reopening it does not replay.
    expect(run(state, t, 3000)).toEqual([]);

    const s2 = createInitialState();
    run(s2, makeField(), 1000);
    expect(run(s2, t, 2000, { preGreen: true })).toEqual([]);
  });

  it("stays silent after the checkered (post-race gate)", () => {
    run(state, makeField(), 1000);
    const t = makeField();
    t.CarIdxTrackSurface[1] = TrkLoc.AproachingPits; // even the leader
    t.CarIdxTrackSurface[3] = TrkLoc.AproachingPits;

    expect(run(state, t, 2000, { postRace: true })).toEqual([]);
    // Absorbed, not deferred — the gate reopening does not replay.
    expect(run(state, t, 3000)).toEqual([]);
  });

  it("stays silent when the player carIdx is unresolved", () => {
    run(state, makeField(), 1000, { player: -1 });
    const t = makeField();
    t.CarIdxTrackSurface[PLAYER] = TrkLoc.AproachingPits; // the player's own car
    t.CarIdxTrackSurface[1] = TrkLoc.AproachingPits; // and the leader

    expect(run(state, t, 2000, { player: -1 })).toEqual([]);
  });

  it("keeps non-leader entries silent for the whole episode once the aggregate fired", () => {
    run(state, makeField(), 1000);

    const t = makeField();
    t.CarIdxTrackSurface[3] = TrkLoc.AproachingPits;
    run(state, t, 2000);
    t.CarIdxTrackSurface[4] = TrkLoc.AproachingPits;
    run(state, t, 3000);
    t.CarIdxTrackSurface[2] = TrkLoc.AproachingPits;
    run(state, t, 4000); // aggregate fired

    // 11.5 s later the first three entries have pruned out of the window
    // (count is back below the threshold) but the episode never went quiet —
    // the announced flag, not the live count, keeps enumeration collapsed.
    const late = makeField();
    late.CarIdxTrackSurface[5] = TrkLoc.AproachingPits;

    expect(run(state, late, 15_000)).toEqual([]);
    expect(state.opponentPit.aggregateAnnounced).toBe(true);
  });

  it("orders the leader's emission before others in the same tick", () => {
    run(state, makeField(), 1000);

    // Leader (carIdx 1) and the car ahead (carIdx 3) enter on the same tick;
    // carIdx order would put 1 first anyway, so ALSO test the reverse: a
    // field where the leader has the higher carIdx.
    const positions = [4, 5, 2, 3, 1, 6, 7, 8]; // carIdx 4 leads
    const s2 = createInitialState();
    run(s2, makeField(), 1000, { positions });
    const t = makeField();
    t.CarIdxTrackSurface[3] = TrkLoc.AproachingPits; // P3 → ahead
    t.CarIdxTrackSurface[4] = TrkLoc.AproachingPits; // the leader, higher carIdx

    const out = run(s2, t, 2000, { positions });

    expect(out).toHaveLength(2);
    expect(out[0]?.data).toMatchObject({ relation: "leader", carIdx: 4 });
    expect(out[1]?.data).toMatchObject({ relation: "ahead", carIdx: 3 });
  });

  it("tolerates missing telemetry arrays", () => {
    const bare = {} as MutableField;

    expect(run(state, bare, 1000)).toEqual([]);
    expect(state.carPitPlace.seeded).toBe(false);
  });

  describe("a pit entry is announced once it is confirmed (#1728)", () => {
    const AHEAD_3 = {
      event: "opponentPit.entered",
      data: { relation: "ahead", carIdx: 3, position: 3, isMultiClass: false },
    };

    /** The field with car 3 on `surface`, its pit-road flag as given. */
    function car3(surface: TrkLoc, onPitRoad = false): MutableField {
      const t = makeField();

      t.CarIdxTrackSurface[3] = surface;
      t.CarIdxOnPitRoad = t.CarIdxTrackSurface.map((_, carIdx) => carIdx === 3 && onPitRoad);

      return t;
    }

    it("stays silent for a car whose racing line clips the zone, lap after lap, its cooldown untouched", () => {
      run(state, makeField(), 1000);

      for (let lap = 1; lap <= 4; lap++) {
        expect(run(state, car3(TrkLoc.AproachingPits), lap * 90_000)).toEqual([]);
        expect(run(state, car3(TrkLoc.AproachingPits), lap * 90_000 + 500)).toEqual([]);
        expect(run(state, car3(TrkLoc.OnTrack), lap * 90_000 + 1000)).toEqual([]);
      }

      // The real entry right after a clip is announced, at the pit-road line.
      expect(run(state, car3(TrkLoc.AproachingPits), 361_500)).toEqual([]);
      expect(run(state, car3(TrkLoc.AproachingPits, true), 362_500)).toEqual([AHEAD_3]);
    });

    it("counts no clip towards the aggregate: a field through the zone is no pit train", () => {
      const clipping = makeField();

      clipping.CarIdxTrackSurface = clipping.CarIdxTrackSurface.map((s, i) => (i === 0 ? s : TrkLoc.AproachingPits));
      clipping.CarIdxOnPitRoad = clipping.CarIdxTrackSurface.map(() => false);

      run(state, makeField(), 1000);
      expect(run(state, clipping, 2000)).toEqual([]);
      expect(run(state, makeField(), 3000)).toEqual([]);
      expect(state.opponentPit.aggregateAnnounced).toBe(false);

      expect(run(state, car3(TrkLoc.AproachingPits, true), 4000)).toEqual([AHEAD_3]);
    });

    it("announces a car seen again only in its stall, there", () => {
      run(state, makeField(), 1000);
      run(state, car3(TrkLoc.AproachingPits), 2000);
      run(state, car3(TrkLoc.NotInWorld), 3000);

      expect(run(state, car3(TrkLoc.InPitStall, true), 9000)).toEqual([AHEAD_3]);
      expect(run(state, car3(TrkLoc.InPitStall, true), 9100)).toEqual([]);
    });

    describe("a car the player just passed is not called", () => {
      /** The player past car 3 (P3), which is slowing for the pits. */
      const PASSED_3 = [3, 1, 2, 4, 5, 6, 7, 8];
      const BEHIND_3 = {
        event: "opponentPit.entered",
        data: { relation: "behind", carIdx: 3, position: 4, isMultiClass: false },
      };

      it("passed on its approach, it is silent at the line", () => {
        run(state, makeField(), 1000);
        expect(run(state, car3(TrkLoc.AproachingPits), 2000)).toEqual([]);

        expect(run(state, car3(TrkLoc.AproachingPits, true), 4000, { positions: PASSED_3 })).toEqual([]);
        expect(run(state, car3(TrkLoc.AproachingPits, true), 5000, { positions: PASSED_3 })).toEqual([]);
      });

      it("the leader passed for the lead is silent too (Oulton Park)", () => {
        run(state, makeField(), 1000, { positions: [2, 5, 3, 1, 4, 6, 7, 8] });
        run(state, car3(TrkLoc.AproachingPits), 2000, { positions: [2, 5, 3, 1, 4, 6, 7, 8] });

        const first = { positions: [1, 5, 3, 2, 4, 6, 7, 8] };

        expect(run(state, car3(TrkLoc.AproachingPits, true), 4000, first)).toEqual([]);
      });

      it("passed longer ago, it is the car behind, and called", () => {
        run(state, makeField(), 1000);
        run(state, makeField(), 2000, { positions: PASSED_3 });

        const later = 1000 + CONFIRM_WAIT_S * 1000;

        expect(run(state, car3(TrkLoc.AproachingPits, true), later, { positions: PASSED_3 })).toEqual([BEHIND_3]);
      });

      it("an unranked player has passed nobody: the leader is called", () => {
        const leading = [4, 5, 2, 1, 3, 6, 7, 8];

        run(state, makeField(), 1000, { positions: leading });
        run(state, car3(TrkLoc.AproachingPits), 2000, { positions: leading });

        expect(
          run(state, car3(TrkLoc.AproachingPits, true), 3000, { positions: [0, ...leading.slice(1)] }),
        ).toMatchObject([{ data: { relation: "leader", carIdx: 3 } }]);
      });

      it("still ahead at the line, it is called", () => {
        run(state, makeField(), 1000);
        run(state, car3(TrkLoc.AproachingPits), 2000);

        expect(run(state, car3(TrkLoc.AproachingPits, true), 4000)).toEqual([AHEAD_3]);
      });
    });

    it("runs the per-car cooldown from the confirming tick", () => {
      run(state, makeField(), 1000);
      run(state, car3(TrkLoc.AproachingPits), 2000);
      run(state, car3(TrkLoc.AproachingPits, true), 5000);
      run(state, car3(TrkLoc.OnTrack), 6000);

      // Past 30 s after the zone, not after the confirmation.
      const early = 2000 + OPPONENT_PIT_CAR_COOLDOWN_MS + 1000;

      expect(run(state, car3(TrkLoc.AproachingPits, true), early)).toEqual([]);
      run(state, car3(TrkLoc.OnTrack), early + 1000);
      expect(run(state, car3(TrkLoc.AproachingPits, true), 5000 + OPPONENT_PIT_CAR_COOLDOWN_MS)).toEqual([AHEAD_3]);
    });
  });

  describe("one car's throw costs that car only (#1559)", () => {
    /**
     * The translator's runner over a real #1558 boundary: the diff runs as a live
     * step into `pending` and each car's detection as a unit.
     */
    function runGuarded(t: MutableField, now: number, positions: number[]) {
      const errors: string[] = [];
      const logger: ILogger = {
        ...silentLogger,
        error: (message) => {
          errors.push(message);
        },
      };
      const steps = new TickSteps({
        boundary: createTickStepBoundary({ logger, now: () => 0 }),
        prefix: "translator:",
      });
      const pending: PendingEvent[] = [];

      const view = steps.fallbackValue("stepCarPitPlaces", null, () =>
        stepCarPitPlaces(state.carPitPlace, withPitRoad(t) as never, null, null, true, 0),
      );

      steps.live("diffOpponentPit", pending, () =>
        diffOpponentPit(
          state.opponentPit,
          view,
          t as never,
          PLAYER,
          new Set(),
          true,
          false,
          false,
          false,
          positions,
          now / 1000,
          CONFIRM_WAIT_S,
          (ev) => pending.push(ev),
          steps.runUnit,
        ),
      );

      return { events: pending, errors };
    }

    /** {@link POSITIONS} whose entry for `carIdx` throws while `fault.on`: only that car's classification reads it. */
    function faultyPositions(carIdx: number, fault: { on: boolean }): number[] {
      const positions = POSITIONS.slice();

      Object.defineProperty(positions, carIdx, {
        get: () => {
          if (fault.on) throw new Error("odd position row");

          return POSITIONS[carIdx];
        },
      });

      return positions;
    }

    it("still announces another car's entry while classifying one car throws, and the failing car's next tick", () => {
      const fault = { on: true };
      const positions = faultyPositions(3, fault);

      runGuarded(makeField(), 1000, positions);
      const t = makeField();
      t.CarIdxTrackSurface[3] = TrkLoc.AproachingPits; // P3, ahead — its classification throws
      t.CarIdxTrackSurface[4] = TrkLoc.AproachingPits; // P5, behind

      const faulted = runGuarded(t, 2000, positions);

      expect(faulted.events).toEqual([
        {
          event: "opponentPit.entered",
          data: { relation: "behind", carIdx: 4, position: 5, isMultiClass: false },
        },
      ]);
      expect(faulted.errors).toHaveLength(1);
      expect(faulted.errors[0]).toContain("translator:diffOpponentPit");
      // The shared baseline moves on for both cars (#1926); the failing car's
      // edge waits in the pending-edge list, the announced car's is spent.
      expect(state.carPitPlace.places[3]).toBe("pitLane");
      expect(state.carPitPlace.places[4]).toBe("pitLane");
      expect(state.opponentPit.pendingEdges).toEqual([3]);

      fault.on = false;

      expect(runGuarded(t, 2100, positions).events).toEqual([
        {
          event: "opponentPit.entered",
          data: { relation: "ahead", carIdx: 3, position: 3, isMultiClass: false },
        },
      ]);
      expect(runGuarded(t, 2200, positions).events).toEqual([]);
    });

    it("lets the throw out with the default runner, so the diff's own tests stay loud", () => {
      const positions = faultyPositions(3, { on: true });

      run(state, makeField(), 1000);
      const t = makeField();
      t.CarIdxTrackSurface[3] = TrkLoc.AproachingPits;

      expect(() => run(state, t, 2000, { positions })).toThrow("odd position row");
    });

    describe("the pending-edge list carries a missed entry to the next tick (#1926)", () => {
      const AHEAD_3 = {
        event: "opponentPit.entered",
        data: { relation: "ahead", carIdx: 3, position: 3, isMultiClass: false },
      };

      /** Seeds, then car 3 turns in on a tick its classification throws: the edge is left pending. */
      function missEntry(fault: { on: boolean }, positions: number[]): MutableField {
        runGuarded(makeField(), 1000, positions);
        const t = makeField();
        t.CarIdxTrackSurface[3] = TrkLoc.AproachingPits;

        expect(runGuarded(t, 2000, positions).events).toEqual([]);
        expect(state.opponentPit.pendingEdges).toEqual([3]);

        return t;
      }

      it("announces a car whose unit threw on its entry tick on the next tick, then forgets it", () => {
        const fault = { on: true };
        const positions = faultyPositions(3, fault);
        const t = missEntry(fault, positions);

        fault.on = false;

        expect(runGuarded(t, 2100, positions).events).toEqual([AHEAD_3]);
        expect(state.opponentPit.pendingEdges).toEqual([]);
        expect(runGuarded(t, 2200, positions).events).toEqual([]);
      });

      it("positive control: without the list the shared baseline has moved on, and the call is lost", () => {
        const fault = { on: true };
        const positions = faultyPositions(3, fault);
        const t = missEntry(fault, positions);

        state.opponentPit.pendingEdges = [];
        fault.on = false;

        expect(runGuarded(t, 2100, positions).events).toEqual([]);
      });

      it("keeps retrying while the unit keeps throwing", () => {
        const fault = { on: true };
        const positions = faultyPositions(3, fault);
        const t = missEntry(fault, positions);

        expect(runGuarded(t, 2100, positions).events).toEqual([]);
        expect(state.opponentPit.pendingEdges).toEqual([3]);

        fault.on = false;

        expect(runGuarded(t, 2200, positions).events).toEqual([AHEAD_3]);
      });

      it("keeps the edge through a NotInWorld blink and judges it once the car is back in the pit lane", () => {
        const fault = { on: true };
        const positions = faultyPositions(3, fault);
        const t = missEntry(fault, positions);
        const blink = makeField();
        blink.CarIdxTrackSurface[3] = TrkLoc.NotInWorld;

        fault.on = false;

        expect(runGuarded(blink, 2100, positions).events).toEqual([]);
        expect(state.opponentPit.pendingEdges).toEqual([3]);
        expect(runGuarded(t, 2200, positions).events).toEqual([AHEAD_3]);
      });

      it("drops the edge once the car is anywhere but the pit lane it arrived in", () => {
        for (const away of [TrkLoc.InPitStall, TrkLoc.OnTrack]) {
          state = createInitialState();
          const fault = { on: true };
          const positions = faultyPositions(3, fault);
          const t = missEntry(fault, positions);
          const moved = makeField();
          moved.CarIdxTrackSurface[3] = away;

          fault.on = false;

          expect(runGuarded(moved, 2100, positions).events).toEqual([]);
          expect(state.opponentPit.pendingEdges).toEqual([]);
          // Back in the lane: from the stall it is the drive out, from the
          // circuit a fresh entry the tracker reads itself.
          const back = runGuarded(t, 2200, positions).events;

          expect(back).toEqual(away === TrkLoc.OnTrack ? [AHEAD_3] : []);
        }
      });

      it("drops the edge after an unreadable surface, as the private baseline lost it", () => {
        const fault = { on: true };
        const positions = faultyPositions(3, fault);
        const t = missEntry(fault, positions);
        const unreadable = makeField();
        unreadable.CarIdxTrackSurface[3] = 42;

        fault.on = false;

        expect(runGuarded(unreadable, 2100, positions).events).toEqual([]);
        expect(runGuarded(t, 2200, positions).events).toEqual([]);
        expect(state.opponentPit.pendingEdges).toEqual([]);
      });

      it("drops the edge on a gated tick, absorbed like any gated entry", () => {
        const fault = { on: true };
        const positions = faultyPositions(3, fault);
        const t = missEntry(fault, positions);

        fault.on = false;

        expect(run(state, t, 2100, { positions, postRace: true })).toEqual([]);
        expect(state.opponentPit.pendingEdges).toEqual([]);
        expect(runGuarded(t, 2200, positions).events).toEqual([]);
      });

      it("keeps the edge through a gated tick the car spends out of the world, as the private baseline did", () => {
        const fault = { on: true };
        const positions = faultyPositions(3, fault);
        const t = missEntry(fault, positions);
        const blink = makeField();
        blink.CarIdxTrackSurface[3] = TrkLoc.NotInWorld;

        fault.on = false;

        expect(run(state, blink, 2100, { positions, player: -1 })).toEqual([]);
        expect(state.opponentPit.pendingEdges).toEqual([3]);
        expect(runGuarded(t, 2200, positions).events).toEqual([AHEAD_3]);
      });

      it("positive control: a gated tick the car spends in the pit lane absorbs the edge", () => {
        const fault = { on: true };
        const positions = faultyPositions(3, fault);
        const t = missEntry(fault, positions);

        fault.on = false;

        expect(run(state, t, 2100, { positions, player: -1 })).toEqual([]);
        expect(state.opponentPit.pendingEdges).toEqual([]);
        expect(runGuarded(t, 2200, positions).events).toEqual([]);
      });

      it("keeps the edge across a tick with no view, since the tracker's baseline did not move", () => {
        const fault = { on: true };
        const positions = faultyPositions(3, fault);
        const t = missEntry(fault, positions);

        fault.on = false;

        expect(run(state, {} as MutableField, 2100, { positions })).toEqual([]);
        expect(state.opponentPit.pendingEdges).toEqual([3]);
        expect(runGuarded(t, 2200, positions).events).toEqual([AHEAD_3]);
      });

      it("retries every edge of a tick on which the step itself threw", () => {
        const fault = { on: true };
        const positions = faultyPositions(3, fault);

        run(state, makeField(), 1000);
        const t = makeField();
        t.CarIdxTrackSurface[3] = TrkLoc.AproachingPits; // its unit throws, out of the step
        t.CarIdxTrackSurface[4] = TrkLoc.AproachingPits; // never reached

        expect(() => run(state, t, 2000, { positions })).toThrow("odd position row");
        expect(state.opponentPit.pendingEdges).toEqual([3, 4]);

        fault.on = false;

        expect(run(state, t, 2100, { positions })).toEqual([
          AHEAD_3,
          { event: "opponentPit.entered", data: { relation: "behind", carIdx: 4, position: 5, isMultiClass: false } },
        ]);
      });

      it("retries the tick's edges when the step throws before its units, in the window's prune", () => {
        run(state, makeField(), 1000);
        const t = makeField();
        t.CarIdxTrackSurface[3] = TrkLoc.AproachingPits;
        const window = state.opponentPit.recentEntries;
        state.opponentPit.recentEntries = Object.assign([0.5], {
          filter: (): number[] => {
            throw new Error("corrupt window");
          },
        });

        expect(() => run(state, t, 2000)).toThrow("corrupt window");
        expect(state.opponentPit.pendingEdges, "settled before the prune").toEqual([3]);

        state.opponentPit.recentEntries = window;

        expect(run(state, t, 2100)).toEqual([AHEAD_3]);
      });
    });
  });
});

describe("resetOpponentPitForReplay (issues #622, #1926)", () => {
  it("keeps the window, the aggregate flag and the cooldowns, and drops the pending-edge list", () => {
    const slice: OpponentPitState = {
      readAt: 3,
      lastAheadAt: [0, 0, 0, 0.9],
      carCooldownUntil: [0, 31],
      recentEntries: [1, 2, 3],
      aggregateAnnounced: true,
      pendingEdges: [3],
    };

    expect(resetOpponentPitForReplay(slice)).toEqual({
      readAt: 3,
      lastAheadAt: [],
      carCooldownUntil: [0, 31],
      recentEntries: [1, 2, 3],
      aggregateAnnounced: true,
      pendingEdges: [],
    });
  });

  it("keeps a glance mid-pit-train from re-announcing anyone the aggregate covered", () => {
    const state = createInitialState();

    run(state, makeField(), 1000);
    const t = makeField();
    t.CarIdxTrackSurface[3] = TrkLoc.AproachingPits;
    run(state, t, 2000);
    t.CarIdxTrackSurface[4] = TrkLoc.AproachingPits;
    run(state, t, 3000);
    t.CarIdxTrackSurface[2] = TrkLoc.AproachingPits;
    expect(run(state, t, 4000)).toEqual([{ event: "opponentPit.entered", data: { relation: "others" } }]);

    // The replay wipe: the episode is kept, the tracker re-seeds.
    const kept = resetOpponentPitForReplay(state.opponentPit);
    const wiped = createInitialState();
    wiped.opponentPit = kept;

    run(wiped, t, 5000); // the re-seed tick
    t.CarIdxTrackSurface[5] = TrkLoc.AproachingPits;

    expect(run(wiped, t, 6000)).toEqual([]);
  });

  describe("a car in front on the road (#1994)", () => {
    /** One car's trace up to `progress` at 1 s, at 0.01 lap a second. */
    const traceTo = (progress: number): { progress: number; time: number }[] =>
      Array.from({ length: 41 }, (_, i) => ({ progress: progress - (40 - i) * 0.0025, time: 1 - (40 - i) * 0.25 }));
    const pits = (state: TranslatorState, aheadPct: number, traced: boolean): PendingEvent[] => {
      const t = makeField();

      t.CarIdxLapDistPct[3] = aheadPct;
      run(state, t, 0);
      t.CarIdxTrackSurface[3] = TrkLoc.AproachingPits;

      const traces = traced ? t.CarIdxLapDistPct.map((pct) => traceTo(10 + pct)) : [];

      return run(state, t, 1000, { road: { traces, trackLengthMeters: 5000 } });
    };

    it("is not called two seconds ahead, and is six seconds ahead or with no trace of it", () => {
      expect(pits(createInitialState(), 0.42, true)).toEqual([]);
      expect(pits(createInitialState(), 0.46, true)).toHaveLength(1);
      expect(pits(createInitialState(), 0.42, false)).toHaveLength(1);
    });
  });
});
