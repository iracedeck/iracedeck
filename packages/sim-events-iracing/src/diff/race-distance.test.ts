import { RACE_LAPS_REMAINING_MARKS, RACE_TIME_REMAINING_MARKS } from "@iracedeck/event-bus";
import {
  type BindingLimit,
  IRSDK_UNLIMITED_LAPS,
  IRSDK_UNLIMITED_TIME,
  SessionState,
  type TelemetryData,
} from "@iracedeck/iracing-sdk";
import { beforeEach, describe, expect, it } from "vitest";

import { createRaceDistanceState, type RaceDistanceState, resetRaceDistanceForReplay } from "../state.js";
import { diffRaceDistance, EXTENSION_CONFIRM_TICKS } from "./race-distance.js";
import type { PendingEvent } from "./types.js";

let state: RaceDistanceState;

beforeEach(() => {
  state = createRaceDistanceState();
});

function tick(
  telemetry: Partial<TelemetryData>,
  binding: BindingLimit | null,
  isRace: boolean | null = true,
): PendingEvent[] {
  const out: PendingEvent[] = [];

  diffRaceDistance(
    state,
    { SessionState: SessionState.Racing, ...telemetry } as TelemetryData,
    isRace,
    binding,
    (event) => out.push(event),
  );

  return out;
}

/** A tick of a race of `total` laps with no clock. */
const laps = (left: number, total = 400, extra: Partial<TelemetryData> = {}): PendingEvent[] =>
  tick(
    { SessionLapsRemainEx: left, SessionLapsTotal: total, SessionTimeRemain: IRSDK_UNLIMITED_TIME, ...extra },
    "laps",
  );

/** A tick of a race of `totalS` seconds with no lap limit. */
const time = (leftS: number, totalS = 86400, extra: Partial<TelemetryData> = {}): PendingEvent[] =>
  tick(
    { SessionTimeRemain: leftS, SessionTimeTotal: totalS, SessionLapsRemainEx: IRSDK_UNLIMITED_LAPS, ...extra },
    "time",
  );

const lapMark = (count: number, atHalfway = false) => ({
  event: "race.lapsRemaining.crossed",
  data: { count, atHalfway },
});
const timeMark = (minutes: number, atHalfway = false) => ({
  event: "race.timeRemaining.crossed",
  data: { minutes, atHalfway },
});
const halfway = (unit: "laps" | "minutes", remaining: number) => ({
  event: "race.halfway.crossed",
  data: { unit, remaining },
});

describe("diffRaceDistance: the marks", () => {
  it("publishes every lap mark once, on the tick it is reached, over a whole race", () => {
    const seen: Array<[number, PendingEvent]> = [];

    // Total unknown, so that only the marks are published.
    for (let left = 450; left >= 1; left--) {
      for (let i = 0; i < 2; i++) laps(left, 0).forEach((event) => seen.push([left, event]));
    }

    expect(seen).toEqual(RACE_LAPS_REMAINING_MARKS.map((mark) => [mark, lapMark(mark)]));
  });

  it("publishes every time mark once, on the tick it is reached, over a 24-hour race", () => {
    const seen: Array<[number, PendingEvent]> = [];

    for (let left = 86400; left > 0; left -= 0.5) time(left, 0).forEach((event) => seen.push([left, event]));

    expect(seen).toEqual(RACE_TIME_REMAINING_MARKS.map((mark) => [mark * 60, timeMark(mark)]));
  });

  it("says nothing about marks already passed at the green or when joining, the one it starts on included", () => {
    expect(laps(10, 0)).toEqual([]);
    expect(laps(9, 0)).toEqual([]);
    expect(laps(5, 0)).toEqual([lapMark(5)]);

    state = createRaceDistanceState();
    expect(time(12 * 60, 0)).toEqual([]);
    expect(time(12 * 60 - 1, 0)).toEqual([]);
    expect(time(10 * 60, 0)).toEqual([timeMark(10)]);
  });

  it("passes marks jumped over in silence, and publishes one that is still true", () => {
    laps(60, 0);
    expect(laps(12, 0)).toEqual([]);
    expect(laps(5, 0)).toEqual([lapMark(5)]);

    state = createRaceDistanceState();
    time(3700, 0);
    expect(time(1700, 0)).toEqual([]);
    expect(time(1175, 0)).toEqual([timeMark(20)]);
    expect(time(869, 0)).toEqual([]);
    expect(time(869, 0)).toEqual([]);
  });

  it("has no mark at one lap to go, and reads a count of 0 as no reading", () => {
    laps(3, 0);
    expect(laps(0, 0)).toEqual([]);
    expect(laps(2, 0)).toEqual([lapMark(2)]);
    expect(laps(1, 0)).toEqual([]);
  });

  it("keeps publishing under a full-course caution", () => {
    laps(11, 0);
    expect(laps(10, 0, { SessionFlags: 0x4000 | 0x8000 })).toEqual([lapMark(10)]);
  });
});

