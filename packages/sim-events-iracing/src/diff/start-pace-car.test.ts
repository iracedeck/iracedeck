import { Flags, SessionState, type TelemetryData, TrkLoc } from "@iracedeck/iracing-sdk";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { createStartPaceCarState, resetStartPaceCarForReplay, type StartPaceCarState } from "../state.js";
import { resolvePaceCars } from "./pace-cars.js";
import { isGreenHeldForPlayer, startPaceCarIdx, type StartPaceCarTick, stepStartPaceCar } from "./start-pace-car.js";

type FixtureTick = Record<string, number | number[]> & { t: number };
const { sessionInfo, ticks } = JSON.parse(
  readFileSync(new URL("./__fixtures__/rolling-start-multiclass-20261227.json", import.meta.url), "utf8"),
) as { sessionInfo: Record<string, unknown>; ticks: FixtureTick[] };

const LAP_M = 3773.9;
const PLAYER = 14;

/** The fixture tick with the pace cars back at 64 to 67. */
function widen(tick: FixtureTick): TelemetryData {
  const out: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(tick)) {
    out[key] = Array.isArray(value)
      ? [...value.slice(0, 15), ...new Array<number>(49).fill(-1), ...value.slice(15)]
      : value;
  }

  return out as unknown as TelemetryData;
}

const parked = widen(ticks[0]!);
const held = widen(ticks[1]!);

/** A copy of a tick with some cars moved and some fields replaced. */
function at(
  base: TelemetryData,
  pct: Record<number, number> = {},
  overrides: Partial<TelemetryData> = {},
): TelemetryData {
  const CarIdxLapDistPct = [...(base.CarIdxLapDistPct as number[])];

  for (const [carIdx, value] of Object.entries(pct)) CarIdxLapDistPct[Number(carIdx)] = value;

  return { ...base, CarIdxLapDistPct, ...overrides };
}

function step(
  slice: StartPaceCarState,
  telemetry: TelemetryData,
  player = PLAYER,
  info: Record<string, unknown> | null = sessionInfo,
): StartPaceCarTick | null {
  return stepStartPaceCar(slice, telemetry, info, player, LAP_M);
}

/** The slice with the player's pace car away from its parked place. */
function rolling(player = PLAYER, paceCar = 67): StartPaceCarState {
  const slice = createStartPaceCarState();
  const from = (parked.CarIdxLapDistPct as number[])[paceCar]!;

  step(slice, parked, player);
  step(slice, at(parked, { [paceCar]: from + 0.002, 64: 0.16 }), player);

  return slice;
}

describe("resolvePaceCars", () => {
  it("names every pace car of the captured start", () => {
    expect([...resolvePaceCars(sessionInfo)].sort()).toEqual([64, 65, 66, 67]);
  });

  it("adds a PaceCarIdx the driver list does not mark, and is empty without session info", () => {
    expect([...resolvePaceCars({ DriverInfo: { PaceCarIdx: 9, Drivers: [{ CarIdx: 5, CarIsPaceCar: 1 }] } })]).toEqual([
      5,
      9,
    ]);
    expect(resolvePaceCars(null).size).toBe(0);
  });
});

