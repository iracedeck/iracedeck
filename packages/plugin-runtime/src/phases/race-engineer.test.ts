import { silentLogger } from "@iracedeck/logger";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { cleanupTempBinDirs, createHost } from "../test-support/fake-host.js";
import { createFakeProduct, createFakeRaceEngineer } from "../test-support/fake-product.js";
import { callLog, implement, resetRecorder } from "../test-support/recorder.js";
import type { StartedEngineer } from "../types.js";
import { initAudio } from "./audio.js";
import { initCore } from "./core.js";
import { initRaceEngineer } from "./race-engineer.js";
import { initVoicePacks } from "./voice-packs.js";

vi.mock("@iracedeck/deck-core", async (io) => (await import("../test-support/module-mocks.js")).recordedModule(io));
vi.mock("@iracedeck/diagnostics", async (io) => (await import("../test-support/module-mocks.js")).recordedModule(io));
vi.mock("@iracedeck/settings-window", async (io) =>
  (await import("../test-support/module-mocks.js")).recordedModule(io),
);
vi.mock("@iracedeck/settings", async (io) => (await import("../test-support/module-mocks.js")).recordedModule(io));
vi.mock("@iracedeck/voice-packs", async (io) => (await import("../test-support/module-mocks.js")).recordedModule(io));
vi.mock("@iracedeck/event-bus", async (io) => (await import("../test-support/module-mocks.js")).recordedModule(io));
vi.mock("@iracedeck/audio-service", async (io) => (await import("../test-support/module-mocks.js")).recordedModule(io));
vi.mock("@iracedeck/audio-scenarios", async (io) =>
  (await import("../test-support/module-mocks.js")).recordedModule(io),
);
vi.mock("@iracedeck/audio-native", async (io) => (await import("../test-support/module-mocks.js")).recordedModule(io));
vi.mock("@iracedeck/rasterizer", async () => (await import("../test-support/module-mocks.js")).rasterizerMock());
vi.mock("../smart-app-control.js", async () => (await import("../test-support/module-mocks.js")).smartAppControlMock());

function phases() {
  const host = createHost();
  const core = initCore(host, createFakeProduct());
  const raceEngineer = createFakeRaceEngineer();
  const engineer: StartedEngineer = { module: raceEngineer, runtime: { name: "runtime" } };
  const audio = initAudio(core, raceEngineer);
  const voicePacks = initVoicePacks(core, audio, raceEngineer);

  return { host, core, engineer, audio, voicePacks };
}

describe("initRaceEngineer", () => {
  beforeEach(() => resetRecorder());
  afterAll(() => cleanupTempBinDirs());

  it("constructs the engine, wires the Race Engineer, then hands over the scripts — in that order", () => {
    const { core, engineer, audio, voicePacks } = phases();
    callLog.length = 0;

    initRaceEngineer(core, engineer, audio, voicePacks);

    expect(
      callLog.filter((n) =>
        ["initializeAudioScenarios", "raceEngineer.wire", "getScenarioEngine().setScripts"].includes(n),
      ),
    ).toEqual(["initializeAudioScenarios", "raceEngineer.wire", "getScenarioEngine().setScripts"]);
  });

  it("gives the wiring the bus, the RaceEngineer logger, the sim, the voice-pack state and no overrides", () => {
    const seen: { bus: unknown; deps: Record<string, unknown> }[] = [];
    implement("raceEngineer.wire", (bus, deps) => seen.push({ bus, deps: deps as Record<string, unknown> }));
    const { core, engineer, audio, voicePacks } = phases();
    const raceEngineerLogger = { ...silentLogger };
    const createLogger = vi
      .spyOn(core.adapter, "createLogger")
      .mockImplementation((scope) => (scope === "RaceEngineer" ? raceEngineerLogger : silentLogger));

    initRaceEngineer(core, engineer, audio, voicePacks);

    expect(createLogger).toHaveBeenCalledWith("RaceEngineer");
    expect(seen).toHaveLength(1);
    expect(seen[0].bus).toBe(core.bus);
    expect(Object.keys(seen[0].deps).sort(), "no overrides key at all").toEqual([
      "logger",
      "sim",
      "trafficRejoin",
      "voice",
    ]);
    // A config.json carrying no flags keeps the rejoin lines silent (#1113).
    expect(seen[0].deps.trafficRejoin).toBe(false);
    expect(seen[0].deps.logger).toBe(raceEngineerLogger);
    expect(seen[0].deps.sim).toBe(engineer.runtime);
    expect(seen[0].deps.voice, "the live state object, not a copy of its list").toBe(voicePacks.state);
  });

  it.each([
    [{ trafficRejoin: true }, true],
    [{ trafficRejoin: false }, false],
    [{}, false],
  ])("hands the wiring the build's trafficRejoin flag: %o carries the rejoin lines = %s (#1113)", (features, on) => {
    const seen: Record<string, unknown>[] = [];
    implement("raceEngineer.wire", (_bus, deps) => seen.push(deps as Record<string, unknown>));
    const { core, engineer, audio, voicePacks } = phases();

    initRaceEngineer({ ...core, features }, engineer, audio, voicePacks);

    expect(seen[0].trafficRejoin).toBe(on);
  });

  it("builds the AudioScenarios and RaceEngineer loggers, in that order", () => {
    const { host, core, engineer, audio, voicePacks } = phases();
    host.adapter.scopes.length = 0;

    initRaceEngineer(core, engineer, audio, voicePacks);

    expect(host.adapter.scopes).toEqual(["AudioScenarios", "RaceEngineer"]);
  });

  it("gives the engine the bus, the active manifest, and a voice resolver that reads the live voice list", () => {
    const args: unknown[][] = [];
    implement("initializeAudioScenarios", (...a) => args.push(a));
    implement("resolveActiveRaceEngineerVoice", (voices) => voices);
    const { core, engineer, audio, voicePacks } = phases();

    initRaceEngineer(core, engineer, audio, voicePacks);

    expect(args).toHaveLength(1);
    const [bus, , manifest, , getActiveVoice, getFrameOptions] = args[0];
    expect(bus).toBe(core.bus);
    expect(manifest).toBe(voicePacks.state.activeManifest);
    expect(typeof getFrameOptions).toBe("function");

    // A rescan replaces the list on the state object; the resolver must see the new one.
    const rescanned = ["pack::voice"];
    voicePacks.state.raceEngineerVoices = rescanned;
    expect((getActiveVoice as () => unknown)()).toBe(rescanned);
  });

  it("hands the engine the scripts the startup scan stored", () => {
    const handed: unknown[] = [];
    implement("getScenarioEngine().setScripts", (scripts) => handed.push(scripts));
    const { core, engineer, audio, voicePacks } = phases();

    initRaceEngineer(core, engineer, audio, voicePacks);

    expect(handed).toHaveLength(1);
    expect(handed[0]).toBe(voicePacks.state.activeScripts);
  });
});