describe("diffRaceDistance: the limit that ends the race", () => {
  it("publishes only laps in the 2026-08-08 race: 10 laps, with a clock of 85,464 s", () => {
    // The capture's figures (#880, #1109): the counter reads 1 on the last lap.
    const events: PendingEvent[] = [];
    let clock = 85464;

    for (let left = 10; left >= 1; left--) {
      for (let s = 0; s < 300; s++, clock--) {
        const telemetry = {
          SessionLapsRemainEx: left,
          SessionLapsTotal: 10,
          SessionTimeRemain: clock,
          SessionTimeTotal: 86400,
        };
        events.push(...tick(telemetry, "laps"));
      }
    }

    // At these 300 s laps the clock passes 23 hours on the way: nothing says so.
    expect(clock).toBeLessThan(23 * 3600);
    expect(events).toEqual([halfway("laps", 5), lapMark(5, true), lapMark(3), lapMark(2)]);
  });

  it("stays silent on a mark of the limit that does not end the race, and treats it as passed when the verdict moves", () => {
    const both = (lapsLeft: number, timeLeft: number, binding: BindingLimit) =>
      tick({ SessionLapsRemainEx: lapsLeft, SessionTimeRemain: timeLeft }, binding);

    both(30, 1810, "laps");
    expect(both(30, 1799, "laps")).toEqual([]);
    expect(both(29, 1790, "time")).toEqual([]);
    expect(both(28, 1199, "time")).toEqual([timeMark(20)]);
  });

  it("publishes nothing when neither limit is known", () => {
    tick({ SessionLapsRemainEx: 11 }, "none");
    expect(tick({ SessionLapsRemainEx: 10 }, "none")).toEqual([]);
  });
});

describe("diffRaceDistance: halfway", () => {
  it("publishes once, with what is left, at half the laps", () => {
    laps(37, 37);
    expect(laps(19, 37)).toEqual([]);
    expect(laps(18, 37)).toEqual([halfway("laps", 18)]);
    expect(laps(17, 37)).toEqual([]);
  });

  it("publishes minutes to the nearest whole one at half the time", () => {
    time(2700, 2700);
    time(1351, 2700);
    expect(time(1349.98, 2700)).toEqual([halfway("minutes", 22)]);
    expect(time(1349, 2700)).toEqual([]);
  });

  it("comes ahead of a mark on the same tick, which is flagged", () => {
    laps(30, 30);
    laps(16, 30);
    expect(laps(15, 30)).toEqual([halfway("laps", 15), lapMark(15, true)]);
    expect(laps(10, 30)).toEqual([lapMark(10)]);

    state = createRaceDistanceState();
    time(1800, 1800);
    expect(time(899.99, 1800)).toEqual([halfway("minutes", 15), timeMark(15, true)]);
  });

  it("flags a mark crossed just before or just after the midpoint, when the halfway line says the same minutes", () => {
    // Midpoint at 14:50: the mark comes first and brings halfway with it.
    time(1780, 1780);
    expect(time(899, 1780)).toEqual([halfway("minutes", 15), timeMark(15, true)]);
    expect(time(889, 1780)).toEqual([]);

    // Midpoint at 15:20: the mark comes after.
    state = createRaceDistanceState();
    time(1840, 1840);
    time(1000, 1840);
    expect(time(919.9, 1840)).toEqual([halfway("minutes", 15)]);
    expect(time(899.9, 1840)).toEqual([timeMark(15, true)]);
  });

  it("does not flag a mark whose halfway was never published: joined between the midpoint and the mark", () => {
    time(910, 1840);
    expect(time(899, 1840)).toEqual([timeMark(15)]);
  });

  it("is never published when joining past the midpoint, or without a known total", () => {
    laps(14, 30);
    expect(laps(13, 30)).toEqual([]);

    for (const total of [0, -1, IRSDK_UNLIMITED_LAPS, Number.NaN, 8]) {
      state = createRaceDistanceState();
      laps(13, total);
      expect(laps(12, total)).toEqual([]);
    }

    state = createRaceDistanceState();
    time(1000, IRSDK_UNLIMITED_TIME);
    expect(time(901, IRSDK_UNLIMITED_TIME)).toEqual([]);
  });

  it("leaves a midpoint on the final lap, or under a minute from the end, alone", () => {
    laps(3, 3);
    expect(laps(2, 3)).toEqual([lapMark(2)]);
    expect(laps(1, 3)).toEqual([]);

    state = createRaceDistanceState();
    time(50, 50);
    expect(time(24, 50)).toEqual([]);
  });
});

