import type { TelemetryData } from "@iracedeck/iracing-sdk";
import type { LapStartListEntry } from "@iracedeck/replay-store";
import { describe, expect, it } from "vitest";

import type { SimReading } from "./replay-moment.js";
import { recordedLapAt, recordedMaxLap, recordedSessionAt, replayPlaceAt, telemetryLapAt } from "./replay-place.js";
import { incidentsAt, lapsAt, MY_CAR_IDX, recordSource, sessionsAt } from "./replay-place.test-support.js";
import type { ReplayPosition } from "./replay-position-state.js";
import { listRecord, type RecordStepSource } from "./replay-record-step.js";

/** An in-session replay that says what `values` names. */
const reading = (values: Partial<SimReading>): SimReading => ({
  telemetry: null,
  sessionInfo: null,
  isOnScreen: true,
  isSavedReplay: false,
  ...values,
});

/** The lap over the laps in the session, `--` for one that is not known. A cool-down lap is past the count: a button caps it. */
function lapReadout(values: Partial<SimReading>, position: ReplayPosition, source: RecordStepSource): string {
  const { lap, lapsTotal } = replayPlaceAt(reading(values), position, source);

  if (lap === null) return lapsTotal === null ? "--" : `--/${lapsTotal}`;

  return lapsTotal === null ? String(lap) : `${lap}/${lapsTotal}`;
}

/** Laps 1-4 of car 4 in session 2, the line crossed at 50 000, 53 000, 56 000 and 59 000. */
const LAPS = lapsAt([50_000, 53_000, 56_000, 59_000]);

/** Sessions 0, 1 and 2 starting at 0, 10 000 and 40 000. */
const SESSIONS = sessionsAt([0, 10_000, 40_000]);

/**
 * Car 4's laps 1-2 of qualifying (session 1) at 20 000 and 23 000, then the
 * race (session 2, from 40 000) with its first race lap crossing at 50 000.
 */
const QUALIFYING_THEN_RACE: LapStartListEntry[] = [
  { frame: 20_000, lap: 1, sessionNum: 1, sessionUniqueId: 1 },
  { frame: 23_000, lap: 2, sessionNum: 1, sessionUniqueId: 1 },
  { frame: 50_000, lap: 1, sessionNum: 2, sessionUniqueId: 1 },
];

/** Session 2 scheduled for 25 laps. */
const SCHEDULED = { SessionInfo: { Sessions: [{ SessionNum: 2, SessionLaps: 25 }] } };

/** Telemetry on the replay's own reading of session `sessionNum`, the camera on car 4. */
function onCar4(sessionNum: number): TelemetryData {
  return { IsReplayPlaying: true, ReplaySessionNum: sessionNum, CamCarIdx: 4 } as TelemetryData;
}

/** A position the replay reads as its own, at `frame`. */
function at(frame: number, seeking = false) {
  return { frame, time: frame / 60, endFrame: undefined, seeking };
}

describe("recordedSessionAt", () => {
  const STARTS = sessionsAt([0, 60_000, 150_000]);

  it("is the last recorded session start at or before the frame", () => {
    const source = recordSource(null, STARTS);

    expect(recordedSessionAt(0, listRecord("session", source))).toBe(0);
    expect(recordedSessionAt(60_120, listRecord("session", source))).toBe(1);
    expect(recordedSessionAt(59_999, listRecord("session", source))).toBe(0);
    expect(recordedSessionAt(200_000, listRecord("session", source))).toBe(2);
  });

  it("is null with no store or no listing, or handed a lap list", () => {
    expect(recordedSessionAt(1_000, listRecord("session", { ...recordSource(null, STARTS), store: null }))).toBeNull();
    expect(recordedSessionAt(1_000, listRecord("session", recordSource(null, null)))).toBeNull();
    expect(recordedSessionAt(55_000, listRecord("lap", recordSource(LAPS, STARTS)))).toBeNull();
  });
});

