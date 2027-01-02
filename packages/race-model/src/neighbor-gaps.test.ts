import { describe, expect, it } from "vitest";

import { type CarTracesState, createCarTracesState, recordRaceTraces, recordRoadTraces } from "./car-traces.js";
import {
  createNeighborGapsState,
  GAP_SAMPLE_GRACE_S,
  gapScope,
  type NeighborGapsState,
  type NeighborGapsStep,
  type RaceGapCar,
  stepRaceGaps,
  stepRoadGaps,
} from "./neighbor-gaps.js";

const TRACK_M = 5000;
const PLAYER = 0;
/** Laps a second: a lap in 100 s, 50 m/s. */
const PACE = 0.01;

/** Every car's progress at a session time; null = no reading. */
type Field = (time: number) => (number | null)[];

/** A field and what was remembered about it. */
class Race {
  readonly traces: CarTracesState = createCarTracesState();
  readonly gaps: NeighborGapsState = createNeighborGapsState();
  readonly steps: NeighborGapsStep[] = [];

  constructor(
    private readonly perSecond: number,
    private readonly kind: "race" | "road" = "race",
  ) {}

  /** Reads from just after `from` to `to`. */
  run(from: number, to: number, field: Field, change: (car: RaceGapCar, idx: number) => RaceGapCar | undefined = same) {
    this.steps.length = 0;

    for (let i = 1; i <= Math.round((to - from) * this.perSecond); i++)
      this.read(from + i / this.perSecond, field, change);

    return this.gaps;
  }

  read(time: number, field: Field, change: (car: RaceGapCar, idx: number) => RaceGapCar | undefined = same) {
    const progress = field(time);
    const shared = { trackLengthMeters: TRACK_M, playerIdx: PLAYER };
    const cars = progress.map((at, idx) =>
      change({ progress: at, trace: undefined, place: [2, 1, 3][idx]!, classId: "GT", isInPits: false }, idx),
    );
    let step: NeighborGapsStep | null;

    if (this.kind === "race") {
      recordRaceTraces(
        this.traces,
        time,
        cars.map((car) => car?.progress),
      );
      step = stepRaceGaps(this.gaps, {
        ...shared,
        readAt: time,
        cars: cars.map((car, idx) => car && { ...car, trace: this.traces.cars[idx]?.trace }),
      });
    } else {
      recordRoadTraces(
        this.traces,
        time,
        cars.map((car) => (!car || car.isInPits ? undefined : car.progress === null ? null : car.progress % 1)),
      );
      step = stepRoadGaps(this.gaps, { ...shared, traces: this.traces });
    }

    if (step) this.steps.push(step);
  }

  samples(side: "ahead" | "behind"): string[] {
    return this.steps.flatMap((step) => step[side].sample ?? []);
  }
}

const same = (car: RaceGapCar): RaceGapCar => car;
/** One car without a reading, or in the pits. */
const away = (who: number) => (car: RaceGapCar, idx: number) => (idx === who ? { ...car, progress: null } : car);
const inPits = (who: number) => (car: RaceGapCar, idx: number) => (idx === who ? { ...car, isInPits: true } : car);

describe("gapScope", () => {
  it("is the class in a race, the road in any other session, and none alone on the track", () => {
    expect(gapScope({ isRace: true, isAlone: false })).toBe("class");
    expect(gapScope({ isRace: false, isAlone: false })).toBe("road");
    expect(gapScope({ isRace: false, isAlone: true })).toBeNull();
  });
});

