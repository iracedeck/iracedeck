/**
 * The stored fuel laps through the real tick (issue #1081): the car and track
 * resolved from the session info, the store asked on the first live tick,
 * `takeFuelLaps` answering from what it gave, live laps displacing it, each
 * valid lap published, and the stored laps back after a session change, a
 * restart, a car change and a disconnect.
 */
import { _resetEventBus, getEventBus, initializeEventBus, type SimEventOf } from "@iracedeck/event-bus";
import {
  ReplayStateTracker,
  type SDKController,
  SessionState,
  type TelemetryCallback,
  type TelemetryData,
} from "@iracedeck/iracing-sdk";
import type { ILogger } from "@iracedeck/logger";
import {
  FUEL_HISTORY_CAP,
  FUEL_LAPS_UNAVAILABLE,
  type FuelHistoryLap,
  type FuelLapsLoader,
  LOAD_RETRY_MS,
} from "@iracedeck/track-data";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { computeFuelStats } from "./diff/fuel-laps.js";
import { _resetSimEventsIracing, initializeSimEventsIracing, takeFuelLaps } from "./translator.js";

/** What the fuel laps come to over a window: what the countdown says, and the fuel keys show. */
const fuelStats = (windowLaps: number) => computeFuelStats(takeFuelLaps(), windowLaps);

const EMPTY = { lastLap: null, avg: null, avgLapTime: null, samples: 0 };
const MX5 = { carId: 67, carPath: "mx5 mx52016" };
const GT3 = { carId: 132, carPath: "bmwm4gt3" };
const TRACK = {
  sim: "iracing",
  trackId: 324,
  trackName: "tsukuba 2kfull",
  trackConfigName: "2000 Full",
  trackLength: "2.05 km",
  trackLengthM: 2050,
  trackVersion: "2025.09.30.01",
};

function createMockLogger(): ILogger {
  const logger = {
    trace: vi.fn(),
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    withLevel: vi.fn(),
    createScope: vi.fn(),
  } as unknown as ILogger;

  vi.mocked(logger.createScope).mockReturnValue(logger);

  return logger;
}

function sessionInfo(car: { carId: number; carPath: string } | null, driver: Record<string, unknown> = {}) {
  return {
    SessionInfo: {
      Sessions: [
        { SessionNum: 0, SessionType: "Practice" },
        { SessionNum: 1, SessionType: "Lone Qualify" },
        { SessionNum: 2, SessionType: "Race" },
      ],
    },
    WeekendInfo: {
      TrackID: TRACK.trackId,
      TrackName: TRACK.trackName,
      TrackConfigName: TRACK.trackConfigName,
      TrackLength: TRACK.trackLength,
      TrackVersion: TRACK.trackVersion,
      SubSessionID: 555,
      SimMode: "full",
    },
    DriverInfo: {
      DriverCarIdx: 3,
      Drivers: [
        { CarIdx: 1, CarID: 999, CarPath: "someone else" },
        ...(car === null ? [] : [{ CarIdx: 3, CarID: car.carId, CarPath: car.carPath, ...driver }]),
      ],
    },
  };
}

type MockController = SDKController & {
  __tick: (telemetry: TelemetryData) => void;
  __disconnect: () => void;
  sessionInfo: Record<string, unknown>;
};

function createMockController(): MockController {
  const subscribers = new Map<string, TelemetryCallback>();
  const replayState = new ReplayStateTracker();
  const controller = {
    sessionInfo: sessionInfo(MX5),
    subscribe: (id: string, cb: TelemetryCallback) => {
      subscribers.set(id, cb);
      cb(null, false);
    },
    unsubscribe: (id: string) => {
      subscribers.delete(id);
    },
    getSessionInfo: () => controller.sessionInfo,
    getReplayState: (nowMs: number = Date.now()) => replayState.read(nowMs),
    onPauseChange: () => () => undefined,
    getPauseState: () => ({ paused: false, sinceMs: null, lastTick: null, lastAdvanceAt: null }),
    getSessionInfoHealth: () => ({ repairedKeys: [], failed: null, legacyMode: false }),
  } as unknown as MockController;

  controller.__tick = (telemetry) => {
    replayState.step(telemetry, controller.sessionInfo, Date.now());

    for (const cb of [...subscribers.values()]) cb(telemetry, true);
  };
  controller.__disconnect = () => {
    replayState.reset();

    for (const cb of [...subscribers.values()]) cb(null, false);
  };

  return controller;
}

