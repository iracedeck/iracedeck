/**
 * The player's pit stop through the real tick (issue #1756): the canonical
 * order, the roster and the replay wipe as `handleTick` wires
 * them. An ordinary stop P5 → P8 publishes `position.pitVisitSettled` once, ten
 * seconds after the blend-line tick, with no overtake line for the cars that
 * passed in the stop, the merge included, and a drive-through does the same. A
 * place gained in the visit on a car that pitted too is in the count, and gets
 * no overtake line either, nor the pitted-cars line (#943), whose quiet
 * window the hold drops silently. A stop keeps its window while the
 * driver is away from the car, through the garage, a replay and "Drive"
 * (Niklas's ruling of 2026-12-20), and through a glance from the rejoin tail,
 * and counts its places car by car, leaving out the cars a replay wipe makes
 * it unable to place: a car towed to its box during a replay is left out, one
 * that was in the pit lane before it is kept. The rules themselves are pinned
 * in `diff/pit-stop-position.test.ts`.
 */
import { _resetEventBus, getEventBus, initializeEventBus, type SimEventOf } from "@iracedeck/event-bus";
import {
  CarLeftRight,
  REPLAY_EXIT_GRACE_MS,
  ReplayStateTracker,
  type SDKController,
  SessionState,
  type TelemetryCallback,
  type TelemetryData,
  TrkLoc,
} from "@iracedeck/iracing-sdk";
import { silentLogger } from "@iracedeck/logger";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PIT_STOP_POSITION_SETTLE_MS } from "./diff/pit-stop-position.js";
import type { PitStopPositionState, TranslatorState } from "./state.js";
import { _resetSimEventsIracing, initializeSimEventsIracing, readSimState } from "./translator.js";

const TICK_MS = 500;
const SETTLE_TICKS = PIT_STOP_POSITION_SETTLE_MS / TICK_MS;
const CARS = 8;
/** Every car's progress per tick at racing speed, in laps. */
const RACING_STEP = 0.004;

type MockController = SDKController & {
  __tick: (telemetry: TelemetryData) => void;
  __disconnect: () => void;
};

/** The roster row of car `carIdx`: a solo driver, `UserID` 100 + carIdx, car number carIdx. */
function driverRow(carIdx: number, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { CarIdx: carIdx, CarClassID: 1, UserID: 100 + carIdx, TeamID: 0, CarNumberRaw: carIdx, ...overrides };
}

/** A single-class race of eight cars; the player is car 0. Session 1 is a race too, for the session change. */
function sessionInfoWith(rows: Record<number, Record<string, unknown>> = {}): Record<string, unknown> {
  return {
    WeekendInfo: { SimMode: "full", TrackID: 1, TrackName: "testtrack" },
    SessionInfo: {
      Sessions: [
        { SessionNum: 0, SessionType: "Race" },
        { SessionNum: 1, SessionType: "Race" },
      ],
    },
    DriverInfo: {
      DriverCarIdx: 0,
      Drivers: Array.from({ length: CARS }, (_, CarIdx) => rows[CarIdx] ?? driverRow(CarIdx)),
    },
  };
}

function createMockController(getSessionInfo: () => Record<string, unknown>): MockController {
  // The translator, then the replay recorder it starts (#1468), notified in
  // subscription order; the debounced replay state (#1324) stepped before each
  // tick, as `SDKController` does.
  const subscribers = new Map<string, TelemetryCallback>();
  const replayState = new ReplayStateTracker();
  const controller = {
    subscribe: (id: string, cb: TelemetryCallback) => {
      subscribers.set(id, cb);
      cb(null, false);
    },
    unsubscribe: (id: string) => {
      subscribers.delete(id);
    },
    getSessionInfo,
    getReplayState: (nowMs: number = Date.now()) => replayState.read(nowMs),
    onPauseChange: () => () => undefined,
    getPauseState: () => ({ paused: false, sinceMs: null, lastTick: null, lastAdvanceAt: null }),
    getSessionInfoHealth: () => ({ repairedKeys: [], failed: null, legacyMode: false }),
    noteReplayLeftForLive: (nowMs: number = Date.now()) => replayState.noteLeftForLive(nowMs),
  } as unknown as MockController;

  controller.__tick = (telemetry) => {
    replayState.step(telemetry, getSessionInfo(), Date.now());

    for (const cb of [...subscribers.values()]) cb(telemetry, true);
  };
  controller.__disconnect = () => {
    for (const cb of [...subscribers.values()]) cb(null, false);
  };

  return controller;
}

