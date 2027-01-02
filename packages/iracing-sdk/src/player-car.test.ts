import { describe, expect, it } from "vitest";

import { readPlayerCar, tireIndexOf, tireNameOf } from "./player-car.js";

const TIRES = [
  { TireIndex: 0, TireCompoundType: "Hard" },
  { TireIndex: 2, TireCompoundType: "Wet" },
];

const session = (driverInfo: Record<string, unknown>) => ({ DriverInfo: driverInfo });

describe("readPlayerCar", () => {
  it("reads the driver's own car, by car index and not by place in the list", () => {
    const Drivers = [
      { CarIdx: 7, CarPath: "bmw m4gt3" },
      { CarIdx: 3, CarPath: "mx5 mx52016", CarNumber: "07" },
    ];

    expect(
      readPlayerCar(
        session({ DriverCarIdx: 3, Drivers, DriverCarFuelMaxLtr: 45, DriverCarFuelKgPerLtr: 0.75, DriverTires: TIRES }),
      ),
    ).toEqual({
      number: "07",
      path: "mx5 mx52016",
      tankCapacity: 45,
      fuelDensity: 0.75,
      tires: [
        { index: 0, name: "Hard" },
        { index: 2, name: "Wet" },
      ],
    });
  });

  it("takes a series' limit on the fill into the tank", () => {
    const tank = (pct: unknown) =>
      readPlayerCar(session({ DriverCarFuelMaxLtr: 100, DriverCarMaxFuelPct: pct })).tankCapacity;

    expect(tank(0.5)).toBe(50);
    expect(tank(0)).toBe(100);
    expect(tank("0.5")).toBe(100);
  });

  it.each([null, {}, session({}), session({ DriverCarIdx: 0, Drivers: null, DriverTires: null })])(
    "knows nothing from %j",
    (sessionInfo) => {
      expect(readPlayerCar(sessionInfo)).toEqual({
        number: null,
        path: null,
        tankCapacity: null,
        fuelDensity: null,
        tires: [],
      });
    },
  );

  it("leaves out what is no number and no entry", () => {
    const car = readPlayerCar(
      session({
        DriverCarIdx: 0,
        Drivers: [null, { CarIdx: 0, CarPath: "" }],
        DriverCarFuelMaxLtr: 0,
        DriverCarFuelKgPerLtr: Number.NaN,
        DriverTires: [null, { TireCompoundType: "Soft" }],
      }),
    );

    expect(car).toEqual({ number: null, path: null, tankCapacity: null, fuelDensity: null, tires: [] });
  });
});

describe("a list of drivers that is none", () => {
  it("leaves the number and the path unknown and keeps the rest", () => {
    const car = readPlayerCar({ DriverInfo: { DriverCarIdx: 3, DriverCarFuelMaxLtr: 60, Drivers: {} } });

    expect(car).toMatchObject({ number: null, path: null, tankCapacity: 60 });
  });
});

describe("a car's tires", () => {
  it("each have a name of their own, also when iRacing gives two the same or one none", () => {
    const DriverTires = [
      { TireIndex: 0, TireCompoundType: "Hard" },
      { TireIndex: 1, TireCompoundType: "Hard" },
      { TireIndex: 2, TireCompoundType: "" },
    ];

    expect(readPlayerCar(session({ DriverTires })).tires.map(({ name }) => name)).toEqual(["Hard", "Hard 2", "Tire 3"]);
    expect(tireIndexOf(session({ DriverTires }), "Hard 2")).toBe(1);
  });

  it("have no made-up name that iRacing gives another of them", () => {
    const DriverTires = [
      { TireIndex: 0, TireCompoundType: "Dry" },
      { TireIndex: 1, TireCompoundType: "Dry" },
      { TireIndex: 2, TireCompoundType: "Dry 2" },
      { TireIndex: 3, TireCompoundType: "Dry 3" },
    ];

    expect(readPlayerCar(session({ DriverTires })).tires.map(({ name }) => name)).toEqual([
      "Dry",
      "Dry 4",
      "Dry 2",
      "Dry 3",
    ]);
  });

  it("are told apart by the sim's index, whatever their place in the list", () => {
    const car = readPlayerCar(session({ DriverTires: TIRES }));

    expect(tireNameOf(car, 2)).toBe("Wet");
    expect(tireNameOf(car, 1)).toBeNull();
    expect(tireNameOf(car, undefined)).toBeNull();
    expect(tireIndexOf(session({ DriverTires: TIRES }), "Wet")).toBe(2);
    expect(tireIndexOf(session({ DriverTires: TIRES }), "Soft")).toBeNull();
    expect(tireIndexOf(null, "Wet")).toBeNull();
  });
});
