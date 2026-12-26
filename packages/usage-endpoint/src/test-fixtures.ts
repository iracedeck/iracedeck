/**
 * Valid bodies and fakes for this package's tests: each test starts from a
 * valid request and breaks exactly the thing it is about. Not exported from
 * the package index.
 */
import type { Clock } from "./clock.js";
import type { EndpointConfig, HandlerDeps, RequestLog, UsageRequest } from "./handler.js";
import { createRateLimiter, type RateLimits } from "./rate-limiter.js";
import type { ErasureRow, InstallRow, SessionRow } from "./rows.js";
import type { UsageWriter } from "./writer.js";

/** Wednesday 2026-12-02, 12:00 UTC. */
export const NOW = Date.parse("2026-12-02T12:00:00Z");
/** The Monday of {@link NOW}'s ISO week. */
export const THIS_MONDAY = "2026-11-30";
export const YESTERDAY = "2026-12-01";

export const INSTALL_ID = "3b241101-e2bb-4255-8caf-4136c566a962";
export const OTHER_INSTALL_ID = "9f0c5a4e-7d1b-4c2a-8e3f-1a2b3c4d5e6f";

/** A remote address and forwarded header that must never reach a row, a log line or a response. */
export const REMOTE_ADDRESS = "203.0.113.77";
export const FORWARDED_HEADER = `${REMOTE_ADDRESS}, 198.51.100.9`;

export function sessionReport(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    week: THIS_MONDAY,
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
    ...overrides,
  };
}

/** A race's schema 2 session report (#1883). */
export function sessionReportV2(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ...sessionReport(),
    raceEvents: { refuelStops: "1", tireStops: "none", incidents1x: "3+", incidents2x: "1-2", incidents4x: null },
    ...overrides,
  };
}

export function installReport(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    installId: INSTALL_ID,
    date: YESTERDAY,
    build: {
      pluginVersion: "3.11.0",
      channel: "stable",
      platform: "stream-deck",
      host: { name: "Stream Deck", version: "7.1.0" },
      windows: "10.0.26300",
      arch: "x64",
    },
    sim: "iracing",
    devices: [{ model: "elgato:stream-deck-plus", decks: 1 }],
    layout: [{ action: "fuel-service", mode: "add-fuel", surface: "key", contexts: 2 }],
    presses: [
      { action: "fuel-service", mode: "add-fuel", surface: "key", length: "3-6h", count: 40 },
      { action: "fuel-service", mode: "add-fuel", surface: "key", length: "no-session", count: 2 },
    ],
    dialTicks: [{ action: "black-box", mode: "-", length: "lt20m", ticks: 12 }],
    callouts: [{ callout: "pit-crew.flag-blue", length: "20-45m", count: 3 }],
    minutes: { plugin: 240, sim: 120 },
    sessions: {
      byKind: [{ kind: "race", count: 1 }],
      byScheduled: [{ scheduled: "20-45m", count: 1 }],
    },
    traits: { raceLength: "sprint", eventMix: "official", team: "solo" },
    settings: { usageDataEnabled: true, pressSoundVolume: 50 },
    actionSettings: [{ action: "fuel-service", path: "amount", value: 5, contexts: 1 }],
    bindings: { blackBoxLapTiming: "keyboard" },
    voicePack: "default::shawn",
    displayUnits: "metric",
    nativeAddons: [{ addon: "iracing", kind: "native" }],
    errors: [{ kind: "sdk-controller", count: 1 }],
    ...overrides,
  };
}

export function envelope(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { schema: 1, installReports: [installReport()], sessionReports: [sessionReport()], ...overrides };
}

/** The envelope the client sends since schema 2 (#1883). */
export function envelopeV2(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { schema: 2, installReports: [installReport()], sessionReports: [sessionReportV2()], ...overrides };
}

export function body(value: unknown): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(value));
}

export function reportRequest(overrides: Partial<UsageRequest> = {}): UsageRequest {
  return {
    method: "POST",
    path: "/api/usage/report",
    contentType: "application/json",
    rawBody: body(envelope()),
    clientKey: "client-key-1",
    ...overrides,
  };
}

export function eraseRequest(installIds: readonly string[] = [INSTALL_ID]): UsageRequest {
  return reportRequest({ path: "/api/usage/erase", rawBody: body({ schema: 1, installIds }) });
}

/** A clock the test moves by hand. */
export class FakeClock implements Clock {
  constructor(public time: number = NOW) {}

  now(): number {
    return this.time;
  }

  advance(ms: number): void {
    this.time += ms;
  }
}

/** One recorded write: which call, and the rows it carried. */
export type RecordedWrite =
  | { kind: "install"; rows: InstallRow[] }
  | { kind: "session"; rows: SessionRow[] }
  | { kind: "erasures"; rows: ErasureRow[] };

/** A writer that records every write and can be told to fail one kind. */
export class FakeWriter implements UsageWriter {
  readonly writes: RecordedWrite[] = [];
  failing = new Set<RecordedWrite["kind"]>();

  async appendInstallRows(rows: readonly InstallRow[]): Promise<void> {
    this.record({ kind: "install", rows: [...rows] });
  }

  async appendSessionRows(rows: readonly SessionRow[]): Promise<void> {
    this.record({ kind: "session", rows: [...rows] });
  }

  async appendErasures(rows: readonly ErasureRow[]): Promise<void> {
    this.record({ kind: "erasures", rows: [...rows] });
  }

  private record(write: RecordedWrite): void {
    if (this.failing.has(write.kind)) {
      const error = Object.assign(new Error(`write failed for ${REMOTE_ADDRESS}`), { code: 14 });
      throw error;
    }

    this.writes.push(write);
  }
}

export type Harness = {
  deps: HandlerDeps;
  writer: FakeWriter;
  clock: FakeClock;
  logs: RequestLog[];
};

/** Handler deps over a fake writer, a fake clock, a real in-memory limiter and a captured logger. */
export function harness(
  options: { config?: EndpointConfig; limits?: Partial<RateLimits>; randomIndex?: (bound: number) => number } = {},
): Harness {
  const writer = new FakeWriter();
  const clock = new FakeClock();
  const logs: RequestLog[] = [];

  return {
    writer,
    clock,
    logs,
    deps: {
      writer,
      clock,
      limiter: createRateLimiter({ clock, limits: options.limits }),
      config: options.config ?? { intake: "open" },
      logger: (entry) => logs.push(entry),
      randomIndex: options.randomIndex,
    },
  };
}
