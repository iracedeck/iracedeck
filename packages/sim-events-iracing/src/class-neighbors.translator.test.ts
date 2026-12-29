/**
 * The briefing's offers through the real tick (issue #1117): the class
 * neighbors of the race order with the gap, its trend and the driver, in a race
 * alone and in none of the laps where the field is nose to tail.
 */
import { _resetEventBus, initializeEventBus } from "@iracedeck/event-bus";
import { Flags, SessionState, TrkLoc } from "@iracedeck/iracing-sdk";
import { silentLogger } from "@iracedeck/logger";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { startThreeCarSession } from "./three-car-session.test-support.js";
import { _resetSimEventsIracing, getLiveGaps, getRacingClassNeighbors } from "./translator.js";

/** Set to have the step that reads the neighbors skipped, as when the moment can't be read. */
const moment = vi.hoisted(() => ({ isUnreadable: false }));

vi.mock("./race-moment.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./race-moment.js")>();

  return {
    readRaceMoment: (...args: Parameters<typeof actual.readRaceMoment>) =>
      moment.isUnreadable ? null : actual.readRaceMoment(...args),
  };
});

const DRIVER = { LicString: "B 3.21", LicSubLevel: 321, IRating: 1523, UserName: "Marco Rossi" };
const start = (sessionType: string) => startThreeCarSession("classNeighbor.offered", sessionType, {}, DRIVER);

/** Everybody laps in 100 s: car 1, of another class, right ahead; car 2, of the player's, 3 s ahead. */
const ahead = (t: number): number[] => [0.5 + t / 100, 0.51 + t / 100, 0.53 + t / 100];
/** The same with car 2 gaining: 5 s behind, 0.5 s a lap. */
const closing = (t: number): number[] => [0.5 + t / 100, 0.1 + t / 100, 0.45 + t / 99.5];

describe("classNeighbor.offered through handleTick (issue #1117)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    initializeEventBus(silentLogger);
  });

  afterEach(() => {
    moment.isUnreadable = false;
    _resetSimEventsIracing();
    _resetEventBus();
    vi.useRealTimers();
  });

  it("offers the car ahead in class for as long as it stays, past a car of another class", () => {
    const { drive, calls } = start("Race");

    drive(0, 9, {}, ahead);
    expect(calls).toEqual([
      {
        side: "ahead",
        carIdx: 2,
        reason: "new",
        lapsCompleted: 5,
        driver: { licenseClass: "b", safetyRatingHundredths: 321, irating: 1523 },
        driverFirstName: "Marco",
        approachId: expect.any(Number),
        gapSeconds: expect.closeTo(3, 1),
        trend: null,
      },
    ]);

    expect(getRacingClassNeighbors()).toEqual({ ahead: { carIdx: 2, trend: null }, behind: null });

    drive(9, 265, {}, ahead);
    expect(calls.find(({ lapsCompleted }) => lapsCompleted === 6)).toMatchObject({ reason: "lap" });
    expect(calls.at(-1)).toMatchObject({ reason: "lap", lapsCompleted: 8, trend: "steady" });
    expect(getRacingClassNeighbors()?.ahead?.trend).toBe("steady");
  });

  it("gives a car no trend that was measured on the one that took its place", () => {
    const oneClass = { CarIdxClass: [8, 8, 8] };
    const { drive } = startThreeCarSession("classNeighbor.offered", "Race", {}, { ...DRIVER, CarClassID: 8 });
    /** Car 2 is 3 s ahead and car 1 is 10 s; from second 20 they trade places over ten seconds. */
    const swap = (t: number): number[] => {
      const share = Math.min(Math.max((t - 20) / 10, 0), 1);

      return [0.5 + t / 100, 0.6 - 0.07 * share + t / 100, 0.53 + 0.07 * share + t / 100];
    };

    drive(0, 20, oneClass, swap);
    expect(getRacingClassNeighbors()?.ahead).toEqual({ carIdx: 2, trend: null });

    moment.isUnreadable = true;
    drive(20, 330, oneClass, swap);
    expect(getLiveGaps()?.ahead?.carIdx).toBe(1);
    expect(getRacingClassNeighbors()?.ahead).toEqual({ carIdx: 2, trend: null });

    moment.isUnreadable = false;
    drive(330, 331, oneClass, swap);
    expect(getRacingClassNeighbors()?.ahead).toEqual({ carIdx: 1, trend: "steady" });
  });

  it("carries which way the gap moves from lap to lap", () => {
    const { drive, calls } = start("Race");

    drive(0, 260, {}, closing);
    expect(calls.at(-1)).toMatchObject({ side: "behind", carIdx: 2, reason: "lap", trend: "closing" });
  });

  it.each(["Practice", "Open Qualify"])("offers nobody in %s", (sessionType) => {
    const { drive, calls } = start(sessionType);

    drive(0, 60, {}, ahead);
    expect(calls).toEqual([]);
  });

  it.each([
    ["before the green", { SessionState: SessionState.ParadeLaps }],
    ["on the first lap", { Lap: 1, LapCompleted: 0 }],
    ["under a caution", { SessionFlags: Flags.Caution }],
    ["with the player off the racing surface", { PlayerTrackSurface: TrkLoc.OffTrack }],
    ["in the cool-down", { SessionState: SessionState.CoolDown }],
    ["for a car on pit road", { CarIdxOnPitRoad: [false, false, true] }],
    ["for a car off the track", { CarIdxTrackSurface: [TrkLoc.OnTrack, TrkLoc.OnTrack, TrkLoc.OffTrack] }],
  ])("offers nobody %s", (_name, telemetry) => {
    const { drive, calls } = start("Race");

    drive(0, 60, telemetry, ahead);
    expect(calls).toEqual([]);
    expect(getRacingClassNeighbors()?.ahead ?? null).toBeNull();
  });

  it("offers nobody who crawls", () => {
    const { drive, calls } = start("Race");

    // Car 2 creeps along at 2 m/s, far ahead.
    drive(0, 30, {}, (t) => [0.2 + t / 100, 0.1 + t / 100, 0.8 + t / 2500]);
    expect(calls).toEqual([]);
  });

  it("waits a lap after a restart", () => {
    const { drive, calls } = start("Race");

    drive(0, 20, { SessionFlags: Flags.Caution }, ahead);
    drive(20, 115, {}, ahead);
    expect(calls).toEqual([]);
    drive(115, 130, {}, ahead);
    expect(calls[0]).toMatchObject({ reason: "new" });
  });
});