describe("the player's pace car", () => {
  it.each([
    ["the first class", 0, 64],
    ["the second class", 3, 65],
    ["the third class", 9, 66],
    ["the last class", PLAYER, 67],
  ])("is the one in front of his class: %s", (_name, player, paceCar) => {
    const slice = createStartPaceCarState();

    step(slice, parked, player);

    expect(startPaceCarIdx(slice)).toBe(paceCar);
  });

  it("is not moving while it stands, whatever the first class does", () => {
    const slice = createStartPaceCarState();

    step(slice, parked);
    step(slice, at(parked, { 64: 0.2, 0: 0.19, 1: 0.19, 2: 0.18 }));
    expect(slice.own).toMatchObject({ carIdx: 67, moved: false });

    // 3 m is not driving off, 6 m is.
    step(slice, at(parked, { 67: 0.0447 + 3 / LAP_M }));
    expect(slice.own.moved).toBe(false);
    step(slice, at(parked, { 67: 0.0447 + 6 / LAP_M }));
    expect(slice.own.moved).toBe(true);
  });

  it("has not driven off by jitter over the line", () => {
    for (const [from, to] of [
      [-0.00004, 0.99999],
      [0.99999, -0.00004],
      [0.0001, 0.9999],
    ] as const) {
      const slice = createStartPaceCarState();
      const field = { [PLAYER]: 0.98, 11: 0.99, 12: 0.99 };

      step(slice, at(parked, { ...field, 67: from }));
      step(slice, at(parked, { ...field, 67: to }));
      expect(slice.own, `${from} to ${to}`).toMatchObject({ carIdx: 67, moved: false });
    }
  });

  it("is not swapped for another class's while it cannot be read", () => {
    const slice = createStartPaceCarState();

    step(slice, parked);
    step(slice, at(parked, { 67: -1 }));
    step(slice, at(parked, { 67: -1, 66: 0.08 }));

    expect(slice.own).toMatchObject({ carIdx: 67, moved: false });
  });

  it("reports driving off once, on a start that was seen to begin", () => {
    const moving = at(parked, { 67: 0.047 });
    const slice = createStartPaceCarState();

    step(slice, at(parked, {}, { SessionState: SessionState.Warmup }));
    expect([parked, parked, moving, moving].map((tick) => step(slice, tick)?.droveOff)).toEqual([
      false,
      false,
      true,
      false,
    ]);

    // Connecting during the formation takes it over silently.
    const adopted = createStartPaceCarState();

    expect([parked, moving].map((tick) => step(adopted, tick)?.droveOff)).toEqual([false, false]);
  });

  it("takes over silently a start whose first ticks had no session info, whether or not it was seen to begin", () => {
    for (const first of [parked, at(parked, {}, { SessionState: SessionState.Warmup })]) {
      const slice = createStartPaceCarState();

      step(slice, first, PLAYER, null);
      expect(step(slice, parked, PLAYER, null)).toBeNull();
      expect([parked, at(parked, { 67: 0.047 })].map((tick) => step(slice, tick)?.droveOff)).toEqual([false, false]);
    }
  });

  it("is his class's when he starts from the pit lane, nearer to another", () => {
    // Car 6 of the second class stood in its stall just behind the third class's pace car.
    const slice = createStartPaceCarState();

    expect((parked.CarIdxPaceRow as number[])[6]).toBe(-1);
    expect(step(slice, parked, 6)?.carIdx).toBe(65);
  });

  it("is not guessed from the pit lane when none of his class is lined up", () => {
    const classes = [...(parked.CarIdxClass as number[])];

    classes[6] = 999;

    for (const CarIdxClass of [classes, undefined])
      expect(step(createStartPaceCarState(), { ...parked, CarIdxClass } as TelemetryData, 6)?.carIdx).toBeNull();
  });

  it("stays the same once it has driven off, when the player's nose gets ahead of it", () => {
    const slice = rolling();

    step(slice, at(held, { [PLAYER]: 0.69 }));

    expect(startPaceCarIdx(slice)).toBe(67);
  });

  it("is nobody's with one pace car, at a standing start, or outside a start", () => {
    const one = { DriverInfo: { PaceCarIdx: 67, Drivers: [{ CarIdx: 67, CarIsPaceCar: 1 }] } };
    const standing = { ...sessionInfo, WeekendInfo: { WeekendOptions: { StandingStart: 1 } } };
    const slice = createStartPaceCarState();

    step(slice, parked, PLAYER, one);
    step(slice, parked, PLAYER, standing);
    step(slice, at(parked, {}, { SessionState: SessionState.Racing }));

    expect(slice.active).toBe(false);
    expect(startPaceCarIdx(slice)).toBeNull();
  });
});

