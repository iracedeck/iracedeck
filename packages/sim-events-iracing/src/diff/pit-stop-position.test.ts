/**
 * The pit-stop position diff (issue #1756): the stop window, the reading ten
 * seconds after the rejoin, the cases that close the window with no event,
 * the garage exit after a replay stretch and the hold it hands the overtake
 * diff. The diff is called directly, with a hand-built canonical order and
 * stall visit per tick; `playerInPitLane` itself is pinned in
 * `track-surface.test.ts` (#1926). The translator-level tests are in
 * `pit-stop-position.translator.test.ts`.
 */
import { Flags, SessionState, type TelemetryData, TrkLoc } from "@iracedeck/iracing-sdk";
import { describe, expect, it } from "vitest";

import { createPitStopPositionState, type PitStopPositionState, resetPitStopPositionForReplay } from "../state.js";
import {
  diffPitStopPosition,
  keepPitStopPositionAcrossReplay,
  PIT_STOP_POSITION_EVENTS,
  PIT_STOP_POSITION_SETTLE_MS,
} from "./pit-stop-position.js";
import type { StallVisit } from "./stall-visit.js";
import { playerInPitLane } from "./track-surface.js";
import type { PendingEvent } from "./types.js";

const PLAYER = 0;
const TICK_MS = 500;
const SETTLE_TICKS = PIT_STOP_POSITION_SETTLE_MS / TICK_MS;

/** Where the player's car is on a tick. */
type Place = "circuit" | "offTrack" | "approach" | "pitRoad" | "stall" | "exit" | "notInWorld";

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
    ...overrides,
  } as TelemetryData;
}

/**
 * A canonical order of eight cars (carIdx 0–7) with the player at `position`
 * and the others filling the remaining ranks in carIdx order.
 */
function order(position: number, cars = 8): number[] {
  const out = new Array<number>(cars).fill(0);
  let rank = 1;

  out[PLAYER] = position;

  for (let i = 1; i < cars; i++) {
    if (rank === position) rank++;

    out[i] = rank++;
  }

  return out;
}

/** The stall visit a tick at `place` reads by default: a drive-in while in the stall. */
function visitAt(place: Place): StallVisit {
  return { driveIn: place === "stall", departed: false };
}

type StepOptions = {
  positions?: readonly number[];
  /** This tick's stall visit; defaults to {@link visitAt}. `null` = its step threw. */
  visit?: StallVisit | null;
  isRaceSession?: boolean;
  /** `null` = session info could not say; defaults to `false`. */
  isMultiClass?: boolean | null;
};

/** One driven race: the slice, the clock, what each tick returned and published. */
class Race {
  slice: PitStopPositionState = createPitStopPositionState();
  now = 1_000_000;
  readonly events: Array<{ tick: number; event: PendingEvent; inPitLane: boolean }> = [];
  readonly holds: boolean[] = [];
  position = 5;

  /** Run one tick at `place`, then advance the clock by {@link TICK_MS}; returns the hold. */
  step(place: Place, options: StepOptions = {}, overrides: Partial<TelemetryData> = {}): boolean {
    const t = tick(place, overrides);
    const tickIndex = this.holds.length;
    const held = diffPitStopPosition(
      this.slice,
      t,
      options.visit === undefined ? visitAt(place) : options.visit,
      options.positions ?? order(this.position),
      options.isRaceSession ?? true,
      options.isMultiClass === undefined ? false : options.isMultiClass,
      PLAYER,
      this.now,
      (event) => this.events.push({ tick: tickIndex, event, inPitLane: playerInPitLane(t) }),
    );

    this.holds.push(held);
    this.now += TICK_MS;

    return held;
  }

  /** `n` ticks at `place`. */
  run(n: number, place: Place, options: StepOptions = {}, overrides: Partial<TelemetryData> = {}): void {
    for (let k = 0; k < n; k++) this.step(place, options, overrides);
  }

