/**
 * The start-settled diff (issue #1924, epic #623): the settle point, the
 * per-car count against the starters, arming, abandoning, `lapsAfterThis`, and
 * the slice through the real translator (the replay wipe).
 *
 * The diff is called directly with a hand-built start-grid view. Distances
 * are whole thirty-seconds of a lap, exact in binary, so the accrual is exact:
 * the twentieth step reaches 0.625, the twenty-first 0.65625, the first past
 * `START_SETTLED_LAP_FRACTION`.
 */
import { _resetEventBus, getEventBus, initializeEventBus, type SimEventOf } from "@iracedeck/event-bus";
import {
  CarLeftRight,
  Flags,
  ReplayStateTracker,
  type SDKController,
  SessionState,
  type TelemetryCallback,
  type TelemetryData,
  TrkLoc,
} from "@iracedeck/iracing-sdk";
import { type ILogger, silentLogger } from "@iracedeck/logger";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createStartSettledState, type StartSettledState } from "../state.js";
import { _resetSimEventsIracing, initializeSimEventsIracing, readSimState } from "../translator.js";
import type { StartGridView } from "./start-grid.js";
import {
  diffStartSettled,
  resolveLapsAfterThis,
  START_SETTLED_EVENTS,
  START_SETTLED_GIVE_UP_FRACTION,
  START_SETTLED_LAP_FRACTION,
} from "./start-settled.js";
import type { PendingEvent } from "./types.js";

/** One tick's travel: a thirty-second of a lap. */
const STEP = 1 / 32;
/** The steps from the green to the settle point: 21 × 1/32 = 0.65625, the first ≥ 0.65. */
const STEPS_TO_SETTLE = 21;
/** Seconds of session time per tick: 64 s a lap at {@link STEP}. */
const TICK_S = 2;
const PLAYER = 2;
const UNLIMITED_LAPS = 32767;
const UNLIMITED_TIME = 604800;

/** Six cars, carIdx 0–5 starting P1–P6; the player (carIdx 2) starts third. */
const GRID = [1, 2, 3, 4, 5, 6];

/** A start-grid view over `grid`, every ranked car a starter unless `starters` says otherwise. */
function view(grid: readonly number[] = GRID, starters?: readonly boolean[]): StartGridView {
  return {
    grid: Object.freeze([...grid]),
    starters: Object.freeze([...(starters ?? grid.map((rank) => rank > 0))]),
  };
}

type Emitted = PendingEvent<(typeof START_SETTLED_EVENTS)[number]>;

/** A start in progress: the slice, what it published, and the player's lap fraction and session time. */
type Run = {
  slice: StartSettledState;
  events: Emitted[];
  pct: number;
  time: number;
  /** The view handed on every tick that does not name one. */
  view: StartGridView | null;
  /** The live canonical order handed on every tick. */
  order: number[];
  isMultiClass: boolean;
  isRaceSession: boolean;
  /** Telemetry every tick carries, over the defaults. */
  base: Partial<TelemetryData>;
  logger: ILogger;
};

function createRun(overrides: Partial<Omit<Run, "slice" | "events">> = {}): Run {
  return {
    slice: createStartSettledState(),
    events: [],
    pct: 31 / 32,
    time: 100,
    view: view(),
    order: [...GRID],
    isMultiClass: false,
    isRaceSession: true,
    base: {},
    logger: silentLogger,
    ...overrides,
  };
}

