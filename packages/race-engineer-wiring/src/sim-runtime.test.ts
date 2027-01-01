import { createFakeStateSource } from "@iracedeck/sim-contract/testing";
import * as translator from "@iracedeck/sim-events-iracing";
import { describe, expect, expectTypeOf, it } from "vitest";

import { createIracingSimRuntime, type SimRuntime } from "./sim-runtime.js";

/** Every member the translator answers: all but the neutral state, which the caller hands in (#714). */
type Query = Exclude<keyof SimRuntime, "state">;

/**
 * Each declared query against the translator getter that implements it.
 * The interface is declared by hand (#1378), so this is what keeps a getter
 * whose signature moves from drifting away from the declaration unnoticed.
 */
const IMPLEMENTED_BY: { readonly [K in Query]: keyof typeof translator } = {
  getCarNumber: "getCarNumber",
  getCautionEpisode: "getCautionEpisode",
  getCautionGap: "getCautionGap",
  getCautionPhase: "getCautionPhase",
  getDriverFirstName: "getDriverFirstName",
  getDriverSetupName: "getDriverSetupName",
  getLatestTelemetry: "getLatestTelemetry",
  getLiveCarPosition: "getLiveCarPosition",
  getLiveGaps: "getLiveGaps",
  getNearestCarGapMeters: "getNearestCarGapMeters",
  getOvertakeTelemetryGate: "getOvertakeTelemetryGate",
  getPaceLineup: "getPaceLineup",
  getQualifyingInvalidationSnapshot: "getQualifyingInvalidationSnapshot",
  getRaceStartConditions: "getRaceStartConditions",
  getReadbackSnapshot: "getReadbackSnapshot",
  getRacingClassNeighbors: "getRacingClassNeighbors",
  getRoadCars: "getRoadCars",
  getRollingStartFormation: "getRollingStartFormation",
  getSectorComparison: "getSectorComparison",
  getSessionClass: "getSessionClass",
  getSessionStartConditions: "getSessionStartConditions",
  getTrackDirection: "getTrackDirection",
  isCarInPitLane: "isCarInPitLane",
  isDamageRepairNeeded: "isDamageRepairNeeded",
  isOvalTrack: "getPlayerOnOvalTrack",
  isPitActionsAllowed: "isPitActionsAllowed",
  isPlayerFinalLapStarted: "isPlayerFinalLapStarted",
  isPlayerInPitLane: "getPlayerInPitLane",
  isPlayerInPitStall: "getPlayerInPitStall",
  isPlayerSessionOver: "isPlayerSessionOver",
  isRaceFinished: "isRaceFinished",
  isStandingStart: "getStandingStart",
  isUnderFullCourseCaution: "isUnderFullCourseCaution",
  onTick: "onTranslatorTick",
};

