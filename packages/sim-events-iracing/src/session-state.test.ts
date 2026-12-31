import { Flags, IRSDK_UNLIMITED_LAPS, IRSDK_UNLIMITED_TIME, type TelemetryData } from "@iracedeck/iracing-sdk";
import { describe, expect, it } from "vitest";

import { readSessionState } from "./session-state.js";
import type { RaceReadings } from "./translator.js";

function read(tick: Partial<TelemetryData>, { type = "Race", isInReplay = false, session = {} } = {}) {
  const readings: RaceReadings = {
    telemetry: { SessionNum: 0, SessionState: 4, ...tick } as TelemetryData,
    sessionInfo: { SessionInfo: { Sessions: [{ SessionNum: 0, SessionType: type }] }, ...session },
    order: [1],
    raceFinish: null,
    gaps: null,
    isInReplay,
  };

  return readSessionState(readings);
}

/** The leader (car 0) on their fifth lap, a minute a lap. */
const LEADER = {
  CarIdxLapCompleted: [4],
  CarIdxLap: [5],
  CarIdxLapDistPct: [0.5],
  CarIdxLastLapTime: [60],
  CarIdxBestLapTime: [60],
};
const NO_LAPS = { SessionLapsRemainEx: IRSDK_UNLIMITED_LAPS, SessionLapsTotal: IRSDK_UNLIMITED_LAPS };
const NO_CLOCK = { SessionTimeRemain: IRSDK_UNLIMITED_TIME };

