import {
  USAGE_DATA_ASKED_VERSION_KEY,
  USAGE_DATA_CONSENT_SCOPE_KEY,
  USAGE_DATA_ENABLED_KEY,
  USAGE_DATA_OPT_OUT_PENDING_KEY,
} from "@iracedeck/app-constants";
import type { IDeckActionContext, IDeckActionHandler, IDeckEvent } from "@iracedeck/deck-core";
import type { ILogger } from "@iracedeck/logger";
import { createFileSettingsStore, createMemorySettingsStore, type SettingsStore } from "@iracedeck/settings";
import {
  type InstallReportV1,
  InstallReportV1Schema,
  MAX_ERASE_INSTALL_IDS,
  UsageEnvelopeV2Schema,
  UsageEraseRequestSchema,
} from "@iracedeck/usage-report";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import type { UsageDataAddition } from "./additions.js";
import { createDayAggregate } from "./day-aggregate.js";
import { USAGE_DEV_SEND_NOW_ENV } from "./dev-send-now.js";
import { packEnvelope } from "./queue.js";
import { sealDay } from "./seal.js";
import { USAGE_ENDPOINT_ENV } from "./sender.js";
import { DAY_MS } from "./time.js";
import type { KeyedUsageActionDescriptor } from "./types.js";
import {
  createUsageData,
  FIRST_SEND_DELAY_MS,
  FIRST_SEND_JITTER_MS,
  MINUTE_MS,
  PERSIST_INTERVAL_MS,
  SEND_CHECK_INTERVAL_MS,
  USAGE_DATA_SCOPE,
  type UsageData,
} from "./usage-data-service.js";
import {
  aDescriptor,
  createFakeClock,
  createFakeSim,
  type FakeClock,
  type FakeUsageSim,
  NOON_MONDAY,
} from "./usage-fakes.test-support.js";
import { createUsageState, serializeUsageFile, type UsageFile, type UsageState } from "./usage-file.js";
import {
  accepted,
  aSealedReport,
  aSessionReport,
  createFakeFetch,
  createFakeScheduler,
  createFakeSettings,
  createFakeSources,
  type FakeFetch,
  type FakeScheduler,
  type FakeSettings,
  type FakeSources,
  ID_A,
  ID_B,
  ID_C,
  json,
} from "./usage-service-fakes.test-support.js";
import { withUsageCounting } from "./with-usage-counting.js";

// Pass-through spies, so the preview's cache can be held to how often it seals and packs.
vi.mock("./seal.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./seal.js")>();

  return { ...actual, sealDay: vi.fn(actual.sealDay) };
});
vi.mock("./queue.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./queue.js")>();

  return { ...actual, packEnvelope: vi.fn(actual.packEnvelope) };
});

const sealSpy = vi.mocked(sealDay);
const packSpy = vi.mocked(packEnvelope);

const VERSION = "3.11.0";
const TODAY = "2026-11-30";
const YESTERDAY = "2026-11-29";
const ON = { [USAGE_DATA_ENABLED_KEY]: true, [USAGE_DATA_CONSENT_SCOPE_KEY]: USAGE_DATA_SCOPE };
const OFF = { [USAGE_DATA_ENABLED_KEY]: false };

interface Harness {
  readonly usage: UsageData;
  /** The timers' clock; the service's wall clock is this plus {@link skew}. */
  readonly clock: FakeClock;
  /**
   * How far the wall clock the service reads is off the timers' clock: a
   * clock set wrong, then corrected. Real timers run on elapsed time, so a
   * wall-clock jump moves no timer. 0 unless a test sets it.
   */
  skew: number;
  readonly scheduler: FakeScheduler;
  readonly sim: FakeUsageSim;
  readonly settings: FakeSettings;
  readonly store: SettingsStore & { readonly saved: Array<Record<string, unknown>> };
  readonly fetch: FakeFetch;
  readonly sources: FakeSources;
  readonly lines: string[];
  /** The last state written. */
  file(): UsageFile;
  start(): Promise<void>;
  /** Advance to and past the first send check, and wait for its requests. */
  firstCheck(): Promise<void>;
  /** Advance the clock, then wait for every request started on the way. */
  advance(ms: number): Promise<void>;
}

interface HarnessOptions {
  readonly settings?: Record<string, unknown>;
  readonly file?: Partial<UsageState> | Record<string, unknown>;
  readonly rawFile?: Record<string, unknown>;
  readonly version?: string;
  readonly env?: Record<string, string>;
  readonly answers?: FakeFetch["answers"];
  readonly random?: number;
  readonly store?: SettingsStore & { readonly saved: Array<Record<string, unknown>> };
  readonly start?: number;
  readonly loadAttempts?: number;
  readonly additions?: readonly UsageDataAddition[];
  /** The settings store's readiness once settled; false is its unreadable-file give-up. */
  readonly settingsReady?: boolean;
}

function stateFile(state: Partial<UsageState>): Record<string, unknown> {
  return serializeUsageFile({ ...createUsageState(), ...state }) as unknown as Record<string, unknown>;
}

function harness(options: HarnessOptions = {}): Harness {
  const clock = createFakeClock(options.start ?? NOON_MONDAY);
  const scheduler = createFakeScheduler(clock);
  const sim = createFakeSim();
  const settings = createFakeSettings(options.settings ?? {});

  settings.ready = options.settingsReady ?? true;
  const initial =
    options.rawFile ?? (options.file === undefined ? undefined : stateFile(options.file as Partial<UsageState>));
  const store = options.store ?? createMemorySettingsStore(initial);
  const fetch = createFakeFetch(options.answers);
  const sources = createFakeSources();
  const lines: string[] = [];
  const logger: ILogger = {
    trace: () => {},
    debug: (message) => lines.push(`debug ${message}`),
    info: (message) => lines.push(`info ${message}`),
    warn: (message) => lines.push(`warn ${message}`),
    error: (message) => lines.push(`error ${message}`),
    withLevel: () => logger,
    createScope: () => logger,
  };
  const wall = { skew: 0 };
  const usage = createUsageData({
    sources,
    sim,
    path: "<memory>",
    version: options.version ?? VERSION,
    env: options.env ?? {},
    logger,
    clock: { now: () => clock.t + wall.skew },
    // Elapsed time runs with the timers, never with the wall clock's skew.
    elapsed: { now: () => clock.t },
    scheduler,
    fetch: fetch.fetch,
    random: () => options.random ?? 0,
    settings,
    store,
    // None unless a test names some, so the shipped list never decides a test about something else.
    additions: options.additions ?? [],
    ...(options.loadAttempts === undefined ? {} : { loadAttempts: options.loadAttempts }),
  });
  const h: Harness = {
    usage,
    clock,
    get skew() {
      return wall.skew;
    },
    set skew(ms: number) {
      wall.skew = ms;
    },
    scheduler,
    sim,
    settings,
    store,
    fetch,
    sources,
    lines,
    file: () => {
      const last = store.saved.at(-1);

      if (last === undefined) throw new Error("nothing saved");

      return last as unknown as UsageFile;
    },
    start: () => usage.service.start(),
    firstCheck: async () => {
      await h.advance(FIRST_SEND_DELAY_MS + FIRST_SEND_JITTER_MS);
    },
    advance: async (ms) => {
      scheduler.advance(ms);
      await usage.service._whenIdle();
    },
  };

  return h;
}

/** Hours to the next UTC midnight from noon, plus a minute. */
const PAST_MIDNIGHT = 12 * 60 * 60 * 1000 + MINUTE_MS;

/** Open a live race session on track (the sim must be connected). */
function openSession(h: Harness): void {
  h.sim.descriptor = aDescriptor();
  h.sim.onTrack = true;
  h.sim.tick();
}

/** Drive an open session for `ms`, sampling every second. */
function drive(h: Harness, ms: number): void {
  for (let elapsed = 0; elapsed < ms; elapsed += 1000) {
    h.scheduler.advance(1000);
    h.sim.tick();
  }
}

afterEach(() => {
  // Nothing global; each harness is its own.
});

describe("construction", () => {
  it("does nothing until start: no load, no subscription, no timer", () => {
    let loads = 0;
    const store = { ...createMemorySettingsStore(), load: async () => (loads++, undefined) };
    const h = harness({ settings: ON, store });

    expect(loads).toBe(0);
    expect(h.scheduler.armed()).toBe(0);
    expect(h.sim.listenerCount()).toBe(0);
    expect(h.usage.recorder.enabled).toBe(false);
  });

  it("start is idempotent", async () => {
    let loads = 0;
    const store = { ...createMemorySettingsStore(), load: async () => (loads++, undefined) };
    const h = harness({ settings: ON, store });

    await Promise.all([h.start(), h.start()]);

    expect(loads).toBe(1);
  });
});

describe("banners raised before the service listened", () => {
  const warningCount = (h: ReturnType<typeof harness>): number =>
    h.usage.recorder.aggregate.errors
      .filter((entry) => entry.kind.startsWith("warning:"))
      .reduce((sum, entry) => sum + entry.count, 0);

  it("counts each banner standing at the start once, and each later raise as it comes", async () => {
    const h = harness({ settings: ON, file: { installId: ID_A } });
    h.sources.standing.push("a", "b", "a");

    await h.start();

    expect(warningCount(h)).toBe(2);

    h.sources.raise("c");

    expect(warningCount(h)).toBe(3);
  });

  it("hears a banner raised before the start only through the standing list, so it is never counted twice", async () => {
    const h = harness({ settings: ON, file: { installId: ID_A } });

    h.sources.raise("a");
    h.sources.standing.push("a");
    await h.start();

    expect(warningCount(h)).toBe(1);
  });

  it("counts none while sharing is off, nor those that stood before a later opt-in", async () => {
    const h = harness({ settings: OFF });
    h.sources.standing.push("a");

    await h.start();
    h.settings.userWrites({ [USAGE_DATA_ENABLED_KEY]: true });

    expect(warningCount(h)).toBe(0);
    // Control: it counts now.
    h.sources.raise("b");
    expect(warningCount(h)).toBe(1);
  });

  it("starts all the same when the standing banners cannot be read", async () => {
    const h = harness({ settings: ON, file: { installId: ID_A } });
    h.sources.raisedWarnings = () => {
      throw new Error("no settings");
    };

    await h.start();

    expect(h.usage.recorder.enabled).toBe(true);
    expect(warningCount(h)).toBe(0);
  });
});

