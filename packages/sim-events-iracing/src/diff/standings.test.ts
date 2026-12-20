import type { TelemetryData } from "@iracedeck/iracing-sdk";
import { describe, expect, it } from "vitest";

import {
  carProgressThisTick,
  classScreenMiss,
  isClassId,
  playerClassPosition,
  playerLiveStanding,
  type PlayerStanding,
  resolvePlayerStanding,
  resolveStanding,
  SAME_LAP_SPAN,
  type Standing,
  standingPosition,
  starterOrder,
  startingSlot,
} from "./standings.js";
import type { StartGridView } from "./start-grid.js";

const PLAYER = 0;

type Field = {
  CarIdxClass?: Array<number | undefined>;
  CarIdxLapCompleted?: number[];
  CarIdxLapDistPct?: number[];
};

/**
 * Five cars, the player (carIdx 0) P3 overall. Overall ranks by carIdx are
 * `[3, 1, 2, 4, 5]`. In the multi-class split, class 100 holds the player and
 * carIdx 2 and 3 (class ranks: carIdx 2 → 1, player → 2, carIdx 3 → 3); class
 * 200 holds carIdx 1 and 4.
 */
const POSITIONS = [3, 1, 2, 4, 5];
const MULTI_CLASSES = [100, 200, 100, 100, 200];
const ONE_CLASS = [100, 100, 100, 100, 100];

/** Every car on lap 10, all within one lap of the player's 10.5; `null` classes leave out `CarIdxClass`. */
function makeField(classes: Array<number | undefined> | null = ONE_CLASS): Field {
  return {
    ...(classes !== null ? { CarIdxClass: classes.slice() } : {}),
    CarIdxLapCompleted: [10, 10, 10, 10, 10],
    CarIdxLapDistPct: [0.5, 0.9, 0.7, 0.4, 0.2],
  };
}

function tel(field: Field): TelemetryData {
  return field as unknown as TelemetryData;
}

/** `resolveStanding` the way the callers drive it: the player resolved from the same tick. */
function standing(field: Field, carIdx: number, isMultiClass: boolean, positions: number[] = POSITIONS): Standing {
  const player = resolvePlayerStanding(tel(field), positions, PLAYER, isMultiClass);

  return resolveStanding(tel(field), positions, player, PLAYER, carIdx, isMultiClass);
}

describe("SAME_LAP_SPAN", () => {
  it("is one full lap", () => {
    expect(SAME_LAP_SPAN).toBe(1.0);
  });
});

describe("standingPosition", () => {
  it.each([
    { name: "multi-class reads class space", classes: MULTI_CLASSES, carIdx: 3, multi: true, want: 3 },
    { name: "multi-class: the player's class rank", classes: MULTI_CLASSES, carIdx: PLAYER, multi: true, want: 2 },
    {
      name: "multi-class: an other-class car ranks in its own class",
      classes: MULTI_CLASSES,
      carIdx: 4,
      multi: true,
      want: 2,
    },
    { name: "single-class reads the overall rank", classes: MULTI_CLASSES, carIdx: 3, multi: false, want: 4 },
    { name: "single-class needs no CarIdxClass", classes: undefined, carIdx: 3, multi: false, want: 4 },
    { name: "multi-class without CarIdxClass is unresolved", classes: undefined, carIdx: 3, multi: true, want: 0 },
    { name: "a car outside the order is unresolved", classes: ONE_CLASS, carIdx: 9, multi: false, want: 0 },
  ])("$name", ({ classes, carIdx, multi, want }) => {
    expect(standingPosition(POSITIONS, classes as number[] | undefined, carIdx, multi)).toBe(want);
  });
});