/** Where the player's car is on a tick. */
type Place = "circuit" | "approach" | "pitRoad" | "stall" | "exit";

/** The player's progress per tick at each place, in laps. */
const PLAYER_STEP: Record<Place, number> = {
  circuit: RACING_STEP,
  approach: 0.003,
  pitRoad: 0.002,
  stall: 0,
  exit: 0.002,
};

const PLAYER_SURFACE: Record<Place, TrkLoc> = {
  circuit: TrkLoc.OnTrack,
  approach: TrkLoc.AproachingPits,
  pitRoad: TrkLoc.AproachingPits,
  stall: TrkLoc.InPitStall,
  exit: TrkLoc.AproachingPits,
};

/**
 * The field: the player P5 at 5.50 laps, four cars ahead, three behind. Car 5
 * and car 6 are close enough to pass while the player is in the stall; car 7,
 * 0.105 lap back, passes in the exit lane, off pit road. A car can be taken
 * out of the world ({@link vanish}) or put back somewhere else
 * ({@link place}).
 */
class Field {
  readonly progress = [5.5, 5.6, 5.58, 5.56, 5.54, 5.47, 5.44, 5.395];
  readonly step: number[] = Array<number>(CARS).fill(RACING_STEP);
  readonly surface: TrkLoc[] = Array<TrkLoc>(CARS).fill(TrkLoc.OnTrack);
  sessionNum = 0;
  tickIndex = 0;

  constructor(readonly controller: MockController) {}

  /** One tick with the player at `place`; then every car moves on and the clock advances. */
  tick(place: Place, overrides: Partial<TelemetryData> = {}): number {
    const index = this.tickIndex++;
    const player = this.progress[0]!;
    const inWorld = (i: number): boolean => i === 0 || this.surface[i] !== TrkLoc.NotInWorld;

    this.controller.__tick({
      SessionState: SessionState.Racing,
      SessionFlags: 0,
      SessionNum: this.sessionNum,
      SessionTime: 100 + index * (TICK_MS / 1000),
      IsOnTrack: true,
      IsReplayPlaying: false,
      PlayerTrackSurface: PLAYER_SURFACE[place],
      PlayerTrackSurfaceMaterial: 0,
      OnPitRoad: place === "pitRoad" || place === "stall",
      PlayerCarInPitStall: place === "stall",
      PlayerCarMyIncidentCount: 0,
      PlayerIncidents: 0,
      PitSvFlags: 0,
      PitSvTireCompound: 0,
      PlayerTireCompound: 0,
      EngineWarnings: 0,
      Speed: place === "stall" ? 0 : 40,
      CarLeftRight: CarLeftRight.Off,
      DRS_Status: 0,
      P2P_Status: false,
      RPM: 0,
      FuelLevel: 10,
      Lap: Math.floor(player) + 1,
      LapCompleted: Math.floor(player),
      LapDistPct: player - Math.floor(player),
      CarIdxLapCompleted: this.progress.map((p, i) => (inWorld(i) ? Math.floor(p) : -1)),
      CarIdxLapDistPct: this.progress.map((p, i) => (inWorld(i) ? p - Math.floor(p) : -1)),
      CarIdxTrackSurface: this.surface.map((s, i) => (i === 0 ? PLAYER_SURFACE[place] : s)),
      // A field car on a pit surface is past the pit-road line, so its entry is
      // confirmed on the tick it turns in (#1728).
      CarIdxOnPitRoad: this.surface.map((s, i) =>
        i === 0 ? place === "pitRoad" || place === "stall" : s === TrkLoc.AproachingPits || s === TrkLoc.InPitStall,
      ),
      CarIdxClass: this.progress.map(() => 1),
      ...overrides,
    } as TelemetryData);

    this.progress.forEach((p, i) => (this.progress[i] = p + (i === 0 ? PLAYER_STEP[place] : this.step[i]!)));
    vi.advanceTimersByTime(TICK_MS);

    return index;
  }