describe("consent and the install id (§5.1, §6.1)", () => {
  it("never mints an id before the first opt-in", async () => {
    const h = harness({ settings: OFF });

    await h.start();

    expect(h.file().installId).toBeNull();
    expect(h.usage.recorder.enabled).toBe(false);
  });

  it("opting in mints an id, stores the scope, stamps the marker and starts counting", async () => {
    const h = harness({ settings: OFF });

    await h.start();
    h.settings.userWrites({ [USAGE_DATA_ENABLED_KEY]: true });

    expect(h.file().installId).toMatch(/^[0-9a-f-]{36}$/);
    expect(h.settings.values[USAGE_DATA_CONSENT_SCOPE_KEY]).toBe(USAGE_DATA_SCOPE);
    expect(h.settings.values[USAGE_DATA_ASKED_VERSION_KEY]).toBe(VERSION);
    expect(h.usage.recorder.enabled).toBe(true);
  });

  it("opting in under an older build records that build's scope, so a newer build asks again", async () => {
    const h = harness({ settings: { ...OFF, [USAGE_DATA_CONSENT_SCOPE_KEY]: USAGE_DATA_SCOPE + 1 } });

    await h.start();
    h.settings.userWrites({ [USAGE_DATA_ENABLED_KEY]: true });

    expect(h.settings.values[USAGE_DATA_CONSENT_SCOPE_KEY]).toBe(USAGE_DATA_SCOPE);
  });

  it("a downgrade without a new opt-in keeps the higher stored scope", async () => {
    const h = harness({
      settings: { ...ON, [USAGE_DATA_CONSENT_SCOPE_KEY]: USAGE_DATA_SCOPE + 1 },
      file: { installId: ID_A },
    });

    await h.start();

    expect(h.settings.values[USAGE_DATA_CONSENT_SCOPE_KEY]).toBe(USAGE_DATA_SCOPE + 1);
    expect(h.file().installId).toBe(ID_A);
  });

  it("an opted-in start without an id mints one", async () => {
    const h = harness({ settings: ON });

    await h.start();

    expect(h.file().installId).toMatch(/^[0-9a-f-]{36}$/);
    expect(h.usage.recorder.enabled).toBe(true);
  });

  it.each([
    ["lower", USAGE_DATA_SCOPE - 1],
    ["not a number", String(USAGE_DATA_SCOPE)],
  ])("a stored scope %s while on turns the toggle off and clears the asked marker", async (_name, scope) => {
    const h = harness({
      settings: {
        [USAGE_DATA_ENABLED_KEY]: true,
        [USAGE_DATA_ASKED_VERSION_KEY]: "3.10.0",
        [USAGE_DATA_CONSENT_SCOPE_KEY]: scope,
      },
      file: { installId: ID_A, queue: { installReports: [aSealedReport(YESTERDAY, ID_A)], sessionReports: [] } },
    });

    await h.start();

    expect(h.settings.values[USAGE_DATA_ENABLED_KEY]).toBe(false);
    expect(USAGE_DATA_ASKED_VERSION_KEY in h.settings.values).toBe(false);
    // The marker the bump cleared is not stamped again by the toggle's own listener.
    expect(h.settings.writes.some((w) => "update" in w && USAGE_DATA_ASKED_VERSION_KEY in w.update)).toBe(false);
    // Consent not given: the opt-out applies.
    expect(h.file().installId).toBeNull();
    expect(h.file().retiredIds.map((r) => r.id)).toEqual([ID_A]);
    expect(h.file().queue.installReports).toEqual([]);
    expect(h.usage.recorder.enabled).toBe(false);
  });

  it("a stored scope at this build's keeps the toggle (positive control of the bump)", async () => {
    const h = harness({ settings: { ...ON, [USAGE_DATA_ASKED_VERSION_KEY]: "3.10.0" }, file: { installId: ID_A } });

    await h.start();

    expect(h.settings.values[USAGE_DATA_ENABLED_KEY]).toBe(true);
    expect(h.settings.values[USAGE_DATA_ASKED_VERSION_KEY]).toBe("3.10.0");
    expect(h.file().installId).toBe(ID_A);
  });

  it("on with no scope stored at all is a yes given now: the scope and marker are stamped and collection starts", async () => {
    const h = harness({ settings: { [USAGE_DATA_ENABLED_KEY]: true }, file: { installId: ID_A } });

    await h.start();

    expect(h.settings.values[USAGE_DATA_ENABLED_KEY]).toBe(true);
    expect(h.settings.values[USAGE_DATA_CONSENT_SCOPE_KEY]).toBe(USAGE_DATA_SCOPE);
    expect(h.settings.values[USAGE_DATA_ASKED_VERSION_KEY]).toBe(VERSION);
    expect(h.file().installId).toBe(ID_A);
    expect(h.file().retiredIds).toEqual([]);
    expect(h.usage.recorder.enabled).toBe(true);
  });

  it("an older asked marker is moved to this version when a missing scope is stamped: the yes is given now", async () => {
    const h = harness({ settings: { [USAGE_DATA_ENABLED_KEY]: true, [USAGE_DATA_ASKED_VERSION_KEY]: "3.10.0" } });

    await h.start();

    expect(h.settings.values[USAGE_DATA_CONSENT_SCOPE_KEY]).toBe(USAGE_DATA_SCOPE);
    expect(h.settings.values[USAGE_DATA_ASKED_VERSION_KEY]).toBe(VERSION);
  });

  it("a yes given while the start is still loading is kept, never read as consent under an older scope", async () => {
    let finishLoad: (value: Record<string, unknown> | undefined) => void = () => {};
    const store = {
      ...createMemorySettingsStore(),
      load: () =>
        new Promise<Record<string, unknown> | undefined>((resolve) => {
          finishLoad = resolve;
        }),
    };
    const h = harness({ settings: OFF, store });
    const started = h.start();

    // The page's toggle lands before the service has subscribed its listener.
    h.settings.userWrites({ [USAGE_DATA_ENABLED_KEY]: true });
    finishLoad(undefined);
    await started;

    expect(h.settings.values[USAGE_DATA_ENABLED_KEY]).toBe(true);
    expect(h.settings.values[USAGE_DATA_CONSENT_SCOPE_KEY]).toBe(USAGE_DATA_SCOPE);
    expect(h.file().installId).toMatch(/^[0-9a-f-]{36}$/);
    expect(h.usage.recorder.enabled).toBe(true);
  });

  describe("the toggle switched while the usage file loads", () => {
    /** A collecting install's file, its load held until `finish`. */
    function heldLoad() {
      let finish: () => void = () => {};
      const file = stateFile({
        installId: ID_A,
        today: { ...createDayAggregate(TODAY), minutes: { plugin: 30, sim: 0 } },
        queue: { installReports: [aSealedReport(YESTERDAY, ID_A)], sessionReports: [] },
      });
      const store = {
        ...createMemorySettingsStore(),
        load: () =>
          new Promise<Record<string, unknown> | undefined>((resolve) => {
            finish = () => resolve(structuredClone(file));
          }),
      };

      return { store, finish: () => finish() };
    }

    async function settle(): Promise<void> {
      for (let i = 0; i < 5; i++) await new Promise((wake) => setImmediate(wake));
    }

    it("off and on again applies the opt-out before the opt-in: the old id is retired and its data dropped", async () => {
      const load = heldLoad();
      const h = harness({ settings: ON, store: load.store });
      const started = h.start();

      await settle();
      h.settings.userWrites({ [USAGE_DATA_ENABLED_KEY]: false });
      h.settings.userWrites({ [USAGE_DATA_ENABLED_KEY]: true });
      load.finish();
      await started;

      const file = h.file();

      expect(file.installId).toMatch(/^[0-9a-f-]{36}$/);
      expect(file.installId).not.toBe(ID_A);
      expect(file.retiredIds.map((entry) => entry.id)).toEqual([ID_A]);
      expect(file.queue.installReports).toEqual([]);
      expect(file.today?.minutes.plugin ?? 0).toBe(0);
      expect(h.usage.recorder.enabled).toBe(true);
      expect(h.lines.some((line) => line.includes("switched off before the usage file was read"))).toBe(true);
    });

    it("positive control: with no change during the load, the id and the data are kept", async () => {
      const load = heldLoad();
      const h = harness({ settings: ON, store: load.store });
      const started = h.start();

      await settle();
      load.finish();
      await started;

      expect(h.file().installId).toBe(ID_A);
      expect(h.file().retiredIds).toEqual([]);
      expect(h.file().queue.installReports).toHaveLength(1);
      expect(h.file().today?.minutes.plugin).toBe(30);
    });

    it("off and on again with the global settings not ready changes nothing, as before", async () => {
      const load = heldLoad();
      const h = harness({ settings: ON, store: load.store, settingsReady: false });
      const started = h.start();

      await settle();
      h.settings.userWrites({ [USAGE_DATA_ENABLED_KEY]: false });
      h.settings.userWrites({ [USAGE_DATA_ENABLED_KEY]: true });
      load.finish();
      await started;

      expect(h.store.saved).toEqual([]);
      expect(h.settings.writes).toEqual([]);
      expect((await h.usage.service.preview()).status.state).toBe("off");
    });
  });

  it.each([
    [
      "unreadable",
      {
        store: { ...createMemorySettingsStore(), load: () => Promise.reject(new Error("EBUSY")) },
        loadAttempts: 1,
      } as HarnessOptions,
    ],
    ["a newer build's", { rawFile: { version: 2, installId: ID_A } } as HarnessOptions],
  ])(
    "opting in while the usage file is %s stamps the scope, so the next start keeps the yes",
    async (_name, options) => {
      const h = harness({ ...options, settings: OFF });

      await h.start();
      h.settings.userWrites({ [USAGE_DATA_ENABLED_KEY]: true });

      expect(h.settings.values[USAGE_DATA_CONSENT_SCOPE_KEY]).toBe(USAGE_DATA_SCOPE);
      expect(h.settings.values[USAGE_DATA_ASKED_VERSION_KEY]).toBe(VERSION);

      // The next run, with the file readable again: the yes stands.
      const next = harness({ settings: h.settings.values, file: {} });

      await next.start();

      expect(next.settings.values[USAGE_DATA_ENABLED_KEY]).toBe(true);
      expect(next.settings.values[USAGE_DATA_ASKED_VERSION_KEY]).toBe(VERSION);
      expect(next.file().installId).toMatch(/^[0-9a-f-]{36}$/);
      expect(next.usage.recorder.enabled).toBe(true);
    },
  );

  it.each([
    [
      "unreadable",
      {
        store: { ...createMemorySettingsStore(), load: () => Promise.reject(new Error("EBUSY")) },
        loadAttempts: 1,
      } as HarnessOptions,
    ],
    ["a newer build's", { rawFile: { version: 2, installId: ID_A } } as HarnessOptions],
  ])(
    "an off and on again while the usage file is %s is applied as an opt-out once it can be read",
    async (_name, options) => {
      const h = harness({ ...options, settings: ON });

      await h.start();
      h.settings.userWrites({ [USAGE_DATA_ENABLED_KEY]: false });
      h.settings.userWrites({ [USAGE_DATA_ENABLED_KEY]: true });

      const next = harness({
        settings: h.settings.values,
        file: { installId: ID_A, queue: { installReports: [aSealedReport(YESTERDAY, ID_A)], sessionReports: [] } },
      });

      await next.start();

      expect(next.file().queue.installReports).toEqual([]);
      expect(next.file().retiredIds.map((entry) => entry.id)).toEqual([ID_A]);
      expect(next.file().installId).not.toBeNull();
      expect(next.file().installId).not.toBe(ID_A);
      expect(next.settings.values[USAGE_DATA_ENABLED_KEY]).toBe(true);
      expect(USAGE_DATA_OPT_OUT_PENDING_KEY in next.settings.values).toBe(false);

      // Applied once: the run after that keeps the new id.
      const third = harness({ settings: next.settings.values, file: next.file() });

      await third.start();
      expect(third.file().installId).toBe(next.file().installId);
    },
  );

  it("an unreadable usage file with no toggle change keeps the old state", async () => {
    const store = { ...createMemorySettingsStore(), load: () => Promise.reject(new Error("EBUSY")) };
    const h = harness({ settings: ON, store, loadAttempts: 1 });

    await h.start();

    const next = harness({ settings: h.settings.values, file: { installId: ID_A } });

    await next.start();

    expect(next.file().installId).toBe(ID_A);
  });

  it("an off whose usage file cannot be written is remembered until it can, so an on again never keeps the old id", async () => {
    const control = { failing: true };
    const base = createMemorySettingsStore(stateFile({ installId: ID_A }));
    const h = harness({ settings: ON, store: { ...base, flushSync: () => !control.failing } });

    await h.start();
    h.settings.userWrites({ [USAGE_DATA_ENABLED_KEY]: false });
    h.settings.userWrites({ [USAGE_DATA_ENABLED_KEY]: true });
    expect(h.settings.values[USAGE_DATA_OPT_OUT_PENDING_KEY]).toBe(true);

    // A kill here: the next start reads the file as it was, and the marker.
    const next = harness({
      settings: { ...h.settings.values },
      file: { installId: ID_A, queue: { installReports: [aSealedReport(YESTERDAY, ID_A)], sessionReports: [] } },
    });

    await next.start();
    expect(next.file().installId).not.toBe(ID_A);
    expect(next.file().queue.installReports).toEqual([]);
    expect(next.file().retiredIds.map((entry) => entry.id)).toEqual([ID_A]);

    // Or the file can be written again: the marker goes, and the new id is kept.
    h.scheduler.advance(MINUTE_MS);
    expect(h.settings.values[USAGE_DATA_OPT_OUT_PENDING_KEY]).toBe(true);
    control.failing = false;
    h.scheduler.advance(MINUTE_MS);
    expect(USAGE_DATA_OPT_OUT_PENDING_KEY in h.settings.values).toBe(false);
  });

  it("an off whose usage file is written leaves no marker", async () => {
    const h = harness({ settings: ON, file: { installId: ID_A } });

    await h.start();
    h.settings.userWrites({ [USAGE_DATA_ENABLED_KEY]: false });

    expect(h.settings.writes.some((w) => "update" in w && USAGE_DATA_OPT_OUT_PENDING_KEY in w.update)).toBe(false);
  });

  it("the pending opt-out stays until the state with it applied is on disk", async () => {
    const store = { ...createMemorySettingsStore(stateFile({ installId: ID_A })), flushSync: () => false };
    const h = harness({ settings: { ...ON, [USAGE_DATA_OPT_OUT_PENDING_KEY]: true }, store });

    await h.start();

    expect(h.settings.values[USAGE_DATA_OPT_OUT_PENDING_KEY]).toBe(true);
    expect(h.file().retiredIds.map((entry) => entry.id)).toEqual([ID_A]);
  });

  describe("the asked marker", () => {
    it("is stamped when the toggle changes, either way", async () => {
      const h = harness({ settings: OFF });

      await h.start();
      h.settings.userWrites({ [USAGE_DATA_ENABLED_KEY]: true });
      expect(h.settings.values[USAGE_DATA_ASKED_VERSION_KEY]).toBe(VERSION);

      h.settings.remove([USAGE_DATA_ASKED_VERSION_KEY]);
      h.settings.userWrites({ [USAGE_DATA_ENABLED_KEY]: false });
      expect(h.settings.values[USAGE_DATA_ASKED_VERSION_KEY]).toBe(VERSION);
    });

    it("is not stamped by a settings change that leaves the toggle alone", async () => {
      const h = harness({ settings: OFF });

      await h.start();
      h.settings.userWrites({ somethingElse: 1 });

      expect(USAGE_DATA_ASKED_VERSION_KEY in h.settings.values).toBe(false);
    });

    it("is stamped by askShown and by markAskedAfterFirstRun, once", async () => {
      const h = harness({ settings: OFF });

      h.usage.service.askShown();
      expect(h.settings.values[USAGE_DATA_ASKED_VERSION_KEY]).toBe(VERSION);

      h.settings.remove([USAGE_DATA_ASKED_VERSION_KEY]);
      h.usage.service.markAskedAfterFirstRun();
      expect(h.settings.values[USAGE_DATA_ASKED_VERSION_KEY]).toBe(VERSION);

      const writes = h.settings.writes.length;

      h.usage.service.askShown();
      expect(h.settings.writes.length).toBe(writes);
    });

    it("keeps the version of a yes when an ask is shown in a later version", () => {
      const h = harness({ settings: { ...ON, [USAGE_DATA_ASKED_VERSION_KEY]: "3.10.0" } });

      h.usage.service.askShown();
      h.usage.service.markAskedAfterFirstRun();

      expect(h.settings.values[USAGE_DATA_ASKED_VERSION_KEY]).toBe("3.10.0");
    });

    it.each([
      [
        "keeps a marker that loads after the ask was shown",
        { ...ON, [USAGE_DATA_ASKED_VERSION_KEY]: "3.10.0" },
        "3.10.0",
      ],
      ["stamps an ask shown before the settings loaded, once they have", OFF, VERSION],
    ])("%s", async (_name, stored, expected) => {
      const h = harness({ settings: stored, settingsReady: false });

      h.usage.service.askShown();
      expect(h.settings.writes).toEqual([]);

      h.settings.ready = true;
      await h.start();

      expect(h.settings.values[USAGE_DATA_ASKED_VERSION_KEY]).toBe(expected);
    });

    it("is stamped on a toggle change even when the usage file is unreadable", async () => {
      const store = { ...createMemorySettingsStore(), load: () => Promise.reject(new Error("EBUSY")) };
      const h = harness({ settings: OFF, store, loadAttempts: 1 });

      await h.start();
      h.settings.userWrites({ [USAGE_DATA_ENABLED_KEY]: true });

      expect(h.settings.values[USAGE_DATA_ASKED_VERSION_KEY]).toBe(VERSION);
    });
  });
});

