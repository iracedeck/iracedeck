/**
 * Pit entries on neutral input: the clock, the rate and what the caller leaves
 * out. Who counts and how a pit train is one call are also tested where a sim's
 * telemetry is read (`opponent-pit.test.ts` in `sim-events-iracing`).
 */
import { beforeEach, describe, expect, it } from "vitest";

import { createOpponentPitState, type OpponentPitState, resetOpponentPitForReplay } from "./opponent-pit-state.js";
import {
  OPPONENT_PIT_AGGREGATE_WINDOW_S,
  OPPONENT_PIT_CAR_COOLDOWN_S,
  type OpponentPitCall,
  type OpponentPitInput,
  type OpponentRoadPlace,
  stepOpponentPit,
} from "./opponent-pit.js";

/** Six cars in the order of their index; car 3, in P4, is the player. */
const POSITIONS = [1, 2, 3, 4, 5, 6];
const PLAYER = 3;

const TRACK_M = 5000;
/** 50 m/s. */
const LAPS_PER_SECOND = 0.01;
/** When the cars of {@link onTheRoad} are where they are. */
const NOW = 1000;

/** The field at racing speed: where the player is on the lap, and how many laps of road each car is ahead of it. */
function onTheRoad(
  playerAt: number,
  ahead: Record<number, number>,
  lapsUp: Record<number, number> = {},
): (carIdx: number) => OpponentRoadPlace | null {
  return (carIdx) => {
    const offset = carIdx === PLAYER ? 0 : ahead[carIdx];

    if (offset === undefined) return null;

    const progress = 10 + playerAt + offset + (lapsUp[carIdx] ?? 0);
    const trace = Array.from({ length: 401 }, (_, i) => ({
      progress: progress - (400 - i) * 0.25 * LAPS_PER_SECOND,
      time: NOW - (400 - i) * 0.25,
    }));

    return { lapReading: progress % 1, progress, trace };
  };
}