/** Run one tick of the diff, the player having moved `advance` of a lap since the last one. */
function tick(
  run: Run,
  options: { advance?: number; telemetry?: Partial<TelemetryData>; view?: StartGridView | null } = {},
): void {
  run.pct = (((run.pct + (options.advance ?? STEP)) % 1) + 1) % 1;
  run.time += TICK_S;

  const telemetry = {
    SessionState: SessionState.Racing,
    SessionFlags: 0,
    SessionTime: run.time,
    SessionLapsRemainEx: 15,
    SessionTimeRemain: UNLIMITED_TIME,
    LapDistPct: run.pct,
    IsOnTrack: true,
    OnPitRoad: false,
    PlayerTrackSurface: TrkLoc.OnTrack,
    CarIdxClass: [10, 10, 10, 10, 10, 10],
    ...run.base,
    ...options.telemetry,
  } as TelemetryData;

  diffStartSettled(
    run.slice,
    telemetry,
    options.view === undefined ? run.view : options.view,
    run.order,
    run.isRaceSession,
    run.isMultiClass,
    PLAYER,
    (event) => run.events.push(event),
    run.logger,
  );
}

/** Pre-green ticks on the grid, the car standing. */
function preGreen(run: Run, state: SessionState = SessionState.GetInCar, count = 2): void {
  for (let i = 0; i < count; i++) tick(run, { advance: 0, telemetry: { SessionState: state } });
}

/** The green tick: the first racing tick, the car not yet moved. */
function green(run: Run, telemetry: Partial<TelemetryData> = {}, startView?: StartGridView | null): void {
  tick(run, { advance: 0, telemetry, view: startView });
}

/** `count` racing ticks at {@link STEP} each. */
function drive(run: Run, count: number, telemetry: Partial<TelemetryData> = {}): void {
  for (let i = 0; i < count; i++) tick(run, { telemetry });
}

/** Pre-green, the green, and up to one step short of the settle point. */
function toTheBrink(run: Run, preGreenState: SessionState = SessionState.GetInCar): void {
  preGreen(run, preGreenState);
  green(run);
  drive(run, STEPS_TO_SETTLE - 1);
}

/** The one event a run published. */
function only(run: Run): SimEventOf<"position.startSettled">["data"] {
  expect(run.events).toHaveLength(1);

  return run.events[0]!.data;
}

describe("diffStartSettled — the settle point", () => {
  it("is the middle of the issue's band", () => {
    expect(START_SETTLED_LAP_FRACTION).toBe(0.65);
    expect((STEPS_TO_SETTLE - 1) * STEP).toBeLessThan(START_SETTLED_LAP_FRACTION);
    expect(STEPS_TO_SETTLE * STEP).toBeGreaterThanOrEqual(START_SETTLED_LAP_FRACTION);
  });

  it("publishes once on a standing start, at 0.65 lap from the green with the S/F wrap folded, and never again", () => {
    const run = createRun();

    // A standing grid behind the line: the first step after the green wraps.
    toTheBrink(run);

    expect(run.slice.phase).toBe("armed");
    expect(run.slice.accrued).toBe((STEPS_TO_SETTLE - 1) * STEP);
    expect(run.events).toEqual([]);

    drive(run, 1);

    expect(run.events).toEqual([
      {
        event: "position.startSettled",
        data: {
          places: 0,
          previousPosition: 3,
          previousClassPosition: 3,
          position: 3,
          classPosition: 3,
          isMultiClass: false,
          lapsAfterThis: 14,
        },
      },
    ]);
    expect(run.slice.phase).toBe("done");

    // Three more laps of the race: the latch holds.
    drive(run, 96);

    expect(run.events).toHaveLength(1);
  });

  it("publishes once on a rolling start, the green edge leaving the formation", () => {
    const run = createRun({ pct: 30 / 32 });

    toTheBrink(run, SessionState.ParadeLaps);

    expect(run.events).toEqual([]);

    drive(run, 1);

    expect(only(run).places).toBe(0);

    drive(run, 96);

    expect(run.events).toHaveLength(1);
  });

  it("counts a small backward jitter as no travel", () => {
    const run = createRun();

    preGreen(run);
    green(run);
    drive(run, 10);
    tick(run, { advance: -1 / 64 });
    drive(run, STEPS_TO_SETTLE - 10 - 1);

    expect(run.events).toEqual([]);

    drive(run, 1);

    expect(run.events).toHaveLength(1);
  });

  it("counts a jitter back across the S/F line as no travel, not as a jump", () => {
    const run = createRun();

    preGreen(run);
    green(run);
    // Across the line: 31/32 → 0.
    drive(run, 1);
    // A nudge back over it: 0 → 63/64, a +0.98 step unfolded.
    tick(run, { advance: -1 / 64 });

    expect(run.slice.phase).toBe("armed");
    expect(run.slice.accrued).toBe(STEP);

    drive(run, STEPS_TO_SETTLE - 2);

    expect(run.events).toEqual([]);

    drive(run, 1);

    expect(run.events).toHaveLength(1);
  });
});

