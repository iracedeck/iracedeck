import type { PiWarning } from "@iracedeck/app-constants";
import { VERSION_CHECK_STARTUP_GRACE_MS } from "@iracedeck/app-updates";
import type { FirstRunResult } from "@iracedeck/settings";
import type { UsageDataService } from "@iracedeck/usage-data";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { cleanupTempBinDirs, createFakeExtension, createHost } from "../test-support/fake-host.js";
import { callLog, implement, resetRecorder, stub } from "../test-support/recorder.js";
import type { PluginExtension } from "../types.js";
import { initAudio } from "./audio.js";
import { initCore } from "./core.js";
import { initSettings } from "./settings.js";
import { initVoicePacks } from "./voice-packs.js";

vi.mock("@iracedeck/deck-core", async (io) => (await import("../test-support/module-mocks.js")).recordedModule(io));
vi.mock("@iracedeck/diagnostics", async (io) => (await import("../test-support/module-mocks.js")).recordedModule(io));
vi.mock("@iracedeck/settings-window", async (io) =>
  (await import("../test-support/module-mocks.js")).recordedModule(io),
);
vi.mock("@iracedeck/app-updates", async (io) => (await import("../test-support/module-mocks.js")).recordedModule(io));
vi.mock("@iracedeck/voice-packs", async (io) => (await import("../test-support/module-mocks.js")).recordedModule(io));
vi.mock("@iracedeck/settings", async (io) => (await import("../test-support/module-mocks.js")).recordedModule(io));
vi.mock("@iracedeck/deck-iracing", async (io) => (await import("../test-support/module-mocks.js")).recordedModule(io));
vi.mock("@iracedeck/event-bus", async (io) => (await import("../test-support/module-mocks.js")).recordedModule(io));
vi.mock("@iracedeck/sim-events-iracing", async (io) =>
  (await import("../test-support/module-mocks.js")).recordedModule(io),
);
vi.mock("@iracedeck/audio-feedback", async (io) =>
  (await import("../test-support/module-mocks.js")).recordedModule(io),
);
vi.mock("@iracedeck/audio-service", async (io) => (await import("../test-support/module-mocks.js")).recordedModule(io));
vi.mock("@iracedeck/audio-scenarios", async (io) =>
  (await import("../test-support/module-mocks.js")).recordedModule(io),
);
vi.mock("@iracedeck/iracing-native", async (io) =>
  (await import("../test-support/module-mocks.js")).recordedModule(io),
);
vi.mock("@iracedeck/audio-native", async (io) => (await import("../test-support/module-mocks.js")).recordedModule(io));
vi.mock("@iracedeck/rasterizer", async () => (await import("../test-support/module-mocks.js")).rasterizerMock());
vi.mock("@iracedeck/race-engineer-wiring", async () =>
  (await import("../test-support/module-mocks.js")).raceEngineerWiringMock(),
);
vi.mock("../actions.js", async () => (await import("../test-support/module-mocks.js")).actionsMock());
vi.mock("../smart-app-control.js", async () => (await import("../test-support/module-mocks.js")).smartAppControlMock());

const TRACK_DATA_DIR = "C:/data/Track Data";

/** The usage data service's members the settings phase uses, counting each call (#1814). */
function fakeUsageService() {
  const calls: string[] = [];
  const record =
    <T>(name: string, result: T) =>
    (): T => {
      calls.push(name);

      return result;
    };

  return {
    calls,
    askShown: record("askShown", undefined),
    reset: record("reset", Promise.resolve()),
    erase: record("erase", Promise.resolve()),
    preview: record("preview", Promise.resolve({} as never)),
    markAskedAfterFirstRun: record("markAskedAfterFirstRun", undefined),
  } as unknown as UsageDataService & { calls: string[] };
}

function boot(extension?: PluginExtension) {
  const usageService = fakeUsageService();
  const handlerDeps: Record<string, unknown>[] = [];
  const listeners: ((settings: unknown) => void)[] = [];
  implement("createSettingsWindowCommandHandler", (deps) => handlerDeps.push(deps as Record<string, unknown>));
  // The store-ready block calls `.then(…)` on this; a stub is never thenable.
  implement("createSettingsWindowController().ensureStarted", () => new Promise(() => undefined));
  const host = createHost(extension);
  const core = initCore(host);
  const audio = initAudio(core);
  const voicePacks = initVoicePacks(core, audio);
  implement("onGlobalSettingsChange", (listener) => listeners.push(listener as never));
  const settings = initSettings(
    core,
    audio,
    voicePacks,
    { directory: TRACK_DATA_DIR },
    { cameraCatalog: stub("cameraCatalog") },
    { service: usageService },
  );

  return { host, core, handlerDeps, listeners, settings, voicePacks, audio, usageService };
}