describe("carProgressThisTick", () => {
  describe("without readings: the plain sum (the fallback)", () => {
    it("is CarIdxLapCompleted + CarIdxLapDistPct", () => {
      expect(carProgressThisTick(tel(makeField()), 2)).toBeCloseTo(10.7);
      expect(carProgressThisTick(tel(makeField()), 2, null)).toBeCloseTo(10.7);
    });

    it("reads a car on its first lap at the line as 0, not as missing", () => {
      expect(carProgressThisTick(tel({ CarIdxLapCompleted: [0], CarIdxLapDistPct: [0] }), 0)).toBe(0);
    });

    it("takes a fraction a hair below zero as the line (#1742, decision 6)", () => {
      expect(carProgressThisTick(tel({ CarIdxLapCompleted: [7], CarIdxLapDistPct: [-0.00004] }), 0)).toBeCloseTo(
        6.99996,
      );
    });

    it.each([
      { name: "no CarIdxLapCompleted array", field: { CarIdxLapDistPct: [0.5] } },
      { name: "no CarIdxLapDistPct array", field: { CarIdxLapCompleted: [10] } },
      { name: "a missing CarIdxLapCompleted entry", field: { CarIdxLapCompleted: [], CarIdxLapDistPct: [0.5] } },
      { name: "a missing CarIdxLapDistPct entry", field: { CarIdxLapCompleted: [10], CarIdxLapDistPct: [] } },
      { name: "a negative CarIdxLapCompleted", field: { CarIdxLapCompleted: [-1], CarIdxLapDistPct: [0.5] } },
      { name: "the out-of-world -1 fraction", field: { CarIdxLapCompleted: [10], CarIdxLapDistPct: [-1] } },
      { name: "a NaN CarIdxLapCompleted", field: { CarIdxLapCompleted: [NaN], CarIdxLapDistPct: [0.5] } },
      { name: "a NaN CarIdxLapDistPct", field: { CarIdxLapCompleted: [10], CarIdxLapDistPct: [NaN] } },
    ])("is null for $name", ({ field }) => {
      expect(carProgressThisTick(tel(field), 0)).toBeNull();
    });
  });

  describe("with readings: the car's reading, whatever the arrays say", () => {
    it("is the reading, not the plain sum", () => {
      // The plain sum reads 10.7; the line step read the car at 9.7.
      expect(carProgressThisTick(tel(makeField()), 2, [10.5, 10.9, 9.7, 10.4, 10.2])).toBe(9.7);
    });

    it("is null for a car with no reading this tick, though its arrays look valid", () => {
      expect(carProgressThisTick(tel(makeField()), 2, [10.5, 10.9, null, 10.4, 10.2])).toBeNull();
    });

    it("is null for an index past the readings and for a non-finite reading", () => {
      expect(carProgressThisTick(tel(makeField()), 4, [10.5, 10.9])).toBeNull();
      expect(carProgressThisTick(tel(makeField()), 0, [NaN])).toBeNull();
    });
  });
});

describe("resolvePlayerStanding", () => {
  it("multi-class: the player's class position and lap progress", () => {
    expect(resolvePlayerStanding(tel(makeField(MULTI_CLASSES)), POSITIONS, PLAYER, true)).toEqual({
      pos: 2,
      progress: 10.5,
    });
  });

  it("single-class: the player's overall position", () => {
    expect(resolvePlayerStanding(tel(makeField(MULTI_CLASSES)), POSITIONS, PLAYER, false)).toEqual({
      pos: 3,
      progress: 10.5,
    });
  });

  it("an unresolved position reads 0", () => {
    expect(resolvePlayerStanding(tel(makeField(null)), POSITIONS, PLAYER, true).pos).toBe(0);
    expect(resolvePlayerStanding(tel(makeField()), [0, 1, 2, 3, 4], PLAYER, false).pos).toBe(0);
  });

  it("an unreadable lap progress reads null, never 0", () => {
    const field = makeField();
    field.CarIdxLapDistPct = [];

    expect(resolvePlayerStanding(tel(field), POSITIONS, PLAYER, false)).toEqual({ pos: 3, progress: null });
  });
});

