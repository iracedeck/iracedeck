/**
 * The pit-stop position diff (issue #1756): the stop window, the reading ten
 * seconds after the rejoin, the car-by-car count it carries, the cases that
 * close the window with no event, the stretches away from the car that keep
 * it, and the hold it hands the overtake diff. The diff is called directly,
 * with a hand-built canonical order and roster per tick;
 * `playerInPitLane` itself is pinned in `track-surface.test.ts` (#1926). The
 * translator-level tests are in `pit-stop-position.translator.test.ts`.
 */
import type { SimEventMap } from "@iracedeck/event-bus";
import { Flags, SessionState, type TelemetryData, TrkLoc } from "@iracedeck/iracing-sdk";
import type { CarPitPlace } from "@iracedeck/race-model";
import { describe, expect, it } from "vitest";

import {
  type CarPitPlaceState,
  createCarPitPlaceState,
  createPitStopPositionState,
  createStallVisitState,
  type PitStopPositionState,
  resetPitStopPositionForReplay,
} from "../state.js";
import {
  diffPitStopPosition,
  keepPitStopPositionAcrossReplay,
  PIT_STOP_POSITION_EVENTS,
  PIT_STOP_POSITION_SETTLE_MS,
} from "./pit-stop-position.js";
import { type StallVisit, updateStallVisit } from "./stall-visit.js";
import { playerInPitLane } from "./track-surface.js";
import type { PendingEvent } from "./types.js";

const PLAYER = 0;
const CARS = 8;
const TICK_MS = 500;
const SETTLE_TICKS = PIT_STOP_POSITION_SETTLE_MS / TICK_MS;

/** Where the player's car is on a tick. */
type Place = "circuit" | "offTrack" | "approach" | "pitRoad" | "stall" | "exit" | "notInWorld";

/** Every car on the circuit: the surfaces the first live tick after a replay stretch reads. */
const ALL_ON_TRACK: readonly TrkLoc[] = Array<TrkLoc>(CARS).fill(TrkLoc.OnTrack);

/** Every car in one class: what the sim sends in a single-class race. */
const ONE_CLASS: readonly number[] = Array<number>(CARS).fill(1);

/** Every car last seen on the circuit: the pit-place tracker's baseline before an ordinary replay stretch. */
const ALL_ON_CIRCUIT: readonly (CarPitPlace | null)[] = Array<CarPitPlace | null>(CARS).fill("circuit");

/** A seeded pit-place tracker whose baseline is `places`. */
function tracker(places: readonly (CarPitPlace | null)[]): CarPitPlaceState {
  return {
    places: [...places],
    episodes: [],
    strayed: [],
    byDistance: [],
    rejoined: [],
    leftZone: [],
    onFirstLap: [],
    drivenLong: [],
    seeded: true,
  };
}

/** A race tick with the player at `place`; `overrides` win. */
function tick(place: Place, overrides: Partial<TelemetryData> = {}): TelemetryData {
  const surface: Record<Place, TrkLoc> = {
    circuit: TrkLoc.OnTrack,
    offTrack: TrkLoc.OffTrack,
    approach: TrkLoc.AproachingPits,
    pitRoad: TrkLoc.AproachingPits,
    stall: TrkLoc.InPitStall,
    exit: TrkLoc.AproachingPits,
    notInWorld: TrkLoc.NotInWorld,
  };

  return {
    SessionState: SessionState.Racing,
    SessionFlags: 0,
    IsOnTrack: true,
    PlayerTrackSurface: surface[place],
    OnPitRoad: place === "pitRoad" || place === "stall",
    PlayerCarInPitStall: place === "stall",
    CarIdxTrackSurface: [...ALL_ON_TRACK],
    ...overrides,
  } as TelemetryData;
}

/**
 * A canonical order of eight cars (carIdx 0–7) with the player at `position`
 * and the others filling the remaining ranks in carIdx order.
 */
function order(position: number, cars = CARS): number[] {
  const out = new Array<number>(cars).fill(0);
  let rank = 1;

  out[PLAYER] = position;

  for (let i = 1; i < cars; i++) {
    if (rank === position) rank++;

    out[i] = rank++;
  }

  return out;
}

type DriverRow = Record<string, unknown>;

/** The roster row of car `carIdx`: a solo driver, `UserID` 100 + carIdx, car number carIdx. */
function driverRow(carIdx: number, overrides: DriverRow = {}): DriverRow {
  return { CarIdx: carIdx, UserID: 100 + carIdx, TeamID: 0, CarNumberRaw: carIdx, ...overrides };
}

/** Session info naming every car (decision 5a); `rows` replace a car's row, `null` drops it. */
function roster(rows: Record<number, DriverRow | null> = {}): Record<string, unknown> {
  const drivers: DriverRow[] = [];

  for (let carIdx = 0; carIdx < CARS; carIdx++) {
    const row = carIdx in rows ? rows[carIdx] : driverRow(carIdx);

    if (row !== null && row !== undefined) drivers.push(row);
  }

  return { DriverInfo: { DriverCarIdx: PLAYER, Drivers: drivers } };
}

const ROSTER = roster();

type Settled = SimEventMap["position.pitVisitSettled"]["data"];

type StepOptions = {
  positions?: readonly number[];
  isRaceSession?: boolean;
  /** `null` = session info could not say; defaults to `false`. */
  isMultiClass?: boolean | null;
  /** The cars the order holds at their last known score this tick; defaults to none. */
  frozen?: ReadonlySet<number>;
  /** This tick's stall visit; defaults to the one `updateStallVisit` reads ({@link Race.stallState}). */
  visit?: StallVisit | null;
  /** Whether the player's approach is not confirmed yet this tick (#1728); defaults to `false`. */
  approachUnconfirmed?: boolean;
  /** This tick's session info; defaults to the race's {@link Race.sessionInfo}. */
  sessionInfo?: Record<string, unknown> | null;
};

/** One driven race: the slice, the clock, what each tick returned and published. */
class Race {
  slice: PitStopPositionState = createPitStopPositionState();
  now = 1_000_000;
  readonly events: Array<{ tick: number; event: PendingEvent; inPitLane: boolean }> = [];
  readonly holds: boolean[] = [];
  position = 5;
  sessionInfo: Record<string, unknown> | null = ROSTER;
  /** Every tick's `CarIdxClass`; absent unless a case is about the classes. */
  carClasses: readonly number[] | undefined = undefined;

  /** The state `updateStallVisit` keeps, stepped on every tick, as the translator does. */
  readonly stallState = createStallVisitState();

  /** Run one tick at `place`, then advance the clock by {@link TICK_MS}; returns the hold. */
  step(place: Place, options: StepOptions = {}, overrides: Partial<TelemetryData> = {}): boolean {
    const t = tick(place, this.carClasses ? { CarIdxClass: [...this.carClasses], ...overrides } : overrides);
    const tickIndex = this.holds.length;
    const approachUnconfirmed = options.approachUnconfirmed ?? false;
    const visit = updateStallVisit(this.stallState, t, [], approachUnconfirmed);
    const held = diffPitStopPosition(
      this.slice,
      t,
      options.visit === undefined ? visit : options.visit,
      approachUnconfirmed,
      options.positions ?? order(this.position),
      options.frozen ?? new Set(),
      options.sessionInfo === undefined ? this.sessionInfo : options.sessionInfo,
      options.isRaceSession ?? true,
      options.isMultiClass === undefined ? false : options.isMultiClass,
      PLAYER,
      this.now,
      (event) => this.events.push({ tick: tickIndex, event, inPitLane: playerInPitLane(t, approachUnconfirmed) }),
    );

    this.holds.push(held);
    this.now += TICK_MS;

    return held;
  }

  /** `n` ticks at `place` the diff never ran on: the order step threw, the stall visit did not. */
  missed(n: number, place: Place): void {
    for (let k = 0; k < n; k++) {
      updateStallVisit(this.stallState, tick(place), [], false);
      this.now += TICK_MS;
    }
  }

  /** `n` ticks at `place`. */
  run(n: number, place: Place, options: StepOptions = {}, overrides: Partial<TelemetryData> = {}): void {
    for (let k = 0; k < n; k++) this.step(place, options, overrides);
  }

  /**
   * A replay stretch as the translator runs it: the wipe at its entry, with
   * the cars the order then holds and the pit-place tracker's baseline then
   * (`placesAtEntry`, by carIdx), `ticks` swallowed ticks' worth of clock, and
   * the wipe at its exit, where the order holds none and the tracker is the
   * unseeded one the entry wipe recreated.
   */
  replayStretch(
    ticks = 20,
    frozenAtEntry: ReadonlySet<number> = new Set(),
    placesAtEntry: readonly (CarPitPlace | null)[] = ALL_ON_CIRCUIT,
  ): void {
    this.slice = keepPitStopPositionAcrossReplay(this.slice, frozenAtEntry, tracker(placesAtEntry));
    this.now += ticks * TICK_MS;
    this.slice = keepPitStopPositionAcrossReplay(this.slice, new Set(), createCarPitPlaceState());
  }

  /** The published payloads, but for the two counts of the cars behind, which {@link behind} gives. */
  get published(): unknown[] {
    return this.events.map((e) => {
      const { carsBehindCounted: _counted, carsBehindUncounted: _uncounted, ...rest } = e.event.data as Settled;

      return rest;
    });
  }

  /** Per published event, the cars behind at the entry that were compared and those that could not be (#2027). */
  get behind(): Array<[counted: number, uncounted: number]> {
    return this.events.map((e) => {
      const { carsBehindCounted, carsBehindUncounted } = e.event.data as Settled;

      return [carsBehindCounted, carsBehindUncounted];
    });
  }
}

/**
 * The ordinary stop up to the blend line: racing at P5, the approach lane, pit
 * road, the stall, the exit lane, then the first tick back on the circuit at
 * `rejoinAt`. Returns the index of that blend-line tick.
 */
function driveStopToBlendLine(race: Race, rejoinAt: number): number {
  race.run(3, "circuit");
  race.run(2, "approach");
  race.run(2, "pitRoad");
  race.run(6, "stall");
  race.run(2, "pitRoad");
  race.run(2, "exit");
  race.position = rejoinAt;
  race.step("circuit");

  return race.holds.length - 1;
}