describe("the day (§5.5)", () => {
  it("is sealed at the UTC boundary under the install id and queued", async () => {
    const h = harness({ settings: ON, file: { installId: ID_A } });

    await h.start();
    h.sources.callout("spotter.clear");
    h.scheduler.advance(PAST_MIDNIGHT);

    const [report] = h.file().queue.installReports;

    expect(report).toMatchObject({ installId: ID_A, date: TODAY });
    expect(report.callouts).toEqual([{ callout: "spotter.clear", length: "no-session", count: 1 }]);
    expect(InstallReportV1Schema.safeParse(report).success).toBe(true);
    expect(h.file().today?.date).toBe("2026-12-01");
  });

  it("an older day found at start is sealed", async () => {
    const stale = { ...createDayAggregate("2026-11-27"), minutes: { plugin: 90, sim: 0 } };
    const h = harness({ settings: ON, file: { installId: ID_A, today: stale } });

    await h.start();

    expect(h.file().queue.installReports.map((r) => [r.date, r.installId, r.minutes.plugin])).toEqual([
      ["2026-11-27", ID_A, 90],
    ]);
    expect(h.file().today?.date).toBe(TODAY);
  });

  it("a seal reads the global settings through the settings port", async () => {
    const stale = createDayAggregate("2026-11-27");
    const h = harness({
      settings: { ...ON, debugLogging: true },
      file: { installId: ID_A, today: stale },
    });

    await h.start();

    const [report] = h.file().queue.installReports;

    expect(report.settings).toMatchObject({ debugLogging: true });
  });

  it("today's aggregate found at start continues", async () => {
    const day = { ...createDayAggregate(TODAY), minutes: { plugin: 7, sim: 0 } };
    const h = harness({ settings: ON, file: { installId: ID_A, today: day } });

    await h.start();
    await h.advance(MINUTE_MS);

    expect(h.usage.recorder.aggregate.minutes.plugin).toBe(8);
    expect(h.file().queue.installReports).toEqual([]);
  });

  it("a day after today (the clock went back) is not sealed", async () => {
    const h = harness({ settings: ON, file: { installId: ID_A, today: createDayAggregate("2026-12-05") } });

    await h.start();

    expect(h.file().queue.installReports).toEqual([]);
  });

  it("drops items older than 8 days at the seal", async () => {
    const old = aSealedReport("2026-11-21", ID_A);
    const kept = aSealedReport("2026-11-23", ID_A);
    const h = harness({
      settings: ON,
      file: { installId: ID_A, queue: { installReports: [old, kept], sessionReports: [] } },
    });

    await h.start();
    // Positive control: nothing is dropped before a seal.
    expect(h.file().queue.installReports).toHaveLength(2);

    h.scheduler.advance(PAST_MIDNIGHT);

    expect(h.file().queue.installReports.map((r) => r.date)).toEqual(["2026-11-23", TODAY]);
  });

  it("a session left open by a crash is reported at start", async () => {
    const openedAt = NOON_MONDAY - 40 * 60_000;
    const h = harness({
      settings: ON,
      file: {
        installId: ID_A,
        openSession: {
          descriptor: { ...aDescriptor(), track: { ...aDescriptor().track }, car: { ...aDescriptor().car! } },
          openedAt,
          lastSampleAt: openedAt + 30 * 60_000,
          drivenMs: 25 * 60_000,
          everOnTrack: true,
        },
      },
    });

    await h.start();

    expect(h.file().openSession).toBeNull();
    expect(h.file().queue.sessionReports.map((s) => s.report.driven)).toEqual([25]);
  });

  it("a session a crash left open is reported when the restored day is an older one, sealed at start", async () => {
    // The seal at start writes the state, which must not cost the open session it has not restored yet.
    const openedAt = Date.parse("2026-11-27T20:00:00Z");
    const stale = { ...createDayAggregate("2026-11-27"), minutes: { plugin: 90, sim: 0 } };
    const h = harness({
      settings: ON,
      file: {
        installId: ID_A,
        today: stale,
        openSession: {
          descriptor: { ...aDescriptor(), track: { ...aDescriptor().track }, car: { ...aDescriptor().car! } },
          openedAt,
          lastSampleAt: openedAt + 30 * 60_000,
          drivenMs: 25 * 60_000,
          everOnTrack: true,
        },
      },
    });

    await h.start();

    expect(h.file().queue.installReports.map((r) => r.date)).toEqual(["2026-11-27"]);
    expect(h.file().openSession).toBeNull();
    expect(h.file().queue.sessionReports.map((s) => s.report.driven)).toEqual([25]);
  });

  it("a session a crash left open weeks ago is not queued: the endpoint would refuse its week", async () => {
    const openedAt = NOON_MONDAY - 5 * 7 * DAY_MS;
    const h = harness({
      settings: ON,
      file: {
        installId: ID_A,
        queue: { installReports: [], sessionReports: [{ queuedOn: TODAY, report: aSessionReport() }] },
        openSession: {
          descriptor: { ...aDescriptor(), track: { ...aDescriptor().track }, car: { ...aDescriptor().car! } },
          openedAt,
          lastSampleAt: openedAt + 30 * 60_000,
          drivenMs: 25 * 60_000,
          everOnTrack: true,
        },
      },
    });

    await h.start();

    expect(h.file().openSession).toBeNull();
    // Only the report that was already queued, of a week the endpoint takes.
    expect(h.file().queue.sessionReports.map((s) => s.report.week)).toEqual(["2026-11-23"]);
    // Tallied iff queued: neither today's session tallies nor the traits count it.
    expect(h.file().today?.sessions).toEqual({ byKind: [], byScheduled: [] });
    expect(h.file().traits.days).toEqual([]);
  });

  it.each([
    ["back", -60 * MINUTE_MS],
    ["forward", 60 * MINUTE_MS],
  ])(
    "a wall clock set %s an hour writes every five minutes of elapsed time, no sooner and no later",
    async (_, skew) => {
      const h = harness({ settings: ON, file: { installId: ID_A } });

      await h.start();

      const saves = h.store.saved.length;

      h.skew = skew;
      h.sources.callout("spotter.clear");
      await h.advance(MINUTE_MS);
      expect(h.store.saved.length).toBe(saves);

      await h.advance(PERSIST_INTERVAL_MS - 2 * MINUTE_MS);
      expect(h.store.saved.length).toBe(saves);

      await h.advance(MINUTE_MS);
      expect(h.store.saved.length).toBe(saves + 1);
      expect(h.file().today?.callouts[0].count).toBe(1);

      // And every five minutes from there.
      h.sources.callout("spotter.clear");
      await h.advance(PERSIST_INTERVAL_MS - MINUTE_MS);
      expect(h.store.saved.length).toBe(saves + 1);

      await h.advance(MINUTE_MS);
      expect(h.store.saved.length).toBe(saves + 2);
      expect(h.file().today?.callouts[0].count).toBe(2);
    },
  );

  it("writes every five minutes while collecting, not per count", async () => {
    const h = harness({ settings: ON, file: { installId: ID_A } });

    await h.start();

    const saves = h.store.saved.length;

    for (let i = 0; i < 50; i++) h.sources.callout("spotter.clear");

    expect(h.store.saved.length).toBe(saves);

    await h.advance(PERSIST_INTERVAL_MS);

    expect(h.store.saved.length).toBe(saves + 1);
    expect(h.file().today?.callouts[0].count).toBe(50);
  });
});

describe("the deck's contexts across an opt-in (the live-context map, whatever the toggle)", () => {
  const Settings = z.object({ mode: z.enum(["add-fuel", "clear-fuel"]).default("add-fuel") });
  const parsed = vi.fn();
  const DESCRIPTOR: KeyedUsageActionDescriptor = {
    key: "fuel-service",
    settings: Settings.superRefine(() => void parsed()),
    mode: "mode",
  };

  const event = (id: string, mode: "add-fuel" | "clear-fuel" = "add-fuel"): IDeckEvent<unknown> => ({
    action: { id, deviceId: "deck-a", deviceType: 7, isDial: () => false, isKey: () => true } as IDeckActionContext,
    payload: { settings: { mode } },
  });

  const wrap = (h: Harness): IDeckActionHandler<unknown> => withUsageCounting({}, DESCRIPTOR, h.usage.recorder);

  const layoutOf = (h: Harness): Array<[string, string, string[]]> =>
    h.usage.recorder.aggregate.layout.map((l) => [l.action, l.mode, [...l.contexts].sort()]);

  it("a key that appeared while off is in the day's layout from the opt-in, unpressed", async () => {
    const h = harness({ settings: OFF });
    const wrapped = wrap(h);

    await h.start();
    void wrapped.onWillAppear!(event("k1", "clear-fuel"));
    h.settings.userWrites({ [USAGE_DATA_ENABLED_KEY]: true });

    expect(layoutOf(h)).toEqual([["fuel-service", "clear-fuel", ["k1"]]]);
    expect(h.usage.recorder.aggregate.contextSettings).toEqual([
      { context: "k1", action: "fuel-service", values: { mode: "clear-fuel" } },
    ]);
  });

  it("a key removed or re-moded while off is seeded as it is now, and its presses count under its new mode", async () => {
    const h = harness({ settings: ON, file: { installId: ID_A } });
    const wrapped = wrap(h);

    await h.start();
    void wrapped.onWillAppear!(event("stays", "add-fuel"));
    void wrapped.onWillAppear!(event("leaves", "add-fuel"));
    h.settings.userWrites({ [USAGE_DATA_ENABLED_KEY]: false });

    void wrapped.onDidReceiveSettings!(event("stays", "clear-fuel"));
    void wrapped.onWillDisappear!(event("leaves"));
    h.settings.userWrites({ [USAGE_DATA_ENABLED_KEY]: true });
    // The press event's own settings name the old mode: the context as last seen decides.
    void wrapped.onKeyDown!(event("stays", "add-fuel"));

    expect(layoutOf(h)).toEqual([["fuel-service", "clear-fuel", ["stays"]]]);
    expect(h.usage.recorder.aggregate.presses).toEqual([
      { action: "fuel-service", mode: "clear-fuel", surface: "key", length: "no-session", count: 1 },
    ]);
  });

  it("a key whose appear came before the start finished is in the restored day's layout", async () => {
    const day = { ...createDayAggregate(TODAY), minutes: { plugin: 7, sim: 0 } };
    const h = harness({ settings: ON, file: { installId: ID_A, today: day } });
    const wrapped = wrap(h);
    const starting = h.start();

    void wrapped.onWillAppear!(event("early", "clear-fuel"));
    await starting;

    expect(layoutOf(h)).toEqual([["fuel-service", "clear-fuel", ["early"]]]);
    expect(h.usage.recorder.aggregate.minutes.plugin).toBe(7);
  });

  it("an install that never opts in never parses a context's settings (positive control: the opt-in does)", async () => {
    const h = harness({ settings: OFF });
    const wrapped = wrap(h);

    await h.start();
    parsed.mockClear();

    for (let i = 0; i < 5; i++) {
      void wrapped.onWillAppear!(event(`k${i}`));
      void wrapped.onDidReceiveSettings!(event(`k${i}`, "clear-fuel"));
      void wrapped.onKeyDown!(event(`k${i}`));
    }

    void wrapped.onWillDisappear!(event("k4"));
    expect(parsed).not.toHaveBeenCalled();
    expect(h.usage.recorder.aggregate.layout).toEqual([]);

    h.settings.userWrites({ [USAGE_DATA_ENABLED_KEY]: true });

    expect(parsed).toHaveBeenCalledTimes(4);
    expect(layoutOf(h)).toEqual([["fuel-service", "clear-fuel", ["k0", "k1", "k2", "k3"]]]);
  });
});

