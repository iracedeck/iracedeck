import type { SessionDescriptor } from "@iracedeck/event-bus";
import { type SessionReportV2, SessionReportV2Schema } from "@iracedeck/usage-report";
import { describe, expect, it } from "vitest";

import type { DayAggregate } from "./day-aggregate.js";
import type { UsageRecorderOptions } from "./recorder.js";
import {
  finishSession,
  type OpenSession,
  OpenSessionSchema,
  SessionCapture,
  uncontrolledForWire,
  wireEventTypeOf,
  wireKindOf,
} from "./session-capture.js";
import { createTraitTallies, deriveTraits } from "./trait-tallies.js";
import { aDescriptor, createFakeClock, createFakeSim, createRecorder } from "./usage-fakes.test-support.js";

const MINUTE = 60_000;

function setup(start?: number, recorderOptions: Partial<UsageRecorderOptions> = {}) {
  const clock = createFakeClock(start);
  const sim = createFakeSim();
  const recorder = createRecorder(clock, recorderOptions);
  const reports: SessionReportV2[] = [];
  const capture = new SessionCapture({ sim, clock, recorder, onReport: (report) => reports.push(report) });
  const stop = capture.start();

  recorder.contextAppeared({
    context: "key",
    action: "pit-service",
    mode: "fuel",
    surface: "key",
    settings: {},
  });

  /** One sampled tick per second for `ms`, the player on track or not. */
  const drive = (ms: number, onTrack: boolean | null = true): void => {
    sim.onTrack = onTrack;

    for (let elapsed = 0; elapsed < ms; elapsed += 1_000) {
      clock.advance(1_000);
      sim.tick();
    }
  };

  /** Open a session with `descriptor` on the next tick. */
  const open = (descriptor: SessionDescriptor = aDescriptor()): void => {
    sim.descriptor = descriptor;
    clock.advance(1_000);
    sim.tick();
  };

  return { clock, sim, recorder, reports, capture, stop, drive, open };
}