/** Racing at P5, then the approach lane, pit road and `stallTicks` ticks in the stall: the window open and on pit road. */
function driveIntoStall(race: Race, stallTicks = 3): void {
  race.run(3, "circuit");
  race.run(2, "approach");
  race.run(2, "pitRoad");
  race.run(stallTicks, "stall");
}

/** From the stall: pit road, the exit lane, at `rejoinAt` from the blend line on, then the ten seconds and a margin. */
function driveOutAndSettle(race: Race, rejoinAt: number): void {
  race.run(2, "pitRoad");
  race.run(2, "exit");
  race.position = rejoinAt;
  race.run(SETTLE_TICKS + 2, "circuit");
}

/** The single-class payload of a stop P5 → `position` that lost `placesLost`. */
function payload(position: number, placesLost: number, previousPosition = 5): Record<string, unknown> {
  return { placesLost, previousPosition, position, isMultiClass: false };
}

describe("diffPitStopPosition: the pit lane begins once the entry is confirmed (#1728)", () => {
  const unconfirmed: StepOptions = { approachUnconfirmed: true };

  it("opens no window for a racing line that clips the approach zone", () => {
    const race = new Race();

    for (let lap = 0; lap < 3; lap++) {
      race.run(4, "circuit");
      race.step("approach", unconfirmed);
      race.step("approach", unconfirmed);
    }

    race.run(SETTLE_TICKS + 5, "circuit");

    expect(race.holds.some(Boolean)).toBe(false);
    expect(race.events).toEqual([]);
  });

  it("opens on the confirming tick with the position from before the zone", () => {
    const race = new Race();

    race.run(3, "circuit");
    // A place lost braking in the zone, before the entry is confirmed.
    race.position = 6;
    expect(race.step("approach", unconfirmed)).toBe(false);
    expect(race.step("approach", unconfirmed)).toBe(false);
    expect(race.step("pitRoad")).toBe(true);
    race.run(4, "stall");
    driveOutAndSettle(race, 8);

    expect(race.published).toEqual([payload(8, 3)]);
  });

  it("reads on time through a clip inside the ten seconds after the rejoin", () => {
    const race = new Race();
    const blend = driveStopToBlendLine(race, 8);

    race.run(4, "circuit");
    race.step("approach", unconfirmed);
    race.step("approach", unconfirmed);
    race.run(SETTLE_TICKS, "circuit");

    expect(race.events.map((e) => e.tick)).toEqual([blend + SETTLE_TICKS]);
  });
});

describe("diffPitStopPosition: an ordinary stop", () => {
  it("publishes P5 → P8 on the first tick 10 s after the blend-line tick, and not before", () => {
    const race = new Race();
    const blend = driveStopToBlendLine(race, 8);

    race.run(SETTLE_TICKS - 1, "circuit");
    expect(race.events).toEqual([]);

    race.step("circuit");
    expect(race.events).toHaveLength(1);
    expect(race.events[0]!.tick).toBe(blend + SETTLE_TICKS);
    expect(race.events[0]!.event).toEqual({
      event: "position.pitVisitSettled",
      data: {
        placesLost: 3,
        // Without `CarIdxClass` no car is known to be one that could be compared.
        carsBehindCounted: 0,
        carsBehindUncounted: 3,
        previousPosition: 5,
        position: 8,
        isMultiClass: false,
      },
    });

    race.run(SETTLE_TICKS * 2, "circuit");
    expect(race.events).toHaveLength(1);
  });

  it("holds from the opening tick to the closing tick, both included", () => {
    const race = new Race();
    const blend = driveStopToBlendLine(race, 8);

    race.run(SETTLE_TICKS + 3, "circuit");

    const opening = 3;
    const closing = blend + SETTLE_TICKS;

    expect(race.holds.slice(0, opening)).toEqual([false, false, false]);
    expect(race.holds.slice(opening, closing + 1).every(Boolean)).toBe(true);
    expect(race.holds.slice(closing + 1)).toEqual([false, false, false]);
  });

  it.each([
    { label: "a gain", rejoinAt: 3, placesLost: -2 },
    { label: "no change", rejoinAt: 5, placesLost: 0 },
  ])("publishes for $label too: the event carries facts", ({ rejoinAt, placesLost }) => {
    const race = new Race();

    driveStopToBlendLine(race, rejoinAt);
    race.run(SETTLE_TICKS, "circuit");

    expect(race.published).toEqual([payload(rejoinAt, placesLost)]);
  });

  it("counts a place lost in the approach lane: the entry position is the last racing tick's", () => {
    const race = new Race();

    race.run(3, "circuit");
    // Passed on the first approach-lane tick, where the window opens.
    race.position = 6;
    race.run(2, "approach");
    race.run(6, "stall");
    race.run(2, "exit");
    race.position = 9;
    race.run(SETTLE_TICKS + 1, "circuit");

    expect(race.published).toEqual([payload(9, 3)]);
  });

  it("counts a stop-and-go", () => {
    const race = new Race();

    race.run(3, "circuit");
    race.run(2, "pitRoad");
    race.run(20, "stall");
    race.run(2, "pitRoad");
    race.position = 7;
    race.run(SETTLE_TICKS + 1, "circuit");

    expect(race.published).toEqual([payload(7, 2)]);
  });

  it("rejoins on the first racing tick when the car goes straight from the stall to the circuit", () => {
    // No departure edge is needed (`diffPitLane` publishes none when the car
    // leaves its box and pit road on one tick).
    const race = new Race();

    race.run(3, "circuit");
    race.run(2, "pitRoad");
    race.run(4, "stall");
    race.position = 6;
    race.step("offTrack");
    const blend = race.holds.length - 1;

    race.run(SETTLE_TICKS, "circuit");

    expect(race.events.map((e) => e.tick)).toEqual([blend + SETTLE_TICKS]);
  });
});

/** Racing at P5, then the approach lane, pit road without a stop, the exit lane and the blend line at `rejoinAt`, whose index it returns. */
function driveThrough(race: Race, rejoinAt: number): number {
  race.run(3, "circuit");
  race.run(2, "approach");
  race.run(10, "pitRoad");
  race.run(2, "exit");
  race.position = rejoinAt;
  race.step("circuit");

  return race.holds.length - 1;
}

describe("diffPitStopPosition: a drive-through (decision 2, 2026-12-21)", () => {
  it("publishes P4 → P9's kind of loss like a stop, ten seconds after the blend line, and holds until then", () => {
    // Was "a drive-through publishes nothing and lifts the hold at the blend line".
    const race = new Race();
    const blend = driveThrough(race, 8);

    race.run(SETTLE_TICKS - 1, "circuit");
    expect(race.events).toEqual([]);
    race.run(5, "circuit");

    expect(race.events.map((e) => e.tick)).toEqual([blend + SETTLE_TICKS]);
    expect(race.published).toEqual([payload(8, 3)]);
    expect(race.holds.slice(0, 3).some(Boolean)).toBe(false);
    expect(race.holds.slice(3, blend + SETTLE_TICKS + 1).every(Boolean)).toBe(true);
    expect(race.holds.slice(blend + SETTLE_TICKS + 1).some(Boolean)).toBe(false);
  });

  it("counts a single tick on pit road", () => {
    const race = new Race();

    race.run(3, "circuit");
    race.run(2, "approach");
    race.step("pitRoad");
    race.run(2, "exit");
    race.position = 6;
    race.run(SETTLE_TICKS + 1, "circuit");

    expect(race.published).toEqual([payload(6, 1)]);
  });

  it("counts one whose window opens on pit road itself, with no approach lane seen", () => {
    const race = new Race();

    race.run(3, "circuit");
    race.step("pitRoad");
    race.position = 6;
    race.run(SETTLE_TICKS + 1, "circuit");

    expect(race.published).toEqual([payload(6, 1)]);
  });

  it("then a stop before the reading: one event, from the first entry, ten seconds after the final rejoin", () => {
    const race = new Race();

    driveThrough(race, 7);
    race.run(SETTLE_TICKS / 2, "circuit");
    race.run(2, "approach");
    race.run(2, "pitRoad");
    race.run(6, "stall");
    race.run(2, "pitRoad");
    race.run(2, "exit");
    race.position = 8;
    race.step("circuit");
    const finalBlend = race.holds.length - 1;

    race.run(SETTLE_TICKS + 2, "circuit");

    expect(race.events.map((e) => e.tick)).toEqual([finalBlend + SETTLE_TICKS]);
    expect(race.published).toEqual([payload(8, 3)]);
    expect(race.holds.slice(3, finalBlend + SETTLE_TICKS + 1).every(Boolean)).toBe(true);
  });

  it("then a second drive-through before the reading: one event", () => {
    const race = new Race();

    driveThrough(race, 6);
    race.run(2, "circuit");
    race.run(2, "approach");
    race.run(8, "pitRoad");
    race.run(2, "exit");
    race.position = 8;
    race.run(SETTLE_TICKS + 2, "circuit");

    expect(race.published).toEqual([payload(8, 3)]);
  });

  it.each([
    { label: "on pit road", before: ["pitRoad"], after: ["pitRoad", "exit"] },
    { label: "from the approach lane to pit road", before: [], after: ["pitRoad", "exit"] },
    { label: "from pit road to the exit lane", before: ["pitRoad"], after: ["exit"] },
    { label: "from pit road to the circuit", before: ["pitRoad"], after: [] },
  ] satisfies Array<{ label: string; before: Place[]; after: Place[] }>)(
    "keeps the window through a replay glance $label, and publishes",
    ({ before, after }) => {
      // Was "still never counts a drive-through back from a glance on pit
      // road: it never reaches the box".
      const race = new Race();

      race.run(3, "circuit");
      race.run(2, "approach");

      for (const place of before) race.run(2, place);

      race.replayStretch();

      for (const place of after) race.run(2, place);

      race.position = 8;
      race.run(SETTLE_TICKS + 1, "circuit");

      expect(race.published).toEqual([payload(8, 3)]);
    },
  );

  it("closes on a full-course caution out on any one tick of it", () => {
    for (const at of [3, 8, 20]) {
      const race = new Race();
      const places: Place[] = [
        ...Array<Place>(3).fill("circuit"),
        ...Array<Place>(2).fill("approach"),
        ...Array<Place>(8).fill("pitRoad"),
        ...Array<Place>(2).fill("exit"),
        ...Array<Place>(SETTLE_TICKS + 4).fill("circuit"),
      ];

      places.forEach((place, k) => {
        if (k === 15) race.position = 8;

        race.step(place, {}, k === at ? { SessionFlags: Flags.Caution } : {});
      });

      expect(race.events, `caution at tick ${at}`).toEqual([]);
      expect(race.holds[at]).toBe(true);
      expect(race.holds.slice(at + 1).some(Boolean)).toBe(false);
    }
  });
});

