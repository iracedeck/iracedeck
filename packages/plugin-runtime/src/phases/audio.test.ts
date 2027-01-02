import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { pluginAudioSessionIdentity } from "../audio-session-identity.js";
import { cleanupTempBinDirs, createHost } from "../test-support/fake-host.js";
import { createFakeProduct, createFakeRaceEngineer } from "../test-support/fake-product.js";
import { callLog, implement, resetRecorder } from "../test-support/recorder.js";
import { initAudio } from "./audio.js";
import { initCore } from "./core.js";

vi.mock("@iracedeck/deck-core", async (io) => (await import("../test-support/module-mocks.js")).recordedModule(io));
vi.mock("@iracedeck/diagnostics", async (io) => (await import("../test-support/module-mocks.js")).recordedModule(io));
vi.mock("@iracedeck/settings", async (io) => (await import("../test-support/module-mocks.js")).recordedModule(io));
vi.mock("@iracedeck/event-bus", async (io) => (await import("../test-support/module-mocks.js")).recordedModule(io));
vi.mock("@iracedeck/audio-service", async (io) => (await import("../test-support/module-mocks.js")).recordedModule(io));
vi.mock("@iracedeck/audio-scenarios", async (io) =>
  (await import("../test-support/module-mocks.js")).recordedModule(io),
);
vi.mock("@iracedeck/audio-native", async (io) => (await import("../test-support/module-mocks.js")).recordedModule(io));
vi.mock("@iracedeck/rasterizer", async () => (await import("../test-support/module-mocks.js")).rasterizerMock());
vi.mock("../smart-app-control.js", async () => (await import("../test-support/module-mocks.js")).smartAppControlMock());

describe("initAudio", () => {
  beforeEach(() => resetRecorder());
  afterAll(() => cleanupTempBinDirs());

  it("starts audio, registers the two gate listeners, then applies the audio state once", () => {
    const core = initCore(createHost(), createFakeProduct());
    callLog.length = 0;

    initAudio(core, createFakeRaceEngineer());

    expect(callLog.filter((n) => n !== "getAudio")).toEqual([
      "new AudioNative",
      "initializeAudio",
      "getAudio().init",
      "onGlobalSettingsChange",
      "onGlobalSettingsChange",
      "raceEngineer.applyAudioState",
    ]);
  });

  it("roots audio at <plugin>/assets/audio and hands back the gate sync's arming", () => {
    const roots: unknown[] = [];
    implement("initializeAudio", (_logger, _native, rootDirs) => roots.push(rootDirs));
    const host = createHost();

    const raceEngineer = createFakeRaceEngineer();

    const audio = initAudio(initCore(host, createFakeProduct()), raceEngineer);

    expect(roots).toEqual([[join(host.binDir, "..", "assets", "audio")]]);
    expect(audio.rootDir).toBe(join(host.binDir, "..", "assets", "audio"));
    expect(audio.featureGates?.arm).toBe(raceEngineer.armFeatureGateSync);
  });

  it("names the plugin's Volume Mixer session from its own bin dir (#1253)", () => {
    const identities: unknown[] = [];
    implement("initializeAudio", (_logger, _native, _rootDirs, identity) => identities.push(identity));
    const host = createHost();

    initAudio(initCore(host, createFakeProduct()), createFakeRaceEngineer());

    expect(identities).toEqual([pluginAudioSessionIdentity(host.binDir)]);
    expect(identities[0]).toMatchObject({ displayName: "iRaceDeck" });
  });

  it("creates its loggers under the Audio and FeatureGates scopes", () => {
    const host = createHost();
    const core = initCore(host, createFakeProduct());
    host.adapter.scopes.length = 0;

    initAudio(core, createFakeRaceEngineer());

    expect(host.adapter.scopes).toEqual(["Audio", "FeatureGates"]);
  });

  it("registers the audio-state listener first and the gate-sync listener second", () => {
    const listeners: (() => void)[] = [];
    const gateLoggers: unknown[] = [];
    const core = initCore(createHost(), createFakeProduct());
    implement("onGlobalSettingsChange", (listener) => listeners.push(listener as () => void));
    implement("raceEngineer.syncFeatureGates", (logger) => gateLoggers.push(logger));

    const audio = initAudio(core, createFakeRaceEngineer());
    expect(listeners).toHaveLength(2);

    callLog.length = 0;
    listeners[0]();
    expect(callLog).toEqual(["raceEngineer.applyAudioState"]);

    callLog.length = 0;
    listeners[1]();
    expect(callLog).toEqual(["raceEngineer.syncFeatureGates"]);
    expect(gateLoggers).toEqual([audio.featureGates?.logger]);
  });

  it("starts audio alone for a product without a Race Engineer: no gate listener, no gates (#2293)", () => {
    const core = initCore(createHost(), createFakeProduct());
    callLog.length = 0;

    const audio = initAudio(core, undefined);

    expect(callLog.filter((n) => n !== "getAudio")).toEqual(["new AudioNative", "initializeAudio", "getAudio().init"]);
    expect(audio.featureGates).toBeUndefined();
  });
});