describe("SessionCapture — boundaries", () => {
  it("opens on the first tick with a descriptor, not before", () => {
    const { sim, capture, clock } = setup();

    clock.advance(1_000);
    sim.tick();
    expect(capture.openSession).toBeNull();

    sim.descriptor = aDescriptor();
    clock.advance(1_000);
    sim.tick();
    expect(capture.openSession).not.toBeNull();
    expect(capture.openSession!.descriptor.track.trackId).toBe(341);
  });

  it("closes on onSessionChanged, and the next session opens on a later tick", () => {
    const { sim, capture, reports, open, drive } = setup();

    open();
    drive(3 * MINUTE);
    sim.changeSession();

    expect(reports).toHaveLength(1);
    expect(capture.openSession).toBeNull();

    sim.descriptor = aDescriptor({ kind: "qualifying" });
    drive(1_000);
    expect(capture.openSession?.descriptor.kind).toBe("qualifying");
  });

  it("closes on a tick that finds the sim disconnected, ending at the last sample", () => {
    const { sim, capture, reports, open, drive, clock } = setup();

    open();
    drive(118_000);
    sim.connected = false;
    clock.advance(10 * MINUTE);
    sim.tick();

    // Presence ran to the last sample (118 s), not to the tick that noticed;
    // to the tick, it would have been over ten minutes and reported.
    expect(capture.openSession).toBeNull();
    expect(reports).toEqual([]);
  });

  it("poll() closes a session whose sim went without another tick", () => {
    const { sim, capture, reports, open, drive } = setup();

    open();
    drive(3 * MINUTE);
    sim.connected = false;
    capture.poll();

    expect(capture.openSession).toBeNull();
    expect(reports).toHaveLength(1);
  });

  it("poll() leaves a connected session open", () => {
    const { capture, open, drive } = setup();

    open();
    drive(3 * MINUTE);
    capture.poll();

    expect(capture.openSession).not.toBeNull();
  });

  it("closes on onSimTerminated", () => {
    const { sim, capture, reports, open, drive } = setup();

    open();
    drive(3 * MINUTE);
    sim.terminate();

    expect(capture.openSession).toBeNull();
    expect(reports).toHaveLength(1);
  });

  it("closeForExit() closes and returns the outcome; with nothing open it returns null", () => {
    const { capture, reports, open, drive } = setup();

    expect(capture.closeForExit()).toBeNull();

    open();
    drive(3 * MINUTE);

    expect(capture.closeForExit()).toMatchObject({ kind: "reported" });
    expect(reports).toHaveLength(1);
  });

  it("closeRestored() ends a session persisted by a crashed run at its last sample", () => {
    const { capture, reports, open, drive } = setup();

    open();
    drive(3 * MINUTE);
    const persisted: OpenSession = JSON.parse(JSON.stringify(capture.openSession));

    const fresh = setup();

    expect(fresh.capture.closeRestored(persisted)).toMatchObject({ kind: "reported" });
    expect(fresh.reports).toHaveLength(1);
    expect(reports).toHaveLength(0);
    // Tallied because it is reported (the positive control of the next test).
    expect(fresh.recorder.aggregate.sessions.byKind).toEqual([{ kind: "race", count: 1 }]);
  });

  it("closeRestored() of a session whose week the endpoint no longer takes neither reports nor tallies it", () => {
    const { capture, open, drive, clock } = setup();

    open();
    drive(3 * MINUTE);
    const persisted: OpenSession = JSON.parse(JSON.stringify(capture.openSession));

    // The next start is five weeks later: the session's week is outside sessionWeekWindow.
    const fresh = setup(clock.now() + 5 * 7 * 24 * 60 * MINUTE);

    expect(fresh.capture.closeRestored(persisted)).toEqual({ kind: "out-of-window" });
    expect(fresh.reports).toEqual([]);
    expect(fresh.recorder.aggregate.sessions).toEqual({ byKind: [], byScheduled: [] });
    expect(fresh.recorder.traits).toEqual(createTraitTallies());
  });

  it("stop() unsubscribes every listener", () => {
    const { sim, stop } = setup();

    expect(sim.listenerCount()).toBe(5);
    stop();
    expect(sim.listenerCount()).toBe(0);
  });

  it("does nothing while usage data is off", () => {
    const { sim, recorder, capture, clock } = setup();

    recorder.enabled = false;
    sim.descriptor = aDescriptor();
    clock.advance(1_000);
    sim.tick();

    expect(sim.connectedReads).toBe(0);
    expect(capture.openSession).toBeNull();
  });
});

describe("SessionCapture — sampling", () => {
  it("samples a tick at most once a second", () => {
    const { sim, clock } = setup();

    clock.advance(1_000);

    for (let i = 0; i < 100; i += 1) sim.tick();

    expect(sim.connectedReads).toBe(1);

    clock.advance(999);
    sim.tick();
    expect(sim.connectedReads).toBe(1);

    clock.advance(1);
    sim.tick();
    expect(sim.connectedReads).toBe(2);
  });

  it("a clock set back keeps sampling: a deadline more than one interval ahead of now is reset", () => {
    const { sim, clock, capture, open, drive } = setup();

    open();
    drive(5_000, true);

    const reads = sim.connectedReads;

    // The wall clock corrected an hour back.
    clock.advance(-60 * MINUTE);

    for (let i = 0; i < 3; i += 1) {
      clock.advance(1_000);
      sim.tick();
    }

    expect(sim.connectedReads).toBe(reads + 3);
    expect(capture.openSession!.lastSampleAt).toBe(clock.t);
  });

  it("control: a deadline at most one interval ahead still holds the next tick back", () => {
    const { sim, clock } = setup();

    clock.advance(1_000);
    sim.tick();
    sim.tick();
    clock.advance(999);
    sim.tick();

    expect(sim.connectedReads).toBe(1);
  });

  it("counts driven time on samples with the car on track, each gap capped at five seconds", () => {
    const { sim, clock, capture, open, drive } = setup();

    open();
    drive(10_000, true);
    drive(10_000, false);
    drive(10_000, null);
    expect(capture.openSession!.drivenMs).toBe(10_000);

    clock.advance(30_000);
    sim.onTrack = true;
    sim.tick();
    expect(capture.openSession!.drivenMs).toBe(15_000);
  });

  it("keeps the latest description, a car named after the session opened", () => {
    const { sim, capture, open, drive } = setup();

    open(aDescriptor({ car: null }));
    sim.descriptor = aDescriptor();
    drive(1_000);

    expect(capture.openSession!.descriptor.car?.carId).toBe(67);
  });

  it("notes the sim and its unit system on today's aggregate", () => {
    const { sim, recorder, open } = setup();

    sim.units = "imperial";
    open();

    expect(recorder.aggregate.sim).toBe("iracing");
    expect(recorder.aggregate.displayUnits).toBe("imperial");
  });

  it("marks the next day's sim when a session crosses UTC midnight, so that day seals with it", () => {
    const sealed: DayAggregate[] = [];
    const { clock, recorder, open, drive } = setup(Date.parse("2026-11-30T23:58:00Z"), {
      onDayEnded: (day) => sealed.push(day),
    });

    open();
    drive(4 * MINUTE);

    expect(sealed.map((day) => [day.date, day.sim])).toEqual([["2026-11-30", "iracing"]]);
    expect(recorder.aggregate.date).toBe("2026-12-01");
    expect(recorder.aggregate.sim).toBe("iracing");

    // The next midnight seals the day the session ran into.
    clock.advance(24 * 60 * MINUTE);
    recorder.rollIfDayChanged();

    expect(sealed.map((day) => [day.date, day.sim])).toEqual([
      ["2026-11-30", "iracing"],
      ["2026-12-01", "iracing"],
    ]);
  });

  it("marks the day's sim when sharing is turned on while the sim is in a session", () => {
    const { recorder, open, drive } = setup();

    recorder.enabled = false;
    open();
    drive(5_000);
    expect(recorder.aggregate.sim).toBeNull();

    recorder.enabled = true;
    drive(1_000);

    expect(recorder.aggregate.sim).toBe("iracing");
  });
});