describe("recordedLapAt", () => {
  it("is the lap whose landing, a second before the line, is the last at or before the frame", () => {
    const source = recordSource(LAPS, null);

    expect(recordedLapAt(54_000, listRecord("lap", source), 2)).toBe(2);
    // At the landing a lap step jumps to: that lap, not the one a second from finishing.
    expect(recordedLapAt(56_000 - 60, listRecord("lap", source), 2)).toBe(3);
    expect(recordedLapAt(56_000 - 61, listRecord("lap", source), 2)).toBe(2);
    expect(recordedLapAt(80_000, listRecord("lap", source), 2)).toBe(4);
  });

  it("is null when the lap found is another session's, or the session on screen is not known", () => {
    const listing = listRecord("lap", recordSource(QUALIFYING_THEN_RACE, null));

    // The race before the car's first race lap: its last qualifying lap is not its lap here.
    expect(recordedLapAt(45_000, listing, 2)).toBeNull();
    expect(recordedLapAt(45_000, listing, 1)).toBe(2);
    expect(recordedLapAt(51_000, listing, 2)).toBe(1);
    expect(recordedLapAt(54_000, listRecord("lap", recordSource(LAPS, null)), null)).toBeNull();
  });

  it("is null before the first recorded lap, with no store, no car on camera or no car number", () => {
    expect(recordedLapAt(10_000, listRecord("lap", recordSource(LAPS, null)), 2)).toBeNull();
    expect(recordedLapAt(54_000, listRecord("lap", { ...recordSource(LAPS, null), store: null }), 2)).toBeNull();
    expect(
      recordedLapAt(54_000, listRecord("lap", { ...recordSource(LAPS, null), camCarIdx: undefined }), 2),
    ).toBeNull();
    expect(recordedLapAt(54_000, listRecord("lap", recordSource(LAPS, null, 255)), 2)).toBeNull();
    expect(recordedLapAt(54_000, listRecord("lap", recordSource(LAPS, null, 7)), 2)).toBeNull();
    expect(recordedLapAt(54_000, listRecord("lap", recordSource(null, null)), 2)).toBeNull();
  });
});

describe("recordedMaxLap", () => {
  it("is the highest lap the record holds for the car in the session", () => {
    const listing = listRecord("lap", recordSource(QUALIFYING_THEN_RACE, null));

    expect(recordedMaxLap(listing, 1, 1)).toBe(2);
    expect(recordedMaxLap(listing, 2, 1)).toBe(1);
    expect(recordedMaxLap(listing, 0, 1)).toBeNull();
  });

  it("counts nothing when the instance on screen is not known", () => {
    const listing = listRecord("lap", recordSource(QUALIFYING_THEN_RACE, null));

    expect(recordedMaxLap(listing, 1, null)).toBeNull();
  });

  it("counts only the instance of the session it is given, so a restarted event's laps do not mix", () => {
    const listing = listRecord(
      "lap",
      recordSource(
        [
          { frame: 1_000, lap: 1, sessionNum: 2, sessionUniqueId: 1 },
          { frame: 2_000, lap: 2, sessionNum: 2, sessionUniqueId: 1 },
          { frame: 3_000, lap: 3, sessionNum: 2, sessionUniqueId: 1 },
          { frame: 9_000, lap: 1, sessionNum: 2, sessionUniqueId: 5 },
        ],
        null,
      ),
    );

    expect(recordedMaxLap(listing, 2, 5)).toBe(1);
    expect(recordedMaxLap(listing, 2, 1)).toBe(3);
  });

  it("is null when the list could not be read", () => {
    expect(recordedMaxLap(listRecord("lap", recordSource(null, null)), 2, 1)).toBeNull();
    expect(recordedMaxLap(listRecord("session", recordSource(null, SESSIONS)), 2, 1)).toBeNull();
  });
});

