import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createFakeReplay } from "../test-support/fake-product.js";
import { callLog, implement, resetRecorder } from "../test-support/recorder.js";
import type { Core } from "../types.js";
import { initReplay } from "./replay.js";

vi.mock("@iracedeck/deck-core", async (io) => (await import("../test-support/module-mocks.js")).recordedModule(io));
vi.mock("@iracedeck/replay-store", async (io) => (await import("../test-support/module-mocks.js")).recordedModule(io));

vi.mock("@iracedeck/settings", () => ({ getGlobalSettings: () => ({}) }));

function fakeCore() {
  const logger = { name: "replay engine logger" };
  const createLogger = vi.fn(() => logger);
  const handlers = new Map<string, (ev: { data: unknown }) => void>();
  const bus = {
    subscribe: (name: string, handler: (ev: { data: unknown }) => void) => handlers.set(name, handler),
  };
  const core = { bus, adapter: { createLogger } } as unknown as Core;

  return { core, createLogger, logger, handlers };
}

describe("initReplay (#1467)", () => {
  let exitListenersBefore: Set<unknown>;

  beforeEach(() => {
    vi.clearAllMocks();
    resetRecorder();
    exitListenersBefore = new Set(process.listeners("exit"));
  });

  afterEach(() => {
    for (const listener of process.listeners("exit")) {
      if (!exitListenersBefore.has(listener)) process.removeListener("exit", listener);
    }
  });

  it("lets the product configure its replay engine before the store is built, with loggers of the adapter's (#2293)", () => {
    const { core, createLogger, logger } = fakeCore();
    const scoped: unknown[] = [];
    implement("replay.configure", (create) => scoped.push((create as (scope: string) => unknown)("ReplayEngine")));

    initReplay(core, createFakeReplay());

    expect(callLog.filter((n) => ["replay.configure", "initializeReplaySessionStore"].includes(n))).toEqual([
      "replay.configure",
      "initializeReplaySessionStore",
    ]);
    expect(createLogger).toHaveBeenCalledWith("ReplayEngine");
    expect(scoped).toEqual([logger]);
  });

  it("creates the replay store, flushes it on exit and hands each replay record event to its section (#1203, #1354, #1426)", () => {
    const store = {
      laps: {
        recordLapStart: () => callLog.push("laps.recordLapStart"),
        recordLapTime: () => callLog.push("laps.recordLapTime"),
      },
      greens: { record: () => callLog.push("greens.record") },
      sessions: { record: () => callLog.push("sessions.record") },
      incidents: {
        record: () => {
          callLog.push("incidents.record");

          return null;
        },
      },
      flushSync: () => callLog.push("flushSync"),
    };
    implement("initializeReplaySessionStore", () => store);
    const { core, handlers } = fakeCore();

    const replay = initReplay(core, createFakeReplay());

    expect(replay).toEqual({ replayStore: store });

    for (const [event, call] of [
      ["replay.lapStarted", "laps.recordLapStart"],
      ["replay.lapTimed", "laps.recordLapTime"],
      ["replay.greenFlag", "greens.record"],
      ["replay.sessionStarted", "sessions.record"],
      ["replay.incident", "incidents.record"],
    ]) {
      callLog.length = 0;
      handlers.get(event)?.({ data: {} });

      expect(callLog, event).toEqual([call]);
    }

    // The exit flush: one new "exit" listener, and it flushes the store synchronously.
    const added = process.listeners("exit").filter((l) => !exitListenersBefore.has(l));
    expect(added).toHaveLength(1);
    callLog.length = 0;
    (added[0] as () => void)();
    expect(callLog).toEqual(["flushSync"]);
  });
});
