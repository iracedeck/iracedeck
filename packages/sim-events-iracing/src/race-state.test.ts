import { _resetEventBus, getEventBus, initializeEventBus } from "@iracedeck/event-bus";
import { SessionState, type TelemetryData } from "@iracedeck/iracing-sdk";
import { silentLogger } from "@iracedeck/logger";
import { NO_REPLAY, type RaceState } from "@iracedeck/sim-contract";
import { afterEach, describe, expect, it, vi } from "vitest";

import { readRaceState } from "./race-state.js";
import { createIracingStateSource } from "./state-source.js";
import { FakeSdkController, raceSessionInfo, raceTicks } from "./testing.js";
import { _resetSimEventsIracing, initializeSimEventsIracing, type RaceReadings } from "./translator.js";

/** Three cars of two classes and a pace car; the player is car 0, in class 1. */
function sessionInfo({ type = "Race", grid = true, result = null as { position: number; laps: number } | null } = {}) {
  return {
    DriverInfo: {
      DriverCarIdx: 0,
      Drivers: [
        { CarIdx: 0, CarClassID: 1, IRating: 1500 },
        { CarIdx: 1, CarClassID: 1, IRating: 1600 },
        { CarIdx: 2, CarClassID: 2, IRating: 1700 },
        { CarIdx: 3, CarClassID: 1, IsSpectator: 1 },
        { CarIdx: 64, CarClassID: 0, CarIsPaceCar: 1 },
      ],
    },
    ...(grid && {
      QualifyResultsInfo: {
        Results: [
          { CarIdx: 2, Position: 0 },
          { CarIdx: 1, Position: 1 },
          { CarIdx: 0, Position: 2 },
        ],
      },
    }),
    SessionInfo: {
      Sessions: [
        {
          SessionNum: 0,
          SessionType: type,
          ResultsPositions: result && [
            { CarIdx: 0, Position: result.position, ClassPosition: result.position - 1, LapsComplete: result.laps },
          ],
        },
      ],
    },
  } as Record<string, unknown>;
}

function readings(changes: Partial<RaceReadings> & { tick?: Partial<TelemetryData> } = {}): RaceReadings {
  const { tick, ...rest } = changes;

  return {
    telemetry: {
      SessionNum: 0,
      SessionState: SessionState.Racing,
      LapCompleted: 5,
      PlayerCarPosition: 9,
      PlayerCarClassPosition: 8,
      CarIdxClass: [1, 1, 2],
      ...tick,
    } as TelemetryData,
    sessionInfo: sessionInfo(),
    order: [2, 3, 1],
    raceFinish: null,
    gaps: null,
    isInReplay: false,
    ...rest,
  };
}

const standingOf = ({ standingOverall, standingClass }: RaceState) => [standingOverall, standingClass];

