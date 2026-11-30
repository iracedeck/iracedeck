import type { SessionDescriptor } from "@iracedeck/event-bus";
import type { TelemetryData } from "@iracedeck/iracing-sdk";
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import {
  parseScheduledLaps,
  parseScheduledSeconds,
  resolvePlayerCar,
  resolveSessionDescriptor,
  resolveSessionEventType,
  resolveSessionKind,
} from "./session-descriptor.js";

/** One committed fixture: the session the tick names and the trimmed session info (see the folder's README). */
type Fixture = { sessionNum: number; sessionInfo: Record<string, unknown> };

const FIXTURES_DIR = new URL("./__fixtures__/session-descriptor/", import.meta.url);

function loadFixture(name: string): Fixture {
  return JSON.parse(readFileSync(new URL(`${name}.json`, FIXTURES_DIR), "utf-8")) as Fixture;
}

const inSession = (sessionNum?: number): TelemetryData =>
  (sessionNum === undefined ? {} : { SessionNum: sessionNum }) as TelemetryData;

function describeFixture(name: string): SessionDescriptor | null {
  const { sessionNum, sessionInfo } = loadFixture(name);

  return resolveSessionDescriptor(sessionInfo, inSession(sessionNum));
}

const ADELAIDE = {
  sim: "iracing",
  trackId: 580,
  trackName: "Adelaide Street Circuit",
  trackConfigName: "Street Circuit",
};
const V8GP = { sim: "iracing", carId: 213, carName: "EURO NASCAR V8GP" };

/** The descriptor each committed fixture pins, whole. */
const EXPECTED: Record<string, SessionDescriptor> = {
  "offline-ai-race": {
    sim: "iracing",
    kind: "race",
    eventType: "ai",
    team: false,
    scheduledSeconds: 900,
    scheduledLaps: null,
    track: ADELAIDE,
    car: V8GP,
    carClass: "",
  },
  replay: {
    sim: "iracing",
    kind: "replay",
    eventType: "ai",
    team: false,
    scheduledSeconds: 900,
    scheduledLaps: null,
    track: ADELAIDE,
    car: V8GP,
    carClass: "",
  },
  "official-race": {
    sim: "iracing",
    kind: "race",
    eventType: "official",
    team: false,
    scheduledSeconds: 900,
    scheduledLaps: null,
    track: ADELAIDE,
    car: V8GP,
    carClass: "V8GP",
  },
  "official-practice": {
    sim: "iracing",
    kind: "practice",
    eventType: "official",
    team: false,
    scheduledSeconds: 7200,
    scheduledLaps: null,
    track: ADELAIDE,
    car: V8GP,
    carClass: "V8GP",
  },
  league: {
    sim: "iracing",
    kind: "race",
    eventType: "league",
    team: false,
    scheduledSeconds: 900,
    scheduledLaps: null,
    track: ADELAIDE,
    car: V8GP,
    carClass: "",
  },
  hosted: {
    sim: "iracing",
    kind: "qualifying",
    eventType: "hosted",
    team: false,
    scheduledSeconds: 600,
    scheduledLaps: null,
    track: ADELAIDE,
    car: V8GP,
    carClass: "",
  },
  "hosted-ai": {
    sim: "iracing",
    kind: "race",
    eventType: "hosted",
    team: false,
    scheduledSeconds: 900,
    scheduledLaps: null,
    track: ADELAIDE,
    car: V8GP,
    carClass: "",
  },
  "offline-testing": {
    sim: "iracing",
    kind: "test",
    eventType: "test",
    team: false,
    scheduledSeconds: null,
    scheduledLaps: null,
    track: { sim: "iracing", trackId: 13, trackName: "Circuit de Spa-Francorchamps", trackConfigName: "Grand Prix" },
    car: { sim: "iracing", carId: 1, carName: "Mock Car GT3" },
    carClass: "",
  },
  team: {
    sim: "iracing",
    kind: "race",
    eventType: "official",
    team: true,
    scheduledSeconds: 21600,
    scheduledLaps: null,
    track: ADELAIDE,
    car: V8GP,
    carClass: "V8GP",
  },
  "no-player-car": {
    sim: "iracing",
    kind: "qualifying",
    eventType: "hosted",
    team: false,
    scheduledSeconds: 600,
    scheduledLaps: null,
    track: ADELAIDE,
    car: null,
    carClass: "",
  },
  unlimited: {
    sim: "iracing",
    kind: "practice",
    eventType: "ai",
    team: false,
    scheduledSeconds: null,
    scheduledLaps: null,
    track: ADELAIDE,
    car: V8GP,
    carClass: "",
  },
  "laps-only": {
    sim: "iracing",
    kind: "race",
    eventType: "ai",
    team: false,
    scheduledSeconds: null,
    scheduledLaps: 25,
    track: ADELAIDE,
    car: V8GP,
    carClass: "",
  },
};

