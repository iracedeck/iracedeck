import { raceEngineerStateHeadline, readRaceEngineerState } from "@iracedeck/audio-scenarios/pit-crew";
import { _resetStateSections, collectStateSections, PLUGIN_STATE_SCHEMA } from "@iracedeck/diagnostics";
import { silentLogger } from "@iracedeck/logger";
import {
  _resetGlobalSettings,
  createMemorySettingsStore,
  getGlobalSettings,
  initGlobalSettings,
  isSettingsStoreReady,
  SETTINGS_CHANNEL_KEY,
  type SettingsHost,
  updateGlobalSettings,
} from "@iracedeck/settings";
import { arch, release } from "node:os";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { readBuildInfo } from "./build-info.js";
import type { NativeAddonStatuses, NativeLoadCauses } from "./native-addons.js";
import type { SimModule } from "./product.js";
import { registerStateSections } from "./state-sections.js";
import { createFakeSim } from "./test-support/fake-product.js";
import type { Core } from "./types.js";

// Everything the sections read is REAL here except the deck host's side and the
// sim's: the registry and its encoder (`@iracedeck/diagnostics`), the settings
// cache and its snapshot filter (`@iracedeck/settings`) and the Race Engineer's
// reader. What this file proves is a property of them wired together — what the
// collected output holds — so a recorded stub in any of those seats would prove
// nothing. deck-core is stubbed because its answers come from the deck host
// (`config.json`) and from the sim it is connected to.
const { deck, isConnected } = vi.hoisted(() => {
  const deck = {
    pluginVersion: "9.8.7-test",
    platform: "stream-deck",
    simConnected: false,
    simRunning: false,
    elevationMismatch: false,
  };

  return { deck, isConnected: vi.fn(() => deck.simConnected) };
});

vi.mock("@iracedeck/deck-core", () => ({
  getPluginVersion: () => deck.pluginVersion,
  getPluginPlatform: () => deck.platform,
  getSimConnection: () => ({ isConnected }),
}));

const TOKEN = "tok-SECRET-1387";
const PORT = 49152;

/** The two paths `Core` carries. Each holds the Windows user name, which is why no section may report one. */
const BIN_DIR =
  "C:\\Users\\someone\\AppData\\Roaming\\Elgato\\StreamDeck\\Plugins\\com.iracedeck.sd.core.sdPlugin\\bin";
const LOG_PATH = "C:\\Users\\someone\\AppData\\Roaming\\Elgato\\StreamDeck\\logs\\com.iracedeck.sd.core.0.log";

/** A sim that has not started, with a state section of its own, as `SimModule.stateSection` asks. */
const SIM: SimModule = {
  ...createFakeSim(),
  process: {
    onStarted: () => () => undefined,
    onExited: () => () => undefined,
    isRunning: () => deck.simRunning,
    hasElevationMismatch: () => deck.elevationMismatch,
  },
  stateSection: { read: () => ({ initialized: false }), headline: () => [["Sim state", "not initialized"]] },
};

/** The Race Engineer's real reader, the one iRacing's product registers. */
const RACE_ENGINEER = {
  stateSection: {
    read: readRaceEngineerState,
    headline: (state: unknown) => raceEngineerStateHeadline(state as ReturnType<typeof readRaceEngineerState>),
  },
};

/** A fixed clock, so no assertion on the output's text can meet a digit run of `Date.now()`. */
const NOW = 1_700_000_000_000;

/** A deck host that never answers: the memory store is the only source of settings. */
const settingsHost: SettingsHost = {
  onDidReceiveGlobalSettings: () => {},
  getGlobalSettings: () => {},
  setGlobalSettings: () => {},
};

const tick = () => new Promise((r) => setTimeout(r, 0));

/** Starts the real settings cache over a memory store holding `stored`, and waits for the load. */
async function startSettingsWith(stored: Record<string, unknown>): Promise<void> {
  initGlobalSettings(settingsHost, silentLogger, createMemorySettingsStore(stored));
  await tick();
  expect(isSettingsStoreReady()).toBe(true);
}

/** Both addons and the rasterizer loaded natively: the healthy install. */
const NATIVE_ADDONS: NativeAddonStatuses = {
  sim: { kind: "native" },
  audio: { kind: "native" },
  rasterizer: { kind: "native" },
};