describe("diffPitStopPosition: a visit that never counts", () => {
  it("an aborted entry, the approach lane and back, publishes nothing and lifts the hold at the blend line", () => {
    const race = new Race();

    race.run(3, "circuit");
    race.run(3, "approach");
    race.position = 7;
    race.step("circuit");
    const blend = race.holds.length - 1;

    race.run(SETTLE_TICKS + 2, "circuit");

    expect(race.events).toEqual([]);
    expect(race.holds[blend]).toBe(true);
    expect(race.holds.slice(blend + 1).some(Boolean)).toBe(false);
  });

  it.each([
    { label: "PlayerCarInPitStall and the surface", overrides: {} },
    { label: "the surface alone", overrides: { PlayerCarInPitStall: false } },
    { label: "the surface before OnPitRoad", overrides: { PlayerCarInPitStall: false, OnPitRoad: false } },
  ])(
    "closes on a car in its box straight from the circuit, a tow with no tick out of the world ($label)",
    ({ overrides }) => {
      const race = new Race();

      race.run(3, "circuit");
      expect(race.step("stall", {}, overrides)).toBe(true);
      expect(race.slice.open).toBe(false);
      race.run(5, "stall");
      race.run(2, "pitRoad");
      race.run(2, "exit");
      race.position = 8;
      race.run(SETTLE_TICKS + 1, "circuit");

      expect(race.events).toEqual([]);
      expect(race.holds.slice(4).some(Boolean)).toBe(false);
    },
  );

  it.each([
    { label: "one tick on pit road", places: ["pitRoad"] as const },
    { label: "one tick in the approach lane", places: ["approach"] as const },
    { label: "the approach lane, then pit road", places: ["approach", "pitRoad"] as const },
  ])("control: a car that drove to its box through $label is no tow, and counts", ({ places }) => {
    const race = new Race();

    race.run(3, "circuit");

    for (const place of places) race.step(place);

    race.step("stall");
    expect(race.slice.open).toBe(true);
    race.run(4, "stall");
    race.run(2, "exit");
    race.position = 8;
    race.run(SETTLE_TICKS + 1, "circuit");

    expect(race.published).toEqual([payload(8, 3)]);
  });

  it("keeps a stop whose drive down the lane read an Invalid session state: the stall visit saw the drive-in", () => {
    const race = new Race();
    const invalid = { SessionState: SessionState.Invalid };

    race.run(3, "circuit");
    race.run(2, "approach", {}, invalid);
    race.run(2, "pitRoad", {}, invalid);
    race.run(2, "stall", {}, invalid);
    expect(race.slice.open).toBe(false);
    race.step("stall");
    expect(race.slice.open).toBe(true);
    driveOutAndSettle(race, 8);

    expect(race.published).toEqual([payload(8, 3)]);
  });

  it("keeps a stop whose drive down the lane the diff missed: the stall visit saw the drive-in", () => {
    const race = new Race();

    race.run(3, "circuit");
    // The order step threw: the stall visit still ran on those ticks.
    race.missed(2, "approach");
    race.missed(2, "pitRoad");
    race.run(4, "stall");
    driveOutAndSettle(race, 8);

    expect(race.published).toEqual([payload(8, 3)]);
  });

  it("keeps that stop when the first tick the diff sees again is in the box before the stall flag is up", () => {
    const race = new Race();

    race.run(3, "circuit");
    race.missed(2, "approach");
    race.missed(2, "pitRoad");
    // Every captured stop reads the box surface for about half a second first.
    race.run(2, "stall", {}, { PlayerCarInPitStall: false });
    race.run(4, "stall");
    driveOutAndSettle(race, 8);

    expect(race.published).toEqual([payload(8, 3)]);
  });

  it("keeps a second visit the diff first sees as the car leaves its box, the stall flag already down", () => {
    const race = new Race();

    driveStopToBlendLine(race, 8);
    race.missed(2, "approach");
    race.missed(2, "pitRoad");
    race.missed(4, "stall");
    race.run(1, "stall", {}, { PlayerCarInPitStall: false });
    driveOutAndSettle(race, 7);

    expect(race.published).toEqual([payload(7, 2)]);
  });

  it("closes on a one-tick tow whose stall flag comes up before the pit road read", () => {
    const race = new Race();

    driveStopToBlendLine(race, 8);
    race.step("stall", {}, { OnPitRoad: false });
    expect(race.slice.open).toBe(false);
    race.run(4, "stall");
    driveOutAndSettle(race, 7);

    expect(race.events).toEqual([]);
  });

  it("never opens on one circuit reading from inside the box, with the car back in its box on the next tick", () => {
    const race = new Race();

    // A pit-lane start: in the box, past the green, with no window.
    race.run(3, "stall");
    race.step("circuit");
    race.run(3, "stall");
    expect(race.slice.open).toBe(false);
    driveOutAndSettle(race, 7);

    expect(race.events).toEqual([]);
  });

  it("closes on a tow the diff missed even when the car then rolled into the lane and back", () => {
    const race = new Race();

    race.run(3, "circuit");
    race.missed(2, "notInWorld");
    race.missed(2, "stall");
    race.missed(1, "pitRoad");
    race.run(4, "stall");
    driveOutAndSettle(race, 7);

    expect(race.events).toEqual([]);
  });

  it("closes on a one-tick tow whose landing tick cannot read the surface", () => {
    const race = new Race();

    driveStopToBlendLine(race, 8);
    race.step("stall", {}, { PlayerTrackSurface: undefined });
    race.run(4, "stall");
    driveOutAndSettle(race, 7);

    expect(race.events).toEqual([]);
  });

  it("closes on a tow whose ticks out of the world the diff missed", () => {
    const race = new Race();

    driveStopToBlendLine(race, 8);
    race.missed(3, "notInWorld");
    race.run(4, "stall");
    driveOutAndSettle(race, 7);

    expect(race.events).toEqual([]);
  });

  it("keeps a stop through one tick on the circuit straight out of the box and back: the car never left it", () => {
    const race = new Race();

    driveIntoStall(race);
    race.step("circuit");
    race.run(4, "stall");
    driveOutAndSettle(race, 8);

    expect(race.published).toEqual([payload(8, 3)]);
  });

  it("closes on a car in its box when the stall visit threw: one tick from the circuit is a tow", () => {
    const race = new Race();

    race.run(3, "circuit");
    race.step("stall", { visit: null });

    expect(race.slice.open).toBe(false);
    driveOutAndSettle(race, 8);
    expect(race.events).toEqual([]);
  });

  it("never opens for a tow from the circuit: the tick before the pit lane is out of the world", () => {
    const race = new Race();

    race.run(3, "circuit");
    race.run(2, "notInWorld");
    race.run(6, "stall");
    race.run(2, "pitRoad");
    race.run(2, "exit");
    race.run(SETTLE_TICKS + 1, "circuit");

    expect(race.events).toEqual([]);
    expect(race.holds.some(Boolean)).toBe(false);
  });

  it("never opens for a pit-lane start: the car was never on the racing surface", () => {
    const race = new Race();

    race.run(4, "stall");
    race.run(3, "pitRoad");
    race.run(2, "exit");
    race.run(SETTLE_TICKS + 1, "circuit");

    expect(race.events).toEqual([]);
    expect(race.holds.some(Boolean)).toBe(false);
  });
});

describe("diffPitStopPosition: a full-course caution", () => {
  it.each([
    { label: "Caution, in the stall", flag: Flags.Caution, at: 6 },
    { label: "CautionWaving, on the approach", flag: Flags.CautionWaving, at: 3 },
    { label: "Caution, in the ten seconds after the rejoin", flag: Flags.Caution, at: 20 },
  ])("suppresses the event when it is out on any one tick of the window ($label)", ({ flag, at }) => {
    const race = new Race();
    const places: Place[] = [
      ...Array<Place>(3).fill("circuit"),
      ...Array<Place>(2).fill("approach"),
      ...Array<Place>(6).fill("stall"),
      ...Array<Place>(2).fill("exit"),
      ...Array<Place>(SETTLE_TICKS + 4).fill("circuit"),
    ];

    places.forEach((place, k) => {
      if (k === 13) race.position = 8;

      race.step(place, {}, k === at ? { SessionFlags: flag } : {});
    });

    expect(race.events).toEqual([]);
    expect(race.holds[at]).toBe(true);
    expect(race.holds.slice(at + 1).some(Boolean)).toBe(false);
  });

  it("is not a local yellow: a yellow during the stop still publishes", () => {
    const race = new Race();

    race.run(3, "circuit");
    race.run(2, "pitRoad");
    race.run(3, "stall", {}, { SessionFlags: Flags.Yellow | Flags.YellowWaving });
    race.run(2, "exit");
    race.position = 6;
    race.run(SETTLE_TICKS + 1, "circuit");

    expect(race.published).toEqual([payload(6, 1)]);
  });
});

describe("diffPitStopPosition: a second pit entry before the reading", () => {
  it("continues the window and publishes once, from the first entry, ten seconds after the final rejoin", () => {
    const race = new Race();

    driveStopToBlendLine(race, 7);
    // Five seconds on, a drive-through penalty.
    race.run(SETTLE_TICKS / 2, "circuit");
    race.run(2, "approach");
    race.run(6, "pitRoad");
    race.run(2, "exit");
    race.position = 9;
    race.step("circuit");
    const finalBlend = race.holds.length - 1;

    race.run(SETTLE_TICKS + 2, "circuit");

    expect(race.events.map((e) => e.tick)).toEqual([finalBlend + SETTLE_TICKS]);
    expect(race.published).toEqual([payload(9, 3)]);
    expect(race.holds.slice(3, finalBlend + SETTLE_TICKS + 1).every(Boolean)).toBe(true);
  });

  it("keeps the window counting across a second entry that turns back in the approach lane", () => {
    const race = new Race();

    driveStopToBlendLine(race, 6);
    race.run(2, "approach");
    race.run(2, "exit");
    race.run(SETTLE_TICKS + 1, "circuit");

    expect(race.published).toEqual([payload(6, 1)]);
  });
});