describe("readSessionState", () => {
  it.each([
    ["Offline Testing", "test"],
    ["Practice", "practice"],
    ["Lone Practice", "practice"],
    ["Open Qualify", "qualifying"],
    ["Lone Qualify", "qualifying"],
    ["Warmup", "warmup"],
    ["Race", "race"],
    ["", null],
  ])("knows a %j session as %s", (type, expected) => {
    expect(read({}, { type }).kind).toBe(expected);
  });

  it("lists the cars entered by number, without the pace car and those who only watch", () => {
    const session = {
      DriverInfo: {
        Drivers: [
          { CarIdx: 0, CarNumber: "0", CarNumberRaw: 0, UserName: "Pace Car", CarIsPaceCar: 1 },
          { CarIdx: 4, CarNumber: "24", CarNumberRaw: 24, UserName: "John van der Berg", IsSpectator: 0 },
          { CarIdx: 7, CarNumber: "007", CarNumberRaw: 3007, UserName: "Lando" },
          { CarIdx: 9, CarNumber: "3", CarNumberRaw: 3, UserName: "Only Watching", IsSpectator: 1 },
        ],
      },
    };

    expect(read({}, { session }).entries).toEqual([
      { id: 7, number: "007", lastName: null },
      { id: 4, number: "24", lastName: "van der Berg" },
    ]);
  });

  it("reads the entries around an empty one and a driver named with digits", () => {
    const session = {
      DriverInfo: { Drivers: [null, { CarIdx: 4, CarNumber: "24", CarNumberRaw: 24, UserName: 12345 }] },
    };

    expect(read({}, { session }).entries).toEqual([{ id: 4, number: "24", lastName: null }]);
  });

  it("has no entries where the session info lists no drivers", () => {
    expect(read({}).entries).toBeNull();
  });

  it("has started from the green flag on, and is unknown where iRacing gives no phase", () => {
    expect([1, 2, 3, 4, 5, 6].map((SessionState) => read({ SessionState }).hasStarted)).toEqual([
      false,
      false,
      false,
      true,
      true,
      true,
    ]);
    expect(read({ SessionState: undefined }).hasStarted).toBeNull();
  });

  it("reads the laps, and has none where iRacing says no limit or no lap", () => {
    expect(read({ Lap: 3, SessionLapsTotal: 15, SessionLapsRemainEx: 13 })).toMatchObject({
      lap: 3,
      lapsTotal: 15,
      lapsRemaining: 13,
    });
    expect(read({ Lap: -1, ...NO_LAPS })).toMatchObject({ lap: null, lapsTotal: null, lapsRemaining: null });
  });

  it("reads the driver's lap times, and has none where iRacing says 0 or -1", () => {
    const times = { LapCurrentLapTime: 12.5, LapLastLapTime: 92.345, LapBestLapTime: 91.9 };

    expect(read({ ...times, IsOnTrack: true })).toMatchObject({
      currentLapTime: 12.5,
      lastLapTime: 92.345,
      bestLapTime: 91.9,
    });
    expect(read({ IsOnTrack: true, LapCurrentLapTime: 0, LapLastLapTime: -1, LapBestLapTime: 0 })).toMatchObject({
      currentLapTime: null,
      lastLapTime: null,
      bestLapTime: null,
    });
  });

  it("has a lap under way only while the driver is out in the car", () => {
    const tick = { LapCurrentLapTime: 12.5, LapLastLapTime: 92.345 };

    expect(read({ ...tick, IsOnTrack: false })).toMatchObject({ currentLapTime: null, lastLapTime: 92.345 });
    expect(read({ ...tick, IsOnTrack: true }, { isInReplay: true }).currentLapTime).toBeNull();
  });

  it("reads the clock, 0 once it has run out and none with no limit", () => {
    expect(read({ SessionTimeRemain: 90.5 }).timeRemaining).toBe(90.5);
    expect(read({ SessionTimeRemain: -3 }).timeRemaining).toBe(0);
    expect(read(NO_CLOCK).timeRemaining).toBeNull();
  });

  it.each([
    ["laps alone", { SessionLapsRemainEx: 5, ...NO_CLOCK }, "laps"],
    ["a clock alone", { SessionTimeRemain: 600, ...NO_LAPS }, "time"],
    ["neither", { ...NO_LAPS, ...NO_CLOCK }, null],
    ["laps that end before the clock", { SessionLapsRemainEx: 5, SessionTimeRemain: 3000 }, "laps"],
    ["laps used up and no clock", { SessionLapsRemainEx: 0, ...NO_CLOCK }, "laps"],
  ] as const)("says what ends the session with %s", (_label, limits, expected) => {
    expect(read({ ...LEADER, ...limits }).endsOn).toBe(expected);
    expect(read({ ...LEADER, ...limits }, { type: "Lone Qualify" }).endsOn).toBe(expected);
  });

  it("goes by the laps when a race has used them up, and by the clock when a qualifying has", () => {
    const usedUp = { ...LEADER, SessionLapsRemainEx: 0, SessionTimeRemain: 600 };

    expect(read(usedUp).endsOn).toBe("laps");
    expect(read({ ...usedUp, SessionTimeRemain: 0 }).endsOn).toBe("laps");
    expect(read(usedUp, { type: "Lone Qualify" }).endsOn).toBe("time");
  });

  it("goes by a clock that has run out, but by the laps while iRacing says -1 before it starts", () => {
    const limits = { SessionLapsRemainEx: 15, SessionTimeRemain: -1 };
    const firstLap = { ...LEADER, CarIdxLapCompleted: [0], CarIdxLap: [1], CarIdxLastLapTime: [90] };

    expect(read({ ...LEADER, ...limits }).endsOn).toBe("time");
    expect(read({ ...firstLap, ...limits }).endsOn).toBe("laps");
    expect(read({ ...firstLap, ...limits, SessionState: 3 }).endsOn).toBe("laps");
    expect(read(limits).endsOn).toBe("laps");
    expect(read({ ...LEADER, ...limits }, { type: "Lone Qualify" }).endsOn).toBe("laps");
  });

  it("compares the clock with the laps in a race only, since nobody leads outside one", () => {
    const clockFirst = { ...LEADER, SessionLapsRemainEx: 50, SessionTimeRemain: 600 };

    expect(read(clockFirst).endsOn).toBe("time");
    expect(read(clockFirst, { type: "Lone Qualify" }).endsOn).toBe("laps");
    expect(read(clockFirst, { type: "Practice" }).endsOn).toBe("laps");
  });

  it("goes by the laps until the leader has a lap time to tell the clock by", () => {
    const both = { SessionLapsRemainEx: 50, SessionTimeRemain: 600 };

    expect(read(both).endsOn).toBe("laps");
    expect(read(both, { type: "Lone Qualify" }).endsOn).toBe("laps");
  });

  it("names the most important flag, and none", () => {
    expect(read({ SessionFlags: Flags.Blue | Flags.Black }).flag).toBe("black");
    expect(read({ SessionFlags: 0 }).flag).toBeNull();
    expect(read({}).flag).toBeNull();
  });

  it("has the driver's incidents but for a replay, where iRacing says -1", () => {
    expect(read({ PlayerCarMyIncidentCount: 4 }).incidentCount).toBe(4);
    expect(read({ PlayerCarMyIncidentCount: 4 }, { isInReplay: true }).incidentCount).toBeNull();
    expect(read({ PlayerCarMyIncidentCount: -1 }).incidentCount).toBeNull();
  });

  it("names how wet the track is, and nothing before iRacing has said", () => {
    expect(read({ TrackWetness: 1 }).trackWetness).toBe("dry");
    expect(read({ TrackWetness: 7 }).trackWetness).toBe("extremely-wet");
    expect(read({ TrackWetness: 0 }).trackWetness).toBeNull();
    expect(read({}).trackWetness).toBeNull();
  });

  it("reads the weather in °C, m/s and degrees clockwise from north", () => {
    const state = read({ TrackTempCrew: 31.4, AirTemp: 20.2, WindVel: 3, WindDir: Math.PI / 2 });

    expect(state).toMatchObject({ trackTemperature: 31.4, airTemperature: 20.2, windSpeed: 3 });
    expect(state.windBearing).toBeCloseTo(90, 6);
    expect(read({ WindDir: -Math.PI / 2 }).windBearing).toBeCloseTo(270, 6);
    expect(read({ WindDir: Number.NaN })).toMatchObject({
      trackTemperature: null,
      airTemperature: null,
      windSpeed: null,
      windBearing: null,
    });
  });

  it("is all null with no sim", () => {
    expect(new Set(Object.values(readSessionState(null)))).toEqual(new Set([null]));
  });
});