describe("diffStartSettled — places, counted car by car among the starters", () => {
  /** A start that reaches its settle point with `order` as the live order. */
  function settle(order: number[], overrides: Partial<Omit<Run, "slice" | "events">> = {}): Run {
    const run = createRun({ order, ...overrides });

    toTheBrink(run);
    drive(run, 1);

    return run;
  }

  it("counts a clean pass of two cars as two places gained", () => {
    // carIdx 0 and 1, ahead on the grid, are now behind the player, who leads.
    const data = only(settle([2, 3, 1, 4, 5, 6]));

    expect(data).toMatchObject({ places: 2, previousPosition: 3, position: 1, classPosition: 1 });
  });

  it("counts a held position as none", () => {
    expect(only(settle([...GRID])).places).toBe(0);
  });

  it("counts two places lost as minus two", () => {
    // carIdx 3 and 4, behind on the grid, are now ahead of the player.
    const data = only(settle([1, 2, 5, 3, 4, 6]));

    expect(data).toMatchObject({ places: -2, previousPosition: 3, position: 5 });
  });

  it("leaves out two no-shows ahead on the grid, and starts the player first among the starters", () => {
    // carIdx 0 and 1 never took the start; the live order does not rank them.
    // The player passed nobody, though the grid listed them third.
    const data = only(settle([0, 0, 1, 2, 3, 4], { view: view(GRID, [false, false, true, true, true, true]) }));

    expect(data).toMatchObject({ places: 0, previousPosition: 1, previousClassPosition: 1, position: 1 });
  });

  it("leaves out a pit-lane starter that is ahead now", () => {
    // carIdx 5 started from the pit lane (not a starter) and is third now,
    // ahead of the player: not a place lost, though the position fell by one.
    const data = only(settle([1, 2, 4, 5, 6, 3], { view: view(GRID, [true, true, true, true, true, false]) }));

    expect(data).toMatchObject({ places: 0, previousPosition: 3, position: 4 });
  });

  it("counts only the cars of the player's class in a multi-class race", () => {
    // Classes by carIdx: the player (10) shares a class with carIdx 0 and 4.
    // carIdx 0 (class 10) was ahead and is behind now: gained. carIdx 1
    // (class 11) went from ahead to behind and carIdx 3 (class 11) from behind
    // to ahead: neither counts.
    const run = settle([3, 5, 2, 1, 4, 6], {
      isMultiClass: true,
      base: { CarIdxClass: [10, 11, 10, 11, 10, 11] },
    });

    expect(only(run)).toEqual({
      places: 1,
      previousPosition: 3,
      previousClassPosition: 2,
      position: 2,
      classPosition: 1,
      isMultiClass: true,
      lapsAfterThis: 14,
    });
  });

  it("counts a car frozen after a lap-one crash that the player drove past as a place gained", () => {
    // carIdx 1 stopped on lap one; the canonical order holds it at its anchor,
    // which the player has passed: it ranks behind the player now.
    const data = only(settle([1, 4, 2, 3, 5, 6]));

    expect(data).toMatchObject({ places: 1, previousPosition: 3, position: 2 });
  });

  it("omits the class fields when the classes cannot place the player", () => {
    const data = only(settle([...GRID], { base: { CarIdxClass: undefined } }));

    expect(data).toEqual({ places: 0, previousPosition: 3, position: 3, isMultiClass: false, lapsAfterThis: 14 });
  });

  it("waits, armed, while the live order does not rank the player, and publishes once it does", () => {
    const run = createRun({ order: [1, 2, 0, 3, 4, 5] });

    toTheBrink(run);
    drive(run, 3);

    expect(run.events).toEqual([]);
    expect(run.slice.phase).toBe("armed");

    run.order = [1, 2, 3, 4, 5, 6];
    drive(run, 1);

    expect(only(run).position).toBe(3);
  });

  it("gives the start up, unpublished, once a full lap has passed with the player still unranked", () => {
    expect(START_SETTLED_GIVE_UP_FRACTION).toBe(1);

    const run = createRun({ order: [1, 2, 0, 3, 4, 5] });

    toTheBrink(run);
    // 20 steps so far; the 32nd since the green completes the lap.
    drive(run, 11);

    expect(run.slice.phase).toBe("armed");

    drive(run, 1);

    expect(run.slice.phase).toBe("done");

    run.order = [1, 2, 3, 4, 5, 6];
    drive(run, 40);

    expect(run.events).toEqual([]);
  });

  it("does not publish on the tick that first ranks the player if it is past the give-up point", () => {
    const run = createRun({ order: [1, 2, 0, 3, 4, 5] });

    toTheBrink(run);
    // 31 steps since the green: 31/32, one short of the full lap.
    drive(run, 11);

    expect(run.slice.phase).toBe("armed");

    run.order = [1, 2, 3, 4, 5, 6];
    drive(run, 1);

    expect(run.events).toEqual([]);
    expect(run.slice.phase).toBe("done");
  });

  it("gives the start up once a full lap has passed without a start-grid view", () => {
    const run = createRun();

    toTheBrink(run);
    run.view = null;
    drive(run, 12);

    expect(run.slice.phase).toBe("done");

    run.view = view();
    drive(run, 40);

    expect(run.events).toEqual([]);
  });

  it("waits while a single-class race reads the player's class as no class id", () => {
    // The class screen would read -1 as a class of its own and drop every car.
    const run = createRun({ base: { CarIdxClass: [10, 10, -1, 10, 10, 10] } });

    toTheBrink(run);
    drive(run, 3);

    expect(run.events).toEqual([]);
    expect(run.slice.phase).toBe("armed");
  });

  it("waits while a multi-class race cannot place the player in their class", () => {
    const run = createRun({ isMultiClass: true, base: { CarIdxClass: [10, 11, -1, 11, 10, 11] } });

    toTheBrink(run);
    drive(run, 3);

    expect(run.events).toEqual([]);
    expect(run.slice.phase).toBe("armed");
  });
});