describe("sending (§5.6)", () => {
  async function withQueuedDay(options: HarnessOptions = {}): Promise<Harness> {
    const h = harness({
      settings: ON,
      file: { installId: ID_A, queue: { installReports: [aSealedReport(YESTERDAY, ID_A)], sessionReports: [] } },
      ...options,
    });

    await h.start();

    return h;
  }

  it("first checks three minutes after settling plus the jitter, then every 30 minutes", async () => {
    const h = await withQueuedDay({ random: 0.5 });
    const first = FIRST_SEND_DELAY_MS + FIRST_SEND_JITTER_MS / 2;

    expect(h.scheduler.timeouts).toContain(first);

    await h.advance(first - 1);
    expect(h.fetch.requests).toHaveLength(0);

    await h.advance(1);
    expect(h.fetch.reports()).toHaveLength(1);
  });

  it("the first check arms the next ones, every 30 minutes", async () => {
    // A session holds the first two checks back; only a third, 30 minutes
    // after the second, can send once it closes.
    const h = await withQueuedDay();

    openSession(h);
    await h.advance(FIRST_SEND_DELAY_MS + SEND_CHECK_INTERVAL_MS);
    expect(h.fetch.requests).toHaveLength(0);

    h.sim.changeSession();
    await h.advance(SEND_CHECK_INTERVAL_MS - 1);
    expect(h.fetch.requests).toHaveLength(0);

    await h.advance(1);
    expect(h.fetch.reports()).toHaveLength(1);
  });

  it("sends once a UTC day: a second envelope's worth waits through the day's checks and goes after midnight", async () => {
    const big = [4, 3, 2, 1].map((back) => aSealedReport(`2026-11-${30 - back}`, ID_A, 1000));
    const h = harness({ settings: ON, file: { installId: ID_A, queue: { installReports: big, sessionReports: [] } } });

    await h.start();
    await h.firstCheck();

    const waiting = h.file().queue.installReports.length;

    expect(h.fetch.reports()).toHaveLength(1);
    // Precondition: the queue needs a second envelope, so a check that ignored
    // the limit would have something to send.
    expect(waiting).toBeGreaterThan(0);

    // Every check left in the day: noon and a quarter to a quarter to midnight.
    await h.advance(SEND_CHECK_INTERVAL_MS * 23);
    expect(h.fetch.reports()).toHaveLength(1);
    expect(h.file().queue.installReports).toHaveLength(waiting);

    // The first check after midnight sends the rest.
    await h.advance(SEND_CHECK_INTERVAL_MS);
    expect(h.fetch.reports()).toHaveLength(2);
  });

  it("accepted: drops what was sent, keeps it as last sent, and holds the next send to the next UTC midnight", async () => {
    const h = await withQueuedDay();

    await h.firstCheck();

    const [envelope] = h.fetch.reports();

    expect(h.fetch.requests[0].url).toBe("https://iracedeck.com/api/usage/report");
    expect(UsageEnvelopeV2Schema.safeParse(envelope).success).toBe(true);
    expect(envelope.installReports.map((r) => r.date)).toEqual([YESTERDAY]);
    expect(h.file().queue.installReports).toEqual([]);
    expect(h.file().lastSent).toEqual({ date: TODAY, envelope });
    expect(h.file().nextSendAt).toBe(Date.parse("2026-12-01T00:00:00Z"));
  });

  it("sends a session report 3.11 queued as schema 2, and takes it off the queue once accepted (#1883)", async () => {
    const { raceEvents: _, ...report } = aSessionReport();
    const file = serializeUsageFile({ ...createUsageState(), installId: ID_A }) as unknown as Record<string, unknown>;
    const h = harness({
      settings: ON,
      rawFile: { ...file, queue: { installReports: [], sessionReports: [{ queuedOn: TODAY, report }] } },
    });

    await h.start();
    await h.firstCheck();

    expect(h.fetch.reports()).toEqual([
      { schema: 2, installReports: [], sessionReports: [{ ...report, raceEvents: null }] },
    ]);
    expect(h.file().queue.sessionReports).toEqual([]);
  });

  it.each([
    ["404", json({}, 404)],
    ["429", json({}, 429)],
    ["500", json({}, 500)],
    ["503", json({}, 503)],
    ["an unreadable 200", json({ nope: 1 })],
    [
      "a network error",
      () => {
        throw new TypeError("fetch failed");
      },
    ],
    [
      "a timeout",
      () => {
        throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
      },
    ],
  ])("%s keeps everything and tries again the next day, never within the day", async (_name, answer) => {
    const h = await withQueuedDay({ answers: [answer, accepted] });

    await h.firstCheck();
    expect(h.fetch.reports()).toHaveLength(1);
    expect(h.file().queue.installReports).toHaveLength(1);

    await h.advance(SEND_CHECK_INTERVAL_MS * 20);
    expect(h.fetch.reports()).toHaveLength(1);

    await h.advance(DAY_MS);
    expect(h.fetch.reports()).toHaveLength(2);
    expect(h.fetch.reports()[1].installReports.map((r) => r.date)).toContain(YESTERDAY);
  });

  it.each([
    ["400", 400],
    ["413", 413],
  ])("%s drops what was sent", async (_name, status) => {
    const h = await withQueuedDay({ answers: [json({ error: "invalid" }, status)] });

    await h.firstCheck();

    expect(h.fetch.reports()).toHaveLength(1);
    expect(h.file().queue.installReports).toEqual([]);
    expect(h.file().lastSent).toBeNull();
  });

  it("packs within the byte limit and leaves the rest for the next day", async () => {
    const big = [4, 3, 2, 1].map((back) => aSealedReport(`2026-11-${30 - back}`, ID_A, 1000));
    const h = harness({ settings: ON, file: { installId: ID_A, queue: { installReports: big, sessionReports: [] } } });

    await h.start();
    await h.firstCheck();

    const first = h.fetch.reports()[0].installReports.map((r) => r.date);

    expect(first.length).toBeGreaterThan(0);
    expect(first.length).toBeLessThan(4);
    expect(h.file().queue.installReports).toHaveLength(4 - first.length);

    await h.advance(DAY_MS);

    const second = h.fetch.reports()[1].installReports.map((r) => r.date);

    const order = ["2026-11-26", "2026-11-27", "2026-11-28", "2026-11-29"];

    // Oldest first across the two days, nothing twice, the rest still waiting.
    expect([...first, ...second]).toEqual(order.slice(0, first.length + second.length));
    expect(h.file().queue.installReports.map((r) => r.date)).toEqual([
      ...order.slice(first.length + second.length),
      TODAY,
    ]);
  });

  it("waits while a session is open", async () => {
    const h = await withQueuedDay();

    openSession(h);
    await h.firstCheck();
    expect(h.fetch.requests).toHaveLength(0);

    h.sim.changeSession();
    await h.advance(SEND_CHECK_INTERVAL_MS);
    expect(h.fetch.reports()).toHaveLength(1);
  });

  it("sends nothing while off (positive control: the same queue sends while on)", async () => {
    const on = await withQueuedDay();

    await on.firstCheck();
    expect(on.fetch.reports()).toHaveLength(1);

    const off = await withQueuedDay();

    off.settings.userWrites({ [USAGE_DATA_ENABLED_KEY]: false });
    await off.firstCheck();
    await off.advance(DAY_MS * 3);
    expect(off.fetch.requests).toHaveLength(0);
  });

  it("a development build sends nothing without the override", async () => {
    const h = await withQueuedDay({ version: "3.11.0-dev.0" });

    await h.firstCheck();
    await h.advance(DAY_MS);

    expect(h.fetch.requests).toHaveLength(0);
    expect(h.lines.filter((line) => line.includes("development build"))).toHaveLength(1);
  });

  it("a development build sends to the override's origin", async () => {
    const h = await withQueuedDay({
      version: "3.11.0-dev.0",
      env: { [USAGE_ENDPOINT_ENV]: "http://127.0.0.1:5760/" },
    });

    await h.firstCheck();

    expect(h.fetch.requests.map((r) => r.url)).toEqual(["http://127.0.0.1:5760/api/usage/report"]);
  });

  it("an override that is no origin sends nothing from a development build, with one debug line", async () => {
    const h = await withQueuedDay({
      version: "3.11.0-dev.0",
      env: { [USAGE_ENDPOINT_ENV]: "http://127.0.0.1:5760/api/usage" },
    });

    await h.firstCheck();
    await h.advance(DAY_MS);

    expect(h.fetch.requests).toHaveLength(0);
    expect(h.lines.filter((line) => line.includes("not an http(s) origin"))).toHaveLength(1);
  });

  it.each(["3.11.0", "3.11.0-rc.1"])(
    "a %s build ignores the override and sends to iracedeck.com, with one debug line",
    async (version) => {
      const h = await withQueuedDay({ version, env: { [USAGE_ENDPOINT_ENV]: "http://127.0.0.1:5760/" } });

      await h.firstCheck();
      await h.advance(DAY_MS);

      expect(h.fetch.requests.length).toBeGreaterThan(0);
      expect(h.fetch.requests.every((r) => r.url === "https://iracedeck.com/api/usage/report")).toBe(true);
      expect(h.lines.filter((line) => line.includes("read only by a development build"))).toHaveLength(1);
    },
  );

  it("a next send found more than a day ahead (a clock that ran fast) is due", async () => {
    const far = harness({
      settings: ON,
      file: {
        installId: ID_A,
        queue: { installReports: [aSealedReport(YESTERDAY, ID_A)], sessionReports: [] },
        nextSendAt: NOON_MONDAY + 30 * DAY_MS,
      },
    });

    await far.start();
    await far.firstCheck();

    expect(far.fetch.reports().map((e) => e.installReports.map((r) => r.date))).toEqual([[YESTERDAY]]);
    expect(far.file().nextSendAt).toBe(Date.parse("2026-12-01T00:00:00Z"));
  });

  it("control: a next send less than a day ahead holds", async () => {
    const h = harness({
      settings: ON,
      file: {
        installId: ID_A,
        queue: { installReports: [aSealedReport(YESTERDAY, ID_A)], sessionReports: [] },
        nextSendAt: Date.parse("2026-12-01T00:00:00Z"),
      },
    });

    await h.start();
    await h.firstCheck();

    expect(h.fetch.requests).toHaveLength(0);
  });

  it("a send made under a clock days fast does not hold the next send back once the clock is corrected", async () => {
    const h = await withQueuedDay();

    // The wall clock runs three days fast at one check, then is corrected.
    h.skew = 3 * DAY_MS;
    await h.usage.service._sendCheck();
    h.skew = 0;
    expect(h.fetch.reports()).toHaveLength(1);
    expect(h.file().nextSendAt).toBe(Date.parse("2026-12-04T00:00:00Z"));

    h.sources.callout("spotter.clear");
    await h.advance(PAST_MIDNIGHT + SEND_CHECK_INTERVAL_MS);

    // Under the fast clock the check read today as ended and sealed it before
    // packing, as the minute tick would have; the day counted again after the
    // correction is sealed at the real midnight and goes at the next check,
    // not held back to the fast clock's 4 December.
    expect(h.fetch.reports().map((e) => e.installReports.map((r) => r.date))).toEqual([[YESTERDAY, TODAY], [TODAY]]);
    expect(h.file().nextSendAt).toBe(Date.parse("2026-12-02T00:00:00Z"));
  });

  it("a check just after midnight seals the day that ended before it packs, so that day goes with it", async () => {
    // Started 3 min 15 s before midnight with the minute timer on :45 and the
    // first check (3 min + 30 s of jitter) at 00:00:15: the check comes
    // before the minute tick that rolls the day.
    const h = harness({
      settings: ON,
      start: Date.parse("2026-11-30T23:56:45Z"),
      random: 0.05,
      file: { installId: ID_A, queue: { installReports: [aSealedReport("2026-11-28", ID_A)], sessionReports: [] } },
    });

    await h.start();
    h.sources.callout("spotter.clear");
    await h.advance(3 * MINUTE_MS + 30_000);

    expect(h.fetch.reports().map((e) => e.installReports.map((r) => r.date))).toEqual([["2026-11-28", TODAY]]);
    expect(h.file().queue.installReports).toEqual([]);
  });

  it("control: a check under a wall clock set back a day seals nothing", async () => {
    const h = harness({ settings: ON, file: { installId: ID_A } });

    await h.start();
    h.sources.callout("spotter.clear");
    h.skew = -DAY_MS;
    await h.usage.service._sendCheck();

    expect(h.fetch.requests).toHaveLength(0);
    expect(h.file().queue.installReports).toEqual([]);
  });

  it("an empty queue sends nothing and does not use up the day", async () => {
    const h = harness({ settings: ON, file: { installId: ID_A } });

    await h.start();
    await h.firstCheck();
    expect(h.fetch.requests).toHaveLength(0);
    expect(h.file().nextSendAt).toBeNull();
  });

  it("drops a queued report outside the endpoint's date window before packing, so it cannot cost the rest", async () => {
    const h = harness({
      settings: ON,
      file: {
        installId: ID_A,
        queue: {
          installReports: [aSealedReport(YESTERDAY, ID_A)],
          sessionReports: [
            { queuedOn: TODAY, report: aSessionReport({ week: "2026-10-26" }) },
            { queuedOn: TODAY, report: aSessionReport() },
          ],
        },
      },
    });

    await h.start();

    const preview = await h.usage.service.preview();

    expect((preview.nextSend as { sessionReports: Array<{ week: string }> }).sessionReports.map((s) => s.week)).toEqual(
      ["2026-11-23"],
    );

    await h.firstCheck();

    const [envelope] = h.fetch.reports();

    expect(envelope.installReports.map((r) => r.date)).toEqual([YESTERDAY]);
    expect(envelope.sessionReports.map((s) => s.week)).toEqual(["2026-11-23"]);
    expect(h.file().queue).toEqual({ installReports: [], sessionReports: [] });
  });

  it("every outcome is one debug line, never info, warn or error", async () => {
    const h = await withQueuedDay({ answers: [json({}, 500), accepted] });

    await h.firstCheck();
    await h.advance(DAY_MS);

    expect(h.lines.filter((line) => !line.startsWith("debug "))).toEqual([]);
    expect(h.lines.filter((line) => line.includes("failed (HTTP 500)"))).toHaveLength(1);
    expect(h.lines.filter((line) => line.includes("Usage data: sent"))).toHaveLength(1);
  });
});

