/**
 * Fakes for the service's tests: a scheduler on the fake clock, a settings
 * port, the sources, sealed reports and a fetch that records what it is
 * sent. Not exported from the package index.
 */
import { GlobalSettingsSchema } from "@iracedeck/settings";
import {
  type InstallReportV1,
  type SessionReportV2,
  SessionReportV2Schema,
  type UsageEnvelopeV2,
} from "@iracedeck/usage-report";

import { createDayAggregate, type DayAggregate } from "./day-aggregate.js";
import type { UsageScheduler, UsageTimer } from "./scheduler.js";
import { sealDay } from "./seal.js";
import type { UsageSettingsPort } from "./settings-port.js";
import { createTraitTallies } from "./trait-tallies.js";
import type { UsageSources } from "./types.js";
import type { FakeClock } from "./usage-fakes.test-support.js";

export const ID_A = "3b241101-e2bb-4255-8caf-4136c566a962";
export const ID_B = "9c858901-8a57-4791-81fe-4c455b099bc9";
export const ID_C = "16fd2706-8baf-433b-82eb-8c7fada847da";

export interface FakeScheduler extends UsageScheduler {
  /** Move the clock by `ms`, running every timer that falls due on the way, in time order. */
  advance(ms: number): void;
  /** Timers still armed. */
  armed(): number;
  /** Every delay `setTimeout` was given, in order. */
  readonly timeouts: number[];
}

interface FakeTimer {
  at: number;
  readonly every: number | null;
  readonly run: () => void;
  cancelled: boolean;
}

export function createFakeScheduler(clock: FakeClock): FakeScheduler {
  const timers: FakeTimer[] = [];
  const timeouts: number[] = [];

  const add = (run: () => void, ms: number, every: number | null): UsageTimer => {
    const timer: FakeTimer = { at: clock.t + ms, every, run, cancelled: false };

    timers.push(timer);

    return {
      cancel: () => {
        timer.cancelled = true;
      },
    };
  };

  return {
    timeouts,
    setTimeout(run, ms) {
      timeouts.push(ms);

      return add(run, ms, null);
    },
    setInterval: (run, ms) => add(run, ms, ms),
    advance(ms) {
      const target = clock.t + ms;

      for (;;) {
        const due = timers.filter((timer) => !timer.cancelled && timer.at <= target).sort((a, b) => a.at - b.at)[0];

        if (due === undefined) break;

        clock.t = Math.max(clock.t, due.at);

        if (due.every === null) due.cancelled = true;
        else due.at += due.every;

        due.run();
      }

      clock.t = target;
    },
    armed: () => timers.filter((timer) => !timer.cancelled).length,
  };
}

export interface FakeSettings extends UsageSettingsPort {
  values: Record<string, unknown>;
  /** What `isReady()` answers once settled; true unless a test makes the settings file unreadable. */
  ready: boolean;
  /** Every update and remove, in order. */
  readonly writes: Array<{ update: Record<string, unknown> } | { remove: readonly string[] }>;
  /** Simulate the user (or the page) writing a setting: merged, then every listener told. */
  userWrites(partial: Record<string, unknown>): void;
}