describe("diffStartSettled — arming", () => {
  it("never arms without a start-grid view (a late join, no qualifying grid)", () => {
    const run = createRun({ view: null });

    toTheBrink(run);
    drive(run, 40);

    expect(run.events).toEqual([]);
    expect(run.slice.phase).toBe("waiting");
  });

  it("never arms when the player is not a starter", () => {
    const run = createRun({ view: view(GRID, [true, true, false, true, true, true]) });

    toTheBrink(run);
    drive(run, 40);

    expect(run.events).toEqual([]);
  });

  it("never arms when the player is out of the car on the green tick", () => {
    const run = createRun();

    preGreen(run);
    green(run, { IsOnTrack: false });
    drive(run, 40);

    expect(run.events).toEqual([]);
  });

  it("never arms when the player is on pit road on the green tick", () => {
    const run = createRun();

    preGreen(run);
    green(run, { OnPitRoad: true });
    drive(run, 40);

    expect(run.events).toEqual([]);
  });

  it("never arms when the player's lap distance is unreadable on the green tick", () => {
    const run = createRun();

    preGreen(run);
    green(run, { LapDistPct: -1 });
    drive(run, 40);

    expect(run.events).toEqual([]);
    expect(run.slice.phase).toBe("waiting");
  });

  it("never arms without a pre-green tick of its own (connected after the green)", () => {
    const run = createRun();

    drive(run, 40);

    expect(run.events).toEqual([]);
    expect(run.slice.phase).toBe("waiting");
  });

  it("does nothing outside a race, and clears the slice there", () => {
    const run = createRun({ isRaceSession: false });

    toTheBrink(run);
    drive(run, 40);

    expect(run.events).toEqual([]);
    expect(run.slice).toEqual(createStartSettledState());
  });

  it("publishes nothing on an armed tick without a view, keeps measuring, and fires on the next tick that has one", () => {
    const run = createRun();

    toTheBrink(run);
    tick(run, { view: null });

    expect(run.events).toEqual([]);
    expect(run.slice.phase).toBe("armed");
    // The tick's travel was folded in: nothing is lost across it.
    expect(run.slice.accrued).toBe(STEPS_TO_SETTLE * STEP);
    expect(run.slice.lastLapDistPct).toBe(run.pct);

    drive(run, 1);

    expect(only(run).places).toBe(0);
  });

  it("still abandons on a tick without a view", () => {
    const run = createRun();

    preGreen(run);
    green(run);
    drive(run, 5);
    tick(run, { view: null, telemetry: { OnPitRoad: true } });
    drive(run, 40);

    expect(run.events).toEqual([]);
    expect(run.slice.phase).toBe("done");
  });
});