describe("resolveSessionDescriptor over the committed fixtures (#1814)", () => {
  it("has an expectation for every fixture in the folder, and a fixture for every expectation", () => {
    const files = readdirSync(FIXTURES_DIR)
      .filter((file) => file.endsWith(".json"))
      .map((file) => file.slice(0, -".json".length))
      .sort();

    expect(files).toEqual(Object.keys(EXPECTED).sort());
  });

  it.each(Object.keys(EXPECTED))("describes %s", (name) => {
    expect(describeFixture(name)).toEqual(EXPECTED[name]);
  });

  it.each(Object.keys(EXPECTED))(
    "carries %s's own TrackID, and the player's CarID, CarScreenName and CarClassShortName",
    (name) => {
      const { sessionInfo } = loadFixture(name);
      const weekend = sessionInfo.WeekendInfo as Record<string, unknown>;
      const driverInfo = sessionInfo.DriverInfo as { DriverCarIdx: number; Drivers: Array<Record<string, unknown>> };
      const player = driverInfo.Drivers.find((driver) => driver.CarIdx === driverInfo.DriverCarIdx);
      const descriptor = describeFixture(name);

      expect(descriptor?.track.trackId).toBe(weekend.TrackID);

      if (player === undefined) {
        expect(descriptor?.car).toBeNull();
      } else {
        expect(descriptor?.car).toEqual({ sim: "iracing", carId: player.CarID, carName: player.CarScreenName });
        expect(descriptor?.carClass).toBe(player.CarClassShortName ?? "");
      }
    },
  );

  it("reads the offline AI race's every session from the entry its session number names", () => {
    const { sessionInfo } = loadFixture("offline-ai-race");

    expect(
      [0, 1, 2].map((num) => {
        const descriptor = resolveSessionDescriptor(sessionInfo, inSession(num));

        return [descriptor?.kind, descriptor?.eventType, descriptor?.scheduledSeconds];
      }),
    ).toEqual([
      ["practice", "ai", 1800],
      ["qualifying", "ai", 600],
      ["race", "ai", 900],
    ]);
  });

  it("calls the practice before an official race official too", () => {
    const { sessionInfo } = loadFixture("official-race");

    expect(resolveSessionDescriptor(sessionInfo, inSession(0))).toMatchObject({
      kind: "practice",
      eventType: "official",
    });
  });

  it("answers a session number the session info does not list with no kind and no schedule", () => {
    const { sessionInfo } = loadFixture("offline-ai-race");

    expect(resolveSessionDescriptor(sessionInfo, inSession(7))).toMatchObject({
      kind: null,
      eventType: "ai",
      scheduledSeconds: null,
      scheduledLaps: null,
    });
  });

  it("takes a read without SessionNum as session 0", () => {
    const { sessionInfo } = loadFixture("offline-ai-race");

    expect(resolveSessionDescriptor(sessionInfo, inSession())?.kind).toBe("practice");
  });

  it("is null with no session info, or a session info that names no track", () => {
    const { sessionInfo } = loadFixture("offline-ai-race");
    const weekend = sessionInfo.WeekendInfo as Record<string, unknown>;

    expect(resolveSessionDescriptor(null, inSession(0))).toBeNull();
    expect(resolveSessionDescriptor({ ...sessionInfo, WeekendInfo: undefined }, inSession(0))).toBeNull();
    expect(
      resolveSessionDescriptor({ ...sessionInfo, WeekendInfo: { ...weekend, TrackID: 0 } }, inSession(0)),
    ).toBeNull();
  });

  it("falls back to TrackName when the display name is blank", () => {
    const { sessionInfo } = loadFixture("offline-ai-race");
    const weekend = sessionInfo.WeekendInfo as Record<string, unknown>;

    expect(
      resolveSessionDescriptor({ ...sessionInfo, WeekendInfo: { ...weekend, TrackDisplayName: "" } }, inSession(2))
        ?.track.trackName,
    ).toBe("adelaide");
  });

  it("is frozen, its track and car too", () => {
    const descriptor = describeFixture("official-race");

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
    ["an official session", { Official: 1, SeriesID: 101, SubSessionID: 5 }, [], "Race", "official"],
    ["Official as a string", { Official: "1", SubSessionID: 5 }, [], "Race", "official"],
    ["a league session", { LeagueID: 9001, SubSessionID: 5 }, [], "Race", "league"],
    [
      "an official series session that does not count",
      { SeriesID: 101, Official: 0, SubSessionID: 5 },
      [],
      "Practice",
      "official",
    ],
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

  it("applies the rules in order: Official over a league, a league over a series, a series over testing", () => {
    expect(resolveSessionEventType(weekendOnly({ Official: 1, LeagueID: 9001 }), "Race")).toBe("official");
    expect(resolveSessionEventType(weekendOnly({ LeagueID: 9001, SeriesID: 101 }), "Race")).toBe("league");
    expect(resolveSessionEventType(weekendOnly({ SeriesID: 101, EventType: "Test" }), "Race")).toBe("official");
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