describe("the green held for the player's class", () => {
  const FIRST_PCT = 0.843;

  it("waits until his pace car is where the first one was", () => {
    const slice = rolling();
    const rise = at(held, { 64: FIRST_PCT, 67: 0.63 }, { CarIdxTrackSurface: parked.CarIdxTrackSurface });

    expect(step(slice, rise)?.greenHeld).toBe(false);

    // The first pace car driving on moves nothing.
    step(slice, at(rise, { 64: 0.95, 67: 0.8 }));
    expect(slice.held).toBe(false);

    step(slice, at(rise, { 64: 0.95, 67: FIRST_PCT - 0.001 }, { SessionState: SessionState.Racing }));
    expect(slice.held).toBe(false);

    const there = at(rise, { 64: 0.95, 67: FIRST_PCT + 0.001 }, { SessionState: SessionState.Racing });

    expect(step(slice, there)?.greenHeld).toBe(true);
  });

  it("measures across the start/finish line", () => {
    const slice = rolling();

    step(slice, at(held, { 64: 0.05, 67: 0.9 }, { CarIdxTrackSurface: parked.CarIdxTrackSurface }));

    for (const [pct, isHeld] of [
      [0.99, false],
      [0.04, false],
      [0.051, true],
    ] as const) {
      step(slice, at(held, { 67: pct }, { CarIdxTrackSurface: parked.CarIdxTrackSurface }));
      expect(slice.held, String(pct)).toBe(isHeld);
    }
  });

  it("is iRacing's own moment for the first class", () => {
    const slice = rolling(1, 64);

    expect(step(slice, held, 1)?.greenHeld).toBe(true);
  });

  it("does not wait once his pace car heads for the pits", () => {
    const slice = rolling();
    const CarIdxTrackSurface = [...(parked.CarIdxTrackSurface as number[])];

    step(slice, at(held, { 64: FIRST_PCT }));
    expect(slice.held).toBe(false);

    CarIdxTrackSurface[67] = TrkLoc.AproachingPits;
    step(slice, at(held, { 67: 0.7 }, { CarIdxTrackSurface }));
    expect(slice.held).toBe(true);
  });

  it("is iRacing's bit alone with one pace car", () => {
    expect(isGreenHeldForPlayer(null, held)).toBe(true);
    expect(isGreenHeldForPlayer(null, parked)).toBe(false);
  });

  it("follows a green held that is withdrawn and held again", () => {
    const slice = rolling();
    const surfaces = { CarIdxTrackSurface: parked.CarIdxTrackSurface };

    step(slice, at(held, { 64: FIRST_PCT, 67: 0.63 }, surfaces));
    // Withdrawn: his pace car passing the old mark means nothing.
    expect(step(slice, at(parked, { 64: 0.95, 67: 0.85 }))?.greenHeld).toBe(false);
    // Held again a lap later, with a mark of its own.
    expect(step(slice, at(held, { 64: 0.5, 67: 0.3 }, surfaces))?.greenHeld).toBe(false);
    expect(step(slice, at(held, { 67: 0.51 }, surfaces))?.greenHeld).toBe(true);
    expect(step(slice, at(parked, { 67: 0.6 }))?.greenHeld).toBe(false);
  });

  it("is not brought closer by a reading that goes back and forth", () => {
    const slice = rolling();

    step(slice, at(held, { 64: FIRST_PCT }));
    step(slice, at(held, { 67: 0.8 }));

    const toMark = slice.toMark;

    expect(toMark).toBeGreaterThan(0);

    for (let i = 0; i < 20; i++) {
      step(slice, at(held, { 67: 0.75 }));
      step(slice, at(held, { 67: 0.8 }));
    }

    expect(slice).toMatchObject({ toMark, held: false });
  });

  it("never comes with or after his own green", () => {
    const slice = rolling();
    const flags = Flags.GreenHeld | Flags.Green;

    step(slice, at(held, { 64: FIRST_PCT }));
    step(slice, at(held, { 67: 0.95 }, { SessionFlags: flags, SessionState: SessionState.Racing }));
    step(slice, at(held, { 67: 0.96 }, { SessionFlags: flags, SessionState: SessionState.Racing }));

    expect(slice.held).toBe(false);
  });
});

describe("the end of the start", () => {
  const racing = (SessionFlags: number): TelemetryData =>
    at(held, {}, { SessionFlags, SessionState: SessionState.Racing });

  it("outlasts the first class's green and ends after the player's own", () => {
    const slice = rolling();

    step(slice, racing(Flags.GreenHeld));
    expect(slice.active).toBe(true);
    step(slice, racing(Flags.GreenHeld | Flags.Green));
    step(slice, racing(Flags.Green));
    expect(slice.active).toBe(false);
  });

  it("ends on the tick back from a replay that spanned the player's green, and not before it", () => {
    const over = resetStartPaceCarForReplay(rolling());

    expect(step(over, racing(0))).toBeNull();
    expect(over.active).toBe(false);

    const running = resetStartPaceCarForReplay(rolling());

    expect(step(running, racing(Flags.GreenHeld))?.carIdx).toBe(67);
  });

  it("ends when the session leaves the start, and is held through an unreported state", () => {
    const slice = rolling();

    step(slice, at(held, {}, { SessionState: SessionState.Invalid }));
    expect(slice.active).toBe(true);
    step(slice, at(held, {}, { SessionState: SessionState.GetInCar }));
    expect(slice.active).toBe(false);
  });

  it("keeps the start across a replay glance, and no longer reports the drive-off", () => {
    const slice = createStartPaceCarState();

    step(slice, at(parked, {}, { SessionState: SessionState.Warmup }));
    step(slice, parked);
    expect(slice.driveOffDue).toBe(true);

    const back = resetStartPaceCarForReplay(slice);

    expect(back).toMatchObject({ active: true, own: { carIdx: 67 } });
    expect(step(back, at(parked, { 67: 0.047 }))).toMatchObject({ carIdx: 67, droveOff: false });
  });
});
