/**
 * Unit tests for iRacing's half of recognising a pit entry by the usual speed
 * (issue #2066): when not to judge, and what is read from a tick. The rule
 * itself is tested in track-data's `pit-entry-pace.test.ts`.
 */
import { CarLeftRight, Flags, SessionState, type TelemetryData, TrkLoc } from "@iracedeck/iracing-sdk";
import { createPitLaneLandmarkLearner, NO_PIT_ENTRY_SIGNS } from "@iracedeck/track-data";
import { describe, expect, it } from "vitest";

import { createPitApproachState } from "../state.js";
import {
  createPitEntryPaceMemory,
  isFirstRacingLapDone,
  mustNotJudge,
  type PitEntryPaceValues,
  readPitEntrySigns,
} from "./pit-entry-pace.js";

/** A clear road under green, as Niklas's recordings of 27 December 2026 read it. */
const CLEAR = {
  SessionState: SessionState.Racing,
  SessionFlags: 0x10000000,
  PlayerTrackSurface: TrkLoc.OnTrack,
  PlayerCarMyIncidentCount: 2,
  CarLeftRight: CarLeftRight.Off,
  CarDistAhead: 500_000,
  OnPitRoad: false,
  LapDistPct: 0.5,
  Speed: 50,
  SessionTime: 100,
} as unknown as TelemetryData;

const reads = (patch: Record<string, unknown>): TelemetryData => ({ ...CLEAR, ...patch }) as TelemetryData;

describe("mustNotJudge (#2066)", () => {
  it("lets him judge on a clear road, in the zone too", () => {
    expect(mustNotJudge(CLEAR, 2)).toBe(false);
    expect(mustNotJudge(reads({ PlayerTrackSurface: TrkLoc.AproachingPits }), 2)).toBe(false);
    expect(mustNotJudge(reads({ CarLeftRight: CarLeftRight.Clear, CarDistAhead: 30 }), 2)).toBe(false);
  });

  it.each<[string, Record<string, unknown>]>([
    ["a car on the left", { CarLeftRight: CarLeftRight.CarLeft }],
    ["a car on each side", { CarLeftRight: CarLeftRight.CarLeftRight }],
    ["a car 29 m ahead", { CarDistAhead: 29 }],
    ["a blue flag", { SessionFlags: Flags.Blue }],
    ["a yellow", { SessionFlags: Flags.Yellow }],
    ["a waving yellow", { SessionFlags: Flags.YellowWaving }],
    ["a caution", { SessionFlags: Flags.Caution }],
    ["a waving caution", { SessionFlags: Flags.CautionWaving }],
    ["the checkered flag", { SessionFlags: Flags.Checkered }],
    ["the parade laps", { SessionState: SessionState.ParadeLaps }],
    ["the finish", { SessionState: SessionState.Checkered }],
    ["the car off the track", { PlayerTrackSurface: TrkLoc.OffTrack }],
    ["a new incident", { PlayerCarMyIncidentCount: 3 }],
    ["no CarLeftRight", { CarLeftRight: undefined }],
    ["no CarDistAhead", { CarDistAhead: undefined }],
    ["no SessionFlags", { SessionFlags: undefined }],
    ["no SessionState", { SessionState: undefined }],
    ["no surface", { PlayerTrackSurface: undefined }],
    ["no incident count", { PlayerCarMyIncidentCount: undefined }],
  ])("keeps him from judging with %s", (_, patch) => {
    expect(mustNotJudge(reads(patch), 2)).toBe(true);
  });

  it("takes no incident for new on the first count it reads, or on one that went down", () => {
    expect(mustNotJudge(CLEAR, null)).toBe(false);
    expect(mustNotJudge(CLEAR, 8)).toBe(false);
  });
});

describe("isFirstRacingLapDone (#2066)", () => {
  it("is asked in a race alone, from the first completed lap on", () => {
    expect(isFirstRacingLapDone(reads({ LapCompleted: 0 }), false)).toBe(true);
    expect(isFirstRacingLapDone(reads({ LapCompleted: -1 }), true)).toBe(false);
    expect(isFirstRacingLapDone(reads({ LapCompleted: 0 }), true)).toBe(false);
    expect(isFirstRacingLapDone(reads({}), true)).toBe(false);
    expect(isFirstRacingLapDone(reads({ LapCompleted: 1 }), true)).toBe(true);
    // A session type not read yet may be a race.
    expect(isFirstRacingLapDone(reads({ LapCompleted: 0 }), null)).toBe(false);
    expect(isFirstRacingLapDone(reads({ LapCompleted: 1 }), null)).toBe(true);
    expect(isFirstRacingLapDone(reads({}), null)).toBe(true);
  });
});

describe("readPitEntrySigns (#2066)", () => {
  const session = (trackId: number, carId: number): Record<string, unknown> => ({
    WeekendInfo: { TrackID: trackId },
    DriverInfo: { DriverCarIdx: 0, Drivers: [{ CarIdx: 0, CarID: carId }] },
  });
  const values = (patch: Partial<PitEntryPaceValues> = {}): PitEntryPaceValues => ({
    approach: createPitApproachState(),
    learner: createPitLaneLandmarkLearner(),
    trackLengthM: 4000,
    zoneClipped: false,
    firstRacingLapDone: true,
    now: 0,
    ...patch,
  });

  it("starts over at another track or in another car, and keeps what it knows on nothing else", () => {
    const memory = createPitEntryPaceMemory();
    const { pace } = memory;

    readPitEntrySigns(memory, CLEAR, null, values());
    readPitEntrySigns(memory, CLEAR, session(1, 7), values());
    // A session change, and session info that has not loaded.
    readPitEntrySigns(memory, CLEAR, session(1, 7), values());
    readPitEntrySigns(memory, CLEAR, null, values());
    expect(memory.pace).toBe(pace);

    readPitEntrySigns(memory, CLEAR, session(1, 8), values());
    const inAnotherCar = memory.pace;
    expect(inAnotherCar).not.toBe(pace);

    readPitEntrySigns(memory, CLEAR, session(2, 8), values());
    expect(memory.pace).not.toBe(inAnotherCar);
  });

  it("knows the zone's edge without a learned pit entry", () => {
    const memory = createPitEntryPaceMemory();

    expect(readPitEntrySigns(memory, CLEAR, null, values())).toEqual({ atZoneEdge: true, slowing: false });
    expect(readPitEntrySigns(memory, CLEAR, null, values({ zoneClipped: true }))).toEqual(NO_PIT_ENTRY_SIGNS);
  });
});