describe("diffPitStopPosition: nothing on a pit-lane tick", () => {
  it("publishes nothing on a tick the player is in the pit lane", () => {
    // The reading falls due on the tick the player turns into the pit lane
    // again: nothing is published there, nor while the car is in the lane,
    // and the window reads once it is back out.
    for (const place of ["approach", "pitRoad", "stall", "exit"] as const) {
      const race = new Race();

      driveStopToBlendLine(race, 7);
      race.run(SETTLE_TICKS - 2, "circuit");
      race.step(place === "stall" ? "approach" : "circuit");
      race.run(4, place);
      expect(race.events, `while in the pit lane (${place})`).toEqual([]);

      race.run(2, "exit");
      race.run(SETTLE_TICKS + 1, "circuit");

      expect(race.events, `once back out (${place})`).toHaveLength(1);
      expect(race.events.every((e) => !e.inPitLane)).toBe(true);
    }
  });

  it("publishes only on ticks off the pit lane across every scenario above", () => {
    const race = new Race();

    driveStopToBlendLine(race, 7);
    race.run(SETTLE_TICKS + 1, "circuit");
    race.run(3, "circuit");
    race.run(2, "pitRoad");
    race.run(4, "stall");
    race.run(2, "exit");
    race.run(SETTLE_TICKS + 1, "circuit");

    expect(race.events).toHaveLength(2);
    expect(race.events.every((e) => !e.inPitLane)).toBe(true);
  });
});

describe("diffPitStopPosition: multi-class", () => {
  /** Player (0) and cars 1–3 in class 10; cars 4–7 in class 20. */
  const CLASSES = [10, 10, 10, 10, 20, 20, 20, 20];

  it("reads class positions from the canonical order, and an other-class car passing changes nothing in class", () => {
    const race = new Race();
    // Before: car 4 (class 20) P1, car 1 P2, player P3 (class P2), car 5 P4…
    const before = [3, 2, 6, 7, 1, 4, 5, 8];
    // After: two class-20 cars have passed the player; the class order is the same.
    const after = [5, 2, 6, 7, 1, 3, 4, 8];
    const overrides = { CarIdxClass: CLASSES };

    race.run(3, "circuit", { positions: before, isMultiClass: true }, overrides);
    race.run(2, "pitRoad", { positions: before, isMultiClass: true }, overrides);
    race.run(4, "stall", { positions: after, isMultiClass: true }, overrides);
    race.run(2, "exit", { positions: after, isMultiClass: true }, overrides);
    race.run(SETTLE_TICKS + 1, "circuit", { positions: after, isMultiClass: true }, overrides);

    expect(race.published).toEqual([
      {
        placesLost: 0,
        previousPosition: 3,
        position: 5,
        previousClassPosition: 2,
        classPosition: 2,
        isMultiClass: true,
      },
    ]);
  });

  it("reports a class place lost to a car of the player's class", () => {
    const race = new Race();
    const before = [3, 2, 6, 7, 1, 4, 5, 8];
    // Car 2 (class 10) passes: the player is class P3.
    const after = [4, 2, 3, 7, 1, 5, 6, 8];
    const overrides = { CarIdxClass: CLASSES };

    race.run(3, "circuit", { positions: before, isMultiClass: true }, overrides);
    race.run(2, "pitRoad", { positions: before, isMultiClass: true }, overrides);
    race.run(4, "stall", { positions: after, isMultiClass: true }, overrides);
    race.run(SETTLE_TICKS + 1, "circuit", { positions: after, isMultiClass: true }, overrides);

    expect(race.published).toEqual([
      {
        placesLost: 1,
        previousPosition: 3,
        position: 4,
        previousClassPosition: 2,
        classPosition: 3,
        isMultiClass: true,
      },
    ]);
  });
});

describe("diffPitStopPosition: multi-class, classes unreadable at the reading", () => {
  const CLASSES = [10, 10, 10, 10, 20, 20, 20, 20];

  it("takes no reading while the classes cannot be read: it waits for a tick that can screen them", () => {
    const race = new Race();
    const before = [3, 2, 6, 7, 1, 4, 5, 8];
    const after = [4, 2, 3, 7, 1, 5, 6, 8];
    const overrides = { CarIdxClass: CLASSES };

    race.run(3, "circuit", { positions: before, isMultiClass: true }, overrides);
    race.run(2, "pitRoad", { positions: before, isMultiClass: true }, overrides);
    race.run(4, "stall", { positions: after, isMultiClass: true }, overrides);
    race.run(SETTLE_TICKS, "circuit", { positions: after, isMultiClass: true }, overrides);
    expect(race.events).toEqual([]);
    // Due now, but no class can be read: neither published nor closed.
    expect(race.step("circuit", { positions: after, isMultiClass: true }, { CarIdxClass: undefined })).toBe(true);
    expect(race.events).toEqual([]);
    expect(race.slice.open).toBe(true);
    race.step("circuit", { positions: after, isMultiClass: true }, overrides);

    expect(race.published).toEqual([
      {
        placesLost: 1,
        previousPosition: 3,
        position: 4,
        previousClassPosition: 2,
        classPosition: 3,
        isMultiClass: true,
      },
    ]);
  });
});

describe("diffPitStopPosition: the session", () => {
  it("never opens outside a race", () => {
    const race = new Race();

    race.run(3, "circuit", { isRaceSession: false });
    race.run(2, "pitRoad", { isRaceSession: false });
    race.run(4, "stall", { isRaceSession: false });
    race.run(SETTLE_TICKS + 1, "circuit", { isRaceSession: false });

    expect(race.events).toEqual([]);
    expect(race.holds.some(Boolean)).toBe(false);
  });

  it("closes when the session leaves race, holding on that tick", () => {
    const race = new Race();

    race.run(3, "circuit");
    race.run(2, "pitRoad");
    expect(race.step("stall", { isRaceSession: false })).toBe(true);
    race.run(2, "stall");
    race.run(SETTLE_TICKS + 1, "circuit");

    expect(race.events).toEqual([]);
    expect(race.slice).toEqual({
      ...createPitStopPositionState(),
      lastTickRacing: true,
      lastRacingPosition: 5,
      lastRacingOrder: order(5),
    });
  });

  it("never opens pre-green: a grid shuffle into the pit lane is not a stop", () => {
    const race = new Race();
    const preGreen = { SessionState: SessionState.ParadeLaps };

    race.run(3, "circuit", {}, preGreen);
    race.run(2, "pitRoad", {}, preGreen);
    race.run(4, "stall", {}, preGreen);

    expect(race.holds.some(Boolean)).toBe(false);

    // Nor on the green tick after a pre-green racing tick.
    race.run(2, "exit");
    race.run(SETTLE_TICKS + 1, "circuit");
    expect(race.events).toEqual([]);
  });

  it("closes on a pre-green tick in the window (an admin restart)", () => {
    const race = new Race();

    race.run(3, "circuit");
    race.run(2, "pitRoad");
    expect(race.step("stall", {}, { SessionState: SessionState.GetInCar })).toBe(true);
    race.run(2, "exit");
    race.run(SETTLE_TICKS + 1, "circuit");

    expect(race.events).toEqual([]);
  });

  it("neither opens nor closes on an Invalid session state", () => {
    const race = new Race();
    const invalid = { SessionState: SessionState.Invalid };

    race.run(3, "circuit");
    expect(race.step("approach", {}, invalid)).toBe(false);
    race.run(2, "approach");
    // Opened on the racing session's first pit-lane tick after the circuit.
    expect(race.holds.at(-1)).toBe(true);
    race.run(4, "stall", {}, invalid);
    race.run(2, "exit");
    race.position = 6;
    race.run(SETTLE_TICKS + 1, "circuit");

    expect(race.published).toEqual([payload(6, 1)]);
  });

  it("takes no reading on an Invalid tick: a reading due then waits for the next valid tick", () => {
    const race = new Race();

    driveStopToBlendLine(race, 8);
    race.run(SETTLE_TICKS - 1, "circuit");
    // Due now, but the order is settling: neither published nor closed.
    expect(race.step("circuit", { positions: order(5) }, { SessionState: SessionState.Invalid })).toBe(true);
    expect(race.events).toEqual([]);
    expect(race.slice.open).toBe(true);
    race.step("circuit");

    expect(race.published).toEqual([payload(8, 3)]);
  });

  it("takes no reading while session info cannot say whether the race is multi-class: it waits for an answer", () => {
    const race = new Race();

    driveStopToBlendLine(race, 8);
    race.run(SETTLE_TICKS - 1, "circuit");
    expect(race.step("circuit", { isMultiClass: null })).toBe(true);
    expect(race.events).toEqual([]);
    expect(race.slice.open).toBe(true);
    race.step("circuit", { isMultiClass: false });

    expect(race.published).toEqual([payload(8, 3)]);
  });

  it("closes with no event when the canonical order does not rank the player at the reading", () => {
    const race = new Race();

    driveStopToBlendLine(race, 7);
    race.run(SETTLE_TICKS - 1, "circuit");
    expect(race.step("circuit", { positions: order(7).map((p, i) => (i === PLAYER ? 0 : p)) })).toBe(true);
    race.run(3, "circuit");

    expect(race.events).toEqual([]);
    expect(race.holds.slice(-3).some(Boolean)).toBe(false);
  });

  it("closes with no event when the entry tick did not rank the player", () => {
    const race = new Race();

    race.run(3, "circuit", { positions: order(5).map((p, i) => (i === PLAYER ? 0 : p)) });
    race.run(2, "pitRoad");
    race.run(4, "stall");
    race.run(SETTLE_TICKS + 1, "circuit");

    expect(race.events).toEqual([]);
  });
});

