/**
 * `resolveSessionDescriptor` over the committed session-info fixtures (issue
 * #1814): real captures where one exists, edits of them where none does, each
 * trimmed and anonymised (`__fixtures__/session-descriptor/README.md`). Each
 * file's whole descriptor is pinned, so a rule change shows here as the
 * captures it moves.
 */
import type { SessionDescriptor } from "@iracedeck/event-bus";
import type { TelemetryData } from "@iracedeck/iracing-sdk";
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { resolveSessionDescriptor } from "./session-descriptor.js";

/** One committed fixture: the session the tick names and the trimmed session info. */
type Fixture = { sessionNum: number; sessionInfo: Record<string, unknown> };

const FIXTURES_DIR = new URL("./__fixtures__/session-descriptor/", import.meta.url);

function loadFixture(name: string): Fixture {
  return JSON.parse(readFileSync(new URL(`${name}.json`, FIXTURES_DIR), "utf-8")) as Fixture;
}

const inSession = (sessionNum: number): TelemetryData => ({ SessionNum: sessionNum }) as TelemetryData;

function describeFixture(name: string, sessionNum?: number): SessionDescriptor | null {
  const fixture = loadFixture(name);

  return resolveSessionDescriptor(fixture.sessionInfo, inSession(sessionNum ?? fixture.sessionNum));
}

const ADELAIDE = { sim: "iracing", trackId: 580, trackName: "adelaide", trackConfigName: "Street Circuit" };
const TALLADEGA = { sim: "iracing", trackId: 116, trackName: "talladega", trackConfigName: "" };
const CHARLOTTE = { sim: "iracing", trackId: 556, trackName: "charlotte 2025 oval", trackConfigName: "Oval" };
const SPA = { sim: "iracing", trackId: 523, trackName: "spa 2024 up", trackConfigName: "Grand Prix" };
const ZOLDER = { sim: "iracing", trackId: 199, trackName: "zolder gp", trackConfigName: "Grand Prix" };
const TSUKUBA = { sim: "iracing", trackId: 324, trackName: "tsukuba 2kfull", trackConfigName: "" };
const RED_BULL_RING = { sim: "iracing", trackId: 403, trackName: "spielberg gp", trackConfigName: "Grand Prix" };

const V8GP = { sim: "iracing", carId: 213, carName: "EURO NASCAR V8GP" };
const CAMARO = { sim: "iracing", carId: 139, carName: "NASCAR Chevrolet Camaro ZL1" };
const PORSCHE = { sim: "iracing", carId: 169, carName: "Porsche 911 GT3 R (992)" };
const MUSTANG = { sim: "iracing", carId: 185, carName: "Ford Mustang GT3" };
const SF23 = { sim: "iracing", carId: 171, carName: "Super Formula SF23 - Toyota" };
const SFL324 = { sim: "iracing", carId: 178, carName: "Super Formula Lights 324" };

/** The hosted Zolder race every derived online fixture starts from. */
const HOSTED: SessionDescriptor = {
  sim: "iracing",
  kind: "race",
  eventType: "hosted",
  team: false,
  scheduledSeconds: 3300,
  scheduledLaps: null,
  track: ZOLDER,
  trackDisplayName: "Zolder Circuit",
  car: MUSTANG,
  carClass: "GT3 Class",
};

/** The official Talladega race the replay and the team fixture start from. */
const OFFICIAL_RACE: SessionDescriptor = {
  sim: "iracing",
  kind: "race",
  eventType: "official",
  team: false,
  scheduledSeconds: null,
  scheduledLaps: 16,
  track: TALLADEGA,
  trackDisplayName: "Talladega Super Speedway",
  car: CAMARO,
  carClass: "NASCAR 2022 NG",
};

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
    trackDisplayName: "Adelaide Street Circuit",
    car: V8GP,
    carClass: "",
  },
  // A race against the AI set to 3 laps: iRacing's "86400.0000 sec" beside the lap count is no time limit (#1933).
  "offline-ai-lap-race": {
    sim: "iracing",
    kind: "race",
    eventType: "ai",
    team: false,
    scheduledSeconds: null,
    scheduledLaps: 3,
    track: RED_BULL_RING,
    trackDisplayName: "Red Bull Ring",
    car: SFL324,
    carClass: "",
  },
  "official-race": OFFICIAL_RACE,
  "official-pre-race-practice": {
    sim: "iracing",
    kind: "practice",
    eventType: "official",
    team: false,
    scheduledSeconds: 180,
    scheduledLaps: null,
    track: CHARLOTTE,
    trackDisplayName: "Charlotte Motor Speedway",
    car: CAMARO,
    carClass: "NASCAR 2022 NG",
  },
  "official-practice": {
    sim: "iracing",
    kind: "practice",
    eventType: "official",
    team: false,
    scheduledSeconds: 7200,
    scheduledLaps: null,
    track: SPA,
    trackDisplayName: "Circuit de Spa-Francorchamps",
    car: PORSCHE,
    carClass: "GT3 Class",
  },
  hosted: HOSTED,
  "offline-testing": {
    sim: "iracing",
    kind: "test",
    eventType: "test",
    team: false,
    scheduledSeconds: null,
    scheduledLaps: null,
    track: TSUKUBA,
    trackDisplayName: "Tsukuba Circuit 2k Full",
    car: SF23,
    carClass: "",
  },
  // The saved replay of the official race above: iRacing leaves the class short name blank in it.
  replay: { ...OFFICIAL_RACE, kind: "replay", carClass: "" },
  league: { ...HOSTED, eventType: "league" },
  team: { ...OFFICIAL_RACE, team: true },
  "hosted-ai": HOSTED,
  "no-player-car": { ...HOSTED, car: null, carClass: "" },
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
    "carries %s's own TrackID and TrackName, and the player's CarID, CarScreenName and CarClassShortName",
    (name) => {
      const { sessionInfo } = loadFixture(name);
      const weekend = sessionInfo.WeekendInfo as Record<string, unknown>;
      const driverInfo = sessionInfo.DriverInfo as { DriverCarIdx: number; Drivers: Array<Record<string, unknown>> };
      const player = driverInfo.Drivers.find((driver) => driver.CarIdx === driverInfo.DriverCarIdx);
      const descriptor = describeFixture(name);

      expect(descriptor?.track.trackId).toBe(weekend.TrackID);
      expect(descriptor?.track.trackName).toBe(weekend.TrackName);
      expect(descriptor?.trackDisplayName).toBe(weekend.TrackDisplayName);

      if (player === undefined) {
        expect(descriptor?.car).toBeNull();
      } else {
        expect(descriptor?.car).toEqual({ sim: "iracing", carId: player.CarID, carName: player.CarScreenName });
        expect(descriptor?.carClass).toBe(player.CarClassShortName ?? "");
      }
    },
  );

  it("reads every session of the official event from the entry its session number names", () => {
    expect(
      [0, 1, 2].map((num) => {
        const descriptor = describeFixture("official-pre-race-practice", num);

        return [descriptor?.kind, descriptor?.eventType, descriptor?.scheduledSeconds, descriptor?.scheduledLaps];
      }),
    ).toEqual([
      ["practice", "official", 180, null],
      ["qualifying", "official", 300, 2],
      ["race", "official", null, 25],
    ]);
  });

  it("reads every session of the offline AI race as ai", () => {
    expect([0, 1, 2].map((num) => describeFixture("offline-ai-race", num)?.eventType)).toEqual(["ai", "ai", "ai"]);
  });
});
