/**
 * The faster-class calls through the real tick (issue #1119): the detection
 * reads the measurement of the same tick, in a race and in practice, and stays
 * quiet under a full-course caution, in the lap after it, over a replay glance
 * and from the player's own finish.
 */
import { _resetEventBus, initializeEventBus } from "@iracedeck/event-bus";
import { Flags, SessionState } from "@iracedeck/iracing-sdk";
import { silentLogger } from "@iracedeck/logger";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { startThreeCarSession } from "./three-car-session.test-support.js";
import { _resetSimEventsIracing } from "./translator.js";

describe("traffic.fasterClassClosing through handleTick (issue #1119)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    initializeEventBus(silentLogger);
  });

  afterEach(() => {
    _resetSimEventsIracing();
    _resetEventBus();
    vi.useRealTimers();
  });

  it.each(["Race", "Practice"])(
    "calls the faster car from twenty seconds away until it is there in a %s",
    (sessionType) => {
      const { drive, calls } = startThreeCarSession("traffic.fasterClassClosing", sessionType);

      drive(0, 100);
      expect(calls).toMatchObject([
        { carIdx: 1, call: "first", carsBetween: 1, followers: [], firstCallId: 1 },
        { carIdx: 1, call: "update", carsBetween: 0, followers: [], firstCallId: 1 },
        { carIdx: 1, call: "last", carsBetween: 0, followers: [], firstCallId: 1 },
      ]);
      // Alongside at 100 s: the first call a little before 80, 5 s behind and with the third car in between.
      expect(calls[0]!.arrivalSeconds).toBeCloseTo(20.7, 0);
      // About six, a moment later: it must stay due for a fifth of a second.
      expect(calls[2]!.arrivalSeconds).toBeGreaterThan(5);
      expect(calls[2]!.arrivalSeconds).toBeLessThanOrEqual(6);
    },
  );

  it("calls at the wired window", () => {
    const { drive, calls } = startThreeCarSession("traffic.fasterClassClosing", "Race", {
      getFasterClassNoticeSeconds: () => 25,
    });

    drive(0, 72);
    expect(calls).toMatchObject([{ carIdx: 1, call: "first" }]);
    expect(calls[0]!.arrivalSeconds).toBeCloseTo(30.7, 0);
  });

  it("does not call a car again after a replay glance", () => {
    const { drive, calls } = startThreeCarSession("traffic.fasterClassClosing", "Race");

    drive(0, 85);
    expect(calls).toHaveLength(1);
    drive(85, 87, { IsReplayPlaying: true, IsOnTrack: false });
    drive(87, 93);
    expect(calls).toHaveLength(1);
  });

  it("is silent under a full-course caution", () => {
    const { drive, calls } = startThreeCarSession("traffic.fasterClassClosing", "Race");

    drive(0, 40);
    drive(40, 110, { SessionFlags: Flags.Caution });
    expect(calls).toEqual([]);
  });

  it("does not call a car that only follows the player up to speed at a restart", () => {
    const { drive, calls } = startThreeCarSession("traffic.fasterClassClosing", "Race");
    const GREEN = 60;
    // Pace speed is a 250 s lap. From the green the whole field speeds up to a
    // 100 s lap in 20 s: a car 0.08 laps back all along is 20 s behind, then 8.
    const distance = (t: number): number => {
      const since = Math.max(0, t - GREEN);
      const speedingUp = Math.min(since, 20);

      return t / 250 + (0.006 * speedingUp ** 2) / 40 + 0.006 * (since - speedingUp);
    };
    const field = (t: number): number[] => [0.5, 0.42, 0.45].map((grid) => grid + distance(t));

    drive(0, GREEN, { SessionFlags: Flags.Caution }, field);
    drive(GREEN, GREEN + 60, {}, field);
    expect(calls).toEqual([]);
  });

  it("goes on calling between the leader's finish and the player's own", () => {
    const { drive, calls } = startThreeCarSession("traffic.fasterClassClosing", "Race");

    drive(0, 40);
    drive(40, 85, { SessionState: SessionState.Checkered });
    expect(calls).toMatchObject([{ carIdx: 1, call: "first" }]);
  });

  it("is silent once the player has finished", () => {
    const { drive, calls } = startThreeCarSession("traffic.fasterClassClosing", "Race");
    const flag = { SessionState: SessionState.Checkered, SessionFlags: Flags.Checkered };
    const finished = { ...flag, Lap: 7, LapCompleted: 6, LapLastLapTime: 100, PlayerCarPosition: 3 };

    drive(0, 40);
    drive(40, 50, { ...flag, LapLastLapTime: 101 });
    drive(50, 110, finished);
    expect(calls).toEqual([]);
  });

  it("is silent in the cool-down", () => {
    const { drive, calls } = startThreeCarSession("traffic.fasterClassClosing", "Race");

    drive(0, 40);
    drive(40, 110, { SessionState: SessionState.CoolDown });
    expect(calls).toEqual([]);
  });
});