describe("diffRaceDistance: an extended race", () => {
  const hold = (run: () => PendingEvent[], ticks = EXTENSION_CONFIRM_TICKS): PendingEvent[] =>
    Array.from({ length: ticks }, run).flat();

  it("starts the marks and halfway again once the added laps have held for a second", () => {
    laps(20, 20);
    expect(laps(10, 20)).toEqual([halfway("laps", 10), lapMark(10, true)]);
    laps(9, 20);

    expect(hold(() => laps(29, 40))).toEqual([]);
    expect(laps(25, 40)).toEqual([lapMark(25)]);
    expect(laps(20, 40)).toEqual([halfway("laps", 20), lapMark(20, true)]);
    expect(laps(15, 40)).toEqual([lapMark(15)]);
    expect(laps(10, 40)).toEqual([lapMark(10)]);
  });

  it("starts the time marks again when time is added", () => {
    time(700, 0);
    expect(time(600, 0)).toEqual([timeMark(10)]);
    expect(hold(() => time(1300, 0))).toEqual([]);
    expect(time(1200, 0)).toEqual([timeMark(20)]);
    expect(time(600, 0)).toEqual([timeMark(10)]);
  });

  it("ignores a longer race that does not hold", () => {
    laps(11, 30);
    laps(10, 30);
    hold(() => laps(20, 40), EXTENSION_CONFIRM_TICKS - 1);
    expect(laps(10, 30)).toEqual([]);
    // The count of ticks starts over.
    hold(() => laps(20, 40), EXTENSION_CONFIRM_TICKS - 1);
    expect(laps(10, 30)).toEqual([]);
  });

  it("does not let ticks of a shorter race confirm a longer one", () => {
    laps(40, 40);
    expect(laps(25, 40)).toEqual([lapMark(25)]);
    hold(() => laps(15, 30), EXTENSION_CONFIRM_TICKS - 1);
    laps(35, 50);
    expect(laps(25, 40)).toEqual([]);
  });

  it("knows a race made longer again after it was made shorter", () => {
    laps(40, 40);
    hold(() => laps(12, 20));
    laps(10, 20);
    hold(() => laps(20, 30));
    expect(laps(10, 30)).toEqual([lapMark(10)]);
  });

  it.each([1, 3])("repeats nothing when the counter rises by %d for good, a new leader further back", (rise) => {
    laps(20, 20);
    expect(laps(10, 20)).toEqual([halfway("laps", 10), lapMark(10, true)]);
    expect(hold(() => laps(10 + rise, 20), EXTENSION_CONFIRM_TICKS * 2)).toEqual([]);
    expect(laps(10, 20)).toEqual([]);
    expect(laps(5, 20)).toEqual([lapMark(5)]);
  });
});