describe("diffPitStopPosition: away from the car, begun in the pit lane or the stall (decision 4)", () => {
  it("keeps the window when the driver leaves the car in the box and comes back with Drive, and publishes", () => {
    // Was "abandons an open window when the car is back in its box without
    // having driven there": the garage exit the old rule gave up on.
    const race = new Race();

    driveIntoStall(race);
    race.replayStretch();

    // "Drive": placed in the box.
    expect(race.step("stall")).toBe(true);
    expect(race.slice.open).toBe(true);
    race.run(6, "stall");
    driveOutAndSettle(race, 8);

    expect(race.published).toEqual([payload(8, 3)]);
  });

  it.each([
    { label: "PlayerCarInPitStall and the surface", overrides: {} },
    { label: "the surface alone", overrides: { PlayerCarInPitStall: false } },
    { label: "the surface, the flag unsent", overrides: { PlayerCarInPitStall: undefined } },
    { label: "PlayerCarInPitStall alone", overrides: { PlayerTrackSurface: TrkLoc.AproachingPits } },
  ])("keeps it whichever box signal the first tick back reads ($label)", ({ overrides }) => {
    // Was "abandons it when only the surface puts the car in its box" and the
    // accepted edge of a glance while sitting still in the box.
    const race = new Race();

    driveIntoStall(race);
    race.replayStretch();
    expect(race.step("stall", {}, overrides)).toBe(true);
    race.run(3, "stall");
    driveOutAndSettle(race, 7);

    expect(race.published).toEqual([payload(7, 2)]);
  });

  it("keeps it when the first tick back finds the car at rest on pit road outside its box, and publishes", () => {
    // Was "abandons it when the car stands still on pit road outside its box".
    const race = new Race();

    driveIntoStall(race);
    race.replayStretch();
    expect(race.step("pitRoad", {}, { Speed: 0 })).toBe(true);
    expect(race.slice.open).toBe(true);
    race.run(3, "stall", {}, { Speed: 0 });
    driveOutAndSettle(race, 8);

    expect(race.published).toEqual([payload(8, 3)]);
  });

  it.each([
    { label: "Speed 0, placed at rest", speed: 0 },
    { label: "Speed 14, still rolling", speed: 14 },
    { label: "no Speed", speed: undefined },
    { label: "a non-finite Speed", speed: Number.NaN },
  ])(
    "latches the stop of a stretch begun in the pit lane before it that comes back with the car in its stall ($label)",
    ({ speed }) => {
      // Was "never turns a car placed at rest in the approach zone before its
      // stop into a stop", "never reads a missing Speed as a drive down the
      // lane" and "never reads a missing or non-finite Speed as standing
      // still": the car is served from its box all the same, and Speed
      // decides nothing.
      const race = new Race();

      race.run(3, "circuit");
      race.run(2, "approach");
      race.replayStretch();

      race.step("stall", {}, { Speed: speed });
      expect(race.slice.open).toBe(true);
      expect(race.slice.reachedPitRoad).toBe(true);
      race.run(3, "stall", {}, { Speed: 0 });
      driveOutAndSettle(race, 8);

      expect(race.published).toEqual([payload(8, 3)]);
    },
  );

  it.each([
    { label: "with Speed", overrides: { Speed: 14 } },
    { label: "without Speed", overrides: {} },
  ])("counts a stop driven into after a glance on pit road ($label)", ({ overrides }) => {
    // Was "latches the stop of a window back from a glance while moving down
    // pit road" and "continues a window whose car rolls down pit road at pit
    // speed": the latch no longer asks for Speed.
    const race = new Race();

    race.run(3, "circuit");
    race.run(2, "approach");
    race.step("pitRoad");
    race.replayStretch();

    race.run(2, "pitRoad", {}, overrides);
    expect(race.slice.reachedPitRoad).toBe(true);
    race.run(4, "stall");
    driveOutAndSettle(race, 8);

    expect(race.published).toEqual([payload(8, 3)]);
  });

  it("takes the first tick back on the circuit as the rejoin edge: a glance while driving down the exit lane", () => {
    const race = new Race();

    driveIntoStall(race);
    race.run(2, "pitRoad");
    race.run(2, "exit");
    race.replayStretch();

    race.position = 8;
    race.step("circuit");
    const blend = race.holds.length - 1;

    expect(race.slice.rejoinedAt).not.toBeNull();
    race.run(SETTLE_TICKS + 2, "circuit");

    expect(race.events.map((e) => e.tick)).toEqual([blend + SETTLE_TICKS]);
    expect(race.published).toEqual([payload(8, 3)]);
  });

  it("closes a window whose glance hid all of pit road, from the approach lane to the circuit: it reads like an aborted entry", () => {
    const race = new Race();

    race.run(3, "circuit");
    race.run(2, "approach");
    race.replayStretch();
    race.position = 7;
    race.step("circuit");
    const blend = race.holds.length - 1;

    race.run(SETTLE_TICKS + 2, "circuit");

    expect(race.events).toEqual([]);
    expect(race.holds[blend]).toBe(true);
    expect(race.holds.slice(blend + 1).some(Boolean)).toBe(false);
  });

  it("continues a window whose car is moving in the pit lane", () => {
    const race = new Race();

    driveIntoStall(race);
    race.step("pitRoad");
    race.replayStretch();
    race.run(2, "pitRoad");
    race.run(2, "exit");
    race.position = 7;
    race.run(SETTLE_TICKS + 1, "circuit");

    expect(race.published).toEqual([payload(7, 2)]);
  });

  it("keeps the window through a later stall visit", () => {
    const race = new Race();

    driveIntoStall(race);
    race.step("pitRoad");
    race.replayStretch();
    race.step("pitRoad");
    race.step("stall");
    race.run(2, "exit");
    race.run(SETTLE_TICKS + 1, "circuit");

    expect(race.published).toHaveLength(1);
  });

  it("never opens a window for a car the garage placed in its box with none open", () => {
    const race = new Race();

    race.run(3, "circuit");
    race.replayStretch();
    race.run(3, "stall");
    race.run(2, "pitRoad");
    race.run(2, "exit");
    race.run(SETTLE_TICKS + 1, "circuit");

    expect(race.holds.some(Boolean)).toBe(false);
    expect(race.events).toEqual([]);
  });

  it.each([
    { label: "out of the world (a reset in the box)", place: "notInWorld" as const, overrides: {} },
    { label: "out of the car", place: "stall" as const, overrides: { IsOnTrack: false } },
  ])("keeps the window through live ticks $label, and publishes", ({ place, overrides }) => {
    // Was "abandons the window on a reset mid-stop" and "closes on the player
    // out of the car on a live tick".
    const race = new Race();

    driveIntoStall(race);
    race.run(10, place, {}, overrides);
    expect(race.holds.slice(-10).every(Boolean)).toBe(true);
    expect(race.slice.open).toBe(true);
    expect(race.slice.away).toBe(true);

    race.run(3, "stall");
    driveOutAndSettle(race, 8);

    expect(race.published).toEqual([payload(8, 3)]);
  });

  it("latches the stop of a reset taken in the pit lane before it, once the car is back in its box", () => {
    const race = new Race();

    race.run(3, "circuit");
    race.run(2, "approach");
    race.run(4, "notInWorld");
    race.run(3, "stall");
    expect(race.slice.reachedPitRoad).toBe(true);
    driveOutAndSettle(race, 7);

    expect(race.published).toEqual([payload(7, 2)]);
  });

  it("keeps it through any mix of stretches: garage, out of the world, replay, back to the box", () => {
    const race = new Race();

    driveIntoStall(race);
    race.run(4, "stall", {}, { IsOnTrack: false });
    race.run(2, "notInWorld", {}, { IsOnTrack: false });
    race.replayStretch();
    race.run(3, "notInWorld");
    race.run(5, "stall");
    driveOutAndSettle(race, 8);

    expect(race.published).toEqual([payload(8, 3)]);
  });

  it("lets a pre-green tick while away not close it", () => {
    const race = new Race();

    driveIntoStall(race);
    race.step("stall", {}, { IsOnTrack: false, SessionState: SessionState.GetInCar });
    expect(race.slice.open).toBe(true);
    race.run(3, "stall");
    driveOutAndSettle(race, 8);

    expect(race.published).toEqual([payload(8, 3)]);
  });

  it.each([
    ["out of the car", { IsOnTrack: false }],
    ["out of the world", {}],
  ] as const)(
    "closes on a full-course caution seen while %s, though it ends before the driver is back",
    (_label, away) => {
      const race = new Race();
      const place = "IsOnTrack" in away ? "stall" : "notInWorld";

      driveIntoStall(race);
      race.run(2, place, {}, away);
      expect(race.step(place, {}, { ...away, SessionFlags: Flags.CautionWaving })).toBe(true);
      expect(race.slice.open).toBe(false);
      race.run(3, place, {}, away);
      race.run(3, "stall");
      driveOutAndSettle(race, 8);

      expect(race.events).toEqual([]);
    },
  );

  it("still closes on a caution out on the first live tick back", () => {
    const race = new Race();

    driveIntoStall(race);
    race.run(3, "stall", {}, { IsOnTrack: false });
    expect(race.step("stall", {}, { SessionFlags: Flags.Caution })).toBe(true);
    expect(race.slice.open).toBe(false);
    driveOutAndSettle(race, 8);

    expect(race.events).toEqual([]);
  });

  it("has no time limit: a stop of more than five minutes still publishes", () => {
    const race = new Race();
    const fiveMinutesOfTicks = (5 * 60_000) / TICK_MS;

    driveIntoStall(race);
    race.run(fiveMinutesOfTicks / 2, "stall", {}, { IsOnTrack: false });
    race.replayStretch(fiveMinutesOfTicks / 2);
    race.run(20, "stall");
    driveOutAndSettle(race, 8);

    expect(race.published).toEqual([payload(8, 3)]);
  });
});