describe("SessionCapture — what is reported", () => {
  it("does not report a session present under two minutes; two minutes is reported (the control)", () => {
    const short = setup();

    short.open();
    short.drive(119_000);
    short.sim.changeSession();
    expect(short.reports).toEqual([]);

    const enough = setup();

    enough.open();
    enough.drive(120_000);
    enough.sim.changeSession();
    expect(enough.reports).toHaveLength(1);
  });

  it("does not report a live session the player's car was never on track in; one sample on track is enough", () => {
    const spectating = setup();

    spectating.open();
    spectating.drive(10 * MINUTE, false);
    spectating.sim.changeSession();
    expect(spectating.reports).toEqual([]);

    const drove = setup();

    drove.open();
    drove.drive(10 * MINUTE, false);
    drove.drive(1_000, true);
    drove.sim.changeSession();
    expect(drove.reports).toHaveLength(1);
    expect(drove.reports[0].driven).toBe("none");
  });

  it("reports driven `none` under a minute, 5 from a minute, and 10 just past five minutes", () => {
    const drivenAfter = (ms: number): SessionReportV2["driven"] => {
      const run = setup();

      run.open();
      run.drive(ms, true);
      run.drive(3 * MINUTE, false);
      run.sim.changeSession();

      return run.reports[0].driven;
    };

    expect(drivenAfter(59_000)).toBe("none");
    expect(drivenAfter(60_000)).toBe(5);
    expect(drivenAfter(5 * MINUTE)).toBe(5);
    expect(drivenAfter(5 * MINUTE + 1_000)).toBe(10);
    expect(drivenAfter(25 * MINUTE)).toBe(25);
  });

  it.each([
    [59_999, "none"],
    [MINUTE, 5],
    [5 * MINUTE, 5],
    [5 * MINUTE + 1, 10],
    [43 * MINUTE, 45],
  ])("reports %d ms on track as driven %j, rounded up to a 5-minute step", (drivenMs, expected) => {
    const outcome = finishSession(
      { descriptor: aDescriptor(), openedAt: 0, lastSampleAt: 60 * MINUTE, drivenMs, everOnTrack: true },
      60 * MINUTE,
    );

    expect(outcome).toMatchObject({ kind: "reported", report: { driven: expected } });
  });

  it("reports a replay's driven time as `none` whatever its time on track", () => {
    const outcome = finishSession(
      {
        descriptor: aDescriptor({ kind: "replay", eventType: null }),
        openedAt: 0,
        lastSampleAt: 60 * MINUTE,
        drivenMs: 40 * MINUTE,
        everOnTrack: true,
      },
      60 * MINUTE,
    );

    expect(outcome).toMatchObject({ kind: "reported", report: { kind: "replay", driven: "none" } });
  });

  it("reports a replay, never on track, with driven `none`, even when the sim says on track", () => {
    const { reports, open, drive, sim } = setup();

    open(aDescriptor({ kind: "replay", eventType: null }));
    drive(5 * MINUTE, true);
    sim.changeSession();

    expect(reports[0]).toMatchObject({ kind: "replay", driven: "none", eventType: "other" });
  });

  it("reports a null kind and event type as `other`", () => {
    const { reports, open, drive, sim } = setup();

    open(aDescriptor({ kind: null, eventType: null }));
    drive(3 * MINUTE);
    sim.changeSession();

    expect(reports[0]).toMatchObject({ kind: "other", eventType: "other" });
  });

  it("builds the report from the descriptor: track by display name, ids as strings", () => {
    const { reports, open, drive, sim } = setup();

    open(
      aDescriptor({
        track: { sim: "iracing", trackId: 341, trackName: "adelaide", trackConfigName: "Grand Prix" },
        trackDisplayName: "Adelaide Street Circuit",
        team: true,
        scheduledSeconds: null,
        scheduledLaps: 12,
      }),
    );
    drive(25 * MINUTE);
    sim.changeSession();

    expect(reports[0]).toEqual({
      week: "2026-11-30",
      sim: "iracing",
      eventType: "official",
      kind: "race",
      team: true,
      scheduled: "laps-only",
      scheduledLaps: 12,
      driven: 25,
      track: { id: "341", name: "Adelaide Street Circuit", config: "Grand Prix" },
      car: { id: "67" },
      carClass: "GT3",
      raceEvents: {
        refuelStops: "none",
        tireStops: "none",
        incidents1x: "none",
        incidents2x: "none",
        incidents4x: "none",
      },
    });
    expect(SessionReportV2Schema.safeParse(reports[0]).success).toBe(true);
  });

  it("sends a null car as null", () => {
    const { reports, open, drive, sim } = setup();

    open(aDescriptor({ car: null }));
    drive(3 * MINUTE);
    sim.changeSession();

    expect(reports[0].car).toBeNull();
  });

  it("names the week by the Monday of the UTC day the session ended on", () => {
    const sunday = setup(Date.parse("2026-12-06T23:50:00Z"));

    sunday.open();
    sunday.drive(3 * MINUTE);
    sunday.sim.changeSession();
    expect(sunday.reports[0].week).toBe("2026-11-30");

    const overMidnight = setup(Date.parse("2026-12-06T23:58:00Z"));

    overMidnight.open();
    overMidnight.drive(3 * MINUTE);
    overMidnight.sim.changeSession();
    expect(overMidnight.reports[0].week).toBe("2026-12-07");
  });

  it("does not report a descriptor the wire refuses, and says only where", () => {
    const outcome = finishSession(
      {
        descriptor: { ...aDescriptor({ sim: "Not A Sim" }) } as OpenSession["descriptor"],
        openedAt: 0,
        lastSampleAt: 3 * MINUTE,
        drivenMs: 3 * MINUTE,
        everOnTrack: true,
      },
      3 * MINUTE,
    );

    expect(outcome).toEqual({ kind: "invalid", issue: "sim" });
  });

  it("tallies each reported session, and only reported ones, into today's aggregate", () => {
    const { recorder, open, drive, sim } = setup();

    open();
    drive(30_000);
    sim.changeSession();
    open(aDescriptor({ kind: "practice", scheduledSeconds: null }));
    drive(3 * MINUTE);
    sim.changeSession();

    expect(recorder.aggregate.sessions).toEqual({
      byKind: [{ kind: "practice", count: 1 }],
      byScheduled: [{ scheduled: "unlimited", count: 1 }],
    });
  });
});