describe("resolveStanding", () => {
  type Case = {
    name: string;
    field: Field;
    carIdx: number;
    multi: boolean;
    positions?: number[];
    want: Standing;
  };

  /** A field edited in place, for the one-off reading a case needs. */
  function edit(field: Field, change: (f: Field) => void): Field {
    change(field);

    return field;
  }

  const cases: Case[] = [
    // 1. Class.
    {
      name: "multi-class: the car's unreadable class misses at the class step, before any position",
      field: edit(makeField(MULTI_CLASSES), (f) => (f.CarIdxClass![3] = undefined)),
      carIdx: 3,
      multi: true,
      want: { reason: "class-unreadable", carPos: 0, playerPos: 0 },
    },
    {
      name: "multi-class: the player's unreadable class misses",
      field: edit(makeField(MULTI_CLASSES), (f) => (f.CarIdxClass![PLAYER] = undefined)),
      carIdx: 3,
      multi: true,
      want: { reason: "class-unreadable", carPos: 0, playerPos: 0 },
    },
    {
      name: "multi-class: no CarIdxClass at all misses as unreadable",
      field: makeField(null),
      carIdx: 3,
      multi: true,
      want: { reason: "class-unreadable", carPos: 0, playerPos: 0 },
    },
    {
      name: "multi-class: a readable different class misses",
      field: makeField(MULTI_CLASSES),
      carIdx: 4,
      multi: true,
      want: { reason: "different-class", carPos: 0, playerPos: 0 },
    },
    {
      name: "a readable different class misses while the session does not read multi-class",
      field: makeField(MULTI_CLASSES),
      carIdx: 1,
      multi: false,
      want: { reason: "different-class", carPos: 0, playerPos: 0 },
    },
    {
      name: "single-class with no CarIdxClass qualifies",
      field: makeField(null),
      carIdx: 3,
      multi: false,
      want: { reason: null, carPos: 4, playerPos: 3, placesAhead: -1 },
    },
    {
      name: "single-class with one unreadable class qualifies",
      field: edit(makeField(), (f) => (f.CarIdxClass![3] = undefined)),
      carIdx: 3,
      multi: false,
      want: { reason: null, carPos: 4, playerPos: 3, placesAhead: -1 },
    },
    // 2. Positions.
    {
      name: "an unresolved car position misses, carrying the player's",
      field: makeField(),
      carIdx: 3,
      multi: false,
      positions: [3, 1, 2, 0, 5],
      want: { reason: "position-unresolved", carPos: 0, playerPos: 3 },
    },
    {
      name: "an unresolved player position misses, carrying the car's",
      field: makeField(),
      carIdx: 3,
      multi: false,
      positions: [0, 1, 2, 4, 5],
      want: { reason: "position-unresolved", carPos: 4, playerPos: 0 },
    },
    {
      name: "an unresolved position misses before an unreadable player progress",
      field: edit(makeField(), (f) => (f.CarIdxLapDistPct![PLAYER] = -1)),
      carIdx: 3,
      multi: false,
      positions: [3, 1, 2, 0, 5],
      want: { reason: "position-unresolved", carPos: 0, playerPos: 3 },
    },
    // 3. Player progress.
    {
      name: "a missing player distance misses as player-progress-unreadable, never read as 0",
      field: edit(makeField(), (f) => {
        f.CarIdxLapDistPct = [];
        f.CarIdxLapDistPct[3] = 0.4;
      }),
      carIdx: 3,
      multi: false,
      want: { reason: "player-progress-unreadable", carPos: 4, playerPos: 3 },
    },
    {
      name: "a negative player lap count misses as player-progress-unreadable",
      field: edit(makeField(), (f) => (f.CarIdxLapCompleted![PLAYER] = -1)),
      carIdx: 3,
      multi: false,
      want: { reason: "player-progress-unreadable", carPos: 4, playerPos: 3 },
    },
    // 4. Car progress.
    {
      name: "an unreadable car progress misses as car-progress-unreadable",
      field: edit(makeField(), (f) => (f.CarIdxLapDistPct![3] = -1)),
      carIdx: 3,
      multi: false,
      want: { reason: "car-progress-unreadable", carPos: 4, playerPos: 3 },
    },
    {
      name: "a missing car lap count misses as car-progress-unreadable, never read as 0",
      field: edit(makeField(), (f) => (f.CarIdxLapCompleted = [10, 10, 10])),
      carIdx: 3,
      multi: false,
      want: { reason: "car-progress-unreadable", carPos: 4, playerPos: 3 },
    },
    // 5. Same lap.
    {
      name: "a lapped car misses as different-lap",
      field: edit(makeField(), (f) => (f.CarIdxLapCompleted![3] = 9)),
      carIdx: 3,
      multi: false,
      want: { reason: "different-lap", carPos: 4, playerPos: 3 },
    },
    {
      name: "a gap of 0.999 laps is the same lap",
      field: { CarIdxLapCompleted: [10, 10, 10, 10, 10], CarIdxLapDistPct: [0, 0.9, 0.7, 0.999, 0.2] },
      carIdx: 3,
      multi: false,
      want: { reason: null, carPos: 4, playerPos: 3, placesAhead: -1 },
    },
    {
      name: "a gap of exactly 1.0 lap is a different lap",
      field: { CarIdxLapCompleted: [10, 10, 10, 11, 10], CarIdxLapDistPct: [0, 0.9, 0.7, 0, 0.2] },
      carIdx: 3,
      multi: false,
      want: { reason: "different-lap", carPos: 4, playerPos: 3 },
    },
    {
      name: "a pair straddling the S/F line is the same lap",
      field: { CarIdxLapCompleted: [5, 10, 10, 4, 10], CarIdxLapDistPct: [0.01, 0.9, 0.7, 0.98, 0.2] },
      carIdx: 3,
      multi: false,
      want: { reason: null, carPos: 4, playerPos: 3, placesAhead: -1 },
    },
    // Placed: the sign and the projection.
    {
      name: "a car ahead reads a positive placesAhead",
      field: makeField(),
      carIdx: 1,
      multi: false,
      want: { reason: null, carPos: 1, playerPos: 3, placesAhead: 2 },
    },
    {
      name: "a car behind reads a negative placesAhead",
      field: makeField(),
      carIdx: 4,
      multi: false,
      want: { reason: null, carPos: 5, playerPos: 3, placesAhead: -2 },
    },
    {
      name: "multi-class ranks in class space",
      field: makeField(MULTI_CLASSES),
      carIdx: 2,
      multi: true,
      want: { reason: null, carPos: 1, playerPos: 2, placesAhead: 1 },
    },
    {
      name: "single-class ranks in overall space",
      field: makeField(),
      carIdx: 2,
      multi: false,
      want: { reason: null, carPos: 2, playerPos: 3, placesAhead: 1 },
    },
  ];

  it.each(cases)("$name", ({ field, carIdx, multi, positions, want }) => {
    expect(standing(field, carIdx, multi, positions)).toEqual(want);
  });

  describe("the tick's line readings (#1742, decisions 2 and 7)", () => {
    // The player is just short of the line at 6.995. Car 3 is 0.0049 lap
    // ahead of them at 6.9999, on a tick its counter steps before its
    // fraction wraps: the arrays read lap 7 at 0.9999, a plain sum of 7.9999.
    const atTheLine = (): Field => ({
      CarIdxClass: ONE_CLASS.slice(),
      CarIdxLapCompleted: [6, 10, 10, 7, 10],
      CarIdxLapDistPct: [0.995, 0.9, 0.7, 0.9999, 0.2],
    });
    const readings = [6.995, 10.9, 10.7, 6.9999, 10.2];

    it("places a car whose counter leads at the line on the player's lap", () => {
      const player = resolvePlayerStanding(tel(atTheLine()), POSITIONS, PLAYER, false, readings);

      expect(resolveStanding(tel(atTheLine()), POSITIONS, player, PLAYER, 3, false, readings)).toEqual({
        reason: null,
        carPos: 4,
        playerPos: 3,
        placesAhead: -1,
      });
    });

    it("positive control: the plain sum reads the same car a lap apart", () => {
      expect(standing(atTheLine(), 3, false)).toEqual({ reason: "different-lap", carPos: 4, playerPos: 3 });
    });

    it("the player's progress is their reading", () => {
      expect(resolvePlayerStanding(tel(makeField()), POSITIONS, PLAYER, false, [9.25])).toEqual({
        pos: 3,
        progress: 9.25,
      });
    });

    it("a car with no reading this tick is car-progress-unreadable, though its arrays look valid", () => {
      const player = resolvePlayerStanding(tel(makeField()), POSITIONS, PLAYER, false, [10.5, 10.9, 10.7, null, 10.2]);

      expect(
        resolveStanding(tel(makeField()), POSITIONS, player, PLAYER, 3, false, [10.5, 10.9, 10.7, null, 10.2]),
      ).toEqual({ reason: "car-progress-unreadable", carPos: 4, playerPos: 3 });
    });
  });

  it("reads the player only through the standing it is handed", () => {
    const player: PlayerStanding = { pos: 5, progress: 10.4 };

    expect(resolveStanding(tel(makeField()), POSITIONS, player, PLAYER, 3, false)).toEqual({
      reason: null,
      carPos: 4,
      playerPos: 5,
      placesAhead: 1,
    });
  });
});

