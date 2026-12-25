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
  createPitCycleState,
  createStartGridState,
  type StartGridState,
  type TranslatorState,
} from "../state.js";
import type { UnitRunner } from "../tick-steps.js";
import type { CarPitPlace, CarPitPlaceTick } from "./car-pit-place.js";
import type { ConsumedCrossing } from "./crossing-cause.js";
import {
  diffOvertakes as diffOvertakesOnSlice,
  OVERTAKE_HOLD_MS,
  OVERTAKE_MAX_JUMP,
  OVERTAKE_PIT_ENTRY_WAIT_MS,
  type OvertakeTickValues,
  PIT_CYCLE_MAX_OPEN_MS,
  PIT_CYCLE_QUIET_MS,
  PIT_CYCLE_RECROSS_MS,
  type PitCycleLandmarks,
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
  runUnit?: UnitRunner,
): readonly ConsumedCrossing[] {
  return diffOvertakesOnSlice(
    state.overtakes,
    state.pitCycle,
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
      approachUnconfirmed: false,
      carPitPlaces: null,
      heldBeforeLeavingWorld: () => false,
      readPitLaneLandmarks: () => null,
      ...values,
    },
    runUnit,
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

// ── Pit cycles (issue #943) ──────────────────────────────────────────────

/** Six cars, one class: the player (0) and cars 1 to 5. */
const ONE_CLASS: readonly number[] = new Array<number>(6).fill(CLASS_A);
/** The player P4, behind cars 1, 2 and 3. */
const P4 = [1, 2, 3, PLAYER_IDX, 4, 5] as const;
/** The player P3: past car 3. */
const P3 = [1, 2, PLAYER_IDX, 3, 4, 5] as const;
/** The player P2: past cars 3 and 2. */
const P2 = [1, PLAYER_IDX, 2, 3, 4, 5] as const;
/** The player P5: car 4 got past. */
const P5 = [1, 2, 3, 4, PLAYER_IDX, 5] as const;

/**
 * A pit lane learned from 0.60 to 0.90 of the lap. `orderTick` puts the
 * leader at 0.95 and each car 0.05 behind, so the player is inside it from P2
 * (0.90) to P7, and outside it once the field is shifted back half a lap.
 */
const PIT_LANE: PitCycleLandmarks = {
  approachStart: { pct: 0.6, source: "current" },
  blendEnd: { pct: 0.9, source: "current" },
};
/** The shift that takes every car of a six-car field out of {@link PIT_LANE}. */
const PAST_THE_PITS = -0.5;

type PitCycleTick = {
  /** Cars in their stall this tick. */
  stall?: readonly number[];
  /** Cars in the pit lane this tick. */
  lane?: readonly number[];
  /** Cars in the approach zone this tick, their pit entry not confirmed yet (#1728). */
  approaching?: readonly number[];
  /** Cars whose pit entry is confirmed this tick (#1728); name them in `lane` too. */
  confirmed?: readonly number[];
  /** `null`: the tracker handed no view this tick. */
  view?: null;
  /** The player is on an approach with no pit entry confirmed (#1728). */
  approachUnconfirmed?: boolean;
  /** The learned landmarks; default none. */
  landmarks?: PitCycleLandmarks | null;
  /** Reads the landmarks in place of {@link landmarks}: a reader that throws. */
  readLandmarks?: () => PitCycleLandmarks | null;
  /** The unit runner the translator hands; default the pass-through one. */
  runUnit?: UnitRunner;
  /** Added to every car's lap fraction, so the order holds while the field moves. */
  shift?: number;
  onPitRoad?: boolean;
  sessionFlags?: number;
  sessionState?: number;
  isRace?: boolean;
  /** A last edit to the tick's telemetry. */
  mutate?: (t: TelemetryData) => void;
};

function pitView(carCount: number, stall: readonly number[], lane: readonly number[]): CarPitPlaceTick {
  const places = Array.from({ length: carCount }, (_, carIdx): CarPitPlace =>
    stall.includes(carIdx) ? "stall" : lane.includes(carIdx) ? "pitLane" : "circuit",
  );

  return { current: places, previous: [...places], approaching: [], confirmed: [], clipped: [] };
}

/**
 * A race seeded silently on `seedOrder` at time 0, and `at`, which ticks it on
 * an order with the cars in the pits named, and returns what the diff
 * returned.
 */
function pitCycleRace(
  seedOrder: readonly number[],
  opts: { classes?: readonly number[]; isMultiClass?: boolean; seed?: PitCycleTick } = {},
): {
  state: TranslatorState;
  events: PendingEvent[];
  at: (order: readonly number[], now: number, tick?: PitCycleTick) => readonly ConsumedCrossing[];
} {
  const state = createInitialState();
  const { events, emit } = collect();
  const classes = opts.classes ?? ONE_CLASS;
  const at = (order: readonly number[], now: number, o: PitCycleTick = {}): readonly ConsumedCrossing[] => {
    const shift = o.shift;
    const telemetry = orderTick(order, {
      classes,
      ...(shift !== undefined
        ? { pct: Object.fromEntries(order.map((carIdx, slot) => [carIdx, 0.95 - 0.05 * slot + shift])) }
        : {}),
      onPitRoad: o.onPitRoad,
      sessionFlags: o.sessionFlags,
      sessionState: o.sessionState,
    });

    o.mutate?.(telemetry);

    return diffOvertakes(
      state,
      telemetry,
      PLAYER_IDX,
      o.isRace ?? true,
      opts.isMultiClass ?? false,
      TRACK_LENGTH_M,
      now,
      emit,
      null,
      {
        carPitPlaces:
          o.view === null
            ? null
            : {
                ...pitView(classes.length, o.stall ?? [], o.lane ?? []),
                approaching: o.approaching ?? [],
                confirmed: o.confirmed ?? [],
              },
        approachUnconfirmed: o.approachUnconfirmed ?? false,
        readPitLaneLandmarks: o.readLandmarks ?? (() => o.landmarks ?? null),
      },
      o.runUnit,
    );
  };

  at(seedOrder, 0, opts.seed);

  return { state, events, at };
}

function pittedEvents(events: PendingEvent[]): PendingEvent[] {
  return events.filter((e) => e.event === "position.pittedCarsPassed");
}

/** When the player drives past car 3, and when that gain's hold completes. */
const PASS_AT = 1000;
const CONFIRM_AT = PASS_AT + OVERTAKE_HOLD_MS;

/** A race with one pit-cycle gain confirmed at {@link CONFIRM_AT}: the player P3, past car 3 in its stall. */
function raceWithOpenBurst(landmarks: PitCycleLandmarks | null = null): ReturnType<typeof pitCycleRace> {
  const race = pitCycleRace(P4);

  race.at(P3, PASS_AT, { stall: [3], landmarks });
  race.at(P3, CONFIRM_AT, { stall: [3], landmarks });

  return race;
}

describe("diffOvertakes — a pit-cycle gain (#943)", () => {
  it("publishes no overtake.completed for a gain on a car in its stall, and does for the same gain on the circuit", () => {
    for (const pitted of [true, false]) {
      const race = pitCycleRace(P4);
      const pits = pitted ? { stall: [3] } : {};

      race.at(P3, PASS_AT, pits);
      race.at(P3, CONFIRM_AT, pits);

      expect(
        overtakeEvents(race.events).map((e) => e.event),
        pitted ? "the car in its stall" : "the control, the car on the circuit",
      ).toEqual(pitted ? [] : ["overtake.completed"]);
      expect(race.state.pitCycle.burst !== null).toBe(pitted);
    }
  });

  it("counts a car in the pit lane as it counts one in its stall", () => {
    const race = pitCycleRace(P4);

    race.at(P3, PASS_AT, { lane: [3] });
    race.at(P3, CONFIRM_AT, { lane: [3] });

    expect(race.events).toEqual([]);
    expect(race.state.pitCycle.burst?.places).toBe(1);
  });

  it("is an ordinary pass without the tracker's view", () => {
    const race = pitCycleRace(P4);

    race.at(P3, PASS_AT, { view: null });
    race.at(P3, CONFIRM_AT, { view: null });

    expect(race.events.map((e) => e.event)).toEqual(["overtake.completed"]);
    expect(race.state.pitCycle.burst).toBeNull();
  });

  it("decides the cause on the tick of the crossing, not by where the car is when the gain confirms", () => {
    const race = pitCycleRace(P4);

    race.at(P3, PASS_AT, { stall: [3] });
    // Car 3 has left its stall by the time the hold completes.
    race.at(P3, CONFIRM_AT);

    expect(overtakeEvents(race.events)).toEqual([]);
    expect(race.state.pitCycle.burst?.places).toBe(1);
  });

  it("publishes overtake.completed and nothing else for a gain on a pitted car and a racing car together", () => {
    const race = pitCycleRace(P4);

    // Cars 2 and 3 are crossed on one tick: 3 in its stall, 2 on the circuit.
    race.at(P2, PASS_AT, { stall: [3] });
    race.at(P2, CONFIRM_AT, { stall: [3] });
    race.at(P2, CONFIRM_AT + 30_000, { stall: [3] });
    race.at(P2, CONFIRM_AT + 90_000, { stall: [3] });

    expect(race.events.map((e) => e.event)).toEqual(["overtake.completed"]);
    expect(race.events[0]?.data).toMatchObject({ position: 2, previousPosition: 4 });
    expect(race.state.overtakes.lastCalledPosition).toBe(2);
  });

  it("lets a retirement crossing ride along with a pit crossing", () => {
    const race = pitCycleRace(P4);

    // Car 2 is held at its last place on track; car 3 is in its stall.
    race.state.positionFrozen.add(2);
    race.at(P2, PASS_AT, { stall: [3] });
    race.at(P2, CONFIRM_AT, { stall: [3] });

    expect(overtakeEvents(race.events)).toEqual([]);
    expect(race.state.pitCycle.burst?.places).toBe(2);

    race.at(P2, CONFIRM_AT + PIT_CYCLE_QUIET_MS, { stall: [3] });

    expect(race.events.map((e) => e.event)).toEqual(["position.pittedCarsPassed"]);
  });

  it("publishes a gain with no crossing recorded as before: the car ahead left the order", () => {
    const race = pitCycleRace(P4);
    const without3 = [1, 2, PLAYER_IDX, 4, 5];

    // Car 3 is unranked on the tick the player gains its place, so there is no
    // crossing to give a cause, whatever the view says about the car.
    race.at(without3, PASS_AT, { stall: [3] });
    race.at(without3, CONFIRM_AT, { stall: [3] });

    expect(race.events.map((e) => e.event)).toEqual(["overtake.completed"]);
    expect(race.state.pitCycle.burst).toBeNull();
  });

  it("discards a pending gain's crossings when the place is given back", () => {
    const race = pitCycleRace(P4);

    // A racing pass of car 3 that does not hold.
    race.at(P3, 1000);
    race.at(P4, 2000);
    race.at(P4, 2000 + OVERTAKE_HOLD_MS);
    // Car 3 then pits, and the player drives past its stall.
    race.at(P3, 10_000, { stall: [3] });
    race.at(P3, 10_000 + OVERTAKE_HOLD_MS, { stall: [3] });

    // The racing crossing went with the first pending, so this gain is a pit cycle.
    expect(overtakeEvents(race.events)).toEqual([]);
    expect(race.state.pitCycle.burst?.places).toBe(1);
  });

  it("counts a gain that deepens on its confirmation tick once", () => {
    const race = pitCycleRace(P4);

    race.at(P3, PASS_AT, { stall: [3] });
    // On the tick the hold completes the player is past car 2's stall as well.
    race.at(P2, CONFIRM_AT, { stall: [3, 2] });

    expect(race.state.pitCycle.burst?.places).toBe(2);
    expect(race.state.overtakes.pendingGainPos).toBe(-1);

    race.at(P2, CONFIRM_AT + OVERTAKE_HOLD_MS, { stall: [3, 2] });
    race.at(P2, CONFIRM_AT + PIT_CYCLE_QUIET_MS, { stall: [3, 2] });

    expect(race.events.map((e) => e.event)).toEqual(["position.pittedCarsPassed"]);
    expect(race.events[0]?.data).toMatchObject({ places: 2, previousPosition: 4, position: 2 });
  });

  it("opens no burst for a pit-cycle gain back to the last announced position (#597)", () => {
    const race = pitCycleRace(P4);

    // Car 4, in the pit lane, gets past: a pit-cycle loss, withheld, P4 still the last position said.
    race.at(P5, 1000, { lane: [4] });
    race.at(P5, 1000 + OVERTAKE_HOLD_MS, { lane: [4] });
    // The player drives past it in its stall: back to P4.
    race.at(P4, 6000, { stall: [4] });
    race.at(P4, 6000 + OVERTAKE_HOLD_MS, { stall: [4] });

    expect(race.state.pitCycle.burst).toBeNull();

    race.at(P4, 6000 + OVERTAKE_HOLD_MS + PIT_CYCLE_QUIET_MS, { stall: [4] });
    race.at(P4, 6000 + OVERTAKE_HOLD_MS + PIT_CYCLE_MAX_OPEN_MS, { stall: [4] });

    expect(race.events).toEqual([]);
  });
});

describe("diffOvertakes — the pitted-cars burst (#943)", () => {
  it("publishes one position.pittedCarsPassed for two gains on one pass of the pits, on the tick the player leaves the learned pit lane", () => {
    const race = pitCycleRace(P4);
    const lane = { landmarks: PIT_LANE };

    race.at(P3, PASS_AT, { stall: [3], ...lane });
    race.at(P3, CONFIRM_AT, { stall: [3], ...lane });
    race.at(P2, 5000, { stall: [3, 2], ...lane });
    race.at(P2, 5000 + OVERTAKE_HOLD_MS, { stall: [3, 2], ...lane });
    // Still inside the pit lane's span, long after both gains.
    race.at(P2, 30_000, { stall: [3, 2], ...lane });

    expect(race.events).toEqual([]);

    race.at(P2, 30_001, { stall: [3, 2], ...lane, shift: PAST_THE_PITS });

    expect(race.events).toEqual([
      {
        event: "position.pittedCarsPassed",
        data: {
          places: 2,
          previousPosition: 4,
          position: 2,
          previousClassPosition: 4,
          classPosition: 2,
          isMultiClass: false,
        },
      },
    ]);
    expect(race.state.pitCycle.burst).toBeNull();

    // One event per pass of the pits: nothing more afterwards.
    race.at(P2, 31_000, { stall: [3, 2], ...lane, shift: PAST_THE_PITS });
    race.at(P2, 120_000, { stall: [3, 2], ...lane, shift: PAST_THE_PITS });

    expect(race.events).toHaveLength(1);
  });

  it("counts a gain once when the landmark read throws on its confirmation tick, and closes on the quiet rule (#1559)", () => {
    // The translator's runner: a unit that throws is reported and the step goes on.
    const thrown: unknown[] = [];
    const catching: UnitRunner = (emit, unit) => {
      try {
        unit(emit);

        return true;
      } catch (error) {
        thrown.push(error);

        return false;
      }
    };
    const broken = {
      stall: [3],
      runUnit: catching,
      readLandmarks: (): PitCycleLandmarks | null => {
        throw new Error("the learner threw");
      },
    };
    const race = pitCycleRace(P4);

    race.at(P3, PASS_AT, broken);
    race.at(P3, CONFIRM_AT, broken);

    expect(thrown).toHaveLength(1);
    expect(race.state.pitCycle.burst?.places).toBe(1);
    // The tick wrote its baselines: the next ones open no second gain for P3.
    expect(race.state.overtakes.lastPosition).toBe(3);

    race.at(P3, CONFIRM_AT + 1000, broken);
    race.at(P3, CONFIRM_AT + 1000 + OVERTAKE_HOLD_MS, broken);
    expect(race.state.pitCycle.burst?.places).toBe(1);

    race.at(P3, CONFIRM_AT + PIT_CYCLE_QUIET_MS, broken);

    expect(pittedEvents(race.events).map((e) => e.data)).toMatchObject([
      { places: 1, previousPosition: 4, position: 3 },
    ]);
  });

  it("closes on the confirmation tick when the player is already past the pit lane", () => {
    const race = pitCycleRace(P4);

    race.at(P3, PASS_AT, { stall: [3], landmarks: PIT_LANE });
    race.at(P3, CONFIRM_AT, { stall: [3], landmarks: PIT_LANE, shift: PAST_THE_PITS });

    expect(pittedEvents(race.events).map((e) => e.data)).toMatchObject([{ places: 1, position: 3 }]);
  });

  it("reads the pit lane's span forward across start/finish", () => {
    // Approach at 0.84, blend line at 0.10: the player at 0.85 (P3) is inside it.
    const acrossTheLine: PitCycleLandmarks = {
      approachStart: { pct: 0.84, source: "current" },
      blendEnd: { pct: 0.1, source: "current" },
    };
    const race = pitCycleRace(P4);

    race.at(P3, PASS_AT, { stall: [3], landmarks: acrossTheLine });
    race.at(P3, CONFIRM_AT, { stall: [3], landmarks: acrossTheLine });
    // The field moved on past start/finish: the player at 0.05, short of the blend line.
    race.at(P3, 5000, { stall: [3], landmarks: acrossTheLine, shift: -0.8 });

    expect(race.events).toEqual([]);

    // 0.35: past it.
    race.at(P3, 6000, { stall: [3], landmarks: acrossTheLine, shift: PAST_THE_PITS });

    expect(pittedEvents(race.events)).toHaveLength(1);
  });

  describe("the player's lap fraction a hair below zero, at the line (#1742: readLapFraction)", () => {
    /**
     * Moves the field so the player (P3, at 0.85) reads lap 6 with a fraction
     * of -0.00004, the line, and every other car keeps its place in the order:
     * the cars ahead cross onto lap 6, the cars behind stay on lap 5.
     */
    function atTheLine(t: TelemetryData): void {
      const lapCompleted = t.CarIdxLapCompleted as number[];
      const lapDistPct = t.CarIdxLapDistPct as number[];
      const shift = -0.85004;

      lapDistPct.forEach((fraction, carIdx) => {
        if (fraction < 0) return;

        const progress = lapCompleted[carIdx] + fraction + shift + 1;

        lapCompleted[carIdx] = Math.floor(progress);
        lapDistPct[carIdx] = progress - Math.floor(progress);
      });

      lapCompleted[PLAYER_IDX] = 6;
      lapDistPct[PLAYER_IDX] = -0.00004;
    }

    it("is a reading at the line: past a pit lane that ends before it, the burst closes", () => {
      const race = raceWithOpenBurst(PIT_LANE);

      race.at(P3, 5000, { stall: [3], landmarks: PIT_LANE, mutate: atTheLine });

      expect(pittedEvents(race.events).map((e) => e.data)).toMatchObject([{ places: 1, position: 3 }]);
    });

    it("is a reading at the line: inside a pit lane that spans it, the burst stays open", () => {
      const acrossTheLine: PitCycleLandmarks = {
        approachStart: { pct: 0.84, source: "current" },
        blendEnd: { pct: 0.1, source: "current" },
      };
      const race = raceWithOpenBurst(acrossTheLine);

      race.at(P3, 5000, { stall: [3], landmarks: acrossTheLine, mutate: atTheLine });

      expect(race.events).toEqual([]);
      expect(race.state.pitCycle.burst?.places).toBe(1);
    });
  });

  it("stays open outside the pit lane while a pending gain is open, and takes that gain in", () => {
    const race = pitCycleRace(P4);
    const lane = { landmarks: PIT_LANE };

    race.at(P3, PASS_AT, { stall: [3], ...lane });
    race.at(P3, CONFIRM_AT, { stall: [3], ...lane });
    // Past the pit lane, with the gain on car 2 still inside its hold.
    race.at(P2, 5000, { stall: [3, 2], ...lane, shift: PAST_THE_PITS });
    race.at(P2, 6000, { stall: [3, 2], ...lane, shift: PAST_THE_PITS });

    expect(race.events).toEqual([]);

    race.at(P2, 5000 + OVERTAKE_HOLD_MS, { stall: [3, 2], ...lane, shift: PAST_THE_PITS });

    expect(race.events.map((e) => e.data)).toMatchObject([{ places: 2, position: 2 }]);
  });

  it.each([
    { name: "no landmarks", landmarks: null },
    { name: "no approachStart", landmarks: { approachStart: null, blendEnd: PIT_LANE.blendEnd } },
    { name: "no blendEnd", landmarks: { approachStart: PIT_LANE.approachStart, blendEnd: null } },
    {
      name: "an approachStart kept from before a track rebuild",
      landmarks: { approachStart: { pct: 0.6, source: "previous" }, blendEnd: PIT_LANE.blendEnd },
    },
    {
      name: "a blendEnd kept from before a track rebuild",
      landmarks: { approachStart: PIT_LANE.approachStart, blendEnd: { pct: 0.9, source: "previous" } },
    },
  ] satisfies { name: string; landmarks: PitCycleLandmarks | null }[])(
    "with $name it closes ten seconds after the last gain, wherever the player is",
    ({ landmarks }) => {
      const race = pitCycleRace(P4);
      const lastGainAt = 5000 + OVERTAKE_HOLD_MS;

      race.at(P3, PASS_AT, { stall: [3], landmarks });
      race.at(P3, CONFIRM_AT, { stall: [3], landmarks });
      race.at(P2, 5000, { stall: [3, 2], landmarks });
      race.at(P2, lastGainAt, { stall: [3, 2], landmarks });
      // Outside the span the unusable landmarks describe: they do not count.
      race.at(P2, lastGainAt + 1, { stall: [3, 2], landmarks, shift: PAST_THE_PITS });
      // Ten seconds after the FIRST gain is not it.
      race.at(P2, CONFIRM_AT + PIT_CYCLE_QUIET_MS, { stall: [3, 2], landmarks, shift: PAST_THE_PITS });
      race.at(P2, lastGainAt + PIT_CYCLE_QUIET_MS - 1, { stall: [3, 2], landmarks, shift: PAST_THE_PITS });

      expect(race.events).toEqual([]);

      race.at(P2, lastGainAt + PIT_CYCLE_QUIET_MS, { stall: [3, 2], landmarks, shift: PAST_THE_PITS });

      expect(race.events.map((e) => e.data)).toMatchObject([{ places: 2 }]);
    },
  );

  it("does not close on the quiet rule where the pit lane is learned: the player still inside it", () => {
    const race = raceWithOpenBurst(PIT_LANE);

    race.at(P3, CONFIRM_AT + PIT_CYCLE_QUIET_MS, { stall: [3], landmarks: PIT_LANE });
    race.at(P3, CONFIRM_AT + 3 * PIT_CYCLE_QUIET_MS, { stall: [3], landmarks: PIT_LANE });

    expect(race.events).toEqual([]);
    expect(race.state.pitCycle.burst).not.toBeNull();
  });

  it("closes sixty seconds after it opened, the player still inside the pit lane", () => {
    const race = raceWithOpenBurst(PIT_LANE);

    race.at(P3, CONFIRM_AT + PIT_CYCLE_MAX_OPEN_MS - 1, { stall: [3], landmarks: PIT_LANE });

    expect(race.events).toEqual([]);

    race.at(P3, CONFIRM_AT + PIT_CYCLE_MAX_OPEN_MS, { stall: [3], landmarks: PIT_LANE });

    expect(race.events.map((e) => e.data)).toMatchObject([{ places: 1, position: 3 }]);
  });

  it("closes at the cap even while a pending gain is open, announcing the position before it", () => {
    const race = raceWithOpenBurst(PIT_LANE);
    const cap = CONFIRM_AT + PIT_CYCLE_MAX_OPEN_MS;

    race.at(P3, cap - 1001, { stall: [3], landmarks: PIT_LANE });
    race.at(P2, cap - 1000, { stall: [3, 2], landmarks: PIT_LANE });

    expect(race.state.overtakes.pendingGainPos).toBe(2);
    expect(race.events).toEqual([]);

    race.at(P2, cap, { stall: [3, 2], landmarks: PIT_LANE });

    // The one confirmed place, and the position it leaves the player in: the
    // pending gain is not folded into the line unconfirmed.
    expect(race.events.map((e) => e.data)).toMatchObject([{ places: 1, previousPosition: 4, position: 3 }]);
    expect(race.state.overtakes.lastCalledPosition).toBe(3);

    // The pending gain confirms against that: a pit-cycle gain off P3, so it opens a burst of its own.
    race.at(P2, cap - 1000 + OVERTAKE_HOLD_MS, { stall: [3, 2], landmarks: PIT_LANE });

    expect(race.state.pitCycle.burst).toMatchObject({ places: 1, previousPosition: 3 });
  });

  it("stays open outside the pit lane while a pending loss is open, and publishes that loss before it closes", () => {
    const race = raceWithOpenBurst(PIT_LANE);
    const behindCar4 = [1, 2, 4, PLAYER_IDX, 3, 5];

    // Car 4, racing, gets past just as the player leaves the pit lane.
    race.at(behindCar4, 5000, { stall: [3], landmarks: PIT_LANE, shift: PAST_THE_PITS });

    expect(race.state.overtakes.pendingLossPos).toBe(4);
    expect(race.state.pitCycle.burst).not.toBeNull();
    expect(race.events).toEqual([]);

    race.at(behindCar4, 5000 + OVERTAKE_HOLD_MS, { stall: [3], landmarks: PIT_LANE, shift: PAST_THE_PITS });

    // The loss is measured from P3, the position the burst would have said, and
    // is said; then the burst, with the position the player is really in.
    expect(race.events.map((e) => e.event)).toEqual(["overtake.lost", "position.pittedCarsPassed"]);
    expect(race.events[1]?.data).toMatchObject({ places: 1, position: 4 });
  });

  it("moves lastCalledPosition only when the burst is published, to the position it closes at", () => {
    const race = pitCycleRace(P4);

    race.at(P3, PASS_AT, { stall: [3] });
    race.at(P3, CONFIRM_AT, { stall: [3] });

    // The gain is withheld: the last position said is still P4.
    expect(race.state.overtakes.lastCalledPosition).toBe(4);

    race.at(P2, 5000, { stall: [3, 2] });
    race.at(P2, 5000 + OVERTAKE_HOLD_MS, { stall: [3, 2] });

    expect(race.state.overtakes.lastCalledPosition).toBe(4);

    race.at(P2, 5000 + OVERTAKE_HOLD_MS + PIT_CYCLE_QUIET_MS, { stall: [3, 2] });

    expect(pittedEvents(race.events)).toHaveLength(1);
    expect(race.state.overtakes.lastCalledPosition).toBe(2);
  });

  it("counts places in class in a multi-class race, and leaves out a crossing of another class", () => {
    // Even cars are the player's class. The player is P3 overall and P2 in
    // class, behind car 2 (their class) and car 1 (the other class).
    const race = pitCycleRace([2, 1, PLAYER_IDX, 4, 3, 5], { classes: TWO_CLASSES.slice(0, 6), isMultiClass: true });
    const past = [PLAYER_IDX, 2, 1, 4, 3, 5];

    // One tick takes the player past both: car 2 in its stall, car 1 racing.
    // Counted, car 1's racing crossing would make this an ordinary pass.
    race.at(past, PASS_AT, { stall: [2] });
    race.at(past, CONFIRM_AT, { stall: [2] });

    expect(overtakeEvents(race.events)).toEqual([]);

    race.at(past, CONFIRM_AT + PIT_CYCLE_QUIET_MS, { stall: [2] });

    expect(race.events).toEqual([
      {
        event: "position.pittedCarsPassed",
        data: {
          places: 1,
          previousPosition: 3,
          position: 1,
          previousClassPosition: 2,
          classPosition: 1,
          isMultiClass: true,
        },
      },
    ]);
    expect(race.state.overtakes.lastCalledPosition).toBe(1);
  });

  it("counts nothing for a pitted car of another class in a multi-class race", () => {
    const race = pitCycleRace([2, 1, PLAYER_IDX, 4, 3, 5], { classes: TWO_CLASSES.slice(0, 6), isMultiClass: true });
    const past = [2, PLAYER_IDX, 1, 4, 3, 5];

    race.at(past, PASS_AT, { stall: [1] });
    race.at(past, CONFIRM_AT, { stall: [1] });
    race.at(past, CONFIRM_AT + PIT_CYCLE_QUIET_MS, { stall: [1] });
    race.at(past, CONFIRM_AT + PIT_CYCLE_MAX_OPEN_MS, { stall: [1] });

    expect(race.events).toEqual([]);
    expect(race.state.pitCycle).toEqual(createPitCycleState());
  });

  it("produces no crossing for a lapped car in its stall, and one for the same car on the player's lap", () => {
    for (const lapped of [true, false]) {
      // Car 5 sits in its stall at 0.82, just ahead of the player on the road
      // (P4 at 0.80), then behind them at 0.78.
      const car5 =
        (pct: number) =>
        (t: TelemetryData): void => {
          (t.CarIdxLapDistPct as number[])[5] = pct;
          (t.CarIdxLapCompleted as number[])[5] = lapped ? 4 : 5;
        };
      const before = lapped ? P4 : [1, 2, 3, 5, PLAYER_IDX, 4];
      const race = pitCycleRace(before, { seed: { stall: [5], mutate: car5(0.82) } });

      race.at(before, 500, { stall: [5], mutate: car5(0.82) });
      race.at(P4, PASS_AT, { stall: [5], mutate: car5(0.78) });
      race.at(P4, CONFIRM_AT, { stall: [5], mutate: car5(0.78) });
      race.at(P4, CONFIRM_AT + PIT_CYCLE_QUIET_MS, { stall: [5], mutate: car5(0.78) });

      expect(
        race.events.map((e) => e.event),
        lapped ? "the lapped car" : "the control, the car on the player's lap",
      ).toEqual(lapped ? [] : ["position.pittedCarsPassed"]);
    }
  });
});

describe("diffOvertakes — a car passed on its way into the pits (#1728)", () => {
  it("is a pitted car, not a pass, once its entry is confirmed inside the hold", () => {
    const race = pitCycleRace(P4);

    race.at(P3, PASS_AT, { approaching: [3] });
    race.at(P3, PASS_AT + 500, { lane: [3], confirmed: [3] });

    expect(race.at(P3, CONFIRM_AT, { lane: [3] })).toStrictEqual([{ carIdx: 3, direction: "gained", cause: "pit" }]);
    expect(race.events).toEqual([]);
    expect(race.state.pitCycle.burst?.places).toBe(1);
  });

  it("is an ordinary pass when the car only clipped the zone", () => {
    const race = pitCycleRace(P4);

    race.at(P3, PASS_AT, { approaching: [3] });
    race.at(P3, PASS_AT + 500);
    race.at(P3, CONFIRM_AT);

    expect(race.events.map((e) => e.event)).toEqual(["overtake.completed"]);
  });

  it("is no overtake.lost when the car that got past turns out to be pitting", () => {
    const race = pitCycleRace(P4);

    race.at(P5, PASS_AT, { approaching: [4] });
    race.at(P5, PASS_AT + 500, { lane: [4], confirmed: [4] });

    expect(race.at(P5, CONFIRM_AT, { lane: [4] })).toStrictEqual([{ carIdx: 4, direction: "lost", cause: "pit" }]);
    expect(race.events).toEqual([]);
  });
});

describe("diffOvertakes — a pit entry that takes longer to confirm than the hold (#1728)", () => {
  it("waits for a gain's car, and then counts it as a pitted car", () => {
    const race = pitCycleRace(P4);

    race.at(P3, PASS_AT, { approaching: [3] });
    expect(race.at(P3, CONFIRM_AT + 500, { approaching: [3] })).toEqual([]);
    race.at(P3, CONFIRM_AT + 1000, { lane: [3], confirmed: [3] });

    expect(race.events).toEqual([]);
    expect(race.state.pitCycle.burst?.places).toBe(1);
  });

  it("waits for a loss's car the same way", () => {
    const race = pitCycleRace(P4);

    race.at(P5, PASS_AT, { approaching: [4] });
    race.at(P5, CONFIRM_AT + 500, { approaching: [4] });
    race.at(P5, CONFIRM_AT + 1000, { lane: [4], confirmed: [4] });

    expect(race.events).toEqual([]);
    expect(race.state.overtakes.pendingLossPos).toBe(-1);
  });

  it("waits no longer than its limit for a car that never settles", () => {
    const race = pitCycleRace(P4);

    race.at(P3, PASS_AT, { approaching: [3] });
    race.at(P3, PASS_AT + OVERTAKE_PIT_ENTRY_WAIT_MS - 1, { approaching: [3] });
    expect(race.events).toEqual([]);

    race.at(P3, PASS_AT + OVERTAKE_PIT_ENTRY_WAIT_MS, { approaching: [3] });
    expect(race.events.map((e) => e.event)).toEqual(["overtake.completed"]);
  });

  it("counts the car as pitted when the confirming tick was missed", () => {
    const race = pitCycleRace(P4);

    race.at(P3, PASS_AT, { approaching: [3] });
    race.at(P3, CONFIRM_AT, { lane: [3] });

    expect(race.events).toEqual([]);
    expect(race.state.pitCycle.burst?.places).toBe(1);
  });
});

describe("diffOvertakes — a second car passed on its approach late in the hold (#1728)", () => {
  it("waits for that car from its own crossing", () => {
    const race = pitCycleRace(P4);
    const p2 = [1, PLAYER_IDX, 2, 3, 4, 5];

    race.at(P3, PASS_AT, { approaching: [3] });
    race.at(p2, PASS_AT + OVERTAKE_PIT_ENTRY_WAIT_MS - 1000, { approaching: [3, 2] });
    race.at(p2, PASS_AT + OVERTAKE_PIT_ENTRY_WAIT_MS, { approaching: [3, 2] });
    expect(race.events).toEqual([]);

    race.at(p2, PASS_AT + OVERTAKE_PIT_ENTRY_WAIT_MS + 1000, { lane: [3, 2], confirmed: [3, 2] });
    expect(race.events).toEqual([]);
    expect(race.state.pitCycle.burst?.places).toBe(2);
  });
});

describe("diffOvertakes — the player on an approach with no entry confirmed (#1728)", () => {
  it("says nothing about a place lost while slowing into the pits, and drops it once the stop is open", () => {
    const race = pitCycleRace(P4);

    race.at(P5, PASS_AT, { approachUnconfirmed: true });
    race.at(P5, CONFIRM_AT + 1000, { approachUnconfirmed: true });
    race.at(P5, CONFIRM_AT + 2000, { onPitRoad: true });

    expect(race.events).toEqual([]);
    expect(race.state.overtakes.pendingLossPos).toBe(-1);
  });

  it("keeps the retirement it saw during a clip: a car released from a tow then is no pass", () => {
    const state = createInitialState();
    const { events, emit } = collect();
    const tick = (order: readonly number[], now: number, over: Record<string, unknown> = {}): void => {
      diffOvertakes(
        state,
        orderTick(order, { classes: ONE_CLASS }),
        PLAYER_IDX,
        true,
        false,
        TRACK_LENGTH_M,
        now,
        emit,
        null,
        over,
      );
    };

    tick(P4, 0);
    tick(P3, PASS_AT, { approachUnconfirmed: true, positionJustReleased: new Set([3]) });
    tick(P3, PASS_AT + 500, { approachUnconfirmed: true });
    tick(P3, CONFIRM_AT);

    expect(events.map((e) => e.data)).toMatchObject([{ fromRetirement: true }]);
  });

  it("keeps a change that was pending, and judges it after a clip", () => {
    const race = pitCycleRace(P4);

    race.at(P5, PASS_AT);
    race.at(P5, CONFIRM_AT, { approachUnconfirmed: true });
    expect(race.events).toEqual([]);

    race.at(P5, CONFIRM_AT + 500);
    expect(race.events.map((e) => e.event)).toEqual(["overtake.lost"]);
  });
});

describe("diffOvertakes — a pit-cycle loss (#943)", () => {
  it("publishes no overtake.lost when a car in the pit lane gets past, and does when that car is on the circuit", () => {
    for (const pitted of [true, false]) {
      const race = pitCycleRace(P4);
      const pits = pitted ? { lane: [4] } : {};

      race.at(P5, 1000, pits);
      race.at(P5, 1000 + OVERTAKE_HOLD_MS, pits);

      expect(
        race.events.map((e) => e.event),
        pitted ? "the car in the pit lane" : "the control, the car on the circuit",
      ).toEqual(pitted ? [] : ["overtake.lost"]);
      // Withheld: nothing was said, so the last position said has not moved.
      expect(race.state.overtakes.lastCalledPosition).toBe(pitted ? 4 : 5);
    }
  });

  it("publishes overtake.lost when one of the cars that got past was racing", () => {
    const race = pitCycleRace(P4);
    const p6 = [1, 2, 3, 4, 5, PLAYER_IDX];

    race.at(p6, 1000, { lane: [4] });
    race.at(p6, 1000 + OVERTAKE_HOLD_MS, { lane: [4] });

    expect(race.events.map((e) => e.event)).toEqual(["overtake.lost"]);
    expect(race.events[0]?.data).toMatchObject({ position: 6, previousPosition: 4 });
  });

  it("takes its places off an open burst", () => {
    const race = raceWithOpenBurst();
    const behindCar4 = [1, 2, 4, PLAYER_IDX, 3, 5];

    // Car 4 comes down the pit lane past the player.
    race.at(behindCar4, 5000, { stall: [3], lane: [4] });
    race.at(behindCar4, 5000 + OVERTAKE_HOLD_MS, { stall: [3], lane: [4] });

    expect(race.state.pitCycle.burst?.places).toBe(0);

    race.at(behindCar4, CONFIRM_AT + PIT_CYCLE_QUIET_MS, { stall: [3], lane: [4] });
    race.at(behindCar4, CONFIRM_AT + PIT_CYCLE_MAX_OPEN_MS, { stall: [3], lane: [4] });

    // The burst netted nothing: it closed silently.
    expect(race.events).toEqual([]);
    expect(race.state.pitCycle.burst).toBeNull();
    expect(race.state.overtakes.lastCalledPosition).toBe(4);
  });

  it.each([
    { name: "inside the learned pit lane", landmarks: PIT_LANE },
    { name: "without landmarks, inside the quiet window", landmarks: null },
  ] satisfies { name: string; landmarks: PitCycleLandmarks | null }[])(
    "nets the burst to zero when the car passed in the pits re-passes while it is open, $name: neither line is said",
    ({ landmarks }) => {
      const race = raceWithOpenBurst(landmarks);

      // Car 3, out of its stall and back on the circuit, comes back past; the player is still in the pits stretch.
      race.at(P4, 6000, { landmarks });
      race.at(P4, 6000 + OVERTAKE_HOLD_MS, { landmarks });

      expect(race.state.pitCycle.burst?.places).toBe(0);

      race.at(P4, CONFIRM_AT + PIT_CYCLE_QUIET_MS, { landmarks, shift: PAST_THE_PITS });
      race.at(P4, CONFIRM_AT + PIT_CYCLE_MAX_OPEN_MS, { landmarks, shift: PAST_THE_PITS });

      expect(race.events).toEqual([]);
      expect(race.state.pitCycle.burst).toBeNull();
      expect(race.state.overtakes.lastCalledPosition).toBe(4);
    },
  );

  it.each([
    { name: "past the learned pit lane", landmarks: PIT_LANE, closeAt: 5000 },
    { name: "on the quiet rule", landmarks: null, closeAt: CONFIRM_AT + PIT_CYCLE_QUIET_MS },
  ] satisfies { name: string; landmarks: PitCycleLandmarks | null; closeAt: number }[])(
    "publishes overtake.lost for a re-pass after the burst announced $name, inside fifteen seconds",
    ({ landmarks, closeAt }) => {
      const race = raceWithOpenBurst(landmarks);
      const past = { landmarks, shift: PAST_THE_PITS };

      // The burst closes and is published: P3.
      race.at(P3, closeAt, past);

      expect(race.events.map((e) => e.event)).toEqual(["position.pittedCarsPassed"]);
      expect(race.state.overtakes.lastCalledPosition).toBe(3);

      // Car 3 comes back past, still inside fifteen seconds of its count.
      race.at(P4, closeAt + 1000, past);
      race.at(P4, closeAt + 1000 + OVERTAKE_HOLD_MS, past);

      expect(closeAt + 1000 - CONFIRM_AT).toBeLessThan(PIT_CYCLE_RECROSS_MS);
      expect(overtakeEvents(race.events).map((e) => e.event)).toEqual(["overtake.lost"]);
      expect(overtakeEvents(race.events)[0]?.data).toMatchObject({ position: 4, previousPosition: 3 });
      expect(race.state.overtakes.lastCalledPosition).toBe(4);
    },
  );

  it.each([
    { name: "just inside fifteen seconds is still the pit cycle", after: PIT_CYCLE_RECROSS_MS - 1, lost: false },
    { name: "at fifteen seconds it is an ordinary overtake.lost", after: PIT_CYCLE_RECROSS_MS, lost: true },
  ])("re-pass by the car passed in the pits, the burst still open: $name", ({ after, lost }) => {
    // The player stays inside the learned pit lane, so the burst stays open.
    const race = raceWithOpenBurst(PIT_LANE);
    const lane = { landmarks: PIT_LANE };

    // Car 3 comes back past `after` ms after it was counted into the gain.
    race.at(P4, CONFIRM_AT + after, lane);
    race.at(P4, CONFIRM_AT + after + OVERTAKE_HOLD_MS, lane);

    expect(race.state.pitCycle.burst).not.toBeNull();
    expect(overtakeEvents(race.events).map((e) => e.event)).toEqual(lost ? ["overtake.lost"] : []);
    expect(race.state.pitCycle.burst?.places).toBe(lost ? 1 : 0);

    if (lost) expect(overtakeEvents(race.events)[0]?.data).toMatchObject({ position: 4, previousPosition: 3 });
  });

  it("judges a loss still pending when the burst closes at its cap as an ordinary one", () => {
    // The player stays inside the learned pit lane, so only the cap closes the burst.
    const race = raceWithOpenBurst(PIT_LANE);
    const lane = { landmarks: PIT_LANE };
    const capAt = CONFIRM_AT + PIT_CYCLE_MAX_OPEN_MS;

    // Car 3 counted into the burst a second before (as by a second pass of it in its box), and then back past: a re-cross, pending.
    race.state.pitCycle.recentMembers.push({ carIdx: 3, time: capAt - 1000 });
    race.at(P4, capAt - 500, lane);
    race.at(P4, capAt, lane);

    // The cap announces the position before the pending loss: P3.
    expect(race.events.map((e) => e.event)).toEqual(["position.pittedCarsPassed"]);
    expect(race.state.pitCycle.pendingLossCrossings.map((c) => c.recross)).toEqual([false]);

    race.at(P4, capAt - 500 + OVERTAKE_HOLD_MS, lane);

    expect(overtakeEvents(race.events).map((e) => e.event)).toEqual(["overtake.lost"]);
  });
});

describe("diffOvertakes — a loss inside a burst counts only what the burst counted (#943)", () => {
  it("takes nothing off the burst for a pit-lane car that gets by while a gain on a pitted car is still in its hold", () => {
    // P4 said; the gain on car 3 in its stall to P3 is in the burst.
    const race = raceWithOpenBurst();

    // Past car 2 in its stall: P2, pending.
    race.at(P2, 5000, { stall: [3, 2] });
    // Inside its hold, car 4 comes down the pit lane past: P3 again, the P2 gain given back.
    const pitLaneCar4Ahead = [1, 4, PLAYER_IDX, 2, 3, 5];

    race.at(pitLaneCar4Ahead, 6000, { stall: [3, 2], lane: [4] });
    race.at(pitLaneCar4Ahead, 6000 + OVERTAKE_HOLD_MS, { stall: [3, 2], lane: [4] });

    // The loss only gave back the uncounted P2: the burst still holds its place.
    expect(race.state.pitCycle.burst?.places).toBe(1);

    race.at(pitLaneCar4Ahead, CONFIRM_AT + PIT_CYCLE_QUIET_MS, { stall: [3, 2] });

    expect(race.events.map((e) => e.data)).toMatchObject([{ places: 1, previousPosition: 4, position: 3 }]);
    expect(race.state.overtakes.lastCalledPosition).toBe(3);
  });

  it("leaves a racing car that took back an unconfirmed gain out of the loss: the pit-lane car alone takes the settled place", () => {
    // P4 said; the gain on car 3 in its stall to P3 is in the burst.
    const race = raceWithOpenBurst();

    // The player passes car 2, racing: P2, pending.
    race.at(P2, 5000, { stall: [3] });
    // Inside its hold, car 2 takes it back and car 4 comes down the pit lane past on the same tick: P4.
    const car2BackCar4Ahead = [1, 2, 4, PLAYER_IDX, 3, 5];

    race.at(car2BackCar4Ahead, 6000, { stall: [3], lane: [4] });

    expect(race.state.pitCycle.pendingLossCrossings.map((c) => c.carIdx)).toEqual([4]);

    race.at(car2BackCar4Ahead, 6000 + OVERTAKE_HOLD_MS, { stall: [3], lane: [4] });

    // Lost to a car in the pit lane: no overtake.lost, and the burst gives its place back.
    expect(overtakeEvents(race.events)).toEqual([]);
    expect(race.state.pitCycle.burst?.places).toBe(0);
  });

  it("takes a member's re-pass off the burst when it comes inside a loss with a racing car", () => {
    // P4 said; the gain on car 3 in its stall to P3 is in the burst.
    const race = raceWithOpenBurst();

    // Car 4, racing, gets past: P4, pending.
    race.at([1, 2, 4, PLAYER_IDX, 3, 5], 5000);
    // Inside its hold, car 3, back on the circuit, comes back past: P5.
    race.at([1, 2, 4, 3, PLAYER_IDX, 5], 6000);
    race.at([1, 2, 4, 3, PLAYER_IDX, 5], 5000 + OVERTAKE_HOLD_MS);

    // A loss with a racing car in it is said; car 3's place comes off the burst.
    expect(race.events.map((e) => e.event)).toEqual(["overtake.lost"]);
    expect(race.events[0]?.data).toMatchObject({ position: 5 });
    expect(race.state.pitCycle.burst?.places).toBe(0);

    race.at([1, 2, 4, 3, PLAYER_IDX, 5], CONFIRM_AT + PIT_CYCLE_QUIET_MS);

    // Netted to nothing: no pitted-cars line.
    expect(race.events.map((e) => e.event)).toEqual(["overtake.lost"]);
  });
});

describe("diffOvertakes — where no pit cycle is counted (#943)", () => {
  const drops: { name: string; tick: PitCycleTick }[] = [
    { name: "a caution", tick: { sessionFlags: Flags.Caution } },
    { name: "a waving yellow", tick: { sessionFlags: Flags.YellowWaving } },
    { name: "the player's pit entry", tick: { onPitRoad: true } },
    { name: "a tick before the green", tick: { sessionState: SessionState.ParadeLaps } },
    { name: "a tick outside a race", tick: { isRace: false } },
  ];

  it.each(drops)("$name drops an open burst silently", ({ tick }) => {
    const race = raceWithOpenBurst();

    expect(race.state.pitCycle.burst).not.toBeNull();
    expect(race.state.pitCycle.recentMembers).toHaveLength(1);

    race.at(P3, 5000, { stall: [3], ...tick });

    expect(race.state.pitCycle).toEqual(createPitCycleState());

    race.at(P3, 6000, { stall: [3] });
    race.at(P3, CONFIRM_AT + PIT_CYCLE_QUIET_MS, { stall: [3] });
    race.at(P3, CONFIRM_AT + PIT_CYCLE_MAX_OPEN_MS, { stall: [3] });

    expect(race.events).toEqual([]);
  });

  it("publishes that burst when nothing drops it (the control)", () => {
    const race = raceWithOpenBurst();

    race.at(P3, 5000, { stall: [3] });
    race.at(P3, 6000, { stall: [3] });
    race.at(P3, CONFIRM_AT + PIT_CYCLE_QUIET_MS, { stall: [3] });

    expect(race.events.map((e) => e.event)).toEqual(["position.pittedCarsPassed"]);
  });

  it.each(drops)("$name drops a pending gain's crossings", ({ tick }) => {
    const race = pitCycleRace(P4);

    race.at(P3, PASS_AT, { stall: [3] });

    expect(race.state.pitCycle.pendingGainCrossings).toEqual([{ carIdx: 3, direction: "gained", cause: "pit" }]);

    race.at(P3, 2000, { stall: [3], ...tick });

    expect(race.state.pitCycle).toEqual(createPitCycleState());
  });

  it("drops the burst when the detection space changes", () => {
    const state = createInitialState();
    const { events, emit } = collect();
    const at = (
      order: readonly number[],
      now: number,
      isMultiClass: boolean | null,
      stall: readonly number[],
    ): readonly ConsumedCrossing[] =>
      diffOvertakes(
        state,
        orderTick(order, { classes: ONE_CLASS }),
        PLAYER_IDX,
        true,
        isMultiClass,
        TRACK_LENGTH_M,
        now,
        emit,
        null,
        { carPitPlaces: pitView(6, stall, []) },
      );

    at(P4, 0, null, []);
    at(P3, PASS_AT, null, [3]);
    at(P3, CONFIRM_AT, null, [3]);

    expect(state.pitCycle.burst).not.toBeNull();

    // Session info parses: the race is multi-class after all.
    at(P3, 5000, true, [3]);

    expect(state.pitCycle).toEqual(createPitCycleState());

    at(P3, CONFIRM_AT + PIT_CYCLE_QUIET_MS, true, [3]);

    expect(events).toEqual([]);
  });

  // The `ends-on-order.test.ts` exemption for `position.pittedCarsPassed` /
  // `pitLane.entered` cites this case by name: `diffPitLane` publishes
  // `pitLane.entered` on the tick `OnPitRoad` turns true, before this stage
  // runs, so the order holds only because this stage publishes nothing on it.
  it("publishes no position.pittedCarsPassed on the tick OnPitRoad turns true (#943)", () => {
    for (const onPitRoad of [false, true]) {
      const race = raceWithOpenBurst();

      // The burst is due: ten quiet seconds have passed since its gain.
      race.at(P3, CONFIRM_AT + PIT_CYCLE_QUIET_MS, { stall: [3], onPitRoad });

      expect(
        race.events.map((e) => e.event),
        onPitRoad ? "on the pit-entry tick" : "the control, off pit road",
      ).toEqual(onPitRoad ? [] : ["position.pittedCarsPassed"]);
    }
  });
});

describe("diffOvertakes — the crossings it returns (#943)", () => {
  it("returns a pit-cycle gain's crossings on the confirmation tick, and nothing on any other", () => {
    const race = pitCycleRace(P4);

    expect(race.at(P4, 500)).toEqual([]);
    expect(race.at(P3, PASS_AT, { stall: [3] })).toEqual([]);
    expect(race.at(P3, PASS_AT + 1, { stall: [3] })).toEqual([]);
    expect(race.at(P3, CONFIRM_AT, { stall: [3] })).toStrictEqual([{ carIdx: 3, direction: "gained", cause: "pit" }]);
    expect(race.at(P3, CONFIRM_AT + 1, { stall: [3] })).toEqual([]);
    expect(race.at(P3, CONFIRM_AT + PIT_CYCLE_QUIET_MS, { stall: [3] })).toEqual([]);
  });

  it("returns an ordinary pass's crossing on the tick overtake.completed is published", () => {
    const race = pitCycleRace(P4);

    expect(race.at(P3, PASS_AT)).toEqual([]);
    expect(race.events).toEqual([]);
    expect(race.at(P3, CONFIRM_AT)).toStrictEqual([{ carIdx: 3, direction: "gained", cause: "racing" }]);
    expect(race.events.map((e) => e.event)).toEqual(["overtake.completed"]);
  });

  it("returns every crossing of a gain past two cars, each with its own cause", () => {
    const race = pitCycleRace(P4);

    race.state.positionFrozen.add(2);
    race.at(P2, PASS_AT, { stall: [3] });

    expect(race.at(P2, CONFIRM_AT, { stall: [3] })).toStrictEqual([
      { carIdx: 2, direction: "gained", cause: "retirement" },
      { carIdx: 3, direction: "gained", cause: "pit" },
    ]);
  });

  it("returns a loss's crossings on its confirmation tick", () => {
    const race = pitCycleRace(P4);

    expect(race.at(P5, 1000, { lane: [4] })).toEqual([]);
    expect(race.at(P5, 1000 + OVERTAKE_HOLD_MS, { lane: [4] })).toStrictEqual([
      { carIdx: 4, direction: "lost", cause: "pit" },
    ]);
  });

  it("returns nothing on a tick the diff stands down", () => {
    const race = pitCycleRace(P4);

    race.at(P3, PASS_AT, { stall: [3] });

    expect(race.at(P3, CONFIRM_AT, { stall: [3], onPitRoad: true })).toEqual([]);
    expect(race.at(P3, CONFIRM_AT + 1, { stall: [3], sessionFlags: Flags.Caution })).toEqual([]);
  });
});

describe("diffOvertakes — pit-cycle edges (#943)", () => {
  it("takes a deeper tick's crossings into the pending gain: a racing pass on top of a pitted car is a pass", () => {
    const race = pitCycleRace(P4);

    race.at(P3, PASS_AT, { stall: [3] });
    // Inside the hold the player also passes car 2, which is racing.
    race.at(P2, PASS_AT + 1000, { stall: [3] });

    expect(race.state.pitCycle.pendingGainCrossings.map((c) => c.cause)).toEqual(["pit", "racing"]);

    race.at(P2, CONFIRM_AT, { stall: [3] });

    expect(race.events.map((e) => e.event)).toEqual(["overtake.completed"]);
    expect(race.events[0]?.data).toMatchObject({ position: 2, previousPosition: 4 });
    expect(race.state.pitCycle.burst).toBeNull();
  });

  it("takes a car that crosses back out of the pending gain: a pitted car is all the gain is left with", () => {
    const race = pitCycleRace(P4);

    // The player passes car 3, racing.
    race.at(P3, PASS_AT);
    // Inside the hold, car 3 comes back past, and the player passes car 2 in its stall: still P3.
    const car3BackCar2Passed = [1, 3, PLAYER_IDX, 2, 4, 5];

    race.at(car3BackCar2Passed, PASS_AT + 1000, { stall: [2] });

    expect(race.state.pitCycle.pendingGainCrossings.map((c) => c.carIdx)).toEqual([2]);

    race.at(car3BackCar2Passed, CONFIRM_AT, { stall: [2] });

    // The gain is the pitted car alone: no "Nice pass".
    expect(overtakeEvents(race.events)).toEqual([]);
    expect(race.state.pitCycle.burst?.places).toBe(1);
  });

  it("takes a car that drops back out of the pending loss: a car in the pit lane is all the loss is left with", () => {
    const race = pitCycleRace(P3);

    // Car 3 passes the player, racing.
    race.at(P4, PASS_AT);
    // Inside the hold, car 3 drops back behind, and car 4 comes down the pit lane past: still P4.
    const car3BackCar4Ahead = [1, 2, 4, PLAYER_IDX, 3, 5];

    race.at(car3BackCar4Ahead, PASS_AT + 1000, { lane: [4] });

    expect(race.state.pitCycle.pendingLossCrossings.map((c) => c.carIdx)).toEqual([4]);

    race.at(car3BackCar4Ahead, CONFIRM_AT, { lane: [4] });

    // Lost to a car in the pit lane only: no overtake.lost.
    expect(overtakeEvents(race.events)).toEqual([]);
  });

  it("forgets a member once its re-pass is taken off: the same car passing again is an overtake.lost", () => {
    // P4 said; the gain on car 3 in its stall to P3 is in the burst (counted at CONFIRM_AT).
    const race = raceWithOpenBurst();

    // Car 3, back on the circuit, re-passes: the burst nets to nothing, said nothing.
    race.at(P4, 5000);
    race.at(P4, 5000 + OVERTAKE_HOLD_MS);

    expect(race.events).toEqual([]);

    // The player passes car 3 on the circuit: a pass.
    race.at(P3, 9000);
    race.at(P3, 9000 + OVERTAKE_HOLD_MS);

    // Car 3 passes again, still inside fifteen seconds of its count: a racing pass, said.
    race.at(P4, 13_000);
    race.at(P4, 13_000 + OVERTAKE_HOLD_MS);

    expect(13_000 - CONFIRM_AT).toBeLessThan(PIT_CYCLE_RECROSS_MS);
    expect(overtakeEvents(race.events).map((e) => e.event)).toEqual(["overtake.completed", "overtake.lost"]);
    expect(race.state.overtakes.lastCalledPosition).toBe(4);
  });

  it("counts a loss that deepens on its confirmation tick once", () => {
    const race = raceWithOpenBurst();
    const behind4 = [1, 2, 4, PLAYER_IDX, 3, 5];
    const behind4And5 = [1, 2, 4, 5, PLAYER_IDX, 3];

    // Three places in the burst, so what the loss takes off it can be read.
    race.state.pitCycle.burst!.places = 3;
    race.at(behind4, 5000, { stall: [3], lane: [4] });
    // On the tick the hold completes car 5 has come down the pit lane past them too.
    race.at(behind4And5, 5000 + OVERTAKE_HOLD_MS, { stall: [3], lane: [4, 5] });

    expect(race.state.pitCycle.burst?.places).toBe(1);
    expect(race.state.overtakes.pendingLossPos).toBe(-1);

    race.at(behind4And5, 5000 + 2 * OVERTAKE_HOLD_MS, { stall: [3], lane: [4, 5] });

    // Still one: no second pending counted the same two places again.
    expect(race.state.pitCycle.burst?.places).toBe(1);
  });

  it("publishes a loss with no crossing recorded as before: a car that joined the order ahead", () => {
    const race = pitCycleRace([1, 2, 3, PLAYER_IDX, 4]);
    const with5 = [1, 2, 3, 5, PLAYER_IDX, 4];

    // Car 5 was unranked on the previous tick, so it is no crossing, whatever the view says.
    race.at(with5, 1000, { lane: [5] });
    race.at(with5, 1000 + OVERTAKE_HOLD_MS, { lane: [5] });

    expect(race.events.map((e) => e.event)).toEqual(["overtake.lost"]);
  });

  it.each([
    { name: "under a caution", tick: { sessionFlags: Flags.Caution } },
    { name: "before the green", tick: { sessionState: SessionState.ParadeLaps } },
  ] satisfies { name: string; tick: PitCycleTick }[])(
    "a tick that does not rank the player $name drops the burst",
    ({ tick }) => {
      const race = raceWithOpenBurst();
      const withoutPlayer = [1, 2, 3, 4, 5];

      race.at(withoutPlayer, 5000, { stall: [3], ...tick });

      expect(race.state.pitCycle).toEqual(createPitCycleState());
    },
  );

  it("keeps the burst over a green-flag tick that does not rank the player", () => {
    const race = raceWithOpenBurst();

    race.at([1, 2, 3, 4, 5], 5000, { stall: [3] });

    expect(race.state.pitCycle.burst?.places).toBe(1);

    race.at(P3, CONFIRM_AT + PIT_CYCLE_QUIET_MS, { stall: [3] });

    expect(race.events.map((e) => e.event)).toEqual(["position.pittedCarsPassed"]);
  });
});

describe("diffOvertakes — ordinary changes while a burst is open (#943, #597)", () => {
  const behindCar4 = [1, 2, 4, PLAYER_IDX, 3, 5];

  it("publishes overtake.lost for a racing car back past to the last position said, and still publishes the burst", () => {
    // P4 said; the pit-cycle gain to P3 is withheld in the burst.
    const race = raceWithOpenBurst();

    expect(race.state.overtakes.lastCalledPosition).toBe(4);

    // Car 4, racing, gets past: back to P4.
    race.at(behindCar4, 5000, { stall: [3] });
    race.at(behindCar4, 5000 + OVERTAKE_HOLD_MS, { stall: [3] });

    expect(race.events.map((e) => e.event)).toEqual(["overtake.lost"]);
    expect(race.events[0]?.data).toMatchObject({ position: 4, previousPosition: 3 });
    expect(race.state.overtakes.lastCalledPosition).toBe(4);
    expect(race.state.pitCycle.burst?.places).toBe(1);

    race.at(behindCar4, CONFIRM_AT + PIT_CYCLE_QUIET_MS, { stall: [3] });

    expect(race.events.map((e) => e.event)).toEqual(["overtake.lost", "position.pittedCarsPassed"]);
    expect(race.events[1]?.data).toMatchObject({ places: 1, previousPosition: 4, position: 4 });
  });

  it("suppresses that same loss as a round trip when no burst is open (the control)", () => {
    const race = pitCycleRace(P4);

    // The same gain on car 3, racing this time, and not yet confirmed: no burst.
    race.at(P3, PASS_AT);
    race.at(P3, PASS_AT + 1000);
    // Car 3 comes back past inside the hold: P4, the last position said.
    race.at(P4, 3000);
    race.at(P4, 3000 + OVERTAKE_HOLD_MS);
    race.at(P4, 3000 + OVERTAKE_HOLD_MS + PIT_CYCLE_QUIET_MS);

    expect(race.state.pitCycle.burst).toBeNull();
    expect(race.events).toEqual([]);
  });

  it("suppresses a racing round trip back to the position the burst will announce", () => {
    // P4 said; the burst holds the gain to P3.
    const race = raceWithOpenBurst();

    // A racing pass of car 2 that does not hold: P2 and back to P3.
    race.at(P2, 5000, { stall: [3] });
    race.at(P3, 6000, { stall: [3] });
    race.at(P3, 6000 + OVERTAKE_HOLD_MS, { stall: [3] });

    // P3 is not the last position said, but it is the one the burst will say: nothing changed.
    expect(race.events).toEqual([]);

    race.at(P3, CONFIRM_AT + PIT_CYCLE_QUIET_MS, { stall: [3] });

    expect(race.events.map((e) => e.event)).toEqual(["position.pittedCarsPassed"]);
  });

  it("keeps the round-trip rule once a pit-cycle loss has netted the burst back to zero", () => {
    const race = raceWithOpenBurst();
    const pastCar4 = [1, 2, PLAYER_IDX, 4, 3, 5];

    // Car 4 comes down the pit lane past the player: the burst is at zero, P4 again.
    race.at(behindCar4, 5000, { stall: [3], lane: [4] });
    race.at(behindCar4, 5000 + OVERTAKE_HOLD_MS, { stall: [3], lane: [4] });

    expect(race.state.pitCycle.burst?.places).toBe(0);

    // A racing pass of car 4 that does not hold: P3 and back to P4, the last position said.
    race.at(pastCar4, 9000, { stall: [3] });
    race.at(behindCar4, 10_000, { stall: [3] });
    race.at(behindCar4, 10_000 + OVERTAKE_HOLD_MS, { stall: [3] });

    expect(race.state.pitCycle.burst).not.toBeNull();
    expect(race.events).toEqual([]);

    race.at(behindCar4, CONFIRM_AT + PIT_CYCLE_QUIET_MS, { stall: [3] });

    expect(race.events).toEqual([]);
  });

  it("measures the round trip in class position in a multi-class race", () => {
    // Even cars are the player's class: P2 in class behind car 2, P3 overall.
    const race = pitCycleRace([2, 1, PLAYER_IDX, 4, 3, 5], { classes: TWO_CLASSES.slice(0, 6), isMultiClass: true });
    const pastCar2 = [1, PLAYER_IDX, 2, 4, 3, 5];
    const behindClassCar4 = [1, 4, PLAYER_IDX, 2, 3, 5];

    // Past car 2 in its stall: P1 in class, withheld; class P2 is the last position said.
    race.at(pastCar2, PASS_AT, { stall: [2] });
    race.at(pastCar2, CONFIRM_AT, { stall: [2] });

    expect(race.events).toEqual([]);
    expect(race.state.overtakes.lastCalledPosition).toBe(2);
    expect(race.state.pitCycle.burst?.places).toBe(1);

    // Car 4, of the player's class and racing, gets past: class P2 again, P3 overall.
    race.at(behindClassCar4, 5000, { stall: [2] });
    race.at(behindClassCar4, 5000 + OVERTAKE_HOLD_MS, { stall: [2] });

    expect(race.events.map((e) => e.event)).toEqual(["overtake.lost"]);
    expect(race.events[0]?.data).toMatchObject({
      position: 3,
      previousPosition: 2,
      classPosition: 2,
      previousClassPosition: 1,
      isMultiClass: true,
    });

    race.at(behindClassCar4, CONFIRM_AT + PIT_CYCLE_QUIET_MS, { stall: [2] });

    expect(race.events.map((e) => e.event)).toEqual(["overtake.lost", "position.pittedCarsPassed"]);
    expect(race.events[1]?.data).toMatchObject({ places: 1, previousClassPosition: 2, classPosition: 2 });
  });

  it("measures a racing loss from the position a two-place burst will announce", () => {
    // Two places in the burst (P2), P4 the last position said: the burst will announce P2.
    const race = pitCycleRace(P4);

    race.at(P2, PASS_AT, { stall: [3, 2] });
    race.at(P2, CONFIRM_AT, { stall: [3, 2] });

    expect(race.state.pitCycle.burst?.places).toBe(2);

    // Cars 4 and 5, racing, get past: P4, the last position said, but two
    // places down on what the burst will announce, so it is a loss and is said.
    const backToP4 = [1, 4, 5, PLAYER_IDX, 2, 3];

    race.at(backToP4, 5000, { stall: [3, 2] });
    race.at(backToP4, 5000 + OVERTAKE_HOLD_MS, { stall: [3, 2] });

    expect(race.events.map((e) => e.event)).toEqual(["overtake.lost"]);
    expect(race.events[0]?.data).toMatchObject({ position: 4, previousPosition: 2 });
    expect(race.state.overtakes.lastCalledPosition).toBe(4);
  });

  it("suppresses a racing pass back to the last position said while a burst netted below zero is open: it will announce nothing", () => {
    const race = raceWithOpenBurst();
    const p5 = [1, 2, 4, 5, PLAYER_IDX, 3];
    const p4 = [1, 2, 4, PLAYER_IDX, 5, 3];

    // Cars 4 and 5 come down the pit lane past the player: P5, withheld, the burst at minus one.
    race.at(p5, 5000, { stall: [3], lane: [4, 5] });
    race.at(p5, 5000 + OVERTAKE_HOLD_MS, { stall: [3], lane: [4, 5] });

    expect(race.events).toEqual([]);
    expect(race.state.pitCycle.burst?.places).toBe(-1);

    // Car 5, back on the circuit, is passed on the road: P4, the last position said.
    race.at(p4, 9000, { stall: [3] });
    race.at(p4, 9000 + OVERTAKE_HOLD_MS, { stall: [3] });

    expect(race.events).toEqual([]);

    // The burst closes silently: P4 said, P4 now.
    race.at(p4, CONFIRM_AT + PIT_CYCLE_QUIET_MS, { stall: [3] });

    expect(race.state.pitCycle.burst).toBeNull();
    expect(race.events).toEqual([]);
  });

  it("measures a second ordinary pass from the position the first one said, not less the burst's places again", () => {
    // P4 said; the burst holds the gain to P3.
    const race = raceWithOpenBurst();
    const p1 = [PLAYER_IDX, 1, 2, 3, 4, 5];

    // Car 2, racing, is passed: P2, said, its readout the burst's place included.
    race.at(P2, 5000, { stall: [3] });
    race.at(P2, 5000 + OVERTAKE_HOLD_MS, { stall: [3] });

    expect(race.events.map((e) => e.event)).toEqual(["overtake.completed"]);
    expect(race.state.overtakes.lastCalledPosition).toBe(2);

    // Car 1, racing, is passed: P1, a place up on P2, said.
    race.at(p1, 10_000, { stall: [3] });
    race.at(p1, 10_000 + OVERTAKE_HOLD_MS, { stall: [3] });

    expect(race.events.map((e) => e.event)).toEqual(["overtake.completed", "overtake.completed"]);
    expect(race.events[1]?.data).toMatchObject({ position: 1, previousPosition: 2 });

    race.at(p1, 10_000 + OVERTAKE_HOLD_MS + PIT_CYCLE_QUIET_MS, { stall: [3] });

    expect(race.events.map((e) => e.event)).toEqual([
      "overtake.completed",
      "overtake.completed",
      "position.pittedCarsPassed",
    ]);
  });

  it('announces a second real pass inside a burst: P10 said, burst +1, "Nice pass, P8", then P7', () => {
    // Twelve cars: the player (0) P10 behind cars 1 to 9.
    const behind = (ahead: number): number[] => [
      ...Array.from({ length: ahead }, (_, i) => i + 1),
      PLAYER_IDX,
      ...Array.from({ length: 11 - ahead }, (_, i) => ahead + i + 1),
    ];
    const race = pitCycleRace(behind(9), { classes: new Array<number>(12).fill(CLASS_A) });

    // Past car 9 in its stall: P9, withheld in the burst.
    race.at(behind(8), PASS_AT, { stall: [9] });
    race.at(behind(8), CONFIRM_AT, { stall: [9] });

    expect(race.events).toEqual([]);
    expect(race.state.pitCycle.burst?.places).toBe(1);

    // Car 8, racing: "Nice pass", P8.
    race.at(behind(7), 5000, { stall: [9] });
    race.at(behind(7), 5000 + OVERTAKE_HOLD_MS, { stall: [9] });

    expect(race.events.map((e) => e.event)).toEqual(["overtake.completed"]);
    expect(race.events[0]?.data).toMatchObject({ position: 8, previousPosition: 9 });

    // Car 7, racing: P7 is a place up on the P8 just said, and is announced.
    race.at(behind(6), 9000, { stall: [9] });
    race.at(behind(6), 9000 + OVERTAKE_HOLD_MS, { stall: [9] });

    expect(race.events.map((e) => e.event)).toEqual(["overtake.completed", "overtake.completed"]);
    expect(race.events[1]?.data).toMatchObject({ position: 7, previousPosition: 8 });
  });

  it("measures a racing pass back from a loss said while the burst is open from that loss's position", () => {
    // P4 said; the burst holds the gain to P3.
    const race = raceWithOpenBurst();
    const behindCar4 = [1, 2, 4, PLAYER_IDX, 3, 5];

    // Car 4, racing, gets past: P4, said.
    race.at(behindCar4, 5000, { stall: [3] });
    race.at(behindCar4, 5000 + OVERTAKE_HOLD_MS, { stall: [3] });
    // And is passed back on the road: P3, a place up on the P4 just said.
    race.at(P3, 9000, { stall: [3] });
    race.at(P3, 9000 + OVERTAKE_HOLD_MS, { stall: [3] });

    expect(race.events.map((e) => e.event)).toEqual(["overtake.lost", "overtake.completed"]);
    expect(race.events[1]?.data).toMatchObject({ position: 3, previousPosition: 4 });
  });

  it("suppresses that same pass as a round trip when no burst is open (the control)", () => {
    const race = pitCycleRace(P4);

    // Car 4, in the pit lane, gets past: a pit-cycle loss with no burst, P4 still the last position said.
    race.at(P5, 1000, { lane: [4] });
    race.at(P5, 1000 + OVERTAKE_HOLD_MS, { lane: [4] });
    // Car 4, back on the circuit, is passed on the road: back to P4.
    race.at(P4, 6000);
    race.at(P4, 6000 + OVERTAKE_HOLD_MS);

    expect(race.state.pitCycle.burst).toBeNull();
    expect(race.events).toEqual([]);
  });
});

describe("diffOvertakes — a gain after a loss given back counts only what nothing counted (#943)", () => {
  // P4 said. Car 4 comes past from the pit lane (P5, pending), and inside that
  // loss's hold the player passes it back and car 3 in its stall: P3.
  const P5_CAR4_BY = [1, 2, 3, 4, PLAYER_IDX, 5];

  it("adds the one place made from P4 to the burst, not two from P5, and announces P4 to P3", () => {
    const race = pitCycleRace(P4);

    race.at(P5_CAR4_BY, 1000, { lane: [4] });
    race.at(P3, 2000, { lane: [4], stall: [3] });
    race.at(P3, 2000 + OVERTAKE_HOLD_MS, { lane: [4], stall: [3] });

    expect(race.state.pitCycle.burst).toMatchObject({ places: 1, withheld: 1, previousPosition: 4 });

    race.at(P3, 2000 + OVERTAKE_HOLD_MS + PIT_CYCLE_QUIET_MS, { stall: [3] });

    expect(race.events.map((e) => e.event)).toEqual(["position.pittedCarsPassed"]);
    expect(race.events[0]?.data).toMatchObject({ places: 1, previousPosition: 4, position: 3 });
  });

  it("counts a car that took a racing place and was passed back as no part of the gain: a pit-cycle gain, not a pass", () => {
    const race = pitCycleRace(P4);

    // Car 4 gets by on the circuit this time.
    race.at(P5_CAR4_BY, 1000);
    race.at(P3, 2000, { stall: [3] });
    race.at(P3, 2000 + OVERTAKE_HOLD_MS, { stall: [3] });

    expect(overtakeEvents(race.events)).toEqual([]);
    expect(race.state.pitCycle.burst).toMatchObject({ places: 1, previousPosition: 4 });
  });

  it("carries the settled position through a gain given back in turn: the loss after it takes its place off the burst", () => {
    // P4 said, P3 in the burst (car 3 in its stall).
    const race = raceWithOpenBurst();
    const pits = { lane: [4], stall: [3, 2] };

    // Car 4 by from the pit lane: P4, pending loss from P3.
    race.at([1, 2, 4, PLAYER_IDX, 3, 5], 5000, pits);
    // Car 4 passed back, and car 2 in its stall: P2, the loss given back, a gain pending from P3.
    race.at([1, PLAYER_IDX, 2, 4, 3, 5], 6000, pits);
    // Car 2 back past: P3, that gain given back, a loss pending from the settled P3.
    race.at([1, 2, PLAYER_IDX, 4, 3, 5], 7000, pits);
    // Car 4 by again: P4, a place lost from the settled P3.
    race.at([1, 2, 4, PLAYER_IDX, 3, 5], 8000, pits);
    race.at([1, 2, 4, PLAYER_IDX, 3, 5], 7000 + OVERTAKE_HOLD_MS, pits);

    expect(race.state.pitCycle.burst?.places).toBe(0);

    race.at([1, 2, 4, PLAYER_IDX, 3, 5], CONFIRM_AT + PIT_CYCLE_QUIET_MS + 10_000, pits);

    expect(pittedEvents(race.events)).toEqual([]);
  });

  it("carries the settled position through a loss given back in turn: the gain after it counts from it", () => {
    // P4 said. Past car 3 in its stall: P3, pending from P4.
    const race = pitCycleRace(P4);
    const pits = { lane: [4], stall: [3, 2] };

    race.at(P3, 1000, pits);
    // Car 4 by from the pit lane: P4, that gain given back, a loss pending from the settled P4.
    race.at([1, 2, 4, PLAYER_IDX, 3, 5], 2000, pits);
    // Car 4 passed back, and car 2 in its stall: P2, the loss given back, a gain pending from P4.
    race.at([1, PLAYER_IDX, 2, 4, 3, 5], 3000, pits);
    race.at([1, PLAYER_IDX, 2, 4, 3, 5], 3000 + OVERTAKE_HOLD_MS, pits);

    expect(race.state.pitCycle.burst).toMatchObject({ places: 2, previousPosition: 4 });
  });

  it.each([
    {
      reversal: "a loss reversed into a pending gain (the gain's ceiling)",
      // Car 4 by from the pit lane (P4), then passed back with car 2 in its stall (P2): a gain pending from the settled P3.
      orders: [
        [1, 2, 4, PLAYER_IDX, 3, 5],
        [1, PLAYER_IDX, 2, 4, 3, 5],
      ],
    },
    {
      reversal: "a gain reversed into a pending loss (the loss's floor)",
      // Past car 2 in its stall (P2), then car 2 back and car 4 by from the pit lane (P4): a loss pending from the settled P3.
      orders: [
        [1, PLAYER_IDX, 2, 3, 4, 5],
        [1, 2, 4, PLAYER_IDX, 3, 5],
      ],
    },
  ])("announces the settled position when the cap closes the burst on $reversal", ({ orders }) => {
    // P4 said, P3 in the burst; the player stays inside the learned pit lane, so only the cap closes it.
    const race = raceWithOpenBurst(PIT_LANE);
    const pits = { lane: [4], stall: [3, 2], landmarks: PIT_LANE };
    const capAt = CONFIRM_AT + PIT_CYCLE_MAX_OPEN_MS;

    race.at(orders[0] ?? [], capAt - 2000, pits);
    race.at(orders[1] ?? [], capAt - 1000, pits);
    race.at(orders[1] ?? [], capAt, pits);

    expect(pittedEvents(race.events).map((e) => e.data)).toMatchObject([
      { places: 1, previousPosition: 4, position: 3 },
    ]);
  });

  it("forgets the ceiling and the returned cars when the gain closes", () => {
    const race = pitCycleRace(P4);

    race.at(P5_CAR4_BY, 1000, { lane: [4] });
    race.at(P3, 2000, { lane: [4], stall: [3] });

    expect(race.state.pitCycle.pendingGainCeiling).toEqual({ previousPosition: 4, previousClassPosition: 4 });
    expect(race.state.pitCycle.pendingGainReturnedCars).toEqual([4]);

    race.at(P3, 2000 + OVERTAKE_HOLD_MS, { lane: [4], stall: [3] });

    expect(race.state.pitCycle.pendingGainCeiling).toBeNull();
    expect(race.state.pitCycle.pendingGainReturnedCars).toEqual([]);
  });
});

describe("the pitCycle slice (#943)", () => {
  it("starts empty, as the replay wipe's fresh state does", () => {
    expect(createInitialState().pitCycle).toEqual({
      pendingGainCrossings: [],
      pendingLossCrossings: [],
      pendingLossFloor: null,
      pendingLossReturnedCars: [],
      pendingGainCeiling: null,
      pendingGainReturnedCars: [],
      recentMembers: [],
      burst: null,
    });
    expect(createInitialState().pitCycle).toEqual(createPitCycleState());
  });
});
