import { TrkLoc } from "@iracedeck/iracing-sdk";
import { describe, expect, it } from "vitest";

import { isOnCircuitOrApproach, isPitLaneSurface, isRacingSurface, playerInPitLane } from "./track-surface.js";

describe("isRacingSurface", () => {
  it("is true on the racing surface and beside it", () => {
    expect(isRacingSurface(TrkLoc.OnTrack)).toBe(true);
    expect(isRacingSurface(TrkLoc.OffTrack)).toBe(true);
  });

  it("is false in the pits and out of the world", () => {
    expect(isRacingSurface(TrkLoc.InPitStall)).toBe(false);
    expect(isRacingSurface(TrkLoc.AproachingPits)).toBe(false);
    expect(isRacingSurface(TrkLoc.NotInWorld)).toBe(false);
  });

  it("is false for a surface that could not be read", () => {
    expect(isRacingSurface(undefined)).toBe(false);
    expect(isRacingSurface(null)).toBe(false);
    expect(isRacingSurface("3")).toBe(false);
  });
});

describe("isOnCircuitOrApproach (#1978)", () => {
  it("takes the approach zone only with the flag saying the car is not on pit road", () => {
    expect(isOnCircuitOrApproach(TrkLoc.AproachingPits, false)).toBe(true);
    expect(isOnCircuitOrApproach(TrkLoc.AproachingPits, true)).toBe(false);
    expect(isOnCircuitOrApproach(TrkLoc.AproachingPits, undefined)).toBe(false);
  });

  it("goes by the surface everywhere else", () => {
    expect(isOnCircuitOrApproach(TrkLoc.OnTrack, true)).toBe(true);
    expect(isOnCircuitOrApproach(TrkLoc.OffTrack, undefined)).toBe(true);
    expect(isOnCircuitOrApproach(TrkLoc.InPitStall, false)).toBe(false);
    expect(isOnCircuitOrApproach(TrkLoc.NotInWorld, false)).toBe(false);
  });
});

describe("isPitLaneSurface (#1926)", () => {
  it("is true in the stall and on the pit lane", () => {
    expect(isPitLaneSurface(TrkLoc.InPitStall)).toBe(true);
    expect(isPitLaneSurface(TrkLoc.AproachingPits)).toBe(true);
  });

  it("is false on the circuit and out of the world", () => {
    expect(isPitLaneSurface(TrkLoc.OnTrack)).toBe(false);
    expect(isPitLaneSurface(TrkLoc.OffTrack)).toBe(false);
    expect(isPitLaneSurface(TrkLoc.NotInWorld)).toBe(false);
  });

  it("is false for a surface that could not be read", () => {
    expect(isPitLaneSurface(undefined)).toBe(false);
    expect(isPitLaneSurface(null)).toBe(false);
    expect(isPitLaneSurface(String(TrkLoc.InPitStall))).toBe(false);
  });

  it("agrees with isRacingSurface: no value is both", () => {
    for (const surface of Object.values(TrkLoc).filter((v) => typeof v === "number")) {
      expect(isPitLaneSurface(surface) && isRacingSurface(surface)).toBe(false);
    }
  });
});

describe("playerInPitLane (#1926)", () => {
  it("is true on OnPitRoad alone", () => {
    expect(playerInPitLane({ OnPitRoad: true }, false)).toBe(true);
    expect(playerInPitLane({ OnPitRoad: true, PlayerTrackSurface: TrkLoc.OnTrack }, false)).toBe(true);
  });

  it("is true on a pit-lane surface alone, the approach lane before the speed line included", () => {
    expect(playerInPitLane({ OnPitRoad: false, PlayerTrackSurface: TrkLoc.AproachingPits }, false)).toBe(true);
    expect(playerInPitLane({ PlayerTrackSurface: TrkLoc.InPitStall }, false)).toBe(true);
  });

  it("is false on the circuit and out of the world", () => {
    expect(playerInPitLane({ OnPitRoad: false, PlayerTrackSurface: TrkLoc.OnTrack }, false)).toBe(false);
    expect(playerInPitLane({ OnPitRoad: false, PlayerTrackSurface: TrkLoc.OffTrack }, false)).toBe(false);
    expect(playerInPitLane({ OnPitRoad: false, PlayerTrackSurface: TrkLoc.NotInWorld }, false)).toBe(false);
  });

  it("reads the approach zone as the circuit until the entry is confirmed (#1728), and never doubts the flag", () => {
    expect(playerInPitLane({ OnPitRoad: false, PlayerTrackSurface: TrkLoc.AproachingPits }, true)).toBe(false);
    expect(playerInPitLane({ OnPitRoad: true, PlayerTrackSurface: TrkLoc.AproachingPits }, true)).toBe(true);
  });

  it("is false with the fields missing", () => {
    expect(playerInPitLane({}, false)).toBe(false);
  });
});