describe("the lap readout in a restarted event", () => {
  /** An offline event restarted at 50 000: session 0 again, a new instance. */
  const RESTARTED = [
    { sessionNum: 0, sessionUniqueId: 1, frame: 0 },
    { sessionNum: 0, sessionUniqueId: 2, frame: 50_000 },
  ];
  /** Car 4's laps 1-3 of the first instance, then lap 1 of the second at 60 000. */
  const LAPS_BOTH: LapStartListEntry[] = [
    { frame: 10_000, lap: 1, sessionNum: 0, sessionUniqueId: 1 },
    { frame: 20_000, lap: 2, sessionNum: 0, sessionUniqueId: 1 },
    { frame: 30_000, lap: 3, sessionNum: 0, sessionUniqueId: 1 },
    { frame: 60_000, lap: 1, sessionNum: 0, sessionUniqueId: 2 },
  ];
  const UNLIMITED = { SessionInfo: { Sessions: [{ SessionNum: 0, SessionLaps: "unlimited" }] } };

  function readout(
    frame: number,
    sessions: typeof RESTARTED | null = RESTARTED,
    laps: LapStartListEntry[] = LAPS_BOTH,
  ): string {
    return lapReadout({ sessionInfo: UNLIMITED, telemetry: onCar4(0) }, at(frame), recordSource(laps, sessions));
  }

  it("reads -- with no denominator before the car's first crossing of the second instance", () => {
    // Live, before that crossing is recorded: the first instance's three laps are not counted.
    expect(readout(55_000, RESTARTED, LAPS_BOTH.slice(0, 3))).toBe("--");
    // Its crossing recorded later, the lap on screen is still unknown there.
    expect(readout(55_000)).toBe("--/1");
  });

  it("counts the second instance's laps alone once the car has crossed the line in it", () => {
    expect(readout(61_000)).toBe("1/1");
    // The first instance's own reading is its own.
    expect(readout(25_000)).toBe("2/3");
  });

  it("with no session record counts no recorded laps, and takes the lap by its session alone", () => {
    expect(readout(25_000, null)).toBe("2");
  });
});

describe("the lap over the laps in the session", () => {
  const midSeek = { IsReplayPlaying: false, ReplayFrameNum: 0, CamCarIdx: 4 } as TelemetryData;

  it("is the viewed car's recorded lap over the session's laps, on the replay's own reading", () => {
    const values = { sessionInfo: SCHEDULED, telemetry: onCar4(2) };

    expect(lapReadout(values, at(57_000), recordSource(LAPS, SESSIONS))).toBe("3/25");
  });

  it("reads -- when the replay reads no session", () => {
    const telemetry = { IsReplayPlaying: true, CamCarIdx: 4 } as TelemetryData;

    expect(lapReadout({ sessionInfo: SCHEDULED, telemetry }, at(57_000), recordSource(LAPS, SESSIONS))).toBe("--");
  });

  it("while a jump is under way reads the session from the record", () => {
    const values = { sessionInfo: SCHEDULED, telemetry: midSeek };
    const landing = at(59_000 - 60, true);

    expect(lapReadout(values, landing, recordSource(LAPS, SESSIONS))).toBe("4/25");
    // With no session recorded, nothing places the landing.
    expect(lapReadout(values, landing, recordSource(LAPS, null))).toBe("--");
  });
});

describe("the session's name", () => {
  const sessionInfo = {
    SessionInfo: {
      Sessions: [
        { SessionNum: 0, SessionType: "Practice" },
        { SessionNum: 1, SessionType: "Open Qualify" },
        { SessionNum: 2, SessionType: " " },
      ],
    },
  };
  const nameAt = (
    telemetry: TelemetryData,
    position: ReplayPosition,
    sessions = SESSIONS,
    last: string | null = null,
  ) =>
    replayPlaceAt(reading({ sessionInfo, telemetry }), position, recordSource(null, sessions), { sessionName: last })
      .sessionName;

  it("is the sim's own, and the number of one that has none", () => {
    expect(nameAt(onCar4(1), at(20_000))).toBe("Open Qualify");
    expect(nameAt(onCar4(2), at(50_000))).toBe("S2");
    expect(nameAt(onCar4(3), at(50_000))).toBe("S3");
  });

  it("is none when the replay reads none", () => {
    expect(nameAt({ ReplaySessionNum: -1 } as TelemetryData, at(20_000), SESSIONS, "Practice")).toBeNull();
  });

  it("is where a jump under way lands, or stays when the record can't place that", () => {
    expect(nameAt(onCar4(1), at(5_000, true))).toBe("Practice");
    expect(nameAt(onCar4(1), at(5_000, true), [], "Open Qualify")).toBe("Open Qualify");
  });
});

