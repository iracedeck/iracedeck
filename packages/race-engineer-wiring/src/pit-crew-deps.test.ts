import type { SectorComparisonInput, SpotterTrackDirection } from "@iracedeck/audio-scenarios/pit-crew";
import { silentLogger } from "@iracedeck/logger";
import { _resetGlobalSettings, evaluateSetupWarning, updateGlobalSettings } from "@iracedeck/settings";
import type { RaceState, SimState } from "@iracedeck/sim-contract";
import { TrackDirection } from "@iracedeck/sim-events-iracing";
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest";

import type { RaceEngineerCaches } from "./caches.js";
import { buildPitCrewDeps } from "./pit-crew-deps.js";
import type { SimRuntime } from "./sim-runtime.js";
import type { RaceEngineerWiringDeps } from "./wire-race-engineer.js";

// The settings the gates read, swapped per test. The gates call settings'
// getGlobalSettings() at call time, so a change applies to an already-built gate.
const stored = vi.hoisted((): { current: Record<string, unknown> } => ({ current: {} }));

// Only the two reads are replaced; resolveActiveDriverName stays real (it reads
// the settings package's own cache, whose schema default names no driver).
vi.mock("@iracedeck/settings", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getGlobalSettings: vi.fn(() => stored.current),
  evaluateSetupWarning: vi.fn(() => false),
}));

/** A sim whose every getter is a spy returning `null`; a test overrides the one it reads. */
function fakeSim(overrides: Partial<Record<keyof SimRuntime, unknown>> = {}): SimRuntime {
  return new Proxy({} as SimRuntime, {
    get: (_t, name: string) => (name in overrides ? overrides[name as keyof SimRuntime] : vi.fn(() => null)),
  });
}

type BuildDeps = Omit<RaceEngineerWiringDeps, "overrides">;

function fakeDeps(extra: Partial<BuildDeps> = {}): BuildDeps {
  return { logger: silentLogger, sim: fakeSim(), voice: { driverNames: ["adam"] }, trafficRejoin: false, ...extra };
}

const noCaches: RaceEngineerCaches = {
  lapCompleted: () => null,
  cornerName: () => null,
  raceFinished: () => null,
  lastIncidentAt: () => null,
};