  /** The published payloads. */
  get published(): unknown[] {
    return this.events.map((e) => e.event.data);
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
      event: "position.pitStopSettled",
      data: { previousPosition: 5, position: 8, isMultiClass: false },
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
    { label: "a gain", rejoinAt: 3 },
    { label: "no change", rejoinAt: 5 },
  ])("publishes for $label too: the event carries facts", ({ rejoinAt }) => {
    const race = new Race();

    driveStopToBlendLine(race, rejoinAt);
    race.run(SETTLE_TICKS, "circuit");

    expect(race.published).toEqual([{ previousPosition: 5, position: rejoinAt, isMultiClass: false }]);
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

    expect(race.published).toEqual([{ previousPosition: 5, position: 9, isMultiClass: false }]);
  });

  it("counts a stop-and-go: a stall visit it drove into", () => {
    const race = new Race();

    race.run(3, "circuit");
    race.run(2, "pitRoad");
    race.run(20, "stall");
    race.run(2, "pitRoad");
    race.position = 7;
    race.run(SETTLE_TICKS + 1, "circuit");

    expect(race.published).toEqual([{ previousPosition: 5, position: 7, isMultiClass: false }]);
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

describe("diffPitStopPosition: a stop the car did not drive into", () => {
  it.each([
    {
      label: "a drive-through",
      drive: (race: Race): void => {
        race.run(2, "approach");
        race.run(10, "pitRoad");
        race.run(2, "exit");
      },
    },
    {
      label: "an aborted entry",
      drive: (race: Race): void => {
        race.run(3, "approach");
      },
    },
  ])("$label publishes nothing and lifts the hold at the blend line", ({ drive }) => {
    const race = new Race();

    race.run(3, "circuit");
    drive(race);
    race.position = 7;
    race.step("circuit");
    const blend = race.holds.length - 1;

    race.run(SETTLE_TICKS + 2, "circuit");

    expect(race.events).toEqual([]);
    expect(race.holds[blend]).toBe(true);
    expect(race.holds.slice(blend + 1).some(Boolean)).toBe(false);
  });

  it("never opens for a tow from the circuit: the tick before the pit lane is out of the world", () => {
    const race = new Race();

    race.run(3, "circuit");
    race.run(2, "notInWorld");
    // Placed in the box: not a drive-in.
    race.run(6, "stall", { visit: { driveIn: false, departed: false } });
    race.run(2, "pitRoad");
    race.run(2, "exit");
    race.run(SETTLE_TICKS + 1, "circuit");

    expect(race.events).toEqual([]);
    expect(race.holds.some(Boolean)).toBe(false);
  });

  it("never opens for a pit-lane start: the car was never on the racing surface", () => {
    const race = new Race();

    race.run(4, "stall", { visit: { driveIn: false, departed: false } });
    race.run(3, "pitRoad");
    race.run(2, "exit");
    race.run(SETTLE_TICKS + 1, "circuit");

    expect(race.events).toEqual([]);
    expect(race.holds.some(Boolean)).toBe(false);
  });

  it("abandons the window on a reset mid-stop: out of the world on a live tick", () => {
    const race = new Race();

    race.run(3, "circuit");
    race.run(2, "pitRoad");
    race.run(3, "stall");
    expect(race.step("notInWorld")).toBe(true);
    const closing = race.holds.length - 1;

    race.run(3, "stall", { visit: { driveIn: false, departed: false } });
    race.run(2, "exit");
    race.run(SETTLE_TICKS + 1, "circuit");

    expect(race.events).toEqual([]);
    expect(race.holds.slice(closing + 1).some(Boolean)).toBe(false);
  });

  it("closes on the player out of the car on a live tick", () => {
    const race = new Race();

    race.run(3, "circuit");
    race.run(2, "pitRoad");
    race.run(3, "stall");
    expect(race.step("stall", {}, { IsOnTrack: false })).toBe(true);
    race.run(2, "exit");
    race.run(SETTLE_TICKS + 1, "circuit");

    expect(race.events).toEqual([]);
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

    expect(race.published).toEqual([{ previousPosition: 5, position: 6, isMultiClass: false }]);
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
    expect(race.published).toEqual([{ previousPosition: 5, position: 9, isMultiClass: false }]);
    expect(race.holds.slice(3, finalBlend + SETTLE_TICKS + 1).every(Boolean)).toBe(true);
  });

  it("keeps the stopped latch across a second entry that is a drive-through", () => {
    const race = new Race();

    driveStopToBlendLine(race, 6);
    race.run(2, "approach");
    race.run(2, "exit");
    race.run(SETTLE_TICKS + 1, "circuit");

    expect(race.published).toEqual([{ previousPosition: 5, position: 6, isMultiClass: false }]);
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
      race.run(SETTLE_TICKS - 1, "circuit");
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
      { previousPosition: 3, position: 5, previousClassPosition: 2, classPosition: 2, isMultiClass: true },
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
      { previousPosition: 3, position: 4, previousClassPosition: 2, classPosition: 3, isMultiClass: true },
    ]);
  });
});