describe("whether there is a step to take", () => {
  const canStep = (frame: number, source: RecordStepSource) =>
    replayPlaceAt(reading({ telemetry: onCar4(2) }), at(frame), source).canStep;

  it("is no only where the record has entries and none lies that way", () => {
    const source = recordSource(null, sessionsAt([0, 60_000, 150_000]));

    // In the first session, at its landing: nothing before it.
    expect(canStep(120, source).session).toEqual({ back: false, forward: true });
    expect(canStep(100_000, source).session).toEqual({ back: true, forward: true });
    // In the last, past its landing's window: back to its start, and nothing after it.
    expect(canStep(160_000, source).session).toEqual({ back: true, forward: false });
  });

  it("is yes with no record, since iRacing's search may still move", () => {
    const both = { back: true, forward: true };

    expect(canStep(5_000, recordSource(null, null))).toMatchObject({ lap: both, session: both });
    expect(canStep(5_000, { ...recordSource(null, null), store: null })).toMatchObject({ lap: both, session: both });
  });

  it("is yes at the last recorded lap, whose end the record does not hold", () => {
    expect(canStep(57_000, recordSource(lapsAt([50_000, 53_000, 56_000]), null)).lap).toEqual({
      back: true,
      forward: true,
    });
  });

  it("is yes to one car's incident only where the record holds one that way (#1641)", () => {
    const incidents = [...incidentsAt(4, [20_000]), ...incidentsAt(MY_CAR_IDX, [90_000])];
    const source = recordSource(null, null, 4, incidents);
    const none = { back: false, forward: false };

    expect(canStep(50_000, source)).toMatchObject({
      viewedCar: { incident: { back: true, forward: false } },
      myCar: { incident: { back: false, forward: true } },
    });
    expect(canStep(50_000, recordSource(null, null))).toMatchObject({
      viewedCar: { incident: none },
      myCar: { incident: none },
    });
  });
});

describe("the lap readout: the numerator and the denominator count the same laps", () => {
  /** Car 4's lap starts 1 … `count` of session 0 (instance 1), a lap every 3 000 frames from 3 000. */
  const lapStarts = (count: number): LapStartListEntry[] =>
    Array.from({ length: count }, (_, i) => ({
      frame: 3_000 * (i + 1),
      lap: i + 1,
      sessionNum: 0,
      sessionUniqueId: 1,
    }));
  const ONE_SESSION = sessionsAt([0]);

  function readout(laps: LapStartListEntry[], session: Record<string, unknown>, frame: number): string {
    return lapReadout(
      { sessionInfo: { SessionInfo: { Sessions: [{ SessionNum: 0, ...session }] } }, telemetry: onCar4(0) },
      at(frame),
      recordSource(laps, ONE_SESSION),
    );
  }

  it("a 25-lap race's finisher on the cool-down lap is on lap 26 of 25", () => {
    // The finish crossing at 78 000 is recorded as lap 26's start.
    expect(readout(lapStarts(26), { SessionLaps: 25 }, 79_000)).toBe("26/25");
    expect(readout(lapStarts(26), { SessionLaps: 25 }, 76_000)).toBe("25/25");
    expect(readout(lapStarts(26), { SessionLaps: 25 }, 73_000)).toBe("24/25");
  });

  it("live in a timed session, on lap 13 with 12 complete, reads 13/13 with a results row or without one", () => {
    const live = { SessionLaps: "unlimited", ResultsOfficial: 0 };

    expect(readout(lapStarts(13), { ...live, ResultsPositions: [{ CarIdx: 4, LapsComplete: 12 }] }, 39_500)).toBe(
      "13/13",
    );
    expect(readout(lapStarts(13), live, 39_500)).toBe("13/13");
  });

  it("after a timed race's flag, with 16 complete, reads 17/16 on the cool-down lap and k/16 before it", () => {
    const over = { SessionLaps: "unlimited", ResultsOfficial: 1, ResultsPositions: [{ CarIdx: 4, LapsComplete: 16 }] };

    // The crossing that completed lap 16 is recorded as lap 17's start, at 51 000.
    expect(readout(lapStarts(17), over, 52_000)).toBe("17/16");
    expect(readout(lapStarts(17), over, 16_000)).toBe("5/16");
  });
});