describe.each([60, 5])("at %i readings a second", (perSecond) => {
  describe("stepRaceGaps", () => {
    /** One 2 s ahead, one 3 s behind, all at the same pace. */
    const even: Field = (t) => [1 + PACE * t, 1.02 + PACE * t, 0.97 + PACE * t];
    const settled = (): Race => {
      const race = new Race(perSecond);

      race.run(0, 30, even);

      return race;
    };

    it("gives the seconds to the class neighbours, steady at one pace", () => {
      const { ahead, behind } = settled().gaps;

      expect(ahead.live).toEqual({ carIdx: 1, gapSeconds: expect.closeTo(2, 1), lapDelta: 0, trend: "steady" });
      expect(behind.live).toEqual({ carIdx: 2, gapSeconds: expect.closeTo(3, 1), lapDelta: 0, trend: "steady" });
    });

    it("says which way a gap moves", () => {
      // The two others are 1 % slower.
      const { ahead, behind } = new Race(perSecond).run(0, 40, (t) => [
        1 + PACE * t,
        1.02 + PACE * 0.99 * t,
        0.97 + PACE * 0.99 * t,
      ]);

      expect(ahead.live?.trend).toBe("closing");
      expect(behind.live?.trend).toBe("opening");
    });

    it("passes over other classes, cars that don't compete and cars without a place", () => {
      const race = new Race(perSecond);

      for (const change of [
        (car: RaceGapCar, idx: number) =>
          idx === PLAYER ? car : { ...car, classId: "LMP" },
        (car: RaceGapCar, idx: number) =>
          idx === PLAYER ? car : undefined,
        (car: RaceGapCar, idx: number) =>
          idx === PLAYER ? car : { ...car, place: null },
        (car: RaceGapCar) => ({ ...car, classId: null }),
      ]) {
        const { ahead, behind } = race.run(race.gaps.readAt ?? 0, (race.gaps.readAt ?? 0) + 2, even, change);

        expect([ahead.live, behind.live]).toEqual([null, null]);
      }
    });

    it("gives the laps and no seconds a lap or more apart", () => {
      const { ahead } = new Race(perSecond).run(0, 30, (t) => [1 + PACE * t, 3.5 + PACE * t]);

      expect(ahead.live).toEqual({ carIdx: 1, gapSeconds: null, lapDelta: 2, trend: null });
    });

    it("starts a new neighbour's trend again, and says that it is new", () => {
      const race = settled();
      const { ahead, behind } = race.run(30, 31, even, (car, idx) => ({ ...car, place: [2, 3, 1][idx]! }));

      expect(ahead.live).toMatchObject({ carIdx: 2, trend: null });
      expect(behind.live).toMatchObject({ carIdx: 1, trend: null });
      expect(race.steps.map((step) => step.ahead.hasNewNeighbor)).toEqual(race.steps.map((_, i) => i === 0));
    });

    it("shows the seconds and no trend while either is in the pits, and starts it again after", () => {
      for (const who of [1, PLAYER]) {
        const race = settled();

        expect(race.run(30, 34, even, inPits(who)).ahead.live).toMatchObject({
          gapSeconds: expect.closeTo(2, 1),
          trend: null,
        });
        expect(race.samples("ahead")).toContain("missed");
        expect(race.run(34, 35, even).ahead.live?.trend).toBeNull();
      }
    });

    it("breaks the trend when the first good reading comes after the grace", () => {
      const race = settled();
      // Long enough for a sample to fall due, and never a whole grace since then in one reading.
      let time = 30;

      do race.read((time += 1 / perSecond), even, inPits(1));
      while (race.gaps.ahead.missingSince === null);

      race.steps.length = 0;
      race.read(time + GAP_SAMPLE_GRACE_S + 0.1, even);
      expect(race.samples("ahead")).toEqual(["missed"]);
      expect(race.gaps.ahead).toMatchObject({ missingSince: null, live: { trend: null } });
    });

    it("keeps the trend through one bad reading just when a sample is due", () => {
      const race = settled();
      const due = (): boolean => race.gaps.lastCheckpoint === race.traces.cars[PLAYER]?.progress;
      let time = 30;

      for (const change of [away(1), inPits(1)]) {
        // Up to the last reading before a sample.
        const probe = structuredClone({ gaps: race.gaps, traces: race.traces });

        do {
          Object.assign(probe, structuredClone({ gaps: race.gaps, traces: race.traces }));
          race.read((time += 1 / perSecond), even);
        } while (!due());

        Object.assign(race.gaps, probe.gaps);
        Object.assign(race.traces, probe.traces);
        race.steps.length = 0;
        race.read(time, even, change);
        expect(race.gaps.ahead).toMatchObject({ missingSince: time, live: { trend: null } });

        race.read((time += 1 / perSecond), even);
        expect(race.samples("ahead")).toEqual(["taken"]);
        expect(race.gaps.ahead.live).toMatchObject({ gapSeconds: expect.closeTo(2, 1), trend: "steady" });
      }
    });

    it("keeps a neighbour without a reading, and shows no seconds", () => {
      const race = settled();

      expect(race.run(30, 30.4, even, away(1)).ahead.live).toEqual({
        carIdx: 1,
        gapSeconds: null,
        lapDelta: 0,
        trend: null,
      });
      expect(race.run(30.4, 31, even).ahead.live?.gapSeconds).toBeCloseTo(2, 1);

      race.run(31, 31 + 2 + GAP_SAMPLE_GRACE_S + 0.2, even, away(1));
      expect(race.samples("ahead")).toEqual(["missed"]);
    });

    it("counts down to a crawling car", () => {
      const race = new Race(perSecond);
      // The one ahead stops after 20 s with the player 0.1 lap behind it.
      const { ahead } = race.run(0, 25, (t) => [1 + PACE * t, 1.1 + PACE * Math.min(t, 20)]);

      expect(ahead.live).toMatchObject({ gapSeconds: expect.closeTo(5, 0), trend: "closing" });
      expect(race.steps.at(-1)!.ahead.isArrival).toBe(true);
    });

    it("starts again after a tow, and says so", () => {
      const race = settled();
      const { ahead } = race.run(30, 31, (t) => even(t).map((at, idx) => (idx === 1 ? at : at! - 0.2)));

      expect(ahead.live?.trend).toBeNull();
      expect(race.steps.filter((step) => step.hasPlayerJumpedBack)).toHaveLength(1);
      expect(race.steps[0]!.hasPlayerJumpedBack).toBe(true);
    });

    it("starts again when the session does", () => {
      const race = settled();

      expect(race.run(0, 1, even).ahead.live?.trend).toBeNull();
      expect(race.gaps.readAt).toBeCloseTo(1);
    });

    it("keeps what it said through a pause", () => {
      const race = settled();
      const before = structuredClone(race.gaps);

      race.read(race.gaps.readAt!, even);
      expect(race.gaps).toEqual(before);
    });

    it("shows the gaps again when a paused field can be read again", () => {
      const race = settled();
      const before = structuredClone(race.gaps);

      stepRaceGaps(race.gaps, null);
      stepRaceGaps(race.gaps, null);
      expect(race.gaps.ahead.live).toBeNull();
      race.read(race.gaps.readAt!, even);
      expect(race.gaps).toEqual(before);
    });

    it("takes no sample straight after a late one", () => {
      // 20 s laps: two samples are due in less than the grace.
      const fast: Field = (t) => [1 + t / 20, 1.05 + t / 20];
      const race = new Race(perSecond);
      const progressOfSamples: number[] = [];

      for (let i = 1; i <= 30 * perSecond; i++) {
        const time = i / perSecond;

        race.steps.length = 0;
        // Away for 0.35 s out of every 0.8.
        race.read(time, fast, time % 0.8 < 0.35 ? away(1) : same);

        if (race.samples("ahead").includes("taken")) progressOfSamples.push(1 + time / 20);
      }

      const steps = progressOfSamples.slice(1).map((at, i) => at - progressOfSamples[i]!);

      expect(steps.length).toBeGreaterThan(20);
      expect(Math.min(...steps)).toBeGreaterThanOrEqual(0.01 - 1e-9);
    });

    it("keeps its gaps and trend when the clock is corrected", () => {
      const race = settled();

      // The cars drive on; the clock says half a second less from now on.
      for (const [from, until] of [
        [29.5, 29.7],
        [29.7, 30.7],
        [30.7, 36.7],
      ] as const) {
        race.run(from, until, (t) => even(t + 0.5));
        expect(race.gaps.ahead.live).toMatchObject({ gapSeconds: expect.closeTo(2, 1), trend: "steady" });
        expect(race.gaps.behind.live).toMatchObject({ gapSeconds: expect.closeTo(3, 1), trend: "steady" });
      }
    });

    it("shows nothing without the player or a reading of the field, and goes on after", () => {
      const race = settled();

      expect(race.run(30, 30.2, even, away(PLAYER)).ahead.live).toBeNull();
      race.read(30.2, even, away(PLAYER));
      expect(race.gaps.ahead.live).toBeNull();
      expect(race.run(30.2, 31, even).ahead.live?.trend).toBe("steady");
      expect(stepRaceGaps(race.gaps, null)).toBeNull();
      expect(race.gaps.behind.live).toBeNull();
      expect(race.run(31, 31.4, even).behind.live?.trend).toBe("steady");
    });
  });

  describe("stepRoadGaps", () => {
    /** One 2 s ahead, one 3 s behind, and everybody crosses the line within the first 30 s. */
    const even: Field = (t) => [0.8 + PACE * t, 0.82 + PACE * t, 0.77 + PACE * t];
    const settled = (): Race => {
      const road = new Race(perSecond, "road");

      road.run(0, 30, even);

      return road;
    };

    it("gives the seconds to the nearest cars, across the line too", () => {
      const road = new Race(perSecond, "road");

      for (const [from, to] of [
        [0, 19],
        [19, 30],
      ] as const) {
        const { ahead, behind } = road.run(from, to, even);

        expect(ahead.live).toEqual({ carIdx: 1, gapSeconds: expect.closeTo(2, 1), lapDelta: 0, trend: "steady" });
        expect(behind.live).toEqual({ carIdx: 2, gapSeconds: expect.closeTo(3, 1), lapDelta: 0, trend: "steady" });
      }
    });

    it("counts no lap to a car a hair short of one away", () => {
      const road = new Race(perSecond, "road");
      const { behind } = road.run(0, 130, (t) => [0.5 + PACE * t, 0.5 + 5e-10 + PACE * t]);

      expect(behind.live).toMatchObject({ carIdx: 1, gapSeconds: expect.closeTo(100, 1), lapDelta: 0 });
    });

    it("doesn't see a car in the pits, nor its way through them", () => {
      const road = new Race(perSecond, "road");

      expect(road.run(0, 10, even, inPits(1)).ahead.carIdx).toBe(2);
      expect(road.run(10, 11, even).ahead.live).toMatchObject({ carIdx: 1, gapSeconds: null });
    });

    it("says nothing while the player is in the pits, and starts again after", () => {
      const road = settled();
      const { ahead, behind, lastCheckpoint } = road.run(30, 31, even, inPits(PLAYER));

      expect([ahead.live, behind.live, lastCheckpoint]).toEqual([null, null, null]);
      expect(road.run(31, 34, even).ahead.live).toMatchObject({ gapSeconds: expect.closeTo(2, 1), trend: null });
    });

    it("holds what it said while a neighbour or the player is away for a moment", () => {
      for (const who of [1, PLAYER]) {
        const road = settled();
        const { live } = road.gaps.ahead;

        expect(live).not.toBeNull();
        expect(road.run(30, 30.4, even, away(who)).ahead.live).toEqual(live);
        expect(road.run(30.4, 31, even).ahead.live).toMatchObject({
          carIdx: 1,
          gapSeconds: expect.closeTo(2, 1),
          trend: "steady",
        });
      }
    });

    it("forgets a car that stays away", () => {
      expect(settled().run(30, 31, even, away(1)).ahead.carIdx).toBe(2);
    });

    it("goes on after a short hole in the readings", () => {
      const road = settled();

      expect(road.run(31.5, 31.5 + 1 / perSecond, even).ahead.live).toMatchObject({
        gapSeconds: expect.closeTo(2, 1),
        trend: "steady",
      });
    });

    it("takes the sample a neighbour's moment away has held up", () => {
      const road = settled();
      let time = 30;
      let before: unknown;

      road.steps.length = 0;

      // Away on exactly the reading at which a sample is due.
      do {
        before = structuredClone({ gaps: road.gaps, traces: road.traces });
        road.read((time += 1 / perSecond), even);
      } while (road.samples("ahead").length === 0);

      Object.assign(road, before);
      road.steps.length = 0;
      road.read(time, even, away(1));
      road.read(time + 1 / perSecond, even);
      expect(road.samples("ahead")).toEqual(["taken"]);
    });

    it("holds what it said when the player is away right after a reading without the field", () => {
      const road = settled();
      const before = road.gaps.ahead.live;

      stepRoadGaps(road.gaps, null);
      road.read(30 + 1 / perSecond, even, away(PLAYER));
      expect(before).not.toBeNull();
      expect(road.gaps.ahead.live).toEqual(before);
    });

    it("starts again after a hole in the readings", () => {
      const road = settled();

      // A lap later to the tenth, so every car is back in its place.
      expect(road.run(130 - 1 / perSecond, 131, even).ahead.live).toMatchObject({ carIdx: 1, gapSeconds: null });
      expect(road.run(131, 136, even).ahead.live?.gapSeconds).toBeCloseTo(2, 1);
    });

    it("never goes on from what a race has filled", () => {
      const road = new Race(perSecond, "road");

      stepRaceGaps(road.gaps, {
        readAt: 0,
        trackLengthMeters: TRACK_M,
        playerIdx: PLAYER,
        cars: [{ progress: 7.8, trace: undefined, place: 1, classId: 1, isInPits: false }],
      });
      expect(road.run(0, 1, even)).toMatchObject({ scale: "road", lastCheckpoint: expect.closeTo(0.8, 1) });
    });
  });
});