describe("SessionCapture — the scheduled minutes", () => {
  it("reports the scheduled length in minutes rounded to 5, and keys and tallies the session by that value's bucket", () => {
    const { recorder, capture, open, drive, sim, reports } = setup();

    open(aDescriptor({ scheduledSeconds: 43 * 60 }));
    recorder.press("key", "key");
    expect(capture.lengthKey).toBe("45-90m");
    drive(3 * MINUTE);
    sim.changeSession();

    expect(reports.map((report) => report.scheduled)).toEqual([45]);
    expect(recorder.aggregate.presses.map((p) => p.length)).toEqual(["45-90m"]);
    expect(recorder.aggregate.sessions.byScheduled).toEqual([{ scheduled: "45-90m", count: 1 }]);
  });

  it.each([
    [2 * 60 + 29, 5],
    [7 * 60 + 29, 5],
    [7 * 60 + 30, 10],
    [22 * 60 + 30, 25],
    [24 * 60 * 60, 1440],
  ])("reports a %d s time limit as %d minutes", (scheduledSeconds, expected) => {
    const outcome = finishSession(
      {
        descriptor: { ...aDescriptor({ scheduledSeconds, scheduledLaps: 10 }) } as OpenSession["descriptor"],
        openedAt: 0,
        lastSampleAt: 3 * MINUTE,
        drivenMs: 3 * MINUTE,
        everOnTrack: true,
      },
      3 * MINUTE,
    );

    expect(outcome).toMatchObject({ kind: "reported", report: { scheduled: expected } });
  });
});