describe("diffStartSettled — abandoning", () => {
  /** Arm, drive ten steps, put `telemetry` on one tick (or `advance` the car), then drive on past the settle point. */
  function abandonWith(options: { telemetry?: Partial<TelemetryData>; advance?: number }): Run {
    const run = createRun();

    preGreen(run);
    green(run);
    drive(run, 10);
    tick(run, options);
    drive(run, 40);

    return run;
  }

  it.each([
    ["pit road", { telemetry: { OnPitRoad: true } }],
    ["leaving the car", { telemetry: { IsOnTrack: false } }],
    ["the player out of the world", { telemetry: { PlayerTrackSurface: TrkLoc.NotInWorld } }],
    ["a teleport forward", { advance: 0.2 }],
    ["a teleport backward", { advance: -0.2 }],
    ["the race ending first", { telemetry: { SessionState: SessionState.Checkered } }],
  ])("abandons the start for good on %s", (_name, options) => {
    const run = abandonWith(options);

    expect(run.events).toEqual([]);
    expect(run.slice.phase).toBe("done");
  });

  it("does not abandon under a full-course caution, and publishes under it", () => {
    const run = createRun();

    preGreen(run);
    green(run);
    drive(run, 5);
    drive(run, STEPS_TO_SETTLE - 5, { SessionFlags: Flags.Caution | Flags.CautionWaving });

    expect(only(run).places).toBe(0);
  });

  it("publishes nothing on a tick OnPitRoad turns true, the one that reaches the settle point included", () => {
    // The start review's `endsOn: pitLane.entered` exemption rests on this:
    // `diffPitLane` publishes the entry earlier in the same tick, and this diff
    // never publishes on it.
    const run = createRun();

    toTheBrink(run);
    tick(run, { telemetry: { OnPitRoad: true } });

    expect(run.events).toEqual([]);

    drive(run, 40);

    expect(run.events).toEqual([]);
  });

  it("takes an Invalid session state mid-race as no restart, so a published start is not published again", () => {
    const run = createRun();

    toTheBrink(run);
    drive(run, 1);

    expect(run.events).toHaveLength(1);

    tick(run, { advance: 0, telemetry: { SessionState: SessionState.Invalid } });
    drive(run, 60);

    expect(run.events).toHaveLength(1);
    expect(run.slice.phase).toBe("done");
  });

  it("leaves an armed start measuring through an Invalid session state", () => {
    const run = createRun();

    toTheBrink(run);
    tick(run, { advance: 0, telemetry: { SessionState: SessionState.Invalid } });

    expect(run.slice.phase).toBe("armed");

    drive(run, 1);

    expect(run.events).toHaveLength(1);
  });

  it.each([
    ["pit road", { OnPitRoad: true }],
    ["the player out of the car", { IsOnTrack: false }],
    ["the player out of the world", { PlayerTrackSurface: TrkLoc.NotInWorld }],
  ])("abandons an armed start on an Invalid session state showing %s", (_name, car) => {
    // The next racing tick's step spans the Invalid ticks, so a visit seen
    // only there would otherwise count as travel.
    const run = createRun();

    toTheBrink(run);
    tick(run, { advance: 0, telemetry: { SessionState: SessionState.Invalid, ...car } });

    expect(run.slice.phase).toBe("done");

    drive(run, 40);

    expect(run.events).toEqual([]);
  });

  it("leaves a waiting slice as it was on an Invalid session state showing pit road", () => {
    const run = createRun();

    preGreen(run);
    tick(run, { advance: 0, telemetry: { SessionState: SessionState.Invalid, OnPitRoad: true } });

    expect(run.slice).toEqual({ ...createStartSettledState(), lastTickPreGreen: true });
  });

  it("never arms on a green after only Invalid ticks (a connect mid-race)", () => {
    const run = createRun();

    tick(run, { advance: 0, telemetry: { SessionState: SessionState.Invalid } });
    green(run);
    drive(run, 40);

    expect(run.events).toEqual([]);
    expect(run.slice.phase).toBe("waiting");
  });

  it("re-arms for a restart: a pre-green tick after an abandoned start, then a new green", () => {
    const run = abandonWith({ telemetry: { OnPitRoad: true } });

    preGreen(run);

    expect(run.slice).toEqual({ ...createStartSettledState(), lastTickPreGreen: true });

    green(run);
    drive(run, STEPS_TO_SETTLE);

    expect(run.events).toHaveLength(1);
  });

  it("re-arms for a restart after a published start, and publishes the new start once", () => {
    const run = createRun();

    toTheBrink(run);
    drive(run, 1);
    drive(run, 10);
    preGreen(run, SessionState.Warmup);
    green(run);
    drive(run, STEPS_TO_SETTLE);
    drive(run, 40);

    expect(run.events).toHaveLength(2);
  });

  it("resets an armed start on a pre-green tick, and measures the next one from its own green", () => {
    const run = createRun();

    preGreen(run);
    green(run);
    drive(run, 15);
    preGreen(run, SessionState.ParadeLaps, 1);

    expect(run.slice.phase).toBe("waiting");

    green(run);
    drive(run, STEPS_TO_SETTLE - 1);

    expect(run.events).toEqual([]);

    drive(run, 1);

    expect(run.events).toHaveLength(1);
  });

  it("logs one info line when it publishes and one when it abandons", () => {
    const info = vi.fn();
    const logger = { ...silentLogger, info, debug: vi.fn() } as unknown as ILogger;
    const published = createRun({ logger });

    toTheBrink(published);
    drive(published, 1);

    expect(info.mock.calls).toEqual([["Start settled"]]);

    info.mockClear();
    const abandoned = createRun({ logger });

    preGreen(abandoned);
    green(abandoned);
    drive(abandoned, 3);
    tick(abandoned, { telemetry: { OnPitRoad: true } });
    drive(abandoned, 40);

    expect(info.mock.calls).toEqual([["Start settle abandoned"]]);
  });
});

