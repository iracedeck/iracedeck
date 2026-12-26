import { silentLogger } from "@iracedeck/logger";
import type { SessionReportV2 } from "@iracedeck/usage-report";
import { describe, expect, it, vi } from "vitest";

import { createDayAggregate, DayAggregateSchema } from "./day-aggregate.js";
import type { ContextAppearance } from "./recorder.js";
import { createFakeClock, createRecorder, NOON_MONDAY } from "./usage-fakes.test-support.js";
import { WITHHELD_CALLOUTS } from "./withheld-callouts.js";

const appearance = (overrides: Partial<ContextAppearance> = {}): ContextAppearance => ({
  context: "ctx-1",
  action: "fuel-service",
  mode: "add-fuel",
  surface: "key",
  deviceType: 7,
  deviceId: "deck-a",
  settings: { mode: "add-fuel" },
  ...overrides,
});

const report = (overrides: Partial<SessionReportV2> = {}): SessionReportV2 => ({
  week: "2026-11-30",
  sim: "iracing",
  eventType: "official",
  kind: "race",
  team: false,
  scheduled: 30,
  scheduledLaps: null,
  driven: 25,
  track: { id: "341", name: "Adelaide", config: "" },
  car: { id: "67" },
  carClass: "GT3",
  raceEvents: null,
  ...overrides,
});