describe("SessionCapture — the lap limit (#1933)", () => {
  it.each([
    ["a time limit only", 30, null, { scheduledSeconds: 30 * 60, scheduledLaps: null }],
    ["a time and a lap limit", 10, 2, { scheduledSeconds: 600, scheduledLaps: 2 }],
    ["a lap limit only", "laps-only", 12, { scheduledSeconds: null, scheduledLaps: 12 }],
    ["no limit", "unlimited", null, { scheduledSeconds: null, scheduledLaps: null }],
  ])("reports a session with %s as scheduled %j, scheduledLaps %j", (_name, scheduled, scheduledLaps, limits) => {
    const { reports, open, drive, sim } = setup();

    open(aDescriptor(limits));
    drive(3 * MINUTE);
    sim.changeSession();

    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({ scheduled, scheduledLaps });
    expect(SessionReportV2Schema.safeParse(reports[0]).success).toBe(true);
  });

  it("persists the lap limit with the open session, so a restored session reports it", () => {
    const { capture, open } = setup();

    open(aDescriptor({ scheduledSeconds: null, scheduledLaps: 30 }));

    const restored = OpenSessionSchema.parse(JSON.parse(JSON.stringify(capture.openSession)));
    const outcome = finishSession({ ...restored, everOnTrack: true }, restored.openedAt + 3 * MINUTE);

    expect(outcome).toMatchObject({ kind: "reported", report: { scheduled: "laps-only", scheduledLaps: 30 } });
  });
});