describe("createIracingSimRuntime", () => {
  it("hands out the translator's own query functions, unwrapped, one per declared member", () => {
    const state = createFakeStateSource();
    const sim = createIracingSimRuntime(state);

    expect(sim.state).toBe(state);
    expect(Object.keys(sim).sort()).toEqual([...Object.keys(IMPLEMENTED_BY), "state"].sort());

    for (const [name, implementedBy] of Object.entries(IMPLEMENTED_BY)) {
      expect(sim[name as Query], name).toBe(translator[implementedBy]);
    }

    expect(Object.keys(sim)).toHaveLength(35);
  });

  it("pins each iRacing getter to the declared signature of the member it implements (type test)", () => {
    // `toEqualTypeOf` in both directions: a getter returning a narrower type
    // than the declaration, or the declaration drifting wider than the
    // getter, both fail `pnpm typecheck` here.
    expectTypeOf(translator.getCarNumber).toEqualTypeOf<SimRuntime["getCarNumber"]>();
    expectTypeOf(translator.getCautionEpisode).toEqualTypeOf<SimRuntime["getCautionEpisode"]>();
    expectTypeOf(translator.getCautionGap).toEqualTypeOf<SimRuntime["getCautionGap"]>();
    expectTypeOf(translator.getCautionPhase).toEqualTypeOf<SimRuntime["getCautionPhase"]>();
    expectTypeOf(translator.getDriverFirstName).toEqualTypeOf<SimRuntime["getDriverFirstName"]>();
    expectTypeOf(translator.getDriverSetupName).toEqualTypeOf<SimRuntime["getDriverSetupName"]>();
    expectTypeOf(translator.getLatestTelemetry).toEqualTypeOf<SimRuntime["getLatestTelemetry"]>();
    expectTypeOf(translator.getLiveCarPosition).toEqualTypeOf<SimRuntime["getLiveCarPosition"]>();
    expectTypeOf(translator.getLiveGaps).toEqualTypeOf<SimRuntime["getLiveGaps"]>();
    expectTypeOf(translator.getNearestCarGapMeters).toEqualTypeOf<SimRuntime["getNearestCarGapMeters"]>();
    expectTypeOf(translator.getOvertakeTelemetryGate).toEqualTypeOf<SimRuntime["getOvertakeTelemetryGate"]>();
    expectTypeOf(translator.getPaceLineup).toEqualTypeOf<SimRuntime["getPaceLineup"]>();
    expectTypeOf(translator.getQualifyingInvalidationSnapshot).toEqualTypeOf<
      SimRuntime["getQualifyingInvalidationSnapshot"]
    >();
    expectTypeOf(translator.getRaceStartConditions).toEqualTypeOf<SimRuntime["getRaceStartConditions"]>();
    expectTypeOf(translator.getReadbackSnapshot).toEqualTypeOf<SimRuntime["getReadbackSnapshot"]>();
    expectTypeOf(translator.getRacingClassNeighbors).toEqualTypeOf<SimRuntime["getRacingClassNeighbors"]>();
    expectTypeOf(translator.getRoadCars).toEqualTypeOf<SimRuntime["getRoadCars"]>();
    expectTypeOf(translator.getRollingStartFormation).toEqualTypeOf<SimRuntime["getRollingStartFormation"]>();
    expectTypeOf(translator.getSectorComparison).toEqualTypeOf<SimRuntime["getSectorComparison"]>();
    expectTypeOf(translator.getSessionStartConditions).toEqualTypeOf<SimRuntime["getSessionStartConditions"]>();
    expectTypeOf(translator.getSessionClass).toEqualTypeOf<SimRuntime["getSessionClass"]>();
    expectTypeOf(translator.getTrackDirection).toEqualTypeOf<SimRuntime["getTrackDirection"]>();
    expectTypeOf(translator.isCarInPitLane).toEqualTypeOf<SimRuntime["isCarInPitLane"]>();
    expectTypeOf(translator.isDamageRepairNeeded).toEqualTypeOf<SimRuntime["isDamageRepairNeeded"]>();
    expectTypeOf(translator.getPlayerOnOvalTrack).toEqualTypeOf<SimRuntime["isOvalTrack"]>();
    expectTypeOf(translator.isPitActionsAllowed).toEqualTypeOf<SimRuntime["isPitActionsAllowed"]>();
    expectTypeOf(translator.isPlayerFinalLapStarted).toEqualTypeOf<SimRuntime["isPlayerFinalLapStarted"]>();
    expectTypeOf(translator.getPlayerInPitLane).toEqualTypeOf<SimRuntime["isPlayerInPitLane"]>();
    expectTypeOf(translator.getPlayerInPitStall).toEqualTypeOf<SimRuntime["isPlayerInPitStall"]>();
    expectTypeOf(translator.onTranslatorTick).toEqualTypeOf<SimRuntime["onTick"]>();
    expectTypeOf(translator.isPlayerSessionOver).toEqualTypeOf<SimRuntime["isPlayerSessionOver"]>();
    expectTypeOf(translator.isRaceFinished).toEqualTypeOf<SimRuntime["isRaceFinished"]>();
    expectTypeOf(translator.getStandingStart).toEqualTypeOf<SimRuntime["isStandingStart"]>();
    expectTypeOf(translator.isUnderFullCourseCaution).toEqualTypeOf<SimRuntime["isUnderFullCourseCaution"]>();
  });

  it("answers the no-translator values for the reads added in #934, #1172, #1378, #1702, #1926, #1995 and #2114 before the translator is initialised", () => {
    translator._resetSimEventsIracing();
    const sim = createIracingSimRuntime(createFakeStateSource());

    expect(sim.getLatestTelemetry()).toBeNull();
    expect(sim.getSessionClass()).toBeNull();
    expect(sim.isStandingStart()).toBe(false);
    expect(sim.isDamageRepairNeeded()).toBeNull();
    expect(sim.isPlayerFinalLapStarted()).toBeNull();
    expect(sim.isPlayerInPitLane()).toBeNull();
    expect(sim.isPlayerInPitStall()).toBeNull();
    expect(sim.isCarInPitLane(3)).toBeNull();
    expect(sim.isPlayerSessionOver()).toBe(false);
    expect(sim.getCarNumber(3)).toBeNull();
    expect(sim.getDriverFirstName(3)).toBeNull();
    expect(sim.isOvalTrack()).toBeNull();
  });
});