  run(n: number, place: Place, overrides: Partial<TelemetryData> = {}): void {
    for (let k = 0; k < n; k++) this.tick(place, overrides);
  }

  /** Live ticks with the player out of the car: the garage, Escape held in the box. */
  outOfCar(n: number, place: Place): void {
    this.run(n, place, { IsOnTrack: false });
  }

  /** Live ticks with the player's car out of the world. */
  outOfWorld(n: number): void {
    this.run(n, "stall", { IsOnTrack: false, PlayerTrackSurface: TrkLoc.NotInWorld, PlayerCarInPitStall: false });
  }

  /** Replay-mode ticks: the garage or a replay on screen, the car out of the driver's hands; `during` runs halfway. */
  replayStretch(n: number, place: Place, during: () => void = () => undefined): void {
    this.run(Math.ceil(n / 2), place, { IsReplayPlaying: true, IsOnTrack: false });
    during();
    this.run(Math.floor(n / 2), place, { IsReplayPlaying: true, IsOnTrack: false });
    // The tick that leaves the replay is still inside its exit grace (#1324).
    this.tick(place, { IsReplayPlaying: false });
    vi.advanceTimersByTime(REPLAY_EXIT_GRACE_MS);
  }

  /** Car `carIdx` leaves the world: a disconnect, or the first half of a tow. */
  vanish(carIdx: number): void {
    this.surface[carIdx] = TrkLoc.NotInWorld;
  }

  /** Car `carIdx` back in the world `lapsBehindPlayer` behind the player, on `surface`, moving at `step`. */
  place(carIdx: number, lapsBehindPlayer: number, surface: TrkLoc, step: number): void {
    this.progress[carIdx] = this.progress[0]! - lapsBehindPlayer;
    this.surface[carIdx] = surface;
    this.step[carIdx] = step;
  }
}

/** The single-class payload of a stop from P5 to `position` that lost `placesLost`, class positions included. */
function settledData(placesLost: number, position: number): SimEventOf<"position.pitVisitSettled">["data"] {
  return {
    placesLost,
    carsBehindCounted: 3,
    carsBehindUncounted: 0,
    previousPosition: 5,
    position,
    previousClassPosition: 5,
    classPosition: position,
    isMultiClass: false,
  };
}

function translatorState(): TranslatorState {
  const snapshot = readSimState();

  if (!snapshot.initialized) throw new Error("translator not initialized");

  return snapshot.raw.state;
}

function slice(): PitStopPositionState {
  return translatorState().pitStopPosition;
}

