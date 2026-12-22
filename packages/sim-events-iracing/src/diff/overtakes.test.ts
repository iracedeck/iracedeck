/**
 * Unit tests for the overtake diff (issue #574 — extended payload + loss
 * direction).
 *
 * Pins:
 *   - First-tick seeding (both gain and loss baselines silent)
 *   - Gain held for OVERTAKE_HOLD_MS with sufficient gap → fires once with
 *     position / previousPosition / gapBehindMeters / isLeader / class fields
 *   - Gain held but gap < OVERTAKE_MIN_GAP_M → pending retained, no emit
 *   - Loss held for OVERTAKE_HOLD_MS with sufficient gap → `overtake.lost`
 *   - Loss held but gap < OVERTAKE_MIN_GAP_M → pending retained, no emit
 *   - Caution suppresses both directions, baseline rolled silently
 *   - Pit road resets state, no emissions
 *   - Sim-glitch jump > OVERTAKE_MAX_JUMP suppressed both directions
 *   - Non-race session never emits
 *   - Leader detection (`isLeader: true` when position === 1)
 *   - Track-length missing → emission proceeds (gap field omitted)
 *
 * And the canonical order's class projection (issue #1758): multi-class
 * detection and payload from `classPositionFromOrder` over the tick's order
 * (never `PlayerCarClassPosition`), the class neighbour for the gap gate, the
 * race-start seed from the start grid's starters, the detection space, and
 * the class screen on retirements.
 */
import {
  calculateRacePositions,
  classPositionFromOrder,
  Flags,
  SessionState,
  type TelemetryData,
  TrkLoc,
} from "@iracedeck/iracing-sdk";
import { describe, expect, it } from "vitest";

import {
  createInitialState,
  createOvertakesState,
  createStartGridState,
  type StartGridState,
  type TranslatorState,
} from "../state.js";
import {
  diffOvertakes as diffOvertakesOnSlice,
  OVERTAKE_HOLD_MS,
  OVERTAKE_MAX_JUMP,
  type OvertakeTickValues,
} from "./overtakes.js";
import { calculateFrozenRacePositions, updatePositionTracking } from "./race-finish.js";
import { type StartGridView, stepStartGrid } from "./start-grid.js";
import type { PendingEvent } from "./types.js";

const TRACK_LENGTH_M = 1000;
const PLAYER_IDX = 0;

/**
 * The diff the way the translator calls it, from a whole state as these tests
 * hold one: its `overtakes` slice, the canonical order (`frozenPositions`, or
 * the tick's lap-progress order when a test gives none) and the other
 * families' facts as values — the freeze sets from `state`, a live order
 * source and no start-grid view unless a test passes them.
 */
function diffOvertakes(
  state: TranslatorState,
  telemetry: TelemetryData,
  playerCarIdx: number,
  isRaceSession: boolean,
  isMultiClass: boolean | null,
  trackLengthMeters: number | null,
  now: number,
  emit: (event: PendingEvent) => void,
  frozenPositions: readonly number[] | null = null,
  values: Partial<OvertakeTickValues> = {},
): void {
  diffOvertakesOnSlice(
    state.overtakes,
    telemetry,
    playerCarIdx,
    isRaceSession,
    isMultiClass,
    trackLengthMeters,
    now,
    emit,
    frozenPositions ?? calculateRacePositions(telemetry),
    {
      positionFrozen: state.positionFrozen,
      positionJustReleased: state.positionJustReleased,
      paceCarIdx: null,
      orderSource: "live",
      startGrid: null,
      heldForPitStop: false,
      ...values,
    },
  );
}

/**
 * Build a 10-car telemetry tick. Cars are laid out around the track via
 * `CarIdxLapDistPct`; the player sits at `playerPct` and the surrounding
 * field is dropped onto specific percentages so `calculateRacePositions`
 * returns a known order. `playerPosition = N` means exactly `N - 1` cars are
 * placed ahead of the player (higher lap-distance pct) and the rest behind.
 */
function tick(
  opts: {
    playerPct?: number;
    playerPosition?: number;
    /** Pct of the car immediately behind the player (for gain-side gap). */
    carBehindPct?: number;
    /** Pct of the car immediately ahead of the player (for loss-side gap). */
    carAheadPct?: number;
    onPitRoad?: boolean;
    sessionFlags?: number;
    sessionState?: number;
  } = {},
): TelemetryData {
  const playerPct = opts.playerPct ?? 0.5;
  const playerPosition = opts.playerPosition ?? 5;
  const carCount = 10;
  const lapCompleted: number[] = new Array(carCount).fill(5);
  const lapDistPct: number[] = new Array(carCount).fill(-1);

  lapDistPct[PLAYER_IDX] = playerPct;

  // Cars ahead: higher lap-distance pct than player. Default spacing of
  // 0.05 unless the immediately-behind / immediately-ahead pct overrides
  // the closest neighbour.
  const carsAhead = playerPosition - 1;

  for (let i = 0; i < carsAhead; i++) {
    const idx = i + 1;

    if (i === 0 && opts.carAheadPct !== undefined) {
      lapDistPct[idx] = opts.carAheadPct;
    } else {
      lapDistPct[idx] = playerPct + 0.05 * (i + 1);
    }
  }

  const carsBehind = carCount - 1 - carsAhead;

  for (let i = 0; i < carsBehind; i++) {
    const idx = carsAhead + 1 + i;

    if (i === 0 && opts.carBehindPct !== undefined) {
      lapDistPct[idx] = opts.carBehindPct;
    } else {
      lapDistPct[idx] = playerPct - 0.05 * (i + 1);
    }
  }

  // Clamp to valid pct range [0, 1) — calculateRacePositions treats negative
  // as inactive; the fallback (-0.5) for a small field is already negative
  // and signals inactivity.
  for (let i = 0; i < carCount; i++) {
    if (lapDistPct[i]! >= 1) lapDistPct[i] = lapDistPct[i]! - 1;
  }

  const t = {
    OnPitRoad: opts.onPitRoad ?? false,
    SessionFlags: opts.sessionFlags ?? 0,
    CarIdxLapCompleted: lapCompleted,
    CarIdxLapDistPct: lapDistPct,
  } as unknown as TelemetryData;

  // Only set SessionState when explicitly provided so the existing call sites
  // (which never set it) keep `preGreen` defaulting to false (issue #647).
  if (opts.sessionState !== undefined) t.SessionState = opts.sessionState;

  return t;
}

function collect(): { events: PendingEvent[]; emit: (e: PendingEvent) => void } {
  const events: PendingEvent[] = [];

  return { events, emit: (e) => events.push(e) };
}

function overtakeEvents(events: PendingEvent[]): PendingEvent[] {
  return events.filter((e) => e.event === "overtake.completed" || e.event === "overtake.lost");
}

/** The player's class and the other class on track (issue #1758). */
const CLASS_A = 100;
const CLASS_B = 200;
/** Ten cars by carIdx: the player (0) and the even cars in class A, the odd cars in class B. */
const TWO_CLASSES: readonly number[] = [
  CLASS_A,
  CLASS_B,
  CLASS_A,
  CLASS_B,
  CLASS_A,
  CLASS_B,
  CLASS_A,
  CLASS_B,
  CLASS_A,
  CLASS_B,
];

type OrderTickOptions = {
  /** A car's exact lap fraction, by carIdx; keep it between its neighbours in `order`. */
  pct?: Readonly<Record<number, number>>;
  /** `CarIdxClass`; `null` leaves it out. Default {@link TWO_CLASSES}. */
  classes?: readonly number[] | null;
  /** iRacing's own class counter, which the diff must never read. */
  playerClassPosition?: number;
  sessionState?: number;
  /** `SessionFlags`; default `0`. */
  sessionFlags?: number;
  onPitRoad?: boolean;
};

/**
 * A race tick from an explicit running order (issue #1758): `order` lists
 * carIdx from the leader down, the leader at 0.95 of the lap and each car
 * 0.05 lap (50 m on the 1000 m track) behind the one before, all on lap 5,
 * unless `pct` places a car exactly. A car not in `order` is out of the world.
 * The canonical order is then the lap-progress order of the tick, and the
 * class projection is read from it, so a test names the class composition
 * and never a free class number.
 */
function orderTick(order: readonly number[], opts: OrderTickOptions = {}): TelemetryData {
  const classes = opts.classes === undefined ? TWO_CLASSES : opts.classes;
  const carCount = Math.max(Math.max(...order) + 1, classes?.length ?? 0);
  const lapDistPct = new Array<number>(carCount).fill(-1);
  const lapCompleted = new Array<number>(carCount).fill(-1);
  const trackSurface = new Array<number>(carCount).fill(TrkLoc.NotInWorld);

  order.forEach((carIdx, slot) => {
    lapDistPct[carIdx] = opts.pct?.[carIdx] ?? 0.95 - 0.05 * slot;
    lapCompleted[carIdx] = 5;
    trackSurface[carIdx] = TrkLoc.OnTrack;
  });

  const t = {
    OnPitRoad: opts.onPitRoad ?? false,
    SessionFlags: opts.sessionFlags ?? 0,
    CarIdxLapCompleted: lapCompleted,
    CarIdxLapDistPct: lapDistPct,
    CarIdxTrackSurface: trackSurface,
    ...(classes !== null ? { CarIdxClass: [...classes] } : {}),
    ...(opts.playerClassPosition !== undefined ? { PlayerCarClassPosition: opts.playerClassPosition } : {}),
  } as unknown as TelemetryData;

  if (opts.sessionState !== undefined) t.SessionState = opts.sessionState;

  return t;
}

/** The player's class position in a tick's order: the projection `getLivePosition()` speaks. */
function classPositionOf(t: TelemetryData): number {
  return classPositionFromOrder(calculateRacePositions(t), t.CarIdxClass as number[] | undefined, PLAYER_IDX);
}

/**
 * A race seeded silently on `seedOrder`, and `at`, which ticks it on an order
 * (`defaults` merged under each tick's options).
 */
function multiClassRace(
  seedOrder: readonly number[],
  opts: { isMultiClass?: boolean | null; defaults?: OrderTickOptions } = {},
): {
  state: TranslatorState;
  events: PendingEvent[];
  at: (
    order: readonly number[],
    now: number,
    tickOpts?: OrderTickOptions,
    values?: Partial<OvertakeTickValues>,
    isMultiClass?: boolean | null,
  ) => void;
} {
  const state = createInitialState();
  const { events, emit } = collect();
  const defaultMultiClass = opts.isMultiClass === undefined ? true : opts.isMultiClass;
  const at = (
    order: readonly number[],
    now: number,
    tickOpts: OrderTickOptions = {},
    values: Partial<OvertakeTickValues> = {},
    isMultiClass: boolean | null = defaultMultiClass,
  ): void => {
    diffOvertakes(
      state,
      orderTick(order, { ...opts.defaults, ...tickOpts }),
      PLAYER_IDX,
      true,
      isMultiClass,
      TRACK_LENGTH_M,
      now,
      emit,
      null,
      values,
    );
  };

  at(seedOrder, 0);

  return { state, events, at };
}

/**
 * Seed the diff by running the first tick (always silent) and the second
 * tick at the same position so the diff is "warmed up" but no pending state
 * exists. Returns the state for the caller to keep mutating.
 */
function seedAt(playerPosition: number): { state: TranslatorState; baseTime: number } {
  const state = createInitialState();
  const { emit } = collect();
  diffOvertakes(state, tick({ playerPosition }), PLAYER_IDX, true, null, TRACK_LENGTH_M, 0, emit);

  return { state, baseTime: 0 };
}

