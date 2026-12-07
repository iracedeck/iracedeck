/**
 * The player's pit stop through the real tick (issue #1756): the canonical
 * order, the stall visit and the replay wipe as `handleTick` wires them. An
 * ordinary stop P5 → P8 publishes `position.pitStopSettled` once, ten seconds
 * after the blend-line tick, with no overtake line for the cars that passed in
 * the stop, the merge included; and the garage-exit pair of the spec's Testing
 * section. The rules themselves are pinned in `diff/pit-stop-position.test.ts`.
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
import type { PitStopPositionState } from "./state.js";
import { _resetSimEventsIracing, initializeSimEventsIracing, readSimState } from "./translator.js";

const TICK_MS = 500;
const SETTLE_TICKS = PIT_STOP_POSITION_SETTLE_MS / TICK_MS;
const CARS = 8;
/** Every car's progress per tick at racing speed, in laps. */
const RACING_STEP = 0.004;

type MockController = SDKController & { __tick: (telemetry: TelemetryData) => void };

function createMockController(sessionInfo: Record<string, unknown>): MockController {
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
    getSessionInfo: () => sessionInfo,
    getReplayState: (nowMs: number = Date.now()) => replayState.read(nowMs),
    onPauseChange: () => () => undefined,
    getPauseState: () => ({ paused: false, sinceMs: null, lastTick: null, lastAdvanceAt: null }),
    noteReplayLeftForLive: (nowMs: number = Date.now()) => replayState.noteLeftForLive(nowMs),
  } as unknown as MockController;

  controller.__tick = (telemetry) => {
    replayState.step(telemetry, sessionInfo, Date.now());

    for (const cb of [...subscribers.values()]) cb(telemetry, true);
  };

  return controller;
}

/** A single-class race of eight cars; the player is car 0. */
const SESSION_INFO: Record<string, unknown> = {
  WeekendInfo: { SimMode: "full", TrackID: 1, TrackName: "testtrack" },
  SessionInfo: { Sessions: [{ SessionNum: 0, SessionType: "Race" }] },
  DriverInfo: {
    DriverCarIdx: 0,
    Drivers: Array.from({ length: CARS }, (_, CarIdx) => ({ CarIdx, CarClassID: 1, UserID: 100 + CarIdx })),
  },
};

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

/**
 * The field: the player P5 at 5.50 laps, four cars ahead, three behind. Car 5
 * and car 6 are close enough to pass while the player is in the stall; car 7,
 * 0.105 lap back, passes in the exit lane, off pit road.
 */
class Field {
  readonly progress = [5.5, 5.6, 5.58, 5.56, 5.54, 5.47, 5.44, 5.395];
  tickIndex = 0;

  constructor(readonly controller: MockController) {}

  /** One tick with the player at `place`; then every car moves on and the clock advances. */
  tick(place: Place, overrides: Partial<TelemetryData> = {}): number {
    const index = this.tickIndex++;
    const surface: Record<Place, TrkLoc> = {
      circuit: TrkLoc.OnTrack,
      approach: TrkLoc.AproachingPits,
      pitRoad: TrkLoc.AproachingPits,
      stall: TrkLoc.InPitStall,
      exit: TrkLoc.AproachingPits,
    };
    const player = this.progress[0]!;

    this.controller.__tick({
      SessionState: SessionState.Racing,
      SessionFlags: 0,
      SessionNum: 0,
      IsOnTrack: true,
      IsReplayPlaying: false,
      PlayerTrackSurface: surface[place],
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
      CarIdxLapCompleted: this.progress.map((p) => Math.floor(p)),
      CarIdxLapDistPct: this.progress.map((p) => p - Math.floor(p)),
      CarIdxTrackSurface: this.progress.map((_, i) => (i === 0 ? surface[place] : TrkLoc.OnTrack)),
      CarIdxClass: this.progress.map(() => 1),
      ...overrides,
    } as TelemetryData);

    this.progress.forEach((p, i) => (this.progress[i] = p + (i === 0 ? PLAYER_STEP[place] : RACING_STEP)));
    vi.advanceTimersByTime(TICK_MS);

    return index;
  }

  run(n: number, place: Place, overrides: Partial<TelemetryData> = {}): void {
    for (let k = 0; k < n; k++) this.tick(place, overrides);
  }

  /** Replay-mode ticks: the garage or a replay on screen, the car out of the driver's hands. */
  replayStretch(n: number, place: Place): void {
    this.run(n, place, { IsReplayPlaying: true, IsOnTrack: false });
    // The tick that leaves the replay is still inside its exit grace (#1324).
    this.tick(place, { IsReplayPlaying: false });
    vi.advanceTimersByTime(REPLAY_EXIT_GRACE_MS);
  }
}