describe("position.pitVisitSettled through handleTick (issue #1756)", () => {
  let settled: Array<{ tick: number; data: SimEventOf<"position.pitVisitSettled">["data"] }>;
  let overtakes: string[];
  let field: Field;
  let sessionInfo: Record<string, unknown>;

  beforeEach(() => {
    initializeEventBus(silentLogger);
    vi.useFakeTimers();
    vi.setSystemTime(Date.UTC(2026, 11, 7, 12));

    sessionInfo = sessionInfoWith();

    const controller = createMockController(() => sessionInfo);
    const bus = getEventBus();

    initializeSimEventsIracing(bus, controller, silentLogger, { onStepError: "rethrow" });
    field = new Field(controller);
    settled = [];
    overtakes = [];
    bus.subscribe("position.pitVisitSettled", (ev) => settled.push({ tick: field.tickIndex - 1, data: ev.data }));
    bus.subscribe("overtake.completed", (ev) => overtakes.push(ev.event));
    bus.subscribe("overtake.lost", (ev) => overtakes.push(ev.event));
    // The pitted-cars line (#943) is an overtake line too: none in a visit.
    bus.subscribe("position.pittedCarsPassed", (ev) => overtakes.push(ev.event));
  });

  afterEach(() => {
    vi.useRealTimers();
    _resetSimEventsIracing();
    _resetEventBus();
  });

  /** Racing at P5, then the approach, pit road and the stall. */
  function driveIntoStall(stallTicks = 20): void {
    field.run(4, "circuit");
    field.run(2, "approach");
    field.run(4, "pitRoad");
    field.run(stallTicks, "stall");
  }

  /** Out of the stall, down pit road and the exit lane; returns the blend-line tick. */
  function driveOutToBlendLine(): number {
    field.run(4, "pitRoad");
    field.run(6, "exit");

    return field.tick("circuit");
  }

  it("publishes P5 → P8 once, ten seconds after the blend-line tick, with no overtake line for the stop", () => {
    driveIntoStall();
    expect(slice().open).toBe(true);
    expect(slice().reachedPitRoad).toBe(true);

    const blend = driveOutToBlendLine();

    field.run(SETTLE_TICKS + 10, "circuit");

    expect(settled).toEqual([
      { tick: blend + SETTLE_TICKS, data: settledData(3, 8) },
    ]);
    // Three cars passed, the last in the exit lane off pit road: none is an overtake.
    expect(overtakes).toEqual([]);
    expect(slice().open).toBe(false);
  });

  /** Racing at P5, then down pit road without stopping; returns the blend-line tick. Cars 5 and 6 pass on pit road, car 7 in the exit lane. */
  function driveThroughToBlendLine(duringPitRoad: () => void = () => undefined): number {
    field.run(4, "circuit");
    field.run(2, "approach");
    field.run(20, "pitRoad");
    duringPitRoad();
    field.run(20, "pitRoad");
    field.run(15, "exit");

    return field.tick("circuit");
  }

  it("publishes a drive-through P5 → P8 once, ten seconds after the blend-line tick, with no overtake line for its places", () => {
    const blend = driveThroughToBlendLine();

    expect(slice().open).toBe(true);
    field.run(SETTLE_TICKS + 30, "circuit");

    expect(settled).toEqual([{ tick: blend + SETTLE_TICKS, data: settledData(3, 8) }]);
    expect(overtakes).toEqual([]);
    expect(slice().open).toBe(false);
  });

  it("publishes a drive-through watched through a replay glance on pit road, with no overtake line for its places", () => {
    driveThroughToBlendLine(() => field.replayStretch(4, "pitRoad"));
    field.run(SETTLE_TICKS + 30, "circuit");

    expect(settled.map((s) => s.data)).toEqual([settledData(3, 8)]);
    expect(overtakes).toEqual([]);
  });

  it.each([
    { visit: "a stop", stallTicks: 10 },
    { visit: "a drive-through", stallTicks: 0 },
  ])(
    "counts a place gained on a car that pitted too, on $visit, with no overtake line for it (#943)",
    ({ stallTicks }) => {
      // Nobody close enough behind to pass: what is left is car 4, ahead.
      for (const carIdx of [5, 6, 7]) field.progress[carIdx] = 4.5;

      field.progress[4] = 5.59;

      field.run(4, "circuit");
      // Car 4 turns in with the player and stays longer in its box, far enough
      // down the lane that the player only passes it once back on the circuit:
      // off pit road, where nothing but the hold keeps the overtake diff out.
      field.surface[4] = TrkLoc.AproachingPits;
      field.step[4] = PLAYER_STEP.approach;
      field.run(2, "approach");
      field.surface[4] = TrkLoc.InPitStall;
      field.step[4] = 0;
      field.run(10, "pitRoad");
      field.run(stallTicks, "stall");
      field.run(20, "pitRoad");
      field.run(6, "exit");
      const blend = field.tick("circuit");

      expect(field.progress[0]).toBeLessThan(field.progress[4]!);
      field.run(12, "circuit");
      expect(field.progress[0]).toBeGreaterThan(field.progress[4]!);
      // Car 4 leaves its box behind the player, inside the settle time.
      field.surface[4] = TrkLoc.OnTrack;
      field.step[4] = RACING_STEP;
      field.run(SETTLE_TICKS + 30, "circuit");

      expect(settled).toEqual([{ tick: blend + SETTLE_TICKS, data: settledData(-1, 4) }]);
      expect(overtakes).toEqual([]);
    },
  );

  it.each([
    { visit: "a stop", stallTicks: 10 },
    { visit: "a drive-through", stallTicks: 0 },
  ])("drops an open quiet window silently on the tick the hold starts, on $visit (#943)", ({ stallTicks }) => {
    sessionInfo = { ...sessionInfo, WeekendInfo: { SimMode: "full", TrackID: 1, TrackLength: "20.00 km" } };
    // Car 4, just ahead, sits in its box: the player passes it on the
    // circuit, a gain on a pitted car, and the quiet window opens.
    field.surface[4] = TrkLoc.InPitStall;
    field.step[4] = 0;
    field.run(18, "circuit");
    expect(field.progress[0]).toBeGreaterThan(field.progress[4]!);
    expect(translatorState().pitCycle.window).not.toBeNull();

    // The player turns in before they are past the pits or it is quiet. The
    // entry is confirmed by the distance driven, on the third tick in the zone
    // (0.003 lap of 20 km is 60 m a tick, #1728); that tick is off pit road, so
    // only the hold puts the diff on its reset path, and the window goes on it.
    field.run(2, "approach");
    expect(slice().open).toBe(false);
    expect(translatorState().pitCycle.window).not.toBeNull();
    field.tick("approach");
    expect(slice().open).toBe(true);
    expect(translatorState().pitCycle.window).toBeNull();

    field.run(stallTicks > 0 ? 4 : 20, "pitRoad");
    field.run(stallTicks, "stall");
    field.run(stallTicks > 0 ? 4 : 20, "pitRoad");
    field.run(stallTicks > 0 ? 6 : 15, "exit");
    field.tick("circuit");
    field.run(SETTLE_TICKS + 30, "circuit");

    // The visit's line is the one heard; the dropped burst never speaks.
    expect(settled.map((s) => s.data.previousPosition)).toEqual([4]);
    expect(overtakes).toEqual([]);
  });

  it("publishes a stop whose session state reads Invalid from the approach lane into the box", () => {
    const invalid = { SessionState: SessionState.Invalid };

    field.run(4, "circuit");
    field.run(2, "approach", invalid);
    field.run(4, "pitRoad", invalid);
    field.run(3, "stall", invalid);
    expect(slice().open).toBe(false);
    field.run(17, "stall");
    expect(slice().open).toBe(true);
    const blend = driveOutToBlendLine();

    field.run(SETTLE_TICKS + 4, "circuit");

    expect(settled).toEqual([{ tick: blend + SETTLE_TICKS, data: settledData(3, 8) }]);
  });

  it("closes on a car in its box one tick after the circuit: a tow, which the stall visit does not read as a drive-in", () => {
    field.run(4, "circuit");
    field.run(20, "stall");
    expect(slice().open).toBe(false);
    driveOutToBlendLine();
    field.run(SETTLE_TICKS + 4, "circuit");

    expect(settled).toEqual([]);
  });

  it("Niklas's stop: out of the car in the box, a long replay through the repair with a held car in the order, Drive, rejoin — publishes, counting car by car", () => {
    // Was "abandons the window when the first live tick after a replay stretch
    // finds the car placed in its box" and "closes the window with no event
    // when a replay stretch comes while the order holds a disconnected car".
    driveIntoStall(10);
    expect(slice().reachedPitRoad).toBe(true);

    // Escape held in the box: live ticks out of the car, then out of the world.
    field.outOfCar(6, "stall");
    field.outOfWorld(4);
    // Car 3, ahead at entry, disconnects: the order holds it at its last known
    // score, a memory the replay wipe recreates.
    field.vanish(3);
    field.outOfCar(2, "stall");
    expect(translatorState().positionFrozen.has(3)).toBe(true);

    // Three minutes of replay through the repair. Car 3 comes back during it,
    // well behind the player, where the order after the wipe ranks it afresh.
    field.replayStretch(360, "stall", () => field.place(3, 1.5, TrkLoc.OnTrack, RACING_STEP));
    expect(slice().open).toBe(true);
    expect(slice().excludedCars).toEqual([3]);

    // "Drive": back in the box, the repairs finish, and out.
    field.run(10, "stall");
    expect(slice().open).toBe(true);

    const blend = driveOutToBlendLine();

    field.run(SETTLE_TICKS + 5, "circuit");

    // Cars 5, 6 and 7 passed; car 3 is left out though the order now ranks it
    // behind the player, so the positions differ by two.
    expect(settled).toEqual([
      { tick: blend + SETTLE_TICKS, data: settledData(3, 7) },
    ]);
    expect(overtakes).toEqual([]);
  });

  it("leaves out a car disconnected and a car towed while the replay was on screen, so neither adds a place", () => {
    driveIntoStall(10);

    // During the replay car 4 (ahead) disconnects and car 2 (ahead) is towed
    // to its box, which the order after the wipe ranks behind the player.
    field.replayStretch(40, "stall", () => {
      field.vanish(4);
      field.place(2, 0.1, TrkLoc.InPitStall, 0);
    });
    field.run(1, "stall");
    expect(slice().open).toBe(true);
    expect(slice().excludedCars).toEqual([2, 4]);

    field.run(5, "stall");
    driveOutToBlendLine();
    field.run(SETTLE_TICKS + 5, "circuit");

    // Car 4 is unranked, car 2 ranked behind: P6, yet no gain is counted.
    expect(settled.map((s) => s.data)).toEqual([
      settledData(3, 6),
    ]);
  });

  it("keeps a car in the pit lane before the replay and in its box after, and a car in the pit lane after, while leaving out one towed from the circuit", () => {
    driveIntoStall(6);
    // Car 1 (ahead) turns into the pit lane while the player is in the box,
    // so the tracker last sees it there before the replay.
    field.surface[1] = TrkLoc.AproachingPits;
    field.step[1] = 0.002;
    field.run(4, "stall");

    // During the replay car 1 reaches its box, car 2 (ahead) turns into the
    // pit lane, and car 4 (ahead), last seen on the circuit, is in its box:
    // towed, or driven in unseen, which reads the same.
    field.replayStretch(40, "stall", () => {
      field.place(1, -0.5, TrkLoc.InPitStall, 0);
      field.place(2, -0.3, TrkLoc.AproachingPits, 0.002);
      field.place(4, 0.1, TrkLoc.InPitStall, 0);
    });
    field.tick("stall");
    expect(slice().open).toBe(true);
    expect(slice().excludedCars).toEqual([4]);
    expect(slice().entryPlacesBeforeReplay).toBeNull();

    field.run(5, "stall");
    driveOutToBlendLine();
    field.run(SETTLE_TICKS + 5, "circuit");

    // Cars 5, 6 and 7 passed; car 4 is ranked behind the player yet counts no
    // gain; cars 1 and 2 stay ahead and count nothing either way.
    expect(settled.map((s) => s.data)).toEqual([
      settledData(3, 7),
    ]);
  });

  it("leaves out a slot a joiner takes over during the stop", () => {
    driveIntoStall(10);
    // Car 6 (behind at entry) is a new driver in the same slot by the reading.
    sessionInfo = sessionInfoWith({ 6: driverRow(6, { UserID: 9006 }) });
    field.run(10, "stall");
    driveOutToBlendLine();
    field.run(SETTLE_TICKS + 5, "circuit");

    expect(settled.map((s) => s.data)).toEqual([
      { ...settledData(2, 8), carsBehindCounted: 2 },
    ]);
  });

  it("keeps the window through a glance from the rejoin tail that comes back on the circuit, and publishes on time", () => {
    // Was "closes the window with no event on a replay stretch begun in the
    // rejoin tail: a tow or reset".
    driveIntoStall();
    const blend = driveOutToBlendLine();

    field.run(2, "circuit");
    field.replayStretch(4, "circuit");
    const back = field.tick("circuit");

    expect(slice().open).toBe(true);
    field.run(SETTLE_TICKS + 10, "circuit");

    // Every tick advances the clock by one tick's worth, and the replay's exit
    // grace by its own on top: the reading falls due that much sooner.
    const due = blend + Math.ceil((PIT_STOP_POSITION_SETTLE_MS - REPLAY_EXIT_GRACE_MS) / TICK_MS);

    expect(due).toBeGreaterThan(back);
    expect(settled).toEqual([{ tick: due, data: settledData(3, 8) }]);
  });

  it("publishes on the first live tick back when a glance from the rejoin tail outlasts the settle time", () => {
    driveIntoStall();
    driveOutToBlendLine();
    field.run(2, "circuit");
    field.replayStretch(SETTLE_TICKS * 2, "circuit");
    const back = field.tick("circuit");

    field.run(5, "circuit");

    expect(settled).toEqual([{ tick: back, data: settledData(3, 8) }]);
  });

  it.each([
    { label: "in its box", place: "stall" as const },
    { label: "in the pit lane", place: "pitRoad" as const },
  ])(
    "closes the window with no event when a replay stretch begun in the rejoin tail comes back $label: a tow or reset",
    ({ place }) => {
      driveIntoStall();
      driveOutToBlendLine();
      field.run(2, "circuit");
      expect(slice().open).toBe(true);

      field.replayStretch(4, place);
      field.tick(place);
      expect(slice().open).toBe(false);

      field.run(4, "stall");
      driveOutToBlendLine();
      field.run(SETTLE_TICKS + 10, "circuit");

      expect(settled).toEqual([]);
    },
  );

  it("closes the window with no event when the car leaves the world from the rejoin tail", () => {
    driveIntoStall();
    driveOutToBlendLine();
    field.run(2, "circuit");
    field.outOfWorld(3);
    expect(slice().open).toBe(false);

    field.run(6, "stall");
    driveOutToBlendLine();
    field.run(SETTLE_TICKS + 10, "circuit");

    expect(settled).toEqual([]);
  });

  it("closes the window with no event at a session change", () => {
    driveIntoStall();
    expect(slice().open).toBe(true);
    field.sessionNum = 1;
    field.tick("stall");
    expect(slice().open).toBe(false);

    driveOutToBlendLine();
    field.run(SETTLE_TICKS + 10, "circuit");

    expect(settled).toEqual([]);
  });

  it("closes the window with no event at a disconnect", () => {
    driveIntoStall();
    expect(slice().open).toBe(true);
    field.controller.__disconnect();
    field.tick("stall");
    expect(slice().open).toBe(false);

    driveOutToBlendLine();
    field.run(SETTLE_TICKS + 10, "circuit");

    expect(settled).toEqual([]);
  });
});
