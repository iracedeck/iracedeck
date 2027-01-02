import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { PluginProduct } from "./product.js";
import { startPlugin } from "./start-plugin.js";
import { cleanupTempBinDirs, createHost } from "./test-support/fake-host.js";
import { createFakeProduct, FAKE_ACTION_UUIDS } from "./test-support/fake-product.js";
import { callLog, implement, resetRecorder } from "./test-support/recorder.js";

vi.mock("@iracedeck/deck-core", async (io) => (await import("./test-support/module-mocks.js")).recordedModule(io));
vi.mock("@iracedeck/diagnostics", async (io) => (await import("./test-support/module-mocks.js")).recordedModule(io));
vi.mock("@iracedeck/settings-window", async (io) =>
  (await import("./test-support/module-mocks.js")).recordedModule(io),
);
vi.mock("@iracedeck/replay-store", async (io) => (await import("./test-support/module-mocks.js")).recordedModule(io));
vi.mock("@iracedeck/track-store", async (io) => (await import("./test-support/module-mocks.js")).recordedModule(io));
vi.mock("@iracedeck/app-updates", async (io) => (await import("./test-support/module-mocks.js")).recordedModule(io));
vi.mock("@iracedeck/voice-packs", async (io) => (await import("./test-support/module-mocks.js")).recordedModule(io));
vi.mock("@iracedeck/settings", async (io) => (await import("./test-support/module-mocks.js")).recordedModule(io));
vi.mock("@iracedeck/event-bus", async (io) => (await import("./test-support/module-mocks.js")).recordedModule(io));
vi.mock("@iracedeck/audio-feedback", async (io) => (await import("./test-support/module-mocks.js")).recordedModule(io));
vi.mock("@iracedeck/audio-service", async (io) => (await import("./test-support/module-mocks.js")).recordedModule(io));
vi.mock("@iracedeck/audio-scenarios", async (io) =>
  (await import("./test-support/module-mocks.js")).recordedModule(io),
);
vi.mock("@iracedeck/audio-native", async (io) => (await import("./test-support/module-mocks.js")).recordedModule(io));
vi.mock("@iracedeck/usage-data", async (io) => (await import("./test-support/module-mocks.js")).recordedModule(io));
vi.mock("@iracedeck/rasterizer", async () => (await import("./test-support/module-mocks.js")).rasterizerMock());
vi.mock("./smart-app-control.js", async () => (await import("./test-support/module-mocks.js")).smartAppControlMock());

/** What only a Race Engineer or a replay may start, as the recorder names it. */
const RACE_ENGINEER_CALLS =
  /^(raceEngineer\.|createVoicePack|initializeAudioScenarios|getScenarioEngine|running\.createEngineerRuntime)/;
const REPLAY_CALLS = /^(replay\.|initializeReplaySessionStore|resolveReplayStoreDirectory)/;

const callsOf = (pattern: RegExp): string[] => callLog.filter((name) => pattern.test(name));

/** The fake product with only the optional parts asked for. */
function productWith({ raceEngineer, replay }: { raceEngineer: boolean; replay: boolean }): PluginProduct {
  const full = createFakeProduct();

  return {
    sim: full.sim,
    actions: full.actions,
    ...(raceEngineer ? { raceEngineer: full.raceEngineer } : {}),
    ...(replay ? { replay: full.replay } : {}),
  };
}

describe("startPlugin with a sim of its own (#2293)", () => {
  beforeEach(() => {
    resetRecorder();
    implement("getGlobalSettings", () => ({}));
    vi.stubGlobal("__FEATURE_PNG_RASTERIZATION__", true);
    // The settings phase registers two exit flushes; keep them off the test worker.
    vi.spyOn(process, "on").mockReturnValue(process);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
  afterAll(() => cleanupTempBinDirs());

  it.each([
    { raceEngineer: false, replay: false },
    { raceEngineer: true, replay: false },
    { raceEngineer: false, replay: true },
    { raceEngineer: true, replay: true },
  ])("starts with raceEngineer: $raceEngineer, replay: $replay, and only what belongs to them", (parts) => {
    const host = createHost();

    startPlugin(host, productWith(parts));

    expect(host.adapter.registered).toEqual([...FAKE_ACTION_UUIDS]);
    expect(callLog.at(-1)).toBe("adapter.connect");
    expect(callLog).toEqual(
      expect.arrayContaining(["sim.connect", "sim.watchProcess", "initializeAudio", "initPressSounds"]),
    );
    // The sim's own subscribers start in its order, whatever else the product has.
    expect(callsOf(/^running\.subscribers\./)).toEqual([
      "running.subscribers.first.start",
      "running.subscribers.second.start",
    ]);

    if (parts.raceEngineer) {
      expect(callLog).toEqual(
        expect.arrayContaining(["raceEngineer.wire", "initializeAudioScenarios", "createVoicePackInstaller"]),
      );
    } else {
      expect(callsOf(RACE_ENGINEER_CALLS)).toEqual([]);
    }

    if (parts.replay) expect(callLog).toContain("replay.configure");
    else expect(callsOf(REPLAY_CALLS)).toEqual([]);
  });
});