describe("UsageRecorder — counts and the session length key", () => {
  it("keys presses, ticks and callouts by the session length key at the moment they happen", () => {
    const recorder = createRecorder(createFakeClock());

    recorder.contextAppeared(appearance());
    recorder.press("ctx-1", "key");
    recorder.dialTicks("ctx-1", 2);
    recorder.callout("spotter.clear");

    recorder.sessionLength = "3-6h";
    recorder.press("ctx-1", "key");
    recorder.press("ctx-1", "key");
    recorder.dialTicks("ctx-1", -5);
    recorder.callout("spotter.clear");

    expect(recorder.aggregate.presses).toEqual([
      { action: "fuel-service", mode: "add-fuel", surface: "key", length: "no-session", count: 1 },
      { action: "fuel-service", mode: "add-fuel", surface: "key", length: "3-6h", count: 2 },
    ]);
    expect(recorder.aggregate.dialTicks).toEqual([
      { action: "fuel-service", mode: "add-fuel", length: "no-session", ticks: 2 },
      { action: "fuel-service", mode: "add-fuel", length: "3-6h", ticks: 5 },
    ]);
    expect(recorder.aggregate.callouts).toEqual([
      { callout: "spotter.clear", length: "no-session", count: 1 },
      { callout: "spotter.clear", length: "3-6h", count: 1 },
    ]);
  });

  it("a press on a context it never saw is not counted", () => {
    const recorder = createRecorder(createFakeClock());

    recorder.press("nobody", "key");

    expect(recorder.aggregate.presses).toEqual([]);
  });

  it("keeps a callout id only when it is in the catalog's list, otherwise `other`", () => {
    const recorder = createRecorder(createFakeClock());

    recorder.callout("pit-crew.flag-blue");
    recorder.callout("made-up.callout");
    recorder.callout("Not A Slug");

    expect(recorder.aggregate.callouts).toEqual([
      { callout: "pit-crew.flag-blue", length: "no-session", count: 1 },
      { callout: "other", length: "no-session", count: 2 },
    ]);
  });

  it("counts no callout of an incident or a pit stop, not even as `other`, in the catalog's list or not (#1883)", () => {
    const withheld = [...WITHHELD_CALLOUTS];
    const known = createRecorder(createFakeClock(), { calloutIds: [...withheld, "spotter.clear"] });
    const unknown = createRecorder(createFakeClock());

    for (const recorder of [known, unknown]) {
      for (const id of withheld) recorder.callout(id);

      expect(recorder.aggregate.callouts).toEqual([]);
    }

    // Control: the same recorder counts any other callout.
    known.callout("spotter.clear");
    expect(known.aggregate.callouts).toEqual([{ callout: "spotter.clear", length: "no-session", count: 1 }]);
  });

  it("counts an error that names a sim event or a step once a day, however often it threw (#1883)", () => {
    const clock = createFakeClock();
    const recorder = createRecorder(clock);
    const fail = (): void => {
      for (let i = 0; i < 3; i += 1) {
        recorder.boundaryReport("event-bus", "pitStop.completed");
        recorder.boundaryReport("translator-step", "diffIncidents");
        // Named by its boundary alone, since its sub key is off-grammar: once too.
        recorder.boundaryReport("translator-step", "bad sub key!");
        // Control: one with nothing to name counts every time.
        recorder.boundaryReport("sdk-controller");
      }
    };
    const errors = [
      { kind: "event-bus:pitStop.completed", count: 1 },
      { kind: "translator-step:diffIncidents", count: 1 },
      { kind: "translator-step", count: 1 },
      { kind: "sdk-controller", count: 3 },
    ];

    fail();
    expect(recorder.aggregate.errors).toEqual(errors);

    clock.advance(24 * 60 * 60 * 1000);
    fail();
    expect(recorder.aggregate.errors).toEqual(errors);
  });

  it("names a boundary report `name` or `name:subKey`, and anything off-grammar safely", () => {
    const recorder = createRecorder(createFakeClock());

    recorder.boundaryReport("sdk-controller");
    recorder.boundaryReport("event-bus", "lap.completed");
    recorder.boundaryReport("translator-step", "bad sub key!");
    recorder.boundaryReport("Bad Name");

    expect(recorder.aggregate.errors).toEqual([
      { kind: "sdk-controller", count: 1 },
      { kind: "event-bus:lap.completed", count: 1 },
      { kind: "translator-step", count: 1 },
      { kind: "other", count: 1 },
    ]);
  });

  it("counts a known warning as `warning:<id>` and any other as `warning:other`", () => {
    const recorder = createRecorder(createFakeClock());

    recorder.warningRaised("settings-window-open");
    recorder.warningRaised("someone-elses-banner");

    expect(recorder.aggregate.errors).toEqual([
      { kind: "warning:settings-window-open", count: 1 },
      { kind: "warning:other", count: 1 },
    ]);
  });

  it("records the day's layout as distinct contexts per action, mode and surface", () => {
    const recorder = createRecorder(createFakeClock());

    recorder.contextAppeared(appearance({ context: "a" }));
    recorder.contextAppeared(appearance({ context: "a" }));
    recorder.contextAppeared(appearance({ context: "b" }));
    recorder.contextAppeared(appearance({ context: "c", surface: "dial", mode: "volume" }));

    expect(recorder.aggregate.layout).toEqual([
      { action: "fuel-service", mode: "add-fuel", surface: "key", contexts: ["a", "b"] },
      { action: "fuel-service", mode: "volume", surface: "dial", contexts: ["c"] },
    ]);
  });

  it("records devices by model slug and decks by distinct device id", () => {
    const recorder = createRecorder(createFakeClock());

    recorder.contextAppeared(appearance({ context: "a", deviceId: "deck-a" }));
    recorder.contextAppeared(appearance({ context: "b", deviceId: "deck-a" }));
    recorder.contextAppeared(appearance({ context: "c", deviceId: "deck-b" }));
    recorder.contextAppeared(appearance({ context: "d", deviceId: "deck-c", deviceType: 0 }));
    recorder.contextAppeared(appearance({ context: "e", deviceId: undefined, deviceType: undefined }));

    expect(recorder.aggregate.devices).toEqual([
      { model: "elgato:stream-deck-plus", decks: ["deck-a", "deck-b"] },
      { model: "elgato:stream-deck", decks: ["deck-c"] },
      { model: "elgato:unknown", decks: [""] },
    ]);
  });

  it("keeps each context's reportable settings as last seen", () => {
    const recorder = createRecorder(createFakeClock());

    recorder.contextAppeared(appearance({ settings: { mode: "add-fuel" } }));
    recorder.contextAppeared(appearance({ settings: { mode: "clear-fuel" } }));

    expect(recorder.aggregate.contextSettings).toEqual([
      { context: "ctx-1", action: "fuel-service", values: { mode: "clear-fuel" } },
    ]);
  });

  it("adds plugin and sim minutes, capped at a day", () => {
    const recorder = createRecorder(createFakeClock());

    recorder.addMinute(true);
    recorder.addMinute(false);
    expect(recorder.aggregate.minutes).toEqual({ plugin: 2, sim: 1 });

    recorder.loadAggregate({ ...recorder.aggregate, minutes: { plugin: 1440, sim: 1440 } });
    recorder.addMinute(true);
    expect(recorder.aggregate.minutes).toEqual({ plugin: 1440, sim: 1440 });
  });

  it("tallies a reported session into today's two tallies and the trait tallies", () => {
    const recorder = createRecorder(createFakeClock());

    recorder.sessionReported(report());
    recorder.sessionReported(report({ kind: "practice", scheduled: "unlimited" }));
    recorder.sessionReported(report({ scheduled: 40 }));

    expect(recorder.aggregate.sessions).toEqual({
      byKind: [
        { kind: "race", count: 2 },
        { kind: "practice", count: 1 },
      ],
      byScheduled: [
        { scheduled: "20-45m", count: 2 },
        { scheduled: "unlimited", count: 1 },
      ],
    });
    expect(recorder.traits.days).toHaveLength(1);
    expect(recorder.traits.days[0].sessions).toBe(3);
  });

  it("off: every member returns at its first line and records nothing", () => {
    const recorder = createRecorder(createFakeClock());

    recorder.enabled = false;
    recorder.contextAppeared(appearance());
    recorder.press("ctx-1", "key");
    recorder.callout("spotter.clear");
    recorder.boundaryReport("sdk-controller");
    recorder.warningRaised("settings-window-open");
    recorder.addMinute(true);
    recorder.sessionReported(report());

    expect(recorder.aggregate).toEqual(createDayAggregate("2026-11-30"));
    expect(recorder.isDirty()).toBe(false);
  });

  it("off: tracks the deck undescribed; recording it describes each context once", () => {
    const recorder = createRecorder(createFakeClock());
    const describe = vi.fn(() => appearance({ context: "k", mode: "clear-fuel" }));

    recorder.enabled = false;
    recorder.contextSeen("k", describe);
    recorder.contextSeen("gone", () => appearance({ context: "gone" }));
    recorder.contextDisappeared("gone");
    recorder.discardDay();

    expect(describe).not.toHaveBeenCalled();
    expect(recorder.knowsContext("k")).toBe(true);
    expect(recorder.knowsContext("gone")).toBe(false);
    expect(recorder.aggregate.layout).toEqual([]);

    recorder.enabled = true;
    recorder.recordLiveContexts();
    recorder.recordLiveContexts();
    recorder.press("k", "key");

    expect(describe).toHaveBeenCalledTimes(1);
    expect(recorder.aggregate.layout).toEqual([
      { action: "fuel-service", mode: "clear-fuel", surface: "key", contexts: ["k"] },
    ]);
    expect(recorder.aggregate.presses).toEqual([
      { action: "fuel-service", mode: "clear-fuel", surface: "key", length: "no-session", count: 1 },
    ]);
  });

  it("a deferred description that throws forgets the context and never reaches the caller", () => {
    const logged: string[] = [];
    const recorder = createRecorder(createFakeClock(), {
      logger: { ...silentLogger, debug: (message: string) => void logged.push(message) },
    });

    recorder.enabled = false;
    recorder.contextSeen("bad", () => {
      throw new Error("migration");
    });
    recorder.contextSeen("good", () => appearance({ context: "good" }));
    recorder.enabled = true;

    expect(() => recorder.recordLiveContexts()).not.toThrow();
    expect(recorder.knowsContext("bad")).toBe(false);
    expect(recorder.aggregate.layout.flatMap((l) => l.contexts)).toEqual(["good"]);
    expect(logged).toEqual([expect.stringContaining("migration")]);
  });

  it("on: contextSeen describes and records at once", () => {
    const recorder = createRecorder(createFakeClock());

    recorder.contextSeen("ctx-1", () => appearance());

    expect(recorder.aggregate.layout).toHaveLength(1);
  });

  it("marks itself dirty on a count and clean on request", () => {
    const recorder = createRecorder(createFakeClock());

    expect(recorder.isDirty()).toBe(false);
    recorder.callout("spotter.clear");
    expect(recorder.isDirty()).toBe(true);
    recorder.markClean();
    expect(recorder.isDirty()).toBe(false);
  });

  it("moves its revision on every change to the day or the traits, loads included, and never on markClean", () => {
    const clock = createFakeClock();
    const recorder = createRecorder(clock);
    let seen = recorder.revision;
    const moved = (): boolean => {
      const changed = recorder.revision !== seen;

      seen = recorder.revision;

      return changed;
    };

    recorder.callout("spotter.clear");
    expect(moved()).toBe(true);

    recorder.markClean();
    expect(moved()).toBe(false);

    recorder.noteSim("iracing");
    expect(moved()).toBe(true);
    // The same sim again changes nothing.
    recorder.noteSim("iracing");
    expect(moved()).toBe(false);

    recorder.sessionReported(report());
    expect(moved()).toBe(true);

    recorder.loadAggregate(createDayAggregate("2026-11-30"));
    expect(moved()).toBe(true);

    recorder.loadTraits(recorder.traits);
    expect(moved()).toBe(true);

    recorder.discardDay();
    expect(moved()).toBe(true);

    clock.advance(24 * 60 * 60 * 1000);
    recorder.rollIfDayChanged();
    expect(moved()).toBe(true);
  });

  it("its aggregate is always valid persisted state", () => {
    const recorder = createRecorder(createFakeClock());

    recorder.contextAppeared(appearance());
    recorder.press("ctx-1", "key");
    recorder.boundaryReport("sdk-controller");
    recorder.sessionReported(report());

    expect(DayAggregateSchema.safeParse(JSON.parse(JSON.stringify(recorder.aggregate))).success).toBe(true);
  });
});