export function createFakeSettings(initial: Record<string, unknown> = {}): FakeSettings {
  const listeners = new Set<(settings: Readonly<Record<string, unknown>>) => void>();
  const notify = (): void => {
    for (const listener of [...listeners]) listener({ ...settings.values });
  };
  const settings: FakeSettings = {
    values: { ...initial },
    ready: true,
    writes: [],
    read: () => ({ ...settings.values }),
    update(partial) {
      settings.writes.push({ update: { ...partial } });
      settings.values = { ...settings.values, ...partial };
      notify();
    },
    remove(keys) {
      settings.writes.push({ remove: [...keys] });
      settings.values = Object.fromEntries(Object.entries(settings.values).filter(([key]) => !keys.includes(key)));
      notify();
    },
    onChange(listener) {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
    whenSettled: () => Promise.resolve(),
    isReady: () => settings.ready,
    userWrites(partial) {
      settings.values = { ...settings.values, ...partial };
      notify();
    },
  };

  return settings;
}

export const BUILD = {
  pluginVersion: "3.11.0",
  channel: "stable",
  platform: "stream-deck",
  host: { name: "Stream Deck", version: "7.1.0" },
  windows: "10.0.26300",
  arch: "x64",
} as const;

export interface FakeSources extends UsageSources {
  callout(id: string): void;
  /** The ids `raisedWarnings()` answers: the banners standing when asked. */
  standing: string[];
  /** Raise a banner now: heard by every `onWarningRaised` listener. */
  raise(id: string): void;
  warningIds: readonly string[];
}

export function createFakeSources(): FakeSources {
  const callouts = new Set<(id: string) => void>();
  const warnings = new Set<(id: string) => void>();

  const sources: FakeSources = {
    build: { ...BUILD, host: { ...BUILD.host } },
    deviceHost: "elgato",
    nativeAddons: () => [{ addon: "iracing-native", kind: "native" }],
    bindingKeys: [],
    classifyVoice: () => "none",
    calloutIds: ["spotter.clear"],
    onCalloutStarted: (listener) => {
      callouts.add(listener);

      return () => {
        callouts.delete(listener);
      };
    },
    onBoundaryReport: () => () => {},
    warningIds: [],
    standing: [],
    raisedWarnings: () => sources.standing,
    onWarningRaised: (listener) => {
      warnings.add(listener);

      return () => {
        warnings.delete(listener);
      };
    },
    callout: (id) => callouts.forEach((listener) => listener(id)),
    raise: (id) => warnings.forEach((listener) => listener(id)),
  };

  return sources;
}

/** A sealed install report of `date` under `installId`, with `presses` distinct press entries (size grows with them). */
export function aSealedReport(date: string, installId: string, presses = 1): InstallReportV1 {
  const day: DayAggregate = {
    ...createDayAggregate(date),
    minutes: { plugin: 60, sim: 0 },
    presses: Array.from({ length: presses }, (_, i) => ({
      action: `action-${String(i).padStart(4, "0")}-with-a-longer-name`,
      mode: "some-mode",
      surface: "key" as const,
      length: "no-session" as const,
      count: i + 1,
    })),
  };
  const report = sealDay(day, {
    installId,
    build: { ...BUILD, host: { ...BUILD.host } },
    globalSettings: GlobalSettingsSchema.parse({}),
    bindingKeys: [],
    voicePack: "none",
    displayUnits: null,
    nativeAddons: [],
    traits: createTraitTallies(),
  });

  if (report === null) throw new Error("fixture report did not seal");

  return report;
}

/** A valid session report. */
export function aSessionReport(overrides: Partial<SessionReportV2> = {}): SessionReportV2 {
  return SessionReportV2Schema.parse({
    week: "2026-11-23",
    sim: "iracing",
    eventType: "official",
    kind: "race",
    team: false,
    scheduled: 30,
    scheduledLaps: null,
    driven: 25,
    track: { id: "341", name: "Adelaide Street Circuit", config: "" },
    car: { id: "67" },
    carClass: "GT3",
    raceEvents: null,
    ...overrides,
  });
}

export interface RecordedRequest {
  readonly url: string;
  readonly init: RequestInit;
  readonly body: unknown;
}

export interface FakeFetch {
  readonly fetch: typeof fetch;
  readonly requests: RecordedRequest[];
  /** What the next requests answer, in order; the last one repeats. */
  answers: Array<() => Response | Promise<Response>>;
  /** The envelopes of the report requests. */
  reports(): UsageEnvelopeV2[];
  /** The install ids of the erase requests. */
  erases(): string[][];
}

export const json =
  (body: unknown, status = 200) =>
  (): Response =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

export const accepted = json({ accepted: true });

export function createFakeFetch(answers: Array<() => Response | Promise<Response>> = [accepted]): FakeFetch {
  const fake: FakeFetch = {
    requests: [],
    answers,
    fetch: (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);

      fake.requests.push({ url, init: init ?? {}, body: JSON.parse(String(init?.body ?? "null")) });

      const answer = fake.answers.length > 1 ? fake.answers.shift()! : fake.answers[0];

      return answer();
    }) as typeof fetch,
    reports: () =>
      fake.requests.filter((r) => r.url.endsWith("/api/usage/report")).map((r) => r.body as UsageEnvelopeV2),
    erases: () =>
      fake.requests
        .filter((r) => r.url.endsWith("/api/usage/erase"))
        .map((r) => (r.body as { installIds: string[] }).installIds),
  };

  return fake;
}