describe("readRaceState", () => {
  it("places the driver by the live order, among all cars and in the class", () => {
    expect(readRaceState(readings())).toMatchObject({ positionOverall: 2, positionClass: 1 });
  });

  it("has no place for a driver the order doesn't rank, and never iRacing's own counter instead", () => {
    const state = readRaceState(readings({ order: [0, 2, 1] }));

    expect(state).toMatchObject({ positionOverall: null, positionClass: null });
    expect(standingOf(state)).toEqual([null, null]);
  });

  it.each([
    ["before the green flag", { SessionState: SessionState.ParadeLaps }],
    ["after it, until the driver's first lap", { LapCompleted: -1 }],
  ])("stands the driver on the grid %s", (_label, tick) => {
    expect(standingOf(readRaceState(readings({ tick })))).toEqual([3, 2]);
  });

  it("takes iRacing's own standing on the grid with no qualifying results", () => {
    const state = readRaceState(readings({ sessionInfo: sessionInfo({ grid: false }), tick: { LapCompleted: -1 } }));

    expect(standingOf(state)).toEqual([9, 8]);
  });

  it.each([true, false])("stands the driver where the live order has them while racing, on pit road: %s", (pit) => {
    expect(standingOf(readRaceState(readings({ tick: { OnPitRoad: pit } })))).toEqual([2, 1]);
  });

  it("stands the driver on the official result once they have finished, whatever the order does", () => {
    const finished = { raceFinish: { sessionNum: 0, lap: 6 } };
    const withResult = sessionInfo({ result: { position: 4, laps: 6 } });

    expect(standingOf(readRaceState(readings({ ...finished, sessionInfo: withResult })))).toEqual([4, 4]);
  });

  it("falls back to iRacing's own counter, not the live order, until the result has the last lap", () => {
    const finished = { raceFinish: { sessionNum: 0, lap: 6 } };
    const behind = sessionInfo({ result: { position: 4, laps: 5 } });

    expect(standingOf(readRaceState(readings({ ...finished, sessionInfo: behind })))).toEqual([9, 8]);
  });

  it("stands the driver on iRacing's own standings outside a race, and 0 is none", () => {
    const practice = sessionInfo({ type: "Practice" });

    expect(standingOf(readRaceState(readings({ sessionInfo: practice })))).toEqual([9, 8]);
    expect(
      standingOf(
        readRaceState(
          readings({ sessionInfo: practice, tick: { PlayerCarPosition: 0, PlayerCarClassPosition: undefined } }),
        ),
      ),
    ).toEqual([null, null]);
  });

  it("counts the cars entered, without the pace car and spectators", () => {
    expect(readRaceState(readings())).toMatchObject({ carsOverall: 3, carsClass: 2, isMultiClass: true });
    expect(readRaceState(readings({ sessionInfo: null }))).toMatchObject({
      carsOverall: null,
      carsClass: null,
      isMultiClass: null,
    });
  });

  it("hands on the gaps without the cars they are to", () => {
    const gaps = {
      ahead: { carIdx: 2, gapSeconds: 1.25, lapDelta: 0, trend: "closing" as const },
      behind: null,
    };

    expect(readRaceState(readings({ gaps }))).toMatchObject({
      gapAhead: { seconds: 1.25, laps: 0, trend: "closing" },
      gapBehind: null,
    });
  });

  it("estimates the rating change in a race and has none in a practice", () => {
    const ahead = readRaceState(readings({ order: [1, 2, 3] })).ratingChange;
    const behind = readRaceState(readings({ order: [2, 1, 3] })).ratingChange;

    expect(Number.isInteger(ahead)).toBe(true);
    expect(ahead).toBeGreaterThan(behind!);
    expect(readRaceState(readings({ sessionInfo: sessionInfo({ type: "Practice" }) })).ratingChange).toBeNull();
  });

  it("estimates again when a place, a class or the field changes, and not for another tick of the same", () => {
    const info = sessionInfo();
    const first = readRaceState(readings({ sessionInfo: info, order: [2, 1, 3] })).ratingChange;

    expect(readRaceState(readings({ sessionInfo: info, order: [2, 1, 3] })).ratingChange).toBe(first);
    expect(readRaceState(readings({ sessionInfo: info, order: [1, 2, 3] })).ratingChange).not.toBe(first);

    const alone = readings({ sessionInfo: info, order: [2, 1, 3], tick: { CarIdxClass: [1, 2, 2] } });

    expect(readRaceState(alone).ratingChange).not.toBe(first);
    expect(readRaceState(readings({ sessionInfo: null, order: [2, 1, 3] })).ratingChange).toBeNull();
  });

  it("counts the cars again when iRacing sends a new session info", () => {
    const info = sessionInfo();
    const before = readRaceState(readings({ sessionInfo: info })).carsOverall;
    const { DriverInfo } = info as { DriverInfo: { Drivers: object[] } };
    const joined = { ...info, DriverInfo: { ...DriverInfo, Drivers: [...DriverInfo.Drivers, { CarIdx: 5 }] } };

    expect(readRaceState(readings({ sessionInfo: joined })).carsOverall).toBe(before! + 1);
  });

  it("is all null with no sim", () => {
    expect(new Set(Object.values(readRaceState(null)))).toEqual(new Set([null]));
  });
});

describe("the driver's place over the recorded race", () => {
  afterEach(() => {
    vi.useRealTimers();
    _resetSimEventsIracing();
    _resetEventBus();
  });

  it("stands on the grid, then with the live order through every pit stop, then on the result", () => {
    // A lap waits for its result by the clock on the wall, so that clock follows the race.
    vi.useFakeTimers({ toFake: ["Date"] });

    const controller = new FakeSdkController();

    initializeEventBus();
    initializeSimEventsIracing(getEventBus(), controller, silentLogger, { onStepError: "rethrow" });

    const source = createIracingStateSource(silentLogger, { replay: NO_REPLAY });
    const session = {
      ...raceSessionInfo(),
      QualifyResultsInfo: {
        Results: Array.from({ length: 30 }, (_, carIdx) => ({ CarIdx: carIdx, Position: (carIdx + 11) % 30 })),
      },
    };
    const seen = { grid: 0, racing: 0, pitRoad: 0, finished: 0 };
    const wrong: string[] = [];
    let hasFinished = false;
    let lapsDone = 0;

    getEventBus().subscribe("lap.completed", () => {
      hasFinished ||= lapsDone === 15;
    });

    for (const tick of raceTicks({ everyNth: 6 })) {
      vi.setSystemTime((tick.SessionTime ?? 0) * 1000);
      lapsDone = tick.LapCompleted ?? 0;
      // An official counter that is never right, so a place taken from it shows.
      controller.deliver({ ...tick, PlayerCarPosition: 29, PlayerCarClassPosition: 28 }, session);

      const { race } = source.current()!;
      // The finish first: iRacing takes the lap count back to -1 after it.
      const phase = hasFinished ? "finished" : isBeforeRacing(tick) ? "grid" : tick.OnPitRoad ? "pitRoad" : "racing";
      const expected =
        phase === "finished"
          ? [29, 28]
          : phase === "grid"
            ? [12, 12]
            : [race.positionOverall ?? "unranked", race.positionClass ?? "unranked"];

      seen[phase] += 1;

      if (race.standingOverall !== expected[0] || race.standingClass !== expected[1]) {
        wrong.push(`${tick.SessionTime} ${phase}: ${race.standingOverall} for ${expected[0]}`);
      }
    }

    expect(wrong.slice(0, 10)).toEqual([]);
    expect(Object.entries(seen).filter(([, ticks]) => ticks < 100)).toEqual([]);
  }, 120_000);
});

function isBeforeRacing(tick: TelemetryData): boolean {
  return (tick.SessionState ?? 0) < SessionState.Racing || (tick.LapCompleted ?? 0) < 0;
}