describe("diffOvertakes — first-tick seeding", () => {
  it("seeds silently for both gain and loss tracking", () => {
    const state = createInitialState();
    const { events, emit } = collect();
    diffOvertakes(state, tick({ playerPosition: 5 }), PLAYER_IDX, true, null, TRACK_LENGTH_M, 0, emit);

    expect(overtakeEvents(events)).toHaveLength(0);
    expect(state.overtakes.initialized).toBe(true);
    expect(state.overtakes.lastPosition).toBe(5);
    expect(state.overtakes.pendingGainPos).toBe(-1);
    expect(state.overtakes.pendingLossPos).toBe(-1);
  });
});

describe("diffOvertakes — gain direction", () => {
  it("emits overtake.completed with full payload after the hold window with sufficient gap", () => {
    const { state } = seedAt(5);
    const { events, emit } = collect();

    // Tick 2: position improves to P4. Pending opens.
    diffOvertakes(state, tick({ playerPosition: 4 }), PLAYER_IDX, true, null, TRACK_LENGTH_M, 100, emit);
    expect(overtakeEvents(events)).toHaveLength(0);
    expect(state.overtakes.pendingGainPos).toBe(4);

    // Tick 3: hold satisfied + 50m gap to car behind (>10m gate).
    // Player at 0.5, car behind at 0.45 → 0.05 * 1000 = 50m.
    diffOvertakes(
      state,
      tick({ playerPosition: 4, carBehindPct: 0.45 }),
      PLAYER_IDX,
      true,
      null,
      TRACK_LENGTH_M,
      100 + OVERTAKE_HOLD_MS,
      emit,
    );

    const fires = overtakeEvents(events);
    expect(fires).toHaveLength(1);
    expect(fires[0]!.event).toBe("overtake.completed");
    expect(fires[0]!.data).toMatchObject({
      carIdx: PLAYER_IDX,
      position: 4,
      previousPosition: 5,
      isLeader: false,
      gapBehindMeters: expect.closeTo(50, 1),
    });
    expect(state.overtakes.pendingGainPos).toBe(-1);
  });

  it("postpones emission when the gap is below the physical-gap gate", () => {
    const { state } = seedAt(5);
    const { events, emit } = collect();

    diffOvertakes(state, tick({ playerPosition: 4 }), PLAYER_IDX, true, null, TRACK_LENGTH_M, 100, emit);
    // Tick at hold time but only 5m gap — too tight.
    diffOvertakes(
      state,
      tick({ playerPosition: 4, carBehindPct: 0.495 }),
      PLAYER_IDX,
      true,
      null,
      TRACK_LENGTH_M,
      100 + OVERTAKE_HOLD_MS,
      emit,
    );
    expect(overtakeEvents(events)).toHaveLength(0);
    expect(state.overtakes.pendingGainPos).toBe(4);

    // Gap opens up next tick → fires.
    diffOvertakes(
      state,
      tick({ playerPosition: 4, carBehindPct: 0.4 }),
      PLAYER_IDX,
      true,
      null,
      TRACK_LENGTH_M,
      100 + OVERTAKE_HOLD_MS + 500,
      emit,
    );
    expect(overtakeEvents(events)).toHaveLength(1);
    expect(overtakeEvents(events)[0]!.data).toMatchObject({
      gapBehindMeters: expect.closeTo(100, 1),
    });
  });

  it("emits without gap field when track length isn't known", () => {
    const { state } = seedAt(5);
    const { events, emit } = collect();

    diffOvertakes(state, tick({ playerPosition: 4 }), PLAYER_IDX, true, null, null, 100, emit);
    diffOvertakes(
      state,
      tick({ playerPosition: 4, carBehindPct: 0.495 }),
      PLAYER_IDX,
      true,
      null,
      null, // track length missing — gap is unknown, gate doesn't suppress
      100 + OVERTAKE_HOLD_MS,
      emit,
    );

    const fires = overtakeEvents(events);
    expect(fires).toHaveLength(1);
    expect(fires[0]!.data).not.toHaveProperty("gapBehindMeters");
  });

  it("sets isLeader: true when the gain takes the player to P1", () => {
    const { state } = seedAt(2);
    const { events, emit } = collect();

    diffOvertakes(state, tick({ playerPosition: 1 }), PLAYER_IDX, true, null, TRACK_LENGTH_M, 100, emit);
    diffOvertakes(
      state,
      tick({ playerPosition: 1, carBehindPct: 0.4 }),
      PLAYER_IDX,
      true,
      null,
      TRACK_LENGTH_M,
      100 + OVERTAKE_HOLD_MS,
      emit,
    );

    const fires = overtakeEvents(events);
    expect(fires).toHaveLength(1);
    expect(fires[0]!.data).toMatchObject({ position: 1, previousPosition: 2, isLeader: true });
  });

  it("ignores sim-glitch jumps larger than OVERTAKE_MAX_JUMP", () => {
    const { state } = seedAt(10);
    const { events, emit } = collect();

    // Jump from P10 → P1 (9 positions) — teleport / tow.
    diffOvertakes(
      state,
      tick({ playerPosition: 10 - OVERTAKE_MAX_JUMP - 1 }),
      PLAYER_IDX,
      true,
      null,
      TRACK_LENGTH_M,
      100,
      emit,
    );
    expect(state.overtakes.pendingGainPos).toBe(-1);

    diffOvertakes(
      state,
      tick({ playerPosition: 10 - OVERTAKE_MAX_JUMP - 1 }),
      PLAYER_IDX,
      true,
      null,
      TRACK_LENGTH_M,
      100 + OVERTAKE_HOLD_MS,
      emit,
    );
    expect(overtakeEvents(events)).toHaveLength(0);
  });

  it("carries class position fields when multi-class", () => {
    // Overall P5, class P3 (cars 2 and 4 ahead) → the player passes car 4, of
    // their class: overall P4, class P2.
    const { events, at } = multiClassRace([2, 1, 3, 4, 0, 5, 7, 6, 9, 8]);
    const after = [2, 1, 3, 0, 4, 5, 7, 6, 9, 8];

    at(after, 100);
    at(after, 100 + OVERTAKE_HOLD_MS);

    const fires = overtakeEvents(events);
    expect(fires).toHaveLength(1);
    expect(fires[0]!.data).toMatchObject({
      position: 4,
      previousPosition: 5,
      classPosition: 2,
      previousClassPosition: 3,
      isMultiClass: true,
    });
  });
});

describe("diffOvertakes — loss direction", () => {
  it("emits overtake.lost with full payload after hold + sufficient gap", () => {
    const { state } = seedAt(4);
    const { events, emit } = collect();

    diffOvertakes(state, tick({ playerPosition: 5 }), PLAYER_IDX, true, null, TRACK_LENGTH_M, 100, emit);
    expect(state.overtakes.pendingLossPos).toBe(5);
    expect(state.overtakes.pendingLossPrevPos).toBe(4);

    // 50 m gap to car ahead.
    diffOvertakes(
      state,
      tick({ playerPosition: 5, carAheadPct: 0.55 }),
      PLAYER_IDX,
      true,
      null,
      TRACK_LENGTH_M,
      100 + OVERTAKE_HOLD_MS,
      emit,
    );

    const fires = overtakeEvents(events);
    expect(fires).toHaveLength(1);
    expect(fires[0]!.event).toBe("overtake.lost");
    expect(fires[0]!.data).toMatchObject({
      carIdx: PLAYER_IDX,
      position: 5,
      previousPosition: 4,
      gapAheadMeters: expect.closeTo(50, 1),
    });
    expect(state.overtakes.pendingLossPos).toBe(-1);
  });

  it("postpones emission when the gap ahead is below the gate", () => {
    const { state } = seedAt(4);
    const { events, emit } = collect();

    diffOvertakes(state, tick({ playerPosition: 5 }), PLAYER_IDX, true, null, TRACK_LENGTH_M, 100, emit);
    // 5 m gap to car ahead — too close.
    diffOvertakes(
      state,
      tick({ playerPosition: 5, carAheadPct: 0.505 }),
      PLAYER_IDX,
      true,
      null,
      TRACK_LENGTH_M,
      100 + OVERTAKE_HOLD_MS,
      emit,
    );
    expect(overtakeEvents(events)).toHaveLength(0);
    expect(state.overtakes.pendingLossPos).toBe(5);

    diffOvertakes(
      state,
      tick({ playerPosition: 5, carAheadPct: 0.6 }),
      PLAYER_IDX,
      true,
      null,
      TRACK_LENGTH_M,
      100 + OVERTAKE_HOLD_MS + 500,
      emit,
    );
    expect(overtakeEvents(events)).toHaveLength(1);
  });

  it("drops pending loss when player wins the position back", () => {
    const { state } = seedAt(4);
    const { events, emit } = collect();

    diffOvertakes(state, tick({ playerPosition: 5 }), PLAYER_IDX, true, null, TRACK_LENGTH_M, 100, emit);
    diffOvertakes(state, tick({ playerPosition: 4 }), PLAYER_IDX, true, null, TRACK_LENGTH_M, 1500, emit);
    expect(state.overtakes.pendingLossPos).toBe(-1);

    diffOvertakes(
      state,
      tick({ playerPosition: 4 }),
      PLAYER_IDX,
      true,
      null,
      TRACK_LENGTH_M,
      100 + OVERTAKE_HOLD_MS + 1000,
      emit,
    );
    expect(overtakeEvents(events)).toHaveLength(0);
  });

  it("ignores sim-glitch loss jumps larger than OVERTAKE_MAX_JUMP", () => {
    const { state } = seedAt(2);
    const { events, emit } = collect();

    diffOvertakes(
      state,
      tick({ playerPosition: 2 + OVERTAKE_MAX_JUMP + 1 }),
      PLAYER_IDX,
      true,
      null,
      TRACK_LENGTH_M,
      100,
      emit,
    );
    expect(state.overtakes.pendingLossPos).toBe(-1);

    diffOvertakes(
      state,
      tick({ playerPosition: 2 + OVERTAKE_MAX_JUMP + 1 }),
      PLAYER_IDX,
      true,
      null,
      TRACK_LENGTH_M,
      100 + OVERTAKE_HOLD_MS,
      emit,
    );
    expect(overtakeEvents(events)).toHaveLength(0);
  });
});

describe("diffOvertakes — suppression rules", () => {
  it("never emits outside race sessions", () => {
    const { state } = seedAt(5);
    const { events, emit } = collect();

    diffOvertakes(state, tick({ playerPosition: 4 }), PLAYER_IDX, false, null, TRACK_LENGTH_M, 100, emit);
    diffOvertakes(
      state,
      tick({ playerPosition: 4, carBehindPct: 0.4 }),
      PLAYER_IDX,
      false,
      null,
      TRACK_LENGTH_M,
      100 + OVERTAKE_HOLD_MS,
      emit,
    );
    expect(overtakeEvents(events)).toHaveLength(0);
    // State should have reset
    expect(state.overtakes.initialized).toBe(false);
  });

  it("resets state on pit road and never emits while in pit", () => {
    const { state } = seedAt(5);
    const { events, emit } = collect();

    diffOvertakes(
      state,
      tick({ playerPosition: 4, onPitRoad: true }),
      PLAYER_IDX,
      true,
      null,
      TRACK_LENGTH_M,
      100,
      emit,
    );
    expect(state.overtakes.initialized).toBe(false);
    expect(overtakeEvents(events)).toHaveLength(0);
  });

  it("suppresses both directions under caution and rolls the baseline silently", () => {
    const { state } = seedAt(5);
    const { events, emit } = collect();

    diffOvertakes(
      state,
      tick({ playerPosition: 4, sessionFlags: Flags.Yellow }),
      PLAYER_IDX,
      true,
      null,
      TRACK_LENGTH_M,
      100,
      emit,
    );
    expect(state.overtakes.lastPosition).toBe(4); // baseline rolled forward
    expect(state.overtakes.pendingGainPos).toBe(-1);
    expect(state.overtakes.pendingLossPos).toBe(-1);

    diffOvertakes(
      state,
      tick({ playerPosition: 4 }),
      PLAYER_IDX,
      true,
      null,
      TRACK_LENGTH_M,
      100 + OVERTAKE_HOLD_MS,
      emit,
    );
    expect(overtakeEvents(events)).toHaveLength(0);
  });
});