describe("SessionCapture — race events (#1883)", () => {
  const NONE = {
    refuelStops: "none",
    tireStops: "none",
    incidents1x: "none",
    incidents2x: "none",
    incidents4x: "none",
  };

  /** The race events reported of a session in which `during` happened. */
  const eventsOf = (during: (run: ReturnType<typeof setup>) => void, descriptor?: SessionDescriptor) => {
    const run = setup();

    run.open(descriptor);
    run.drive(3 * MINUTE);
    during(run);
    run.sim.changeSession();
    expect(run.reports).toHaveLength(1);

    return run.reports[0].raceEvents;
  };

  const times = (count: number, run: () => void): void => {
    for (let i = 0; i < count; i += 1) run();
  };

  it.each([
    [0, "none"],
    [1, "1"],
    [2, "2"],
    [3, "3+"],
    [7, "3+"],
  ] as const)("%d stops are %s, fuel and tires each on its own", (count, range) => {
    const fuel = eventsOf(({ sim }) => times(count, () => sim.pitStop({ refuelled: true, tiresChanged: false })));
    const tires = eventsOf(({ sim }) => times(count, () => sim.pitStop({ refuelled: false, tiresChanged: true })));

    expect(fuel).toEqual({ ...NONE, refuelStops: range });
    expect(tires).toEqual({ ...NONE, tireStops: range });
  });

  it.each([
    ["incidents", { incidents1x: null, incidents2x: null, incidents4x: null }],
    ["refuelling", { refuelStops: null }],
    ["tires", { tireStops: null }],
  ] as const)("a sim that cannot report %s leaves those empty, never none", (fact, empty) => {
    const run = setup();

    run.sim.raceFacts = { ...run.sim.raceFacts, [fact]: false };
    run.open();
    run.drive(3 * MINUTE);
    run.sim.changeSession();
    // One that arrives all the same does not turn the empty into a number.
    run.open();
    run.drive(3 * MINUTE);
    run.sim.incident(1);
    run.sim.pitStop({ refuelled: true, tiresChanged: true });
    run.sim.changeSession();

    expect(run.reports[0].raceEvents).toEqual({ ...NONE, ...empty });
    expect(run.reports[1].raceEvents).toEqual({
      ...NONE,
      refuelStops: "1",
      tireStops: "1",
      incidents1x: "1-2",
      ...empty,
    });
  });

  it("a stop that took both counts in both", () => {
    expect(eventsOf(({ sim }) => sim.pitStop({ refuelled: true, tiresChanged: true }))).toEqual({
      ...NONE,
      refuelStops: "1",
      tireStops: "1",
    });
  });

  it("one stop whose reading was missing makes that field null for the race, and leaves the other", () => {
    const events = eventsOf(({ sim }) => {
      sim.pitStop({ refuelled: true, tiresChanged: true });
      sim.pitStop({ refuelled: null, tiresChanged: true });
      sim.pitStop({ refuelled: true, tiresChanged: true });
    });

    expect(events).toEqual({ ...NONE, refuelStops: null, tireStops: "3+" });
  });

  it.each([
    [0, "none"],
    [1, "1-2"],
    [2, "1-2"],
    [3, "3+"],
    [9, "3+"],
  ] as const)("%d incidents of one value are %s, each value on its own", (count, range) => {
    for (const [points, field] of [
      [1, "incidents1x"],
      [2, "incidents2x"],
      [4, "incidents4x"],
    ] as const) {
      expect(eventsOf(({ sim }) => times(count, () => sim.incident(points)))).toEqual({ ...NONE, [field]: range });
    }
  });

  it("an incident of another value is in no field", () => {
    expect(eventsOf(({ sim }) => sim.incident(3))).toEqual(NONE);
  });

  it("a 1x that grew to 4x counts once, at 4x, one step or two", () => {
    expect(
      eventsOf(({ sim }) => {
        sim.incident(1);
        sim.incident(4, 1);
      }),
    ).toEqual({ ...NONE, incidents4x: "1-2" });
    expect(
      eventsOf(({ sim }) => {
        sim.incident(1);
        sim.incident(2, 1);
        sim.incident(4, 2);
      }),
    ).toEqual({ ...NONE, incidents4x: "1-2" });
  });

  it("an upgrade takes back its own step and no other incident of that value", () => {
    const events = eventsOf(({ sim }) => {
      times(3, () => sim.incident(1));
      sim.incident(4, 1);
    });

    expect(events).toEqual({ ...NONE, incidents1x: "1-2", incidents4x: "1-2" });
  });

  it("an upgrade whose first step came before the capture counts at 4x and takes nothing back; a later 1x counts", () => {
    const { sim, open, drive, reports } = setup();

    sim.incident(1);
    open();
    drive(3 * MINUTE);
    sim.incident(4, 1);
    sim.incident(1);
    sim.changeSession();

    expect(reports[0].raceEvents).toEqual({ ...NONE, incidents1x: "1-2", incidents4x: "1-2" });
  });

  it("an upgrade of an unseen step never takes back an earlier incident of another value", () => {
    const { sim, open, drive, reports } = setup();

    open();
    drive(3 * MINUTE);
    sim.incident(2);
    sim.incident(4, 1);
    sim.changeSession();

    expect(reports[0].raceEvents).toEqual({ ...NONE, incidents2x: "1-2", incidents4x: "1-2" });
  });

  it.each(["test", "practice", "qualifying", "replay", null] as const)(
    "a %s session reports null, whatever happened in it",
    (kind) => {
      const events = eventsOf(({ sim }) => {
        sim.incident(4);
        sim.pitStop({ refuelled: true, tiresChanged: true });
      }, aDescriptor({ kind }));

      expect(events).toBeNull();
    },
  );

  it("counts from the start in a race whose kind the sim says only later", () => {
    const { sim, open, drive, reports } = setup();

    open(aDescriptor({ kind: null }));
    sim.incident(2);
    sim.pitStop({ refuelled: true, tiresChanged: false });
    sim.descriptor = aDescriptor({ kind: "race" });
    drive(3 * MINUTE);
    sim.changeSession();

    expect(reports[0].raceEvents).toEqual({ ...NONE, refuelStops: "1", incidents2x: "1-2" });
  });

  it("starts the next session from zero, the last incident included", () => {
    const { sim, open, drive, reports } = setup();

    open();
    drive(3 * MINUTE);
    times(3, () => sim.incident(1));
    sim.pitStop({ refuelled: null, tiresChanged: true });
    sim.changeSession();
    // Between the sessions: in neither.
    sim.incident(2);
    open();
    drive(3 * MINUTE);
    // Replaces a 1x the second capture never saw.
    sim.incident(4, 1);
    sim.changeSession();

    expect(reports.map((report) => report.raceEvents)).toEqual([
      { ...NONE, refuelStops: null, tireStops: "1", incidents1x: "3+" },
      { ...NONE, incidents4x: "1-2" },
    ]);
  });

  it("counts nothing while usage data is off, and starts from zero when it is turned on", () => {
    const { sim, open, drive, recorder, capture, reports } = setup();

    open();
    drive(3 * MINUTE);
    sim.incident(1);
    recorder.enabled = false;
    sim.incident(1);
    sim.pitStop({ refuelled: true, tiresChanged: true });
    expect(capture.openSession?.raceCounts).toMatchObject({ incidents1x: 1, refuelStops: 0 });

    capture.discard();
    recorder.enabled = true;
    drive(3 * MINUTE);
    sim.changeSession();

    expect(reports).toHaveLength(1);
    expect(reports[0].raceEvents).toEqual(NONE);
  });

  it("survives a crash with the open session: the restored session reports what was counted", () => {
    const { sim, open, drive, capture } = setup();

    open();
    drive(3 * MINUTE);
    sim.incident(2);
    sim.pitStop({ refuelled: true, tiresChanged: null });

    const persisted = OpenSessionSchema.parse(JSON.parse(JSON.stringify(capture.openSession)));
    const fresh = setup();

    fresh.capture.closeRestored(persisted);

    expect(fresh.reports[0].raceEvents).toEqual({ ...NONE, refuelStops: "1", tireStops: null, incidents2x: "1-2" });
  });

  it("reports a race a version before this one left open with null, never as none", () => {
    const { open, drive, capture } = setup();

    open();
    drive(3 * MINUTE);

    const { raceCounts: _, ...older } = capture.openSession!;
    const fresh = setup();

    fresh.capture.closeRestored(OpenSessionSchema.parse(JSON.parse(JSON.stringify(older))));

    expect(fresh.reports[0]).toMatchObject({ kind: "race", raceEvents: null });
  });
});

