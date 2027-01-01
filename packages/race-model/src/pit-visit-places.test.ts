import { describe, expect, it } from "vitest";

import { comparePitVisitPlaces, type PitVisitPlacesInput, type PitVisitRival } from "./pit-visit-places.js";

const CLASS = 10;
const OTHER_CLASS = 20;

/** A rival of the player's class, behind at the start and followed throughout, now at `placeNow`. */
function behind(placeNow: number, overrides: Partial<PitVisitRival> = {}): PitVisitRival {
  return {
    wasBehind: true,
    classBefore: CLASS,
    classNow: CLASS,
    placeNow,
    sameEntrant: true,
    followed: true,
    ...overrides,
  };
}

function ahead(placeNow: number, overrides: Partial<PitVisitRival> = {}): PitVisitRival {
  return behind(placeNow, { wasBehind: false, ...overrides });
}

/** The player at P5, before and after. */
function compare(rivals: PitVisitRival[], overrides: Partial<PitVisitPlacesInput> = {}) {
  return comparePitVisitPlaces({
    playerPlace: 5,
    playerClassBefore: CLASS,
    playerClassNow: CLASS,
    isMultiClass: false,
    rivals,
    ...overrides,
  });
}

describe("comparePitVisitPlaces: the places lost", () => {
  it("is zero, with every car behind counted, when nobody passed", () => {
    expect(compare([ahead(4), behind(6), behind(7)])).toEqual({
      placesLost: 0,
      lost: 0,
      gained: 0,
      carsBehindCounted: 2,
      carsBehindUncounted: 0,
    });
  });

  it("is zero when one car passed and one was passed", () => {
    expect(compare([ahead(6), behind(4)])).toEqual({
      placesLost: 0,
      lost: 1,
      gained: 1,
      carsBehindCounted: 1,
      carsBehindUncounted: 0,
    });
  });

  it("is negative for a net gain", () => {
    expect(compare([ahead(6), ahead(7), behind(4)]).placesLost).toBe(-1);
  });

  it("compares any number as a class, a negative one included", () => {
    expect(compare([behind(4, { classNow: -1 })], { playerClassNow: -1, isMultiClass: true }).placesLost).toBe(1);
  });

  it("compares a car with no class in a single-class race, and leaves it out of a multi-class one", () => {
    const rivals = [behind(4, { classNow: null })];

    expect(compare(rivals).placesLost).toBe(1);
    expect(compare(rivals, { isMultiClass: true }).placesLost).toBe(0);
  });

  it("leaves out a car of a differing class whatever the session says", () => {
    expect(compare([behind(4, { classNow: OTHER_CLASS })]).placesLost).toBe(0);
  });
});

describe("comparePitVisitPlaces: how much a zero is worth", () => {
  const counts = (rivals: PitVisitRival[], overrides: Partial<PitVisitPlacesInput> = {}) => {
    const { carsBehindCounted, carsBehindUncounted } = compare(rivals, overrides);

    return [carsBehindCounted, carsBehindUncounted];
  };

  it("counts nobody when nobody was behind, whatever became of the cars ahead", () => {
    expect(counts([ahead(4), ahead(3, { followed: false }), ahead(2, { sameEntrant: null })])).toEqual([0, 0]);
  });

  it.each<[string, Partial<PitVisitRival>]>([
    ["was lost sight of in a replay", { followed: false }],
    ["can't be told from another entrant", { sameEntrant: null }],
    ["had no class before", { classBefore: null }],
    ["had a negative class before", { classBefore: -1 }],
    ["has no class now", { classNow: null }],
    ["has a negative class now", { classNow: -1 }],
    ["has another class than before", { classNow: OTHER_CLASS }],
  ])("does not count a car that %s, in a single-class and a multi-class race", (_why, overrides) => {
    for (const isMultiClass of [false, true]) {
      expect(counts([behind(6), behind(4, overrides)], { isMultiClass })).toEqual([1, 1]);
    }
  });

  it.each<[string, Partial<PitVisitRival>]>([
    ["has no place any more", { placeNow: 0 }],
    ["gave its slot to somebody else", { sameEntrant: false }],
    ["has no place any more and was lost sight of", { placeNow: 0, followed: false }],
  ])("has a car that %s in neither number", (_why, overrides) => {
    expect(counts([behind(6), behind(4, overrides)])).toEqual([1, 0]);
  });

  it("has a car of another class in neither number in a multi-class race, lost sight of or not", () => {
    const other = { classBefore: OTHER_CLASS, classNow: OTHER_CLASS };

    expect(
      counts([behind(6), behind(4, other), behind(3, { ...other, followed: false })], { isMultiClass: true }),
    ).toEqual([1, 0]);
  });

  it("judges another class by the class before, never by the one now", () => {
    const gone = { classBefore: OTHER_CLASS, classNow: -1 };

    expect(counts([behind(6), behind(4, gone)], { isMultiClass: true })).toEqual([1, 0]);
  });

  it("does not count a car when the player's own class can't be read", () => {
    expect(counts([behind(4)], { playerClassBefore: null, isMultiClass: true })).toEqual([0, 1]);
    expect(counts([behind(4)], { playerClassNow: -1, isMultiClass: true })).toEqual([0, 1]);
  });

  it("has a car that lost its class or its name but is still behind in neither number: it left the race", () => {
    for (const overrides of [{ classNow: -1 }, { classBefore: -1, classNow: -1 }, { sameEntrant: null }]) {
      expect(counts([behind(6), behind(7, overrides)])).toEqual([1, 0]);
    }
  });

  it("does not count a car lost sight of, though it reads as behind", () => {
    expect(counts([behind(6), behind(7, { followed: false })])).toEqual([1, 1]);
  });
});
