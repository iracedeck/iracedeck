/**
 * The harness's Race Engineer overrides (#1349 slice 2, #1572): exactly the four
 * snapshot stubs, each answering what its harness store holds, the road
 * neighbours nobody can say (#1199), and the car ahead a shortcut sets (#2239).
 */
import type { QualifyingInvalidationSnapshot } from "@iracedeck/audio-scenarios/pit-crew";
import { type RaceStartSnapshot, type SessionStartSnapshot, TrackWetness } from "@iracedeck/event-bus";
import { afterEach, describe, expect, it } from "vitest";

import { setCarAheadReading } from "./car-ahead-reading.js";
import { setHarnessQualifyingInvalidationSnapshot } from "./qualifying-invalidation-snapshot.js";
import { harnessRaceEngineerOverrides } from "./race-engineer-overrides.js";
import { setHarnessRaceStartSnapshot } from "./race-start-snapshot.js";
import { composeSectorComparison, setHarnessSectorComparison } from "./sector-comparison-snapshot.js";
import { setHarnessSessionStartSnapshot } from "./session-start-snapshot.js";

const SESSION_START: SessionStartSnapshot = {
  driverName: "niklas",
  sessionType: "race",
  pitSpeedLimit: 80,
  speedUnit: "kmh",
  trackTemp: 28,
  airTemp: 20,
  tempUnit: "celsius",
  wetness: TrackWetness.Dry,
};

const RACE_START: RaceStartSnapshot = {
  driverName: "niklas",
  trackTemp: 28,
  airTemp: 20,
  tempUnit: "celsius",
  wetness: TrackWetness.Dry,
  playerCarPosition: 4,
};

const QUALIFYING_INVALIDATION: QualifyingInvalidationSnapshot = {
  sessionType: "qualifying",
  sessionNum: 1,
  lapsRemaining: 2,
  lapLimited: true,
  lapCompleted: 1,
  lapStartedFromPits: false,
  lapCounted: true,
};

describe("harnessRaceEngineerOverrides", () => {
  afterEach(() => {
    setHarnessSessionStartSnapshot(null);
    setHarnessRaceStartSnapshot(null);
    setHarnessQualifyingInvalidationSnapshot(null);
    setHarnessSectorComparison(null);
    setCarAheadReading(null);
  });

  it("replaces exactly the four snapshot getters, the neighbours and the live gaps", () => {
    expect(Object.keys(harnessRaceEngineerOverrides()).sort()).toEqual([
      "getLiveGaps",
      "getQualifyingInvalidationSnapshot",
      "getRaceStartSnapshot",
      "getRacingClassNeighbors",
      "getRoadNeighbors",
      "getSectorComparison",
      "getSessionStartSnapshot",
    ]);
  });

  it("answers the session-start snapshot the harness store holds", () => {
    const overrides = harnessRaceEngineerOverrides();

    expect(overrides.getSessionStartSnapshot?.()).toBeNull();
    setHarnessSessionStartSnapshot(SESSION_START);
    expect(overrides.getSessionStartSnapshot?.()).toBe(SESSION_START);
  });

  it("answers the race-start snapshot the harness store holds", () => {
    const overrides = harnessRaceEngineerOverrides();

    expect(overrides.getRaceStartSnapshot?.()).toBeNull();
    setHarnessRaceStartSnapshot(RACE_START);
    expect(overrides.getRaceStartSnapshot?.()).toBe(RACE_START);
  });

  it("answers the qualifying-invalidation snapshot the harness store holds", () => {
    const overrides = harnessRaceEngineerOverrides();

    expect(overrides.getQualifyingInvalidationSnapshot?.()).toBeNull();
    setHarnessQualifyingInvalidationSnapshot(QUALIFYING_INVALIDATION);
    expect(overrides.getQualifyingInvalidationSnapshot?.()).toBe(QUALIFYING_INVALIDATION);
  });

  it("answers the class neighbors and the gaps from one reading, and nobody without one (issue #2239)", () => {
    const overrides = harnessRaceEngineerOverrides();

    expect(overrides.getRacingClassNeighbors?.()).toBeUndefined();
    expect(overrides.getLiveGaps?.()).toBeNull();

    setCarAheadReading({ carIdx: 1, gapSeconds: 1.6 });

    expect(overrides.getRacingClassNeighbors?.()?.ahead?.carIdx).toBe(1);
    expect(overrides.getLiveGaps?.()?.ahead).toMatchObject({ carIdx: 1, gapSeconds: 1.6, lapDelta: 0 });
  });

  it("answers the sector comparison the harness store holds", () => {
    const overrides = harnessRaceEngineerOverrides();
    const comparison = composeSectorComparison({ lap: 10, sectorCount: 3, player: { carIdx: 5, carNumber: "5" } });

    expect(overrides.getSectorComparison?.()).toBeNull();
    setHarnessSectorComparison(comparison);
    expect(overrides.getSectorComparison?.()).toBe(comparison);
  });
});
