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
import type { CarPitPlace } from "@iracedeck/race-model";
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
import type { CarPitPlaceTick } from "./car-pit-place.js";
import type { Crossing } from "./crossing-cause.js";
import {
  diffOvertakes as diffOvertakesOnSlice,
  OVERTAKE_HOLD_MS,
  OVERTAKE_MAX_JUMP,
  type OvertakeTickValues,
  PIT_CYCLE_MAX_OPEN_MS,
  PIT_CYCLE_QUIET_MS,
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
): readonly Crossing[] {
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
      paceCars: new Set(),
      orderSource: "live",
      startGrid: null,
      heldForPitStop: false,
      approachUnconfirmed: false,
      pitEntryWaitMs: PIT_ENTRY_WAIT_MS,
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

/** `pitEntryConfirmWaitS`, at a track nobody clips. */
const PIT_ENTRY_WAIT_MS = 10_000;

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

    for (const [paceCars, publishes] of [
      [new Set([10]), true],
      [new Set<number>(), false],
    ] as const) {
      const { events, at } = multiClassRace([2, 1, 4, 0, 10, 3, 5, 7, 6, 9, 8], { defaults: { classes } });

      at(passed, 100, { pct: { 10: 0.845 } }, { paceCars });
      at(passed, 100 + OVERTAKE_HOLD_MS, { pct: { 10: 0.845 } }, { paceCars });

      const fires = overtakeEvents(events);
      expect(fires, `pace cars ${[...paceCars].join()}`).toHaveLength(publishes ? 1 : 0);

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
      const view = stepStartGrid(startGrid, t, gridOrder, source, new Set());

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
      const view = stepStartGrid(startGrid, t, positions, "live", new Set());

      diffOvertakes(state, t, PLAYER_IDX, true, isMultiClass, TRACK_LENGTH_M, now, emit, positions, {
        orderSource: "live",
        startGrid: view,
        ...extra,
      });
    };

    /** The start-grid view as the step would hand it on this tick. */
    const view = (): StartGridView | null => stepStartGrid(startGrid, {} as TelemetryData, [], "live", new Set());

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
    // What a pit crossing right after the green would be measured from (#1990).
    expect(state.pitCycle.settled).toMatchObject({ position: 5, order: state.overtakes.previousOrder });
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
    { name: "the pace car's index is known", paceCars: new Set([1]), flagged: false },
    { name: "no pace car is known (control)", paceCars: new Set<number>(), flagged: true },
  ])(
    "never counts a frozen pace car the player crossed, by its index, without CarIdxClass to screen it: $name",
    ({ paceCars, flagged }) => {
      // Single-class, no CarIdxClass: the class screen passes every car, so
      // only the index can leave the pace car (car 1) out (#933).
      const result = crossHeldCarAhead(undefined, false, { paceCars });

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
  /** Of {@link stall} and {@link lane}, the cars out of the world, last seen there. */
  outOfWorld?: readonly number[];
  /** A last edit to the tick's telemetry. */
  mutate?: (t: TelemetryData) => void;
};

function pitView(
  carCount: number,
  stall: readonly number[],
  lane: readonly number[],
  outOfWorld: readonly number[] = [],
): CarPitPlaceTick {
  const places = Array.from({ length: carCount }, (_, carIdx): CarPitPlace =>
    stall.includes(carIdx) ? "stall" : lane.includes(carIdx) ? "pitLane" : "circuit",
  );

  return {
    current: places.map((place, carIdx) => (outOfWorld.includes(carIdx) ? null : place)),
    previous: places,
    approaching: [],
    confirmed: [],
    clipped: [],
  };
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
  at: (order: readonly number[], now: number, tick?: PitCycleTick) => readonly Crossing[];
} {
  const state = createInitialState();
  const { events, emit } = collect();
  const classes = opts.classes ?? ONE_CLASS;
  const at = (order: readonly number[], now: number, o: PitCycleTick = {}): readonly Crossing[] => {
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
                ...pitView(classes.length, o.stall ?? [], o.lane ?? [], o.outOfWorld),
                approaching: o.approaching ?? [],
                confirmed: o.confirmed ?? [],
              },
        approachUnconfirmed: o.approachUnconfirmed ?? false,
        pitEntryWaitMs: PIT_ENTRY_WAIT_MS,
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

/** When the player drives past car 3's stall, and when that change has held. */
const PASS_AT = 1000;
const HELD_AT = PASS_AT + OVERTAKE_HOLD_MS;
/** Without landmarks, when the window {@link raceBesideThePits} opens may close: ten quiet seconds after the pass. */
const QUIET_AT = PASS_AT + PIT_CYCLE_QUIET_MS;
/** When that window's cap closes it. */
const CAP_AT = PASS_AT + PIT_CYCLE_MAX_OPEN_MS;

/** P4 settled, then past car 3 in its stall: P3, the quiet window open since {@link PASS_AT} and the order held. */
function raceBesideThePits(landmarks: PitCycleLandmarks | null = null): ReturnType<typeof pitCycleRace> {
  const race = pitCycleRace(P4);

  race.at(P3, PASS_AT, { stall: [3], landmarks });
  race.at(P3, HELD_AT, { stall: [3], landmarks });

  return race;
}

const names = (events: PendingEvent[]): string[] => events.map((e) => e.event);

/** P3 past car 3, car 4 right behind the player on the road. */
const CAR4_BEHIND = [1, 2, PLAYER_IDX, 4, 3, 5] as const;
/** P4 with car 4 past the player and the player past car 3. */
const CAR4_FOR_CAR3 = [1, 2, 4, PLAYER_IDX, 3, 5] as const;

describe("diffOvertakes — the quiet window opens (#1990)", () => {
  it.each([
    { name: "a car in its stall passed", order: P3, pits: { stall: [3] } },
    { name: "a car in the pit lane passed", order: P3, pits: { lane: [3] } },
    { name: "a car in the pit lane getting past", order: P5, pits: { lane: [4] } },
    {
      name: "a pitted car passed as a racing one gets past, the position unchanged",
      order: CAR4_FOR_CAR3,
      pits: { stall: [3] },
    },
  ] satisfies { name: string; order: readonly number[]; pits: PitCycleTick }[])("on $name", ({ order, pits }) => {
    const race = pitCycleRace(P4);

    race.at(order, PASS_AT, pits);

    expect(race.state.pitCycle.window).toMatchObject({ openedAt: PASS_AT });
    expect(race.state.pitCycle.settled).toMatchObject({ position: 4, classPosition: 4 });

    race.at(order, HELD_AT, pits);

    expect(race.events).toEqual([]);
  });

  it.each([
    { name: "a racing car passed", tick: {} },
    { name: "a car in its stall passed without the tracker's view", tick: { stall: [3], view: null } },
  ] satisfies { name: string; tick: PitCycleTick }[])("not on $name: an ordinary pass", ({ tick }) => {
    const race = pitCycleRace(P4);

    race.at(P3, PASS_AT, tick);

    expect(race.state.pitCycle.window).toBeNull();

    race.at(P3, HELD_AT, tick);

    expect(names(race.events)).toEqual(["overtake.completed"]);
  });

  it("not on a car that left the order: no crossing, so a gain as before", () => {
    const race = pitCycleRace(P4);
    const without3 = [1, 2, PLAYER_IDX, 4, 5];

    race.at(without3, PASS_AT, { stall: [3] });
    race.at(without3, HELD_AT, { stall: [3] });

    expect(names(race.events)).toEqual(["overtake.completed"]);
  });

  it("not on a car that joined the order ahead: a loss as before", () => {
    const race = pitCycleRace([1, 2, 3, PLAYER_IDX, 4]);
    const with5 = [1, 2, 3, 5, PLAYER_IDX, 4];

    race.at(with5, PASS_AT, { lane: [5] });
    race.at(with5, HELD_AT, { lane: [5] });

    expect(names(race.events)).toEqual(["overtake.lost"]);
  });

  it("not on a pitted car of another class in a multi-class race", () => {
    const race = pitCycleRace([2, 1, PLAYER_IDX, 4, 3, 5], { classes: TWO_CLASSES.slice(0, 6), isMultiClass: true });

    race.at([2, PLAYER_IDX, 1, 4, 3, 5], PASS_AT, { stall: [1] });

    expect(race.state.pitCycle.window).toBeNull();

    race.at([2, PLAYER_IDX, 1, 4, 3, 5], QUIET_AT, { stall: [1] });

    expect(race.events).toEqual([]);
  });

  it("not on a lapped car in its stall, and does for the same car on the player's lap", () => {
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
      race.at(P4, HELD_AT, { stall: [5], mutate: car5(0.78) });
      race.at(P4, QUIET_AT, { stall: [5], mutate: car5(0.78) });

      expect(names(race.events), lapped ? "the lapped car" : "the control, the car on the player's lap").toEqual(
        lapped ? [] : ["position.pittedCarsPassed"],
      );
    }
  });

  it("folds in a gain still pending: the reference is the position before it", () => {
    const race = pitCycleRace(P4);

    // A racing pass of car 3, and inside its hold past car 2 in its stall.
    race.at(P3, PASS_AT);
    race.at(P2, PASS_AT + 1000, { stall: [2] });

    expect(race.state.overtakes.pendingGainPos).toBe(-1);
    expect(race.state.pitCycle.settled).toMatchObject({ position: 4 });

    race.at(P2, HELD_AT, { stall: [2] });

    expect(race.events).toEqual([]);

    race.at(P2, PASS_AT + 1000 + PIT_CYCLE_QUIET_MS, { stall: [2] });

    expect(names(race.events)).toEqual(["overtake.completed"]);
    expect(race.events[0]?.data).toMatchObject({ position: 2, previousPosition: 4 });
  });

  it("folds in a gain on a held car still pending: it rides along with the pitted one", () => {
    const race = pitCycleRace(P4);

    race.state.positionFrozen.add(3);
    race.at(P3, PASS_AT);
    race.at(P2, PASS_AT + 1000, { stall: [2] });
    race.at(P2, PASS_AT + 1000 + PIT_CYCLE_QUIET_MS, { stall: [2] });

    expect(race.events.map((e) => e.data)).toMatchObject([{ places: 2, previousPosition: 4, position: 2 }]);
  });

  it("measures from the settled position when the pending change opened on one given back", () => {
    const race = pitCycleRace(P4);

    // Car 3 passed on the road and back with car 4 past too: P5, a loss pending from the transient P3.
    race.at(P3, PASS_AT);
    race.at(P5, 2000);
    // Car 4 passed again, and car 3 in its stall: P3, one place up on the settled P4.
    race.at(P3, 3000, { stall: [3] });

    expect(race.state.pitCycle.settled).toMatchObject({ position: 4 });

    race.at(P3, 3000 + PIT_CYCLE_QUIET_MS, { stall: [3] });

    // Car 4 ended where it began, so its racing crossings make this no pass.
    expect(names(race.events)).toEqual(["position.pittedCarsPassed"]);
    expect(race.events[0]?.data).toMatchObject({ places: 1, previousPosition: 4, position: 3 });
  });
});

describe("diffOvertakes — one comparison past the pits (#1990)", () => {
  it("says two boxes and one car back past as one plural line, with no loss line", () => {
    // P4 heard; car 3's box is already passed (P3). Then two more boxes, P1,
    // and car 1 comes straight back past: P2.
    const race = raceBesideThePits(PIT_LANE);
    const lane = { landmarks: PIT_LANE };
    const p1 = [PLAYER_IDX, 1, 2, 3, 4, 5];

    race.at(p1, 5000, { stall: [1, 2, 3], ...lane });
    race.at(P2, 6000, { stall: [2, 3], ...lane });
    race.at(P2, 6000 + OVERTAKE_HOLD_MS, { stall: [2, 3], ...lane });

    expect(race.events).toEqual([]);

    race.at(P2, 10_000, { stall: [2, 3], ...lane, shift: PAST_THE_PITS });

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

    // One line per pass of the pits: nothing more afterwards.
    race.at(P2, 20_000, { stall: [2, 3], ...lane });
    race.at(P2, 120_000, { stall: [2, 3], ...lane, shift: PAST_THE_PITS });

    expect(race.events).toHaveLength(1);
  });

  it("says nothing when two cars from the pit lane get past and the player ends net level (the mirror)", () => {
    const race = raceBesideThePits();
    const p5 = [1, 2, 4, 5, PLAYER_IDX, 3];
    const p4 = [1, 2, 4, PLAYER_IDX, 5, 3];

    race.at(p5, 5000, { stall: [3], lane: [4, 5] });
    race.at(p4, 6000, { stall: [3] });

    for (let now = 7000; now <= 100_000; now += 1000) race.at(p4, now, { stall: [3] });

    expect(race.events).toEqual([]);
    expect(race.state.pitCycle.window).toBeNull();
  });

  it("announces a real pass after a silent pit-lane loss and two pitted-car gains (#1942)", () => {
    // P5 heard, behind cars 1 to 4 of seven.
    const p5 = [1, 2, 3, 4, PLAYER_IDX, 5, 6];
    const race = pitCycleRace(p5, { classes: new Array<number>(7).fill(CLASS_A) });
    const p6 = [1, 2, 3, 4, 5, PLAYER_IDX, 6];
    const p4 = [1, 2, 5, PLAYER_IDX, 3, 4, 6];
    const p3 = [1, 2, PLAYER_IDX, 5, 3, 4, 6];

    // Car 5 gets by in the pit lane: silent.
    race.at(p6, PASS_AT, { lane: [5] });
    race.at(p6, QUIET_AT, { lane: [5] });

    expect(race.events).toEqual([]);
    expect(race.state.overtakes.lastCalledPosition).toBe(6);

    // Two boxes inside one hold: P4.
    race.at(p4, 20_000, { stall: [3, 4] });
    race.at(p4, 20_000 + PIT_CYCLE_QUIET_MS, { stall: [3, 4] });

    expect(race.events.map((e) => e.data)).toMatchObject([{ places: 2, previousPosition: 6, position: 4 }]);

    // Car 5 passed on the road: a real pass, said.
    race.at(p3, 40_000);
    race.at(p3, 40_000 + OVERTAKE_HOLD_MS);

    expect(names(race.events)).toEqual(["position.pittedCarsPassed", "overtake.completed"]);
    expect(race.events[1]?.data).toMatchObject({ position: 3, previousPosition: 4 });
  });

  it("announces that pass when it comes inside the window too (#1942)", () => {
    const race = pitCycleRace([1, 2, 3, 4, PLAYER_IDX, 5, 6], { classes: new Array<number>(7).fill(CLASS_A) });
    const p4 = [1, 2, 5, PLAYER_IDX, 3, 4, 6];
    const p3 = [1, 5, PLAYER_IDX, 2, 3, 4, 6];

    race.at([1, 2, 3, 4, 5, PLAYER_IDX, 6], 1000, { lane: [5] });
    race.at(p4, 5000, { stall: [3, 4] });
    // Car 2, racing.
    race.at(p3, 9000, { stall: [3, 4] });
    race.at(p3, 9000 + PIT_CYCLE_QUIET_MS, { stall: [3, 4] });

    expect(names(race.events)).toEqual(["overtake.completed"]);
    expect(race.events[0]?.data).toMatchObject({ position: 3, previousPosition: 5 });
  });

  it("follows a silent loss with the reference: passing that car back on the road is a pass", () => {
    const race = pitCycleRace(P4);

    race.at(P5, 1000, { lane: [4] });
    race.at(P5, 1000 + PIT_CYCLE_QUIET_MS);

    expect(race.events).toEqual([]);

    race.at(P4, 20_000);
    race.at(P4, 20_000 + OVERTAKE_HOLD_MS);

    expect(names(race.events)).toEqual(["overtake.completed"]);
    expect(race.events[0]?.data).toMatchObject({ position: 4, previousPosition: 5 });
  });

  it("says a racing pass made inside the window as one pass, past the pits", () => {
    const race = raceBesideThePits(PIT_LANE);

    // Car 2, racing.
    race.at(P2, 5000, { stall: [3], landmarks: PIT_LANE });
    race.at(P2, 5000 + OVERTAKE_HOLD_MS, { stall: [3], landmarks: PIT_LANE });

    expect(race.events).toEqual([]);

    race.at(P2, 9000, { stall: [3], landmarks: PIT_LANE, shift: PAST_THE_PITS });

    expect(race.events).toEqual([
      {
        event: "overtake.completed",
        data: {
          carIdx: PLAYER_IDX,
          sustained: 4000,
          position: 2,
          previousPosition: 4,
          previousClassPosition: 4,
          classPosition: 2,
          isMultiClass: false,
          isLeader: false,
          gapBehindMeters: expect.closeTo(50, 1),
        },
      },
    ]);
    expect(race.state.overtakes.lastCalledPosition).toBe(2);
  });

  it("flags fromRetirement on that pass when a held car is among those passed", () => {
    const race = pitCycleRace([1, 2, 3, 4, PLAYER_IDX, 5]);
    const p2 = [1, PLAYER_IDX, 2, 3, 4, 5];

    race.state.positionFrozen.add(2);
    race.at(p2, PASS_AT, { stall: [4] });
    race.at(p2, QUIET_AT, { stall: [4] });

    // Car 3 racing, car 4 pitted, car 2 held.
    expect(names(race.events)).toEqual(["overtake.completed"]);
    expect(race.events[0]?.data).toMatchObject({ position: 2, previousPosition: 5, fromRetirement: true });
  });

  it("flags it too when that car's driver left it in its box, so its crossing was in the pits", () => {
    const race = pitCycleRace(P4);

    race.state.positionFrozen.add(3);
    // Car 3 is out of the world, last seen in its stall; car 2 is racing.
    const gone = {
      stall: [3],
      mutate: (t: TelemetryData): void => {
        (t.CarIdxTrackSurface as number[])[3] = TrkLoc.NotInWorld;
      },
      outOfWorld: [3],
    };

    race.at(P2, PASS_AT, gone);
    race.at(P2, QUIET_AT, gone);

    expect(names(race.events)).toEqual(["overtake.completed"]);
    expect(race.events[0]?.data).toMatchObject({ position: 2, fromRetirement: true });
  });

  it("says a gain left with a held car alone as a retirement, not as a pitted car passed", () => {
    const race = pitCycleRace(P4);

    race.state.positionFrozen.add(2);
    // Past car 3 in its stall and car 2 held; car 3 comes back past.
    race.at(P2, PASS_AT, { stall: [3] });
    race.at([1, 3, PLAYER_IDX, 2, 4, 5], 5000);
    race.at([1, 3, PLAYER_IDX, 2, 4, 5], QUIET_AT);

    expect(names(race.events)).toEqual(["overtake.completed"]);
    expect(race.events[0]?.data).toMatchObject({ position: 3, previousPosition: 4, fromRetirement: true });
  });

  it("says a net loss with a racing car in it as one loss, and never the gain before it", () => {
    const race = raceBesideThePits();
    // Cars 4 and 5, racing, get past: P5.
    const p5 = [1, 2, 4, 5, PLAYER_IDX, 3];

    race.at(p5, 5000, { stall: [3] });
    race.at(p5, 5000 + OVERTAKE_HOLD_MS, { stall: [3] });

    expect(race.events).toEqual([]);

    race.at(p5, QUIET_AT, { stall: [3] });

    expect(race.events).toEqual([
      {
        event: "overtake.lost",
        data: {
          carIdx: PLAYER_IDX,
          sustained: QUIET_AT - 5000,
          position: 5,
          previousPosition: 4,
          previousClassPosition: 4,
          classPosition: 5,
          isMultiClass: false,
          gapAheadMeters: expect.closeTo(50, 1),
        },
      },
    ]);
    expect(race.state.overtakes.lastCalledPosition).toBe(5);
  });

  it("says nothing for a net loss to a car from the pit lane, though a racing car swapped inside the window", () => {
    const race = pitCycleRace(P4);
    const p6 = [1, 2, 3, 4, 5, PLAYER_IDX];

    // Car 4 from the pit lane and car 5 racing get past; car 5 is passed back.
    race.at(p6, 1000, { lane: [4] });
    race.at(P5, 5000);
    race.at(P5, 5000 + PIT_CYCLE_QUIET_MS);

    expect(race.events).toEqual([]);
    expect(race.state.pitCycle.window).toBeNull();
    expect(race.state.overtakes.lastCalledPosition).toBe(5);
  });

  it("says nothing when a racing car takes back the place gained on a pitted one", () => {
    const race = raceBesideThePits();

    race.at(CAR4_FOR_CAR3, 5000, { stall: [3] });
    race.at(CAR4_FOR_CAR3, QUIET_AT, { stall: [3] });

    expect(race.events).toEqual([]);
    expect(race.state.pitCycle.window).toBeNull();
  });

  it("leaves out a car that swapped places several times and ended where it began", () => {
    const race = raceBesideThePits();

    // Car 2, racing, passed and back, twice: P3 at the end.
    race.at(P2, 5000, { stall: [3] });
    race.at(P3, 5500, { stall: [3] });
    race.at(P2, 6000, { stall: [3] });
    race.at(P3, 6500, { stall: [3] });
    race.at(P3, QUIET_AT, { stall: [3] });

    expect(names(race.events)).toEqual(["position.pittedCarsPassed"]);
    expect(race.events[0]?.data).toMatchObject({ places: 1, position: 3 });
  });

  it("keeps a car pitted that crossed in the pits once and on the circuit later", () => {
    const race = raceBesideThePits();

    // Car 3, back on the circuit, re-passes and is passed again.
    race.at(P4, 5000);
    race.at(P3, 6000);
    race.at(P3, QUIET_AT);

    expect(names(race.events)).toEqual(["position.pittedCarsPassed"]);
  });

  it("is an ordinary loss when the car comes back past after the line", () => {
    const race = raceBesideThePits();

    race.at(P3, QUIET_AT);
    race.at(P4, QUIET_AT + 1000);
    race.at(P4, QUIET_AT + 1000 + OVERTAKE_HOLD_MS);

    expect(names(race.events)).toEqual(["position.pittedCarsPassed", "overtake.lost"]);
    expect(race.events[1]?.data).toMatchObject({ position: 4, previousPosition: 3 });
  });

  it("compares class positions in a multi-class race, and leaves out a crossing of another class", () => {
    // Even cars are the player's class. The player is P3 overall and P2 in
    // class, behind car 2 (their class) and car 1 (the other class).
    const race = pitCycleRace([2, 1, PLAYER_IDX, 4, 3, 5], { classes: TWO_CLASSES.slice(0, 6), isMultiClass: true });
    const past = [PLAYER_IDX, 2, 1, 4, 3, 5];

    // One tick takes the player past both: car 2 in its stall, car 1 racing.
    race.at(past, PASS_AT, { stall: [2] });
    race.at(past, QUIET_AT, { stall: [2] });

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
});

describe("diffOvertakes — when the quiet window closes (#943, #1990)", () => {
  it("not inside the learned pit lane, however long the order has held", () => {
    const race = raceBesideThePits(PIT_LANE);

    race.at(P3, CAP_AT - 1, { stall: [3], landmarks: PIT_LANE });

    expect(race.events).toEqual([]);

    race.at(P3, CAP_AT, { stall: [3], landmarks: PIT_LANE });

    expect(race.events.map((e) => e.data)).toMatchObject([{ places: 1, position: 3 }]);
  });

  it("not before the order has held, though the player is past the pit lane", () => {
    const race = pitCycleRace(P4);
    const past = { stall: [3, 2], landmarks: PIT_LANE, shift: PAST_THE_PITS };

    race.at(P3, PASS_AT, { stall: [3], landmarks: PIT_LANE });
    race.at(P2, 3000, past);
    race.at(P2, 3000 + OVERTAKE_HOLD_MS - 1, past);

    expect(race.events).toEqual([]);

    race.at(P2, 3000 + OVERTAKE_HOLD_MS, past);

    expect(race.events.map((e) => e.data)).toMatchObject([{ places: 2, position: 2 }]);
  });

  describe("the 10 m gap", () => {
    /** Puts a car `offset` of a lap from the player; 0.005 is 5 m. */
    const close =
      (carIdx: number, offset: number) =>
      (t: TelemetryData): void => {
        const pct = t.CarIdxLapDistPct as number[];

        pct[carIdx] = pct[PLAYER_IDX]! + offset;
      };

    it("holds back a pass while a car passed is still within it", () => {
      const race = pitCycleRace(P4);
      // Car 2 in its stall, car 3 racing and now right behind.
      const p2 = [1, PLAYER_IDX, 3, 2, 4, 5];

      race.at(p2, PASS_AT, { stall: [2] });
      race.at(p2, QUIET_AT, { stall: [2], mutate: close(3, -0.005) });

      expect(race.events).toEqual([]);

      race.at(p2, QUIET_AT + 1, { stall: [2] });

      expect(names(race.events)).toEqual(["overtake.completed"]);
    });

    it("holds back a loss while a car that got past is still within it", () => {
      const race = pitCycleRace(P4);
      const p6 = [1, 2, 3, 4, 5, PLAYER_IDX];

      race.at(p6, PASS_AT, { lane: [4] });
      race.at(p6, QUIET_AT, { mutate: close(5, 0.005) });

      expect(race.events).toEqual([]);

      race.at(p6, QUIET_AT + 1);

      expect(names(race.events)).toEqual(["overtake.lost"]);
    });

    it("never holds back a pass for a car that only follows closely", () => {
      const race = pitCycleRace([1, 2, 3, PLAYER_IDX, 5, 4]);
      const p2 = [1, PLAYER_IDX, 5, 2, 3, 4];

      race.at(p2, PASS_AT, { stall: [3] });
      race.at(p2, QUIET_AT, { stall: [3], mutate: close(5, -0.005) });

      expect(names(race.events)).toEqual(["overtake.completed"]);
    });

    it.each([
      { name: "a racing car that follows closely", order: CAR4_BEHIND, carIdx: 4 },
      { name: "the pitted car itself", order: P3, carIdx: 3 },
    ])("never holds back the pitted-cars line, for $name", ({ order, carIdx }) => {
      const race = pitCycleRace(P4);

      race.at(order, PASS_AT, { stall: [3] });
      race.at(order, QUIET_AT, { stall: [3], mutate: close(carIdx, -0.005) });

      expect(names(race.events)).toEqual(["position.pittedCarsPassed"]);
    });

    it("never holds a silent loss open: passing that car back on the road is a pass (#1942)", () => {
      const race = pitCycleRace(P4);

      race.at(P5, PASS_AT, { lane: [4] });
      race.at(P5, QUIET_AT, { mutate: close(4, 0.005) });

      expect(race.state.pitCycle.window).toBeNull();

      race.at(P4, 30_000);
      race.at(P4, 30_000 + OVERTAKE_HOLD_MS);

      expect(names(race.events)).toEqual(["overtake.completed"]);
    });
  });

  it("reads the pit lane's span forward across start/finish", () => {
    // Approach at 0.84, blend line at 0.10: the player at 0.85 (P3) is inside it.
    const acrossTheLine: PitCycleLandmarks = {
      approachStart: { pct: 0.84, source: "current" },
      blendEnd: { pct: 0.1, source: "current" },
    };
    const race = raceBesideThePits(acrossTheLine);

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

    it("is a reading at the line: past a pit lane that ends before it, the window closes", () => {
      const race = raceBesideThePits(PIT_LANE);

      race.at(P3, 5000, { stall: [3], landmarks: PIT_LANE, mutate: atTheLine });

      expect(pittedEvents(race.events).map((e) => e.data)).toMatchObject([{ places: 1, position: 3 }]);
    });

    it("is a reading at the line: inside a pit lane that spans it, the window stays open", () => {
      const acrossTheLine: PitCycleLandmarks = {
        approachStart: { pct: 0.84, source: "current" },
        blendEnd: { pct: 0.1, source: "current" },
      };
      const race = raceBesideThePits(acrossTheLine);

      race.at(P3, 5000, { stall: [3], landmarks: acrossTheLine, mutate: atTheLine });

      expect(race.events).toEqual([]);
      expect(race.state.pitCycle.window).not.toBeNull();
    });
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
    "with $name, ten seconds after the last pit crossing, wherever the player is",
    ({ landmarks }) => {
      const race = raceBesideThePits(landmarks);
      const lastCrossingAt = 5000;
      const past = { stall: [3, 2], landmarks, shift: PAST_THE_PITS };

      race.at(P2, lastCrossingAt, { stall: [3, 2], landmarks });
      // Ten seconds after the FIRST crossing is not it.
      race.at(P2, QUIET_AT, past);
      race.at(P2, lastCrossingAt + PIT_CYCLE_QUIET_MS - 1, past);

      expect(race.events).toEqual([]);

      race.at(P2, lastCrossingAt + PIT_CYCLE_QUIET_MS, past);

      expect(race.events.map((e) => e.data)).toMatchObject([{ places: 2 }]);
    },
  );

  it("on the quiet rule when the landmark read throws, the tick's baselines written (#1559)", () => {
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
    race.at(P3, HELD_AT, broken);

    expect(thrown).toHaveLength(1);
    expect(race.state.overtakes.lastPosition).toBe(3);

    race.at(P3, QUIET_AT, broken);

    expect(race.events.map((e) => e.data)).toMatchObject([{ places: 1, previousPosition: 4, position: 3 }]);
  });

  it("reads the landmarks only on a tick the window could close", () => {
    const race = pitCycleRace(P4);
    let reads = 0;
    const counting = {
      stall: [3],
      readLandmarks: (): null => {
        reads++;

        return null;
      },
    };

    race.at(P4, 500, counting);
    race.at(P3, PASS_AT, counting);
    race.at(P3, HELD_AT - 1, counting);
    expect(reads).toBe(0);

    race.at(P3, HELD_AT, counting);
    expect(reads).toBe(1);
  });

  it("keeps the window over a green-flag tick that does not rank the player", () => {
    const race = raceBesideThePits();

    race.at([1, 2, 3, 4, 5], 5000, { stall: [3] });

    expect(race.state.pitCycle.window).not.toBeNull();

    race.at(P3, QUIET_AT, { stall: [3] });

    expect(names(race.events)).toEqual(["position.pittedCarsPassed"]);
  });
});

describe("diffOvertakes — the cap with a change younger than the hold (#1990)", () => {
  const lane = { landmarks: PIT_LANE };

  it("says the position that held, then judges a racing pass as an ordinary one", () => {
    const race = raceBesideThePits(PIT_LANE);

    race.at(P3, CAP_AT - 1001, { stall: [3], ...lane });
    race.at(P2, CAP_AT - 1000, { stall: [3], ...lane });
    race.at(P2, CAP_AT, { stall: [3], ...lane });

    expect(race.events.map((e) => e.data)).toMatchObject([{ places: 1, previousPosition: 4, position: 3 }]);
    expect(race.state.overtakes.lastCalledPosition).toBe(3);

    race.at(P2, CAP_AT - 1000 + OVERTAKE_HOLD_MS, { stall: [3], ...lane });

    expect(names(race.events)).toEqual(["position.pittedCarsPassed", "overtake.completed"]);
    expect(race.events[1]?.data).toMatchObject({ position: 2, previousPosition: 3, sustained: OVERTAKE_HOLD_MS });
  });

  it("judges a racing loss as an ordinary one", () => {
    const race = raceBesideThePits(PIT_LANE);

    race.at(P3, CAP_AT - 1001, { stall: [3], ...lane });
    race.at(CAR4_FOR_CAR3, CAP_AT - 1000, { stall: [3], ...lane });
    race.at(CAR4_FOR_CAR3, CAP_AT, { stall: [3], ...lane });
    race.at(CAR4_FOR_CAR3, CAP_AT - 1000 + OVERTAKE_HOLD_MS, { stall: [3], ...lane });

    expect(names(race.events)).toEqual(["position.pittedCarsPassed", "overtake.lost"]);
    expect(race.events[1]?.data).toMatchObject({ position: 4, previousPosition: 3 });
  });

  it("keeps the younger change quiet in a window of its own when it is another pitted car", () => {
    const race = raceBesideThePits(PIT_LANE);

    race.at(P3, CAP_AT - 1001, { stall: [3], ...lane });
    race.at(P2, CAP_AT - 1000, { stall: [3, 2], ...lane });
    race.at(P2, CAP_AT, { stall: [3, 2], ...lane });

    expect(race.events.map((e) => e.data)).toMatchObject([{ places: 1, position: 3 }]);
    expect(race.state.pitCycle.window).toMatchObject({ openedAt: CAP_AT });
    expect(race.state.pitCycle.settled).toMatchObject({ position: 3 });

    race.at(P2, CAP_AT + OVERTAKE_HOLD_MS, { stall: [3, 2], ...lane, shift: PAST_THE_PITS });

    expect(race.events.map((e) => e.data)).toMatchObject([
      { places: 1, position: 3 },
      { places: 1, previousPosition: 3, position: 2 },
    ]);
  });

  it("flags a younger gain on a held car as a retirement", () => {
    const race = raceBesideThePits(PIT_LANE);

    race.at(P3, CAP_AT - 1001, { stall: [3], ...lane });
    race.state.positionFrozen.add(2);
    race.at(P2, CAP_AT - 1000, { stall: [3], ...lane });
    race.at(P2, CAP_AT, { stall: [3], ...lane });
    race.at(P2, CAP_AT - 1000 + OVERTAKE_HOLD_MS, { stall: [3], ...lane });

    expect(race.events[1]).toMatchObject({ event: "overtake.completed", data: { fromRetirement: true } });
  });

  it("says the pass that held as a pass, though the car passed on the circuit came back from the pits since", () => {
    const race = pitCycleRace(P5);

    // Past car 4 on the circuit and car 3 in its stall, until car 4 gets back
    // past from the pit lane just before the cap.
    race.at(P3, PASS_AT, { stall: [3], ...lane });
    race.at(P3, CAP_AT - 1001, { stall: [3], ...lane });
    race.at(CAR4_FOR_CAR3, CAP_AT - 1000, { stall: [3], lane: [4], ...lane });
    race.at(CAR4_FOR_CAR3, CAP_AT, { stall: [3], lane: [4], ...lane });

    expect(names(race.events)).toEqual(["overtake.completed"]);
    expect(race.events[0]?.data).toMatchObject({ position: 3, previousPosition: 5 });
  });

  it("measures sustained until the player first left the position that held", () => {
    const race = pitCycleRace(P5);

    race.at(P3, PASS_AT, { stall: [3], ...lane });
    race.at(P3, CAP_AT - 2001, { stall: [3], ...lane });
    race.at(CAR4_FOR_CAR3, CAP_AT - 2000, { stall: [3], ...lane });
    race.at(P5, CAP_AT - 1000, { stall: [3], ...lane });
    race.at(P5, CAP_AT, { stall: [3], ...lane });

    expect(names(race.events)).toEqual(["overtake.completed"]);
    expect(race.events[0]?.data).toMatchObject({ position: 3, sustained: CAP_AT - 2000 - PASS_AT });
  });

  it("says nothing when no position held inside the window", () => {
    const race = pitCycleRace(P4);
    let now = PASS_AT;

    // Car 3 and the player swap every second for a minute.
    for (let i = 0; now < CAP_AT; i++, now += 1000) race.at(i % 2 === 0 ? P3 : P4, now, { stall: [3], ...lane });

    race.at(P4, CAP_AT, { stall: [3], ...lane });

    expect(race.events).toEqual([]);
    expect(race.state.overtakes.lastCalledPosition).toBe(4);
  });
});

/** A tick past the learned pit lane on the same order: the window closes once the order has held. */
const past = (
  race: ReturnType<typeof pitCycleRace>,
  now: number,
  tick: PitCycleTick,
  order: readonly number[] = P3,
): readonly Crossing[] => race.at(order, now, { landmarks: PIT_LANE, shift: PAST_THE_PITS, ...tick });

describe("diffOvertakes — a car passed on its way into the pits (#1728)", () => {
  it("is a pitted car, not a pass, once its entry is confirmed inside the hold", () => {
    const race = pitCycleRace(P4);

    race.at(P3, PASS_AT, { approaching: [3] });
    race.at(P3, PASS_AT + 500, { lane: [3], confirmed: [3] });

    race.at(P3, HELD_AT, { lane: [3] });
    expect(race.events).toEqual([]);
    past(race, HELD_AT + 1000 + OVERTAKE_HOLD_MS, { lane: [3] });
    expect(race.events.map((e) => e.data)).toMatchObject([{ places: 1, position: 3, previousPosition: 4 }]);
  });

  it("is an ordinary pass when the car only clipped the zone", () => {
    const race = pitCycleRace(P4);

    race.at(P3, PASS_AT, { approaching: [3] });
    race.at(P3, PASS_AT + 500);
    race.at(P3, HELD_AT);

    expect(names(race.events)).toEqual(["overtake.completed"]);
  });

  it("is no overtake.lost when the car that got past turns out to be pitting", () => {
    const race = pitCycleRace(P4);

    race.at(P5, PASS_AT, { approaching: [4] });
    race.at(P5, PASS_AT + 500, { lane: [4], confirmed: [4] });

    expect(past(race, HELD_AT + 500, { lane: [4] }, P5)).toStrictEqual([
      { carIdx: 4, direction: "lost", cause: "pit" },
    ]);
    expect(race.events).toEqual([]);
    expect(race.state.overtakes.lastCalledPosition).toBe(5);
  });
});

describe("diffOvertakes — a pit entry that takes longer to confirm than the hold (#1728)", () => {
  it("waits for a gain's car, and then counts it as a pitted car", () => {
    const race = pitCycleRace(P4);

    race.at(P3, PASS_AT, { approaching: [3] });
    expect(race.at(P3, HELD_AT + 500, { approaching: [3] })).toEqual([]);
    race.at(P3, HELD_AT + 1000, { lane: [3], confirmed: [3] });

    expect(race.events).toEqual([]);
    past(race, HELD_AT + 1000 + OVERTAKE_HOLD_MS, { lane: [3] });
    expect(race.events.map((e) => e.data)).toMatchObject([{ places: 1, position: 3, previousPosition: 4 }]);
  });

  it("waits for a loss's car the same way", () => {
    const race = pitCycleRace(P4);

    race.at(P5, PASS_AT, { approaching: [4] });
    race.at(P5, HELD_AT + 500, { approaching: [4] });
    race.at(P5, HELD_AT + 1000, { lane: [4], confirmed: [4] });

    expect(race.events).toEqual([]);
    expect(race.state.overtakes.pendingLossPos).toBe(-1);
  });

  it("waits no longer than its limit for a car that never settles", () => {
    const race = pitCycleRace(P4);

    race.at(P3, PASS_AT, { approaching: [3] });
    race.at(P3, PASS_AT + PIT_ENTRY_WAIT_MS - 1, { approaching: [3] });
    expect(race.events).toEqual([]);

    race.at(P3, PASS_AT + PIT_ENTRY_WAIT_MS, { approaching: [3] });
    expect(names(race.events)).toEqual(["overtake.completed"]);
  });

  it("counts the car as pitted when the confirming tick was missed", () => {
    const race = pitCycleRace(P4);

    race.at(P3, PASS_AT, { approaching: [3] });
    race.at(P3, HELD_AT, { lane: [3] });

    expect(race.events).toEqual([]);
    past(race, HELD_AT + 1000 + OVERTAKE_HOLD_MS, { lane: [3] });
    expect(race.events.map((e) => e.data)).toMatchObject([{ places: 1, position: 3, previousPosition: 4 }]);
  });
});

describe("diffOvertakes — a second car passed on its approach late in the hold (#1728)", () => {
  it("waits for that car from its own crossing", () => {
    const race = pitCycleRace(P4);

    race.at(P3, PASS_AT, { approaching: [3] });
    race.at(P2, PASS_AT + PIT_ENTRY_WAIT_MS - 1000, { approaching: [3, 2] });
    race.at(P2, PASS_AT + PIT_ENTRY_WAIT_MS, { approaching: [3, 2] });
    expect(race.events).toEqual([]);

    race.at(P2, PASS_AT + PIT_ENTRY_WAIT_MS + 1000, { lane: [3, 2], confirmed: [3, 2] });
    expect(race.events).toEqual([]);
    past(race, PASS_AT + PIT_ENTRY_WAIT_MS + 1000 + OVERTAKE_HOLD_MS, { lane: [3, 2] }, P2);
    expect(race.events.map((e) => e.data)).toMatchObject([{ places: 2, position: 2, previousPosition: 4 }]);
  });
});

describe("diffOvertakes — the player on an approach with no entry confirmed (#1728)", () => {
  it("says nothing about a place lost while slowing into the pits, and drops it once the stop is open", () => {
    const race = pitCycleRace(P4);

    race.at(P5, PASS_AT, { approachUnconfirmed: true });
    race.at(P5, HELD_AT + 1000, { approachUnconfirmed: true });
    race.at(P5, HELD_AT + 2000, { onPitRoad: true });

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
    tick(P3, HELD_AT);

    expect(events.map((e) => e.data)).toMatchObject([{ fromRetirement: true }]);
  });

  it("keeps a change that was pending, and judges it after a clip", () => {
    const race = pitCycleRace(P4);

    race.at(P5, PASS_AT);
    race.at(P5, HELD_AT, { approachUnconfirmed: true });
    expect(race.events).toEqual([]);

    race.at(P5, HELD_AT + 500);
    expect(names(race.events)).toEqual(["overtake.lost"]);
  });
});

describe("diffOvertakes — a car that joins or leaves the order inside the quiet window (#1990)", () => {
  const seed = [1, 2, 3, PLAYER_IDX, 4];

  it("calls the loss when a car joins ahead after a pitted one got past", () => {
    const race = pitCycleRace(seed);

    race.at([1, 2, 3, 4, PLAYER_IDX], PASS_AT, { lane: [4] });
    race.at([1, 2, 3, 5, 4, PLAYER_IDX], 5000, { lane: [4] });
    race.at([1, 2, 3, 5, 4, PLAYER_IDX], QUIET_AT);

    expect(race.events).toMatchObject([{ event: "overtake.lost", data: { position: 6, previousPosition: 4 } }]);
  });

  it("stays silent about a pitted car's loss when a car joins behind", () => {
    const race = pitCycleRace(seed);

    race.at([1, 2, 3, 4, PLAYER_IDX], PASS_AT, { lane: [4] });
    race.at([1, 2, 3, 4, PLAYER_IDX, 5], QUIET_AT);

    expect(race.events).toEqual([]);
  });

  it("does not count a car that left from ahead as one passed in the pits", () => {
    const race = pitCycleRace(P4);

    race.at(P3, PASS_AT, { stall: [3] });
    race.at([1, PLAYER_IDX, 3, 4, 5], 5000, { stall: [3] });
    race.at([1, PLAYER_IDX, 3, 4, 5], QUIET_AT, { stall: [3] });

    expect(race.events).toMatchObject([{ event: "overtake.completed", data: { position: 2, previousPosition: 4 } }]);
  });

  it("holds the loss while the car that joined is right ahead", () => {
    const race = pitCycleRace(seed);
    const joined = [1, 2, 3, 4, 5, PLAYER_IDX];
    const close = (t: TelemetryData): void => {
      const pct = t.CarIdxLapDistPct as number[];

      pct[5] = pct[PLAYER_IDX] + 0.0005;
    };

    race.at([1, 2, 3, 4, PLAYER_IDX], PASS_AT, { lane: [4] });
    race.at(joined, 5000);
    race.at(joined, QUIET_AT, { mutate: close });

    expect(race.events).toEqual([]);

    race.at(joined, QUIET_AT + 1);

    expect(names(race.events)).toEqual(["overtake.lost"]);
  });
});

describe("diffOvertakes — an awaited pit entry with the player's position level (#1728, #1990)", () => {
  /** Car 3 passed on its approach and car 4 getting past on the circuit, on one tick: still P4. */
  const SWAPPED = [1, 2, 4, PLAYER_IDX, 3, 5] as const;

  it("keeps the standing from before two cars swapped sides, and counts the one that pitted", () => {
    const race = pitCycleRace(P4);

    race.at(SWAPPED, PASS_AT, { approaching: [3] });
    race.at(SWAPPED, PASS_AT + 500, { lane: [3], confirmed: [3] });

    expect(race.state.pitCycle.window).not.toBeNull();

    // Car 4 falls back again: only car 3 is on the other side of the player than before.
    race.at(P3, 5000, { lane: [3], landmarks: PIT_LANE });
    past(race, 5000 + OVERTAKE_HOLD_MS, { lane: [3] });

    expect(race.events).toMatchObject([
      { event: "position.pittedCarsPassed", data: { places: 1, position: 3, previousPosition: 4 } },
    ]);
  });

  it("keeps it when a pending change is given back before the entry is confirmed", () => {
    const race = pitCycleRace(P4);

    race.at(P3, PASS_AT, { approaching: [3] });
    race.at(SWAPPED, PASS_AT + 500, { approaching: [3] });

    expect(race.state.pitCycle.settled.position).toBe(4);

    race.at(SWAPPED, PASS_AT + 1000, { lane: [3], confirmed: [3] });
    race.at(P3, 5000, { lane: [3], landmarks: PIT_LANE });
    past(race, 5000 + OVERTAKE_HOLD_MS, { lane: [3] });

    expect(names(race.events)).toEqual(["position.pittedCarsPassed"]);
  });

  it.each([
    { name: "the car only clipped the zone", now: PASS_AT + 500, tick: {} },
    { name: "the wait ran out", now: PASS_AT + PIT_ENTRY_WAIT_MS, tick: { approaching: [3] } },
  ])("follows again once $name, and a later pass is an ordinary one", ({ now, tick }) => {
    const race = pitCycleRace(P4);

    race.at(SWAPPED, PASS_AT, { approaching: [3] });
    race.at(SWAPPED, now, tick);

    expect(race.state.pitCycle).toMatchObject({ window: null, awaiting: new Map(), settled: { causes: new Map() } });

    race.at(P3, 20_000);
    race.at(P3, 20_000 + OVERTAKE_HOLD_MS);

    expect(names(race.events)).toEqual(["overtake.completed"]);
  });

  it("starts again across a teleport", () => {
    const race = pitCycleRace([1, 2, 3, PLAYER_IDX, 4, 5, 6, 7, 8]);
    const teleported = [1, 2, 4, 3, 5, 6, 7, 8, PLAYER_IDX];

    race.at([1, 2, 4, PLAYER_IDX, 3, 5, 6, 7, 8], PASS_AT, { approaching: [3] });
    race.at(teleported, PASS_AT + 500, { approaching: [3] });

    expect(race.state.pitCycle).toMatchObject({ awaiting: new Map(), settled: { position: 9 } });
    expect(race.events).toEqual([]);
  });
});

describe("diffOvertakes — an awaited pit entry and the quiet window (#1728, #1990)", () => {
  const lane = { landmarks: PIT_LANE };

  /** P3 past car 3 in its stall, the window open and held; then P2 past car 2, on its approach. */
  function secondCarOnItsApproach(): ReturnType<typeof pitCycleRace> {
    const race = raceBesideThePits(PIT_LANE);

    race.at(P2, 5000, { stall: [3], approaching: [2], ...lane });
    past(race, 5000 + OVERTAKE_HOLD_MS, { stall: [3], approaching: [2] }, P2);
    expect(race.events).toEqual([]);
    expect(race.state.pitCycle.window).not.toBeNull();

    return race;
  }

  it("holds the window open past the pits until the entry is confirmed, and counts that car", () => {
    const race = secondCarOnItsApproach();

    past(race, 8500, { stall: [3], lane: [2], confirmed: [2] }, P2);

    expect(race.events).toMatchObject([
      { event: "position.pittedCarsPassed", data: { places: 2, position: 2, previousPosition: 4 } },
    ]);
  });

  it("says one pass when that car only clipped the zone", () => {
    const race = secondCarOnItsApproach();

    past(race, 8500, { stall: [3] }, P2);

    expect(race.events).toMatchObject([{ event: "overtake.completed", data: { position: 2, previousPosition: 4 } }]);
  });

  it("waits no longer than its limit, and then says it without the entry", () => {
    const race = secondCarOnItsApproach();
    const tick = { stall: [3], approaching: [2] };

    past(race, 5000 + PIT_ENTRY_WAIT_MS - 1, tick, P2);
    expect(race.events).toEqual([]);

    past(race, 5000 + PIT_ENTRY_WAIT_MS, tick, P2);
    expect(names(race.events)).toEqual(["overtake.completed"]);
  });

  it("measures from the position before a pending change that turns out to be a pitted car's", () => {
    const race = pitCycleRace(P4);

    race.at(P3, PASS_AT, { approaching: [3], ...lane });
    race.at(P3, PASS_AT + 500, { lane: [3], confirmed: [3], ...lane });

    expect(race.state.pitCycle.window).toMatchObject({ openedAt: PASS_AT + 500 });
    expect(race.state.pitCycle.settled).toMatchObject({ position: 4, causes: new Map([[3, "pit"]]) });
    expect(race.state.pitCycle.awaiting.size).toBe(0);
    expect(race.state.overtakes.pendingGainPos).toBe(-1);
  });

  it("gives the entry to the standing that held when its crossing came before it, though the player has left it", () => {
    const race = pitCycleRace(P5);

    // Past car 4 in its stall and car 3 on its approach, then car 2 on the circuit just before the cap.
    race.at(P4, PASS_AT, { stall: [4], ...lane });
    race.at(P4, CAP_AT - 9500, { stall: [4], ...lane });
    race.at(P3, CAP_AT - 9000, { stall: [4], approaching: [3], ...lane });
    race.at(P3, CAP_AT - 6000, { stall: [4], approaching: [3], ...lane });
    race.at(P2, CAP_AT - 2000, { stall: [4], approaching: [3], ...lane });
    race.at(P2, CAP_AT - 1000, { stall: [4], lane: [3], confirmed: [3], ...lane });
    race.at(P2, CAP_AT, { stall: [4], lane: [3], ...lane });

    // Car 2, passed on the circuit since, is judged afterwards as an ordinary pass.
    expect(race.events).toMatchObject([
      { event: "position.pittedCarsPassed", data: { places: 2, position: 3, previousPosition: 5 } },
    ]);
    race.at(P2, CAP_AT + 1000, { stall: [4], lane: [3], ...lane });
    expect(names(race.events)).toEqual(["position.pittedCarsPassed", "overtake.completed"]);
  });

  it.each([
    {
      name: "crossed on its approach on either side of it",
      approachingAt: CAP_AT - 9000,
      expected: "position.pittedCarsPassed",
    },
    { name: "passed on the circuit before it", approachingAt: CAP_AT - 2000, expected: "overtake.completed" },
  ])("judges the standing that held by the crossing made in it, for a car $name", ({ approachingAt, expected }) => {
    const race = raceBesideThePits(PIT_LANE);
    const tick = (now: number): PitCycleTick => ({
      stall: [3],
      approaching: now >= approachingAt ? [2] : [],
      ...lane,
    });

    // Past car 2, which gets back past and only then has its entry confirmed.
    race.at(P3, CAP_AT - 9500, tick(CAP_AT - 9500));
    race.at(P2, CAP_AT - 9000, tick(CAP_AT - 9000));
    race.at(P2, CAP_AT - 5000, tick(CAP_AT - 5000));
    race.at(P3, CAP_AT - 2000, tick(CAP_AT - 2000));
    race.at(P3, CAP_AT - 1000, { stall: [3], lane: [2], confirmed: [2], ...lane });
    race.at(P3, CAP_AT, { stall: [3], lane: [2], ...lane });

    expect(race.events).toMatchObject([{ event: expected, data: { position: 2, previousPosition: 4 } }]);
  });

  it("leaves the standing that held alone when the entry confirmed belongs to a later approach", () => {
    const race = raceBesideThePits(PIT_LANE);

    // Past car 2 on an approach it breaks off, getting back past; then past it on a new one, confirmed.
    race.at(P3, CAP_AT - 9500, { stall: [3], ...lane });
    race.at(P2, CAP_AT - 9000, { stall: [3], approaching: [2], ...lane });
    race.at(P2, CAP_AT - 5000, { stall: [3], approaching: [2], ...lane });
    race.at(P3, CAP_AT - 2500, { stall: [3], ...lane });
    race.at(P2, CAP_AT - 1500, { stall: [3], approaching: [2], ...lane });
    race.at(P2, CAP_AT - 500, { stall: [3], lane: [2], confirmed: [2], ...lane });
    race.at(P2, CAP_AT, { stall: [3], lane: [2], ...lane });

    expect(race.events).toMatchObject([{ event: "overtake.completed", data: { position: 2, previousPosition: 4 } }]);
  });

  it("goes on waiting past the cap for a car passed since the standing that held", () => {
    const race = raceBesideThePits(PIT_LANE);

    race.at(P3, CAP_AT - 1001, { stall: [3], ...lane });
    race.at(P2, CAP_AT - 1000, { stall: [3], approaching: [2], ...lane });
    race.at(P2, CAP_AT, { stall: [3], approaching: [2], ...lane });
    expect(names(race.events)).toEqual(["position.pittedCarsPassed"]);

    race.at(P2, CAP_AT + 2500, { stall: [3], approaching: [2], ...lane });
    race.at(P2, CAP_AT + 3000, { stall: [3], lane: [2], confirmed: [2], ...lane });
    expect(race.events).toHaveLength(1);

    past(race, CAP_AT + 3000 + OVERTAKE_HOLD_MS, { stall: [3], lane: [2] }, P2);
    expect(race.events.map((e) => e.data)).toMatchObject([
      { places: 1, position: 3 },
      { places: 1, position: 2, previousPosition: 3 },
    ]);
  });

  it("closes no window while the player is on an approach of their own, the cap included, and does after a clip", () => {
    const race = raceBesideThePits(PIT_LANE);

    past(race, HELD_AT + 1000, { stall: [3], approachUnconfirmed: true });
    past(race, CAP_AT, { stall: [3], approachUnconfirmed: true });
    expect(race.events).toEqual([]);

    past(race, CAP_AT + 500, { stall: [3] });
    expect(race.events).toMatchObject([{ event: "position.pittedCarsPassed", data: { places: 1, position: 3 } }]);
  });

  it("ignores an entry confirmed after the change it belonged to was judged", () => {
    const race = pitCycleRace(P4);

    race.at(P3, PASS_AT, { approaching: [3] });
    race.at(P3, PASS_AT + PIT_ENTRY_WAIT_MS, { approaching: [3] });
    race.at(P3, PASS_AT + PIT_ENTRY_WAIT_MS + 500, { lane: [3], confirmed: [3] });

    expect(names(race.events)).toEqual(["overtake.completed"]);
    expect(race.state.pitCycle.window).toBeNull();
  });
});

describe("diffOvertakes — what drops the quiet window (#943, #1990)", () => {
  const drops: { name: string; tick: PitCycleTick }[] = [
    { name: "a caution", tick: { sessionFlags: Flags.Caution } },
    { name: "a waving yellow", tick: { sessionFlags: Flags.YellowWaving } },
    { name: "the player's pit entry", tick: { onPitRoad: true } },
    { name: "a tick before the green", tick: { sessionState: SessionState.ParadeLaps } },
    { name: "a tick outside a race", tick: { isRace: false } },
  ];

  it.each(drops)("$name drops it silently", ({ tick }) => {
    const race = raceBesideThePits();

    expect(race.state.pitCycle.window).not.toBeNull();

    race.at(P3, 5000, { stall: [3], ...tick });

    expect(race.state.pitCycle.window).toBeNull();

    race.at(P3, 6000, { stall: [3] });
    race.at(P3, QUIET_AT, { stall: [3] });
    race.at(P3, CAP_AT, { stall: [3] });

    expect(race.events).toEqual([]);
    // The reference went with it: the next pass is measured from P3.
    expect(race.state.pitCycle.settled).toMatchObject({ position: 3 });
  });

  it.each([
    { name: "inside it", passAt: PASS_AT },
    { name: "on the tick that would open it", passAt: null },
  ])("a jump of more than three places in one tick $name drops it silently (rule 6)", ({ passAt }) => {
    const race = pitCycleRace([1, 2, PLAYER_IDX, 3, 4, 5, 6, 7], { classes: new Array<number>(8).fill(CLASS_A) });
    const teleported = [1, 3, 4, 5, 6, 7, PLAYER_IDX, 2];

    if (passAt !== null) race.at([1, PLAYER_IDX, 2, 3, 4, 5, 6, 7], passAt, { stall: [2] });

    race.at(teleported, 5000, { stall: [2, 3] });

    expect(race.state.pitCycle.window).toBeNull();

    for (let now = 6000; now < 90_000; now += 1000) race.at(teleported, now, { stall: [2] });

    expect(race.events).toEqual([]);
    expect(race.state.overtakes.lastCalledPosition).toBe(7);
  });

  it("publishes when nothing drops it (the control)", () => {
    const race = raceBesideThePits();

    race.at(P3, 5000, { stall: [3] });
    race.at(P3, 6000, { stall: [3] });
    race.at(P3, QUIET_AT, { stall: [3] });

    expect(names(race.events)).toEqual(["position.pittedCarsPassed"]);
  });

  it.each([
    { name: "under a caution", tick: { sessionFlags: Flags.Caution } },
    { name: "before the green", tick: { sessionState: SessionState.ParadeLaps } },
  ] satisfies { name: string; tick: PitCycleTick }[])(
    "a tick that does not rank the player $name drops it",
    ({ tick }) => {
      const race = raceBesideThePits();

      race.at([1, 2, 3, 4, 5], 5000, { stall: [3], ...tick });

      expect(race.state.pitCycle.window).toBeNull();
    },
  );

  it("a change of detection space drops it", () => {
    const state = createInitialState();
    const { events, emit } = collect();
    const at = (
      order: readonly number[],
      now: number,
      isMultiClass: boolean | null,
      stall: readonly number[],
    ): void => {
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
    };

    at(P4, 0, null, []);
    at(P3, PASS_AT, null, [3]);

    expect(state.pitCycle.window).not.toBeNull();

    // Session info parses: the race is multi-class after all.
    at(P3, 5000, true, [3]);

    expect(state.pitCycle.window).toBeNull();

    at(P3, QUIET_AT, true, [3]);

    expect(events).toEqual([]);
  });

  // The `ends-on-order.test.ts` exemption for `position.pittedCarsPassed` /
  // `pitLane.entered` cites this case by name: `diffPitLane` publishes
  // `pitLane.entered` on the tick `OnPitRoad` turns true, before this stage
  // runs, so the order holds only because this stage publishes nothing on it.
  it("publishes no position.pittedCarsPassed on the tick OnPitRoad turns true (#943)", () => {
    for (const onPitRoad of [false, true]) {
      const race = raceBesideThePits();

      // The window is due: ten quiet seconds have passed since its crossing.
      race.at(P3, QUIET_AT, { stall: [3], onPitRoad });

      expect(names(race.events), onPitRoad ? "on the pit-entry tick" : "the control, off pit road").toEqual(
        onPitRoad ? [] : ["position.pittedCarsPassed"],
      );
    }
  });
});

describe("diffOvertakes — the crossings it returns (#943, #1990)", () => {
  it("returns the cars that changed sides on the closing tick, and nothing on any other", () => {
    const race = pitCycleRace(P4);

    race.state.positionFrozen.add(2);

    expect(race.at(P4, 500)).toEqual([]);
    expect(race.at(P2, PASS_AT, { stall: [3] })).toEqual([]);
    expect(race.at(P2, HELD_AT, { stall: [3] })).toEqual([]);
    expect(race.at(P2, QUIET_AT, { stall: [3] })).toStrictEqual([
      { carIdx: 2, direction: "gained", cause: "retirement" },
      { carIdx: 3, direction: "gained", cause: "pit" },
    ]);
    expect(race.at(P2, QUIET_AT + 1, { stall: [3] })).toEqual([]);
  });

  it("returns them for a loss that is not said", () => {
    const race = pitCycleRace(P4);

    race.at(P5, PASS_AT, { lane: [4] });

    expect(race.at(P5, QUIET_AT, { lane: [4] })).toStrictEqual([{ carIdx: 4, direction: "lost", cause: "pit" }]);
    expect(race.events).toEqual([]);
  });

  it("returns an ordinary pass's car on the tick overtake.completed is published", () => {
    const race = pitCycleRace(P4);

    expect(race.at(P3, PASS_AT)).toEqual([]);
    expect(race.at(P3, HELD_AT)).toStrictEqual([{ carIdx: 3, direction: "gained", cause: "racing" }]);
    expect(names(race.events)).toEqual(["overtake.completed"]);
  });

  it("returns an ordinary loss's car on the tick overtake.lost is published", () => {
    const race = pitCycleRace(P4);

    race.at(P5, PASS_AT);

    expect(race.at(P5, HELD_AT)).toStrictEqual([{ carIdx: 4, direction: "lost", cause: "racing" }]);
  });

  it("returns the car behind a loss that opened on a gain given back in part", () => {
    const race = pitCycleRace(P4);

    // Past cars 3 and 2, then car 2 back: P3, a loss from P2.
    race.at(P2, PASS_AT);
    race.at(P3, 2000);

    expect(race.at(P3, 2000 + OVERTAKE_HOLD_MS)).toStrictEqual([{ carIdx: 2, direction: "lost", cause: "racing" }]);
    expect(names(race.events)).toEqual(["overtake.lost"]);
  });

  it("returns nothing on a tick the diff stands down", () => {
    const race = raceBesideThePits();

    expect(race.at(P3, QUIET_AT, { stall: [3], onPitRoad: true })).toEqual([]);
    expect(race.at(P3, QUIET_AT + 1, { stall: [3], sessionFlags: Flags.Caution })).toEqual([]);
  });
});

type ScriptTick = {
  order: readonly number[];
  now: number;
  stall?: number[];
  lane?: number[];
  approaching?: number[];
  /** No landmarks: the window closes on the quiet rule. */
  unlearned?: boolean;
  frozen?: number[];
  shift?: number;
};

/** A script of ticks through the diff, each tick's order and facts fixed, so a tick can be run again as it was. */
function runScript(
  script: readonly ScriptTick[],
  failAt: { tick: number; read: number } | null,
): { events: PendingEvent[]; threw: boolean } {
  const state = createInitialState();
  const events: PendingEvent[] = [];
  let threw = false;

  script.forEach((step, index) => {
    const telemetry = orderTick(step.order, {
      classes: ONE_CLASS,
      pct: Object.fromEntries(step.order.map((carIdx, slot) => [carIdx, 0.95 - 0.05 * slot + (step.shift ?? 0)])),
    });
    const order = calculateRacePositions(telemetry);
    const values: OvertakeTickValues = {
      positionFrozen: new Set(step.frozen ?? []),
      positionJustReleased: new Set(),
      paceCars: new Set(),
      orderSource: "live",
      startGrid: null,
      heldForPitStop: false,
      approachUnconfirmed: false,
      pitEntryWaitMs: PIT_ENTRY_WAIT_MS,
      carPitPlaces: {
        ...pitView(ONE_CLASS.length, step.stall ?? [], step.lane ?? []),
        approaching: step.approaching ?? [],
      },
      heldBeforeLeavingWorld: () => false,
      readPitLaneLandmarks: () => (step.unlearned ? null : PIT_LANE),
    };
    const run = (failingRead: number): void => {
      let reads = 0;
      // Every read of the tick, and the publish, is a place the step can throw.
      const read = (): void => {
        if (reads++ === failingRead) throw new Error("a read threw");
      };
      const guarded = <T extends object>(target: T): T =>
        new Proxy(target, {
          get: (from, key) => {
            read();

            return Reflect.get(from, key) as unknown;
          },
        });
      const pending: PendingEvent[] = [];

      diffOvertakesOnSlice(
        state.overtakes,
        state.pitCycle,
        guarded(telemetry),
        PLAYER_IDX,
        true,
        false,
        TRACK_LENGTH_M,
        step.now,
        (event) => {
          read();
          pending.push(event);
        },
        order,
        guarded(values),
      );
      // The step returned: only now does the translator keep its events.
      events.push(...pending);
    };

    if (failAt?.tick === index) {
      try {
        run(failAt.read);

        return;
      } catch {
        threw = true;
      }
    }

    run(-1);
  });

  return { events, threw };
}

describe("diffOvertakes — a tick that runs again after a throw (#1559, #1990)", () => {
  const p1 = [PLAYER_IDX, 1, 2, 3, 4, 5];

  it.each([
    {
      name: "two boxes and one car back past",
      expected: ["position.pittedCarsPassed"],
      script: [
        { order: P4, now: 0 },
        { order: P3, now: 1000, stall: [3] },
        { order: P3, now: 4000, stall: [3] },
        { order: p1, now: 5000, stall: [1, 2, 3] },
        { order: P2, now: 6000, stall: [2, 3] },
        { order: P2, now: 9000, stall: [2, 3] },
        { order: P2, now: 10_000, stall: [2, 3], shift: PAST_THE_PITS },
        { order: P2, now: 14_000, stall: [2, 3], shift: PAST_THE_PITS },
      ],
    },
    {
      name: "a pass and a loss pending when the window opens, a racing pass inside it and an ordinary loss after",
      expected: ["overtake.completed", "overtake.lost"],
      script: [
        { order: P4, now: 0 },
        { order: P3, now: 1000 },
        { order: P5, now: 2000 },
        { order: P2, now: 3000, stall: [3] },
        { order: P2, now: 8000, stall: [3], shift: PAST_THE_PITS },
        { order: P3, now: 9000 },
        { order: P3, now: 12_000 },
      ],
    },
    {
      name: "the cap with a racing pass younger than the hold",
      expected: ["position.pittedCarsPassed", "overtake.completed"],
      script: [
        { order: P4, now: 0 },
        { order: P3, now: 1000, stall: [3] },
        { order: P3, now: 59_000, stall: [3] },
        { order: P2, now: 60_000, stall: [3] },
        { order: P2, now: 61_000, stall: [3] },
        { order: P2, now: 63_000, stall: [3] },
      ],
    },
    {
      name: "the cap with a pitted car younger than the hold",
      expected: ["position.pittedCarsPassed", "position.pittedCarsPassed"],
      script: [
        { order: P4, now: 0 },
        { order: P3, now: 1000, stall: [3] },
        { order: P3, now: 59_000, stall: [3] },
        { order: P2, now: 60_000, stall: [3, 2] },
        { order: P2, now: 61_000, stall: [3, 2] },
        { order: P2, now: 65_000, stall: [3, 2], shift: PAST_THE_PITS },
      ],
    },
    {
      name: "a racing loss inside the window",
      expected: ["overtake.lost"],
      script: [
        { order: P4, now: 0 },
        { order: P3, now: 1000, stall: [3] },
        { order: [1, 2, 4, 5, PLAYER_IDX, 3], now: 5000, stall: [3] },
        { order: [1, 2, 4, 5, PLAYER_IDX, 3], now: 9000, stall: [3], shift: PAST_THE_PITS },
      ],
    },
    {
      name: "a pit entry confirmed with its change still pending (#1728)",
      expected: ["position.pittedCarsPassed"],
      script: [
        { order: P4, now: 0 },
        { order: P3, now: 1000, approaching: [3] },
        { order: P3, now: 4500, approaching: [3] },
        { order: P3, now: 5000, lane: [3] },
        { order: P3, now: 8000, lane: [3], shift: PAST_THE_PITS },
      ],
    },
    {
      name: "a pit entry confirmed inside the window, for a car passed before the standing that held (#1728)",
      expected: ["position.pittedCarsPassed", "overtake.completed"],
      script: [
        { order: P5, now: 0 },
        { order: P4, now: 1000, stall: [4] },
        { order: P3, now: 52_000, stall: [4], approaching: [3] },
        { order: P3, now: 55_000, stall: [4], approaching: [3] },
        { order: P2, now: 59_000, stall: [4], approaching: [3] },
        { order: P2, now: 60_000, stall: [4], lane: [3] },
        { order: P2, now: 61_000, stall: [4], lane: [3] },
        { order: P2, now: 62_000, stall: [4], lane: [3] },
      ],
    },
    {
      name: "a pit entry confirmed inside the window as the quiet rule would close it (#1728)",
      expected: ["position.pittedCarsPassed"],
      script: [
        { order: P4, now: 0, unlearned: true },
        { order: P3, now: 1000, stall: [3], unlearned: true },
        { order: P2, now: 2000, stall: [3], approaching: [2], unlearned: true },
        { order: P2, now: 11_000, stall: [3], lane: [2], unlearned: true },
        // Back past before the ten quiet seconds are up: a line said too early counts one too many.
        { order: P3, now: 12_000, stall: [3], lane: [2], unlearned: true },
        { order: P3, now: 22_000, stall: [3], lane: [2], unlearned: true },
      ],
    },
  ] satisfies { name: string; expected: string[]; script: ScriptTick[] }[])(
    "publishes the same events whichever read of whichever tick threw: $name",
    ({ script, expected }) => {
      const clean = runScript(script, null).events;

      expect(names(clean)).toEqual(expected);

      let failures = 0;

      for (let tick = 0; tick < script.length; tick++) {
        for (let read = 0; ; read++) {
          const { events, threw } = runScript(script, { tick, read });

          expect(events, `tick ${tick}, read ${read}`).toEqual(clean);

          if (!threw) break;

          failures++;
        }
      }

      // Every tick was made to throw, at more than one read.
      expect(failures).toBeGreaterThan(2 * script.length);
    },
  );
});

describe("the pitCycle slice (#943, #1990)", () => {
  it("starts with nothing settled and no window, as the replay wipe's fresh state does", () => {
    expect(createInitialState().pitCycle).toEqual({
      settled: { position: -1, classPosition: 0, order: [], causes: new Map() },
      pending: null,
      awaiting: new Map(),
      window: null,
    });
    expect(createInitialState().pitCycle).toEqual(createPitCycleState());
  });

  it("follows the baselines while nothing is pending, and stands still on a pending change", () => {
    const race = pitCycleRace(P4);

    race.at(P3, PASS_AT);

    expect(race.state.pitCycle.settled).toMatchObject({ position: 4, causes: new Map([[3, "racing"]]) });

    race.at(P3, HELD_AT);

    expect(race.state.pitCycle.settled).toMatchObject({ position: 3, causes: new Map() });
  });
});

describe("two cars ahead of the player (issue #2239)", () => {
  it("say nothing when they swap places: the player has passed nobody", () => {
    const state = createInitialState();
    const { events, emit } = collect();
    const run = (order: readonly number[], now: number) =>
      diffOvertakes(state, orderTick(order), PLAYER_IDX, true, false, TRACK_LENGTH_M, now, emit);

    run([1, 2, 0, 3], 0);

    for (let now = 1000; now <= OVERTAKE_HOLD_MS * 3; now += 1000) run([2, 1, 0, 3], now);

    expect(events).toEqual([]);

    // The control: the player passing one of them is told.
    for (let now = OVERTAKE_HOLD_MS * 4; now <= OVERTAKE_HOLD_MS * 6; now += 1000) run([2, 0, 1, 3], now);

    expect(overtakeEvents(events).map((e) => e.event)).toEqual(["overtake.completed"]);
  });
});