describe("diffOvertakes — the pit-entry tick (the endsOn order, #1722)", () => {
  // The two overtake position readouts are ended by `pitLane.entered`, which
  // `diffPitLane` publishes on the tick `OnPitRoad` turns true, and `diffOvertakes`
  // runs after it. So the order holds only because this stage publishes nothing
  // on that tick: it reads the same `OnPitRoad` and returns. Each case completes
  // a pending swap on that tick, beside the same tick off pit road as its control.

  it.each([
    { direction: "a gain", from: 5, to: 4, gap: { carBehindPct: 0.45 }, event: "overtake.completed" },
    { direction: "a loss", from: 4, to: 5, gap: { carAheadPct: 0.55 }, event: "overtake.lost" },
  ] as const)(
    "publishes no overtake on the tick OnPitRoad turns true, even for $direction whose hold completes there",
    ({ from, to, gap, event }) => {
      for (const onPitRoad of [false, true]) {
        const { state } = seedAt(from);
        const { events, emit } = collect();

        diffOvertakes(state, tick({ playerPosition: to }), PLAYER_IDX, true, null, TRACK_LENGTH_M, 100, emit);
        diffOvertakes(
          state,
          tick({ playerPosition: to, ...gap, onPitRoad }),
          PLAYER_IDX,
          true,
          null,
          TRACK_LENGTH_M,
          100 + OVERTAKE_HOLD_MS,
          emit,
        );

        expect(
          overtakeEvents(events).map((e) => e.event),
          onPitRoad ? "on the pit-entry tick" : "the control, off pit road",
        ).toEqual(onPitRoad ? [] : [event]);
      }
    },
  );
});

describe("diffOvertakes — held for the player's pit stop (#1756)", () => {
  // `diffPitStopPosition` returns `heldForPitStop` from the pit-lane entry to
  // the reading ten seconds after the rejoin; the overtake diff then takes the
  // pit-road path, off pit road too (the approach lane, the exit lane and the
  // merge), so the stop's places are `position.pitVisitSettled`'s alone.

  it("publishes nothing while held, even for a hold that completes, and seeds silently on the tick the hold turns false", () => {
    const { state } = seedAt(5);
    const { events, emit } = collect();

    // A gain pending before the hold, completing while held.
    diffOvertakes(state, tick({ playerPosition: 4 }), PLAYER_IDX, true, null, TRACK_LENGTH_M, 100, emit);
    diffOvertakes(
      state,
      tick({ playerPosition: 4, carBehindPct: 0.4 }),
      PLAYER_IDX,
      true,
      null,
      TRACK_LENGTH_M,
      100 + OVERTAKE_HOLD_MS,
      emit,
      null,
      { heldForPitStop: true },
    );

    expect(overtakeEvents(events)).toEqual([]);
    expect(state.overtakes.initialized).toBe(false);

    // The hold lifts at P7: that tick seeds there, and P7 held past the
    // sustainment window is no change.
    diffOvertakes(
      state,
      tick({ playerPosition: 7 }),
      PLAYER_IDX,
      true,
      null,
      TRACK_LENGTH_M,
      200 + OVERTAKE_HOLD_MS,
      emit,
    );
    expect(state.overtakes.initialized).toBe(true);
    expect(state.overtakes.lastPosition).toBe(7);

    diffOvertakes(
      state,
      tick({ playerPosition: 7, carAheadPct: 0.6 }),
      PLAYER_IDX,
      true,
      null,
      TRACK_LENGTH_M,
      300 + 2 * OVERTAKE_HOLD_MS,
      emit,
    );
    expect(overtakeEvents(events)).toEqual([]);
  });

  it("publishes no overtake.lost for a car that passes in the merge", () => {
    const { state } = seedAt(5);
    const { events, emit } = collect();

    // Off pit road, in the exit lane and the merge, held: a car passes and
    // stays ahead well past the sustainment window.
    for (let k = 0; k <= 4; k++) {
      diffOvertakes(
        state,
        tick({ playerPosition: 6, carAheadPct: 0.6 }),
        PLAYER_IDX,
        true,
        null,
        TRACK_LENGTH_M,
        100 + k * OVERTAKE_HOLD_MS,
        emit,
        null,
        { heldForPitStop: true },
      );
    }

    // The hold lifts with the car still ahead.
    for (let k = 5; k <= 7; k++) {
      diffOvertakes(
        state,
        tick({ playerPosition: 6, carAheadPct: 0.6 }),
        PLAYER_IDX,
        true,
        null,
        TRACK_LENGTH_M,
        100 + k * OVERTAKE_HOLD_MS,
        emit,
      );
    }

    expect(overtakeEvents(events)).toEqual([]);
  });

  it("is the control: the same pass unheld publishes overtake.lost", () => {
    const { state } = seedAt(5);
    const { events, emit } = collect();

    for (let k = 0; k <= 2; k++) {
      diffOvertakes(
        state,
        tick({ playerPosition: 6, carAheadPct: 0.6 }),
        PLAYER_IDX,
        true,
        null,
        TRACK_LENGTH_M,
        100 + k * OVERTAKE_HOLD_MS,
        emit,
      );
    }

    expect(overtakeEvents(events).map((e) => e.event)).toEqual(["overtake.lost"]);
  });
});

describe("diffOvertakes — pre-green gate (#647)", () => {
  it("suppresses a would-be gain during the parade lap and rolls the baseline silently", () => {
    const { state } = seedAt(5);
    const { events, emit } = collect();

    // Parade lap: position improves to P4 with a clean 50 m gap behind, held
    // well past the hold window. Without the gate this would emit a "Nice pass"
    // before the green flag.
    diffOvertakes(
      state,
      tick({ playerPosition: 4, sessionState: SessionState.ParadeLaps }),
      PLAYER_IDX,
      true,
      null,
      TRACK_LENGTH_M,
      100,
      emit,
    );
    expect(state.overtakes.lastPosition).toBe(4); // baseline rolled forward silently
    expect(state.overtakes.pendingGainPos).toBe(-1);

    diffOvertakes(
      state,
      tick({ playerPosition: 4, carBehindPct: 0.4, sessionState: SessionState.ParadeLaps }),
      PLAYER_IDX,
      true,
      null,
      TRACK_LENGTH_M,
      100 + OVERTAKE_HOLD_MS,
      emit,
    );
    expect(overtakeEvents(events)).toHaveLength(0);
  });

  it("suppresses a would-be loss during the parade lap and rolls the baseline silently", () => {
    const { state } = seedAt(4);
    const { events, emit } = collect();

    diffOvertakes(
      state,
      tick({ playerPosition: 5, sessionState: SessionState.ParadeLaps }),
      PLAYER_IDX,
      true,
      null,
      TRACK_LENGTH_M,
      100,
      emit,
    );
    expect(state.overtakes.lastPosition).toBe(5); // baseline rolled forward silently
    expect(state.overtakes.pendingLossPos).toBe(-1);

    diffOvertakes(
      state,
      tick({ playerPosition: 5, carAheadPct: 0.55, sessionState: SessionState.ParadeLaps }),
      PLAYER_IDX,
      true,
      null,
      TRACK_LENGTH_M,
      100 + OVERTAKE_HOLD_MS,
      emit,
    );
    expect(overtakeEvents(events)).toHaveLength(0);
  });

  it("seeds from the green-flag order at the transition, then announces a genuine post-green gain", () => {
    const state = createInitialState();
    const { events, emit } = collect();

    // Pre-green ticks: the player is shuffling around the grid. All suppressed,
    // baseline rolled silently to the latest pre-green order.
    diffOvertakes(
      state,
      tick({ playerPosition: 6, sessionState: SessionState.ParadeLaps }),
      PLAYER_IDX,
      true,
      null,
      TRACK_LENGTH_M,
      0,
      emit,
    );
    diffOvertakes(
      state,
      tick({ playerPosition: 5, sessionState: SessionState.ParadeLaps }),
      PLAYER_IDX,
      true,
      null,
      TRACK_LENGTH_M,
      100,
      emit,
    );
    expect(state.overtakes.initialized).toBe(false); // never seeded while pre-green
    expect(overtakeEvents(events)).toHaveLength(0);

    // Green flies: first racing tick reads P5 — this seeds the baseline (no
    // phantom emit from the pre-green shuffle) and stays silent.
    diffOvertakes(
      state,
      tick({ playerPosition: 5, sessionState: SessionState.Racing }),
      PLAYER_IDX,
      true,
      null,
      TRACK_LENGTH_M,
      200,
      emit,
    );
    expect(state.overtakes.initialized).toBe(true);
    expect(state.overtakes.lastPosition).toBe(5);
    expect(overtakeEvents(events)).toHaveLength(0);

    // A NEW sustained gain AFTER green (P5 → P4) is measured from the
    // green-flag order and DOES emit.
    diffOvertakes(
      state,
      tick({ playerPosition: 4, sessionState: SessionState.Racing }),
      PLAYER_IDX,
      true,
      null,
      TRACK_LENGTH_M,
      300,
      emit,
    );
    diffOvertakes(
      state,
      tick({ playerPosition: 4, carBehindPct: 0.4, sessionState: SessionState.Racing }),
      PLAYER_IDX,
      true,
      null,
      TRACK_LENGTH_M,
      300 + OVERTAKE_HOLD_MS,
      emit,
    );
    const fires = overtakeEvents(events);
    expect(fires).toHaveLength(1);
    expect(fires[0]!.event).toBe("overtake.completed");
    expect(fires[0]!.data).toMatchObject({ position: 4, previousPosition: 5 });
  });

  it("leaves behaviour unchanged when SessionState is omitted (back-compat default)", () => {
    const { state } = seedAt(5);
    const { events, emit } = collect();

    // No sessionState → preGreen is false → a sustained gain still emits.
    diffOvertakes(state, tick({ playerPosition: 4 }), PLAYER_IDX, true, null, TRACK_LENGTH_M, 100, emit);
    diffOvertakes(
      state,
      tick({ playerPosition: 4, carBehindPct: 0.4 }),
      PLAYER_IDX,
      true,
      null,
      TRACK_LENGTH_M,
      100 + OVERTAKE_HOLD_MS,
      emit,
    );

    const fires = overtakeEvents(events);
    expect(fires).toHaveLength(1);
    expect(fires[0]!.event).toBe("overtake.completed");
  });
});