describe("diffPitStopPosition: away from the car, begun on the circuit (the rejoin tail)", () => {
  it.each([
    { label: "live ticks out of the world", place: "notInWorld" as const, overrides: {} },
    { label: "live ticks out of the car", place: "circuit" as const, overrides: { IsOnTrack: false } },
  ])("closes the window with no event on $label, holding on that tick", ({ place, overrides }) => {
    const race = new Race();

    driveStopToBlendLine(race, 8);
    race.run(2, "circuit");
    expect(race.step(place, {}, overrides)).toBe(true);
    const closing = race.holds.length - 1;

    // Towed to the box, then out again: nothing reopens or publishes.
    race.run(3, "stall");
    race.run(2, "exit");
    race.run(SETTLE_TICKS + 2, "circuit");

    expect(race.events).toEqual([]);
    expect(race.holds.slice(closing + 1).some(Boolean)).toBe(false);
  });

  it("keeps a window whose replay stretch began in the rejoin tail when the car comes back on the circuit: a glance, published on time", () => {
    // Was "closes a window whose replay stretch began in the rejoin tail, the
    // car back on the circuit": a glance from the rejoin tail keeps its window.
    const race = new Race();
    const blend = driveStopToBlendLine(race, 8);
    const rejoinedAt = race.slice.rejoinedAt;

    race.run(2, "circuit");
    // Four ticks' worth of clock pass unseen, so the reading falls due four
    // ticks sooner than the ticks the diff sees would say.
    race.replayStretch(4);
    expect(race.step("circuit")).toBe(true);
    expect(race.slice.open).toBe(true);
    expect(race.slice.rejoinedAt).toBe(rejoinedAt);
    race.run(SETTLE_TICKS, "circuit");

    expect(race.events.map((e) => e.tick)).toEqual([blend + SETTLE_TICKS - 4]);
    expect(race.published).toEqual([payload(8, 3)]);
  });

  it("publishes on the first tick back when a glance from the rejoin tail outlasts the settle time", () => {
    const race = new Race();

    driveStopToBlendLine(race, 8);
    race.run(2, "circuit");
    race.replayStretch(SETTLE_TICKS + 10);
    const back = race.holds.length;

    race.run(5, "circuit");

    expect(race.events.map((e) => e.tick)).toEqual([back]);
    expect(race.published).toEqual([payload(8, 3)]);
  });

  it.each([
    { label: "in its box", place: "stall" as const, overrides: {} },
    { label: "on pit road", place: "pitRoad" as const, overrides: {} },
    { label: "in the approach lane", place: "approach" as const, overrides: {} },
    { label: "out of the car", place: "circuit" as const, overrides: { IsOnTrack: false } },
    { label: "out of the world", place: "notInWorld" as const, overrides: {} },
  ])(
    "closes a window whose replay stretch began in the rejoin tail when the car comes back $label: a tow or reset",
    ({ place, overrides }) => {
      // Was "closes a window whose replay stretch began in the rejoin tail, the
      // car back in its box".
      const race = new Race();

      driveStopToBlendLine(race, 8);
      race.run(2, "circuit");
      race.replayStretch(4);
      expect(race.step(place, {}, overrides)).toBe(true);
      expect(race.slice.open).toBe(false);
      race.run(3, "stall");
      race.run(2, "exit");
      race.run(SETTLE_TICKS + 2, "circuit");

      expect(race.events).toEqual([]);
    },
  );

  it("closes when the car is in its box straight from the circuit, a tow with no tick out of the world", () => {
    const race = new Race();

    driveStopToBlendLine(race, 8);
    race.run(2, "circuit");
    expect(race.step("stall")).toBe(true);
    expect(race.slice.open).toBe(false);
    race.run(3, "stall");
    race.run(2, "exit");
    race.run(SETTLE_TICKS + 2, "circuit");

    expect(race.events).toEqual([]);
  });

  it("control: driving back to the box from the rejoin tail, through pit road, is no tow: one visit, one event", () => {
    const race = new Race();

    driveStopToBlendLine(race, 7);
    race.run(2, "circuit");
    race.step("pitRoad");
    race.step("stall");
    expect(race.slice.open).toBe(true);
    race.run(3, "stall");
    race.run(2, "exit");
    race.position = 8;
    race.run(SETTLE_TICKS + 2, "circuit");

    expect(race.published).toEqual([payload(8, 3)]);
  });

  it("closes on the opening tick itself when the car is out of the world there", () => {
    const race = new Race();

    race.run(3, "circuit");
    expect(race.step("notInWorld", {}, { OnPitRoad: true })).toBe(true);
    expect(race.slice.open).toBe(false);
    race.run(3, "stall");
    race.run(2, "exit");
    race.run(SETTLE_TICKS + 2, "circuit");

    expect(race.events).toEqual([]);
  });
});

describe("diffPitStopPosition: the car-by-car count (decision 5a)", () => {
  it("counts the cars that went from behind to ahead, minus those that went from ahead to behind", () => {
    const race = new Race();

    driveIntoStall(race);
    // Car 6 (behind) passes; car 2 (ahead) falls behind: net none, yet the
    // order says P5 both times.
    race.run(2, "pitRoad");
    race.run(2, "exit");
    race.run(SETTLE_TICKS + 2, "circuit", { positions: [5, 1, 6, 3, 4, 7, 2, 8] });

    expect(race.published).toEqual([payload(5, 0)]);
  });

  describe.each([
    { visit: "a stop", stallTicks: 3 },
    { visit: "a drive-through", stallTicks: 0 },
  ])("a mix of lost and gained cars, on $visit", ({ stallTicks }) => {
    it.each([
      // Cars 5, 6 and 7 pass; car 4 falls behind.
      { label: "nets a loss", after: [7, 1, 2, 3, 8, 4, 5, 6], placesLost: 2 },
      // Car 5 passes; cars 2, 3 and 4 fall behind.
      { label: "nets a gain", after: [3, 1, 4, 5, 6, 2, 7, 8], placesLost: -2 },
      // Car 5 passes; car 4 falls behind.
      { label: "nets nothing", after: [5, 1, 2, 3, 6, 4, 7, 8], placesLost: 0 },
    ])("$label", ({ after, placesLost }) => {
      const race = new Race();

      race.run(3, "circuit");
      race.run(2, "approach");
      race.run(3, "pitRoad");
      race.run(stallTicks, "stall");
      race.run(2, "pitRoad");
      race.run(2, "exit");
      race.run(SETTLE_TICKS + 2, "circuit", { positions: after });

      expect(race.published).toEqual([payload(after[PLAYER]!, placesLost)]);
    });
  });

  it("counts a gain in class through an overall loss, on a drive-through", () => {
    const race = new Race();
    // Before: car 4 P1, car 1 P2, player P3, car 5 P4, car 6 P5. After: cars 5
    // and 6 (another class) have passed, and car 1 (the player's) fell behind.
    const multi = { isMultiClass: true };
    const overrides = { CarIdxClass: [10, 10, 10, 10, 20, 20, 20, 20] };

    race.run(3, "circuit", { ...multi, positions: [3, 2, 6, 7, 1, 4, 5, 8] }, overrides);
    race.run(6, "pitRoad", { ...multi, positions: [3, 2, 6, 7, 1, 4, 5, 8] }, overrides);
    race.run(SETTLE_TICKS + 2, "circuit", { ...multi, positions: [4, 5, 6, 7, 1, 2, 3, 8] }, overrides);

    expect(race.published).toEqual([
      {
        placesLost: -1,
        previousPosition: 3,
        position: 4,
        previousClassPosition: 2,
        classPosition: 1,
        isMultiClass: true,
      },
    ]);
  });

  it("leaves out a car that leaves mid-stop: the positions move without a count", () => {
    const race = new Race();

    driveIntoStall(race);
    // Car 2, ahead at entry, is gone from the order; car 7 passes.
    race.run(2, "pitRoad");
    race.run(2, "exit");
    race.run(SETTLE_TICKS + 2, "circuit", { positions: [5, 1, 0, 2, 3, 6, 7, 4] });

    expect(race.published).toEqual([payload(5, 1)]);
  });

  it("leaves out a car that joins mid-stop: not in the entry snapshot", () => {
    const race = new Race();

    driveIntoStall(race, 3);
    // An eight-car field at entry; a ninth car joins ahead of the player.
    race.sessionInfo = {
      DriverInfo: { Drivers: [...(roster().DriverInfo as { Drivers: DriverRow[] }).Drivers, driverRow(8)] },
    };
    race.run(2, "pitRoad");
    race.run(2, "exit");
    race.run(SETTLE_TICKS + 2, "circuit", { positions: [6, 1, 2, 3, 4, 7, 8, 9, 5] });

    expect(race.published).toEqual([payload(6, 0)]);
  });

  it("leaves out a slot a joiner reuses during the stop (same carIdx, another UserID)", () => {
    const race = new Race();

    driveIntoStall(race);
    // Car 6 disconnects and a new driver takes its slot, ranked ahead.
    race.sessionInfo = roster({ 6: driverRow(6, { UserID: 999 }) });
    driveOutAndSettle(race, 8);

    expect(race.published).toEqual([payload(8, 2)]);
  });

  it("leaves out a slot that keeps its driver but changes its car number", () => {
    const race = new Race();

    driveIntoStall(race);
    race.sessionInfo = roster({ 6: driverRow(6, { CarNumberRaw: 66 }) });
    driveOutAndSettle(race, 8);

    expect(race.published).toEqual([payload(8, 2)]);
  });

  it("keeps a team car in the count across a driver swap in the stop (same TeamID, another UserID)", () => {
    const race = new Race();

    race.sessionInfo = roster({ 6: driverRow(6, { TeamID: 4242, UserID: 106 }) });
    driveIntoStall(race);
    race.sessionInfo = roster({ 6: driverRow(6, { TeamID: 4242, UserID: 777 }) });
    driveOutAndSettle(race, 8);

    expect(race.published).toEqual([payload(8, 3)]);
  });

  it("leaves out the pace car, a spectator and a slot the roster cannot name", () => {
    const race = new Race();

    race.sessionInfo = roster({
      5: driverRow(5, { CarIsPaceCar: 1 }),
      6: driverRow(6, { IsSpectator: 1 }),
      7: null,
    });
    driveIntoStall(race);
    driveOutAndSettle(race, 8);

    expect(race.published).toEqual([payload(8, 0)]);
  });

  it("leaves out a slot with no readable identity: a missing UserID or car number", () => {
    const race = new Race();

    race.sessionInfo = roster({
      5: driverRow(5, { UserID: undefined }),
      6: driverRow(6, { CarNumberRaw: "6" }),
    });
    driveIntoStall(race);
    driveOutAndSettle(race, 8);

    expect(race.published).toEqual([payload(8, 1)]);
  });

  it("counts nothing when session info names no car, and still publishes the positions", () => {
    const race = new Race();

    race.sessionInfo = null;
    driveIntoStall(race);
    driveOutAndSettle(race, 8);

    expect(race.published).toEqual([payload(8, 0)]);
  });

  it("counts only the player's class in a multi-class race", () => {
    /** Player (0) and cars 1–3 in class 10; cars 4–7 in class 20. */
    const classes = [10, 10, 10, 10, 20, 20, 20, 20];
    const race = new Race();
    // Before: car 4 P1, car 1 P2, player P3, car 5 P4, car 6 P5, car 2 P6, car 3 P7, car 7 P8.
    const before = [3, 2, 6, 7, 1, 4, 5, 8];
    // After: cars 5 and 6 (class 20) and car 2 (class 10) have passed.
    const after = [6, 2, 5, 7, 1, 3, 4, 8];
    const multi = { isMultiClass: true };
    const overrides = { CarIdxClass: classes };

    race.run(3, "circuit", { ...multi, positions: before }, overrides);
    race.run(2, "pitRoad", { ...multi, positions: before }, overrides);
    race.run(4, "stall", { ...multi, positions: after }, overrides);
    race.run(2, "exit", { ...multi, positions: after }, overrides);
    race.run(SETTLE_TICKS + 1, "circuit", { ...multi, positions: after }, overrides);

    expect(race.published).toEqual([
      {
        placesLost: 1,
        previousPosition: 3,
        position: 6,
        previousClassPosition: 2,
        classPosition: 3,
        isMultiClass: true,
      },
    ]);
  });

  it("keeps the entry snapshot across a second pit entry", () => {
    const race = new Race();

    driveStopToBlendLine(race, 7);
    race.run(2, "approach");
    race.run(4, "pitRoad");
    race.run(2, "exit");
    race.position = 8;
    race.run(SETTLE_TICKS + 2, "circuit");

    expect(race.published).toEqual([payload(8, 3)]);
  });
});