describe("diffStartSettled — lapsAfterThis", () => {
  function settleWith(base: Partial<TelemetryData>): number | null {
    const run = createRun({ base });

    toTheBrink(run);
    drive(run, 1);

    return only(run).lapsAfterThis;
  }

  it("is the lap side in a pure lap race: the laps to go less the one in progress", () => {
    expect(settleWith({ SessionLapsRemainEx: 15, SessionTimeRemain: UNLIMITED_TIME })).toBe(14);
  });

  it("is null with no lap cap", () => {
    expect(settleWith({ SessionLapsRemainEx: UNLIMITED_LAPS, SessionTimeRemain: 1200 })).toBeNull();
  });

  it("is null in a dual-limit race whose clock ends it first", () => {
    // 42 s for 21/32 lap is 64 s a lap: 600 s is 9.375 laps from here, 9 after
    // the current lap (the player at 0.625), against 29 by the counter.
    expect(settleWith({ SessionLapsRemainEx: 30, SessionTimeRemain: 600 })).toBeNull();
  });

  it("is null in a dual-limit race whose clock has already expired", () => {
    expect(settleWith({ SessionLapsRemainEx: 5, SessionTimeRemain: -1 })).toBeNull();
  });

  it("is the lap side in a dual-limit race whose lap cap ends it first", () => {
    expect(settleWith({ SessionLapsRemainEx: 5, SessionTimeRemain: 600 })).toBe(4);
  });

  it("is null in a dual-limit race whose clock estimate cannot be made", () => {
    // No session time: neither the green's nor this tick's.
    expect(settleWith({ SessionLapsRemainEx: 5, SessionTimeRemain: 600, SessionTime: undefined })).toBeNull();
  });

  it("is null with a clock and no distance driven yet", () => {
    const telemetry = { SessionLapsRemainEx: 5, SessionTimeRemain: 600, SessionTime: 160 } as TelemetryData;

    expect(resolveLapsAfterThis(telemetry, 100, 0, 0.5)).toBeNull();
    expect(resolveLapsAfterThis(telemetry, 160, 0.5, 0.5)).toBeNull();
    expect(resolveLapsAfterThis(telemetry, null, 0.5, 0.5)).toBeNull();
    // The same reading with an estimate: the lap cap binds.
    expect(resolveLapsAfterThis(telemetry, 100, 0.5, 0.5)).toBe(4);
  });

  it("is the lap side when only the lap counter is known", () => {
    const telemetry = { SessionLapsRemainEx: 3 } as TelemetryData;

    expect(resolveLapsAfterThis(telemetry, null, 0, 0.5)).toBe(2);
  });
});