describe("diffOvertakes — multi-class detection (#588, #1758)", () => {
  it("stays silent while other-class cars pass, pit and lap the player", () => {
    // Overall P4, class P2 throughout: car 2 is the one class-A car ahead.
    const { state, events, at } = multiClassRace([2, 1, 3, 0, 5, 4, 7, 6, 9, 8]);
    const orders = [
      [2, 1, 3, 5, 0, 4, 7, 6, 9, 8], // car 5 (class B) passes: overall P5
      [2, 1, 5, 0, 4, 3, 7, 6, 9, 8], // car 3 (class B) pits and drops back: P4
      [2, 1, 5, 7, 0, 4, 3, 6, 9, 8], // car 7 (class B) laps the player: P5
    ];
    let t = 100;

    for (const order of orders) {
      expect(classPositionOf(orderTick(order))).toBe(2);
      at(order, t);
      at(order, t + OVERTAKE_HOLD_MS);
      t += 2 * OVERTAKE_HOLD_MS;
    }

    expect(overtakeEvents(events)).toHaveLength(0);
    expect(state.overtakes.pendingGainPos).toBe(-1);
    expect(state.overtakes.pendingLossPos).toBe(-1);
  });

  it("publishes a class gain with overall unchanged, its class position the order's projection", () => {
    // Overall P5, class P3 (cars 2 and 4 ahead) → car 4 (class A) falls behind
    // while car 5 (class B) comes by: overall P5, class P2.
    const { events, at } = multiClassRace([2, 1, 3, 4, 0, 5, 7, 6, 9, 8]);
    const after = [2, 1, 3, 5, 0, 4, 7, 6, 9, 8];

    at(after, 100);
    at(after, 100 + OVERTAKE_HOLD_MS);

    const fires = overtakeEvents(events);
    expect(fires).toHaveLength(1);
    expect(fires[0]!.event).toBe("overtake.completed");
    expect(fires[0]!.data).toMatchObject({
      position: 5,
      previousPosition: 5,
      classPosition: 2,
      previousClassPosition: 3,
      isLeader: false,
      isMultiClass: true,
      // The class neighbour behind, car 4, one slot back: the gate runs in multi-class.
      gapBehindMeters: expect.closeTo(50, 1),
    });
    expect((fires[0]!.data as { classPosition: number }).classPosition).toBe(classPositionOf(orderTick(after)));
  });

  it("publishes a class loss with overall unchanged", () => {
    // Overall P5, class P2 → car 4 (class A) comes by while car 5 (class B)
    // drops back: overall P5, class P3.
    const { events, at } = multiClassRace([2, 1, 3, 5, 0, 4, 7, 6, 9, 8]);
    const after = [2, 1, 3, 4, 0, 5, 7, 6, 9, 8];

    at(after, 100);
    at(after, 100 + OVERTAKE_HOLD_MS);

    const fires = overtakeEvents(events);
    expect(fires).toHaveLength(1);
    expect(fires[0]!.event).toBe("overtake.lost");
    expect(fires[0]!.data).toMatchObject({
      position: 5,
      previousPosition: 5,
      classPosition: 3,
      previousClassPosition: 2,
      isMultiClass: true,
      gapAheadMeters: expect.closeTo(50, 1),
    });
    expect((fires[0]!.data as { classPosition: number }).classPosition).toBe(classPositionOf(orderTick(after)));
  });

  it("keeps isLeader on OVERALL position — class P1 while overall P5 is not the race leader", () => {
    // Overall P5, class P2 → car 2 drops back: only class-B cars ahead, class P1.
    const { events, at } = multiClassRace([1, 3, 2, 5, 0, 4, 7, 6, 9, 8]);
    const after = [1, 3, 5, 7, 0, 2, 4, 6, 9, 8];

    at(after, 100);
    at(after, 100 + OVERTAKE_HOLD_MS);

    const fires = overtakeEvents(events);
    expect(fires).toHaveLength(1);
    expect(fires[0]!.data).toMatchObject({ position: 5, classPosition: 1, isLeader: false });
  });
});

describe("diffOvertakes — no line lag in multi-class (#1758)", () => {
  /** Overall P4, class P3 (cars 2 and 4 ahead), and after passing car 4: P3, class P2. */
  const BEFORE = [2, 1, 4, 0, 3, 5, 7, 6, 9, 8];
  const AFTER = [2, 1, 0, 4, 3, 5, 7, 6, 9, 8];

  it("publishes a same-class pass on the hold while PlayerCarClassPosition stays stale", () => {
    const { events, at } = multiClassRace(BEFORE, { defaults: { playerClassPosition: 3 } });

    at(AFTER, 100);
    at(AFTER, 100 + OVERTAKE_HOLD_MS - 1);
    expect(overtakeEvents(events)).toHaveLength(0);

    at(AFTER, 100 + OVERTAKE_HOLD_MS);

    const fires = overtakeEvents(events);
    expect(fires).toHaveLength(1);
    expect(fires[0]!.data).toMatchObject({
      classPosition: 2,
      previousClassPosition: 3,
      sustained: OVERTAKE_HOLD_MS,
    });
  });

  it("publishes nothing when PlayerCarClassPosition jumps with the order unchanged", () => {
    const { events, at } = multiClassRace(BEFORE, { defaults: { playerClassPosition: 3 } });
    let t = 100;

    for (const counter of [1, 5, 2, 6]) {
      at(BEFORE, t, { playerClassPosition: counter });
      at(BEFORE, t + OVERTAKE_HOLD_MS, { playerClassPosition: counter });
      t += 2 * OVERTAKE_HOLD_MS;
    }

    expect(overtakeEvents(events)).toHaveLength(0);
  });

  it("publishes each of four class gains in one lap", () => {
    // Every car on the same lap; the player passes the four class-A cars ahead
    // one at a time: class P5 → P1.
    const orders = [
      [1, 3, 5, 7, 2, 4, 6, 8, 0, 9],
      [1, 3, 5, 7, 2, 4, 6, 0, 8, 9],
      [1, 3, 5, 7, 2, 4, 0, 6, 8, 9],
      [1, 3, 5, 7, 2, 0, 4, 6, 8, 9],
      [1, 3, 5, 7, 0, 2, 4, 6, 8, 9],
    ];
    const { events, at } = multiClassRace(orders[0]!);
    let t = 100;

    for (const order of orders.slice(1)) {
      at(order, t);
      at(order, t + OVERTAKE_HOLD_MS);
      t += OVERTAKE_HOLD_MS + 100;
    }

    const fires = overtakeEvents(events);
    expect(fires.map((e) => e.event)).toEqual(new Array(4).fill("overtake.completed"));
    expect(fires.map((e) => (e.data as { classPosition: number }).classPosition)).toEqual([4, 3, 2, 1]);
    expect(fires.map((e) => (e.data as { previousClassPosition: number }).previousClassPosition)).toEqual([
      5,
      4,
      3,
      2,
    ]);
  });
});

describe("diffOvertakes — the gap gate in multi-class (#1758)", () => {
  /** Overall P4, class P3 (cars 2 and 4 ahead), and after passing car 4: P3 at 0.85, class P2. */
  const BEFORE = [2, 1, 4, 0, 3, 5, 7, 6, 9, 8];
  const AFTER = [2, 1, 0, 4, 3, 5, 7, 6, 9, 8];

  it("holds a class gain while the class neighbour behind is within 10 m, then publishes once it opens", () => {
    const { state, events, at } = multiClassRace(BEFORE);

    at(AFTER, 100, { pct: { 4: 0.845 } });
    at(AFTER, 100 + OVERTAKE_HOLD_MS, { pct: { 4: 0.845 } });
    expect(overtakeEvents(events)).toHaveLength(0);
    expect(state.overtakes.pendingGainPos).toBe(2);

    at(AFTER, 100 + OVERTAKE_HOLD_MS + 500);

    const fires = overtakeEvents(events);
    expect(fires).toHaveLength(1);
    expect(fires[0]!.data).toMatchObject({ classPosition: 2, gapBehindMeters: expect.closeTo(50, 1) });
    expect(state.overtakes.lastConfirmedCarIdx).toBe(4);
  });

  it("is not held by a car of another class within 10 m", () => {
    // Car 3 (class B) sits 5 m behind; the class neighbour, car 4, is 100 m back.
    const passed = [2, 1, 0, 3, 4, 5, 7, 6, 9, 8];
    const { events, at } = multiClassRace(BEFORE);

    at(passed, 100, { pct: { 3: 0.845 } });
    at(passed, 100 + OVERTAKE_HOLD_MS, { pct: { 3: 0.845 } });

    const fires = overtakeEvents(events);
    expect(fires).toHaveLength(1);
    expect(fires[0]!.data).toMatchObject({ classPosition: 2, gapBehindMeters: expect.closeTo(100, 1) });
  });

  it("never takes the pace car for the neighbour", () => {
    // Car 10 is the pace car, given the player's class id so that only its
    // index can leave it out: it sits 5 m behind the player, and the class
    // neighbour, car 4, 100 m back. Without the index it holds the gain.
    const classes = [...TWO_CLASSES, CLASS_A];
    const passed = [2, 1, 0, 10, 4, 3, 5, 7, 6, 9, 8];

    for (const [paceCarIdx, publishes] of [
      [10, true],
      [null, false],
    ] as const) {
      const { events, at } = multiClassRace([2, 1, 4, 0, 10, 3, 5, 7, 6, 9, 8], { defaults: { classes } });

      at(passed, 100, { pct: { 10: 0.845 } }, { paceCarIdx });
      at(passed, 100 + OVERTAKE_HOLD_MS, { pct: { 10: 0.845 } }, { paceCarIdx });

      const fires = overtakeEvents(events);
      expect(fires, `paceCarIdx ${String(paceCarIdx)}`).toHaveLength(publishes ? 1 : 0);

      if (publishes) expect(fires[0]!.data).toMatchObject({ gapBehindMeters: expect.closeTo(100, 1) });
    }
  });

  it("holds a class loss while the class neighbour ahead is within 10 m", () => {
    // From P3 (class P2), car 4 comes back by and sits 5 m ahead: P4, class P3.
    const { state, events, at } = multiClassRace(AFTER);

    at(BEFORE, 100, { pct: { 4: 0.805 } });
    at(BEFORE, 100 + OVERTAKE_HOLD_MS, { pct: { 4: 0.805 } });
    expect(overtakeEvents(events)).toHaveLength(0);
    expect(state.overtakes.pendingLossPos).toBe(3);

    at(BEFORE, 100 + OVERTAKE_HOLD_MS + 500);

    const fires = overtakeEvents(events);
    expect(fires).toHaveLength(1);
    expect(fires[0]!.event).toBe("overtake.lost");
    expect(fires[0]!.data).toMatchObject({ classPosition: 3, gapAheadMeters: expect.closeTo(50, 1) });
  });
});