describe("buildPitCrewDeps", () => {
  beforeEach(() => {
    stored.current = {};
    // restoreAllMocks below only undoes spies; the two settings vi.fn mocks
    // keep their call history unless it is cleared here.
    vi.clearAllMocks();
  });
  afterEach(() => vi.restoreAllMocks());

  it("builds all 49 dependencies, so none falls back to DEFAULT_DEPS", () => {
    const built = buildPitCrewDeps(fakeDeps(), noCaches);

    expect(Object.keys(built)).toHaveLength(49);

    for (const [key, value] of Object.entries(built)) expect(value, key).toBeDefined();
  });

  it.each([true, false])("hands the catalog the trafficRejoin development flag as given: %s (#1113)", (flag) => {
    expect(buildPitCrewDeps(fakeDeps({ trafficRejoin: flag }), noCaches).getTrafficRejoinAvailable()).toBe(flag);
  });

  describe("the driver's live place, from the neutral state (#2142)", () => {
    // The grid slot is there too, and is never the answer: a callout compares
    // the place with another car's live one.
    const race = (values: Partial<RaceState>) =>
      ({ standingOverall: 30, standingClass: 20, isMultiClass: false, ...values }) as RaceState;
    const placeIn = (current: () => Partial<SimState> | null) =>
      buildPitCrewDeps(fakeDeps({ sim: fakeSim({ state: { current } }) }), noCaches).getLivePosition;

    it("answers the live place in both projections, read live", () => {
      let state = race({ positionOverall: 7, positionClass: 2, isMultiClass: true });
      const getLivePosition = placeIn(() => ({ race: state }));

      expect(getLivePosition()).toEqual({ position: 7, classPosition: 2, isMultiClass: true });

      state = race({ positionOverall: 6, positionClass: 6 });
      expect(getLivePosition()).toEqual({ position: 6, classPosition: 6, isMultiClass: false });
    });

    it("answers nothing for a car the order doesn't rank, and with no sim", () => {
      expect(placeIn(() => ({ race: race({ positionOverall: null, positionClass: null }) }))()).toBeNull();
      expect(placeIn(() => null)()).toBeNull();
    });

    it("says an unknown class place as the catalog does, and takes unknown classes as one class", () => {
      const state = { race: race({ positionOverall: 7, positionClass: null, isMultiClass: null }) };

      expect(placeIn(() => state)()).toEqual({ position: 7, classPosition: 0, isMultiClass: false });
    });
  });

  it("hands the callouts the translator's rolling-start formation, read live (#1167)", () => {
    let formation: { id: number; firstFollowCarIdx: number | null } | null = null;
    const built = buildPitCrewDeps(fakeDeps({ sim: fakeSim({ getRollingStartFormation: () => formation }) }), noCaches);

    expect(built.getRollingStartFormation()).toBeNull();

    formation = { id: 7, firstFollowCarIdx: 9 };
    expect(built.getRollingStartFormation()).toEqual({ id: 7, firstFollowCarIdx: 9 });
  });

  it("hands the callouts the translator's sector comparison, read live (#1572)", () => {
    const lap = { lap: 9, sectorTimes: [30.1, 40.2, 25.3], clean: true };
    const car = (carIdx: number, gapSeconds: number | null) => ({
      carIdx,
      carNumber: String(carIdx),
      gapSeconds,
      lapsCompleted: 9,
      recentLaps: [lap],
    });
    let snapshot: SectorComparisonInput | null = null;
    const built = buildPitCrewDeps(fakeDeps({ sim: fakeSim({ getSectorComparison: () => snapshot }) }), noCaches);

    expect(built.getSectorComparison()).toBeNull();

    snapshot = {
      sectorCount: 3,
      classPosition: 4,
      player: car(5, null),
      leader: car(1, 4.2),
      ahead: car(3, 1.1),
      behind: null,
    };
    expect(built.getSectorComparison()).toEqual(snapshot);
  });

  it("hands the callouts the translator's caution gap, read live (#1168)", () => {
    let gap: { warranted: boolean } | null = null;
    const built = buildPitCrewDeps(fakeDeps({ sim: fakeSim({ getCautionGap: () => gap }) }), noCaches);

    expect(built.getCautionGap()).toBeNull();

    gap = { warranted: true };
    expect(built.getCautionGap()).toEqual({ warranted: true });

    gap = { warranted: false };
    expect(built.getCautionGap()?.warranted).toBe(false);
  });

  it("passes the settings package's callout lookup, live: an on key, an off key and an off-default key (#1350)", () => {
    // `isCalloutEnabled` reads the settings package's own cache, not the mocked
    // `getGlobalSettings` above, so the settings are changed through the real
    // update path and reset afterwards.
    const { isCalloutEnabled } = buildPitCrewDeps(fakeDeps(), noCaches);

    try {
      expect(isCalloutEnabled("calloutEnabledFlagGreen"), "an on-default key").toBe(true);
      expect(isCalloutEnabled("calloutEnabledFuelLapsLeft10"), "an off-default key").toBe(false);
      updateGlobalSettings({ calloutEnabledFlagGreen: false, calloutEnabledFuelLapsLeft10: true });
      expect(isCalloutEnabled("calloutEnabledFlagGreen"), "switched off").toBe(false);
      expect(isCalloutEnabled("calloutEnabledFuelLapsLeft10"), "switched on").toBe(true);
    } finally {
      _resetGlobalSettings();
    }
  });

  it("hands the briefing its interval and the gap alert threshold, read live and in range (#1117)", () => {
    const built = buildPitCrewDeps(fakeDeps(), noCaches);

    expect([built.getBriefingLaps(), built.getGapAlertThresholdSeconds()]).toEqual([3, 1]);
    stored.current = { raceEngineerBriefingLaps: 5, gapAlertThresholdSeconds: 2.5 };
    expect([built.getBriefingLaps(), built.getGapAlertThresholdSeconds()]).toEqual([5, 2.5]);
    stored.current = { raceEngineerBriefingLaps: 90, gapAlertThresholdSeconds: "junk" };
    expect([built.getBriefingLaps(), built.getGapAlertThresholdSeconds()]).toEqual([20, 1]);
  });

  it("calls drivers by name unless the number is chosen, read live (#2248)", () => {
    const built = buildPitCrewDeps(fakeDeps(), noCaches);

    expect(built.getCallDriversBy()).toBe("name");
    stored.current = { raceEngineerCallDriversBy: "number" };
    expect(built.getCallDriversBy()).toBe("number");
  });

  it("reads the master gates as opt-in: only an explicit true is on", () => {
    const built = buildPitCrewDeps(fakeDeps(), noCaches);

    expect(built.getRaceEngineerMasterEnabled()).toBe(false);
    expect(built.getRadarMasterEnabled()).toBe(false);
    stored.current = { pitCrewRaceEngineerEnabled: true, pitCrewRadarEnabled: true };
    expect(built.getRaceEngineerMasterEnabled()).toBe(true);
    expect(built.getRadarMasterEnabled()).toBe(true);
  });

  it("asks the settings package's setup-warning rule with the live settings and setup name (#625)", () => {
    vi.mocked(evaluateSetupWarning).mockReturnValueOnce(true);
    stored.current = { setupWarningEnabled: true };
    const sim = fakeSim({ getDriverSetupName: () => "race-dry.sto" });

    expect(buildPitCrewDeps(fakeDeps({ sim }), noCaches).getSetupWarningMismatch("qualifying")).toBe(true);
    expect(evaluateSetupWarning).toHaveBeenCalledExactlyOnceWith("qualifying", stored.current, "race-dry.sto");
  });

  it("makes the PitCrewScenarios logger a scope of its own", () => {
    const scoped = { ...silentLogger };
    const logger = { ...silentLogger, createScope: vi.fn(() => scoped) };

    expect(buildPitCrewDeps(fakeDeps({ logger }), noCaches).logger).toBe(scoped);
    expect(logger.createScope).toHaveBeenCalledWith("PitCrewScenarios");
  });

  it("briefs a session start with 'driver' when the voices carry no name clip (#1284)", () => {
    const sim = fakeSim({ getSessionStartConditions: () => ({ trackName: "spa" }) });
    const built = buildPitCrewDeps(fakeDeps({ sim, voice: { driverNames: [] } }), noCaches);

    expect(built.getSessionStartSnapshot()).toEqual({ trackName: "spa", driverName: "driver" });
  });

  it("reads the driver-name list live, so a rescan reaches an already-built resolver", () => {
    const voice = { driverNames: [] as string[] };
    const caches = { ...noCaches, raceFinished: () => ({ position: 2 }) };
    const built = buildPitCrewDeps(fakeDeps({ voice }), caches);

    expect(built.getRaceFinishedSnapshot(), "no name clips: no race-finished snapshot").toBeNull();
    voice.driverNames = ["adam"];
    expect(built.getRaceFinishedSnapshot()).toEqual({ position: 2, driverName: "adam" });
  });

  it("routes the four #1378 reads to their SimRuntime members, read live", () => {
    const sim = fakeSim({
      getLatestTelemetry: vi.fn(() => ({ SessionTick: 7 })),
      getSessionClass: vi.fn(() => ({ category: "qualifying" as const, soloQualifying: true, testing: false })),
      isStandingStart: vi.fn(() => true),
      isDamageRepairNeeded: vi.fn(() => false),
    });
    const built = buildPitCrewDeps(fakeDeps({ sim }), noCaches);

    expect(built.getLatestTelemetry()).toEqual({ SessionTick: 7 });
    expect(built.getSessionClass()).toEqual({ category: "qualifying", soloQualifying: true, testing: false });
    expect(built.getStandingStart()).toBe(true);
    expect(built.getDamageRepairNeeded()).toBe(false);

    vi.mocked(sim.isDamageRepairNeeded).mockReturnValue(null);
    expect(built.getDamageRepairNeeded(), "read on every call, not captured").toBeNull();
  });

  it("routes the player's final-lap read to its SimRuntime member, read live (#1702)", () => {
    const sim = fakeSim({ isPlayerFinalLapStarted: vi.fn((): boolean | null => false) });
    const built = buildPitCrewDeps(fakeDeps({ sim }), noCaches);

    expect(built.getPlayerFinalLapStarted()).toBe(false);

    vi.mocked(sim.isPlayerFinalLapStarted).mockReturnValue(true);
    expect(built.getPlayerFinalLapStarted(), "read on every call, not captured").toBe(true);

    vi.mocked(sim.isPlayerFinalLapStarted).mockReturnValue(null);
    expect(built.getPlayerFinalLapStarted()).toBeNull();
  });

  it("routes the player's pit-lane read to its SimRuntime member, read live (#1926)", () => {
    const sim = fakeSim({ isPlayerInPitLane: vi.fn((): boolean | null => false) });
    const built = buildPitCrewDeps(fakeDeps({ sim }), noCaches);

    expect(built.getPlayerInPitLane()).toBe(false);

    vi.mocked(sim.isPlayerInPitLane).mockReturnValue(true);
    expect(built.getPlayerInPitLane(), "read on every call, not captured").toBe(true);

    vi.mocked(sim.isPlayerInPitLane).mockReturnValue(null);
    expect(built.getPlayerInPitLane()).toBeNull();
  });

  it("routes whether the session is over for the player to its SimRuntime member, read live (#2114)", () => {
    const sim = fakeSim({ isPlayerSessionOver: vi.fn(() => false) });
    const built = buildPitCrewDeps(fakeDeps({ sim }), noCaches);

    expect(built.getPlayerSessionOver()).toBe(false);

    vi.mocked(sim.isPlayerSessionOver).mockReturnValue(true);
    expect(built.getPlayerSessionOver(), "read on every call, not captured").toBe(true);
  });

  it("routes the oval-track read to its SimRuntime member, read live (#934)", () => {
    const sim = fakeSim({ isOvalTrack: vi.fn((): boolean | null => false) });
    const built = buildPitCrewDeps(fakeDeps({ sim }), noCaches);

    expect(built.getOvalTrack()).toBe(false);

    vi.mocked(sim.isOvalTrack).mockReturnValue(true);
    expect(built.getOvalTrack(), "read on every call, not captured").toBe(true);

    vi.mocked(sim.isOvalTrack).mockReturnValue(null);
    expect(built.getOvalTrack()).toBeNull();
  });

  it("routes the player's pit-stall read to its SimRuntime member, read live (#1742)", () => {
    const sim = fakeSim({ isPlayerInPitStall: vi.fn((): boolean | null => false) });
    const built = buildPitCrewDeps(fakeDeps({ sim }), noCaches);

    expect(built.getPlayerInPitStall()).toBe(false);

    vi.mocked(sim.isPlayerInPitStall).mockReturnValue(true);
    expect(built.getPlayerInPitStall(), "read on every call, not captured").toBe(true);

    vi.mocked(sim.isPlayerInPitStall).mockReturnValue(null);
    expect(built.getPlayerInPitStall()).toBeNull();
  });

  it("routes another car's pit-lane read to its SimRuntime member, read live, for the car asked about (#1995)", () => {
    const sim = fakeSim({ isCarInPitLane: vi.fn((carIdx: number): boolean | null => carIdx === 7) });
    const built = buildPitCrewDeps(fakeDeps({ sim }), noCaches);

    expect(built.getCarInPitLane(7)).toBe(true);
    expect(built.getCarInPitLane(8)).toBe(false);

    vi.mocked(sim.isCarInPitLane).mockReturnValue(null);
    expect(built.getCarInPitLane(7), "read on every call, not captured").toBeNull();
  });

  it("routes a car's number to its SimRuntime member, read live, for the car asked about (#1172)", () => {
    const sim = fakeSim({ getCarNumber: vi.fn((carIdx: number): string | null => (carIdx === 3 ? "09" : null)) });
    const built = buildPitCrewDeps(fakeDeps({ sim }), noCaches);

    expect(built.getCarNumber(3)).toBe("09");
    expect(built.getCarNumber(5)).toBeNull();

    vi.mocked(sim.getCarNumber).mockReturnValue("105");
    expect(built.getCarNumber(5), "read on every call, not captured").toBe("105");
  });

  it("routes a driver's first name to its SimRuntime member, read live, for the car asked about (#2230)", () => {
    const sim = fakeSim({
      getDriverFirstName: vi.fn((carIdx: number): string | null => (carIdx === 3 ? "Chris" : null)),
    });
    const built = buildPitCrewDeps(fakeDeps({ sim }), noCaches);

    expect(built.getDriverFirstName(3)).toBe("Chris");
    expect(built.getDriverFirstName(5)).toBeNull();

    vi.mocked(sim.getDriverFirstName).mockReturnValue("Ben");
    expect(built.getDriverFirstName(5), "read on every call, not captured").toBe("Ben");
  });

  it("hands the catalog the no-translator values for the four reads when the sim answers them", () => {
    const sim = fakeSim({
      getLatestTelemetry: () => null,
      getSessionClass: () => null,
      isStandingStart: () => false,
      isDamageRepairNeeded: () => null,
    });
    const built = buildPitCrewDeps(fakeDeps({ sim }), noCaches);

    expect(built.getLatestTelemetry()).toBeNull();
    expect(built.getSessionClass()).toBeNull();
    expect(built.getStandingStart()).toBe(false);
    expect(built.getDamageRepairNeeded()).toBeNull();
  });

  it.each([
    [TrackDirection.Neutral, "neutral"],
    [TrackDirection.Left, "left"],
    [TrackDirection.Right, "right"],
  ] as const)("converts the sim's %s track direction to the catalog's %j", (direction, expected) => {
    const built = buildPitCrewDeps(fakeDeps({ sim: fakeSim({ getTrackDirection: () => direction }) }), noCaches);

    expect(built.getSpotterTrackDirection()).toBe(expected);
  });

  it("pins the translator's TrackDirection enum onto the catalog's union (type test)", () => {
    // The enum's member values ARE the union, member for member: a value
    // added to either side fails `pnpm typecheck` here.
    expectTypeOf<`${TrackDirection}`>().toEqualTypeOf<SpotterTrackDirection>();
  });

  it("composes the overtake gate from telemetry and the last incident", () => {
    vi.spyOn(Date, "now").mockReturnValue(5_000);
    const sim = fakeSim({ getOvertakeTelemetryGate: () => ({ speed: 50 }) });
    const caches = { ...noCaches, lastIncidentAt: () => 3_000 };

    expect(buildPitCrewDeps(fakeDeps({ sim }), caches).getOvertakeGate()).toEqual({
      speed: 50,
      msSinceIncident: 2_000,
    });
  });

  it("reads a car's live position in the projection it was classified in", () => {
    const sim = fakeSim({ getLiveCarPosition: () => ({ position: 7, classPosition: 2 }) });
    const built = buildPitCrewDeps(fakeDeps({ sim }), noCaches);

    expect(built.getLiveCarPosition({ carIdx: 4, position: 9, isMultiClass: true })).toBe(2);
    expect(built.getLiveCarPosition({ carIdx: 4, position: 9, isMultiClass: false })).toBe(7);
  });

  it("reads an unknown or unclassified car's live position as null, so the caller speaks the payload's", () => {
    const unknown = buildPitCrewDeps(fakeDeps({ sim: fakeSim({ getLiveCarPosition: () => null }) }), noCaches);
    const unclassified = buildPitCrewDeps(
      fakeDeps({ sim: fakeSim({ getLiveCarPosition: () => ({ position: 0, classPosition: 0 }) }) }),
      noCaches,
    );

    expect(unknown.getLiveCarPosition({ carIdx: 4, position: 9, isMultiClass: false })).toBeNull();
    expect(unclassified.getLiveCarPosition({ carIdx: 4, position: 9, isMultiClass: true })).toBeNull();
  });
});