describe("diffRaceDistance: a race with both limits, whose verdict moves", () => {
  /** 40 laps or 60 minutes. */
  const both = (left: number, clock: number, binding: BindingLimit | null) =>
    tick(
      { SessionLapsRemainEx: left, SessionLapsTotal: 40, SessionTimeRemain: clock, SessionTimeTotal: 3600 },
      binding,
    );

  it("still publishes halfway when each side passed its midpoint while the other ended the race", () => {
    both(40, 3600, "laps");
    expect(both(22, 1795, "laps")).toEqual([]);
    expect(both(20, 1600, "time")).toEqual([halfway("minutes", 27)]);
    expect(both(19, 1500, "time")).toEqual([]);
  });

  it("gives halfway up once the race is well past it", () => {
    both(40, 3600, "laps");
    both(22, 1795, "laps");
    expect(both(21, 1400, "time")).toEqual([]);
  });

  it("does not leave a time mark to a halfway line that gave laps", () => {
    both(40, 3600, "laps");
    both(21, 2000, "laps");
    expect(both(20, 1980, "laps")).toEqual([halfway("laps", 20), lapMark(20, true)]);
    expect(both(19, 1799, "time")).toEqual([timeMark(30)]);
  });

  it("holds a mark reached while the verdict cannot be told, and publishes it by the limit that ends the race", () => {
    both(26, 1210, "laps");
    expect(both(25, 1199, null)).toEqual([]);
    const held = structuredClone(state);
    expect(both(25, 1198, "laps")).toEqual([lapMark(25)]);

    state = held;
    expect(both(25, 1198, "time")).toEqual([timeMark(20)]);
  });
});

describe("diffRaceDistance: the first lap of a race with both limits, its verdict not in yet", () => {
  const both = (left: number, clock: number, binding: BindingLimit | null) =>
    tick({ SessionLapsRemainEx: left, SessionTimeRemain: clock }, binding);

  it("publishes the mark the first lap ended on once the verdict is in", () => {
    both(26, 2700, null);
    expect(both(25, 2640, null)).toEqual([]);
    expect(both(25, 2630, "laps")).toEqual([lapMark(25)]);
    expect(both(25, 2629, "laps")).toEqual([]);
  });

  it("does not publish a time mark that is no longer true by then", () => {
    both(40, 900, null);
    both(39, 390, null);
    expect(both(39, 340, "time")).toEqual([]);
    expect(both(39, 300, "time")).toEqual([timeMark(5)]);
  });
});

describe("diffRaceDistance: after a replay view", () => {
  const glance = () => (state = resetRaceDistanceForReplay(state));

  it("does not call a mark that passed meanwhile, and calls the next", () => {
    laps(30, 0);
    glance();
    expect(laps(18, 0)).toEqual([]);
    expect(laps(15, 0)).toEqual([lapMark(15)]);
  });

  it("does not repeat a mark or halfway when the counter stands a lap higher on the way back", () => {
    laps(20, 20);
    laps(10, 20);
    glance();
    expect(laps(11, 20)).toEqual([]);
    expect(laps(10, 20)).toEqual([]);
    expect(laps(5, 20)).toEqual([lapMark(5)]);
  });

  it("still knows the halfway line gave the mark's number", () => {
    time(1840, 1840);
    time(1000, 1840);
    expect(time(919, 1840)).toEqual([halfway("minutes", 15)]);
    glance();
    expect(time(910, 1840)).toEqual([]);
    expect(time(899, 1840)).toEqual([timeMark(15, true)]);
  });

  it("does not publish a halfway that passed meanwhile, and does one still ahead", () => {
    laps(30, 30);
    glance();
    expect(laps(14, 30)).toEqual([]);
    expect(laps(13, 30)).toEqual([]);

    state = createRaceDistanceState();
    laps(30, 30);
    glance();
    laps(16, 30);
    expect(laps(15, 30)).toEqual([halfway("laps", 15), lapMark(15, true)]);
  });

  it("repeats nothing when the leader dropped out meanwhile, the next one laps back", () => {
    laps(20, 20);
    laps(10, 20);
    laps(9, 20);
    glance();
    expect(laps(12, 20)).toEqual([]);
    expect(laps(10, 20)).toEqual([]);
    expect(laps(5, 20)).toEqual([lapMark(5)]);
  });

  it("starts again when time was added meanwhile", () => {
    time(1800, 1800);
    time(899, 1800);
    glance();
    expect(time(1500, 3000)).toEqual([]);
    expect(time(1200, 3000)).toEqual([timeMark(20)]);
  });

  it("starts again when the race was restarted meanwhile", () => {
    laps(20, 20);
    laps(9, 20);
    glance();
    expect(laps(20, 20)).toEqual([]);
    expect(laps(15, 20)).toEqual([lapMark(15)]);
    expect(laps(10, 20)).toEqual([halfway("laps", 10), lapMark(10, true)]);
  });
});