describe("seal and send now, the development switch", () => {
  const DEV_SERVER = "http://127.0.0.1:5760";
  const DEV_ENV = { [USAGE_DEV_SEND_NOW_ENV]: "1", [USAGE_ENDPOINT_ENV]: DEV_SERVER };
  const DEV_VERSION = "3.11.0-dev.0";

  /** Opted in with an id, the switch on, started. */
  /** Opted in with an id, the switch on, a development build, started. */
  async function devHarness(options: HarnessOptions = {}): Promise<Harness> {
    const h = harness({ settings: ON, file: { installId: ID_A }, env: DEV_ENV, version: DEV_VERSION, ...options });

    await h.start();

    return h;
  }

  /** The install report dates of each envelope sent so far. */
  const sentDates = (h: Harness): string[][] => h.fetch.reports().map((e) => e.installReports.map((r) => r.date));

  /** Today's reported callout count in the report of `date` of the envelope `index`. */
  const calloutsIn = (h: Harness, index: number, date = TODAY): number | undefined =>
    h.fetch
      .reports()
      [index].installReports.find((r) => r.date === date)
      ?.callouts.find((c) => c.callout === "spotter.clear")?.count;

  it("is ignored without the endpoint override, so the build keeps its schedule, with one debug line", async () => {
    const h = await devHarness({ env: { [USAGE_DEV_SEND_NOW_ENV]: "1" } });

    h.sources.callout("spotter.clear");
    await h.advance(MINUTE_MS * 5);

    expect(h.fetch.requests).toHaveLength(0);
    expect(h.scheduler.timeouts).toEqual([FIRST_SEND_DELAY_MS]);
    expect(h.lines.filter((line) => line.includes(`${USAGE_DEV_SEND_NOW_ENV} ignored`))).toHaveLength(1);
    expect(h.lines.filter((line) => line.includes(`${USAGE_DEV_SEND_NOW_ENV} is on`))).toHaveLength(0);
  });

  it("is ignored beside an override naming iracedeck.com: today is not sealed early", async () => {
    const h = await devHarness({
      env: { [USAGE_DEV_SEND_NOW_ENV]: "1", [USAGE_ENDPOINT_ENV]: "https://iracedeck.com" },
    });

    h.sources.callout("spotter.clear");
    await h.firstCheck();
    await h.advance(MINUTE_MS * 30);

    expect(h.fetch.requests).toHaveLength(0);
    expect(h.file().queue.installReports).toEqual([]);
    expect(h.lines.filter((line) => line.includes("the real endpoint"))).toHaveLength(1);
  });

  it.each(["3.11.0", "3.11.0-rc.1"])(
    "is ignored in a release or release-candidate build (%s), whatever the environment: the build keeps its schedule",
    async (version) => {
      const h = await devHarness({
        version,
        env: { [USAGE_DEV_SEND_NOW_ENV]: "1", [USAGE_ENDPOINT_ENV]: "https://iracedeck.web.app" },
      });

      h.sources.callout("spotter.clear");
      await h.advance(MINUTE_MS * 5);

      expect(h.fetch.requests).toHaveLength(0);
      expect(h.scheduler.timeouts).toEqual([FIRST_SEND_DELAY_MS]);
      expect(h.file().queue.installReports).toEqual([]);
      expect(h.lines.filter((line) => line.includes("not a development build"))).toHaveLength(1);
    },
  );

  it("a check a minute after settling seals today so far and sends it to the override", async () => {
    const h = await devHarness();

    h.sources.callout("spotter.clear");
    h.sources.callout("spotter.clear");

    expect(h.scheduler.timeouts).toEqual([MINUTE_MS]);

    await h.advance(MINUTE_MS - 1);
    expect(h.fetch.requests).toHaveLength(0);

    await h.advance(1);

    const [envelope] = h.fetch.reports();

    expect(h.fetch.requests.map((r) => r.url)).toEqual([`${DEV_SERVER}/api/usage/report`]);
    expect(UsageEnvelopeV2Schema.safeParse(envelope).success).toBe(true);
    expect(sentDates(h)).toEqual([[TODAY]]);
    expect(envelope.installReports[0].installId).toBe(ID_A);
    expect(calloutsIn(h, 0)).toBe(2);
    expect(h.file().queue.installReports).toEqual([]);
    expect(h.file().lastSent).toEqual({ date: TODAY, envelope });
    expect(h.file().nextSendAt).toBeNull();
    expect(h.lines.filter((line) => line.includes(`${USAGE_DEV_SEND_NOW_ENV} is on`))).toHaveLength(1);
  });

  it("counting goes on in the same day: each send holds the day so far, and an idle minute sends nothing", async () => {
    const h = await devHarness();

    h.sources.callout("spotter.clear");
    await h.advance(MINUTE_MS);
    expect(calloutsIn(h, 0)).toBe(1);

    await h.advance(MINUTE_MS);
    expect(h.fetch.reports()).toHaveLength(1);

    h.sources.callout("spotter.clear");
    await h.advance(MINUTE_MS);

    expect(sentDates(h)).toEqual([[TODAY], [TODAY]]);
    expect(calloutsIn(h, 1)).toBe(2);
    expect(h.usage.recorder.aggregate.date).toBe(TODAY);
  });

  it("repeated checks never put two reports of one date into one envelope, and a failed send keeps the day", async () => {
    const h = await devHarness({ answers: [json({}, 500), json({}, 500), accepted] });

    h.sources.callout("spotter.clear");
    await h.advance(MINUTE_MS);
    h.sources.callout("spotter.clear");
    await h.advance(MINUTE_MS);

    expect(h.file().queue.installReports.map((r) => r.date)).toEqual([TODAY]);

    h.sources.callout("spotter.clear");
    await h.advance(MINUTE_MS);

    // Every minute an attempt, each envelope one report of the date, the day so far.
    expect(sentDates(h)).toEqual([[TODAY], [TODAY], [TODAY]]);
    expect([0, 1, 2].map((i) => calloutsIn(h, i))).toEqual([1, 2, 3]);
    expect(h.file().queue.installReports).toEqual([]);

    for (const envelope of h.fetch.reports()) expect(UsageEnvelopeV2Schema.safeParse(envelope).success).toBe(true);
  });

  it("an idle day is not sent again when only its minutes moved: the endpoint takes four reports a day", async () => {
    const h = await devHarness();

    h.sources.callout("spotter.clear");
    await h.advance(MINUTE_MS);
    expect(h.fetch.reports()).toHaveLength(1);

    // Half an hour with nothing but the minute tick: the reported minutes
    // step by five six times over.
    await h.advance(30 * MINUTE_MS);
    expect(h.fetch.reports()).toHaveLength(1);

    // Positive control: a count is sent at the next check, its minutes with it.
    h.sources.callout("spotter.clear");
    await h.advance(MINUTE_MS);
    expect(h.fetch.reports()).toHaveLength(2);
    expect(calloutsIn(h, 1)).toBe(2);
  });

  describe("after a send that failed", () => {
    it("sends nothing new until five minutes have passed", async () => {
      const h = await devHarness({ answers: [json({}, 429)] });

      h.sources.callout("spotter.clear");
      await h.advance(MINUTE_MS);
      expect(h.fetch.reports()).toHaveLength(1);

      await h.advance(4 * MINUTE_MS);
      expect(h.fetch.reports()).toHaveLength(1);

      await h.advance(MINUTE_MS);
      expect(h.fetch.reports()).toHaveLength(2);
      // And backs off again from that one.
      await h.advance(4 * MINUTE_MS);
      expect(h.fetch.reports()).toHaveLength(2);
    });

    it("sends at the next check when the day changed in more than its minutes", async () => {
      const h = await devHarness({ answers: [json({}, 429), accepted] });

      h.sources.callout("spotter.clear");
      await h.advance(MINUTE_MS);
      h.sources.callout("spotter.clear");
      await h.advance(MINUTE_MS);

      expect(h.fetch.reports()).toHaveLength(2);
      expect(calloutsIn(h, 1)).toBe(2);
    });

    it("control: an accepted send leaves no back-off behind", async () => {
      const h = await devHarness();

      h.sources.callout("spotter.clear");
      await h.advance(MINUTE_MS);
      h.sources.callout("spotter.clear");
      await h.advance(MINUTE_MS);

      expect(h.fetch.reports()).toHaveLength(2);
    });
  });

  it("the real seal at the UTC roll replaces an unsent snapshot of that date: one report per date", async () => {
    const h = await devHarness({ start: Date.parse("2026-11-30T23:58:30Z"), answers: [json({}, 500)] });

    h.sources.callout("spotter.clear");
    await h.advance(MINUTE_MS);
    h.sources.callout("spotter.clear");
    // Past midnight: the minute timer rolls the day (sealing 30 November whole), then the check seals 1 December.
    await h.advance(MINUTE_MS);

    const last = h.fetch.reports().length - 1;

    expect(sentDates(h).at(-1)).toEqual([TODAY, "2026-12-01"]);
    expect(calloutsIn(h, last, TODAY)).toBe(2);
    expect(h.file().queue.installReports.map((r) => r.date)).toEqual([TODAY, "2026-12-01"]);
  });

  it("never sends during an open session", async () => {
    const h = await devHarness();

    h.sources.callout("spotter.clear");
    openSession(h);
    drive(h, 5 * MINUTE_MS);
    await h.usage.service._whenIdle();
    expect(h.fetch.requests).toHaveLength(0);

    h.sim.changeSession();
    await h.advance(MINUTE_MS);

    expect(sentDates(h)).toEqual([[TODAY]]);
  });

  describe("the preview's next send", () => {
    const nextSendDates = async (h: Harness): Promise<string[] | null> => {
      const { nextSend } = await h.usage.service.preview();

      return nextSend === null
        ? null
        : (nextSend as { installReports: Array<{ date: string }> }).installReports.map((r) => r.date);
    };

    it("is today so far, which the next check would seal and send, though nothing is queued yet", async () => {
      const h = await devHarness();
      const saves = h.store.saved.length;

      h.sources.callout("spotter.clear");

      expect(await nextSendDates(h)).toEqual([TODAY]);
      // Built on a copy: the real queue and the file are untouched.
      expect(h.store.saved).toHaveLength(saves);
      expect(h.file().queue.installReports).toEqual([]);

      // And it is what the check then sends.
      await h.advance(MINUTE_MS);
      expect(sentDates(h)).toEqual([[TODAY]]);
    });

    it("is nothing once today so far equals the report last accepted, as the check would send nothing", async () => {
      const h = await devHarness();

      h.sources.callout("spotter.clear");
      await h.advance(MINUTE_MS);
      expect(sentDates(h)).toEqual([[TODAY]]);

      // A minute with no count passes; the snapshot is the one accepted.
      expect(await nextSendDates(h)).toBeNull();
    });

    it("control: without the switch, today so far is not in the next send", async () => {
      const h = harness({ settings: ON, file: { installId: ID_A } });

      await h.start();
      h.sources.callout("spotter.clear");

      expect(await nextSendDates(h)).toBeNull();
    });
  });
});

describe("the off switch (§5.6)", () => {
  it.each([
    ["200 stop", json({ accepted: false, stop: true })],
    ["410", json({}, 410)],
  ])("%s pauses counting and sending and drops the queue until a newer build", async (_name, answer) => {
    const h = harness({
      settings: ON,
      file: { installId: ID_A, queue: { installReports: [aSealedReport(YESTERDAY, ID_A)], sessionReports: [] } },
      answers: [answer],
    });

    await h.start();
    await h.firstCheck();

    expect(h.file().stoppedForVersion).toBe(VERSION);
    expect(h.file().queue).toEqual({ installReports: [], sessionReports: [] });
    expect(h.usage.recorder.enabled).toBe(false);
    expect(h.settings.values[USAGE_DATA_ENABLED_KEY]).toBe(true);
    expect((await h.usage.service.preview()).status.state).toBe("paused");

    await h.advance(DAY_MS * 2);
    expect(h.fetch.reports()).toHaveLength(1);

    // The same build starts paused ...
    const again = harness({ settings: ON, rawFile: h.file() as unknown as Record<string, unknown> });

    await again.start();
    expect(again.usage.recorder.enabled).toBe(false);

    // ... a newer one collects again.
    const newer = harness({ settings: ON, rawFile: h.file() as unknown as Record<string, unknown>, version: "3.11.1" });

    await newer.start();
    expect(newer.usage.recorder.enabled).toBe(true);
    expect(newer.file().stoppedForVersion).toBeNull();
  });
});

