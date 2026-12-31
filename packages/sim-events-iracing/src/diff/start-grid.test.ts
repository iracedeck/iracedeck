/**
 * The start-grid step (issue #1758): the starter rule, which grid tick's
 * record is kept, the view it hands on, a throw at the step boundary, and the
 * slice's lifetime through the real translator.
 */
import { _resetEventBus, getEventBus, initializeEventBus } from "@iracedeck/event-bus";
import {
  CarLeftRight,
  ReplayStateTracker,
  type SDKController,
  SessionState,
  type TelemetryCallback,
  type TelemetryData,
  TrkLoc,
} from "@iracedeck/iracing-sdk";
import type { ILogger } from "@iracedeck/logger";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createStartGridState, type StartGridState } from "../state.js";
import { createTickStepBoundary, TickSteps } from "../tick-steps.js";
import { _resetSimEventsIracing, initializeSimEventsIracing, readSimState } from "../translator.js";
import { stepStartGrid } from "./start-grid.js";

/** A six-car grid, ranks by carIdx; carIdx 6 (the pace car) is not on it. */
const GRID = Object.freeze([3, 1, 2, 4, 5, 6]);
const PACE_CAR = 6;
const PACE_CARS: ReadonlySet<number> = new Set([PACE_CAR]);

/** Every car of the grid in the world and on the circuit, the pace car too. */
function gridTelemetry(overrides: { lapDistPct?: number[]; surfaces?: number[] } = {}): TelemetryData {
  return {
    CarIdxLapDistPct: overrides.lapDistPct ?? [0.9, 0.95, 0.93, 0.88, 0.86, 0.84, 0.97],
    CarIdxTrackSurface: overrides.surfaces ?? new Array<number>(7).fill(TrkLoc.OnTrack),
  } as unknown as TelemetryData;
}

/** The starter flags the step recorded, as carIdx lists. */
function starters(slice: StartGridState): number[] {
  return slice.starters.flatMap((isStarter, carIdx) => (isStarter ? [carIdx] : []));
}

