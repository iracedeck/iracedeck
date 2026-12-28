import { describe, expect, it } from "vitest";

import {
  createLeaderCatchState,
  forwardDistanceMeters,
  hasDrivenOff,
  LEADER_CATCH_DISTANCE_M,
  type LeaderCatchPositions,
  type LeaderCatchState,
  type LeaderCatchWindowInput,
  readLeaderCatch,
  stepLeaderCatchWindow,
} from "./leader-catch.js";

const LAP = 2381.5;
const PACE_CAR = 0.4;

const WAVING: LeaderCatchWindowInput = { isCautionOut: true, isBeforePickup: true, paceCarMove: null };
const DEPLOYED: LeaderCatchWindowInput = { ...WAVING, paceCarMove: "deployed" };
const PICKED_UP: LeaderCatchWindowInput = { ...WAVING, isBeforePickup: false };
const NO_CAUTION: LeaderCatchWindowInput = { isCautionOut: false, isBeforePickup: false, paceCarMove: null };

/** The place `meters` short of the pace car. */
const behindPaceCar = (meters: number): number => (PACE_CAR - meters / LAP + 1) % 1;

function positions(leaderGap: number, extra: Partial<LeaderCatchPositions> = {}): LeaderCatchPositions {
  return {
    paceCar: PACE_CAR,
    leader: behindPaceCar(leaderGap),
    player: behindPaceCar(800),
    isPlayerLeader: false,
    trackLengthMeters: LAP,
    ...extra,
  };
}

function armed(): LeaderCatchState {
  const state = createLeaderCatchState();

  expect(stepLeaderCatchWindow(state, DEPLOYED)).toBe(true);

  return state;
}

describe("the distance", () => {
  it("is well above the 19.84 m a caught leader settles at", () => {
    expect(LEADER_CATCH_DISTANCE_M).toBeGreaterThanOrEqual(2 * 19.84);
  });

  it("is measured forward round the lap, across the line and from just behind", () => {
    expect(forwardDistanceMeters(0.1, 0.13, 1000)).toBeCloseTo(30);
    expect(forwardDistanceMeters(0.99, 0.01, 1000)).toBeCloseTo(20);
    expect(forwardDistanceMeters(0.13, 0.1, 1000)).toBeCloseTo(970);
    expect(forwardDistanceMeters(0.4, 0.4, 1000)).toBe(0);
  });
});

describe("when the leader is measured", () => {
  it("starts when the pace car comes out before the pickup", () => {
    const state = createLeaderCatchState();

    expect(stepLeaderCatchWindow(state, WAVING)).toBe(false);
    expect(stepLeaderCatchWindow(state, DEPLOYED)).toBe(true);
    expect(stepLeaderCatchWindow(state, WAVING)).toBe(true);
  });

  it("does not start for a pace car that comes out with no caution, or after the pickup", () => {
    const state = createLeaderCatchState();

    expect(stepLeaderCatchWindow(state, { ...NO_CAUTION, paceCarMove: "deployed" })).toBe(false);
    expect(stepLeaderCatchWindow(state, WAVING)).toBe(false);
    expect(stepLeaderCatchWindow(state, { ...PICKED_UP, paceCarMove: "deployed" })).toBe(false);
  });

  it.each([
    ["the pace car leaves", { ...WAVING, paceCarMove: "off" }],
    ["the field is picked up", PICKED_UP],
    ["the caution ends", NO_CAUTION],
  ] as const)("stops when %s", (_, input) => {
    const state = armed();

    expect(stepLeaderCatchWindow(state, input)).toBe(false);
    expect(readLeaderCatch(state, positions(20))).toBeNull();
    expect(stepLeaderCatchWindow(state, WAVING)).toBe(false);
  });
});

describe("the catch", () => {
  it("comes once, at the first reading within the distance", () => {
    const state = armed();

    expect(readLeaderCatch(state, positions(1000))).toBeNull();
    expect(readLeaderCatch(state, positions(LEADER_CATCH_DISTANCE_M + 1))).toBeNull();
    expect(readLeaderCatch(state, positions(LEADER_CATCH_DISTANCE_M - 1))).toEqual({ isPlayerAtFront: false });
    expect(stepLeaderCatchWindow(state, WAVING)).toBe(false);
    expect(readLeaderCatch(state, positions(20))).toBeNull();
  });

  it("comes on the reading the pace car comes out, right in front of the leader", () => {
    expect(readLeaderCatch(armed(), positions(60))).not.toBeNull();
  });

  it("comes with five readings a second too, a car covering 14 m between them", () => {
    const state = armed();
    const caught: number[] = [];

    for (let gap = 600; gap > 20; gap -= 14) if (readLeaderCatch(state, positions(gap))) caught.push(gap);

    expect(caught).toHaveLength(1);
    expect(caught[0]).toBeGreaterThan(LEADER_CATCH_DISTANCE_M - 14);
  });

  it("is never read from a leader just past the pace car, who has a lap to go", () => {
    expect(readLeaderCatch(armed(), positions(-30))).toBeNull();
  });

  it("is not done a second time by a second pace car run in one caution, and is again in the next caution", () => {
    const state = armed();

    readLeaderCatch(state, positions(100));
    stepLeaderCatchWindow(state, { ...WAVING, paceCarMove: "off" });
    expect(stepLeaderCatchWindow(state, DEPLOYED)).toBe(false);

    stepLeaderCatchWindow(state, PICKED_UP);
    stepLeaderCatchWindow(state, NO_CAUTION);
    expect(stepLeaderCatchWindow(state, DEPLOYED)).toBe(true);
    expect(readLeaderCatch(state, positions(100))).not.toBeNull();
  });

  it.each([
    ["the pace car", { paceCar: null }],
    ["the leader", { leader: null }],
    ["the track length", { trackLengthMeters: null }],
    ["a usable track length", { trackLengthMeters: 0 }],
  ])("waits through a reading without %s", (_, missing) => {
    const state = armed();

    expect(readLeaderCatch(state, positions(100, missing))).toBeNull();
    expect(readLeaderCatch(state, positions(100))).not.toBeNull();
  });
});

describe("whether the player is at the front", () => {
  it.each([
    ["the leader", { isPlayerLeader: true, player: behindPaceCar(100) }, true],
    ["between the leader and the pace car", { player: behindPaceCar(50) }, true],
    ["level with the leader", { player: behindPaceCar(100) }, false],
    ["behind the leader", { player: behindPaceCar(130) }, false],
    ["just past the pace car", { player: behindPaceCar(-10) }, false],
    ["nowhere that can be read", { player: null }, false],
  ])("a player who is %s", (_, player, isPlayerAtFront) => {
    expect(readLeaderCatch(armed(), positions(100, player))).toEqual({ isPlayerAtFront });
  });
});

describe("whether a parked car has driven off", () => {
  it.each([
    ["one that wavers in place", 0.4, 0.4004, false],
    ["one that wavers across the line", 0.9998, 0.0002, false],
    ["one that is further round the lap", 0.4, 0.402, true],
    ["one that drove off across the line", 0.999, 0.002, true],
    ["one that had no place", null, 0.4, false],
    ["one that has no place now", 0.4, null, false],
  ])("%s", (_, was, is, expected) => {
    expect(hasDrivenOff(was, is)).toBe(expected);
  });
});