describe("UsageRecorder — the UTC day", () => {
  it("ends the day on the first write after midnight UTC, handing the finished day over", () => {
    const clock = createFakeClock(Date.parse("2026-11-30T23:59:59Z"));
    const ended = vi.fn();
    const recorder = createRecorder(clock, { onDayEnded: ended });

    recorder.contextAppeared(appearance());
    recorder.press("ctx-1", "key");

    clock.advance(1_000);
    recorder.press("ctx-1", "key");

    expect(ended).toHaveBeenCalledTimes(1);
    expect(ended.mock.calls[0][0]).toMatchObject({ date: "2026-11-30", presses: [{ count: 1 }] });
    expect(recorder.aggregate.date).toBe("2026-12-01");
    expect(recorder.aggregate.presses).toEqual([
      { action: "fuel-service", mode: "add-fuel", surface: "key", length: "no-session", count: 1 },
    ]);
  });

  it("seeds the new day's layout, devices and settings with the contexts still on the deck", () => {
    const clock = createFakeClock(Date.parse("2026-11-30T23:00:00Z"));
    const recorder = createRecorder(clock);

    recorder.contextAppeared(appearance({ context: "stays" }));
    recorder.contextAppeared(appearance({ context: "leaves" }));
    recorder.contextDisappeared("leaves");

    clock.advance(2 * 60 * 60 * 1000);
    expect(recorder.rollIfDayChanged()).toBe(true);

    expect(recorder.aggregate.layout).toEqual([
      { action: "fuel-service", mode: "add-fuel", surface: "key", contexts: ["stays"] },
    ]);
    expect(recorder.aggregate.devices).toEqual([{ model: "elgato:stream-deck-plus", decks: ["deck-a"] }]);
    expect(recorder.aggregate.contextSettings.map((c) => c.context)).toEqual(["stays"]);
  });

  it("a loaded aggregate of an earlier day is handed over at the next roll check", () => {
    const ended = vi.fn();
    const recorder = createRecorder(createFakeClock(), { onDayEnded: ended });

    recorder.loadAggregate({ ...createDayAggregate("2026-11-28"), minutes: { plugin: 60, sim: 0 } });

    expect(recorder.rollIfDayChanged()).toBe(true);
    expect(ended.mock.calls[0][0]).toMatchObject({ date: "2026-11-28", minutes: { plugin: 60, sim: 0 } });
    expect(recorder.aggregate.date).toBe("2026-11-30");
    expect(recorder.rollIfDayChanged()).toBe(false);
  });

  it("a throwing onDayEnded is contained, and the new day still begins", () => {
    const clock = createFakeClock(Date.parse("2026-11-30T23:59:59Z"));
    const recorder = createRecorder(clock, {
      onDayEnded: () => {
        throw new Error("seal failed");
      },
    });

    clock.advance(1_000);
    expect(() => recorder.callout("spotter.clear")).not.toThrow();
    expect(recorder.aggregate.date).toBe("2026-12-01");
  });

  it("loading merges duplicate entries and does not adopt the caller's object", () => {
    const recorder = createRecorder(createFakeClock());
    const loaded = {
      ...createDayAggregate("2026-11-30"),
      errors: [
        { kind: "sdk-controller", count: 2 },
        { kind: "sdk-controller", count: 3 },
      ],
    };

    recorder.loadAggregate(loaded);
    recorder.boundaryReport("sdk-controller");

    expect(recorder.aggregate.errors).toEqual([{ kind: "sdk-controller", count: 6 }]);
    expect(loaded.errors[0].count).toBe(2);
  });

  it("starts on the clock's UTC day", () => {
    expect(createRecorder(createFakeClock(NOON_MONDAY)).aggregate.date).toBe("2026-11-30");
  });
});