describe("opt-out, reset and delete (§5.7)", () => {
  it("opting out stops counting at once, drops today, the session and the queue, and retires the id", async () => {
    const h = harness({
      settings: ON,
      file: {
        installId: ID_A,
        queue: {
          installReports: [aSealedReport(YESTERDAY, ID_A)],
          sessionReports: [{ queuedOn: TODAY, report: aSessionReport() }],
        },
      },
    });

    await h.start();
    h.sources.callout("spotter.clear");
    openSession(h);

    h.settings.userWrites({ [USAGE_DATA_ENABLED_KEY]: false });

    expect(h.usage.recorder.enabled).toBe(false);
    expect(h.file()).toMatchObject({
      installId: null,
      retiredIds: [{ id: ID_A, retiredOn: TODAY }],
      today: null,
      openSession: null,
      queue: { installReports: [], sessionReports: [] },
    });

    h.sources.callout("spotter.clear");
    expect(h.usage.recorder.aggregate.callouts).toEqual([]);

    await h.firstCheck();
    await h.advance(DAY_MS * 2);
    expect(h.fetch.requests).toHaveLength(0);
    // The minute timer stopped with it.
    expect(h.usage.recorder.aggregate.minutes.plugin).toBe(0);
  });

  it("opting back in mints a new id, never the retired one", async () => {
    const h = harness({ settings: ON, file: { installId: ID_A } });

    await h.start();
    h.settings.userWrites({ [USAGE_DATA_ENABLED_KEY]: false });
    h.settings.userWrites({ [USAGE_DATA_ENABLED_KEY]: true });

    expect(h.file().installId).not.toBeNull();
    expect(h.file().installId).not.toBe(ID_A);
    expect(h.file().retiredIds.map((r) => r.id)).toEqual([ID_A]);
  });

  it("Reset retires and mints, drops the queued install reports and keeps the session reports", async () => {
    const session = { queuedOn: TODAY, report: aSessionReport() };
    const h = harness({
      settings: ON,
      file: { installId: ID_A, queue: { installReports: [aSealedReport(YESTERDAY, ID_A)], sessionReports: [session] } },
    });

    await h.start();
    h.sources.callout("spotter.clear");
    await h.usage.service.reset();

    const id = h.file().installId;

    expect(id).not.toBe(ID_A);
    expect(h.file().retiredIds.map((r) => r.id)).toEqual([ID_A]);
    expect(h.file().queue).toEqual({ installReports: [], sessionReports: [session] });

    // Today continues, under the new id.
    h.scheduler.advance(PAST_MIDNIGHT);
    expect(h.file().queue.installReports.map((r) => [r.installId, r.callouts.length])).toEqual([[id, 1]]);
  });

  describe("a new id is on disk before anything depends on it (#1917)", () => {
    /** A store whose writes land only on a flush, and fail while `failing`: `disk()` is what a kill would leave. */
    function diskStore(initial: Partial<UsageState>, control = { failing: false }) {
      const base = createMemorySettingsStore(stateFile(initial));
      let disk: Record<string, unknown> | undefined;

      return {
        control,
        disk: () => disk as unknown as UsageFile | undefined,
        store: {
          ...base,
          flushSync: () => {
            if (control.failing) return false;

            disk = structuredClone(base.saved.at(-1));

            return true;
          },
        },
      };
    }

    it("Reset has landed the new id by the time it resolves", async () => {
      const { store, disk } = diskStore({ installId: ID_A });
      const h = harness({ settings: ON, store });

      await h.start();

      expect(await h.usage.service.reset()).toBe(true);
      expect(disk()?.installId).not.toBe(ID_A);
      expect(disk()?.installId).toBe(h.file().installId);
      expect(disk()?.retiredIds.map((r) => r.id)).toEqual([ID_A]);
    });

    it("Reset says when the write failed, and nothing is sent under the new id until it lands", async () => {
      const { store, disk, control } = diskStore({ installId: ID_A });
      const h = harness({ settings: ON, store });

      await h.start();
      control.failing = true;

      expect(await h.usage.service.reset()).toBe(false);
      expect(h.lines.filter((line) => line.includes("could not be written yet"))).toHaveLength(1);
      expect((await h.usage.service.preview()).status.resetUnsaved).toBe(true);

      // The day under the new id is sealed and due, but the file still cannot be written.
      await h.advance(PAST_MIDNIGHT + SEND_CHECK_INTERVAL_MS);
      expect(h.file().queue.installReports).toHaveLength(1);
      expect(h.fetch.reports()).toEqual([]);
      // The day's one attempt is not used up.
      expect(h.file().nextSendAt).toBeNull();

      control.failing = false;
      await h.advance(SEND_CHECK_INTERVAL_MS);

      const id = h.file().installId;

      expect(h.fetch.reports().flatMap((e) => e.installReports.map((r) => r.installId))).toEqual([id]);
      expect(disk()?.installId).toBe(id);
    });

    it("a reset that could not be written is written at the next minute, and no longer reported", async () => {
      const { store, disk, control } = diskStore({ installId: ID_A });
      const h = harness({ settings: ON, store });

      await h.start();
      control.failing = true;
      await h.usage.service.reset();
      control.failing = false;
      await h.advance(MINUTE_MS);

      expect(disk()?.installId).toBe(h.file().installId);
      expect((await h.usage.service.preview()).status.resetUnsaved).toBe(false);
    });

    it("a reset that could not be written is retried each minute while intake is stopped, and sends nothing", async () => {
      const { store, disk, control } = diskStore({ installId: ID_A, stoppedForVersion: VERSION });
      const h = harness({ settings: ON, store });

      await h.start();
      expect((await h.usage.service.preview()).status.state).toBe("paused");
      control.failing = true;
      expect(await h.usage.service.reset()).toBe(false);

      await h.advance(MINUTE_MS * 2);
      expect((await h.usage.service.preview()).status.resetUnsaved).toBe(true);

      control.failing = false;
      await h.advance(MINUTE_MS);

      expect(disk()?.installId).toBe(h.file().installId);
      expect(disk()?.installId).not.toBe(ID_A);
      expect((await h.usage.service.preview()).status.resetUnsaved).toBe(false);

      // Written, so the timer ends: nothing is saved or counted while paused.
      const saves = store.saved.length;

      await h.advance(MINUTE_MS * 10);
      expect(store.saved).toHaveLength(saves);
      expect(h.usage.recorder.enabled).toBe(false);
      expect(h.fetch.reports()).toEqual([]);
    });

    it("the first report after an opt-in goes only once its id is on disk", async () => {
      const { store, disk } = diskStore({});
      const seen: Array<string | null | undefined> = [];
      const h = harness({
        settings: OFF,
        store,
        answers: [
          () => {
            seen.push(disk()?.installId);

            return json({ accepted: true })();
          },
        ],
      });

      await h.start();
      h.settings.userWrites({ [USAGE_DATA_ENABLED_KEY]: true });
      await h.advance(PAST_MIDNIGHT + SEND_CHECK_INTERVAL_MS);

      expect(seen).toEqual([h.file().installId]);
      expect(h.fetch.reports()[0].installReports[0].installId).toBe(seen[0]);
    });
  });

  it("Reset while off does nothing", async () => {
    const h = harness({ settings: OFF, file: { retiredIds: [{ id: ID_B, retiredOn: TODAY }] } });

    await h.start();

    const saves = h.store.saved.length;

    expect(await h.usage.service.reset()).toBe(false);

    expect(h.store.saved.length).toBe(saves);
  });

  it("Delete queues an erase of every id, drops the queue and today, mints a new id and sends at once", async () => {
    const h = harness({
      settings: ON,
      file: {
        installId: ID_A,
        retiredIds: [{ id: ID_B, retiredOn: "2026-10-01" }],
        queue: {
          installReports: [aSealedReport(YESTERDAY, ID_A)],
          sessionReports: [{ queuedOn: TODAY, report: aSessionReport() }],
        },
      },
    });

    await h.start();
    h.sources.callout("spotter.clear");
    await h.usage.service.erase();

    expect(h.fetch.requests.map((r) => r.url)).toEqual(["https://iracedeck.com/api/usage/erase"]);
    expect(h.fetch.erases()).toEqual([[ID_A, ID_B]]);
    // The erase request has a version of its own, which the session report's did not move (#1883).
    expect(h.fetch.requests[0].body).toMatchObject({ schema: 1 });
    expect(UsageEraseRequestSchema.safeParse(h.fetch.requests[0].body).success).toBe(true);
    expect(h.file()).toMatchObject({
      pendingErase: [],
      retiredIds: [],
      queue: { installReports: [], sessionReports: [] },
    });
    expect(h.file().installId).not.toBeNull();
    expect([ID_A, ID_B]).not.toContain(h.file().installId);
    expect(h.file().today?.callouts).toEqual([]);
  });

  it("an erase queued offline is sent later, while off, and clears the retired ids only on acceptance", async () => {
    const h = harness({
      settings: ON,
      file: { installId: ID_A, retiredIds: [{ id: ID_B, retiredOn: "2026-10-01" }] },
      answers: [
        () => {
          throw new TypeError("fetch failed");
        },
        json({}, 503),
        accepted,
      ],
    });

    await h.start();
    await h.usage.service.erase();

    expect(h.file().pendingErase).toEqual([ID_A, ID_B]);
    expect(h.file().retiredIds.map((r) => r.id)).toEqual([ID_B]);
    expect((await h.usage.service.preview()).status.erasePending).toBe(true);

    h.settings.userWrites({ [USAGE_DATA_ENABLED_KEY]: false });

    await h.firstCheck();
    expect(h.fetch.erases()).toHaveLength(2);
    expect(h.file().retiredIds.map((r) => r.id)).toContain(ID_B);

    await h.advance(SEND_CHECK_INTERVAL_MS);
    expect(h.fetch.erases()).toHaveLength(3);
    expect(h.fetch.erases()[2]).toEqual(expect.arrayContaining([ID_A, ID_B]));
    expect(h.file().pendingErase).toEqual([]);
    // The erased ids are forgotten; the id minted by the Delete and retired by the opt-out stays.
    expect(h.file().retiredIds.map((r) => r.id)).not.toContain(ID_A);
    expect(h.file().retiredIds.map((r) => r.id)).not.toContain(ID_B);
    expect(h.file().retiredIds).toHaveLength(1);
    expect(h.fetch.reports()).toHaveLength(0);
  });

  it("an erase is sent whatever the off switch says", async () => {
    const h = harness({
      settings: ON,
      file: { installId: ID_A, stoppedForVersion: VERSION, pendingErase: [ID_C] },
    });

    await h.start();
    await h.firstCheck();

    expect(h.fetch.erases()).toEqual([[ID_C]]);
    expect(h.file().pendingErase).toEqual([]);
  });

  it("Delete with no id at all sends nothing", async () => {
    const h = harness({ settings: OFF });

    await h.start();
    await h.usage.service.erase();

    expect(h.fetch.requests).toHaveLength(0);
  });

  it("Delete lands the erase on disk before it sends the request", async () => {
    const base = createMemorySettingsStore(stateFile({ installId: ID_A }));
    const flushes: Array<{ readonly pendingErase: readonly string[] | undefined; readonly requests: number }> = [];
    let requests = (): number => 0;
    const store = {
      ...base,
      flushSync: () => {
        flushes.push({
          pendingErase: (base.saved.at(-1) as UsageFile | undefined)?.pendingErase,
          requests: requests(),
        });

        return true;
      },
    };
    const h = harness({ settings: ON, store });

    requests = () => h.fetch.requests.length;

    await h.start();
    await h.usage.service.erase();

    expect(h.fetch.erases()).toEqual([[ID_A]]);
    expect(flushes).toContainEqual({ pendingErase: [ID_A], requests: 0 });
  });

  it("Delete erases the id of a last sent envelope whose stored id was corrupt, beside the one minted since", async () => {
    const lastSent = {
      date: YESTERDAY,
      envelope: { schema: 1 as const, installReports: [aSealedReport("2026-11-28", ID_A)], sessionReports: [] },
    };
    const h = harness({
      settings: ON,
      rawFile: { ...stateFile({ lastSent }), installId: "not-a-uuid" },
    });

    await h.start();

    const minted = h.file().installId;

    expect(minted).not.toBeNull();
    expect(minted).not.toBe(ID_A);

    await h.usage.service.erase();

    expect(h.fetch.erases()).toHaveLength(1);
    expect([...h.fetch.erases()[0]].sort()).toEqual([ID_A, minted].sort());
    expect(h.lines.some((line) => line.includes("kept as retired for Delete my data: 1"))).toBe(true);
  });

  describe("an erase whose state cannot be written", () => {
    const FAIL_ON = ["save", "flushSync", "flushSync-false"] as const;
    type FailOn = (typeof FAIL_ON)[number];

    /**
     * A memory store whose writes fail while `failing` says so: on save, on the
     * synchronous flush by a throw, or on the synchronous flush by reporting
     * `false`, as the file store does for a write that did not land.
     */
    function failingStore(file: Record<string, unknown>, failOn: FailOn) {
      const base = createMemorySettingsStore(file);
      const control = { failing: false };
      const store = {
        ...base,
        save: (settings: Record<string, unknown>) => {
          if (control.failing && failOn === "save") throw new Error("EPERM: the file is locked");

          base.save(settings);
        },
        flushSync: () => {
          if (control.failing && failOn === "flushSync") throw new Error("EPERM: the file is locked");

          return !(control.failing && failOn === "flushSync-false");
        },
      };

      return { store, control };
    }

    it.each(FAIL_ON)(
      "Delete sends nothing when its %s fails, keeps the erase pending, and sends it once a write lands",
      async (failOn) => {
        const { store, control } = failingStore(stateFile({ installId: ID_A }), failOn);
        const h = harness({ settings: ON, store });

        await h.start();
        control.failing = true;
        await h.usage.service.erase();

        expect(h.fetch.requests).toHaveLength(0);
        expect((await h.usage.service.preview()).status.erasePending).toBe(true);
        expect(h.lines.some((line) => line.includes("the erase is not sent until it is"))).toBe(true);

        // The scheduled retry writes first too, and sends only once that lands.
        await h.firstCheck();
        expect(h.fetch.requests).toHaveLength(0);

        control.failing = false;
        await h.advance(SEND_CHECK_INTERVAL_MS);
        expect(h.fetch.erases()).toEqual([[ID_A]]);
        expect(h.file().pendingErase).toEqual([]);
      },
    );

    it.each(FAIL_ON)("a pending erase found at start is not sent while its %s fails", async (failOn) => {
      const { store, control } = failingStore(stateFile({ installId: ID_A, pendingErase: [ID_C] }), failOn);
      const h = harness({ settings: ON, store });

      await h.start();
      control.failing = true;
      await h.firstCheck();

      expect(h.fetch.requests).toHaveLength(0);

      control.failing = false;
      await h.advance(SEND_CHECK_INTERVAL_MS);
      expect(h.fetch.erases()).toEqual([[ID_C]]);
    });
  });

  it("Delete drops the open session: only what is observed after it is captured", async () => {
    const h = harness({ settings: ON, file: { installId: ID_A } });

    await h.start();
    openSession(h);
    drive(h, 3 * 60_000);
    // Positive control: the session is open, and a write before the Delete holds it.
    expect(h.usage.recorder.sessionLength).not.toBe("no-session");

    const erasedAt = h.clock.t;

    await h.usage.service.erase();

    expect(h.file().openSession).toBeNull();
    expect(h.usage.recorder.sessionLength).toBe("no-session");

    // The sim is still in the session: the capture opens it afresh, from the Delete on.
    drive(h, PERSIST_INTERVAL_MS);
    expect(h.file().openSession?.openedAt).toBeGreaterThanOrEqual(erasedAt);
  });

  it("Delete drops the trait tallies, so a report under the new id carries no trait of the erased sessions", async () => {
    const traits = {
      days: [
        {
          date: YESTERDAY,
          sessions: 6,
          raceLength: { sprint: 6, mid: 0, endurance: 0 },
          eventMix: { official: 6, league: 0, hosted: 0, ai: 0 },
          team: { solo: 6, team: 0 },
        },
      ],
    };
    const h = harness({ settings: ON, file: { installId: ID_A, traits } });

    await h.start();
    // Positive control: today's seal would carry the restored traits.
    expect(((await h.usage.service.preview()).today as InstallReportV1 | null)?.traits).toEqual({
      raceLength: "sprint",
      eventMix: "official",
      team: "solo",
    });

    await h.usage.service.erase();

    expect(h.file().traits).toEqual({ days: [] });
    expect(h.usage.recorder.traits).toEqual({ days: [] });

    h.scheduler.advance(PAST_MIDNIGHT);

    const [report] = h.file().queue.installReports;

    expect(report.installId).not.toBe(ID_A);
    expect(report.traits).toEqual({ raceLength: "none", eventMix: "none", team: "none" });
  });

  it("Reset keeps the trait tallies (§5.7: today continues under the new id)", async () => {
    const traits = {
      days: [
        {
          date: YESTERDAY,
          sessions: 6,
          raceLength: { sprint: 6, mid: 0, endurance: 0 },
          eventMix: { official: 6, league: 0, hosted: 0, ai: 0 },
          team: { solo: 6, team: 0 },
        },
      ],
    };
    const h = harness({ settings: ON, file: { installId: ID_A, traits } });

    await h.start();
    await h.usage.service.reset();

    expect(h.file().traits).toEqual(traits);
  });

  describe("last sent", () => {
    /** A report answer held until `release`, so Delete or Reset can run while the send is in flight. */
    function heldAnswer(): { answer: () => Promise<Response>; release: () => void } {
      let release: () => void = () => {};
      const answer = (): Promise<Response> =>
        new Promise<Response>((resolve) => {
          release = () => resolve(accepted());
        });

      return { answer, release: () => release() };
    }

    async function settle(): Promise<void> {
      for (let i = 0; i < 5; i++) await new Promise((wake) => setImmediate(wake));
    }

    async function sendInFlight(): Promise<{ h: Harness; release: () => void }> {
      const held = heldAnswer();
      const h = harness({
        settings: ON,
        file: { installId: ID_A, queue: { installReports: [aSealedReport(YESTERDAY, ID_A)], sessionReports: [] } },
        answers: [held.answer, accepted],
      });

      await h.start();
      h.scheduler.advance(FIRST_SEND_DELAY_MS + FIRST_SEND_JITTER_MS);
      await settle();
      expect(h.fetch.reports()).toHaveLength(1);

      return { h, release: held.release };
    }

    it("positive control: a send in flight with nothing in between becomes last sent", async () => {
      const { h, release } = await sendInFlight();

      release();
      await h.usage.service._whenIdle();

      expect(h.file().lastSent?.envelope.installReports.map((r) => r.installId)).toEqual([ID_A]);
    });

    it("a send in flight when Delete my data runs is not kept as last sent", async () => {
      const { h, release } = await sendInFlight();

      const erasing = h.usage.service.erase();

      await settle();
      release();
      await erasing;

      expect(h.fetch.erases()).toEqual([[ID_A]]);
      expect(h.file().lastSent).toBeNull();
      expect((await h.usage.service.preview()).lastSent).toBeNull();
    });

    it("a send in flight when Reset my ID runs is not kept as last sent", async () => {
      const { h, release } = await sendInFlight();

      await h.usage.service.reset();
      release();
      await h.usage.service._whenIdle();

      expect(h.file().installId).not.toBe(ID_A);
      expect(h.file().lastSent).toBeNull();
    });

    it("Delete my data clears the last sent, which holds data it asked to delete", async () => {
      const lastSent = {
        date: YESTERDAY,
        envelope: { schema: 1 as const, installReports: [aSealedReport("2026-11-28", ID_A)], sessionReports: [] },
      };
      const h = harness({ settings: ON, file: { installId: ID_A, lastSent } });

      await h.start();
      expect((await h.usage.service.preview()).status.lastSentDate).toBe(YESTERDAY);

      await h.usage.service.erase();

      expect(h.file().lastSent).toBeNull();
      expect(await h.usage.service.preview()).toMatchObject({ status: { lastSentDate: null }, lastSent: null });
    });
  });

  describe("an erase in flight", () => {
    /** An answer held until `release`, so something can happen while its request is on its way. */
    function held(): { answer: () => Promise<Response>; release: () => void } {
      let release: () => void = () => {};
      const answer = (): Promise<Response> =>
        new Promise<Response>((resolve) => {
          release = () => resolve(accepted());
        });

      return { answer, release: () => release() };
    }

    async function settle(): Promise<void> {
      for (let i = 0; i < 5; i++) await new Promise((wake) => setImmediate(wake));
    }

    /** A collecting start with a pending erase of `ids` and a queued report, its first check's erase on its way. */
    async function eraseInFlight(ids: readonly string[]): Promise<{ h: Harness; release: () => void }> {
      const erase = held();
      const h = harness({
        settings: ON,
        file: {
          installId: ID_A,
          pendingErase: [...ids],
          queue: { installReports: [aSealedReport(YESTERDAY, ID_A)], sessionReports: [] },
        },
        answers: [erase.answer, accepted],
      });

      await h.start();
      h.scheduler.advance(FIRST_SEND_DELAY_MS + FIRST_SEND_JITTER_MS);
      await settle();
      expect(h.fetch.erases()).toHaveLength(1);

      return { h, release: erase.release };
    }

    it("positive control: with nothing in between, the check sends the report after the erase", async () => {
      const { h, release } = await eraseInFlight([ID_C]);

      release();
      await h.usage.service._whenIdle();

      expect(h.fetch.reports()).toHaveLength(1);
    });

    it("a session that opens while the erase is on its way holds the report back, and the day is not used up", async () => {
      const { h, release } = await eraseInFlight([ID_C]);

      openSession(h);
      release();
      await h.usage.service._whenIdle();

      expect(h.file().pendingErase).toEqual([]);
      expect(h.fetch.reports()).toHaveLength(0);
      expect(h.file().nextSendAt).toBeNull();
      expect(h.file().queue.installReports).toHaveLength(1);
    });

    it("stop() while an erase batch is on its way: its answer is applied, and no further batch or report is sent", async () => {
      const ids = Array.from({ length: MAX_ERASE_INSTALL_IDS + 1 }, () => randomUUID());
      const { h, release } = await eraseInFlight(ids);

      h.usage.service.stop();
      release();
      await h.usage.service._whenIdle();

      expect(h.fetch.erases()).toHaveLength(1);
      expect(h.fetch.reports()).toHaveLength(0);
      // The batch on its way was accepted; the unsent one is kept for the next run.
      expect(h.file().pendingErase).toEqual(ids.slice(MAX_ERASE_INSTALL_IDS));
      expect(h.file().queue.installReports).toHaveLength(1);
    });

    it("a batch a second Delete added is not sent after the first is accepted until its state lands", async () => {
      const erase = held();
      const base = createMemorySettingsStore(stateFile({ installId: ID_A, pendingErase: [ID_C] }));
      const control = { failing: false };
      const store = { ...base, flushSync: () => !control.failing };
      const h = harness({ settings: ON, store, answers: [erase.answer, accepted] });

      await h.start();
      h.scheduler.advance(FIRST_SEND_DELAY_MS + FIRST_SEND_JITTER_MS);
      await settle();
      expect(h.fetch.erases()).toEqual([[ID_C]]);

      // A second Delete while the first batch is on its way: its write does not land.
      control.failing = true;
      await h.usage.service.erase();
      erase.release();
      await h.usage.service._whenIdle();

      // The first batch's answer is applied; the second Delete's id is still pending, unsent.
      expect(h.fetch.erases()).toEqual([[ID_C]]);
      expect((await h.usage.service.preview()).status.erasePending).toBe(true);
      expect(h.lines.some((line) => line.includes("the erase is not sent until it is"))).toBe(true);

      // Once a write lands, the next check sends it.
      control.failing = false;
      await h.advance(SEND_CHECK_INTERVAL_MS);
      expect(h.fetch.erases()).toEqual([[ID_C], [ID_A]]);
      expect(h.file().pendingErase).toEqual([]);
    });

    it("Delete my data after stop() keeps the erase for the next run and sends nothing", async () => {
      const h = harness({ settings: ON, file: { installId: ID_A } });

      await h.start();
      h.usage.service.stop();
      await h.usage.service.erase();

      expect(h.fetch.requests).toHaveLength(0);
      expect(h.file().pendingErase).toEqual([ID_A]);
      // Counting does not start again.
      expect(h.usage.recorder.enabled).toBe(false);
      expect(h.scheduler.armed()).toBe(0);
    });
  });
});