describe("classScreenMiss", () => {
  it.each([
    {
      name: "multi-class: the car's class unreadable",
      classes: [100, undefined],
      multi: true,
      want: "class-unreadable",
    },
    {
      name: "multi-class: the player's class unreadable",
      classes: [undefined, 100],
      multi: true,
      want: "class-unreadable",
    },
    { name: "multi-class: no CarIdxClass at all", classes: undefined, multi: true, want: "class-unreadable" },
    { name: "multi-class: a different class", classes: [100, 200], multi: true, want: "different-class" },
    { name: "single-class: a readable different class", classes: [100, 200], multi: false, want: "different-class" },
    { name: "multi-class: the same class passes", classes: [100, 100], multi: true, want: null },
    { name: "single-class: the same class passes", classes: [100, 100], multi: false, want: null },
    { name: "single-class: no CarIdxClass passes", classes: undefined, multi: false, want: null },
    { name: "single-class: an unreadable class passes", classes: [100, undefined], multi: false, want: null },
  ])("$name", ({ classes, multi, want }) => {
    expect(classScreenMiss(classes as number[] | undefined, 0, 1, multi)).toBe(want);
  });

  it("is the screen resolveStanding applies, miss for miss", () => {
    // Every class case resolveStanding names, read back through the screen alone.
    for (const [classes, multi] of [
      [MULTI_CLASSES, true],
      [MULTI_CLASSES, false],
      [[100, 200, undefined, 100, 200], true],
      [null, true],
      [null, false],
    ] as const) {
      const field = makeField(classes === null ? null : [...classes]);

      for (let carIdx = 1; carIdx < POSITIONS.length; carIdx++) {
        const miss = classScreenMiss(field.CarIdxClass as number[] | undefined, PLAYER, carIdx, multi);
        const { reason } = standing(field, carIdx, multi);

        if (miss !== null) expect(reason, `car ${carIdx}`).toBe(miss);
        else expect(["class-unreadable", "different-class"], `car ${carIdx}`).not.toContain(reason);
      }
    }
  });
});

