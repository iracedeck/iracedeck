/**
 * The session descriptor's rules over synthetic session info (issue #1814).
 * The committed captures are pinned whole in `session-descriptor.fixtures.test.ts`.
 */
import type { TelemetryData } from "@iracedeck/iracing-sdk";
import { describe, expect, it } from "vitest";

import {
  parseScheduledLaps,
  parseScheduledSeconds,
  resolvePlayerCar,
  resolveScheduledLimits,
  resolveSessionDescriptor,
  resolveSessionEventType,
  resolveSessionKind,
} from "./session-descriptor.js";

const inSession = (sessionNum?: number): TelemetryData =>
  (sessionNum === undefined ? {} : { SessionNum: sessionNum }) as TelemetryData;

/** A small offline AI race at a named layout: a practice and a race, the player idx 0, one AI opponent. */
function aiRace(weekend: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    WeekendInfo: {
      TrackID: 580,
      TrackName: "adelaide",
      TrackDisplayName: "Adelaide Street Circuit",
      TrackConfigName: "Street Circuit",
      EventType: "Race",
      SimMode: "full",
      Official: 0,
      LeagueID: 0,
      SubSessionID: 0,
      TeamRacing: 0,
      ...weekend,
    },
    SessionInfo: {
      Sessions: [
        { SessionNum: 0, SessionType: "Practice", SessionTime: "1800.0000 sec", SessionLaps: "unlimited" },
        { SessionNum: 1, SessionType: "Race", SessionTime: "unlimited", SessionLaps: 20 },
      ],
    },
    DriverInfo: {
      DriverCarIdx: 0,
      Drivers: [
        { CarIdx: 0, CarID: 213, CarScreenName: "EURO NASCAR V8GP", CarClassShortName: "", CarIsAI: 0 },
        { CarIdx: 1, CarID: 213, CarScreenName: "EURO NASCAR V8GP", CarClassShortName: "", CarIsAI: 1 },
      ],
    },
  };
}

describe("resolveSessionDescriptor (#1814)", () => {
  it("describes the session the tick names, every field", () => {
    expect(resolveSessionDescriptor(aiRace(), inSession(1))).toEqual({
      sim: "iracing",
      kind: "race",
      eventType: "ai",
      team: false,
      scheduledSeconds: null,
      scheduledLaps: 20,
      track: { sim: "iracing", trackId: 580, trackName: "adelaide", trackConfigName: "Street Circuit" },
      trackDisplayName: "Adelaide Street Circuit",
      car: { sim: "iracing", carId: 213, carName: "EURO NASCAR V8GP" },
      carClass: "",
    });
  });

  it("keeps the raw TrackName in the track and the shown name beside it, falling back to the raw one", () => {
    const blank = resolveSessionDescriptor(aiRace({ TrackDisplayName: "" }), inSession(1));

    expect(blank?.track.trackName).toBe("adelaide");
    expect(blank?.trackDisplayName).toBe("adelaide");
  });

  it("reads iRacing's 24-hour filler beside a lap count as no time limit (#1933)", () => {
    const lapRace = aiRace();
    const sessions = (lapRace.SessionInfo as { Sessions: Array<Record<string, unknown>> }).Sessions;

    sessions[1] = { ...sessions[1], SessionTime: "86400.0000 sec", SessionLaps: 3 };

    expect(resolveSessionDescriptor(lapRace, inSession(1))).toMatchObject({ scheduledSeconds: null, scheduledLaps: 3 });
  });

  it("reads TeamRacing", () => {
    expect(resolveSessionDescriptor(aiRace({ TeamRacing: 1 }), inSession(1))?.team).toBe(true);
  });

  it("answers a session number the session info does not list with no kind and no schedule", () => {
    expect(resolveSessionDescriptor(aiRace(), inSession(7))).toMatchObject({
      kind: null,
      eventType: "ai",
      scheduledSeconds: null,
      scheduledLaps: null,
    });
  });

  it("takes a read without SessionNum as session 0", () => {
    expect(resolveSessionDescriptor(aiRace(), inSession())?.kind).toBe("practice");
  });

  it("is null with no session info, or a session info that names no track", () => {
    expect(resolveSessionDescriptor(null, inSession(0))).toBeNull();
    expect(resolveSessionDescriptor({ ...aiRace(), WeekendInfo: undefined }, inSession(0))).toBeNull();
    expect(resolveSessionDescriptor(aiRace({ TrackID: 0 }), inSession(0))).toBeNull();
  });

  it("is frozen, its track and car too", () => {
    const descriptor = resolveSessionDescriptor(aiRace(), inSession(1));

    expect(Object.isFrozen(descriptor)).toBe(true);
    expect(Object.isFrozen(descriptor?.track)).toBe(true);
    expect(Object.isFrozen(descriptor?.car)).toBe(true);
  });
});