/** The healthy install's snapshot view. */
const NATIVE_ADDONS_VIEW = { fakesim: { kind: "native" }, audio: { kind: "native" }, rasterizer: { kind: "native" } };

/** The deck host the adapter reports (#1678); the `environment` section carries it. */
const ADAPTER = { hostApplication: { name: "Stream Deck", version: "7.1.0" } };

/** A `Core` with the fake sim, and whose paths are real-looking Windows ones. */
function createCore(nativeAddons: NativeAddonStatuses = NATIVE_ADDONS, causes: NativeLoadCauses = {}): Core {
  return {
    adapter: ADAPTER,
    binDir: BIN_DIR,
    logLocation: { kind: "file", path: LOG_PATH },
    sim: SIM,
    nativeAddons,
    nativeLoadDiagnosis: { textCauses: causes, causes, settled: new Promise(() => undefined) },
  } as unknown as Core;
}

const collect = () => collectStateSections(silentLogger, () => NOW);

describe("registerStateSections (#1387)", () => {
  beforeEach(() => {
    isConnected.mockClear();
    _resetStateSections();
    _resetGlobalSettings();
    deck.pluginVersion = "9.8.7-test";
    deck.platform = "stream-deck";
    deck.simRunning = false;
    deck.elevationMismatch = false;
    deck.simConnected = false;
  });

  afterEach(() => {
    _resetStateSections();
    _resetGlobalSettings();
  });

  describe("the sections", () => {
    it("registers environment, settings, sim and raceEngineer, in the order the file lists them", () => {
      registerStateSections(createCore(), RACE_ENGINEER);

      const { state, failed } = collect();

      expect(Object.keys(state)).toEqual(["schema", "collectedAt", "environment", "settings", "sim", "raceEngineer"]);
      expect(state.schema).toBe(PLUGIN_STATE_SCHEMA);
      expect(state.collectedAt).toBe(NOW);
      expect(failed).toEqual([]);
    });

    it("throws when called a second time: the registry's one-owner rule reaches the caller", () => {
      registerStateSections(createCore(), RACE_ENGINEER);

      expect(() => registerStateSections(createCore(), RACE_ENGINEER)).toThrow(/"environment" is already registered/);
    });

    it("reads nothing at registration", () => {
      registerStateSections(createCore(), RACE_ENGINEER);

      expect(isConnected).not.toHaveBeenCalled();

      // Positive control: the same spy is what a collection calls.
      collect();
      expect(isConnected).toHaveBeenCalledTimes(1);
    });
  });

  it("leaves the raceEngineer section out for a product without a Race Engineer (#2293)", () => {
    registerStateSections(createCore(), undefined);

    expect(Object.keys(collect().state)).toEqual(["schema", "collectedAt", "environment", "settings", "sim"]);
  });

  describe("environment", () => {
    it("reports the plugin version, the deck host, Node, the three sim-side answers and the settings store", () => {
      registerStateSections(createCore(), RACE_ENGINEER);

      expect(collect().state.environment).toEqual({
        pluginVersion: "9.8.7-test",
        host: "stream-deck",
        node: process.version,
        hostApplication: { name: "Stream Deck", version: "7.1.0" },
        windows: release(),
        arch: arch(),
        simConnected: false,
        simRunning: false,
        elevationMismatch: false,
        settingsStoreReady: false,
        settingsStoreSource: null,
        nativeAddons: NATIVE_ADDONS_VIEW,
      });
    });

    // #1678: the snapshot and the log's `Build:` line read one function, so a
    // log and a snapshot from the same run can never name different builds.
    it("carries the same build facts readBuildInfo returns", () => {
      registerStateSections(createCore(), RACE_ENGINEER);

      const build = readBuildInfo(ADAPTER);

      expect(collect().state.environment).toMatchObject({
        pluginVersion: build.pluginVersion,
        host: build.platform,
        node: build.node,
        hostApplication: build.hostApplication,
        windows: build.windows,
        arch: build.arch,
      });
    });

    it("reports a null host application for an adapter that names no host, keeping the key", () => {
      registerStateSections(
        { ...createCore(), adapter: { hostApplication: undefined } } as unknown as Core,
        RACE_ENGINEER,
      );

      const environment = collect().state.environment as Record<string, unknown>;

      expect(environment).toHaveProperty("hostApplication", null);
      // Positive control: the section is the real one, not an error entry.
      expect(environment.pluginVersion).toBe("9.8.7-test");
    });

    it("keeps a host application whose version is null", () => {
      registerStateSections(
        {
          ...createCore(),
          adapter: { hostApplication: { name: "UlanziStudio", version: null } },
        } as unknown as Core,
        RACE_ENGINEER,
      );

      expect(collect().state.environment).toMatchObject({ hostApplication: { name: "UlanziStudio", version: null } });
    });

    // #1373: a snapshot from a broken install says why its telemetry is empty.
    it("records each native addon's load kind, and a mock's reason", () => {
      registerStateSections(
        createCore({
          sim: { kind: "mock", reason: "forced" },
          audio: { kind: "mock", reason: "platform" },
          rasterizer: { kind: "disabled" },
        }),
        RACE_ENGINEER,
      );

      expect(collect().state.environment).toMatchObject({
        nativeAddons: {
          fakesim: { kind: "mock", reason: "forced" },
          audio: { kind: "mock", reason: "platform" },
          rasterizer: { kind: "disabled" },
        },
      });
    });

    it("records a failed load by its kind and cause alone: the load error names the .node path (#1694)", () => {
      const error = `${BIN_DIR}\\fakesim_native.node is not a valid Win32 application.`;
      registerStateSections(
        createCore(
          {
            sim: { kind: "load-failed", error },
            audio: { kind: "native" },
            rasterizer: { kind: "load-failed", error },
          },
          { sim: "application-control", rasterizer: "other" },
        ),
        RACE_ENGINEER,
      );

      const collected = collect();

      // toEqual, not toMatchObject: the failed entry holds its kind and cause and nothing else.
      expect((collected.state.environment as Record<string, unknown>).nativeAddons).toEqual({
        fakesim: { kind: "load-failed", cause: "application-control" },
        audio: { kind: "native" },
        rasterizer: { kind: "load-failed", cause: "other" },
      });
      const json = JSON.stringify(collected);

      expect(json).not.toContain("not a valid Win32 application");
      expect(json).not.toContain("someone");
    });

    it("records a failed load's cause as pending while the diagnosis is out (#1694)", () => {
      registerStateSections(
        {
          ...createCore({ ...NATIVE_ADDONS, audio: { kind: "load-failed", error: "quarantined" } }),
          nativeLoadDiagnosis: { textCauses: {}, causes: undefined, settled: new Promise(() => undefined) },
        },
        RACE_ENGINEER,
      );

      expect((collect().state.environment as Record<string, unknown>).nativeAddons).toEqual({
        ...NATIVE_ADDONS_VIEW,
        audio: { kind: "load-failed", cause: "pending" },
      });
    });

    it("leads the Markdown report with the plugin version and the deck host", () => {
      registerStateSections(createCore(), RACE_ENGINEER);

      expect(collect().headline.slice(0, 2)).toEqual([
        ["Plugin version", "9.8.7-test"],
        ["Deck host", "stream-deck"],
      ]);
    });

    // The sim starts and connects and the settings load long after
    // `initCore` registered the reader, so a value captured at registration
    // would describe startup rather than the press.
    it("is read at the press, not at registration", async () => {
      registerStateSections(createCore(), RACE_ENGINEER);
      const before = collect().state.environment;

      deck.pluginVersion = "9.9.0-later";
      deck.platform = "mirabox";
      deck.simRunning = true;
      deck.elevationMismatch = true;
      deck.simConnected = true;
      await startSettingsWith({ driverName: "nick" });

      expect(before).toMatchObject({ simConnected: false, simRunning: false, settingsStoreReady: false });
      expect(collect().state.environment).toEqual({
        pluginVersion: "9.9.0-later",
        host: "mirabox",
        node: process.version,
        hostApplication: { name: "Stream Deck", version: "7.1.0" },
        windows: release(),
        arch: arch(),
        simConnected: true,
        simRunning: true,
        elevationMismatch: true,
        settingsStoreReady: true,
        settingsStoreSource: "file",
        nativeAddons: NATIVE_ADDONS_VIEW,
      });
    });

    // The settings section alone cannot tell a user on the defaults from a
    // press before the store loaded: both read as the schema defaults.
    it("tells a store that has not loaded yet from one that has", async () => {
      registerStateSections(createCore(), RACE_ENGINEER);
      initGlobalSettings(settingsHost, silentLogger, createMemorySettingsStore({ driverName: "nick" }));

      expect(collect().state.environment).toMatchObject({ settingsStoreReady: false, settingsStoreSource: null });

      await tick();

      expect(collect().state.environment).toMatchObject({ settingsStoreReady: true, settingsStoreSource: "file" });
    });

    it("holds no file path: no backslash and no drive letter in any value, and neither of the core's paths", async () => {
      await startSettingsWith({});
      deck.simRunning = true;
      deck.simConnected = true;
      registerStateSections(createCore(), RACE_ENGINEER);

      const collected = collect();
      const environment = collected.state.environment as Record<string, unknown>;

      // Positive control: the section is the real one, not an error entry with nothing to find.
      expect(environment.pluginVersion).toBe("9.8.7-test");

      for (const [key, value] of Object.entries(environment)) {
        const text = JSON.stringify(value);

        expect(text, key).not.toContain("\\");
        expect(text, key).not.toMatch(/[A-Za-z]:[\\/]/);
      }

      // And nothing else in the output carries the plugin's own directories.
      const json = JSON.stringify(collected);

      expect(json).not.toContain(JSON.stringify(BIN_DIR).slice(1, -1));
      expect(json).not.toContain(JSON.stringify(LOG_PATH).slice(1, -1));
      expect(json).not.toContain("someone");
    });
  });

  // Review Focus 3: the settings-server token must not reach the file by ANY
  // route, so these read the whole collected output, headline rows included,
  // not the settings section.
  describe("the settings-server token", () => {
    it("is nowhere in the collected output when the stored settings carried the channel", async () => {
      await startSettingsWith({ [SETTINGS_CHANNEL_KEY]: { port: PORT, token: TOKEN }, driverName: "nick" });
      // Not vacuous: the cache the sections read really holds the secret.
      expect(JSON.stringify(getGlobalSettings())).toContain(TOKEN);
      registerStateSections(createCore(), RACE_ENGINEER);

      const collected = collect();
      const json = JSON.stringify(collected);

      expect(json).not.toContain(TOKEN);
      expect(json).not.toContain(SETTINGS_CHANNEL_KEY);
      expect(json).not.toContain(String(PORT));
      // Positive control: the settings section did read that cache, and no section failed its way out.
      expect((collected.state.settings as Record<string, unknown>).driverName).toBe("nick");
      expect(collected.failed).toEqual([]);
    });

    it("is nowhere in the collected output when the channel was published during the run", async () => {
      await startSettingsWith({ driverName: "nick" });
      registerStateSections(createCore(), RACE_ENGINEER);
      updateGlobalSettings({ [SETTINGS_CHANNEL_KEY]: { port: PORT, token: TOKEN } });
      expect(JSON.stringify(getGlobalSettings())).toContain(TOKEN);

      const collected = collect();
      const json = JSON.stringify(collected);

      expect(json).not.toContain(TOKEN);
      expect(json).not.toContain(SETTINGS_CHANNEL_KEY);
      expect(json).not.toContain(String(PORT));
      expect((collected.state.settings as Record<string, unknown>).driverName).toBe("nick");
      expect(collected.failed).toEqual([]);
    });
  });

  // Review Focus 2: a press before the later phases have started anything.
  describe("before the subsystems are up", () => {
    it("reports sim and raceEngineer as uninitialised, and fails no section", () => {
      // The precondition, on the real reader: no scenario engine.
      expect(readRaceEngineerState()).toEqual({ initialized: false });
      registerStateSections(createCore(), RACE_ENGINEER);

      const { state, failed, headline } = collect();

      expect(state.sim).toEqual({ initialized: false });
      expect(state.raceEngineer).toEqual({ initialized: false });
      expect(failed).toEqual([]);
      // Their rows say so too, after the environment's two. Settings has no headline.
      expect(headline.slice(2)).toEqual([
        ["Sim state", "not initialized"],
        ["Race Engineer", "not initialized"],
      ]);
    });

    it("reports the schema defaults as the settings when the settings were never initialised", () => {
      registerStateSections(createCore(), RACE_ENGINEER);

      const { state, failed } = collect();

      expect(state.settings).toEqual(JSON.parse(JSON.stringify(getGlobalSettings())));
      expect(Object.keys(state.settings as object).filter((key) => key.startsWith("_"))).toEqual([]);
      expect(failed).toEqual([]);
    });
  });
});