describe("diffOvertakes — the detection space (#1758)", () => {
  /** Overall P4, class P3, and after passing car 4: P3, class P2. */
  const BEFORE = [2, 1, 4, 0, 3, 5, 7, 6, 9, 8];
  const AFTER = [2, 1, 0, 4, 3, 5, 7, 6, 9, 8];

  it("skips a multi-class tick whose CarIdxClass cannot place the player, keeping a pending change", () => {
    const { state, events, at } = multiClassRace(BEFORE);

    at(AFTER, 100);
    expect(state.overtakes.pendingGainPos).toBe(2);

    const held = { ...state.overtakes };
    const noPlayerClass = TWO_CLASSES.map((c, i) => (i === PLAYER_IDX ? undefined : c)) as unknown as number[];
    // The sim's no-class sentinel, which no other car shares: projected on it
    // the player would read class P1 with no pass made.
    const sentinelClass = TWO_CLASSES.map((c, i) => (i === PLAYER_IDX ? -1 : c));

    // The hold elapses on ticks the class projection cannot place the player —
    // without CarIdxClass, without the player's entry, with the player's class
    // reading -1, the overall order moving meanwhile: nothing publishes and
    // nothing moves.
    at([2, 0, 1, 4, 3, 5, 7, 6, 9, 8], 100 + OVERTAKE_HOLD_MS, { classes: null });
    at([2, 0, 1, 4, 3, 5, 7, 6, 9, 8], 100 + OVERTAKE_HOLD_MS + 10, { classes: noPlayerClass });
    at(AFTER, 100 + OVERTAKE_HOLD_MS + 15, { classes: sentinelClass });
    expect(overtakeEvents(events)).toHaveLength(0);
    expect(state.overtakes).toEqual(held);

    // Classes back: the gain still pending confirms.
    at(AFTER, 100 + OVERTAKE_HOLD_MS + 20);

    const fires = overtakeEvents(events);
    expect(fires).toHaveLength(1);
    expect(fires[0]!.data).toMatchObject({
      position: 3,
      previousPosition: 4,
      classPosition: 2,
      previousClassPosition: 3,
    });
  });

  it("stands a pending change down on a caution tick whose CarIdxClass cannot place the player", () => {
    const { state, events, at } = multiClassRace(BEFORE);

    at(AFTER, 100);
    expect(state.overtakes.pendingGainPos).toBe(2);

    // A caution comes out with the class data unreadable: the state resets,
    // so the pending gain is dropped and the player is seeded live once placed.
    at(AFTER, 200, { classes: null, sessionFlags: Flags.Caution });
    expect(state.overtakes).toMatchObject({ initialized: false, pendingGainPos: -1 });

    // Green, classes back, long past the old hold: nothing publishes.
    at(AFTER, 100 + 2 * OVERTAKE_HOLD_MS);
    at(AFTER, 100 + 3 * OVERTAKE_HOLD_MS);
    expect(overtakeEvents(events)).toHaveLength(0);
  });

  it("re-seeds live after a caution whose CarIdxClass could not place the player, so its shuffle is silent", () => {
    // Class P3 before the caution; under it, with the class data unreadable,
    // the field shuffles the player to class P2. A baseline kept from before
    // the caution would call that a pass at the green.
    const { state, events, at } = multiClassRace(BEFORE);

    at(AFTER, 100, { classes: null, sessionFlags: Flags.Caution });
    at(AFTER, 200, { classes: null, sessionFlags: Flags.CautionWaving });

    at(AFTER, 300);
    expect(state.overtakes).toMatchObject({ initialized: true, lastClassPosition: 2, lastCalledPosition: 2 });

    at(AFTER, 400);
    at(AFTER, 400 + OVERTAKE_HOLD_MS);
    expect(overtakeEvents(events)).toHaveLength(0);
  });

  it("re-seeds silently when isMultiClass turns from null to true mid-race, dropping a pending change", () => {
    const { state, events, at } = multiClassRace(BEFORE, { isMultiClass: null });

    expect(state.overtakes.classSpace).toBe(false);

    // An overall gain opens while the race still reads as single-class.
    at(AFTER, 100);
    expect(state.overtakes.pendingGainPos).toBe(3);

    // Session info parses: multi-class. A tick in the other space re-seeds live.
    at(AFTER, 200, {}, {}, true);
    expect(state.overtakes).toMatchObject({
      initialized: true,
      classSpace: true,
      pendingGainPos: -1,
      lastPosition: 3,
      lastClassPosition: 2,
      lastCalledPosition: 2,
    });

    at(AFTER, 100 + OVERTAKE_HOLD_MS, {}, {}, true);
    at(AFTER, 200 + OVERTAKE_HOLD_MS, {}, {}, true);
    expect(overtakeEvents(events)).toHaveLength(0);
  });
});
describe("diffOvertakes — round-trip suppression (#597)", () => {
  it("suppresses a loss that merely reverses an unannounced gain (P5 → P4 → P5)", () => {
    const { state } = seedAt(5); // lastCalledPosition seeds to P5
    const { events, emit } = collect();

    // Brief, unsustained dip to P4 — opens a pending gain but never confirms.
    diffOvertakes(state, tick({ playerPosition: 4 }), PLAYER_IDX, true, null, null, 100, emit);
    // Back to P5 within the hold window — gain given back, opens a pending loss.
    diffOvertakes(state, tick({ playerPosition: 5 }), PLAYER_IDX, true, null, null, 300, emit);
    // Hold elapses at P5 — would emit "lost P5 (prev 4)", but P5 is the last
    // announced position, so the round-trip stays silent.
    diffOvertakes(state, tick({ playerPosition: 5 }), PLAYER_IDX, true, null, null, 300 + OVERTAKE_HOLD_MS, emit);

    expect(overtakeEvents(events)).toHaveLength(0);
  });

  it("suppresses a gain that merely reverses an unannounced loss (P5 → P6 → P5)", () => {
    const { state } = seedAt(5);
    const { events, emit } = collect();

    diffOvertakes(state, tick({ playerPosition: 6 }), PLAYER_IDX, true, null, null, 100, emit);
    diffOvertakes(state, tick({ playerPosition: 5 }), PLAYER_IDX, true, null, null, 300, emit);
    diffOvertakes(state, tick({ playerPosition: 5 }), PLAYER_IDX, true, null, null, 300 + OVERTAKE_HOLD_MS, emit);

    expect(overtakeEvents(events)).toHaveLength(0);
  });

  it("still fires a sustained announced gain and a later real loss back to the start", () => {
    const { state } = seedAt(5);
    const { events, emit } = collect();

    // Gain to P4, sustained → announced (lastCalledPosition becomes 4).
    diffOvertakes(state, tick({ playerPosition: 4 }), PLAYER_IDX, true, null, null, 100, emit);
    diffOvertakes(state, tick({ playerPosition: 4 }), PLAYER_IDX, true, null, null, 100 + OVERTAKE_HOLD_MS, emit);
    let fires = overtakeEvents(events);
    expect(fires).toHaveLength(1);
    expect(fires[0]!.event).toBe("overtake.completed");
    expect(fires[0]!.data).toMatchObject({ position: 4, previousPosition: 5 });

    // Real loss back to P5 — different from the last announced P4, so it fires.
    diffOvertakes(state, tick({ playerPosition: 5 }), PLAYER_IDX, true, null, null, 100 + OVERTAKE_HOLD_MS + 100, emit);
    diffOvertakes(
      state,
      tick({ playerPosition: 5 }),
      PLAYER_IDX,
      true,
      null,
      null,
      100 + 2 * OVERTAKE_HOLD_MS + 100,
      emit,
    );
    fires = overtakeEvents(events);
    expect(fires).toHaveLength(2);
    expect(fires[1]!.event).toBe("overtake.lost");
    expect(fires[1]!.data).toMatchObject({ position: 5, previousPosition: 4 });
  });

  it("suppresses a multi-class round-trip on CLASS position (class P3 → P2 → P3)", () => {
    // Overall P5 throughout; only the class position flickers: car 4 (class A)
    // and car 5 (class B) swap round the player and back.
    const classP3 = [2, 1, 3, 4, 0, 5, 7, 6, 9, 8];
    const classP2 = [2, 1, 3, 5, 0, 4, 7, 6, 9, 8];
    const { events, at } = multiClassRace(classP3);

    at(classP2, 100);
    at(classP3, 300);
    at(classP3, 300 + OVERTAKE_HOLD_MS);
    at(classP3, 300 + 2 * OVERTAKE_HOLD_MS);

    expect(overtakeEvents(events)).toHaveLength(0);
  });
});

