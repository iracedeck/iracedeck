import { SessionState, type TelemetryData, TrkLoc } from "@iracedeck/iracing-sdk";
import { describe, expect, it } from "vitest";

import { readRaceMoment } from "./race-moment.js";

const RACE = { isRaceSession: true, underCaution: false, tookChequered: false, startOrRestartLap: false };
const PRACTICE = { ...RACE, isRaceSession: false };

/** The player on the racing surface in a running session. */
const tick = (overrides: Partial<TelemetryData> = {}): TelemetryData =>
  ({
    SessionState: SessionState.Racing,
    PlayerTrackSurface: TrkLoc.OnTrack,
    OnPitRoad: false,
    ...overrides,
  }) as TelemetryData;

describe("readRaceMoment (#2108)", () => {
  it("reads a race under green", () => {
    expect(readRaceMoment(tick(), RACE)).toEqual({
      greenRunning: true,
      slowRunning: false,
      startOrRestartLap: false,
      finished: false,
      playerOnRacingSurface: true,
      playerOnPitRoad: false,
    });
  });

  it("is slow running before a race's green, and in practice only under a caution", () => {
    const parade = tick({ SessionState: SessionState.ParadeLaps });

    expect(readRaceMoment(parade, RACE)).toMatchObject({ greenRunning: false, slowRunning: true });
    expect(readRaceMoment(parade, PRACTICE)).toMatchObject({ greenRunning: false, slowRunning: false });
    expect(readRaceMoment(tick(), { ...PRACTICE, underCaution: true })).toMatchObject({ slowRunning: true });
  });

  it("is slow running, not green, under a full-course caution", () => {
    expect(readRaceMoment(tick(), { ...RACE, underCaution: true })).toMatchObject({
      greenRunning: false,
      slowRunning: true,
    });
  });

  it("is not green running outside a race", () => {
    expect(readRaceMoment(tick(), PRACTICE)).toMatchObject({ greenRunning: false, slowRunning: false });
  });

  it("finishes a race at the player's own flag or the cool-down, not at the leader's", () => {
    const leaderFinished = tick({ SessionState: SessionState.Checkered });

    expect(readRaceMoment(leaderFinished, RACE).finished).toBe(false);
    expect(readRaceMoment(leaderFinished, { ...RACE, tookChequered: true }).finished).toBe(true);
    expect(readRaceMoment(tick({ SessionState: SessionState.CoolDown }), RACE).finished).toBe(true);
    expect(readRaceMoment(leaderFinished, PRACTICE).finished).toBe(true);
  });

  it("keeps the racing surface and pit road apart", () => {
    expect(readRaceMoment(tick({ PlayerTrackSurface: TrkLoc.OffTrack }), RACE)).toMatchObject({
      playerOnRacingSurface: false,
      playerOnPitRoad: false,
    });
    expect(readRaceMoment(tick({ PlayerTrackSurface: TrkLoc.InPitStall, OnPitRoad: true }), RACE)).toMatchObject({
      playerOnRacingSurface: false,
      playerOnPitRoad: true,
    });
  });

  it("does not know the surface when the sim does not send it", () => {
    expect(readRaceMoment(tick({ PlayerTrackSurface: undefined }), RACE).playerOnRacingSurface).toBeNull();
  });

  it("passes on an unknown start lap as unknown", () => {
    expect(readRaceMoment(tick(), { ...RACE, startOrRestartLap: null }).startOrRestartLap).toBeNull();
  });
});