describe("SessionCapture — the session length key", () => {
  it("counts outside a session under `no-session`, inside under the session's scheduled value", () => {
    const { recorder, open, drive, sim } = setup();

    recorder.press("key", "key");
    recorder.callout("spotter.clear");

    open(aDescriptor({ scheduledSeconds: 4 * 60 * 60 }));
    recorder.press("key", "key");
    recorder.dialTicks("key", 3);
    recorder.callout("spotter.clear");
    drive(3 * MINUTE);
    sim.changeSession();

    recorder.press("key", "key");

    expect(recorder.aggregate.presses.map((p) => [p.length, p.count])).toEqual([
      ["no-session", 2],
      ["3-6h", 1],
    ]);
    expect(recorder.aggregate.dialTicks.map((d) => d.length)).toEqual(["3-6h"]);
    expect(recorder.aggregate.callouts.map((c) => [c.length, c.count])).toEqual([
      ["no-session", 1],
      ["3-6h", 1],
    ]);
  });

  it.each([
    [aDescriptor({ scheduledSeconds: 10 * 60 }), "lt20m"],
    [aDescriptor({ scheduledSeconds: null, scheduledLaps: 20 }), "laps-only"],
    [aDescriptor({ scheduledSeconds: null, scheduledLaps: null }), "unlimited"],
  ])("keys counts by the scheduled value %#", (descriptor, expected) => {
    const { recorder, capture, open } = setup();

    open(descriptor);

    expect(capture.lengthKey).toBe(expected);
    expect(recorder.sessionLength).toBe(expected);
  });

  it("keys a session's counts by its scheduled value even when it is later discarded as too short", () => {
    const { recorder, open, sim, reports } = setup();

    open(aDescriptor({ scheduledSeconds: 7 * 60 * 60 }));
    recorder.press("key", "key");
    sim.changeSession();

    expect(reports).toEqual([]);
    expect(recorder.aggregate.presses[0].length).toBe("gt6h");
  });

  it("moves the key with a session change", () => {
    const { recorder, open, sim } = setup();

    open(aDescriptor({ kind: "practice", scheduledSeconds: null }));
    expect(recorder.sessionLength).toBe("unlimited");

    sim.changeSession();
    expect(recorder.sessionLength).toBe("no-session");

    open(aDescriptor({ scheduledSeconds: 50 * 60 }));
    expect(recorder.sessionLength).toBe("45-90m");
  });

  it("nothing is ever counted into the session's own record", () => {
    const quiet = setup();
    const busy = setup();

    for (const run of [quiet, busy]) {
      run.open();
      run.drive(1_000);
    }

    for (let i = 0; i < 50; i += 1) {
      busy.recorder.press("key", "key");
      busy.recorder.dialTicks("key", 2);
      busy.recorder.callout("spotter.clear");
      busy.recorder.boundaryReport("sdk-controller");
    }

    // The control: the presses did land, on the install aggregate.
    expect(busy.recorder.aggregate.presses[0].count).toBe(50);
    expect(busy.capture.openSession).toEqual(quiet.capture.openSession);
    expect(Object.keys(OpenSessionSchema.shape).sort()).toEqual(
      ["descriptor", "drivenMs", "everOnTrack", "lastSampleAt", "openedAt", "raceCounts"].sort(),
    );

    for (const run of [quiet, busy]) {
      run.drive(3 * MINUTE);
      run.sim.changeSession();
    }

    expect(busy.reports).toEqual(quiet.reports);
  });

  it("is `no-session` after a discard (opt-out), and the session is gone unreported", () => {
    const { recorder, capture, open, reports } = setup();

    open();
    capture.discard();

    expect(capture.openSession).toBeNull();
    expect(recorder.sessionLength).toBe("no-session");
    expect(reports).toEqual([]);
  });
});

