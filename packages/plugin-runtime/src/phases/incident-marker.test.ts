import { _resetEventBus, initializeEventBus } from "@iracedeck/event-bus";
import { silentLogger } from "@iracedeck/logger";
import { createReplaySessionStore, type IncidentRecord, type ReplaySessionStore } from "@iracedeck/replay-store";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Core } from "../types.js";
import { initReplay } from "./replay.js";

/**
 * The marker rule through `initReplay`'s own subscription, over the REAL
 * replay store (#1854): the crossing is decided from the store's fold, so a
 * fake store would only test the fake.
 */
const mocks = vi.hoisted(() => ({
  level: { value: "off" as string },
  store: { current: null as unknown },
}));

vi.mock("@iracedeck/replay-engine", () => ({ configureReplayEngine: vi.fn() }));
vi.mock("@iracedeck/deck-iracing", () => ({ getCommands: vi.fn() }));
vi.mock("@iracedeck/deck-core", () => ({ getPluginPlatform: () => "stream-deck" }));
vi.mock("@iracedeck/settings", () => ({ getGlobalSettings: () => ({ replayIncidentMarkers: mocks.level.value }) }));
vi.mock("@iracedeck/replay-store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@iracedeck/replay-store")>()),
  initializeReplaySessionStore: () => mocks.store.current,
  resolveReplayStoreDirectory: () => "",
}));

const SUB = 86697546;

describe("incident markers (#1854)", () => {
  let directory: string;
  let store: ReplaySessionStore;
  let bus: ReturnType<typeof initializeEventBus>;
  let exitListenersBefore: Set<unknown>;

  beforeEach(() => {
    exitListenersBefore = new Set(process.listeners("exit"));
    directory = mkdtempSync(path.join(tmpdir(), "ird-incident-markers-"));
    store = createReplaySessionStore({ directory, logger: silentLogger });
    store.setActiveSession({ subSessionId: SUB, track: "", series: "", sessionStart: "" });
    mocks.store.current = store;
    bus = initializeEventBus(silentLogger);
    initReplay({
      bus,
      controller: {},
      adapter: { createLogger: () => silentLogger },
    } as unknown as Core);
  });

  afterEach(() => {
    store.flushSync();
    _resetEventBus();

    for (const listener of process.listeners("exit")) {
      if (!exitListenersBefore.has(listener)) process.removeListener("exit", listener);
    }

    rmSync(directory, { recursive: true, force: true });
  });

  function rise(overrides: Partial<IncidentRecord & { subSessionId: number }> = {}): void {
    bus.publish({
      event: "replay.incident",
      timestamp: 0,
      telemetry: null,
      data: {
        subSessionId: SUB,
        sessionNum: 2,
        sessionUniqueId: 3,
        carIdx: 7,
        carNumberRaw: 2,
        frame: 40_000,
        sessionTimeMs: 666_000,
        delta: 1,
        source: "telemetry",
        ...overrides,
      },
    });
  }

  const marker = (incidentCount: number, frame = 39_700, sessionTimeMs = 661_000) => ({
    frame,
    sessionNum: 2,
    sessionTimeMs,
    origin: "incident",
    incidentCount,
  });

  it.each([
    ["1x", 1],
    ["2x", 2],
    ["4x", 4],
  ])("at %s, an incident of that size gets one marker five seconds before it", (level, delta) => {
    mocks.level.value = level;
    rise({ delta });

    expect(store.markers.list()).toEqual([marker(delta)]);
  });

  it.each([
    ["2x", 1],
    ["4x", 1],
    ["4x", 2],
  ])("at %s, an incident of %i adds nothing but is still recorded", (level, delta) => {
    mocks.level.value = level;
    rise({ delta });

    expect(store.markers.list()).toEqual([]);
    expect(store.incidents.list()).toMatchObject({ hit: true, incidents: [{ delta }] });
  });

  it("a level marks anything larger too", () => {
    mocks.level.value = "1x";
    rise({ delta: 4 });

    expect(store.markers.list()).toEqual([marker(4)]);
  });

  it("the rise that crosses the level adds the marker, at the incident's first frame", () => {
    mocks.level.value = "2x";
    rise();
    expect(store.markers.list()).toEqual([]);

    rise({ frame: 40_240, sessionTimeMs: 670_000 });
    expect(store.markers.list()).toEqual([marker(2)]);
  });

  it("a later rise of the same incident adds nothing, not even after the marker was deleted", () => {
    mocks.level.value = "2x";
    rise({ delta: 2 });
    rise({ frame: 40_200, delta: 2 });
    expect(store.markers.list()).toEqual([marker(2)]);

    store.markers.deleteNearest(39_700);
    rise({ frame: 40_400, delta: 4 });

    expect(store.markers.list()).toEqual([]);
  });

  it("the frame and the time stop at the start of the recording", () => {
    mocks.level.value = "1x";
    rise({ frame: 120, sessionTimeMs: 2_000 });

    expect(store.markers.list()).toEqual([marker(1, 0, 0)]);
  });

  it("another car's incident is never marked", () => {
    mocks.level.value = "1x";
    rise({ carIdx: 12, carNumberRaw: 44, delta: 4, source: "sessionInfo" });

    expect(store.markers.list()).toEqual([]);
  });

  it("another session's incident is never marked", () => {
    mocks.level.value = "1x";
    rise({ subSessionId: SUB + 1, delta: 4 });

    expect(store.markers.list()).toEqual([]);
  });

  it("off marks nothing, and a change of level applies to the next incident", () => {
    mocks.level.value = "off";
    rise({ delta: 4 });
    expect(store.markers.list()).toEqual([]);

    mocks.level.value = "2x";
    rise({ frame: 50_000, sessionTimeMs: 800_000, delta: 2 });

    expect(store.markers.list()).toEqual([marker(2, 49_700, 795_000)]);
  });

  it("offline, the marker lives in the in-memory record", () => {
    mocks.level.value = "1x";
    store.setActiveSession({ subSessionId: 0, track: "", series: "", sessionStart: "" });
    rise({ subSessionId: 0 });

    expect(store.markers.list({ subSessionId: 0 })).toEqual([marker(1)]);
  });
});