/**
 * Drive the version check: the store-ready block sets the startup flag and
 * arms the #870 grace timer; the first-run check declines the start, so the
 * changelog check runs with the deps captured here.
 */
async function versionCheckDeps(extension?: PluginExtension): Promise<Record<string, unknown>[]> {
  const seen: Record<string, unknown>[] = [];
  vi.useFakeTimers();
  implement("isSettingsStoreReady", () => true);
  implement("getGlobalSettings", () => ({}));
  implement("runFirstRunCheck", () =>
    Promise.resolve<FirstRunResult>({ outcome: "recorded-silently", consumed: false }),
  );
  implement("runVersionCheck", (deps) => {
    seen.push(deps as Record<string, unknown>);

    return Promise.resolve();
  });
  const { listeners } = boot(extension);

  listeners.at(-1)?.({});
  await vi.advanceTimersByTimeAsync(VERSION_CHECK_STARTUP_GRACE_MS);

  return seen;
}

describe("initSettings", () => {
  let exitListenersBefore: Set<unknown>;

  beforeEach(() => {
    resetRecorder();
    exitListenersBefore = new Set(process.listeners("exit"));
  });
  afterEach(() => {
    vi.useRealTimers();

    // Each boot registers two exit flushes; never let them pile up on the worker.
    for (const listener of process.listeners("exit")) {
      if (!exitListenersBefore.has(listener)) process.removeListener("exit", listener);
    }
  });
  afterAll(() => cleanupTempBinDirs());

  it("passes the window no switchProfile without a host extension (Mirabox, Ulanzi)", () => {
    const { handlerDeps } = boot();

    expect(handlerDeps).toHaveLength(1);
    // Positive control: the handler did get its other deps.
    expect(handlerDeps[0]).toHaveProperty("writeSettings");
    expect(handlerDeps[0]).not.toHaveProperty("switchProfile");
  });

  it("routes the window's profile buttons to the extension (Stream Deck)", () => {
    const { handlerDeps } = boot(createFakeExtension());

    expect(handlerDeps[0]).toHaveProperty("switchProfile");
    (handlerDeps[0].switchProfile as (d: string, p: string) => void)("dev", "Default");

    expect(callLog).toContain("extension.switchProfile");
  });

  it("asks the deck's own sounds for a preview first, then the Race Engineer, and plays nothing for a kind neither knows (#2293)", () => {
    implement("isPressSoundPreviewKind", (kind) => kind === "press-tap");
    implement("isAudioPreviewKind", (kind) => kind === "radar");
    const { handlerDeps } = boot();
    const preview = handlerDeps[0].previewAudio as (kind: string) => void;
    const played = (kind: string): string[] => {
      callLog.length = 0;
      preview(kind);

      return callLog.filter((name) => name.startsWith("run"));
    };

    expect(played("press-tap")).toEqual(["runPressSoundPreview"]);
    expect(played("radar")).toEqual(["runAudioPreview"]);
    expect(played("nope")).toEqual([]);
  });

  it("routes the window's Capture CPU profile button to the shared capture service (#1338)", () => {
    const { handlerDeps } = boot();
    callLog.length = 0;

    (handlerDeps[0].captureCpuProfile as () => void)();

    // The process-wide singleton the Telemetry Control key also reaches, so the
    // two share one lock and one status key; never a capture of the window's own.
    expect(callLog).toEqual(["getCpuProfileCapture", "getCpuProfileCapture().capture"]);
    expect(String(handlerDeps[0].profilesPath)).toMatch(/[\\/]profiles$/);
  });

  it("hands the window the track store's folder and publishes it with the settings file's path once the store is ready (#1112)", () => {
    const written: Record<string, unknown>[] = [];
    implement("isSettingsStoreReady", () => true);
    implement("getGlobalSettings", () => ({}));
    implement("updateGlobalSettings", (partial) => written.push(partial as Record<string, unknown>));
    const { handlerDeps, listeners } = boot();

    // The Diagnostics card's Open folder button opens the store's folder, never one the page names.
    expect(handlerDeps[0].trackDataPath).toBe(TRACK_DATA_DIR);
    expect(written.filter((partial) => "_trackDataPath" in partial)).toEqual([]);

    listeners.at(-1)?.({});

    expect(written.filter((partial) => "_trackDataPath" in partial)).toEqual([
      { _settingsStorePath: expect.anything(), _trackDataPath: TRACK_DATA_DIR },
    ]);
  });

  it("gives the version check no deviceType without a host extension (Mirabox, Ulanzi)", async () => {
    const seen = await versionCheckDeps();

    expect(seen).toHaveLength(1);
    expect(seen[0].deviceType).toBeUndefined();
    expect(callLog).not.toContain("extension.getConnectedDeviceType");
  });

  it("gives the version check the extension's connected device type (Stream Deck)", async () => {
    const seen = await versionCheckDeps(createFakeExtension());

    expect(seen).toHaveLength(1);
    expect(seen[0].deviceType).toBe(7);
    expect(callLog).toContain("extension.getConnectedDeviceType");
  });

  it("hands the window every voice-pack command from the voice-pack phase", () => {
    const { handlerDeps, voicePacks } = boot();
    const commands = Object.entries(voicePacks.windowCommands);

    expect(commands.length).toBeGreaterThan(0);

    for (const [name, command] of commands) {
      expect(handlerDeps[0][name], name).toBe(command);
    }
  });

  it("runs the store-ready block once: migrations, then the startup gates, then arms the gate sync", () => {
    vi.useFakeTimers();
    implement("isSettingsStoreReady", () => true);
    const { listeners } = boot();
    const big = listeners.at(-1);
    callLog.length = 0;

    big?.({});
    big?.({});

    const sequence = callLog.filter((n) =>
      [
        "deleteGlobalSettings",
        "migrateLfeIntensityBindingKeys",
        "migrateStartupPolicies",
        "applyStartupFeatureGates",
        "armFeatureGateSync",
      ].includes(n),
    );
    expect(sequence).toEqual([
      "deleteGlobalSettings",
      "deleteGlobalSettings",
      "migrateLfeIntensityBindingKeys",
      "migrateStartupPolicies",
      "applyStartupFeatureGates",
      "armFeatureGateSync",
    ]);
  });

  it("gives the startup policies the audio phase's feature-gate logger", () => {
    vi.useFakeTimers();
    implement("isSettingsStoreReady", () => true);
    const loggers: unknown[] = [];
    implement("migrateStartupPolicies", (logger) => loggers.push(logger));
    implement("applyStartupFeatureGates", (logger) => loggers.push(logger));
    const { listeners, audio } = boot();

    listeners.at(-1)?.({});

    expect(loggers).toEqual([audio.featureGateLogger, audio.featureGateLogger]);
  });

  it("never starts the voice-pack launch step from the store-ready block (#1034 ruling 2)", () => {
    vi.useFakeTimers();
    implement("isSettingsStoreReady", () => true);
    const { listeners } = boot();
    callLog.length = 0;

    listeners.at(-1)?.({});

    // Positive control: the store-ready block did run.
    expect(callLog).toContain("armFeatureGateSync");
    expect(callLog).not.toContain("createVoicePackLaunchStep().start");
  });

  it("re-pushes the voice-pack lists, qualifies the voice id and re-asserts the banner on every settings arrival", () => {
    // Store not ready: only the every-arrival tail runs.
    implement("isSettingsStoreReady", () => false);
    const { listeners, voicePacks } = boot();
    const calls: string[] = [];
    implement("migrateRaceEngineerVoiceId", (voices, logger) => {
      expect(voices).toBe(voicePacks.state.raceEngineerVoices);
      expect(logger).toBe(voicePacks.logger);
      calls.push("migrateRaceEngineerVoiceId");
    });
    vi.spyOn(voicePacks.push, "raceEngineerVoices").mockImplementation(() => calls.push("raceEngineerVoices"));
    vi.spyOn(voicePacks.push, "driverNames").mockImplementation(() => calls.push("driverNames"));
    vi.spyOn(voicePacks.push, "packList").mockImplementation(() => calls.push("packList"));
    vi.spyOn(voicePacks, "reassertVoiceScriptWarning").mockImplementation(() => calls.push("reassert"));

    listeners.at(-1)?.({});

    expect(calls).toEqual(["raceEngineerVoices", "driverNames", "packList", "migrateRaceEngineerVoiceId", "reassert"]);
    expect(callLog).not.toContain("armFeatureGateSync");
  });

  describe("the native addon banners (#1373, #1694)", () => {
    /** Each package's `getNativeLoadStatus` is recorded under the same name; initCore reads iRacing's first. */
    function implementLoadStatuses(...statuses: unknown[]): void {
      const queue = [...statuses];
      implement("getNativeLoadStatus", () => queue.shift());
    }

    function recordBanners(): unknown[][] {
      const calls: unknown[][] = [];
      implement("reconcileWarnings", (_scope, warnings) => {
        for (const w of warnings as PiWarning[]) calls.push([w.id, w.level, w.message]);
      });

      return calls;
    }

    /** Past the diagnosis initCore started, and the settle write chained on it. */
    async function settled(core: { nativeLoadDiagnosis: { settled: Promise<unknown> } }): Promise<void> {
      await core.nativeLoadDiagnosis.settled;
      await new Promise((resolve) => setTimeout(resolve, 0));
    }

    it("raises one error banner per failed addon after the voice-script banner, on every settings arrival", async () => {
      implementLoadStatuses({ kind: "load-failed", error: "a" }, { kind: "load-failed", error: "b" });
      // Store not ready: the every-arrival tail alone runs, so this is not the store-ready block.
      implement("isSettingsStoreReady", () => false);
      const calls: unknown[][] = [];
      const order: string[] = [];
      const { core, listeners, voicePacks } = boot();
      await settled(core);
      vi.spyOn(voicePacks, "reassertVoiceScriptWarning").mockImplementation(() => order.push("voice-script"));
      implement("reconcileWarnings", (_scope, warnings) => {
        for (const w of warnings as PiWarning[]) {
          calls.push([w.id, w.level, w.message]);
          order.push(w.id);
        }
      });

      listeners.at(-1)?.({});
      listeners.at(-1)?.({});

      expect(calls.map(([id, level]) => [id, level])).toEqual([
        ["native-addon-iracing", "error"],
        ["native-addon-audio", "error"],
        ["native-addon-iracing", "error"],
        ["native-addon-audio", "error"],
      ]);
      // #1373's text: neither error names application control, and the registry answered nothing.
      expect(String(calls[0][2])).toMatch(/^iRaceDeck could not load its iRacing component/);
      expect(String(calls[1][2])).toMatch(/^iRaceDeck could not load its audio component/);
      expect(order.slice(0, 3)).toEqual(["voice-script", "native-addon-iracing", "native-addon-audio"]);
    });

    it("raises only the failed addon's banner", async () => {
      implementLoadStatuses({ kind: "native" }, { kind: "load-failed", error: "b" });
      const { core, listeners } = boot();
      await settled(core);
      const calls = recordBanners();

      listeners.at(-1)?.({});

      expect(calls.map(([id]) => id)).toEqual(["native-addon-audio"]);
    });

    it("raises nothing on an arrival while the diagnosis is out", () => {
      implementLoadStatuses({ kind: "load-failed", error: "a" }, { kind: "native" });
      implement("readSmartAppControlState", () => new Promise(() => undefined));
      const calls = recordBanners();
      const { listeners } = boot();
      callLog.length = 0;

      listeners.at(-1)?.({});

      expect(calls).toEqual([]);
      // Positive control: the every-arrival tail did run.
      expect(callLog).toContain("migrateRaceEngineerVoiceId");
    });

    it("sets the banners once when the diagnosis settles, without waiting for an arrival", async () => {
      implementLoadStatuses({ kind: "load-failed", error: "Zugriff verweigert" }, { kind: "native" });
      implement("getResvgLoadStatus", () => ({ kind: "load-failed", error: "error: 4551" }));
      implement("readSmartAppControlState", async () => "enforcing");
      const calls = recordBanners();
      const { core, listeners } = boot();

      expect(calls).toEqual([]);
      await settled(core);

      expect(calls.map(([id, level]) => [id, level])).toEqual([
        ["native-addon-iracing", "error"],
        ["native-addon-rasterizer", "error"],
      ]);
      expect(String(calls[0][2])).toMatch(/^Windows blocked iRaceDeck's iRacing component/);
      expect(String(calls[1][2])).toMatch(/^Windows blocked iRaceDeck's icon renderer/);
      // No arrival made these: the listener was never called.
      expect(listeners).toHaveLength(1);
    });

    it("raises nothing and clears nothing for a native or mock load", async () => {
      implementLoadStatuses({ kind: "native" }, { kind: "mock", reason: "forced" });
      const calls = recordBanners();
      const { core, listeners } = boot();
      await settled(core);
      callLog.length = 0;

      listeners.at(-1)?.({});

      expect(calls).toEqual([]);
      expect(callLog).not.toContain("clearWarning");
      // Positive control: the every-arrival tail did run.
      expect(callLog).toContain("migrateRaceEngineerVoiceId");
    });
  });

  it("re-pushes the devices, the voice-pack lists and the installer status when a PI appears", () => {
    const { host, voicePacks } = boot();
    const calls: string[] = [];
    vi.spyOn(voicePacks.push, "raceEngineerVoices").mockImplementation(() => calls.push("raceEngineerVoices"));
    vi.spyOn(voicePacks.push, "driverNames").mockImplementation(() => calls.push("driverNames"));
    vi.spyOn(voicePacks.push, "packList").mockImplementation(() => calls.push("packList"));
    callLog.length = 0;

    expect(host.adapter.propertyInspectorDidAppearListeners).toHaveLength(1);
    host.adapter.propertyInspectorDidAppearListeners[0]();

    expect(callLog).toContain("getAudio().getAudioDevices");
    expect(calls).toEqual(["raceEngineerVoices", "driverNames", "packList"]);
    expect(callLog).toContain("createVoicePackInstaller().republishStatus");
  });

  it("flushes the settings store on the way out", () => {
    boot();
    const added = process.listeners("exit").filter((l) => !exitListenersBefore.has(l));
    callLog.length = 0;

    expect(added).toHaveLength(1);

    for (const listener of added) (listener as () => void)();

    expect(callLog).toEqual(["createFileSettingsStore().flushSync"]);
  });

  it("builds its loggers under today's scopes", () => {
    const { host } = boot();

    // The voice-pack phase's two come first; the rest are this phase's, in order.
    expect(host.adapter.scopes.slice(host.adapter.scopes.indexOf("VoicePackCatalog") + 1)).toEqual([
      "VersionCheck",
      "SettingsStore",
      "SettingsWindow",
      "CpuProfile",
      "UpdateCheck",
    ]);
  });

  it("asks the catalog on the way to opening the window (#1100)", () => {
    const { settings } = boot();
    callLog.length = 0;

    void settings.openSettingsWindow();

    const refresh = callLog.indexOf("createVoicePackInstaller().refreshCatalog");
    const open = callLog.indexOf("createSettingsWindowController().open");
    expect(refresh).toBeGreaterThanOrEqual(0);
    expect(open).toBeGreaterThanOrEqual(0);
    expect(refresh).toBeLessThan(open);
  });

  it("hands the window the usage data service's ask, reset and erase, and its preview (#1814)", async () => {
    const controllerOptions: Record<string, unknown>[] = [];
    implement("createSettingsWindowController", (options) => {
      controllerOptions.push(options as Record<string, unknown>);

      return stub("createSettingsWindowController()");
    });
    const { handlerDeps, usageService } = boot();

    expect(usageService.calls).toEqual([]);
    (handlerDeps[0].usageDataAskShown as () => void)();
    (handlerDeps[0].usageDataReset as () => void)();
    (handlerDeps[0].usageDataErase as () => void)();
    await (controllerOptions[0].usagePreview as { get(): Promise<unknown> }).get();

    expect(usageService.calls).toEqual(["askShown", "reset", "erase", "preview"]);
  });

  it.each<[FirstRunResult, number]>([
    [{ outcome: "opened", consumed: true }, 1],
    [{ outcome: "open-failed", consumed: true }, 0],
    [{ outcome: "deferred-sim-running", consumed: true }, 0],
    [{ outcome: "recorded-silently", consumed: false }, 0],
  ])(
    "stamps the usage data asked marker once the first-run check opened Getting Started: %o → %i (#1814)",
    async (result, stamps) => {
      vi.useFakeTimers();
      implement("isSettingsStoreReady", () => true);
      implement("getGlobalSettings", () => ({}));
      implement("runFirstRunCheck", () => Promise.resolve(result));
      implement("runVersionCheck", () => Promise.resolve());
      const { listeners, usageService } = boot();

      listeners.at(-1)?.({});
      expect(usageService.calls).toEqual([]);
      await vi.advanceTimersByTimeAsync(VERSION_CHECK_STARTUP_GRACE_MS);

      expect(usageService.calls.filter((name) => name === "markAskedAfterFirstRun")).toHaveLength(stamps);
    },
  );
});