describe("stepStartGrid — the starter rule", () => {
  it("counts every car ranked on the grid, in the world and on the circuit", () => {
    const slice = createStartGridState();

    stepStartGrid(slice, gridTelemetry(), GRID, "grid", PACE_CARS);

    expect(slice.grid).toBe(GRID);
    expect(starters(slice)).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it("leaves out a car not ranked on the grid", () => {
    const slice = createStartGridState();

    stepStartGrid(slice, gridTelemetry(), [3, 1, 0, 4, 5, 2], "grid", PACE_CARS);

    expect(starters(slice)).toEqual([0, 1, 3, 4, 5]);
  });

  it("leaves out a car out of the world by its lap fraction (a no-show)", () => {
    const slice = createStartGridState();
    const lapDistPct = [0.9, -1, 0.93, 0.88, 0.86, 0.84, 0.97];

    // Surface still OnTrack: the lap fraction alone excludes it.
    stepStartGrid(slice, gridTelemetry({ lapDistPct }), GRID, "grid", PACE_CARS);

    expect(starters(slice)).toEqual([0, 2, 3, 4, 5]);
  });

  it("leaves out a car whose surface reads NotInWorld", () => {
    const slice = createStartGridState();
    const surfaces = new Array<number>(7).fill(TrkLoc.OnTrack);

    surfaces[3] = TrkLoc.NotInWorld;
    stepStartGrid(slice, gridTelemetry({ surfaces }), GRID, "grid", PACE_CARS);

    expect(starters(slice)).toEqual([0, 1, 2, 4, 5]);
  });

  it("leaves out a car in the world but off the circuit (a pit-lane starter)", () => {
    const slice = createStartGridState();
    const surfaces = new Array<number>(7).fill(TrkLoc.OnTrack);

    surfaces[2] = TrkLoc.InPitStall;
    surfaces[4] = TrkLoc.AproachingPits;
    stepStartGrid(slice, gridTelemetry({ surfaces }), GRID, "grid", PACE_CARS);

    expect(starters(slice)).toEqual([0, 1, 3, 5]);
  });

  it("counts a car beside the racing surface (OffTrack) as on the circuit", () => {
    const slice = createStartGridState();
    const surfaces = new Array<number>(7).fill(TrkLoc.OnTrack);

    surfaces[5] = TrkLoc.OffTrack;
    stepStartGrid(slice, gridTelemetry({ surfaces }), GRID, "grid", PACE_CARS);

    expect(starters(slice)).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it("leaves out the pace car even when the grid ranks it", () => {
    const slice = createStartGridState();

    stepStartGrid(slice, gridTelemetry(), [3, 1, 2, 4, 5, 6, 7], "grid", PACE_CARS);
    expect(starters(slice)).toEqual([0, 1, 2, 3, 4, 5]);

    // Positive control: with no pace car known, the same car counts.
    stepStartGrid(slice, gridTelemetry(), [3, 1, 2, 4, 5, 6, 7], "grid", new Set());
    expect(starters(slice)).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });

  it("has no starters without CarIdxTrackSurface", () => {
    const slice = createStartGridState();
    const telemetry = { CarIdxLapDistPct: [0.9, 0.95, 0.93, 0.88, 0.86, 0.84] } as unknown as TelemetryData;

    expect(stepStartGrid(slice, telemetry, GRID, "grid", PACE_CARS)).toEqual({
      grid: GRID,
      starters: [false, false, false, false, false, false],
    });
  });

  it("freezes the starter flags it records", () => {
    const slice = createStartGridState();

    stepStartGrid(slice, gridTelemetry(), GRID, "grid", PACE_CARS);

    expect(Object.isFrozen(slice.starters)).toBe(true);
  });
});

describe("stepStartGrid — the record and its view", () => {
  it("returns null before any grid tick, and records nothing on another source", () => {
    const slice = createStartGridState();

    expect(stepStartGrid(slice, gridTelemetry(), GRID, "live", PACE_CARS)).toBeNull();
    expect(stepStartGrid(slice, gridTelemetry(), GRID, "replay", PACE_CARS)).toBeNull();
    expect(slice).toEqual(createStartGridState());
  });

  it("keeps the last grid tick's record", () => {
    const slice = createStartGridState();
    const later = Object.freeze([1, 2, 3, 4, 5, 6]);
    const surfaces = new Array<number>(7).fill(TrkLoc.OnTrack);

    stepStartGrid(slice, gridTelemetry(), GRID, "grid", PACE_CARS);
    surfaces[1] = TrkLoc.InPitStall;

    const view = stepStartGrid(slice, gridTelemetry({ surfaces }), later, "grid", PACE_CARS);

    expect(view?.grid).toBe(later);
    expect(slice.grid).toBe(later);
    expect(starters(slice)).toEqual([0, 2, 3, 4, 5]);
  });

  it("keeps the record on a tick of another source and returns its view", () => {
    const slice = createStartGridState();
    const gridView = stepStartGrid(slice, gridTelemetry(), GRID, "grid", PACE_CARS);
    // After the green: every car out of the world and a lap-progress order —
    // none of it reaches the record.
    const live = [6, 5, 4, 3, 2, 1];
    const away = gridTelemetry({ lapDistPct: new Array<number>(7).fill(-1) });

    const liveView = stepStartGrid(slice, away, live, "live", PACE_CARS);

    expect(liveView).toEqual(gridView);
    expect(liveView?.grid).toBe(GRID);
    expect(liveView?.starters).toBe(gridView?.starters);
    expect(stepStartGrid(slice, away, live, "replay", PACE_CARS)).toEqual(gridView);
  });

  it("hands on the slice's own arrays", () => {
    const slice = createStartGridState();
    const view = stepStartGrid(slice, gridTelemetry(), GRID, "grid", PACE_CARS);

    expect(view?.grid).toBe(slice.grid);
    expect(view?.starters).toBe(slice.starters);
  });

  it("leaves the previous record whole when a grid tick throws", () => {
    const slice = createStartGridState();

    stepStartGrid(slice, gridTelemetry(), GRID, "grid", PACE_CARS);

    const before = { grid: slice.grid, starters: slice.starters };
    const broken = {
      CarIdxLapDistPct: [0.9, 0.95, 0.93, 0.88, 0.86, 0.84, 0.97],
      get CarIdxTrackSurface(): never {
        throw new Error("surface broke");
      },
    } as unknown as TelemetryData;

    expect(() => stepStartGrid(slice, broken, [1, 2, 3, 4, 5, 6], "grid", PACE_CARS)).toThrow("surface broke");
    expect(slice.grid).toBe(before.grid);
    expect(slice.starters).toBe(before.starters);
  });
});

describe("stepStartGrid — at the step boundary", () => {
  function silentLogger(): ILogger {
    const logger: ILogger = {
      trace: () => undefined,
      debug: () => undefined,
      info: () => undefined,
      warn: () => undefined,
      error: () => undefined,
      withLevel: () => logger,
      createScope: () => logger,
    };

    return logger;
  }

  it("hands on null when the step throws, never the last tick's view", () => {
    const steps = new TickSteps({
      boundary: createTickStepBoundary({ logger: silentLogger(), now: () => 0 }),
      prefix: "translator:",
    });
    const slice = createStartGridState();
    const run = (telemetry: TelemetryData) =>
      steps.fallbackValue("stepStartGrid", null, () => stepStartGrid(slice, telemetry, GRID, "grid", PACE_CARS));

    expect(run(gridTelemetry())).toEqual({ grid: GRID, starters: [true, true, true, true, true, true] });

    const broken = {
      CarIdxLapDistPct: [],
      get CarIdxTrackSurface(): never {
        throw new Error("surface broke");
      },
    } as unknown as TelemetryData;

    expect(run(broken)).toBeNull();
    // The next tick that reads is handed the record again.
    expect(run(gridTelemetry())).toEqual({ grid: GRID, starters: [true, true, true, true, true, true] });
  });
});

describe("the startGrid slice through the translator", () => {
  type MockController = SDKController & {
    __tick: (telemetry: TelemetryData) => void;
    __setSessionInfo: (info: Record<string, unknown> | null) => void;
  };

  function createMockController(): MockController {
    const subscribers = new Map<string, TelemetryCallback>();
    let sessionInfo: Record<string, unknown> | null = null;
    const replayState = new ReplayStateTracker();
    const controller = {
      subscribe: (id: string, cb: TelemetryCallback) => {
        subscribers.set(id, cb);
        cb(null, false);
      },
      unsubscribe: (id: string) => {
        subscribers.delete(id);
      },
      getSessionInfo: () => sessionInfo,
      getReplayState: (nowMs: number = Date.now()) => replayState.read(nowMs),
      noteReplayLeftForLive: (nowMs: number = Date.now()) => replayState.noteLeftForLive(nowMs),
      // The translator registers its pause listener at init (#1759).
      onPauseChange: () => () => undefined,
      getPauseState: () => ({ paused: false, sinceMs: null, lastTick: null, lastAdvanceAt: null }),
      getSessionInfoHealth: () => ({ repairedKeys: [], failed: null, legacyMode: false }),
    } as unknown as MockController;

    controller.__tick = (telemetry) => {
      replayState.step(telemetry, sessionInfo, Date.now());

      for (const cb of [...subscribers.values()]) cb(telemetry, true);
    };
    controller.__setSessionInfo = (info) => {
      sessionInfo = info;
    };

    return controller;
  }

  function createMockLogger(): ILogger {
    return {
      trace: vi.fn(),
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
      withLevel: vi.fn(),
      createScope: vi.fn(),
    } as unknown as ILogger;
  }

  /** A four-car race, the player at carIdx 0 third on the grid, the pace car at carIdx 4. */
  const SESSION_INFO = {
    WeekendInfo: { TrackID: 42, TrackLength: "4.00 km", SimMode: "full", SubSessionID: 1 },
    SessionInfo: { Sessions: [{ SessionNum: 0, SessionType: "Race" }] },
    DriverInfo: {
      DriverCarIdx: 0,
      PaceCarIdx: 4,
      Drivers: [0, 1, 2, 3].map((CarIdx) => ({ CarIdx, CarClassID: 10, CarNumber: `${CarIdx + 1}` })),
    },
    QualifyResultsInfo: {
      Results: [
        { CarIdx: 1, Position: 0 },
        { CarIdx: 2, Position: 1 },
        { CarIdx: 0, Position: 2 },
        { CarIdx: 3, Position: 3 },
      ],
    },
  };

  function raceTick(overrides: Partial<TelemetryData> = {}): TelemetryData {
    return {
      SessionTime: 10,
      OnPitRoad: false,
      PlayerCarInPitStall: false,
      IsOnTrack: true,
      IsReplayPlaying: false,
      PlayerTrackSurface: TrkLoc.OnTrack,
      PlayerCarMyIncidentCount: 0,
      PlayerCarIdx: 0,
      SessionFlags: 0,
      SessionNum: 0,
      SessionState: SessionState.GetInCar,
      PitSvFlags: 0,
      EngineWarnings: 0,
      Speed: 0,
      CarLeftRight: CarLeftRight.Off,
      RPM: 0,
      Lap: 0,
      LapCompleted: -1,
      LapDistPct: 0.9,
      FuelLevel: 10,
      CarIdxLapCompleted: [-1, -1, -1, -1, -1],
      // carIdx 3 never joined: out of the world on the grid.
      CarIdxLapDistPct: [0.9, 0.95, 0.93, -1, 0.97],
      CarIdxTrackSurface: [TrkLoc.OnTrack, TrkLoc.OnTrack, TrkLoc.OnTrack, TrkLoc.NotInWorld, TrkLoc.OnTrack],
      CarIdxOnPitRoad: [false, false, false, false, false],
      CarIdxClass: [10, 10, 10, 10, 11],
      ...overrides,
    } as TelemetryData;
  }

  let controller: MockController;

  function startTranslator(): void {
    controller = createMockController();
    controller.__setSessionInfo(SESSION_INFO);
    initializeSimEventsIracing(getEventBus(), controller, createMockLogger(), { onStepError: "rethrow" });
  }

  function startGridSlice(): StartGridState {
    const snapshot = readSimState();

    if (!snapshot.initialized) throw new Error("translator not initialized");

    return snapshot.raw.state.startGrid;
  }

  beforeEach(() => {
    _resetEventBus();
    initializeEventBus();
  });

  afterEach(() => {
    _resetSimEventsIracing();
    vi.useRealTimers();
  });

  it("records the grid and its starters on a pre-green race tick, and keeps them past the green", () => {
    startTranslator();
    controller.__tick(raceTick());

    expect(startGridSlice().grid).toEqual([3, 1, 2, 4]);
    expect(starters(startGridSlice())).toEqual([0, 1, 2]);

    // The green: a lap-progress order, and carIdx 3 in the world now. The record stands.
    controller.__tick(
      raceTick({
        SessionTime: 11,
        SessionState: SessionState.Racing,
        LapCompleted: 0,
        CarIdxLapCompleted: [0, 0, 0, 0, 0],
        CarIdxLapDistPct: [0.01, 0.03, 0.02, 0.005, 0.04],
        CarIdxTrackSurface: new Array<number>(5).fill(TrkLoc.OnTrack),
      }),
    );

    expect(startGridSlice().grid).toEqual([3, 1, 2, 4]);
    expect(starters(startGridSlice())).toEqual([0, 1, 2]);
  });

  it("is wiped whole at a replay glance", () => {
    vi.useFakeTimers();
    startTranslator();
    controller.__tick(raceTick());

    expect(startGridSlice().grid).not.toBeNull();

    controller.__tick(raceTick({ IsReplayPlaying: true, IsOnTrack: false }));

    expect(startGridSlice()).toEqual(createStartGridState());
  });

  it("is recreated at a session change", () => {
    startTranslator();
    controller.__tick(raceTick());

    expect(startGridSlice().grid).not.toBeNull();

    // The next session, already past its green: nothing is recorded again.
    controller.__tick(
      raceTick({
        SessionNum: 1,
        SessionState: SessionState.Racing,
        LapCompleted: 0,
        CarIdxLapCompleted: [0, 0, 0, 0, 0],
        CarIdxLapDistPct: [0.1, 0.3, 0.2, 0.05, 0.4],
      }),
    );

    expect(startGridSlice()).toEqual(createStartGridState());
  });
});