/** A session info carrying only the `WeekendInfo` fields given, and an optional driver list. */
function weekendOnly(
  weekend: Record<string, unknown>,
  drivers: Array<Record<string, unknown>> = [],
): Record<string, unknown> {
  return { WeekendInfo: weekend, DriverInfo: { DriverCarIdx: 0, Drivers: drivers } };
}

const AI_OPPONENT = { CarIdx: 1, CarIsAI: 1, CarIsPaceCar: 0 };
const AI_PACE_CAR = { CarIdx: 64, CarIsAI: 1, CarIsPaceCar: 1 };

describe("resolveSessionEventType (#1814)", () => {
  it.each<[string, Record<string, unknown>, Array<Record<string, unknown>>, string, string | null]>([
    ["an official session", { Official: 1, SubSessionID: 5 }, [], "Race", "official"],
    ["an official practice", { Official: 1, SubSessionID: 5, EventType: "Practice" }, [], "Practice", "official"],
    ["Official as a string", { Official: "1", SubSessionID: 5 }, [], "Race", "official"],
    ["a league session", { LeagueID: 9001, SubSessionID: 5 }, [], "Race", "league"],
    ["SeriesID alone, which no rule reads", { SeriesID: 101, Official: 0, SubSessionID: 5 }, [], "Race", "hosted"],
    ["Offline Testing", { SubSessionID: 0, EventType: "Race" }, [], "Offline Testing", "test"],
    ["EventType Test", { SubSessionID: 0, EventType: "Test" }, [], "Practice", "test"],
    ["an offline race against the AI", { SubSessionID: 0, EventType: "Race" }, [AI_OPPONENT], "Race", "ai"],
    ["an offline session whose only AI car is the pace car", { SubSessionID: 0 }, [AI_PACE_CAR], "Race", null],
    ["an offline session with no AI", { SubSessionID: 0 }, [], "Race", null],
    ["a hosted online session", { SubSessionID: 5 }, [], "Race", "hosted"],
    ["a hosted online session with AI cars", { SubSessionID: 5 }, [AI_OPPONENT], "Race", "hosted"],
    ["an unreadable SubSessionID", { SubSessionID: "x" }, [AI_OPPONENT], "Race", null],
    ["no SubSessionID", {}, [AI_OPPONENT], "Race", null],
  ])("classifies %s", (_label, weekend, drivers, sessionType, expected) => {
    expect(resolveSessionEventType(weekendOnly(weekend, drivers), sessionType)).toBe(expected);
  });

  it("applies the rules in order: Official over a league, a league over testing, testing over online", () => {
    expect(resolveSessionEventType(weekendOnly({ Official: 1, LeagueID: 9001 }), "Race")).toBe("official");
    expect(resolveSessionEventType(weekendOnly({ LeagueID: 9001, EventType: "Test" }), "Race")).toBe("league");
    expect(resolveSessionEventType(weekendOnly({ SubSessionID: 5, EventType: "Test" }), "Race")).toBe("test");
  });

  it("is null without session info or WeekendInfo", () => {
    expect(resolveSessionEventType(null, "Race")).toBeNull();
    expect(resolveSessionEventType({ DriverInfo: {} }, "Race")).toBeNull();
  });
});

describe("resolveSessionKind (#1814)", () => {
  const sessions = {
    SessionInfo: {
      Sessions: [
        { SessionType: "Offline Testing" },
        { SessionType: "Practice" },
        { SessionType: "Open Qualify" },
        { SessionType: "Race" },
        { SessionType: "Heat Race" },
      ],
    },
  };

  it("classifies the session the tick names, and an unknown type as null", () => {
    expect([0, 1, 2, 3, 4].map((num) => resolveSessionKind(sessions, inSession(num)))).toEqual([
      "test",
      "practice",
      "qualifying",
      "race",
      null,
    ]);
  });

  it("calls a saved replay replay whatever the session type", () => {
    const replay = { ...sessions, WeekendInfo: { SimMode: "replay" } };

    expect([0, 3, 4].map((num) => resolveSessionKind(replay, inSession(num)))).toEqual(["replay", "replay", "replay"]);
  });

  it("is null with no session info", () => {
    expect(resolveSessionKind(null, inSession(0))).toBeNull();
  });
});