describe("the lap readout without a recorded lap: the lap from telemetry where the arrays are the replay's", () => {
  /** Telemetry on session 2, the camera on car 4, its `CarIdxLapCompleted` reading `completed`. */
  function car4Completed(completed: number, extra: Partial<TelemetryData> = {}): TelemetryData {
    return { ...onCar4(2), CarIdxLapCompleted: [3, 0, 7, 9, completed, 2], ...extra } as TelemetryData;
  }

  /** The readout at 57 000 of session 2 (25 laps), a saved replay or not, over `laps` (null: no record file). */
  function readout(
    telemetry: TelemetryData,
    {
      saved = true,
      laps = null as LapStartListEntry[] | null,
      sessionInfo = SCHEDULED as unknown,
      seeking = false,
    } = {},
  ): string {
    return lapReadout(
      { sessionInfo: sessionInfo, telemetry: telemetry, isSavedReplay: saved },
      at(57_000, seeking),
      recordSource(laps, SESSIONS),
    );
  }

  it("in a saved replay iRaceDeck never recorded, reads CarIdxLapCompleted + 1 over the session's laps", () => {
    expect(readout(car4Completed(13))).toBe("14/25");
  });

  it("in a saved replay whose record has no lap of the car by then, or none of it at all, reads telemetry too", () => {
    // The record's first lap of car 4 is at 60 000, after the cursor.
    expect(readout(car4Completed(13), { laps: lapsAt([60_000]) })).toBe("14/25");
    // The record lists no lap of car 4.
    expect(readout(car4Completed(13), { laps: [] })).toBe("14/25");
  });

  it("prefers the record's lap where it has one", () => {
    expect(readout(car4Completed(13), { laps: LAPS })).toBe("3/25");
  });

  describe("where the record leaves laps out after lap 2, or ends with it", () => {
    const [first, second] = lapsAt([50_000, 53_000]);
    const gap = [first, second, { ...second, frame: 90_000, lap: 9 }];

    it("reads the lap telemetry counts", () => {
      expect(readout(car4Completed(4), { laps: gap })).toBe("5/25");
      expect(readout(car4Completed(4), { laps: [first, second] })).toBe("5/25");
      // A second before the line telemetry is a lap behind what the turn landed on.
      expect(readout(car4Completed(0), { laps: gap })).toBe("2/25");
    });

    it("without telemetry, knows no lap in the gap, and the last one at the end", () => {
      expect(readout(car4Completed(4), { laps: gap, saved: false })).toBe("--/25");
      expect(readout(car4Completed(4), { laps: [first, second], saved: false })).toBe("2/25");
    });
  });

  it("scrubbed back in an in-session replay, where the arrays read the live field, still reads --/25", () => {
    expect(readout(car4Completed(13, { ReplayFrameNumEnd: 40_182 }), { saved: false })).toBe("--/25");
    expect(readout(car4Completed(13), { saved: false })).toBe("--/25");
  });

  it("at the live edge of an in-session replay with no record, reads telemetry's lap", () => {
    expect(readout(car4Completed(13, { ReplayFrameNumEnd: 1 }), { saved: false })).toBe("14/25");
  });

  it("reads -- for a car whose count is -1 or missing", () => {
    expect(readout(car4Completed(-1))).toBe("--/25");
    expect(readout(onCar4(2))).toBe("--/25");
    expect(readout({ ...car4Completed(13), CamCarIdx: 9 } as TelemetryData)).toBe("--/25");
  });

  it("counts on past the last lap: a finisher's cool-down lap, 25 of 25 completed, is lap 26", () => {
    expect(readout(car4Completed(25))).toBe("26/25");
  });

  it("keeps an unlimited session's denominator from its results, and none without them", () => {
    const unlimited = (results: unknown) => ({
      SessionInfo: { Sessions: [{ SessionNum: 2, SessionLaps: "unlimited", ResultsPositions: results }] },
    });

    expect(readout(car4Completed(13), { sessionInfo: unlimited([{ CarIdx: 4, LapsComplete: 20 }]) })).toBe("14/20");
    expect(readout(car4Completed(13), { sessionInfo: unlimited(null) })).toBe("14");
  });

  it("does not read telemetry while a jump is under way: the pending landing's lap, or --", () => {
    expect(readout(car4Completed(13), { seeking: true })).toBe("--/25");
    // Mid-seek with the record, the landing's lap as before.
    expect(readout(car4Completed(13), { laps: LAPS, seeking: true })).toBe("3/25");
  });

  it("numbers a lap as the record does at the same moment", () => {
    /**
     * Car 4's `CarIdxLapCompleted` over a race (session 2), one reading every
     * 500 frames from 40 000: −1 on the grid, 0 from the start crossing, then
     * a lap completed every 3 000 frames.
     */
    const ticks = Array.from({ length: 40 }, (_, i) => {
      const frame = 40_000 + 500 * i;

      return { frame, completed: frame < 45_000 ? -1 : Math.floor((frame - 45_000) / 3_000) };
    });
    // The recorder's rule (`replay-laps.ts`): a rise by exactly 1, or −1 → 0,
    // is the start of lap `completed + 1` at that frame.
    const recorded: LapStartListEntry[] = [];

    for (let i = 1; i < ticks.length; i++) {
      const prev = ticks[i - 1].completed;
      const cur = ticks[i].completed;

      if ((prev >= 0 && cur === prev + 1) || (prev === -1 && cur === 0)) {
        recorded.push({ frame: ticks[i].frame, lap: cur + 1, sessionNum: 2, sessionUniqueId: 1 });
      }
    }

    expect(recorded.map((start) => start.lap)).toEqual([1, 2, 3, 4, 5]);

    const lapAt = (frame: number, completed: number, laps: LapStartListEntry[] | null): string =>
      lapReadout(
        { sessionInfo: SCHEDULED, telemetry: car4Completed(completed), isSavedReplay: true },
        at(frame),
        recordSource(laps, SESSIONS),
      );

    // Every reading from the first crossing on. None falls in the second before
    // a crossing, where the record already reads the lap its step lands on.
    for (const { frame, completed } of ticks.filter((tick) => tick.completed >= 0)) {
      expect(lapAt(frame, completed, null)).toBe(lapAt(frame, completed, recorded));
    }

    expect(lapAt(46_000, 0, null)).toBe("1/25");
    expect(lapAt(51_500, 2, null)).toBe("3/25");
  });
});

describe("telemetryLapAt", () => {
  it("is CarIdxLapCompleted + 1 of the camera car where the arrays are trusted and the reading is the replay's", () => {
    const lapOf = (telemetry: TelemetryData | null, position: ReplayPosition) =>
      telemetryLapAt(reading({ isSavedReplay: true, telemetry }), position);
    const camera = (CamCarIdx: number) => ({ CamCarIdx, CarIdxLapCompleted: [5, 0] }) as TelemetryData;

    expect(lapOf(camera(1), at(1_000))).toBe(1);
    expect(lapOf(camera(1), at(1_000, true))).toBeNull();
    expect(lapOf(camera(255), at(1_000))).toBeNull();
    expect(lapOf(null, at(1_000))).toBeNull();
  });
});