describe("diffOvertakes — the race-start seed from the start grid (#599, #1758)", () => {
  type GridRaceOptions = {
    classes?: readonly number[] | null;
    isMultiClass?: boolean | null;
    /** Cars out of the world on the grid: no-shows. */
    absent?: readonly number[];
    /** Cars in their pit stall on the grid: pit-lane starters. */
    inPits?: readonly number[];
    /** The player on pit road through the pre-green ticks: a pit-lane start. */
    playerOnPitRoad?: boolean;
    /** The pre-green ticks' order source; default the grid. */
    source?: "grid" | "live";
  };

  /**
   * A race from its grid: `grid` lists carIdx from pole down. A pre-green tick
   * hands the diff the grid as the canonical order with its source, and the
   * real start-grid step records its starters; a racing tick hands it the
   * lap-progress order of `order` and the step's view, as the translator
   * does. With `source: "live"` the pre-green ticks still hand the grid as the
   * order, so only the source keeps the seed from arming.
   */
  function gridRace(grid: readonly number[], opts: GridRaceOptions = {}) {
    const state = createInitialState();
    const startGrid: StartGridState = createStartGridState();
    const { events, emit } = collect();
    const isMultiClass = opts.isMultiClass ?? null;
    const classes = opts.classes === undefined ? TWO_CLASSES : opts.classes;
    const gridOrder = new Array<number>(Math.max(...grid) + 1).fill(0);

    grid.forEach((carIdx, slot) => {
      gridOrder[carIdx] = slot + 1;
    });
    Object.freeze(gridOrder);

    const preGreen = (now: number, source: "grid" | "live" = opts.source ?? "grid"): void => {
      const n = gridOrder.length;
      const t = {
        OnPitRoad: opts.playerOnPitRoad ?? false,
        SessionFlags: 0,
        SessionState: SessionState.GetInCar,
        CarIdxLapCompleted: new Array<number>(n).fill(-1),
        CarIdxLapDistPct: Array.from({ length: n }, (_, i) => (opts.absent?.includes(i) ? -1 : 0.9)),
        CarIdxTrackSurface: Array.from({ length: n }, (_, i) =>
          opts.absent?.includes(i) ? TrkLoc.NotInWorld : opts.inPits?.includes(i) ? TrkLoc.InPitStall : TrkLoc.OnTrack,
        ),
        ...(classes !== null ? { CarIdxClass: [...classes] } : {}),
      } as unknown as TelemetryData;
      const view = stepStartGrid(startGrid, t, gridOrder, source, null);

      diffOvertakes(state, t, PLAYER_IDX, true, isMultiClass, TRACK_LENGTH_M, now, emit, gridOrder, {
        orderSource: source,
        startGrid: view,
      });
    };

    const racing = (
      order: readonly number[],
      now: number,
      tickOpts: OrderTickOptions = {},
      extra: Partial<OvertakeTickValues> = {},
    ): void => {
      const t = orderTick(order, { classes, sessionState: SessionState.Racing, ...tickOpts });
      const positions = calculateRacePositions(t);
      const view = stepStartGrid(startGrid, t, positions, "live", null);

      diffOvertakes(state, t, PLAYER_IDX, true, isMultiClass, TRACK_LENGTH_M, now, emit, positions, {
        orderSource: "live",
        startGrid: view,
        ...extra,
      });
    };

    /** The start-grid view as the step would hand it on this tick. */
    const view = (): StartGridView | null => stepStartGrid(startGrid, {} as TelemetryData, [], "live", null);

    return { state, events, preGreen, racing, view };
  }

  /** The player fifth on the grid behind cars 1–4: overall slot 5, class slot 3 (cars 2 and 4 are class A). */
  const GRID = [1, 2, 3, 4, 0, 5, 6, 7, 8, 9];

  it("anchors the overall baseline to the starting slot in single-class", () => {
    const { state, events, preGreen, racing } = gridRace(GRID);

    preGreen(0);
    preGreen(100);
    expect(state.overtakes.gridSeedArmed).toBe(true);

    // First racing tick: already P4 off the line. The seed anchors to the slot.
    const off = [1, 2, 3, 0, 4, 5, 6, 7, 8, 9];

    racing(off, 200);
    expect(state.overtakes).toMatchObject({
      initialized: true,
      gridSeedArmed: false,
      classSpace: false,
      lastPosition: 5,
      lastCalledPosition: 5,
    });
    expect(overtakeEvents(events)).toHaveLength(0);

    // Holding P4 is a real gain off the grid.
    racing(off, 300);
    racing(off, 300 + OVERTAKE_HOLD_MS);

    const fires = overtakeEvents(events);
    expect(fires).toHaveLength(1);
    expect(fires[0]!.data).toMatchObject({ position: 4, previousPosition: 5 });
  });

  it.each([
    { space: "single-class", isMultiClass: null },
    { space: "class space", isMultiClass: true },
  ] as const)("suppresses an early round-trip back to the starting slot (#597), in $space", ({ isMultiClass }) => {
    // Off the line ahead of car 4 (class A) for a moment, then back behind
    // it at the slot the seed anchored to: the loss back to the slot is a
    // round-trip, since the slot is the called position. Seeded live (P4),
    // the same drop would be spoken.
    const { state, events, preGreen, racing } = gridRace(GRID, { isMultiClass });
    const ahead = [1, 2, 3, 0, 4, 5, 6, 7, 8, 9];

    preGreen(0);
    racing(ahead, 100);
    racing(ahead, 200);
    racing(GRID, 300);
    expect(state.overtakes.pendingLossPos).toBeGreaterThan(0);

    racing(GRID, 300 + OVERTAKE_HOLD_MS);
    racing(GRID, 300 + 2 * OVERTAKE_HOLD_MS);

    expect(overtakeEvents(events)).toHaveLength(0);
  });

  it("anchors the class baseline to the class starting slot in multi-class", () => {
    const { state, events, preGreen, racing } = gridRace(GRID, { isMultiClass: true });

    preGreen(0);

    // First racing tick: P4 and class P2 off the line (car 4 passed).
    const off = [1, 2, 3, 0, 4, 5, 6, 7, 8, 9];

    racing(off, 200);
    expect(state.overtakes).toMatchObject({
      classSpace: true,
      lastPosition: 5,
      lastClassPosition: 3,
      lastCalledPosition: 3,
    });

    racing(off, 300);
    racing(off, 300 + OVERTAKE_HOLD_MS);

    const fires = overtakeEvents(events);
    expect(fires).toHaveLength(1);
    expect(fires[0]!.data).toMatchObject({
      position: 4,
      previousPosition: 5,
      classPosition: 2,
      previousClassPosition: 3,
      isMultiClass: true,
    });
  });

  it.each([
    { space: "single-class", isMultiClass: null, slot: { lastPosition: 4, lastCalledPosition: 4 } },
    { space: "class space", isMultiClass: true, slot: { lastClassPosition: 2, lastCalledPosition: 2 } },
  ] as const)("publishes nothing for a no-show ahead on the grid, in $space", ({ isMultiClass, slot }) => {
    // Car 2 (class A) qualified ahead but is out of the world on the grid
    // and never starts: the player's first ranked position after the green is
    // one better than the qualifying slot.
    const { state, events, preGreen, racing } = gridRace(GRID, { isMultiClass, absent: [2] });
    const started = [1, 3, 4, 0, 5, 6, 7, 8, 9];

    preGreen(0);
    racing(started, 200);
    expect(state.overtakes).toMatchObject(slot);

    racing(started, 300);
    racing(started, 300 + OVERTAKE_HOLD_MS);
    expect(overtakeEvents(events)).toHaveLength(0);
  });

  it.each([
    { space: "single-class", isMultiClass: null },
    { space: "class space", isMultiClass: true },
  ] as const)("publishes nothing for a pit-lane starter ahead on the grid, in $space", ({ isMultiClass }) => {
    // Car 2 (class A) qualified ahead but sits in its pit stall on the grid:
    // in the world, not on the circuit. It joins from the pit lane at the back.
    const { events, preGreen, racing } = gridRace(GRID, { isMultiClass, inPits: [2] });
    const started = [1, 3, 4, 0, 5, 6, 7, 8, 9, 2];

    preGreen(0);
    racing(started, 200);
    racing(started, 300);
    racing(started, 300 + OVERTAKE_HOLD_MS);
    expect(overtakeEvents(events)).toHaveLength(0);
  });

  it.each([
    { space: "single-class", isMultiClass: null },
    { space: "class space", isMultiClass: true },
  ] as const)("still publishes the pass of a starter that stalls on the grid, in $space", ({ isMultiClass }) => {
    const { events, preGreen, racing } = gridRace(GRID, { isMultiClass });

    preGreen(0);
    // The green: car 2 stalls and is still ahead on the first tick.
    racing([1, 3, 4, 2, 0, 5, 6, 7, 8, 9], 200);
    expect(overtakeEvents(events)).toHaveLength(0);

    // The player drives past it.
    const passed = [1, 3, 4, 0, 2, 5, 6, 7, 8, 9];

    racing(passed, 300);
    racing(passed, 300 + OVERTAKE_HOLD_MS);

    const fires = overtakeEvents(events);
    expect(fires).toHaveLength(1);
    expect(fires[0]!.data).toMatchObject({ position: 4, previousPosition: 5 });
  });

  it("arms nothing on a pre-green tick whose order is not the grid, and seeds live", () => {
    // The pre-green ticks are ranked like the grid, but their source is the
    // live order (the grid did not resolve): only the source keeps the latch off.
    const { state, events, preGreen, racing } = gridRace(GRID, { source: "live" });
    const off = [1, 2, 3, 0, 4, 5, 6, 7, 8, 9];

    preGreen(0);
    preGreen(100);
    expect(state.overtakes.gridSeedArmed).toBe(false);

    racing(off, 200);
    expect(state.overtakes).toMatchObject({ lastPosition: 4, lastCalledPosition: 4 });

    racing(off, 300);
    racing(off, 300 + OVERTAKE_HOLD_MS);
    expect(overtakeEvents(events)).toHaveLength(0);
  });

  it.each(["leaving pit road", "a replay-wipe re-seed", "a mid-race connect"] as const)(
    "seeds live after %s, two places from the grid slot, and publishes nothing",
    (scenario) => {
      const { state, events, preGreen, racing, view } = gridRace(GRID);
      const p7 = [1, 2, 3, 4, 5, 6, 0, 7, 8, 9];

      if (scenario !== "a mid-race connect") {
        preGreen(0);
        racing(GRID, 100);
        racing(GRID, 200);
        expect(state.overtakes.lastPosition).toBe(5);
      }

      if (scenario === "leaving pit road") {
        racing(GRID, 300, { onPitRoad: true });
        expect(state.overtakes.initialized).toBe(false);
      } else if (scenario === "a replay-wipe re-seed") {
        // The wipe recreates the slice; the start-grid view is kept here on
        // purpose, so the seed is shown to read the latch, not the view's absence.
        Object.assign(state.overtakes, createOvertakesState());
        expect(view()).not.toBeNull();
      }

      racing(p7, 1000);
      expect(state.overtakes).toMatchObject({ initialized: true, lastPosition: 7, lastCalledPosition: 7 });

      racing(p7, 1100);
      racing(p7, 1100 + OVERTAKE_HOLD_MS);
      expect(overtakeEvents(events)).toHaveLength(0);
    },
  );

  it("disarms on a caution after the green and seeds live at the green-flag tick, publishing nothing", () => {
    // The race goes Racing under caution; two cars ahead pit during the
    // caution laps and the player is P3, two better than the slot, when the
    // green flies. Seeded from the slot, that would be a phantom gain.
    const { state, events, preGreen, racing } = gridRace(GRID);
    const p3 = [1, 2, 0, 3, 4, 5, 6, 7, 8, 9];

    preGreen(0);
    expect(state.overtakes.gridSeedArmed).toBe(true);

    racing(GRID, 100, { sessionFlags: Flags.Caution });
    expect(state.overtakes).toMatchObject({ gridSeedArmed: false, initialized: false });
    racing(p3, 200, { sessionFlags: Flags.CautionWaving });

    racing(p3, 300);
    expect(state.overtakes).toMatchObject({ initialized: true, lastPosition: 3, lastCalledPosition: 3 });

    racing(p3, 400);
    racing(p3, 400 + OVERTAKE_HOLD_MS);
    expect(overtakeEvents(events)).toHaveLength(0);
  });

  it("disarms on a caution after the green whose CarIdxClass cannot place the player, in class space", () => {
    const { state, events, preGreen, racing } = gridRace(GRID, { isMultiClass: true });
    const p3 = [1, 2, 0, 3, 4, 5, 6, 7, 8, 9];

    preGreen(0);
    expect(state.overtakes.gridSeedArmed).toBe(true);

    racing(GRID, 100, { classes: null, sessionFlags: Flags.Caution });
    expect(state.overtakes.gridSeedArmed).toBe(false);

    racing(p3, 300);
    expect(state.overtakes).toMatchObject({ initialized: true, lastClassPosition: 2, lastCalledPosition: 2 });

    racing(p3, 400);
    racing(p3, 400 + OVERTAKE_HOLD_MS);
    expect(overtakeEvents(events)).toHaveLength(0);
  });

  it("arms on a grid tick whose CarIdxClass cannot place the player yet, and seeds the class slot at the green", () => {
    // Class data unreadable on the grid; readable from the green. The seed
    // reads the starting slot, so the first move off the grid is still heard.
    const { state, events, preGreen, racing } = gridRace(GRID, { isMultiClass: true, classes: null });
    const off = [1, 2, 3, 0, 4, 5, 6, 7, 8, 9];

    preGreen(0);
    expect(state.overtakes.gridSeedArmed).toBe(true);

    racing(off, 200, { classes: TWO_CLASSES });
    expect(state.overtakes).toMatchObject({ classSpace: true, lastClassPosition: 3, lastCalledPosition: 3 });

    racing(off, 300, { classes: TWO_CLASSES });
    racing(off, 300 + OVERTAKE_HOLD_MS, { classes: TWO_CLASSES });

    const fires = overtakeEvents(events);
    expect(fires).toHaveLength(1);
    expect(fires[0]!.data).toMatchObject({ classPosition: 2, previousClassPosition: 3 });
  });

  it("disarms on a caution after the green on which the order does not rank the player yet", () => {
    // A standing start under caution: before the player crosses the line the
    // order ranks only the cars that have; the caution still disarms.
    const { state, events, preGreen, racing } = gridRace(GRID);
    const p3 = [1, 2, 0, 3, 4, 5, 6, 7, 8, 9];

    preGreen(0);
    racing([1, 2, 3, 4, 5, 6, 7, 8, 9], 100, { sessionFlags: Flags.Caution });
    expect(state.overtakes.gridSeedArmed).toBe(false);

    racing(p3, 300);
    expect(state.overtakes).toMatchObject({ initialized: true, lastPosition: 3, lastCalledPosition: 3 });

    racing(p3, 400);
    racing(p3, 400 + OVERTAKE_HOLD_MS);
    expect(overtakeEvents(events)).toHaveLength(0);
  });

  it("disarms when a later pre-green tick's order is no longer the grid, and re-arms on a grid tick after it", () => {
    const { state, events, preGreen, racing } = gridRace(GRID);
    const off = [1, 2, 3, 0, 4, 5, 6, 7, 8, 9];

    preGreen(0);
    expect(state.overtakes.gridSeedArmed).toBe(true);

    // The grid stops resolving before the green: the last grid tick's record
    // is no longer the one the field leaves from, so the seed is live.
    preGreen(100, "live");
    expect(state.overtakes.gridSeedArmed).toBe(false);

    racing(off, 200);
    expect(state.overtakes).toMatchObject({ lastPosition: 4, lastCalledPosition: 4 });
    racing(off, 300);
    racing(off, 300 + OVERTAKE_HOLD_MS);
    expect(overtakeEvents(events)).toHaveLength(0);

    // A grid tick after a live one re-arms.
    const again = gridRace(GRID);

    again.preGreen(0, "live");
    again.preGreen(100);
    expect(again.state.overtakes.gridSeedArmed).toBe(true);
  });

  it("classifies the opening gain past a starter that stopped racing before the player was first ranked as a retirement", () => {
    // Car 4, fourth on the grid just ahead of the player, stops racing off the
    // line and is held at its anchor; by the player's first ranked tick they
    // are already past it. The baselines come from the slot (fifth), so the
    // gain opens on the next tick, and it is the held car that gave it.
    const { events, preGreen, racing } = gridRace(GRID);
    const past = [1, 2, 3, 0, 4, 5, 6, 7, 8, 9];
    const held = { positionFrozen: new Set([4]) };

    preGreen(0);
    racing(past, 200, {}, held);
    racing(past, 300, {}, held);
    racing(past, 300 + OVERTAKE_HOLD_MS, {}, held);

    const fires = overtakeEvents(events);
    expect(fires).toHaveLength(1);
    expect(fires[0]!.data).toMatchObject({ position: 4, previousPosition: 5, fromRetirement: true });
  });

  it("seeds live for a player who starts from the pit lane", () => {
    const { state, events, preGreen, racing } = gridRace(GRID, { inPits: [0], playerOnPitRoad: true });

    preGreen(0);
    preGreen(100);
    expect(state.overtakes.gridSeedArmed).toBe(false);

    // Down the pit lane after the green, then out at the back of the field.
    racing([1, 2, 3, 4, 5, 6, 7, 8, 9, 0], 200, { onPitRoad: true });

    const back = [1, 2, 3, 4, 5, 6, 7, 8, 9, 0];

    racing(back, 300);
    expect(state.overtakes).toMatchObject({ initialized: true, lastPosition: 10, lastCalledPosition: 10 });

    racing(back, 400);
    racing(back, 400 + OVERTAKE_HOLD_MS);
    expect(overtakeEvents(events)).toHaveLength(0);
  });
});
describe("diffOvertakes — finished / retired cars (#603)", () => {
  // Direct per-car telemetry so specific cars can be made inactive (left the
  // world). Player is PLAYER_IDX (0); positions derive from CarIdxLapDistPct.
  function mkTel(
    lapDistPct: number[],
    opts: { lapCompleted?: number[]; trackSurface?: number[]; classes?: number[] } = {},
  ): TelemetryData {
    const n = lapDistPct.length;

    return {
      OnPitRoad: false,
      SessionFlags: 0,
      CarIdxLapCompleted: opts.lapCompleted ?? new Array(n).fill(5),
      CarIdxLapDistPct: lapDistPct,
      CarIdxTrackSurface: opts.trackSurface ?? new Array(n).fill(TrkLoc.OnTrack),
      ...(opts.classes ? { CarIdxClass: opts.classes } : {}),
    } as unknown as TelemetryData;
  }

  /**
   * Mirror the translator's per-tick wiring: update the self-managed running
   * order, compute the frozen rank vector, and pass it to {@link diffOvertakes}.
   * Exercises the production path (CodeRabbit #605 comment 3) instead of the
   * test adapter's `frozenPositions ?? calculateRacePositions(...)` default.
   */
  function tickAt(
    state: TranslatorState,
    tel: TelemetryData,
    now: number,
    emit: (event: PendingEvent) => void,
    isMultiClass: boolean | null = null,
    values: Partial<OvertakeTickValues> = {},
  ): void {
    updatePositionTracking(state, tel);
    const frozen = calculateFrozenRacePositions(state, tel);

    diffOvertakes(state, tel, PLAYER_IDX, true, isMultiClass, TRACK_LENGTH_M, now, emit, frozen, values);
  }

  /**
   * Realistic `NotInWorld` snapshot: iRacing snaps `lc`/`dp`/`ts` for that car
   * to `-1` / `NotInWorld` on the same tick — proven from the dump-file
   * analysis on issue #603. The freeze logic keys on all three so the test
   * tick has to set them in sync.
   */
  function vanishCar(lc: number[], dp: number[], ts: number[], idx: number): void {
    lc[idx] = -1;
    dp[idx] = -1;
    ts[idx] = TrkLoc.NotInWorld;
  }

  it("does not phantom-gain when a finished car ahead leaves the world (frozen positions injected)", () => {
    const state = createInitialState();
    const { events, emit } = collect();

    // Seed: player P3 (idx1, idx2 ahead).
    diffOvertakes(state, mkTel([0.5, 0.6, 0.7]), PLAYER_IDX, true, null, TRACK_LENGTH_M, 0, emit);

    // idx2 finishes and leaves. RAW positions would promote the player, but the
    // translator passes FROZEN positions that keep idx2 counted at rank 1, so
    // the player stays P3 — no gain opens.
    const frozen = [3, 2, 1];
    diffOvertakes(state, mkTel([0.5, 0.6, -1]), PLAYER_IDX, true, null, TRACK_LENGTH_M, 100, emit, frozen);
    diffOvertakes(
      state,
      mkTel([0.5, 0.6, -1]),
      PLAYER_IDX,
      true,
      null,
      TRACK_LENGTH_M,
      100 + OVERTAKE_HOLD_MS,
      emit,
      frozen,
    );

    expect(overtakeEvents(events)).toHaveLength(0);
    expect(state.overtakes.pendingGainPos).toBe(-1);
  });

  // Per-tick deltas are kept well below `TELEPORT_THRESHOLD = 0.05` so the
  // self-managed running order never flags a car (least of all the PLAYER) as
  // teleported. Real telemetry runs at 60 Hz with ~0.0003 lap/tick at racing
  // speed; the values here are still tiny by comparison while staying readable.

  it("flags fromRetirement when the player crosses a vanished car's frozen anchor (production path)", () => {
    const state = createInitialState();
    const { events, emit } = collect();

    // Seed: player P3, idx1 ahead at 0.510, idx2 ahead at 0.520.
    tickAt(state, mkTel([0.5, 0.51, 0.52]), 0, emit);

    // idx1 vanishes — telemetry snaps lc/dp/ts to the NotInWorld sentinels in
    // a single tick (dump-file precedent). Player edges forward 0.002 lap so
    // its own anchor stays continuous. With idx1 frozen at score 5.51, the
    // frozen rank still has idx1 ahead — player stays P3, no pending opens.
    const lc1 = [5, 5, 5];
    const dp1 = [0.502, 0.51, 0.521];
    const ts1 = [TrkLoc.OnTrack, TrkLoc.OnTrack, TrkLoc.OnTrack];

    vanishCar(lc1, dp1, ts1, 1);
    tickAt(state, mkTel(dp1, { lapCompleted: lc1, trackSurface: ts1 }), 100, emit);
    expect(state.overtakes.pendingGainPos).toBe(-1);
    expect(state.positionFrozen.has(1)).toBe(true);

    // Player advances PAST idx1's frozen anchor (live score 5.515 > anchor
    // 5.51) → P3 → P2. Pending opens with fromRetirement=true (idx1 ranked
    // ahead in the previous tick's frozen ordering and is currently frozen).
    const lc2 = [5, 5, 5];
    const dp2 = [0.515, 0.51, 0.522];
    const ts2 = [TrkLoc.OnTrack, TrkLoc.OnTrack, TrkLoc.OnTrack];

    vanishCar(lc2, dp2, ts2, 1);
    tickAt(state, mkTel(dp2, { lapCompleted: lc2, trackSurface: ts2 }), 200, emit);
    expect(state.overtakes.pendingGainPos).toBe(2);
    expect(state.overtakes.pendingGainFromRetirement).toBe(true);

    // Hold elapsed → emit with fromRetirement=true.
    tickAt(state, mkTel(dp2, { lapCompleted: lc2, trackSurface: ts2 }), 200 + OVERTAKE_HOLD_MS, emit);

    const fires = overtakeEvents(events);
    expect(fires).toHaveLength(1);
    expect(fires[0]!.event).toBe("overtake.completed");
    expect((fires[0]!.data as { fromRetirement?: boolean }).fromRetirement).toBe(true);
  });

  it("flags fromRetirement when a towed rival is released and drops back (#697)", () => {
    const state = createInitialState();
    const { events, emit } = collect();

    // Seed: idx2 leads (P1, 5.80), rival idx1 ahead of the player (P2, 5.60),
    // player P3 (5.50).
    tickAt(state, mkTel([0.5, 0.6, 0.8]), 0, emit);

    // Rival idx1 is towed to the pit stall — its score jumps discontinuously, so
    // it freezes at the pre-tow anchor (5.60) and stays ranked ahead. Player P3.
    tickAt(
      state,
      mkTel([0.502, 0.05, 0.802], { trackSurface: [TrkLoc.OnTrack, TrkLoc.InPitStall, TrkLoc.OnTrack] }),
      100,
      emit,
    );
    expect(state.positionFrozen.has(1)).toBe(true);
    expect(state.overtakes.pendingGainPos).toBe(-1);

    // Rival drives back out of the pit onto the track → released this tick (moving
    // AND off pit road), drops to its live back-of-field score, and the player
    // inherits P2. The gain must read fromRetirement (the rival fell back; the
    // player didn't pass it on track), NOT a real pass.
    tickAt(
      state,
      mkTel([0.51, 0.06, 0.81], { trackSurface: [TrkLoc.OnTrack, TrkLoc.OnTrack, TrkLoc.OnTrack] }),
      200,
      emit,
    );
    expect(state.positionFrozen.has(1)).toBe(false);
    expect(state.positionJustReleased.has(1)).toBe(true);
    expect(state.overtakes.pendingGainPos).toBe(2);
    expect(state.overtakes.pendingGainFromRetirement).toBe(true);

    // Hold elapsed → emits with fromRetirement=true (no "Nice pass").
    tickAt(
      state,
      mkTel([0.512, 0.06, 0.812], { trackSurface: [TrkLoc.OnTrack, TrkLoc.OnTrack, TrkLoc.OnTrack] }),
      200 + OVERTAKE_HOLD_MS,
      emit,
    );

    const fires = overtakeEvents(events);
    expect(fires).toHaveLength(1);
    expect(fires[0]!.event).toBe("overtake.completed");
    expect((fires[0]!.data as { fromRetirement?: boolean }).fromRetirement).toBe(true);
  });

  it("does not flag fromRetirement when a released car stays ahead and the player passes a different car (#698)", () => {
    const state = createInitialState();
    const { emit } = collect();

    // Seed: idx1 leads (P1, 5.90), idx2 just ahead of the player (P2, 5.501),
    // player P3 (5.50).
    tickAt(state, mkTel([0.5, 0.9, 0.501]), 0, emit);

    // idx1 blinks out of the world for a tick → frozen at 5.90, still ranked P1.
    const lc1 = [5, 5, 5];
    const dp1 = [0.502, 0.9, 0.503];
    const ts1 = [TrkLoc.OnTrack, TrkLoc.OnTrack, TrkLoc.OnTrack];

    vanishCar(lc1, dp1, ts1, 1);
    tickAt(state, mkTel(dp1, { lapCompleted: lc1, trackSurface: ts1 }), 100, emit);
    expect(state.positionFrozen.has(1)).toBe(true);
    expect(state.overtakes.pendingGainPos).toBe(-1);

    // idx1 returns near its anchor → released this tick but STILL ahead (P1).
    // Meanwhile the player makes a genuine on-track pass of idx2 (P3 → P2). The
    // gain came from idx2, not the released idx1, so it must NOT read
    // fromRetirement — the just-released idx1 is still ahead in the current order.
    tickAt(state, mkTel([0.508, 0.905, 0.506]), 200, emit);
    expect(state.positionJustReleased.has(1)).toBe(true);
    expect(state.overtakes.pendingGainPos).toBe(2);
    expect(state.overtakes.pendingGainFromRetirement).toBe(false);
  });

  it("does not flag fromRetirement for a genuine on-track pass", () => {
    const state = createInitialState();
    const { events, emit } = collect();

    // Seed: player P3, idx1 just ahead at 0.501, idx2 further up at 0.515.
    tickAt(state, mkTel([0.5, 0.501, 0.515]), 0, emit);

    // Player edges forward and idx1 drifts back so the post-pass gap clears
    // OVERTAKE_MIN_GAP_M (10 m on TRACK_LENGTH_M=1000). Both deltas stay
    // well below TELEPORT_THRESHOLD = 0.05 so nothing freezes.
    tickAt(state, mkTel([0.51, 0.499, 0.515]), 100, emit);
    expect(state.overtakes.pendingGainPos).toBe(2);
    expect(state.overtakes.pendingGainFromRetirement).toBe(false);

    tickAt(state, mkTel([0.51, 0.499, 0.515]), 100 + OVERTAKE_HOLD_MS, emit);

    const fires = overtakeEvents(events);
    expect(fires).toHaveLength(1);
    expect((fires[0]!.data as { fromRetirement?: boolean }).fromRetirement).toBeUndefined();
  });

  it("latches fromRetirement when a pass is deepened within the hold window by crossing a retired car's anchor", () => {
    const state = createInitialState();
    const { events, emit } = collect();

    // Seed: player P4 (idx1 just ahead at 0.501, idx2/idx3 further up).
    tickAt(state, mkTel([0.5, 0.501, 0.515, 0.525]), 0, emit);

    // t1: genuine on-track pass of idx1 — player ticks forward to 0.510 while
    // idx1 drops back to 0.499, opening a >10 m gap so the confirm gate
    // passes. Player score 5.510 < idx2 5.515, so player lands at P3.
    tickAt(state, mkTel([0.51, 0.499, 0.515, 0.525]), 100, emit);
    expect(state.overtakes.pendingGainPos).toBe(3);
    expect(state.overtakes.pendingGainFromRetirement).toBe(false);

    // t2 (within hold): idx2 (ranked ahead) vanishes and is held at its
    // anchor 5.515. The player has not crossed it, so it gave them nothing
    // yet: the latch stays false (#1758, #698's rule on the held branch).
    const lc2 = [5, 5, 5, 5];
    const dp2 = [0.511, 0.499, 0.515, 0.526];
    const ts2 = [TrkLoc.OnTrack, TrkLoc.OnTrack, TrkLoc.OnTrack, TrkLoc.OnTrack];

    vanishCar(lc2, dp2, ts2, 2);
    tickAt(state, mkTel(dp2, { lapCompleted: lc2, trackSurface: ts2 }), 200, emit);
    expect(state.overtakes.pendingGainFromRetirement).toBe(false);

    // t3 (still within hold): the player drives past idx2's anchor to P2, which
    // deepens the gain; the latch re-evaluates on this held tick, finds idx2
    // ahead last tick and behind now, and latches true.
    const dp3 = [0.52, 0.499, 0.515, 0.527];

    vanishCar(lc2, dp3, ts2, 2);
    tickAt(state, mkTel(dp3, { lapCompleted: lc2, trackSurface: ts2 }), 300, emit);
    expect(state.overtakes.pendingGainPos).toBe(2);
    expect(state.overtakes.pendingGainFromRetirement).toBe(true);

    // t4: hold elapsed → confirm with the latched flag. The car now behind is
    // idx2, held out of the world, so the gap is unknown and the gate passes.
    tickAt(state, mkTel(dp3, { lapCompleted: lc2, trackSurface: ts2 }), 100 + OVERTAKE_HOLD_MS, emit);

    const fires = overtakeEvents(events);
    expect(fires).toHaveLength(1);
    expect(fires[0]!.data).toMatchObject({ position: 2, previousPosition: 4, fromRetirement: true });
  });

  it("emits nothing when a car leaves the world behind the player", () => {
    const state = createInitialState();
    const { events, emit } = collect();

    // Seed: player P3 — idx1/idx2 ahead, idx3 behind.
    tickAt(state, mkTel([0.5, 0.51, 0.52, 0.49]), 0, emit);

    // idx3 (behind) vanishes — frozen keeps it ranked behind the player → no
    // rank change, no pending, no callout. The retirement classifier also
    // never triggers because idx3 wasn't ahead of the player last tick.
    const lc = [5, 5, 5, 5];
    const dp = [0.5, 0.51, 0.52, 0.49];
    const ts = [TrkLoc.OnTrack, TrkLoc.OnTrack, TrkLoc.OnTrack, TrkLoc.OnTrack];

    vanishCar(lc, dp, ts, 3);
    tickAt(state, mkTel(dp, { lapCompleted: lc, trackSurface: ts }), 100, emit);
    tickAt(state, mkTel(dp, { lapCompleted: lc, trackSurface: ts }), 100 + OVERTAKE_HOLD_MS, emit);

    expect(overtakeEvents(events)).toHaveLength(0);
  });

  it("flags fromRetirement in multi-class when a car of the player's class ahead freezes and its anchor is passed", () => {
    const state = createInitialState();
    const { events, emit } = collect();
    const classes = [CLASS_A, CLASS_A, CLASS_A];

    // The production-path case above, in a multi-class race: player P3 and
    // class P3, car 1 (class A) vanishes ahead and the player crosses its anchor.
    tickAt(state, mkTel([0.5, 0.51, 0.52], { classes }), 0, emit, true);

    const lc1 = [5, 5, 5];
    const dp1 = [0.502, 0.51, 0.521];
    const ts1 = [TrkLoc.OnTrack, TrkLoc.OnTrack, TrkLoc.OnTrack];

    vanishCar(lc1, dp1, ts1, 1);
    tickAt(state, mkTel(dp1, { lapCompleted: lc1, trackSurface: ts1, classes }), 100, emit, true);

    const lc2 = [5, 5, 5];
    const dp2 = [0.515, 0.51, 0.522];
    const ts2 = [TrkLoc.OnTrack, TrkLoc.OnTrack, TrkLoc.OnTrack];

    vanishCar(lc2, dp2, ts2, 1);
    tickAt(state, mkTel(dp2, { lapCompleted: lc2, trackSurface: ts2, classes }), 200, emit, true);
    expect(state.overtakes.pendingGainPos).toBe(2);
    expect(state.overtakes.pendingGainFromRetirement).toBe(true);

    tickAt(state, mkTel(dp2, { lapCompleted: lc2, trackSurface: ts2, classes }), 200 + OVERTAKE_HOLD_MS, emit, true);

    const fires = overtakeEvents(events);
    expect(fires).toHaveLength(1);
    expect(fires[0]!.data).toMatchObject({
      classPosition: 2,
      previousClassPosition: 3,
      isMultiClass: true,
      fromRetirement: true,
    });
  });

  /**
   * Player P3 between two cars ahead: car 1 just ahead at 0.51 (held at its
   * anchor once it vanishes), car 2 at 0.505. The player then drives past
   * both: car 2 on track and car 1's anchor, so the place from car 1 is one
   * the player has CROSSED, and the class screen alone decides whether it
   * counts. Fires the one confirmed gain and returns it.
   */
  function crossHeldCarAhead(
    classes: number[] | undefined,
    isMultiClass: boolean,
    values: Partial<OvertakeTickValues> = {},
  ): { fromRetirement: boolean | undefined; latched: boolean } {
    const state = createInitialState();
    const { events, emit } = collect();
    const opts = classes ? { classes } : {};

    tickAt(state, mkTel([0.5, 0.51, 0.505], opts), 0, emit, isMultiClass, values);

    const lc1 = [5, 5, 5];
    const dp1 = [0.502, 0.51, 0.506];
    const ts1 = [TrkLoc.OnTrack, TrkLoc.OnTrack, TrkLoc.OnTrack];

    vanishCar(lc1, dp1, ts1, 1);
    tickAt(state, mkTel(dp1, { lapCompleted: lc1, trackSurface: ts1, ...opts }), 100, emit, isMultiClass, values);
    expect(state.positionFrozen.has(1)).toBe(true);
    expect(state.overtakes.pendingGainPos).toBe(-1);

    const lc2 = [5, 5, 5];
    const dp2 = [0.525, 0.51, 0.504];
    const ts2 = [TrkLoc.OnTrack, TrkLoc.OnTrack, TrkLoc.OnTrack];

    vanishCar(lc2, dp2, ts2, 1);
    tickAt(state, mkTel(dp2, { lapCompleted: lc2, trackSurface: ts2, ...opts }), 200, emit, isMultiClass, values);
    expect(state.overtakes.pendingGainPos).toBe(1);

    const latched = state.overtakes.pendingGainFromRetirement;

    tickAt(
      state,
      mkTel(dp2, { lapCompleted: lc2, trackSurface: ts2, ...opts }),
      200 + OVERTAKE_HOLD_MS,
      emit,
      isMultiClass,
      values,
    );

    const fires = overtakeEvents(events);
    expect(fires).toHaveLength(1);

    return { fromRetirement: (fires[0]!.data as { fromRetirement?: boolean }).fromRetirement, latched };
  }

  it.each([
    { name: "an other-class car, in multi-class", isMultiClass: true, frozenClass: CLASS_B, flagged: false },
    {
      name: "a car of the player's class reading CarIdxClass -1 once it left, in single-class (no screen)",
      isMultiClass: false,
      frozenClass: -1,
      flagged: true,
    },
    {
      name: "a car of the player's class, in multi-class (control)",
      isMultiClass: true,
      frozenClass: CLASS_A,
      flagged: true,
    },
    {
      name: "a car of the player's class, in single-class (control)",
      isMultiClass: false,
      frozenClass: CLASS_A,
      flagged: true,
    },
  ])(
    "counts a frozen car the player crossed only when it passes the multi-class class screen: $name",
    ({ isMultiClass, frozenClass, flagged }) => {
      const result = crossHeldCarAhead([CLASS_A, frozenClass, CLASS_A], isMultiClass);

      expect(result.latched).toBe(flagged);
      expect(result.fromRetirement).toBe(flagged ? true : undefined);
    },
  );

  it.each([
    { name: "in multi-class", isMultiClass: true },
    { name: "in single-class", isMultiClass: false },
  ])(
    "never counts a frozen car of the player's class still held ahead, so a real pass of a live car keeps its reaction (#1758): $name",
    ({ isMultiClass }) => {
      const state = createInitialState();
      const { events, emit } = collect();
      // Car 1 (the player's class) leads and freezes far ahead; car 2 is just
      // ahead of the player, who passes it on track while car 1 is still held
      // ahead: the place came from car 2, not from the retirement.
      const classes = [CLASS_A, CLASS_A, CLASS_A];

      tickAt(state, mkTel([0.5, 0.6, 0.505], { classes }), 0, emit, isMultiClass);

      const lc1 = [5, 5, 5];
      const dp1 = [0.502, 0.6, 0.506];
      const ts1 = [TrkLoc.OnTrack, TrkLoc.OnTrack, TrkLoc.OnTrack];

      vanishCar(lc1, dp1, ts1, 1);
      tickAt(state, mkTel(dp1, { lapCompleted: lc1, trackSurface: ts1, classes }), 100, emit, isMultiClass);
      expect(state.positionFrozen.has(1)).toBe(true);

      const lc2 = [5, 5, 5];
      const dp2 = [0.515, 0.6, 0.504];
      const ts2 = [TrkLoc.OnTrack, TrkLoc.OnTrack, TrkLoc.OnTrack];

      vanishCar(lc2, dp2, ts2, 1);
      tickAt(state, mkTel(dp2, { lapCompleted: lc2, trackSurface: ts2, classes }), 200, emit, isMultiClass);
      expect(state.overtakes.pendingGainPos).toBe(2);
      expect(state.overtakes.pendingGainFromRetirement).toBe(false);

      tickAt(
        state,
        mkTel(dp2, { lapCompleted: lc2, trackSurface: ts2, classes }),
        200 + OVERTAKE_HOLD_MS,
        emit,
        isMultiClass,
      );

      const fires = overtakeEvents(events);
      expect(fires).toHaveLength(1);
      expect((fires[0]!.data as { fromRetirement?: boolean }).fromRetirement).toBeUndefined();
    },
  );

  it.each([
    { name: "the pace car's index is known", paceCarIdx: 1, flagged: false },
    { name: "no pace car is known (control)", paceCarIdx: null, flagged: true },
  ])(
    "never counts a frozen pace car the player crossed, by its index, without CarIdxClass to screen it: $name",
    ({ paceCarIdx, flagged }) => {
      // Single-class, no CarIdxClass: the class screen passes every car, so
      // only the index can leave the pace car (car 1) out (#933).
      const result = crossHeldCarAhead(undefined, false, { paceCarIdx });

      expect(result.latched).toBe(flagged);
      expect(result.fromRetirement).toBe(flagged ? true : undefined);
    },
  );
});