function tick(overrides: Partial<TelemetryData> = {}): TelemetryData {
  return {
    SessionTime: 100,
    SessionNum: 0,
    SessionState: SessionState.Racing,
    SessionFlags: 0,
    SessionLapsRemainEx: 20,
    SessionTimeRemain: 1800,
    IsOnTrack: true,
    IsReplayPlaying: false,
    OnPitRoad: false,
    PlayerCarTowTime: 0,
    FuelLevel: 50,
    Lap: 1,
    LapCompleted: 0,
    LapDistPct: 0.5,
    ...overrides,
  } as unknown as TelemetryData;
}

function storedLap(lap: number, fuelUsed: number): FuelHistoryLap {
  return {
    subSessionId: 111,
    sessionNum: 0,
    lap,
    endedAt: `2026-12-20T10:${String(lap).padStart(2, "0")}:00.000Z`,
    sessionKind: "practice",
    fuelUsed,
    lapTime: 80,
  };
}

describe("stored fuel laps through handleTick (issue #1081)", () => {
  let controller: MockController;
  let logger: ILogger;
  let events: SimEventOf<"fuel.lapRecorded">[];

  function init(loadFuelLaps?: FuelLapsLoader): void {
    controller = createMockController();
    logger = createMockLogger();
    initializeSimEventsIracing(getEventBus(), controller, logger, {
      onStepError: "rethrow",
      ...(loadFuelLaps ? { loadFuelLaps } : {}),
    });
    getEventBus().subscribe("fuel.lapRecorded", (ev) => {
      events.push(ev);
    });
  }

  /** One full lap of `used` liters over 90 s, from the line at session time `from`; its number is `lap`. */
  function driveLap(lap: number, from: number, used: number, overrides: Partial<TelemetryData> = {}): void {
    const fuel = 50;

    controller.__tick(tick({ Lap: lap - 1, LapDistPct: 0.9, SessionTime: from - 1, FuelLevel: fuel, ...overrides }));
    controller.__tick(tick({ Lap: lap, LapDistPct: 0.05, SessionTime: from, FuelLevel: fuel, ...overrides }));
    controller.__tick(
      tick({ Lap: lap, LapDistPct: 0.9, SessionTime: from + 89, FuelLevel: fuel - used, ...overrides }),
    );
    controller.__tick(
      tick({ Lap: lap + 1, LapDistPct: 0.05, SessionTime: from + 90, FuelLevel: fuel - used, ...overrides }),
    );
  }

  beforeEach(() => {
    vi.useFakeTimers();
    initializeEventBus(createMockLogger());
    events = [];
  });

  afterEach(() => {
    _resetSimEventsIracing();
    _resetEventBus();
    vi.useRealTimers();
  });

  it("answers from the stored laps on the first live tick, asking the store once", () => {
    const load = vi.fn<FuelLapsLoader>(() => [storedLap(1, 2), storedLap(2, 3)]);
    init(load);

    expect(fuelStats(5)).toEqual(EMPTY);

    controller.__tick(tick());
    controller.__tick(tick({ SessionTime: 101 }));

    expect(fuelStats(5)).toEqual({ lastLap: 3, avg: 2.5, avgLapTime: 80, samples: 2 });
    expect(load.mock.calls).toEqual([[TRACK, MX5]]);
  });

  it("starts empty without a loader, with nothing stored, and when the loader throws", () => {
    init();
    controller.__tick(tick());
    expect(fuelStats(5)).toEqual(EMPTY);
    _resetSimEventsIracing();

    init(() => null);
    controller.__tick(tick());
    expect(fuelStats(5)).toEqual(EMPTY);
    _resetSimEventsIracing();

    init(() => {
      throw new Error("disk");
    });
    controller.__tick(tick());
    expect(fuelStats(5)).toEqual(EMPTY);
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  it("asks again, on a delay, while the store cannot read the laps", () => {
    const load = vi.fn<FuelLapsLoader>(() => FUEL_LAPS_UNAVAILABLE);
    init(load);

    controller.__tick(tick());
    controller.__tick(tick({ SessionTime: 101 }));
    expect(load).toHaveBeenCalledTimes(1);

    load.mockReturnValue([storedLap(1, 2)]);
    vi.advanceTimersByTime(LOAD_RETRY_MS);
    controller.__tick(tick({ SessionTime: 106 }));

    expect(load).toHaveBeenCalledTimes(2);
    expect(fuelStats(5).samples).toBe(1);
  });

  it("counts a lap once when it was driven before the stored laps could be read", () => {
    const load = vi.fn<FuelLapsLoader>(() => FUEL_LAPS_UNAVAILABLE);
    init(load);
    driveLap(1, 1000, 4);
    expect(events).toHaveLength(1);

    // The store's answer holds the lap it was just given.
    load.mockReturnValue([storedLap(1, 2), events[0]!.data.lap]);
    vi.advanceTimersByTime(LOAD_RETRY_MS);
    controller.__tick(tick({ Lap: 2, LapDistPct: 0.1, SessionTime: 1096, FuelLevel: 46 }));

    expect(fuelStats(5)).toMatchObject({ lastLap: 4, avg: 3, samples: 2 });
  });

  it("asks for nothing while a replay plays or the player has no car of their own", () => {
    const load = vi.fn<FuelLapsLoader>(() => [storedLap(1, 2)]);
    init(load);

    controller.__tick(tick({ IsReplayPlaying: true, IsOnTrack: false }));
    _resetSimEventsIracing();

    init(load);
    controller.sessionInfo = sessionInfo(MX5, { IsSpectator: 1 });
    controller.__tick(tick());
    controller.sessionInfo = sessionInfo(null);
    controller.__tick(tick({ SessionTime: 101 }));

    expect(load).not.toHaveBeenCalled();
  });

  it("publishes each valid lap, which then displaces the oldest stored one", () => {
    init(() => Array.from({ length: FUEL_HISTORY_CAP }, (_, i) => storedLap(i + 1, 2)));

    driveLap(1, 1000, 4);

    expect(events).toHaveLength(1);
    expect(events[0]!.data).toEqual({
      track: TRACK,
      car: MX5,
      lap: {
        subSessionId: 555,
        sessionNum: 0,
        lap: 1,
        endedAt: new Date(Date.now()).toISOString(),
        sessionKind: "practice",
        fuelUsed: 4,
        lapTime: 90,
      },
    });
    expect(fuelStats(1).avg).toBe(4);
    expect(fuelStats(99)).toMatchObject({ lastLap: 4, avg: 2.1, samples: FUEL_HISTORY_CAP });
  });

  it("neither publishes nor counts a qualifying lap, and keeps the stored laps in use", () => {
    init(() => [storedLap(1, 2)]);

    driveLap(1, 1000, 4, { SessionNum: 1 });

    expect(events).toEqual([]);
    expect(fuelStats(5)).toMatchObject({ lastLap: 2, samples: 1 });
  });

  it("a long qualifying session does not push the stored laps out", () => {
    init(() => Array.from({ length: FUEL_HISTORY_CAP }, (_, i) => storedLap(i + 1, 2)));

    for (let n = 1; n <= 3; n++) driveLap(n * 2, n * 1000, 4, { SessionNum: 1 });

    expect(fuelStats(99)).toMatchObject({ avg: 2, samples: FUEL_HISTORY_CAP });
  });

  it("wipes the old session's laps before it puts the stored ones back", () => {
    const load = vi.fn<FuelLapsLoader>(() => null);
    init(load);
    driveLap(1, 1000, 4);
    load.mockReturnValue([storedLap(1, 2)]);

    // The new session begins with the driver out of the car: the old figures hold.
    controller.__tick(tick({ SessionNum: 2, SessionTime: 5, IsOnTrack: false, Lap: 0 }));
    expect(fuelStats(5)).toMatchObject({ lastLap: 4, samples: 1 });

    // On the grid they still hold; at the green the stored laps take over.
    controller.__tick(
      tick({ SessionNum: 2, SessionTime: 30, Lap: 0, LapDistPct: 0.98, SessionState: SessionState.ParadeLaps }),
    );
    expect(fuelStats(5)).toMatchObject({ lastLap: 4, samples: 1 });

    controller.__tick(tick({ SessionNum: 2, SessionTime: 60, Lap: 1, LapDistPct: 0.01 }));
    expect(fuelStats(5)).toMatchObject({ lastLap: 2, samples: 1 });
  });

  it("puts the stored laps back after the session restarts", () => {
    init(() => [storedLap(1, 2)]);
    driveLap(4, 1000, 4);
    expect(fuelStats(5).samples).toBe(2);

    controller.__tick(tick({ Lap: 1, SessionTime: 10 }));

    expect(fuelStats(5)).toMatchObject({ lastLap: 2, samples: 1 });
  });

  it("drops another car's laps at once and asks for the new car's", () => {
    const load = vi.fn<FuelLapsLoader>((_track, car) => (car.carId === GT3.carId ? [storedLap(1, 7)] : null));
    init(load);
    driveLap(1, 1000, 2);
    expect(fuelStats(5)).toMatchObject({ lastLap: 2, samples: 1 });

    controller.sessionInfo = sessionInfo(GT3);
    controller.__tick(tick({ Lap: 2, LapDistPct: 0.5, SessionTime: 1200, FuelLevel: 100 }));

    expect(fuelStats(5)).toMatchObject({ lastLap: 7, samples: 1 });

    // The lap the change fell in is not one of the new car's.
    controller.__tick(tick({ Lap: 2, LapDistPct: 0.9, SessionTime: 1290, FuelLevel: 98 }));
    controller.__tick(tick({ Lap: 3, LapDistPct: 0.05, SessionTime: 1291, FuelLevel: 97 }));
    expect(events).toHaveLength(1);
    expect(fuelStats(5).samples).toBe(1);
  });

  it("does not publish a lap completed on the tick the car changes", () => {
    const load = vi.fn<FuelLapsLoader>((_track, car) => (car.carId === GT3.carId ? [storedLap(1, 7)] : null));
    init(load);
    driveLap(1, 1000, 2);
    controller.__tick(tick({ Lap: 2, LapDistPct: 0.9, SessionTime: 1179, FuelLevel: 46 }));
    controller.sessionInfo = sessionInfo(GT3);
    controller.__tick(tick({ Lap: 3, LapDistPct: 0.05, SessionTime: 1180, FuelLevel: 45 }));

    expect(events.map((ev) => ev.data.lap.lap)).toEqual([1]);
    expect(fuelStats(5)).toMatchObject({ lastLap: 7, samples: 1 });
  });

  it("publishes a lap with the track details of the tick it completes on", () => {
    init();
    driveLap(1, 1000, 2);

    const corrected = sessionInfo(MX5);
    corrected.WeekendInfo.TrackLength = "2.10 km";
    controller.__tick(tick({ Lap: 2, LapDistPct: 0.9, SessionTime: 1179, FuelLevel: 46 }));
    controller.sessionInfo = corrected;
    controller.__tick(tick({ Lap: 3, LapDistPct: 0.05, SessionTime: 1180, FuelLevel: 45 }));

    expect(events.map((ev) => ev.data.track.trackLength)).toEqual(["2.05 km", "2.10 km"]);
  });

  it("clears on a disconnect and asks again on the next connection", () => {
    const load = vi.fn<FuelLapsLoader>(() => [storedLap(1, 2)]);
    init(load);
    controller.__tick(tick());

    controller.__disconnect();
    expect(fuelStats(5)).toEqual(EMPTY);

    controller.__tick(tick());
    expect(fuelStats(5).samples).toBe(1);
    expect(load).toHaveBeenCalledTimes(2);
  });
});