describe("UsageRecorder.attach", () => {
  it("counts the sources' callouts, boundary reports and warnings, and unsubscribes all three", () => {
    const recorder = createRecorder(createFakeClock());
    const listeners: Record<string, ((...args: never[]) => void) | null> = {};
    const subscribe =
      (name: string) =>
      (listener: (...args: never[]) => void): (() => void) => {
        listeners[name] = listener;

        return () => {
          listeners[name] = null;
        };
      };

    const stop = recorder.attach({
      onCalloutStarted: subscribe("callout"),
      onBoundaryReport: subscribe("boundary"),
      onWarningRaised: subscribe("warning"),
    });

    (listeners.callout as (id: string) => void)("spotter.clear");
    (listeners.boundary as (name: string, subKey?: string) => void)("event-bus", "session.changed");
    (listeners.warning as (id: string) => void)("settings-window-open");

    expect(recorder.aggregate.callouts).toHaveLength(1);
    expect(recorder.aggregate.errors.map((e) => e.kind)).toEqual([
      "event-bus:session.changed",
      "warning:settings-window-open",
    ]);

    stop();
    expect(Object.values(listeners)).toEqual([null, null, null]);
  });

  it("a failing count never reaches the observer's dispatcher", () => {
    const recorder = createRecorder(createFakeClock());
    let callout: ((id: string) => void) | undefined;

    recorder.attach({
      onCalloutStarted: (listener) => {
        callout = listener;

        return () => {};
      },
      onBoundaryReport: () => () => {},
      onWarningRaised: () => () => {},
    });
    vi.spyOn(recorder, "callout").mockImplementation(() => {
      throw new Error("boom");
    });

    expect(() => callout!("spotter.clear")).not.toThrow();
  });
});