describe("diffPitStopPosition: the stall visit", () => {
  it("latches nothing on a tick with no stall visit and still holds", () => {
    const race = new Race();

    race.run(3, "circuit");
    race.run(2, "pitRoad", { visit: null });
    race.run(6, "stall", { visit: null });
    race.run(2, "exit", { visit: null });
    race.step("circuit");
    const blend = race.holds.length - 1;

    race.run(SETTLE_TICKS + 1, "circuit");

    // Never latched, so it closes at the blend line as a drive-through does.
    expect(race.holds.slice(3, blend + 1).every(Boolean)).toBe(true);
    expect(race.holds.slice(blend + 1).some(Boolean)).toBe(false);
    expect(race.events).toEqual([]);
  });

  it("latches on any one drive-in tick of the window, whatever the other ticks read", () => {
    const race = new Race();

    race.run(3, "circuit");
    race.run(2, "pitRoad", { visit: null });
    race.step("stall", { visit: null });
    race.step("stall");
    race.run(4, "stall", { visit: null });
    race.run(2, "exit", { visit: null });
    race.run(SETTLE_TICKS + 1, "circuit");

    expect(race.published).toHaveLength(1);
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
    expect(race.slice).toEqual({ ...createPitStopPositionState(), lastTickRacing: true, lastRacingPosition: 5 });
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

    expect(race.published).toEqual([{ previousPosition: 5, position: 6, isMultiClass: false }]);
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

    expect(race.published).toEqual([{ previousPosition: 5, position: 8, isMultiClass: false }]);
  });

  it("takes no reading while session info cannot say whether the race is multi-class: it waits for an answer", () => {
    const race = new Race();

    driveStopToBlendLine(race, 8);
    race.run(SETTLE_TICKS - 1, "circuit");
    expect(race.step("circuit", { isMultiClass: null })).toBe(true);
    expect(race.events).toEqual([]);
    expect(race.slice.open).toBe(true);
    race.step("circuit", { isMultiClass: false });

    expect(race.published).toEqual([{ previousPosition: 5, position: 8, isMultiClass: false }]);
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

describe("diffPitStopPosition: the first live tick after a replay stretch (the garage exit)", () => {
  /** The replay wipe, as the translator runs it. */
  function replayStretch(race: Race): void {
    race.slice = resetPitStopPositionForReplay(race.slice);
    race.now += 20 * TICK_MS;
  }

  it("abandons an open window when the car is back in its box without having driven there", () => {
    const race = new Race();

    race.run(3, "circuit");
    race.run(2, "pitRoad");
    race.run(3, "stall");
    replayStretch(race);

    // "Drive": placed in the box; the wiped stall visit reads it as no drive-in.
    expect(race.step("stall", { visit: { driveIn: false, departed: false } })).toBe(true);
    const closing = race.holds.length - 1;

    race.run(2, "pitRoad");
    race.run(2, "exit");
    race.run(SETTLE_TICKS + 1, "circuit");

    expect(race.events).toEqual([]);
    expect(race.holds.slice(closing + 1).some(Boolean)).toBe(false);
  });

  it("accepted edge: a replay glance while sitting still in the box mid-stop abandons the window silently", () => {
    // Nothing on the first live tick back tells this glance from a garage exit
    // and "Drive" (the test above): the car is in its box and the wiped stall
    // visit reads no drive-in. Accepted by the epic lead (#1923): the stop
    // gets no line, never a wrong one. The module header names the capture
    // that could later tell the two apart.
    const race = new Race();

    race.run(3, "circuit");
    race.run(2, "pitRoad");
    race.run(3, "stall");
    expect(race.slice.stopped).toBe(true);
    replayStretch(race);

    // Back from the glance, still stationary in the box.
    expect(race.step("stall", { visit: { driveIn: false, departed: false } })).toBe(true);
    const closing = race.holds.length - 1;

    expect(race.slice.open).toBe(false);
    race.run(3, "stall", { visit: { driveIn: false, departed: false } });
    race.run(2, "pitRoad");
    race.run(2, "exit");
    race.run(SETTLE_TICKS + 1, "circuit");

    expect(race.events).toEqual([]);
    expect(race.holds.slice(closing + 1).some(Boolean)).toBe(false);
  });

  it("abandons it when only the surface puts the car in its box (the stall visit's placement signature)", () => {
    const race = new Race();

    race.run(3, "circuit");
    race.run(2, "pitRoad");
    race.run(3, "stall");
    replayStretch(race);

    // "Drive": the surface reads the stall a tick before PlayerCarInPitStall does.
    expect(race.step("stall", { visit: { driveIn: false, departed: false } }, { PlayerCarInPitStall: false })).toBe(
      true,
    );
    expect(race.slice.open).toBe(false);
    race.run(3, "stall", { visit: { driveIn: false, departed: false } });
    race.run(2, "pitRoad");
    race.run(2, "exit");
    race.run(SETTLE_TICKS + 1, "circuit");

    expect(race.events).toEqual([]);
  });

  it("latches the stop of a window back from a glance while moving down pit road, though the wiped stall visit reads no drive-in", () => {
    const race = new Race();

    race.run(3, "circuit");
    race.run(2, "approach");
    race.step("pitRoad");
    replayStretch(race);

    // Back on pit road, still rolling to the box; the stall visit was wiped,
    // so the stop it reaches reads as no drive-in.
    race.run(2, "pitRoad", { visit: { driveIn: false, departed: false } }, { Speed: 14 });
    race.run(4, "stall", { visit: { driveIn: false, departed: false } });
    race.run(2, "pitRoad");
    race.run(2, "exit");
    race.position = 8;
    race.run(SETTLE_TICKS + 1, "circuit");

    expect(race.published).toEqual([{ previousPosition: 5, position: 8, isMultiClass: false }]);
  });

  it("abandons it when the car stands still on pit road outside its box: the box signals lag the pit-road edge (#1201)", () => {
    const race = new Race();
    const noDriveIn = { visit: { driveIn: false, departed: false } };

    race.run(3, "circuit");
    race.run(2, "pitRoad");
    race.run(3, "stall");
    replayStretch(race);

    // "Drive": at rest on pit road, neither box signal raised yet; the next tick raises them.
    expect(race.step("pitRoad", noDriveIn, { Speed: 0 })).toBe(true);
    const closing = race.holds.length - 1;

    expect(race.slice.open).toBe(false);
    race.run(3, "stall", noDriveIn, { Speed: 0 });
    race.run(2, "pitRoad");
    race.run(2, "exit");
    race.position = 8;
    race.run(SETTLE_TICKS + 1, "circuit");

    expect(race.events).toEqual([]);
    expect(race.holds.slice(closing + 1).some(Boolean)).toBe(false);
  });

  it("never turns a car placed at rest in the approach zone before its stop into a stop", () => {
    const race = new Race();
    const noDriveIn = { visit: { driveIn: false, departed: false } };

    race.run(3, "circuit");
    race.run(2, "approach");
    replayStretch(race);

    // Straight out of the garage into the approach zone, at rest.
    race.step("approach", noDriveIn, { Speed: 0 });
    expect(race.slice.open).toBe(false);
    expect(race.slice.stallAfterReplay).toBe(false);
    race.run(3, "stall", noDriveIn, { Speed: 0 });
    race.run(2, "pitRoad");
    race.run(2, "exit");
    race.position = 8;
    race.run(SETTLE_TICKS + 1, "circuit");

    expect(race.events).toEqual([]);
  });

  it("continues a window whose car rolls down pit road at pit speed, and latches the stop it reaches", () => {
    const race = new Race();
    const noDriveIn = { visit: { driveIn: false, departed: false } };

    race.run(3, "circuit");
    race.run(2, "approach");
    race.step("pitRoad");
    replayStretch(race);
    race.step("pitRoad", noDriveIn, { Speed: 16 });
    expect(race.slice.open).toBe(true);
    race.step("pitRoad", noDriveIn, { Speed: 12 });
    race.run(4, "stall", noDriveIn, { Speed: 0 });
    race.run(2, "pitRoad");
    race.run(2, "exit");
    race.position = 8;
    race.run(SETTLE_TICKS + 1, "circuit");

    expect(race.published).toEqual([{ previousPosition: 5, position: 8, isMultiClass: false }]);
  });

  it("never reads a missing Speed as a drive down the lane: the stall reached next is no stop", () => {
    const race = new Race();
    const noDriveIn = { visit: { driveIn: false, departed: false } };

    race.run(3, "circuit");
    race.run(2, "approach");
    replayStretch(race);
    race.step("approach", noDriveIn);
    expect(race.slice.open).toBe(true);
    expect(race.slice.stallAfterReplay).toBe(false);
    race.run(3, "stall", noDriveIn);
    race.run(2, "pitRoad");
    race.run(2, "exit");
    race.position = 8;
    race.run(SETTLE_TICKS + 1, "circuit");

    expect(race.events).toEqual([]);
  });

  it("never reads a missing or non-finite Speed as standing still (#574)", () => {
    for (const speed of [undefined, Number.NaN]) {
      const race = new Race();

      race.run(3, "circuit");
      race.run(2, "pitRoad");
      race.run(3, "stall");
      race.step("pitRoad");
      replayStretch(race);
      race.step("pitRoad", {}, { Speed: speed });

      expect(race.slice.open).toBe(true);
    }
  });

  it("still never counts a drive-through back from a glance on pit road: it never reaches the box", () => {
    const race = new Race();

    race.run(3, "circuit");
    race.run(2, "approach");
    race.step("pitRoad");
    replayStretch(race);
    race.run(6, "pitRoad", { visit: { driveIn: false, departed: false } });
    race.run(2, "exit");
    race.position = 8;
    race.run(SETTLE_TICKS + 1, "circuit");

    expect(race.events).toEqual([]);
  });

  it("abandons it when the stall visit cannot be read on that tick either", () => {
    const race = new Race();

    race.run(3, "circuit");
    race.run(2, "pitRoad");
    race.run(3, "stall");
    replayStretch(race);
    race.step("stall", { visit: null });
    race.run(2, "exit");
    race.run(SETTLE_TICKS + 1, "circuit");

    expect(race.events).toEqual([]);
  });

  it("continues a window whose car is moving on the circuit, and publishes on time", () => {
    const race = new Race();
    const blend = driveStopToBlendLine(race, 8);

    race.run(2, "circuit");
    replayStretch(race);

    // The clock moved on 20 ticks' worth during the stretch: the reading is
    // due on the first live tick at least 10 s after the blend line.
    const dueAt = race.slice.rejoinedAt! + PIT_STOP_POSITION_SETTLE_MS;

    while (race.now < dueAt) {
      race.step("circuit");
      expect(race.events).toEqual([]);
    }

    race.step("circuit");
    expect(race.published).toEqual([{ previousPosition: 5, position: 8, isMultiClass: false }]);
    expect(race.events[0]!.tick).toBeGreaterThan(blend);
  });

  it("continues a window whose car is moving in the pit lane", () => {
    const race = new Race();

    race.run(3, "circuit");
    race.run(2, "pitRoad");
    race.run(3, "stall");
    race.step("pitRoad");
    replayStretch(race);
    race.run(2, "pitRoad");
    race.run(2, "exit");
    race.position = 7;
    race.run(SETTLE_TICKS + 1, "circuit");

    expect(race.published).toEqual([{ previousPosition: 5, position: 7, isMultiClass: false }]);
  });

  it("decides on the first live tick only", () => {
    const race = new Race();

    race.run(3, "circuit");
    race.run(2, "pitRoad");
    race.run(3, "stall");
    race.step("pitRoad");
    replayStretch(race);
    race.step("pitRoad");
    // A second stall visit later in the same window, read before the drive-in
    // latch catches up, is not a garage exit.
    race.step("stall", { visit: { driveIn: false, departed: false } });
    race.run(2, "exit");
    race.run(SETTLE_TICKS + 1, "circuit");

    expect(race.published).toHaveLength(1);
  });

  it("never opens a window for a car the garage placed in its box with none open", () => {
    const race = new Race();

    race.run(3, "circuit");
    replayStretch(race);
    race.run(3, "stall", { visit: { driveIn: false, departed: false } });
    race.run(2, "pitRoad");
    race.run(2, "exit");
    race.run(SETTLE_TICKS + 1, "circuit");

    expect(race.holds.some(Boolean)).toBe(false);
    expect(race.events).toEqual([]);
  });

  it("keeps every field of the slice across the wipe but the two it resets", () => {
    const slice: PitStopPositionState = {
      open: true,
      lastTickRacing: true,
      lastRacingPosition: 4,
      lastRacingClassPosition: 2,
      entryPosition: 5,
      entryClassPosition: 3,
      stopped: true,
      rejoinedAt: 123,
      firstTickAfterReplay: false,
      stallAfterReplay: true,
    };

    expect(resetPitStopPositionForReplay(slice)).toEqual({
      ...slice,
      lastTickRacing: false,
      firstTickAfterReplay: true,
    });
  });
});

describe("keepPitStopPositionAcrossReplay", () => {
  const open: PitStopPositionState = {
    ...createPitStopPositionState(),
    open: true,
    lastTickRacing: true,
    lastRacingPosition: 8,
    entryPosition: 5,
    stopped: true,
    rejoinedAt: 123,
  };

  it("closes an open window when the order holds a car at its last known score: the wipe recreates that memory", () => {
    expect(keepPitStopPositionAcrossReplay(open, true)).toEqual(createPitStopPositionState());
  });

  it("keeps an open window as the wipe does when the order holds none", () => {
    expect(keepPitStopPositionAcrossReplay(open, false)).toEqual(resetPitStopPositionForReplay(open));
  });

  it("keeps a closed slice as the wipe does, whatever the order holds", () => {
    const closed: PitStopPositionState = {
      ...createPitStopPositionState(),
      lastTickRacing: true,
      lastRacingPosition: 4,
    };

    expect(keepPitStopPositionAcrossReplay(closed, true)).toEqual(resetPitStopPositionForReplay(closed));
  });
});

describe("PIT_STOP_POSITION_EVENTS", () => {
  it("declares the one event the diff emits", () => {
    expect(PIT_STOP_POSITION_EVENTS).toEqual(["position.pitStopSettled"]);
  });
});