describe("diffPitStopPosition: the count across a replay wipe (decision 5a)", () => {
  it("leaves out a car the order held at the wipe, and publishes rather than closing", () => {
    const race = new Race();

    driveIntoStall(race);
    // Car 6 (behind at entry) is held at its last known score at the wipe;
    // after it the order ranks it afresh, ahead of the player.
    race.replayStretch(20, new Set([6]));
    race.run(3, "stall");
    driveOutAndSettle(race, 8);

    expect(race.slice.open).toBe(false);
    expect(race.published).toEqual([payload(8, 2)]);
  });

  // Each case puts car 6 somewhere on the first live tick after the stretch,
  // with car 5 beside it in the pit lane, which drove there and is always
  // kept: so the exact set left out is what each case pins.
  it.each([
    { label: "out of the world (disconnected)", surface: TrkLoc.NotInWorld, before: "circuit" as const },
    { label: "out of the world, last seen in the pit lane", surface: TrkLoc.NotInWorld, before: "pitLane" as const },
    { label: "in its box, towed there from the circuit", surface: TrkLoc.InPitStall, before: "circuit" as const },
    {
      label: "in its box, having driven in from the circuit during the stretch (reads as a tow)",
      surface: TrkLoc.InPitStall,
      before: "circuit" as const,
    },
    { label: "in its box, never seen by the tracker", surface: TrkLoc.InPitStall, before: null },
  ])("leaves out a car $label on the first live tick after the stretch", ({ surface, before }) => {
    const race = new Race();
    const surfaces = [...ALL_ON_TRACK];
    const places = [...ALL_ON_CIRCUIT];

    surfaces[5] = TrkLoc.AproachingPits;
    surfaces[6] = surface;
    places[6] = before;

    driveIntoStall(race);
    race.replayStretch(20, new Set(), places);
    race.step("stall", {}, { CarIdxTrackSurface: surfaces });
    expect(race.slice.excludedCars).toEqual([6]);
    race.run(3, "stall");
    driveOutAndSettle(race, 8);

    expect(race.published).toEqual([payload(8, 2)]);
  });

  it.each([
    {
      label: "in the pit lane, from the circuit (it drove there)",
      surface: TrkLoc.AproachingPits,
      before: "circuit" as const,
    },
    { label: "in the pit lane, never seen by the tracker", surface: TrkLoc.AproachingPits, before: null },
    { label: "in its box, last seen in the pit lane", surface: TrkLoc.InPitStall, before: "pitLane" as const },
    { label: "in its box, last seen in its box", surface: TrkLoc.InPitStall, before: "stall" as const },
    { label: "on the circuit, last seen in the pit lane", surface: TrkLoc.OnTrack, before: "pitLane" as const },
  ])("keeps a car $label on the first live tick after the stretch in the count", ({ surface, before }) => {
    const race = new Race();
    const surfaces = [...ALL_ON_TRACK];
    const places = [...ALL_ON_CIRCUIT];

    surfaces[6] = surface;
    places[6] = before;

    driveIntoStall(race);
    race.replayStretch(20, new Set(), places);
    race.step("stall", {}, { CarIdxTrackSurface: surfaces });
    expect(race.slice.excludedCars).toEqual([]);
    race.run(3, "stall");
    driveOutAndSettle(race, 8);

    expect(race.published).toEqual([payload(8, 3)]);
  });

  it("judges the car in its box by the place the stretch's first wipe recorded, not the far wipe's tracker", () => {
    const race = new Race();
    const surfaces = [...ALL_ON_TRACK];
    const places = [...ALL_ON_CIRCUIT];

    surfaces[6] = TrkLoc.InPitStall;
    places[6] = "pitLane";

    driveIntoStall(race);
    race.slice = keepPitStopPositionAcrossReplay(race.slice, new Set(), tracker(places));
    race.now += 20 * TICK_MS;
    // A far-edge tracker that claims car 6 was on the circuit: never read.
    race.slice = keepPitStopPositionAcrossReplay(race.slice, new Set(), tracker(ALL_ON_CIRCUIT));
    race.step("stall", {}, { CarIdxTrackSurface: surfaces });

    expect(race.slice.excludedCars).toEqual([]);
  });

  it("spends the recorded places on the first live tick after the stretch", () => {
    const race = new Race();

    driveIntoStall(race);
    race.replayStretch();
    expect(race.slice.entryPlacesBeforeReplay).not.toBeNull();
    race.step("stall");

    expect(race.slice.entryPlacesBeforeReplay).toBeNull();
    expect(race.slice.open).toBe(true);
  });

  it("records afresh for a second stretch: a car seen in the pit lane before the first and on the circuit before the second is left out in its box", () => {
    const race = new Race();
    const inPitLane = [...ALL_ON_CIRCUIT];
    const stall = [...ALL_ON_TRACK];

    inPitLane[6] = "pitLane";
    stall[6] = TrkLoc.InPitStall;

    driveIntoStall(race);
    race.replayStretch(20, new Set(), inPitLane);
    race.run(3, "stall");
    expect(race.slice.excludedCars).toEqual([]);
    race.replayStretch(20, new Set(), ALL_ON_CIRCUIT);
    race.step("stall", {}, { CarIdxTrackSurface: stall });

    expect(race.slice.excludedCars).toEqual([6]);
  });

  it("leaves out a car the order holds on the first live tick after the stretch", () => {
    const race = new Race();

    driveIntoStall(race);
    race.replayStretch();
    race.step("stall", { frozen: new Set([7]) });
    expect(race.slice.excludedCars).toEqual([7]);
    race.run(3, "stall");
    driveOutAndSettle(race, 8);

    expect(race.published).toEqual([payload(8, 2)]);
  });

  it("reads the cars' surfaces on the first live tick only: a car that pits later still counts", () => {
    const race = new Race();
    const surfaces = [...ALL_ON_TRACK];

    surfaces[6] = TrkLoc.InPitStall;

    driveIntoStall(race);
    race.replayStretch();
    race.step("stall");
    race.step("stall", {}, { CarIdxTrackSurface: surfaces });
    driveOutAndSettle(race, 8);

    expect(race.slice.excludedCars).toEqual([]);
    expect(race.published).toEqual([payload(8, 3)]);
  });

  it("leaves out nothing without a wipe: a car the order holds counts where it froze (decision 5)", () => {
    const race = new Race();

    driveIntoStall(race);
    race.run(3, "stall", { frozen: new Set([6]) });
    driveOutAndSettle(race, 8);

    expect(race.published).toEqual([payload(8, 3)]);
  });
});