describe("startingSlot", () => {
  /**
   * An eight-car grid, the player (carIdx 0) fifth: grid ranks by carIdx
   * `[5, 1, 2, 3, 4, 6, 7, 8]`. Class 100 holds the player and carIdx 2, 4, 6;
   * class 200 holds carIdx 1, 3, 5, 7.
   */
  const GRID = [5, 1, 2, 3, 4, 6, 7, 8];
  const CLASSES = [100, 200, 100, 200, 100, 200, 100, 200];

  function view(nonStarters: number[] = [], grid: number[] = GRID): StartGridView {
    return { grid, starters: grid.map((rank, carIdx) => rank > 0 && !nonStarters.includes(carIdx)) };
  }

  it("starterOrder keeps the starters' grid ranks and reads every non-starter as 0", () => {
    expect(starterOrder(view([2, 6]))).toEqual([5, 1, 0, 3, 4, 6, 0, 8]);
  });

  it("counts every car ahead when every car starts", () => {
    expect(startingSlot(view(), CLASSES, PLAYER)).toEqual({ overall: 5, class: 3 });
  });

  it("does not count a same-class non-starter ahead, overall or in class", () => {
    expect(startingSlot(view([2]), CLASSES, PLAYER)).toEqual({ overall: 4, class: 2 });
  });

  it("does not count an other-class non-starter ahead overall, and leaves the class slot alone", () => {
    expect(startingSlot(view([3]), CLASSES, PLAYER)).toEqual({ overall: 4, class: 3 });
  });

  it("is unmoved by non-starters behind, of either class", () => {
    expect(startingSlot(view([5, 6]), CLASSES, PLAYER)).toEqual({ overall: 5, class: 3 });
  });

  it("counts non-starters ahead and behind together", () => {
    expect(startingSlot(view([1, 2, 6, 7]), CLASSES, PLAYER)).toEqual({ overall: 3, class: 2 });
  });

  it("reads class 0, keeping the overall slot, when the player's class is the sim's no-class -1", () => {
    const classes = CLASSES.map((c, i) => (i === PLAYER ? -1 : c));

    expect(startingSlot(view(), classes, PLAYER)).toEqual({ overall: 5, class: 0 });
  });

  it("counts starters, not ranks, across a hole in the grid", () => {
    // carIdx 3's slot is empty (an unusable grid entry): the player is fourth.
    const grid = [5, 1, 2, 0, 4, 6, 7, 8];

    expect(startingSlot(view([], grid), CLASSES, PLAYER)).toEqual({ overall: 4, class: 3 });
  });

  it("is null for a player who does not start", () => {
    expect(startingSlot(view([PLAYER]), CLASSES, PLAYER)).toBeNull();
  });

  it("is null for a player off the grid", () => {
    expect(startingSlot(view(), CLASSES, 12)).toBeNull();
    expect(startingSlot(view(), CLASSES, -1)).toBeNull();
  });

  it("is null without a view", () => {
    expect(startingSlot(null, CLASSES, PLAYER)).toBeNull();
  });

  it("answers class 0, as classPositionFromOrder does, when classes are unreadable", () => {
    expect(startingSlot(view([2]), undefined, PLAYER)).toEqual({ overall: 4, class: 0 });

    const noPlayerClass = [undefined, ...CLASSES.slice(1)] as unknown as number[];

    expect(startingSlot(view([2]), noPlayerClass, PLAYER)).toEqual({ overall: 4, class: 0 });
  });
});