describe("the usage file (§5.2)", () => {
  let dir: string | undefined;

  afterEach(() => {
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });

    dir = undefined;
  });

  it("a corrupt file is moved aside and costs only its contents", async () => {
    dir = mkdtempSync(join(tmpdir(), "usage-data-"));

    const path = join(dir, "usage-data.json");

    writeFileSync(path, "{ not json");

    const store = createFileSettingsStore({ path, logger: silent(), debounceMs: 0 }) as SettingsStore & {
      saved: Array<Record<string, unknown>>;
    };
    const h = harness({ settings: ON, store });

    await h.start();
    h.usage.service.flushSync();

    expect(readdirSync(dir).filter((name) => name.startsWith("usage-data.corrupt-"))).toHaveLength(1);

    const written = JSON.parse(readFileSync(path, "utf8")) as UsageFile;

    expect(written.version).toBe(1);
    expect(written.installId).toMatch(/^[0-9a-f-]{36}$/);
    expect(h.usage.recorder.enabled).toBe(true);
  });

  it("valid JSON that is no usage file is moved aside too", async () => {
    dir = mkdtempSync(join(tmpdir(), "usage-data-"));

    const path = join(dir, "usage-data.json");

    writeFileSync(path, JSON.stringify({ hello: "world" }));

    const store = createFileSettingsStore({
      path,
      logger: silent(),
      validate: (await import("./usage-file.js")).usageFileProblem,
    }) as SettingsStore & { saved: Array<Record<string, unknown>> };
    const h = harness({ settings: OFF, store });

    await h.start();

    expect(readdirSync(dir).filter((name) => name.startsWith("usage-data.corrupt-"))).toHaveLength(1);
  });

  it("an unreadable file leaves the service inactive and the file unwritten", async () => {
    const saved: Array<Record<string, unknown>> = [];
    const store = {
      ...createMemorySettingsStore(),
      saved,
      save: (value: Record<string, unknown>) => void saved.push(value),
      load: () => Promise.reject(new Error("EBUSY")),
    };
    const h = harness({ settings: ON, store, loadAttempts: 1 });

    await h.start();
    h.sources.callout("spotter.clear");
    h.usage.service.flushSync();
    await h.usage.service.erase();

    expect(h.usage.recorder.enabled).toBe(false);
    expect(saved).toEqual([]);
    expect((await h.usage.service.preview()).status.state).toBe("off");
  });

  it("settings that settled without becoming ready (their file unreadable) leave the run inactive: no opt-out, the file and the id kept", async () => {
    const h = harness({
      // The cache holds schema defaults: the toggle reads off whatever the user chose.
      settings: OFF,
      settingsReady: false,
      file: {
        installId: ID_A,
        queue: { installReports: [aSealedReport(YESTERDAY, ID_A)], sessionReports: [] },
      },
    });

    await h.start();
    h.sources.callout("spotter.clear");
    h.settings.userWrites({ [USAGE_DATA_ENABLED_KEY]: true });
    await h.firstCheck();
    await h.advance(DAY_MS);
    h.usage.service.flushSync();
    await h.usage.service.reset();
    await h.usage.service.erase();

    expect(h.store.saved).toEqual([]);
    expect(h.settings.writes).toEqual([]);
    expect(h.fetch.requests).toEqual([]);
    expect(h.usage.recorder.enabled).toBe(false);
    expect(h.usage.recorder.aggregate.callouts).toEqual([]);
    expect((await h.usage.service.preview()).status.state).toBe("off");
    expect(h.lines.filter((line) => line.includes("settings could not be read"))).toHaveLength(1);
  });

  it("control: the same start with the settings ready applies the opt-out the defaults read as", async () => {
    const h = harness({ settings: OFF, file: { installId: ID_A } });

    await h.start();

    expect(h.file()).toMatchObject({ installId: null, retiredIds: [{ id: ID_A, retiredOn: TODAY }] });
  });

  it("retries an unreadable file on the back-off before giving up", async () => {
    let reads = 0;
    const store = {
      ...createMemorySettingsStore(),
      load: () => (++reads < 3 ? Promise.reject(new Error("EBUSY")) : Promise.resolve(undefined)),
    };
    const h = harness({ settings: ON, store });
    const started = h.start();

    for (let i = 0; i < 10 && reads < 3; i++) {
      await Promise.resolve();
      await new Promise((wake) => setImmediate(wake));
      h.scheduler.advance(60_000);
    }

    await started;

    expect(reads).toBe(3);
    expect(h.usage.recorder.enabled).toBe(true);
  });

  describe("stop() during the load's back-off", () => {
    async function settle(): Promise<void> {
      for (let i = 0; i < 5; i++) await new Promise((wake) => setImmediate(wake));
    }

    /** Whether `promise` settles within a few turns of the event loop. */
    async function settles(promise: Promise<unknown>): Promise<boolean> {
      let done = false;

      void promise.then(() => {
        done = true;
      });
      await settle();

      return done;
    }

    it("settles the start without another read or timer", async () => {
      let reads = 0;
      const store = {
        ...createMemorySettingsStore(),
        load: () => {
          reads += 1;

          return Promise.reject(new Error("EBUSY"));
        },
      };
      const h = harness({ settings: ON, store, loadAttempts: 3 });
      const started = h.start();

      await settle();
      // Positive control: the first read failed and its back-off is armed.
      expect(reads).toBe(1);
      expect(h.scheduler.armed()).toBe(1);

      h.usage.service.stop();

      expect(await settles(started)).toBe(true);
      h.scheduler.advance(60 * MINUTE_MS);
      await settle();
      expect(reads).toBe(1);
      expect(h.scheduler.armed()).toBe(0);
      expect(h.store.saved).toEqual([]);
    });

    it("a read that fails after stop() arms no back-off", async () => {
      let reads = 0;
      let fail: () => void = () => {};
      const store = {
        ...createMemorySettingsStore(),
        load: () => {
          reads += 1;

          return new Promise<undefined>((_, reject) => {
            fail = () => reject(new Error("EBUSY"));
          });
        },
      };
      const h = harness({ settings: ON, store, loadAttempts: 3 });
      const started = h.start();

      await settle();
      h.usage.service.stop();
      fail();

      expect(await settles(started)).toBe(true);
      expect(h.scheduler.armed()).toBe(0);
      expect(reads).toBe(1);
    });
  });

  it("a newer build's file is kept as it is, and the run is inactive", async () => {
    const h = harness({ settings: ON, rawFile: { version: 2, installId: ID_A } });

    await h.start();
    h.usage.service.flushSync();

    expect(h.store.saved).toEqual([]);
    expect(h.usage.recorder.enabled).toBe(false);
  });

  it("the exit flush reports an open session and writes before the start does nothing", async () => {
    const before = harness({ settings: ON });

    before.usage.service.flushSync();
    expect(before.store.saved).toEqual([]);

    const h = harness({ settings: ON, file: { installId: ID_A } });

    await h.start();
    openSession(h);
    drive(h, 3 * 60_000);
    h.usage.service.flushSync();

    expect(h.file().openSession).toBeNull();
    expect(h.file().queue.sessionReports.map((s) => s.report.kind)).toEqual(["race"]);
  });

  it("a session close is written at once", async () => {
    const h = harness({ settings: ON, file: { installId: ID_A } });

    await h.start();
    openSession(h);
    drive(h, 3 * 60_000);

    const saves = h.store.saved.length;

    h.sim.changeSession();

    expect(h.store.saved.length).toBe(saves + 1);
    expect(h.file().queue.sessionReports).toHaveLength(1);
  });

  it("stop cancels every timer and subscription", async () => {
    const h = harness({ settings: ON, file: { installId: ID_A } });

    await h.start();
    expect(h.scheduler.armed()).toBeGreaterThan(0);

    h.usage.service.stop();

    expect(h.scheduler.armed()).toBe(0);
    expect(h.sim.listenerCount()).toBe(0);
  });
});

