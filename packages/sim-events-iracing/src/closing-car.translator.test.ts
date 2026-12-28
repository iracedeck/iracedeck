/**
 * The closing-car offers through the real tick (issue #1199): the nearest cars
 * of the same tick with the ratings of the session's driver list, in a race
 * alone, and in none of the laps where the field is nose to tail.
 */
import { _resetEventBus, initializeEventBus } from "@iracedeck/event-bus";
import { Flags, SessionState, TrkLoc } from "@iracedeck/iracing-sdk";
import { silentLogger } from "@iracedeck/logger";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { startThreeCarSession } from "./three-car-session.test-support.js";
import { _resetSimEventsIracing } from "./translator.js";

const RATED = { LicString: "B 2.91", LicSubLevel: 291, IRating: 1853 };
const start = (sessionType: string) => startThreeCarSession("closingCar.entered", sessionType, {}, RATED);

/** Car 2 runs a second behind the player all along, car 1 is far away. */
const close = (t: number): number[] => [0.5 + t / 100, 0.1 + t / 100, 0.49 + t / 100];

describe("closingCar.entered through handleTick (issue #1199)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    initializeEventBus(silentLogger);
  });

  afterEach(() => {
    _resetSimEventsIracing();
    _resetEventBus();
    vi.useRealTimers();
  });

  it("publishes the car behind with its driver's ratings", () => {
    const { drive, calls } = start("Race");

    drive(0, 20, {}, close);
    expect(calls[0]).toEqual({
      side: "behind",
      carIdx: 2,
      approachId: expect.any(Number),
      isOwnClass: true,
      classPace: "same",
      isClosing: false,
      driver: { licenseClass: "b", safetyRatingHundredths: 291, irating: 1853 },
      gapSeconds: expect.closeTo(1, 1),
    });
    expect(new Set(calls.map((call) => call.approachId)).size).toBe(1);
  });

  it("publishes a faster car as it arrives, and on the other side once it is past", () => {
    const { drive, calls } = start("Race");

    drive(0, 110);

    const sides = calls.filter((call) => call.carIdx === 1).map((call) => call.side);

    expect(sides[0]).toBe("behind");
    expect(sides.at(-1)).toBe("ahead");
  });

  it.each(["Practice", "Open Qualify"])("publishes nothing in %s", (sessionType) => {
    const { drive, calls } = start(sessionType);

    drive(0, 60, {}, close);
    expect(calls).toEqual([]);
  });

  it.each([
    ["before the green", { SessionState: SessionState.ParadeLaps }],
    ["on the first lap", { Lap: 1, LapCompleted: 0 }],
    ["under a caution", { SessionFlags: Flags.Caution }],
    ["off the racing surface", { PlayerTrackSurface: TrkLoc.OffTrack }],
    ["in the cool-down", { SessionState: SessionState.CoolDown }],
  ])("publishes nothing %s", (_name, telemetry) => {
    const { drive, calls } = start("Race");

    drive(0, 60, telemetry, close);
    expect(calls).toEqual([]);
  });

  it("waits a lap after a restart", () => {
    const { drive, calls } = start("Race");

    drive(0, 20, { SessionFlags: Flags.Caution }, close);
    drive(20, 115, {}, close);
    expect(calls).toEqual([]);
    drive(115, 130, {}, close);
    expect(calls).not.toEqual([]);
  });

  it("goes on after the leader's finish", () => {
    const { drive, calls } = start("Race");

    drive(0, 20, { SessionState: SessionState.Checkered }, close);
    expect(calls).not.toEqual([]);
  });
});
