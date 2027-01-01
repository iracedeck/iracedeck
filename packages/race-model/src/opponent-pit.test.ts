/**
 * Pit entries on neutral input: the clock, the rate and what the caller leaves
 * out. Who counts is also tested where a sim's
 * telemetry is read (`opponent-pit.test.ts` in `sim-events-iracing`).
 */
import { beforeEach, describe, expect, it } from "vitest";

import type { CarRunner } from "./car-runner.js";
import {
  createOpponentPitState,
  type OpponentPitCall,
  type OpponentPitState,
  resetOpponentPitForReplay,
} from "./opponent-pit-state.js";
import {
  OPPONENT_PIT_CAR_COOLDOWN_S,
  OPPONENT_PIT_EPISODE_S,
  OPPONENT_PIT_WAVE_QUIET_S,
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

  /** One step as it is: a wave it opens is still being gathered. */
  const tick = (
    sessionTime: number | null,
    confirmed: number[] = [],
    change: Partial<OpponentPitInput> = {},
    approaching: number[] = [],
    runCar?: CarRunner,
  ): OpponentPitCall[] => {
    const positions = change.positions ?? POSITIONS;
    const place = POSITIONS.map((_, idx) => (confirmed.includes(idx) ? ("pitLane" as const) : ("circuit" as const)));

    return stepOpponentPit(
      slice,
      {
        sessionTime,
        places: { current: place, previous: POSITIONS.map(() => "circuit"), approaching, confirmed },
        playerCarIdx: PLAYER,
        excluded: new Set(),
        isOpen: true,
        justPassedS: 10,
        positions,
        standingOf: (idx) => ({
          position: positions[idx] ?? 0,
          placesAhead: positions[PLAYER]! - (positions[idx] ?? 0),
        }),
        roadPlaceOf: () => null,
        trackLengthMeters: TRACK_M,
        isCallEnabled: () => true,
        ...change,
      },
      runCar,
    );
  };
  /**
   * One step, and what comes of its entries with nobody going in after them:
   * they are a wave by themselves. For who counts, where the gathering is not in question.
   */
  const step = (...[sessionTime, confirmed, change]: Parameters<typeof tick>): OpponentPitCall[] => {
    const calls = tick(sessionTime, confirmed, change);
    const { wave } = slice;

    if (wave === null) return calls;

    const kept = slice;
    const inLane = POSITIONS.map((_, idx) => (wave.cars.some(({ carIdx }) => carIdx === idx) ? "pitLane" : "circuit"));

    slice = structuredClone(kept);
    const later = tick(wave.lastEntryAt + OPPONENT_PIT_WAVE_QUIET_S, [], {
      ...change,
      places: { current: inLane, previous: inLane, approaching: [], confirmed: [] },
    });

    slice = { ...kept, wave: null };

    return [...calls, ...later];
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

  describe("a wave (#1995)", () => {
    /** Runs the clock at `perSecond`; `entries` by the second they are confirmed, `approaching` by the span they are on their way in. */
    const play = (
      entries: Record<number, number[]>,
      {
        perSecond = 5,
        approaching = {},
        change = {},
      }: {
        perSecond?: number;
        approaching?: Record<number, [number, number]>;
        change?: Partial<OpponentPitInput>;
      } = {},
    ): [number, string][] => {
      const heard: [number, string][] = [];
      const inLane = new Set<number>();

      for (let i = 0; i <= 50 * perSecond; i++) {
        const t = 95 + i / perSecond;
        const confirmed = Number.isInteger(t) ? (entries[t] ?? []) : [];

        for (const carIdx of confirmed) inLane.add(carIdx);

        const current = POSITIONS.map((_, idx) => (inLane.has(idx) ? ("pitLane" as const) : ("circuit" as const)));
        const onTheWay = Object.entries(approaching)
          .filter(([, [from, to]]) => t >= from && t < to)
          .map(([carIdx]) => Number(carIdx));
        const places = { current, previous: current, approaching: onTheWay, confirmed };

        for (const { relation } of tick(t, [], { ...change, places })) heard.push([t, relation]);
      }

      return heard;
    };

    it.each([5, 60])(
      "is one or two cars, each called once it is quiet, whatever the rate (%d a second)",
      (perSecond) => {
        expect(play({ 100: [2] }, { perSecond })).toEqual([[102, "ahead"]]);
        slice = createOpponentPitState();
        expect(play({ 100: [5], 101: [2] }, { perSecond })).toEqual([
          [103, "ahead"],
          [103, "nearby"],
        ]);
      },
    );

    it("is the most important car and the others when it is three or more", () => {
      expect(play({ 100: [5, 4], 101: [2] })).toEqual([
        [103, "ahead"],
        [103, "others"],
      ]);
      slice = createOpponentPitState();
      expect(play({ 100: [1, 2, 4, 5, 0] })).toEqual([
        [102, "leader"],
        [102, "others"],
      ]);
    });

    it("says two lines of the three cars of 2026-12-23, 12:22:27 to 12:22:29", () => {
      expect(play({ 100: [1], 101: [4], 102: [5] })).toEqual([
        [104, "behind"],
        [104, "others"],
      ]);
    });

    it("waits for a car on its way in, and no longer than four seconds", () => {
      expect(play({ 100: [2], 103: [4] }, { approaching: { 4: [101, 103] } })).toEqual([
        [104, "ahead"],
        [104, "behind"],
      ]);
      slice = createOpponentPitState();
      expect(play({ 100: [2] }, { approaching: { 4: [99, 130] } })).toEqual([[104, "ahead"]]);
      slice = createOpponentPitState();
      expect(play({ 100: [2] }, { approaching: { 4: [99, 102.6] } })).toEqual([[102.6, "ahead"]]);
    });

    it("waits for no car nobody would hear of", () => {
      const approaching: Record<number, [number, number]> = { 1: [99, 130] };

      expect(play({ 100: [2] }, { approaching, change: { excluded: new Set([1]) } })).toEqual([[102, "ahead"]]);
      slice = createOpponentPitState();
      expect(
        play({ 100: [2] }, { approaching, change: { isCallEnabled: (relation) => relation !== "nearby" } }),
      ).toEqual([[102, "ahead"]]);
    });

    it("has room for one more line in a later wave of the same episode", () => {
      expect(play({ 100: [2], 106: [4], 112: [1] })).toEqual([
        [102, "ahead"],
        [108, "behind"],
      ]);
      slice = createOpponentPitState();
      expect(play({ 100: [2], 106: [4, 1] })).toEqual([
        [102, "ahead"],
        [108, "others"],
      ]);
    });

    it("always calls the leader, who leaves the room there was", () => {
      expect(play({ 100: [2, 4], 106: [0], 112: [5] })).toEqual([
        [102, "ahead"],
        [102, "behind"],
        [108, "leader"],
      ]);
      slice = createOpponentPitState();
      expect(play({ 100: [2], 106: [4, 0] })).toEqual([
        [102, "ahead"],
        [108, "leader"],
        [108, "behind"],
      ]);
    });

    it("starts over once nobody has gone in for twelve seconds", () => {
      expect(play({ 100: [2, 4, 1], 112: [5], 125: [0] })).toEqual([
        [102, "ahead"],
        [102, "others"],
        [127, "leader"],
      ]);
      expect(slice).toMatchObject({ wave: null, episode: null });
    });

    it("leaves out a switched-off car, so that the others follow a line that was heard", () => {
      expect(play({ 100: [0, 2, 4] }, { change: { isCallEnabled: (relation) => relation !== "leader" } })).toEqual([
        [102, "ahead"],
        [102, "behind"],
      ]);
      expect(slice.carCooldownUntil[0]).toBeUndefined();
    });

    describe("as it closes", () => {
      const inLane = { current: POSITIONS.map(() => "pitLane" as const), previous: [], approaching: [], confirmed: [] };

      it("calls a car what it was as it went in, at the place it has now that it slowed down", () => {
        tick(100, [0, 4]);
        expect(tick(102, [], { places: inLane, positions: [3, 1, 2, 4, 8, 5] })).toEqual([
          { relation: "leader", carIdx: 0, position: 3 },
          { relation: "behind", carIdx: 4, position: 8 },
        ]);
      });

      it("leaves out a car whose call was switched off meanwhile", () => {
        tick(100, [0, 2, 4]);
        const calls = tick(102, [], { places: inLane, isCallEnabled: (relation) => relation !== "leader" });

        expect(relations(calls)).toEqual(["ahead", "behind"]);
      });

      it("leaves out a car that can't be judged, and keeps the others", () => {
        const standingOf = (idx: number) => {
          if (idx === 2) throw new Error("bad car");

          return { position: POSITIONS[idx]!, placesAhead: -1 };
        };
        const runCar = (unit: () => void): boolean => {
          try {
            unit();

            return true;
          } catch {
            return false;
          }
        };

        tick(100, [2, 4]);
        expect(tick(102, [], { places: inLane, standingOf }, [], runCar)).toEqual([
          expect.objectContaining({ relation: "behind", carIdx: 4 }),
        ]);
      });

      it("leaves out a car back on the circuit and one just passed", () => {
        tick(100, [2]);
        expect(tick(102)).toEqual([]);
        slice = createOpponentPitState();
        tick(100, [2]);
        expect(tick(102, [], { places: inLane, positions: [1, 2, 4, 3, 5, 6] })).toEqual([]);
      });

      it("keeps what a car was when it can't be read", () => {
        tick(100, [2]);
        expect(tick(102, [], { places: inLane, standingOf: () => null })).toEqual([
          { relation: "ahead", carIdx: 2, position: 3 },
        ]);
      });
    });

    it("outlasts a step on which the race could not be read", () => {
      tick(100, [2]);
      expect(tick(101, [], { isOpen: false })).toEqual([]);
      const inLane = POSITIONS.map(() => "pitLane" as const);
      const places = { current: inLane, previous: inLane, approaching: [], confirmed: [] };

      expect(tick(103, [], { places })).toEqual([expect.objectContaining({ relation: "ahead", carIdx: 2 })]);
    });

    it("is dropped with its episode when the clock jumps past it", () => {
      tick(100, [2]);
      expect(tick(100 + OPPONENT_PIT_EPISODE_S + 1, [4])).toEqual([]);
      expect(slice.wave?.cars.map((c) => c.carIdx)).toEqual([4]);
    });

    it("goes unsaid when the race ends, the clock goes back or a replay is watched", () => {
      tick(100, [2]);
      expect(tick(101, [], { isOpen: false })).toEqual([]);
      expect(tick(100 + OPPONENT_PIT_EPISODE_S + 1, [], { isOpen: false })).toEqual([]);
      expect(slice.wave).toBeNull();

      slice = createOpponentPitState();
      tick(100, [2]);
      tick(50);
      expect(slice).toMatchObject({ wave: null, episode: null });

      slice = createOpponentPitState();
      tick(100, [2]);
      slice = resetOpponentPitForReplay(slice);
      expect(tick(102)).toEqual([]);
      expect(slice.wave).toBeNull();
    });
  });

  it("holds every window while the clock stands still, and while the sim gives no time", () => {
    tick(100, [2]);

    for (let i = 0; i < 1000; i++) {
      tick(100);
      tick(null);
    }

    expect(slice.wave).toMatchObject({ openedAt: 100, cars: [{ carIdx: 2 }] });
    // What was gathered is said; the car going in again is not.
    expect(relations(tick(103, [2]))).toEqual(["ahead"]);
    expect(slice.wave).toBeNull();
    expect(step(null, [2])).toEqual([]);
    expect(relations(step(100 + OPPONENT_PIT_CAR_COOLDOWN_S, [2]))).toEqual(["ahead"]);
  });

  it("keeps an entry from before the first time until there is one", () => {
    const inLane = POSITIONS.map((_, idx) => (idx === 2 ? ("pitLane" as const) : ("circuit" as const)));

    expect(step(null, [2])).toEqual([]);
    expect(slice).toMatchObject({ readAt: null, wave: null, pendingEdges: [2] });
    expect(
      relations(step(4000, [], { places: { current: inLane, previous: inLane, approaching: [], confirmed: [] } })),
    ).toEqual([
      "ahead",
    ]);
  });

  it("ends every window when the clock goes back", () => {
    step(100, [2]);
    step(101, [4]);
    step(102, [1]);

    // The cooldown and the episode of the old clock would silence it for minutes.
    expect(relations(step(5, [2]))).toEqual(["ahead"]);
    expect(slice).toMatchObject({ readAt: 5, episode: { lastEntryAt: 5 } });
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
      approaching: [],
      confirmed: [],
    };

    slice.pendingEdges = [2];
    slice.readAt = 100;

    expect(relations(step(5, [], { places }))).toEqual(["ahead"]);
    expect(slice.pendingEdges).toEqual([]);
  });

  it("goes on with the same episode after a replay glance", () => {
    const current = POSITIONS.map(() => "pitLane" as const);

    tick(100, [2, 4, 1]);
    expect(
      relations(tick(102, [], { places: { current, previous: current, approaching: [], confirmed: [] } })),
    ).toEqual(["ahead", "others"]);
    slice = resetOpponentPitForReplay(slice);

    expect(step(100 + OPPONENT_PIT_EPISODE_S, [5])).toEqual([]);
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

    it("is in no wave, and its stop is not called later", () => {
      const inFront = onTheRoad(0.4, { 2: seconds(2) });

      step(NOW, [2], { roadPlaceOf: inFront });
      expect(slice).toMatchObject({ wave: null, episode: null });
      expect(relations(step(NOW + 1, [1, 4]))).toEqual(["behind", "nearby"]);
      expect(step(NOW + OPPONENT_PIT_CAR_COOLDOWN_S - 1, [2])).toEqual([]);
      expect(relations(step(NOW + OPPONENT_PIT_CAR_COOLDOWN_S, [2]))).toEqual(["ahead"]);
    });
  });
});