describe("parseScheduledSeconds (#1814)", () => {
  it.each<[unknown, number | null]>([
    ["1800.0000 sec", 1800],
    ["90.5000 sec", 90.5],
    [" 600 sec ", 600],
    [900, 900],
    ["unlimited", null],
    ["0.0000 sec", null],
    ["604800.0000 sec", null],
    [604800, null],
    ["1800", null],
    ["-5.0000 sec", null],
    ["", null],
    [null, null],
    [undefined, null],
  ])("reads %j as %j", (raw, expected) => {
    expect(parseScheduledSeconds(raw)).toBe(expected);
  });
});

describe("resolveScheduledLimits (#1933)", () => {
  it.each<[Record<string, unknown> | null | undefined, number | null, number | null]>([
    [{ SessionTime: "86400.0000 sec", SessionLaps: 3 }, null, 3],
    [{ SessionTime: "86400.0000 sec", SessionLaps: "20" }, null, 20],
    [{ SessionTime: 86400, SessionLaps: 10 }, null, 10],
    [{ SessionTime: "86400.0000 sec", SessionLaps: "unlimited" }, 86400, null],
    [{ SessionTime: "86400.0000 sec", SessionLaps: 32767 }, 86400, null],
    [{ SessionTime: "86400.0000 sec" }, 86400, null],
    [{ SessionTime: "86399.0000 sec", SessionLaps: 3 }, 86399, 3],
    [{ SessionTime: "86401.0000 sec", SessionLaps: 3 }, 86401, 3],
    [{ SessionTime: "300.0000 sec", SessionLaps: 2 }, 300, 2],
    [{ SessionTime: "unlimited", SessionLaps: 25 }, null, 25],
    [{ SessionTime: "1800.0000 sec", SessionLaps: "unlimited" }, 1800, null],
    [null, null, null],
    [undefined, null, null],
  ])("reads %j as %j seconds and %j laps", (session, scheduledSeconds, scheduledLaps) => {
    expect(resolveScheduledLimits(session)).toEqual({ scheduledSeconds, scheduledLaps });
  });
});

describe("parseScheduledLaps (#1814)", () => {
  it.each<[unknown, number | null]>([
    [25, 25],
    ["25", 25],
    ["unlimited", null],
    [32767, null],
    [0, null],
    [-1, null],
    [2.5, null],
    ["25 laps", null],
    [null, null],
    [undefined, null],
  ])("reads %j as %j", (raw, expected) => {
    expect(parseScheduledLaps(raw)).toBe(expected);
  });
});

describe("resolvePlayerCar (#1814)", () => {
  const player = { CarIdx: 3, CarID: 213, CarScreenName: "EURO NASCAR V8GP", CarClassShortName: "V8GP" };
  const withDrivers = (
    drivers: Array<Record<string, unknown>>,
    driverCarIdx: unknown = 3,
  ): Record<string, unknown> => ({
    DriverInfo: { DriverCarIdx: driverCarIdx, Drivers: drivers },
  });

  it("finds the player's entry by CarIdx, not by its place in the list", () => {
    const drivers = [{ CarIdx: 0, CarID: 1, CarScreenName: "Other", CarClassShortName: "GT3" }, player];

    expect(resolvePlayerCar(withDrivers(drivers))).toEqual({
      car: { sim: "iracing", carId: 213, carName: "EURO NASCAR V8GP" },
      carClass: "V8GP",
    });
  });

  it.each<[string, Record<string, unknown>]>([
    ["no session info", {}],
    ["no DriverCarIdx", { DriverInfo: { Drivers: [player] } }],
    ["a DriverCarIdx that is not a car index", withDrivers([player], -1)],
    ["no entry for DriverCarIdx", withDrivers([{ ...player, CarIdx: 4 }])],
    ["a spectator's entry", withDrivers([{ ...player, IsSpectator: 1 }])],
    ["the pace car's entry", withDrivers([{ ...player, CarIsPaceCar: 1 }])],
    ["no driver list", { DriverInfo: { DriverCarIdx: 3 } }],
  ])("has no car and no class with %s", (_label, sessionInfo) => {
    expect(resolvePlayerCar(sessionInfo)).toEqual({ car: null, carClass: "" });
  });

  it("keeps the class when the car's id or name cannot be read", () => {
    expect(resolvePlayerCar(withDrivers([{ ...player, CarID: 0 }]))).toEqual({ car: null, carClass: "V8GP" });
    expect(resolvePlayerCar(withDrivers([{ ...player, CarScreenName: " " }]))).toEqual({ car: null, carClass: "V8GP" });
  });

  it("reads a blank class (null once parsed) as empty", () => {
    expect(resolvePlayerCar(withDrivers([{ ...player, CarClassShortName: null }])).carClass).toBe("");
  });
});