describe("playerClassPosition", () => {
  // Overall ranks by carIdx: player (0) P3, carIdx 1 P1, carIdx 2 P2.
  const order = [3, 1, 2];

  it("projects the order into the player's class when the class is a class id", () => {
    // carIdx 2 shares the player's class and is ahead of them.
    expect(playerClassPosition(order, [100, 200, 100], PLAYER)).toBe(2);
  });

  it.each([
    ["the sim's -1 for no class", [-1, 200, -1]],
    ["a fractional class", [1.5, 200, 100]],
    ["no entry for the player", [undefined as unknown as number, 200, 100]],
  ])("reads 0 for %s", (_label, classes) => {
    expect(playerClassPosition(order, classes, PLAYER)).toBe(0);
  });

  it("reads 0 when CarIdxClass is missing", () => {
    expect(playerClassPosition(order, undefined, PLAYER)).toBe(0);
  });
});

describe("playerLiveStanding", () => {
  const order = [3, 1, 2];
  const classes = [100, 200, 100];

  it("is the overall rank in a single-class race, the class position beside it", () => {
    expect(playerLiveStanding(order, classes, PLAYER, false)).toEqual({ overall: 3, class: 2, effective: 3 });
  });

  it("is the class position in a multi-class race", () => {
    expect(playerLiveStanding(order, classes, PLAYER, true)).toEqual({ overall: 3, class: 2, effective: 2 });
  });

  it("never places the player in a class they have no id for", () => {
    expect(playerLiveStanding(order, [-1, 200, 100], PLAYER, true)).toEqual({ overall: 3, class: 0, effective: 0 });
    // The raw projection ranks the player first among the cars on -1, a false class P1.
    expect(standingPosition(order, [-1, 200, 100], PLAYER, true)).toBe(1);
  });

  it("reads 0 for an unranked or unknown player", () => {
    expect(playerLiveStanding([0, 1, 2], classes, PLAYER, false)).toEqual({ overall: 0, class: 0, effective: 0 });
    expect(playerLiveStanding(order, classes, -1, false)).toEqual({ overall: 0, class: 0, effective: 0 });
  });
});

describe("isClassId", () => {
  it.each([
    [0, true],
    [10, true],
    [-1, false],
    [1.5, false],
    [Number.NaN, false],
    [undefined, false],
    ["10", false],
  ])("reads %s as %s", (value, expected) => {
    expect(isClassId(value)).toBe(expected);
  });
});
