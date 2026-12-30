import { describe, expect, it } from "vitest";

import { NotedState } from "./noted-state.js";

interface Sample {
  readonly car: { readonly speed: number | null; readonly gear: number };
  readonly flags: readonly string[];
  readonly cars: readonly { readonly lap: number }[];
  readonly extra: { readonly [name: string]: number };
}

const sample = (changes: Partial<Sample> = {}): Sample => ({
  car: { speed: 50, gear: 3 },
  flags: ["yellow", "white"],
  cars: [{ lap: 1 }, { lap: 2 }],
  extra: { a: 1 },
  ...changes,
});

/** A reading of `state` in which `read` has read what it wanted. */
function noted(read: (ird: Sample) => unknown, state: Sample | null = sample()): NotedState<Sample> {
  const reading = new NotedState<Sample>(state);

  if (reading.reading) read(reading.reading);

  reading.close();

  return reading;
}

describe("NotedState", () => {
  it("reads as the state does", () => {
    const { reading } = new NotedState<Sample>(sample());

    expect(reading!.car.speed).toBe(50);
    expect(JSON.parse(JSON.stringify(reading))).toEqual(sample());
    expect({ ...reading!.car }).toEqual({ speed: 50, gear: 3 });
    expect([...reading!.flags]).toEqual(["yellow", "white"]);
    expect(Array.isArray(reading!.flags)).toBe(true);
    expect(reading!.flags.includes("white")).toBe(true);
    expect(reading!.cars.map(({ lap }) => lap)).toEqual([1, 2]);
    expect("a" in reading!.extra).toBe(true);
    expect(reading!.car).toBe(reading!.car);
    expect(new NotedState(null).reading).toBeNull();
  });

  it.each<[string, (ird: Sample) => unknown, Partial<Sample>, boolean]>([
    ["a value that was read and changed", (ird) => ird.car.speed, { car: { speed: 51, gear: 3 } }, false],
    ["a value that became null", (ird) => ird.car.speed, { car: { speed: null, gear: 3 } }, false],
    ["a value that was not read", (ird) => ird.car.speed, { car: { speed: 50, gear: 4 } }, true],
    ["a new object with the same values", (ird) => ird.car.speed, { car: { speed: 50, gear: 3 } }, true],
    ["a group passed by", (ird) => ird.car, { car: { speed: 51, gear: 4 } }, true],
    ["an item of a list that was walked", (ird) => [...ird.flags], { flags: ["yellow", "blue"] }, false],
    ["the length of a list", (ird) => ird.flags.length, { flags: ["yellow"] }, false],
    ["a list whose length alone was read", (ird) => ird.flags.length, { flags: ["blue", "red"] }, true],
    ["an item inside a list's object", (ird) => ird.cars.at(-1)?.lap, { cars: [{ lap: 1 }, { lap: 3 }] }, false],
    ["another item than the one read", (ird) => ird.cars[1].lap, { cars: [{ lap: 9 }, { lap: 2 }] }, true],
    ["a key that was added after a listing", (ird) => Object.keys(ird.extra), { extra: { a: 1, b: 2 } }, false],
    ["a value after a listing of keys alone", (ird) => Object.keys(ird.extra), { extra: { a: 2 } }, true],
    ["a key that was asked for and came", (ird) => "b" in ird.extra, { extra: { b: 1 } }, false],
    ["a value that was missing and came", (ird) => ird.extra.b, { extra: { a: 1, b: 2 } }, false],
    ["every value of an object that was copied", (ird) => ({ ...ird.car }), { car: { speed: 50, gear: 4 } }, false],
  ])("%s", (_label, read, changes, isSame) => {
    expect(noted(read).isSameIn(sample(changes))).toBe(isSame);
  });

  it("notes a key looked for on its own, there or not", () => {
    const looked = noted((ird) => Object.hasOwn(ird.extra, "b"));

    expect(looked.isSameIn(sample({ extra: { a: 2 } }))).toBe(true);
    expect(looked.isSameIn(sample({ extra: { a: 1, b: 2 } }))).toBe(false);
  });

  it("notes whether there was a state at all, whatever was read", () => {
    expect(noted(() => {}).isSameIn(null)).toBe(false);
    expect(noted(() => {}, null).isSameIn(sample())).toBe(false);
    expect(noted(() => {}, null).isSameIn(null)).toBe(true);
  });

  it("counts NaN as the same as NaN", () => {
    const state = sample({ extra: { a: NaN } });

    expect(noted((ird) => ird.extra.a, state).isSameIn(sample({ extra: { a: NaN } }))).toBe(true);
  });

  it("takes over what another reading asked, with its own answers", () => {
    const now = noted((ird) => ird.car.gear);

    now.adopt(noted((ird) => ird.car.speed, sample({ car: { speed: 10, gear: 3 } })));

    expect(now.isSameIn(sample({ car: { speed: 50, gear: 3 } }))).toBe(true);
    expect(now.isSameIn(sample({ car: { speed: 10, gear: 3 } }))).toBe(false);
  });

  it("notes a value whose reading throws, and never throws when asked about it", () => {
    const failing = {
      ...sample(),
      get car(): Sample["car"] {
        throw new Error("no telemetry");
      },
    };
    const working = noted((ird) => ird.car.speed);
    const failed = noted((ird) => expect(() => ird.car.speed).toThrow("no telemetry"), failing);

    expect(working.isSameIn(failing)).toBe(false);
    expect(
      failed.isSameIn({
        ...sample(),
        get car(): Sample["car"] {
          throw new Error("still none");
        },
      }),
    ).toBe(true);
    expect(failed.isSameIn(sample())).toBe(false);
  });

  it("refuses every read once closed, of a part taken out earlier too", () => {
    const reading = new NotedState<Sample>(sample());
    const { car, flags } = reading.reading!;

    reading.close();

    const message = "don't keep it";

    expect(() => reading.reading!.car).toThrow(message);
    expect(() => car.speed).toThrow(message);
    expect(() => [...flags]).toThrow(message);
    expect(() => Object.keys(car)).toThrow(message);
    expect(() => "speed" in car).toThrow(message);
    expect(() => Object.getOwnPropertyDescriptor(car, "speed")).toThrow(message);
  });

  it("can't be changed", () => {
    const { car } = new NotedState<Sample>(sample()).reading! as { car: { speed: number } };

    expect(() => (car.speed = 1)).toThrow("can't be changed");
    expect(() => delete (car as Partial<typeof car>).speed).toThrow("can't be changed");
    expect(() => Object.freeze(car)).toThrow("can't be changed");
  });
});