describe("diffRaceDistance: ticks that say nothing", () => {
  it("runs in a race only", () => {
    laps(11, 0);
    expect(tick({ SessionLapsRemainEx: 10 }, "laps", false)).toEqual([]);
    expect(state).toEqual(createRaceDistanceState());
  });

  it("starts from the first reading after the green, whatever it read before it", () => {
    laps(300, 0, { SessionState: SessionState.ParadeLaps });
    expect(laps(100, 0)).toEqual([]);
    expect(laps(50, 0)).toEqual([lapMark(50)]);

    // A restart of the same race.
    laps(100, 0, { SessionState: SessionState.Warmup });
    expect(laps(100, 0)).toEqual([]);
    expect(laps(50, 0)).toEqual([lapMark(50)]);
  });

  it("waits out the -1 clock between the green and the first line crossing", () => {
    expect(time(-1, 1800)).toEqual([]);
    expect(time(1800, 1800)).toEqual([]);
    expect(time(1199, 1800)).toEqual([timeMark(20)]);
  });

  it.each([0, -1])("leaves out a tick whose clock blips to %d, and still calls the next mark", (blip) => {
    time(1300, 0);
    expect(time(blip, 0)).toEqual([]);
    expect(time(1200, 0)).toEqual([timeMark(20)]);

    // The lap side of the same blip: the mark comes on the next tick.
    state = createRaceDistanceState();
    laps(11, 0);
    expect(laps(10, 0, { SessionTimeRemain: blip })).toEqual([]);
    expect(laps(10, 0)).toEqual([lapMark(10)]);
  });

  it("keeps what it knew through a tick whose session type could not be read", () => {
    laps(11, 0);
    expect(tick({ SessionLapsRemainEx: 10 }, "laps", null)).toEqual([]);
    expect(laps(10, 0)).toEqual([lapMark(10)]);
  });

  it("keeps what it knew through an Invalid session state, and stops at the chequered flag", () => {
    laps(11, 0);
    expect(laps(10, 0, { SessionState: SessionState.Invalid })).toEqual([]);
    expect(laps(10, 0)).toEqual([lapMark(10)]);
    expect(laps(5, 0, { SessionState: SessionState.Checkered })).toEqual([]);
  });

  it("takes no unreadable count or clock for a reading", () => {
    laps(11, 0);
    expect(laps(Number.NaN, 0)).toEqual([]);
    expect(laps(10, 0)).toEqual([lapMark(10)]);

    state = createRaceDistanceState();
    time(601, 0);
    expect(time(Number.NaN, 0)).toEqual([]);
    expect(time(600, 0)).toEqual([timeMark(10)]);
  });

  it("never flags a mark whose number is not the one halfway says", () => {
    const race = 60 * 60;

    time(31 * 60, race);
    // Half a minute late: halfway rounds to 29 minutes, so the 30 is no longer true.
    expect(time(30 * 60 - 30, race)).toEqual([
      { event: "race.halfway.crossed", data: { unit: "minutes", remaining: 29 } },
    ]);
  });

  it("still publishes halfway when followed from between the mark ahead of it and the midpoint", () => {
    // Half of 1780 s is 890 s, called with the 15-minute mark at 900 s.
    time(895, 1780);
    expect(time(889, 1780)).toEqual([{ event: "race.halfway.crossed", data: { unit: "minutes", remaining: 15 } }]);
  });

  it("publishes a midpoint of a minute, but not a shorter one", () => {
    time(120, 120);
    expect(time(59.99, 120)).toEqual([{ event: "race.halfway.crossed", data: { unit: "minutes", remaining: 1 } }]);

    state = createRaceDistanceState();
    time(100, 100);
    expect(time(50, 100)).toEqual([]);
  });

  it("starts the marks again when a single minute is added, though the clock runs on", () => {
    const race = 3 * 60 * 60;

    time(601, race);
    expect(time(600, race)).toHaveLength(1);

    // 60 ticks a second: the rise is under a minute from the second tick on.
    for (let i = 0; i < EXTENSION_CONFIRM_TICKS; i++) expect(time(660 - i / 60, race)).toEqual([]);

    expect(time(600, race)).toHaveLength(1);
  });
});
