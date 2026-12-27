import { describe, expect, it } from "vitest";

import {
  createFuelSection,
  foldFuelLap,
  FUEL_HISTORY_CAP,
  FUEL_LAP_DUPLICATE_WINDOW_MS,
  FUEL_SECTION_VERSION,
  type FuelCarIdentity,
  type FuelHistoryLap,
  fuelLapsOf,
  type FuelSection,
  isDuplicateFuelLap,
  isNewerFuelSection,
  normalizeFuelSection,
} from "./fuel-history.js";

const CAR: FuelCarIdentity = { carId: 67, carPath: "mx5 mx52016" };
const T0 = Date.parse("2026-12-25T12:00:00.000Z");

function lap(number: number, overrides: Partial<FuelHistoryLap> = {}): FuelHistoryLap {
  return {
    subSessionId: 900,
    sessionNum: 0,
    lap: number,
    endedAt: new Date(T0 + number * 65_000).toISOString(),
    sessionKind: "practice",
    fuelUsed: 1.2,
    lapTime: 65,
    ...overrides,
  };
}

function fold(laps: readonly FuelHistoryLap[], section?: FuelSection, car = CAR): FuelSection {
  return laps.reduce<FuelSection>((into, next) => {
    const result = foldFuelLap(into, car, next);

    return result.accepted ? result.section : into;
  }, section ?? createFuelSection());
}

describe("foldFuelLap", () => {
  it("adds a lap under its car, oldest first, and mutates nothing", () => {
    const before = fold([lap(3)]);
    const text = JSON.stringify(before);
    const after = fold([lap(1)], before);

    expect(fuelLapsOf(after, 67).map((l) => l.lap)).toEqual([1, 3]);
    expect(JSON.stringify(before)).toBe(text);
    expect(fuelLapsOf(after, 68)).toEqual([]);
    expect(fuelLapsOf(undefined, 67)).toEqual([]);
  });

  it("is idempotent, and two processes' laps end the same in either order", () => {
    const a = Array.from({ length: 15 }, (_, i) => lap(i * 2));
    const b = Array.from({ length: 15 }, (_, i) => lap(i * 2 + 1));
    const ab = fold([...a, ...b]);

    expect(fold([...b, ...a])).toEqual(ab);
    expect(fold([...a, ...b], ab)).toEqual(ab);
    expect(fuelLapsOf(ab, 67).map((l) => l.lap)).toEqual(Array.from({ length: FUEL_HISTORY_CAP }, (_, i) => i + 10));
  });

  it("refuses one lap recorded twice, and one older than a full car's laps", () => {
    const section = fold([lap(1)]);
    const twin = lap(1, { endedAt: new Date(T0 + 65_000 + 16).toISOString() });

    expect(foldFuelLap(section, CAR, twin)).toEqual({ accepted: false, reason: "duplicate" });

    const full = fold(Array.from({ length: FUEL_HISTORY_CAP }, (_, i) => lap(i + 10)));

    expect(foldFuelLap(full, CAR, lap(1))).toEqual({ accepted: false, reason: "stale" });
  });

  it("tells an offline session's lap 7 from last week's", () => {
    const lastWeek = lap(7, { subSessionId: 0, endedAt: "2026-12-18T12:00:00.000Z" });
    const today = lap(7, { subSessionId: 0 });

    expect(fuelLapsOf(fold([lastWeek, today]), 67)).toHaveLength(2);
    expect(isDuplicateFuelLap(today, { ...today, sessionNum: 1 })).toBe(false);
    expect(isDuplicateFuelLap(today, { ...today, subSessionId: 1 })).toBe(false);

    const windowLater = new Date(Date.parse(today.endedAt) + FUEL_LAP_DUPLICATE_WINDOW_MS).toISOString();

    expect(isDuplicateFuelLap(today, { ...today, endedAt: windowLater })).toBe(false);
  });

  it("keeps the history of a car the sim renamed, under its new name", () => {
    const renamed = fold([lap(2)], fold([lap(1)]), { carId: 67, carPath: "mx5 cup" });

    expect(renamed.cars["67"]).toMatchObject({ carPath: "mx5 cup" });
    expect(fuelLapsOf(renamed, 67)).toHaveLength(2);
  });

  it.each([
    ["no fuel used", { fuelUsed: 0 }],
    ["an infinite lap time", { lapTime: Infinity }],
    ["a time that is none", { endedAt: "yesterday" }],
    ["a negative lap", { lap: -1 }],
    ["a session kind that is no string", { sessionKind: 3 as unknown as string }],
  ])("refuses a lap with %s", (_label, overrides) => {
    expect(foldFuelLap(undefined, CAR, lap(1, overrides))).toEqual({ accepted: false, reason: "invalid" });
  });

  it("refuses a car with no usable id", () => {
    expect(foldFuelLap(undefined, { carId: -1, carPath: "x" }, lap(1)).accepted).toBe(false);
  });
});

describe("normalizeFuelSection", () => {
  it("drops what is malformed and keeps every key it does not know", () => {
    const raw = {
      version: FUEL_SECTION_VERSION,
      future: 1,
      cars: {
        "67": { carPath: "a", tank: 45, laps: [{ ...lap(2), wind: 3 }, "junk", lap(1), lap(3, { fuelUsed: -1 })] },
        "68": { carPath: "b" },
      },
    };

    expect(normalizeFuelSection(raw)).toEqual({
      version: FUEL_SECTION_VERSION,
      future: 1,
      cars: { "67": { carPath: "a", tank: 45, laps: [lap(1), { ...lap(2), wind: 3 }] } },
    });
  });

  it("trims a car to the newest laps", () => {
    const laps = Array.from({ length: FUEL_HISTORY_CAP + 3 }, (_, i) => lap(i));
    const section = normalizeFuelSection({ version: 1, cars: { "67": { carPath: "a", laps } } });

    expect(section!.cars["67"]!.laps).toEqual(laps.slice(3));
  });

  it.each([null, [], {}, { version: 1 }, { version: 0, cars: {} }, { version: 1, cars: [] }])(
    "answers null for %j",
    (raw) => {
      expect(normalizeFuelSection(raw)).toBeNull();
      expect(isNewerFuelSection(raw)).toBe(false);
    },
  );

  it("reports a newer version instead of reading it", () => {
    const newer = { version: FUEL_SECTION_VERSION + 1, cars: {} };

    expect(isNewerFuelSection(newer)).toBe(true);
    expect(normalizeFuelSection(newer)).toBeNull();
  });
});