describe("what was added since the yes (#1980)", () => {
  const additions: readonly UsageDataAddition[] = [
    { version: "3.13.0", text: "Newer.", fields: ["b"] },
    { version: "3.12.0", text: "Older.", fields: ["a"] },
  ];
  const added = async (h: Harness) => (await h.usage.service.preview()).status.additions;
  const saidYesIn = (version: string) => ({ ...ON, [USAGE_DATA_ASKED_VERSION_KEY]: version });

  it("names only the additions newer than the stored version, without their fields", async () => {
    const h = harness({ version: "3.13.0", settings: saidYesIn("3.12.0"), file: { installId: ID_A }, additions });

    await h.start();

    expect(await added(h)).toEqual([{ version: "3.13.0", text: "Newer." }]);
    // Told, not asked: the yes stands, and so does the version it was given in.
    expect(h.settings.values[USAGE_DATA_ENABLED_KEY]).toBe(true);
    expect(h.settings.values[USAGE_DATA_ASKED_VERSION_KEY]).toBe("3.12.0");
    expect(h.usage.recorder.enabled).toBe(true);
  });

  it("names nothing while sharing is off, and nothing once a new yes covers it", async () => {
    const h = harness({
      version: "3.13.0",
      settings: { ...OFF, [USAGE_DATA_ASKED_VERSION_KEY]: "3.11.0" },
      additions,
    });

    await h.start();
    expect(await added(h)).toEqual([]);

    h.settings.userWrites({ [USAGE_DATA_ENABLED_KEY]: true });
    expect(await added(h)).toEqual([]);
  });

  it("still names them in a run the usage file leaves inactive", async () => {
    const h = harness({ version: "3.13.0", settings: saidYesIn("3.11.0"), rawFile: { version: 99 }, additions });

    await h.start();

    const { status } = await h.usage.service.preview();

    expect(status.state).toBe("off");
    expect(status.additions.map((entry) => entry.version)).toEqual(["3.13.0", "3.12.0"]);
  });
});

describe("preview (§6.2)", () => {
  it("while off: off, nothing next, nothing today", async () => {
    const h = harness({ settings: OFF });

    await h.start();

    expect(await h.usage.service.preview()).toEqual({
      status: {
        state: "off",
        lastSentDate: null,
        erasePending: false,
        hasId: false,
        resetUnsaved: false,
        additions: [],
      },
      installIds: [],
      nextSend: null,
      today: null,
      lastSent: null,
    });
  });

  it("before start: off", async () => {
    const h = harness({ settings: ON });

    expect((await h.usage.service.preview()).status.state).toBe("off");
  });

  it("while collecting: the envelope that would be sent, today's report apart, and the last sent", async () => {
    const h = harness({
      settings: ON,
      file: { installId: ID_A, queue: { installReports: [aSealedReport("2026-11-28", ID_A)], sessionReports: [] } },
    });

    await h.start();
    await h.firstCheck();
    h.scheduler.advance(DAY_MS - FIRST_SEND_DELAY_MS - FIRST_SEND_JITTER_MS);
    h.sources.callout("spotter.clear");

    const preview = await h.usage.service.preview();

    expect(preview.status).toEqual({
      state: "collecting",
      lastSentDate: TODAY,
      erasePending: false,
      hasId: true,
      resetUnsaved: false,
      additions: [],
    });
    expect(preview.lastSent?.date).toBe(TODAY);
    expect((preview.lastSent?.envelope as { installReports: Array<{ date: string }> }).installReports[0].date).toBe(
      "2026-11-28",
    );
    expect(UsageEnvelopeV2Schema.safeParse(preview.nextSend).success).toBe(true);
    expect((preview.nextSend as { installReports: Array<{ date: string }> }).installReports.map((r) => r.date)).toEqual(
      [
        TODAY,
      ],
    );
    expect(InstallReportV1Schema.safeParse(preview.today).success).toBe(true);
    expect(preview.today).toMatchObject({ installId: ID_A, date: "2026-12-01" });
  });

  it("after opting out: off, with the retired id still offered for deletion", async () => {
    const h = harness({ settings: ON, file: { installId: ID_A } });

    await h.start();
    h.settings.userWrites({ [USAGE_DATA_ENABLED_KEY]: false });

    const preview = await h.usage.service.preview();

    expect(preview.status).toMatchObject({ state: "off", hasId: true });
    expect(preview.nextSend).toBeNull();
    expect(preview.today).toBeNull();
  });

  it("after opting out with session notes alone as the last send: the retired id is still named (#1931)", async () => {
    const h = harness({
      settings: ON,
      file: {
        installId: ID_A,
        retiredIds: [{ id: ID_B, retiredOn: YESTERDAY }],
        queue: { installReports: [], sessionReports: [{ queuedOn: TODAY, report: aSessionReport() }] },
      },
    });

    await h.start();
    await h.firstCheck();
    expect((await h.usage.service.preview()).installIds).toEqual([ID_A, ID_B]);
    h.settings.userWrites({ [USAGE_DATA_ENABLED_KEY]: false });

    const preview = await h.usage.service.preview();

    // The premise: what was last sent names no id.
    expect(preview.lastSent).not.toBeNull();
    expect(JSON.stringify(preview.lastSent)).not.toContain(ID_A);
    expect(preview.installIds).toEqual([ID_A, ID_B]);
  });

  it("names an id until its erase is accepted, since the server still holds its summaries (#1931)", async () => {
    const h = harness({
      settings: ON,
      file: { installId: ID_A, retiredIds: [{ id: ID_B, retiredOn: YESTERDAY }] },
      answers: [json({}, 503), accepted],
    });

    await h.start();
    await h.usage.service.erase();

    const id = h.file().installId;

    expect((await h.usage.service.preview()).installIds).toEqual([id, ID_B, ID_A]);
    await h.firstCheck();
    expect((await h.usage.service.preview()).installIds).toEqual([id]);
  });

  it("can be handed on detached", async () => {
    const h = harness({ settings: OFF });
    const usagePreview = { get: h.usage.service.preview };

    await h.start();

    await expect(usagePreview.get()).resolves.toMatchObject({ status: { state: "off" } });
  });

  describe("the cache (the open pane asks every two seconds)", () => {
    async function collecting(): Promise<Harness> {
      const h = harness({
        settings: ON,
        file: { installId: ID_A, queue: { installReports: [aSealedReport(YESTERDAY, ID_A)], sessionReports: [] } },
      });

      await h.start();
      sealSpy.mockClear();
      packSpy.mockClear();

      return h;
    }

    it("never rejects: a source that throws leaves the status and what was last sent", async () => {
      const h = await collecting();

      await h.firstCheck();
      h.sources.classifyVoice = () => {
        throw new Error("no voice");
      };

      const preview = await h.usage.service.preview();

      expect(preview).toMatchObject({
        status: { state: "collecting", lastSentDate: TODAY },
        nextSend: null,
        today: null,
        lastSent: { date: TODAY },
      });
    });

    it("two previews with nothing changed in between seal and pack once", async () => {
      const h = await collecting();

      const first = await h.usage.service.preview();
      const second = await h.usage.service.preview();

      expect(sealSpy).toHaveBeenCalledTimes(1);
      expect(packSpy).toHaveBeenCalledTimes(1);
      expect(second).toEqual(first);
      expect(first.today).toMatchObject({ installId: ID_A, date: TODAY });
    });

    it("a count rebuilds today's report, and it shows the count", async () => {
      const h = await collecting();

      await h.usage.service.preview();
      h.sources.callout("spotter.clear");

      const after = await h.usage.service.preview();

      expect(sealSpy).toHaveBeenCalledTimes(2);
      expect((after.today as { callouts: unknown[] }).callouts).toEqual([
        { callout: "spotter.clear", length: "no-session", count: 1 },
      ]);
    });

    it("a global settings change rebuilds it", async () => {
      const h = await collecting();

      await h.usage.service.preview();
      h.settings.userWrites({ pressSoundVolume: 10 });
      await h.usage.service.preview();

      expect(sealSpy).toHaveBeenCalledTimes(2);
    });

    it("a send rebuilds it: the queue and the last sent move", async () => {
      const h = await collecting();

      const before = await h.usage.service.preview();

      await h.firstCheck();
      sealSpy.mockClear();
      packSpy.mockClear();

      const after = await h.usage.service.preview();

      expect(packSpy).toHaveBeenCalledTimes(1);
      expect(before.nextSend).not.toBeNull();
      expect(after.nextSend).toBeNull();
      expect(after.lastSent?.date).toBe(TODAY);
    });

    it("a new UTC day rebuilds it under the new date", async () => {
      const h = await collecting();

      await h.usage.service.preview();
      h.scheduler.advance(PAST_MIDNIGHT);

      const after = await h.usage.service.preview();

      expect(after.today).toMatchObject({ date: "2026-12-01" });
      expect((after.nextSend as { installReports: Array<{ date: string }> }).installReports.map((r) => r.date)).toEqual(
        [YESTERDAY, TODAY],
      );
    });

    it("is not used while off", async () => {
      const h = await collecting();

      await h.usage.service.preview();
      h.settings.userWrites({ [USAGE_DATA_ENABLED_KEY]: false });

      expect(await h.usage.service.preview()).toMatchObject({ status: { state: "off" }, nextSend: null, today: null });
    });
  });
});

function silent(): ILogger {
  const logger: ILogger = {
    trace: () => {},
    debug: () => {},
    info: () => {},
    warn: () => {},
    error: () => {},
    withLevel: () => logger,
    createScope: () => logger,
  };

  return logger;
}