describe("diffStartSettled — the replay wipe", () => {
  it("leaves a start silent once its slice is wiped on lap one, even with the start-grid view intact", () => {
    const run = createRun();

    preGreen(run);
    green(run);
    drive(run, 10);
    // The replay wipe recreates the slice (it is not in `preservedAcrossReplay`).
    Object.assign(run.slice, createStartSettledState());
    drive(run, 60);

    expect(run.events).toEqual([]);
    expect(run.slice.phase).toBe("waiting");
  });
});

describe("the startSettled slice through the translator", () => {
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

  /** A four-car race, the player at carIdx 0 third on the grid behind carIdx 1 and 2, the pace car at carIdx 4. */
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

  /** Where each car stands on the grid, as lap fractions (carIdx 3 is out of the world). */
  const GRID_PCT = [0.02, 0.06, 0.04, -1, 0.1];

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
      SessionLapsRemainEx: 10,
      SessionTimeRemain: UNLIMITED_TIME,
      PitSvFlags: 0,
      EngineWarnings: 0,
      Speed: 0,
      CarLeftRight: CarLeftRight.Off,
      RPM: 0,
      Lap: 0,
      LapCompleted: -1,
      LapDistPct: GRID_PCT[0],
      FuelLevel: 10,
      CarIdxLapCompleted: [-1, -1, -1, -1, -1],
      CarIdxLapDistPct: [...GRID_PCT],
      CarIdxTrackSurface: [TrkLoc.OnTrack, TrkLoc.OnTrack, TrkLoc.OnTrack, TrkLoc.NotInWorld, TrkLoc.OnTrack],
      CarIdxOnPitRoad: [false, false, false, false, false],
      CarIdxClass: [10, 10, 10, 10, 11],
      ...overrides,
    } as TelemetryData;
  }

  /**
   * A racing tick `steps` thirty-seconds of a lap past the green, every car in
   * the world moving alike but carIdx 2, which drops back 0.005 lap a tick
   * (the player passes it on the fifth tick), and the pace car, which has
   * left the circuit.
   */
  function racingTick(steps: number, sessionTime: number): TelemetryData {
    const moved = (pct: number) => (pct < 0 ? -1 : pct + steps * STEP);
    const pct = GRID_PCT.map(moved);

    pct[2] = moved(GRID_PCT[2]!) - steps * 0.005;
    pct[4] = -1;

    return raceTick({
      CarIdxTrackSurface: [TrkLoc.OnTrack, TrkLoc.OnTrack, TrkLoc.OnTrack, TrkLoc.NotInWorld, TrkLoc.NotInWorld],
      SessionTime: sessionTime,
      SessionState: SessionState.Racing,
      LapCompleted: 0,
      LapDistPct: pct[0],
      Speed: 50,
      CarIdxLapCompleted: [0, 0, 0, -1, 0],
      CarIdxLapDistPct: pct,
    });
  }

  let controller: MockController;
  let events: SimEventOf<"position.startSettled">[];

  function startTranslator(): void {
    controller = createMockController();
    controller.__setSessionInfo(SESSION_INFO);
    initializeSimEventsIracing(getEventBus(), controller, silentLogger, { onStepError: "rethrow" });
    getEventBus().subscribe("position.startSettled", (ev) => {
      events.push(ev);
    });
  }

  function startSettledSlice(): StartSettledState {
    const snapshot = readSimState();

    if (!snapshot.initialized) throw new Error("translator not initialized");

    return snapshot.raw.state.startSettled;
  }

  beforeEach(() => {
    _resetEventBus();
    initializeEventBus();
    events = [];
  });

  afterEach(() => {
    _resetSimEventsIracing();
    vi.useRealTimers();
  });

  it("publishes once for a start it saw from the grid, counting only the cars that took it", () => {
    startTranslator();
    controller.__tick(raceTick());

    for (let steps = 0; steps <= STEPS_TO_SETTLE + 20; steps++) controller.__tick(racingTick(steps, 20 + steps));

    expect(events.map((ev) => ev.data)).toEqual([
      {
        places: 1,
        previousPosition: 3,
        previousClassPosition: 3,
        position: 2,
        classPosition: 2,
        isMultiClass: false,
        lapsAfterThis: 9,
      },
    ]);
  });

  it("is wiped whole at a replay glance on lap one, and the start stays silent after it", () => {
    vi.useFakeTimers();
    startTranslator();
    controller.__tick(raceTick());

    for (let steps = 0; steps <= 5; steps++) controller.__tick(racingTick(steps, 20 + steps));

    expect(startSettledSlice().phase).toBe("armed");

    controller.__tick(raceTick({ IsReplayPlaying: true, IsOnTrack: false, SessionState: SessionState.Racing }));

    expect(startSettledSlice()).toEqual(createStartSettledState());

    // Back in the car on lap one, past where the settle point falls.
    vi.advanceTimersByTime(2000);

    for (let steps = 6; steps <= STEPS_TO_SETTLE + 20; steps++) {
      controller.__tick(racingTick(steps, 20 + steps));
      vi.advanceTimersByTime(16);
    }

    // Not vacuous: the order steps ran on the live ticks after the glance (the
    // overtake diff seeded on them), so this diff ran too and stayed waiting.
    const snapshot = readSimState();

    expect(snapshot.initialized && snapshot.raw.state.overtakes.initialized).toBe(true);
    expect(startSettledSlice().phase).toBe("waiting");
    expect(events).toEqual([]);
  });
});