describe("diffPitStopPosition: how much a zero is worth (#2027)", () => {
  /** A race in one class, the player P5 with cars 5, 6 and 7 behind. */
  function singleClassRace(): Race {
    const race = new Race();

    race.carClasses = ONE_CLASS;

    return race;
  }

  /** The `placesLost` of each published event. */
  const placesLost = (race: Race): unknown[] => race.published.map((data) => (data as Settled).placesLost);

  it("counts every car behind when nobody passes", () => {
    const race = singleClassRace();

    driveIntoStall(race);
    driveOutAndSettle(race, 5);

    expect(placesLost(race)).toEqual([0]);
    expect(race.behind).toEqual([[3, 0]]);
  });

  it("counts every car behind when one passes and one is passed", () => {
    const race = singleClassRace();

    driveIntoStall(race);
    race.run(4, "pitRoad");
    race.run(SETTLE_TICKS + 2, "circuit", { positions: [5, 1, 6, 3, 4, 7, 2, 8] });

    expect(placesLost(race)).toEqual([0]);
    expect(race.behind).toEqual([[3, 0]]);
  });

  it("does not count a car behind that a replay lost sight of, and doesn't care about one ahead", () => {
    for (const [heldCar, behind] of [
      [6, [2, 1]],
      [2, [3, 0]],
    ] as const) {
      const race = singleClassRace();

      driveIntoStall(race);
      race.replayStretch(20, new Set([heldCar]));
      race.run(3, "stall");
      driveOutAndSettle(race, 5);

      expect(placesLost(race), `car ${heldCar}`).toEqual([0]);
      expect(race.behind, `car ${heldCar}`).toEqual([behind]);
    }
  });

  it.each(["at the entry", "at the reading"])("does not count a car behind with no roster row %s", (when) => {
    const race = singleClassRace();
    const unnamed = roster({ 6: null });

    race.sessionInfo = when === "at the entry" ? unnamed : ROSTER;
    driveIntoStall(race);
    race.sessionInfo = when === "at the entry" ? ROSTER : unnamed;
    // Cars 5, 6 and 7 all pass: the one that can't be named is no place lost.
    driveOutAndSettle(race, 8);

    expect(placesLost(race)).toEqual([2]);
    expect(race.behind).toEqual([[2, 1]]);
  });

  it("has a car behind that left the race, or whose slot was taken over, in neither number", () => {
    const race = singleClassRace();

    driveIntoStall(race);
    race.sessionInfo = roster({ 6: driverRow(6, { UserID: 999 }) });
    race.run(4, "pitRoad");
    // Car 7 is out of the order.
    race.run(SETTLE_TICKS + 2, "circuit", { positions: [5, 1, 2, 3, 4, 6, 7, 0] });

    expect(race.behind).toEqual([[1, 0]]);
  });

  it("has the pace car and a spectator in neither number", () => {
    const race = singleClassRace();

    race.sessionInfo = roster({ 5: driverRow(5, { CarIsPaceCar: 1 }), 6: driverRow(6, { IsSpectator: 1 }) });
    driveIntoStall(race);
    driveOutAndSettle(race, 5);

    expect(race.behind).toEqual([[1, 0]]);
  });

  it("counts nobody when the player was last on the road", () => {
    const race = singleClassRace();

    race.position = 8;
    driveIntoStall(race);
    driveOutAndSettle(race, 8);

    expect(placesLost(race)).toEqual([0]);
    expect(race.behind).toEqual([[0, 0]]);
  });

  it.each([false, true])(
    "does not count a car that passes and then reads class -1 (multi-class: %s)",
    (isMultiClass) => {
      const race = singleClassRace();

      race.run(3, "circuit", { isMultiClass });
      race.run(4, "pitRoad", { isMultiClass });
      race.carClasses = ONE_CLASS.map((value, carIdx) => (carIdx === 6 ? -1 : value));
      race.run(SETTLE_TICKS + 2, "circuit", { isMultiClass, positions: [6, 1, 2, 3, 4, 7, 5, 8] });

      expect(placesLost(race)).toEqual([0]);
      expect(race.behind).toEqual([[2, 1]]);
    },
  );

  it("has cars of other classes in neither number in a multi-class race, one a replay lost sight of included", () => {
    const race = singleClassRace();

    // Behind: car 5 in the player's class, cars 6 and 7 in another.
    race.carClasses = [1, 1, 1, 1, 1, 1, 2, 2];
    race.run(3, "circuit", { isMultiClass: true });
    race.run(4, "pitRoad", { isMultiClass: true });
    race.replayStretch(20, new Set([6]));
    race.run(3, "pitRoad", { isMultiClass: true });
    race.run(SETTLE_TICKS + 2, "circuit", { isMultiClass: true });

    expect(race.behind).toEqual([[1, 0]]);
  });

  it("has a car that left the race before the visit, still ranked behind with no class, in neither number", () => {
    const race = singleClassRace();

    race.carClasses = ONE_CLASS.map((value, carIdx) => (carIdx === 7 ? -1 : value));
    driveIntoStall(race);
    driveOutAndSettle(race, 5);

    expect(race.behind).toEqual([[2, 0]]);
  });

  it("does not count a car whose class can't be read at the entry and that passed, in a multi-class race", () => {
    const race = singleClassRace();

    race.carClasses = ONE_CLASS.map((value, carIdx) => (carIdx === 6 ? -1 : value));
    race.run(3, "circuit", { isMultiClass: true });
    race.run(4, "pitRoad", { isMultiClass: true });
    race.carClasses = ONE_CLASS;
    race.run(SETTLE_TICKS + 2, "circuit", { isMultiClass: true, positions: [6, 1, 2, 3, 4, 7, 5, 8] });

    expect(race.behind).toEqual([[2, 1]]);
  });
});

describe("keepPitStopPositionAcrossReplay", () => {
  const open: PitStopPositionState = {
    ...createPitStopPositionState(),
    open: true,
    lastTickRacing: true,
    lastRacingPosition: 8,
    lastRacingOrder: order(8),
    entryPosition: 5,
    entryCars: [{ carIdx: 6, ahead: false, class: 1, identity: { teamId: 0, userId: 106, carNumberRaw: 6 } }],
    reachedPitRoad: true,
    rejoinedAt: 123,
    lastPlace: "stall",
  };

  const unseeded = createCarPitPlaceState();

  it("keeps an open window and leaves out of its count the cars the order holds: the wipe recreates that memory", () => {
    // Was "closes an open window when the order holds a car at its last known score".
    expect(keepPitStopPositionAcrossReplay(open, new Set([6, 2]), tracker(ALL_ON_CIRCUIT))).toEqual({
      ...resetPitStopPositionForReplay(open),
      excludedCars: [2, 6],
      entryPlacesBeforeReplay: ["circuit"],
    });
  });

  it("accumulates the cars left out across both edges of a stretch", () => {
    const entered = keepPitStopPositionAcrossReplay({ ...open, excludedCars: [4] }, new Set([6]), unseeded);

    expect(keepPitStopPositionAcrossReplay(entered, new Set(), unseeded).excludedCars).toEqual([4, 6]);
    expect(keepPitStopPositionAcrossReplay(entered, new Set([4]), unseeded).excludedCars).toEqual([4, 6]);
  });

  it("keeps an open window as the wipe does when the order holds none, recording its entry cars' places", () => {
    expect(keepPitStopPositionAcrossReplay(open, new Set(), tracker(ALL_ON_CIRCUIT))).toEqual({
      ...resetPitStopPositionForReplay(open),
      entryPlacesBeforeReplay: ["circuit"],
    });
  });

  it("records where each entry car was last seen, from the tracker's baseline and aligned with the entry cars", () => {
    const window: PitStopPositionState = {
      ...open,
      entryCars: [
        { carIdx: 6, ahead: false, class: 1, identity: { teamId: 0, userId: 106, carNumberRaw: 6 } },
        { carIdx: 2, ahead: true, class: 1, identity: { teamId: 0, userId: 102, carNumberRaw: 2 } },
        { carIdx: 3, ahead: true, class: 1, identity: { teamId: 0, userId: 103, carNumberRaw: 3 } },
        { carIdx: 7, ahead: false, class: 1, identity: { teamId: 0, userId: 107, carNumberRaw: 7 } },
      ],
    };
    // Car 3 not seen since the seed; car 7 past the end of the baseline.
    const places: (CarPitPlace | null)[] = ["circuit", "circuit", "stall", null, "circuit", "circuit", "pitLane"];

    expect(keepPitStopPositionAcrossReplay(window, new Set(), tracker(places)).entryPlacesBeforeReplay).toEqual([
      "pitLane",
      "stall",
      null,
      null,
    ]);
  });

  it("records a car on an approach not confirmed yet as in the pit lane (#1728)", () => {
    const approaching = tracker(ALL_ON_CIRCUIT);

    approaching.episodes[6] = {
      startPct: 0.9,
      last: { pct: 0.9, sessionTime: 1, sessionTick: 60 },
      present: { sessionTime: 1, sessionTick: 60 },
      seen: { sessionTime: 1, sessionTick: 60 },
      away: false,
    };

    expect(keepPitStopPositionAcrossReplay(open, new Set(), approaching).entryPlacesBeforeReplay).toEqual(["pitLane"]);
  });

  it("records no place for any car from a tracker that has not seeded", () => {
    const stale: CarPitPlaceState = {
      places: ["pitLane", "pitLane", "pitLane", "pitLane", "pitLane", "pitLane", "pitLane"],
      episodes: [],
      strayed: [],
      rejoined: [],
      byDistance: [],
      leftZone: [],
      onFirstLap: [],
      drivenLong: [],
      seeded: false,
    };

    expect(keepPitStopPositionAcrossReplay(open, new Set(), stale).entryPlacesBeforeReplay).toEqual([null]);
  });

  it("keeps the places recorded at a stretch's first wipe through its far wipe, whatever that tracker holds", () => {
    const places = [...ALL_ON_CIRCUIT];

    places[6] = "pitLane";
    const entered = keepPitStopPositionAcrossReplay(open, new Set(), tracker(places));

    expect(entered.entryPlacesBeforeReplay).toEqual(["pitLane"]);
    expect(keepPitStopPositionAcrossReplay(entered, new Set(), unseeded).entryPlacesBeforeReplay).toEqual(["pitLane"]);
    expect(
      keepPitStopPositionAcrossReplay(entered, new Set(), tracker(ALL_ON_CIRCUIT)).entryPlacesBeforeReplay,
    ).toEqual(["pitLane"]);
  });

  it("keeps a closed slice as the wipe does, whatever the order holds, and records nothing", () => {
    const closed: PitStopPositionState = {
      ...createPitStopPositionState(),
      lastTickRacing: true,
      lastRacingPosition: 4,
    };

    expect(keepPitStopPositionAcrossReplay(closed, new Set([1]), tracker(ALL_ON_CIRCUIT))).toEqual(
      resetPitStopPositionForReplay(closed),
    );
  });
});

describe("resetPitStopPositionForReplay", () => {
  it("keeps every field of an open window but the ones the wipe resets, and marks it away", () => {
    const slice: PitStopPositionState = {
      open: true,
      lastTickRacing: true,
      lastRacingPosition: 4,
      lastRacingClassPosition: 2,
      lastRacingOrder: order(4),
      entryPosition: 5,
      entryClassPosition: 3,
      entryCars: [{ carIdx: 3, ahead: true, class: 1, identity: { teamId: 7, userId: null, carNumberRaw: 33 } }],
      entryPlayerClass: 1,
      excludedCars: [1],
      entryPlacesBeforeReplay: ["pitLane"],
      reachedPitRoad: true,
      rejoinedAt: 123,
      lastPlace: "pitLane",
      away: false,
      firstTickAfterReplay: false,
    };

    expect(resetPitStopPositionForReplay(slice)).toEqual({
      ...slice,
      lastTickRacing: false,
      lastRacingOrder: null,
      away: true,
      firstTickAfterReplay: true,
    });
  });

  it("never marks a closed slice away", () => {
    expect(resetPitStopPositionForReplay(createPitStopPositionState()).away).toBe(false);
  });
});

describe("PIT_STOP_POSITION_EVENTS", () => {
  it("declares the one event the diff emits", () => {
    expect(PIT_STOP_POSITION_EVENTS).toEqual(["position.pitVisitSettled"]);
  });
});