function slice(): PitStopPositionState {
  const snapshot = readSimState();

  if (!snapshot.initialized) throw new Error("translator not initialized");

  return snapshot.raw.state.pitStopPosition;
}

describe("position.pitStopSettled through handleTick (issue #1756)", () => {
  let settled: Array<{ tick: number; data: SimEventOf<"position.pitStopSettled">["data"] }>;
  let overtakes: string[];
  let field: Field;

  beforeEach(() => {
    initializeEventBus(silentLogger);
    vi.useFakeTimers();
    vi.setSystemTime(Date.UTC(2026, 11, 7, 12));

    const controller = createMockController(SESSION_INFO);
    const bus = getEventBus();

    initializeSimEventsIracing(bus, controller, silentLogger, { onStepError: "rethrow" });
    field = new Field(controller);
    settled = [];
    overtakes = [];
    bus.subscribe("position.pitStopSettled", (ev) => settled.push({ tick: field.tickIndex - 1, data: ev.data }));
    bus.subscribe("overtake.completed", (ev) => overtakes.push(ev.event));
    bus.subscribe("overtake.lost", (ev) => overtakes.push(ev.event));
  });

  afterEach(() => {
    vi.useRealTimers();
    _resetSimEventsIracing();
    _resetEventBus();
  });

  /** Racing at P5, then the approach, pit road and the stall. */
  function driveIntoStall(): void {
    field.run(4, "circuit");
    field.run(2, "approach");
    field.run(4, "pitRoad");
    field.run(20, "stall");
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
    expect(slice().stopped).toBe(true);

    const blend = driveOutToBlendLine();

    field.run(SETTLE_TICKS + 10, "circuit");

    expect(settled).toEqual([
      { tick: blend + SETTLE_TICKS, data: expect.objectContaining({ previousPosition: 5, position: 8 }) },
    ]);
    expect(settled[0]!.data.isMultiClass).toBe(false);
    // Three cars passed, the last in the exit lane off pit road: none is an overtake.
    expect(overtakes).toEqual([]);
    expect(slice().open).toBe(false);
  });

  it("abandons the window when the first live tick after a replay stretch finds the car placed in its box", () => {
    driveIntoStall();
    expect(slice().open).toBe(true);

    // The garage: replay-mode ticks, out of the car.
    field.replayStretch(6, "stall");
    // "Drive": the first live tick, the car placed in its box.
    field.tick("stall");

    expect(slice().open).toBe(false);

    driveOutToBlendLine();
    field.run(SETTLE_TICKS + 10, "circuit");

    expect(settled).toEqual([]);
    expect(slice().open).toBe(false);
  });

  it("closes the window with no event when a replay stretch comes while the order holds a disconnected car", () => {
    // Car 1, ahead of the player, leaves the world after the stop: the order
    // holds it at its last known score, a memory the replay wipe recreates.
    const carOneGone = {
      CarIdxTrackSurface: Array.from({ length: CARS }, (_, i) => (i === 1 ? TrkLoc.NotInWorld : TrkLoc.OnTrack)),
    };

    driveIntoStall();
    driveOutToBlendLine();
    field.run(2, "circuit", carOneGone);
    expect(slice().open).toBe(true);

    field.replayStretch(4, "circuit");
    expect(slice().open).toBe(false);

    field.run(SETTLE_TICKS + 10, "circuit", carOneGone);

    expect(settled).toEqual([]);
  });

  it("continues the window when the first live tick after a replay stretch finds the car moving on the circuit, and publishes on time", () => {
    driveIntoStall();
    const blend = driveOutToBlendLine();
    const blendAt = Date.now() - TICK_MS;

    field.run(2, "circuit");
    // A glance at the replay, then straight back.
    field.replayStretch(4, "circuit");
    field.tick("circuit");
    expect(slice().open).toBe(true);

    while (Date.now() < blendAt + PIT_STOP_POSITION_SETTLE_MS) {
      field.tick("circuit");
      expect(settled).toEqual([]);
    }

    const reading = field.tick("circuit");

    field.run(5, "circuit");

    expect(settled).toEqual([{ tick: reading, data: expect.objectContaining({ previousPosition: 5, position: 8 }) }]);
    expect(reading).toBeGreaterThan(blend);
    expect(overtakes).toEqual([]);
  });
});