describe("stepOpponentPit", () => {
  let slice: OpponentPitState;

  beforeEach(() => {
    slice = createOpponentPitState();
  });

  const step = (
    sessionTime: number | null,
    confirmed: number[] = [],
    change: Partial<OpponentPitInput> = {},
  ): OpponentPitCall[] => {
    const positions = change.positions ?? POSITIONS;
    const place = POSITIONS.map((_, idx) => (confirmed.includes(idx) ? ("pitLane" as const) : ("circuit" as const)));

    return stepOpponentPit(slice, {
      sessionTime,
      places: { current: place, previous: POSITIONS.map(() => "circuit"), confirmed },
      playerCarIdx: PLAYER,
      excluded: new Set(),
      isOpen: true,
      justPassedS: 10,
      positions,
      standingOf: (idx) => ({ position: positions[idx] ?? 0, placesAhead: positions[PLAYER]! - (positions[idx] ?? 0) }),
      roadPlaceOf: () => null,
      trackLengthMeters: TRACK_M,
      ...change,
    });
  };
  const relations = (calls: OpponentPitCall[]): string[] => calls.map(({ relation }) => relation);

  it("says what each car is to the player", () => {
    const relationOf = (carIdx: number): string[] => {
      slice = createOpponentPitState();

      return relations(step(100, [carIdx]));
    };

    expect([0, 1, 2, 3, 4, 5].map(relationOf)).toEqual([["leader"], ["nearby"], ["ahead"], [], ["behind"], ["nearby"]]);
  });

  it("passes over a car out of the world, unplaced, a lap away or no competitor, and calls the leader on any lap", () => {
    expect(step(100, [2], { standingOf: () => null })).toEqual([]);
    expect(step(101, [2], { standingOf: () => ({ position: 0, placesAhead: null }) })).toEqual([]);
    expect(step(102, [2], { standingOf: () => ({ position: 3, placesAhead: null }) })).toEqual([]);
    expect(step(103, [2], { excluded: new Set([2]) })).toEqual([]);
    expect(relations(step(104, [0], { standingOf: () => ({ position: 1, placesAhead: null }) }))).toEqual(["leader"]);
  });

  it.each([5, 60])("makes one call of a pit train, whatever the rate (%d a second)", (perSecond) => {
    const entries = new Map([
      [100, 2],
      [104, 4],
      [108, 1],
      [110, 5],
      [116, 0],
    ]);
    const heard: [number, string][] = [];

    for (let i = 0; i <= 40 * perSecond; i++) {
      const t = 95 + i / perSecond;
      const carIdx = Number.isInteger(t) ? entries.get(t) : undefined;

      for (const { relation } of step(t, carIdx === undefined ? [] : [carIdx])) heard.push([t, relation]);
    }

    expect(heard).toEqual([
      [100, "ahead"],
      [104, "behind"],
      [108, "others"],
      [116, "leader"],
    ]);
    // Quiet for longer than the window: the next is called on its own again.
    expect(slice).toMatchObject({ aggregateAnnounced: false, recentEntries: [] });
  });

  it("holds every window while the clock stands still, and while the sim gives no time", () => {
    step(100, [2]);

    for (let i = 0; i < 1000; i++) {
      step(100);
      step(null);
    }

    expect(slice.recentEntries).toEqual([100]);
    expect(step(100, [2])).toEqual([]);
    expect(step(null, [2])).toEqual([]);
    expect(relations(step(100 + OPPONENT_PIT_CAR_COOLDOWN_S, [2]))).toEqual(["ahead"]);
  });

  it("keeps an entry from before the first time until there is one", () => {
    const inLane = POSITIONS.map((_, idx) => (idx === 2 ? ("pitLane" as const) : ("circuit" as const)));

    expect(step(null, [2])).toEqual([]);
    expect(slice).toMatchObject({ readAt: null, recentEntries: [], pendingEdges: [2] });
    expect(relations(step(4000, [], { places: { current: inLane, previous: inLane, confirmed: [] } }))).toEqual([
      "ahead",
    ]);
  });

  it("ends every window when the clock goes back", () => {
    step(100, [2]);
    step(101, [4]);
    step(102, [1]);
    expect(slice.aggregateAnnounced).toBe(true);

    // The cooldown and the train of the old clock would silence it for minutes.
    expect(relations(step(5, [2]))).toEqual(["ahead"]);
    expect(slice).toMatchObject({ readAt: 5, recentEntries: [5], aggregateAnnounced: false });
  });

  it("does not take a car passed on the old clock for one just passed", () => {
    const passed = [1, 2, 4, 3, 5, 6];

    step(100);
    expect(step(101, [2], { positions: passed })).toEqual([]);
    expect(relations(step(50, [2], { positions: passed }))).toEqual(["behind"]);
  });

  it("calls the car the player passed once that is long enough ago", () => {
    const passed = [1, 2, 4, 3, 5, 6];

    step(100);
    expect(step(109.9, [2], { positions: passed })).toEqual([]);
    expect(relations(step(110, [2], { positions: passed }))).toEqual(["behind"]);
  });

  it("waits as long as it is told to after a pass", () => {
    const passed = [1, 2, 4, 3, 5, 6];

    step(100);
    expect(step(115, [2], { positions: passed, justPassedS: 25 })).toEqual([]);
    expect(relations(step(125, [2], { positions: passed, justPassedS: 25 }))).toEqual(["behind"]);
  });

  it("keeps an entry its unit failed on through a clock that goes back: it is no window", () => {
    const places: OpponentPitInput["places"] = {
      current: POSITIONS.map((_, idx) => (idx === 2 ? "pitLane" : "circuit")),
      previous: POSITIONS.map((_, idx) => (idx === 2 ? "pitLane" : "circuit")),
      confirmed: [],
    };

    slice.pendingEdges = [2];
    slice.readAt = 100;

    expect(relations(step(5, [], { places }))).toEqual(["ahead"]);
    expect(slice.pendingEdges).toEqual([]);
  });

  it("goes on with the same train after a replay glance", () => {
    step(100, [2]);
    step(101, [4]);
    step(102, [1]);
    slice = resetOpponentPitForReplay(slice);

    expect(step(102 + OPPONENT_PIT_AGGREGATE_WINDOW_S, [5])).toEqual([]);
  });

  it("calls nothing while closed, and nothing of it once open", () => {
    expect(step(100, [2], { isOpen: false })).toEqual([]);
    expect(step(101, [2], { playerCarIdx: -1 })).toEqual([]);
    expect(step(102)).toEqual([]);
  });

  describe("a car in front on the road (#1994)", () => {
    const seconds = (s: number): number => s * LAPS_PER_SECOND;

    it.each([
      ["2.9 s ahead", 2.9, []],
      ["3.0 s ahead", 2.999, []],
      ["3.1 s ahead", 3.1, ["ahead"]],
      ["2 s behind", -2, ["ahead"]],
    ])("%s", (_name, gap, calls) => {
      expect(relations(step(NOW, [2], { roadPlaceOf: onTheRoad(0.4, { 2: seconds(gap) }) }))).toEqual(calls);
    });

    it("is seen across the start/finish line", () => {
      expect(step(NOW, [2], { roadPlaceOf: onTheRoad(0.995, { 2: seconds(2) }) })).toEqual([]);
    });

    it("is left out whatever its place, two places up or the leader a lap ahead", () => {
      const roadPlaceOf = onTheRoad(0.4, { 0: seconds(1), 1: seconds(2) }, { 0: 1 });

      expect(step(NOW, [0, 1], { roadPlaceOf })).toEqual([]);
    });

    it("is called when it is the leader half a lap away", () => {
      expect(relations(step(NOW, [0], { roadPlaceOf: onTheRoad(0.4, { 0: 0.5 }) }))).toEqual(["leader"]);
    });

    it("is called when the gap is not known", () => {
      const inFront = onTheRoad(0.4, { 2: seconds(2) });
      const untraced = (carIdx: number): OpponentRoadPlace | null => {
        const place = inFront(carIdx);

        return place && { ...place, trace: carIdx === PLAYER ? place.trace : undefined };
      };

      expect(relations(step(NOW, [2], { roadPlaceOf: untraced }))).toEqual(["ahead"]);
      slice = createOpponentPitState();
      expect(relations(step(NOW, [2], { roadPlaceOf: (idx) => (idx === PLAYER ? null : inFront(idx)) }))).toEqual([
        "ahead",
      ]);
    });

    it("is left out a few metres ahead, where a car braking hard has no gap", () => {
      const roadPlaceOf = (carIdx: number): OpponentRoadPlace | null =>
        carIdx === PLAYER || carIdx === 2
          ? { lapReading: carIdx === 2 ? 0.401 : 0.4, progress: carIdx === 2 ? 10.401 : 10.4, trace: undefined }
          : null;

      expect(step(NOW, [2], { roadPlaceOf })).toEqual([]);
    });

    it("counts for no pit train, and its stop is not called later", () => {
      const inFront = onTheRoad(0.4, { 2: seconds(2) });

      step(NOW, [2], { roadPlaceOf: inFront });
      expect(slice.recentEntries).toEqual([]);
      expect(relations(step(NOW + 1, [1, 4]))).toEqual(["nearby", "behind"]);
      expect(step(NOW + OPPONENT_PIT_CAR_COOLDOWN_S - 1, [2])).toEqual([]);
      expect(relations(step(NOW + OPPONENT_PIT_CAR_COOLDOWN_S, [2]))).toEqual(["ahead"]);
    });
  });
});