describe("SessionCapture — traits", () => {
  const raceDay = (races: number) => {
    const run = setup();

    for (let i = 0; i < races; i += 1) {
      run.open(aDescriptor({ scheduledSeconds: 15 * 60 }));
      run.drive(3 * MINUTE);
      run.sim.changeSession();
    }

    return deriveTraits(run.recorder.traits, run.recorder.aggregate.date);
  };

  it("reads `none` with four sessions in the window, and a value with five", () => {
    expect(raceDay(4)).toEqual({ raceLength: "none", eventMix: "none", team: "none" });
    expect(raceDay(5)).toEqual({ raceLength: "sprint", eventMix: "official", team: "solo" });
  });
});

describe("the wire maps", () => {
  it("map each catalog value to the wire, and null to `other`", () => {
    expect(wireKindOf("qualifying")).toBe("qualifying");
    expect(wireKindOf(null)).toBe("other");
    expect(wireEventTypeOf("league")).toBe("league");
    expect(wireEventTypeOf(null)).toBe("other");
  });

  it("fits an uncontrolled string to the wire: control characters dropped, cut to 100 code points", () => {
    expect(uncontrolledForWire("Spa\u0000-\u001fFrancorchamps\u007f")).toBe("Spa-Francorchamps");
    expect([...uncontrolledForWire("🏁".repeat(150))]).toHaveLength(100);
    expect(uncontrolledForWire("\ud800lone")).toBe("�lone");
  });
});
