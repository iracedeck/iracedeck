import { describe, expect, it } from "vitest";

import { crossingAfter, raceEndsOn, type SessionEndInput, sessionEndsOn } from "./session-end.js";

const race = (changes: Partial<SessionEndInput> = {}): SessionEndInput => ({
  isRace: true,
  lapsLeft: 5,
  secondsLeft: 1000,
  leader: { lapFraction: 0, lastLap: 100, bestLap: 100 },
  hasLapAfterClock: false,
  ...changes,
});

describe("crossingAfter", () => {
  it("is the first crossing at or after the time", () => {
    // Halfway round a 100 s lap: crossings in 50, 150 and 250 s.
    expect(crossingAfter(148, 100, 0.5)).toBe(2);
    expect(crossingAfter(150, 100, 0.5)).toBe(2);
    expect(crossingAfter(152, 100, 0.5)).toBe(3);
  });

  it("moves a near tie to the later one", () => {
    expect(crossingAfter(148, 100, 0.5, 0.03)).toBe(3);
    expect(crossingAfter(140, 100, 0.5, 0.03)).toBe(2);
  });
});

describe("raceEndsOn", () => {
  it("always leaves the leader a crossing", () => {
    expect(raceEndsOn(race({ lapsLeft: 1, secondsLeft: 0 }))).toBe("laps");
  });

  it("counts the lap the leader finishes on an empty clock", () => {
    // The clock is worth 4.3 laps, so the leader crosses a fifth time: the lap count gets there with it.
    expect(raceEndsOn(race({ secondsLeft: 430 }))).toBe("laps");
    expect(raceEndsOn(race({ secondsLeft: 400 }))).toBe("time");
  });

  it("counts one lap more in a game that drives it", () => {
    expect(raceEndsOn(race({ secondsLeft: 400, hasLapAfterClock: true }))).toBe("laps");
    expect(raceEndsOn(race({ secondsLeft: 300, hasLapAfterClock: true }))).toBe("time");
  });

  it("counts from where the leader is on the lap", () => {
    expect(raceEndsOn(race({ secondsLeft: 390, leader: { lapFraction: 0.05, lastLap: 100, bestLap: 100 } }))).toBe(
      "time",
    );
    expect(raceEndsOn(race({ secondsLeft: 390, leader: { lapFraction: 0.2, lastLap: 100, bestLap: 100 } }))).toBe(
      "laps",
    );
  });

  it("goes by the leader's faster lap, so a stop doesn't change the answer", () => {
    expect(raceEndsOn(race({ secondsLeft: 430, leader: { lapFraction: 0, lastLap: 160, bestLap: 100 } }))).toBe("laps");
  });

  it("goes by the one limit there is, whatever is known of the leader", () => {
    expect(raceEndsOn(race({ secondsLeft: null, leader: null }))).toBe("laps");
    expect(raceEndsOn(race({ lapsLeft: null, leader: null }))).toBe("time");
    expect(raceEndsOn(race({ lapsLeft: null, secondsLeft: null }))).toBeNull();
  });

  it("can't say with both limits and no lap time of the leader's", () => {
    expect(raceEndsOn(race({ leader: null }))).toBe("unknown");
    expect(raceEndsOn(race({ leader: { lapFraction: 0.5, lastLap: null, bestLap: 0 } }))).toBe("unknown");
  });
});

describe("sessionEndsOn", () => {
  it("answers as the race does once the leader has a lap time, and by the laps before", () => {
    expect(sessionEndsOn(race({ secondsLeft: 300 }))).toBe("time");
    expect(sessionEndsOn(race({ secondsLeft: 300, leader: null }))).toBe("laps");
  });

  it("is the clock once that has run out", () => {
    expect(sessionEndsOn(race({ lapsLeft: 1, secondsLeft: 0 }))).toBe("time");
    expect(
      sessionEndsOn(race({ lapsLeft: 1, secondsLeft: 0, leader: { lapFraction: 0, lastLap: null, bestLap: null } })),
    ).toBe("time");
    expect(sessionEndsOn(race({ lapsLeft: 1, secondsLeft: 0, leader: null }))).toBe("laps");
  });

  it("is the laps outside a race while there are any, and then the clock", () => {
    expect(sessionEndsOn(race({ isRace: false, secondsLeft: 10 }))).toBe("laps");
    expect(sessionEndsOn(race({ isRace: false, lapsLeft: 0 }))).toBe("time");
  });

  it("is the laps when a race has none left", () => {
    expect(sessionEndsOn(race({ lapsLeft: 0, secondsLeft: 10 }))).toBe("laps");
  });

  it("is the one limit there is, and nothing without any", () => {
    expect(sessionEndsOn(race({ lapsLeft: null }))).toBe("time");
    expect(sessionEndsOn(race({ secondsLeft: null }))).toBe("laps");
    expect(sessionEndsOn(race({ lapsLeft: null, secondsLeft: null }))).toBeNull();
  });
});
