import { LogLevel } from "@iracedeck/logger";
import { readFileSync, writeFileSync } from "node:fs";
import { arch, release } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { formatBuildLine } from "../build-info.js";
import type { SmartAppControlState } from "../smart-app-control.js";
import { cleanupTempBinDirs, createFakeAdapter, createHost, FAKE_HOST_APPLICATION } from "../test-support/fake-host.js";
import { callLog, implement, resetRecorder } from "../test-support/recorder.js";
import { initCore } from "./core.js";

vi.mock("@iracedeck/deck-core", async (io) => (await import("../test-support/module-mocks.js")).recordedModule(io));
vi.mock("@iracedeck/diagnostics", async (io) => (await import("../test-support/module-mocks.js")).recordedModule(io));
vi.mock("@iracedeck/settings", async (io) => (await import("../test-support/module-mocks.js")).recordedModule(io));
vi.mock("@iracedeck/deck-iracing", async (io) => (await import("../test-support/module-mocks.js")).recordedModule(io));
vi.mock("@iracedeck/event-bus", async (io) => (await import("../test-support/module-mocks.js")).recordedModule(io));
vi.mock("@iracedeck/sim-events-iracing", async (io) =>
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

/** What the registry reader answers (#1694), and how often it was asked; set per test. */
const smartAppControl = { state: "unknown" as SmartAppControlState, reads: 0 };

/** Past the diagnosis `initCore` started and the log lines chained on it. */
async function settled(core: ReturnType<typeof initCore>): Promise<void> {
  await core.nativeLoadDiagnosis.settled;
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("initCore", () => {
  beforeEach(() => {
    resetRecorder();
    smartAppControl.state = "unknown";
    smartAppControl.reads = 0;
    implement("readSmartAppControlState", async () => {
      smartAppControl.reads += 1;

      return smartAppControl.state;
    });
  });
  afterAll(() => cleanupTempBinDirs());

  it("runs config → log level → watchdog → resource monitor → Build line repeat → setup-warning check → SDK → bus, in that order", () => {
    initCore(createHost());

    expect(
      callLog.filter((name) =>
        [
          "initPluginConfig",
          "onGlobalSettingsChange",
          "adapter.setLogLevel",
          "startMainThreadWatchdog",
          "startResourceMonitor",
          "onIRacingStarted",
          "validateSetupWarningPatterns",
          "initializeSDK",
          "initializeEventBus",
        ].includes(name),
      ),
    ).toEqual([
      "initPluginConfig",
      "onGlobalSettingsChange",
      "adapter.setLogLevel",
      "startMainThreadWatchdog",
      "startResourceMonitor",
      "onIRacingStarted", // the Build line's session-start repeat (#1678)
      "onGlobalSettingsChange",
      "validateSetupWarningPatterns",
      "initializeSDK",
      "initializeEventBus",
    ]);
  });

  it("creates its loggers under the scopes the host logs always used", () => {
    const host = createHost();

    initCore(host);

    expect(host.adapter.scopes).toEqual(["Build", "MainThreadWatchdog", "ResourceMonitor", "iRacingSDK", "EventBus"]);
  });

  it("refuses an adapter that writes no log file, before the watchdog starts (#1330)", () => {
    const host = { ...createHost(), adapter: { ...createFakeAdapter(), logLocation: undefined } };

    expect(() => initCore(host)).toThrow(/log directory/);
    // Positive control: the phase ran up to the check, so the watchdog's absence is the refusal.
    expect(callLog).toContain("adapter.setLogLevel");
    expect(callLog).not.toContain("startMainThreadWatchdog");
  });

  it("hands initPluginConfig the bin dir's config.json", () => {
    const configs: unknown[] = [];
    implement("initPluginConfig", (config) => configs.push(config));
    const host = createHost();

    initCore(host);

    expect(configs).toEqual([JSON.parse(readFileSync(join(host.binDir, "config.json"), "utf-8"))]);
  });

  it("carries config.json's feature flags as Core.features, and none as {} (#1113)", () => {
    const flagged = createHost();
    const features = { dialExtendedGestures: true, profiles: true, pngRasterization: true, trafficRejoin: true };
    writeFileSync(
      join(flagged.binDir, "config.json"),
      JSON.stringify({ version: "0.0.0-test", platform: "stream-deck", featureFlags: { features } }),
    );

    expect(initCore(flagged).features).toEqual(features);
    expect(initCore(createHost()).features).toEqual({});
  });

  it("maps debugLogging to the adapter's level, live (#609)", () => {
    const listeners: ((settings: { debugLogging: boolean }) => void)[] = [];
    implement("onGlobalSettingsChange", (listener) => listeners.push(listener as never));
    implement("getGlobalSettings", () => ({ debugLogging: false }));
    const host = createHost();
    const levels: LogLevel[] = [];
    host.adapter.setLogLevel = (level) => levels.push(level);

    initCore(host);
    listeners[0]({ debugLogging: true });
    listeners[0]({ debugLogging: false });

    expect(levels).toEqual([LogLevel.Info, LogLevel.Debug, LogLevel.Info]);
  });

  it("points the watchdog at the adapter's log location (#1330)", () => {
    const targets: unknown[] = [];
    implement("startMainThreadWatchdog", (options) => targets.push((options as { target: unknown }).target));

    initCore(createHost(undefined, { kind: "file", path: "C:/sd/logs/x.0.log" }));

    expect(targets).toEqual([{ kind: "file", path: "C:/sd/logs/x.0.log" }]);
  });

  it("registers the four plugin-state sections last, in the snapshot's key order (#1387)", () => {
    const names: unknown[] = [];
    implement("registerStateSection", (name) => names.push(name));

    initCore(createHost());

    expect(names).toEqual(["environment", "settings", "sim", "raceEngineer"]);
    expect(callLog.slice(-4)).toEqual([
      "registerStateSection",
      "registerStateSection",
      "registerStateSection",
      "registerStateSection",
    ]);
    // Registering reads nothing: every one of these is a call a reader makes at
    // the press. Only the calls after the bus count, since the Build line read
    // the plugin version earlier in the phase (#1678).
    const registering = callLog.slice(callLog.lastIndexOf("initializeEventBus") + 1);
    // Positive control: the slice holds the four registrations it is about.
    expect(registering.filter((name) => name === "registerStateSection")).toHaveLength(4);
    expect(registering).not.toContain("getPluginVersion");
    expect(registering).not.toContain("getPluginPlatform");
    expect(registering).not.toContain("isSettingsStoreReady");
    expect(registering).not.toContain("readSettingsForSnapshot");
    expect(registering).not.toContain("readSimState");
  });

  it("hands the environment section the controller it returns, read at the press (#1387)", () => {
    const readers = new Map<unknown, () => unknown>();
    implement("registerStateSection", (name, section) => readers.set(name, (section as { read: () => unknown }).read));

    initCore(createHost());
    callLog.length = 0;
    readers.get("environment")?.();

    // `getController().…`: the handle `initCore` took, not a second `getController` call.
    expect(callLog).toEqual([
      "getPluginVersion",
      "getPluginPlatform",
      "getController().getConnectionStatus",
      "isIRacingActive",
      "hasElevationMismatch",
      "isSettingsStoreReady",
      "getSettingsStoreSource",
    ]);
  });

  describe("the Build: line (#1678)", () => {
    /** The facts the line names that come from the mocked plugin config, and debug logging off. */
    function implementPluginConfig(): void {
      implement("getPluginVersion", () => "3.10.0");
      implement("getPluginPlatform", () => "stream-deck");
      implement("getGlobalSettings", () => ({ debugLogging: false }));
    }

    /**
     * A host whose `Build` logger records each line with its level, and pushes
     * `Build.<level>` into the call log, so the line's place among the phase's
     * calls can be read.
     */
    function hostRecordingBuildLines(): {
      host: ReturnType<typeof createHost>;
      lines: { level: string; message: string }[];
    } {
      const host = createHost();
      const lines: { level: string; message: string }[] = [];
      const createLogger = host.adapter.createLogger;
      host.adapter.createLogger = (scope: string) => {
        const base = createLogger(scope);

        if (scope !== "Build") return base;

        const record =
          (level: string) =>
          (message: string): void => {
            callLog.push(`Build.${level}`);
            lines.push({ level, message });
          };

        return {
          ...base,
          trace: record("trace"),
          debug: record("debug"),
          info: record("info"),
          warn: record("warn"),
          error: record("error"),
        };
      };

      return { host, lines };
    }

    /** The line the fake host's run should write, built from the same facts. */
    function expectedLine(): string {
      return formatBuildLine({
        pluginVersion: "3.10.0",
        platform: "stream-deck",
        hostApplication: FAKE_HOST_APPLICATION,
        windows: release(),
        arch: arch(),
        node: process.version,
      });
    }

    it("writes the line once at initCore, at info, naming the build and the adapter's host", () => {
      implementPluginConfig();
      const { host, lines } = hostRecordingBuildLines();

      initCore(host);

      expect(lines).toEqual([{ level: "info", message: expectedLine() }]);
      // Positive control: the fake host is in the line, so the host part was not dropped.
      expect(lines[0].message).toContain(`, ${FAKE_HOST_APPLICATION.name} ${FAKE_HOST_APPLICATION.version},`);
    });

    it("writes it with debugLogging off: the level applied is Info, and the line is an info line", () => {
      implementPluginConfig();
      const { host, lines } = hostRecordingBuildLines();
      const levels: LogLevel[] = [];
      host.adapter.setLogLevel = (level) => levels.push(level);

      initCore(host);

      expect(levels).toEqual([LogLevel.Info]);
      expect(lines.map(({ level }) => level)).toEqual(["info"]);
    });

    it("writes it as the first line after the log level is applied, before the watchdog starts", () => {
      implementPluginConfig();
      const { host, lines } = hostRecordingBuildLines();
      const linesWhenWatchdogStarted: number[] = [];
      implement("startMainThreadWatchdog", () => linesWhenWatchdogStarted.push(lines.length));

      initCore(host);

      // The spied watchdog start saw the line already written.
      expect(linesWhenWatchdogStarted).toEqual([1]);
      const setLevel = callLog.indexOf("adapter.setLogLevel");
      const build = callLog.indexOf("Build.info");
      expect(setLevel).toBeGreaterThanOrEqual(0);
      expect(build).toBeGreaterThan(setLevel);
      expect(build).toBeLessThan(callLog.indexOf("startMainThreadWatchdog"));
    });

    it("writes it before a native addon's load error", async () => {
      implementPluginConfig();
      const statuses: unknown[] = [{ kind: "load-failed", error: "quarantined" }, { kind: "native" }];
      implement("getNativeLoadStatus", () => statuses.shift());
      const host = createHost();
      const order: string[] = [];
      const createLogger = host.adapter.createLogger;
      host.adapter.createLogger = (scope: string) => ({
        ...createLogger(scope),
        info: () => order.push(`${scope}.info`),
        error: () => order.push(`${scope}.error`),
      });

      await settled(initCore(host));

      expect(order).toEqual(["Build.info", "NativeAddons.error"]);
    });

    it("writes it again on each iRacing session start, through one subscription", () => {
      implementPluginConfig();
      const listeners: (() => void)[] = [];
      implement("onIRacingStarted", (listener) => listeners.push(listener as () => void));
      const { host, lines } = hostRecordingBuildLines();

      initCore(host);

      expect(listeners).toHaveLength(1);
      expect(lines).toHaveLength(1);

      listeners[0]();
      expect(lines).toHaveLength(2);

      // A later session, after an exit: the monitor fires once per session.
      listeners[0]();
      expect(lines).toEqual([
        { level: "info", message: expectedLine() },
        { level: "info", message: expectedLine() },
        { level: "info", message: expectedLine() },
      ]);
    });

    it("leaves the host part out for an adapter that names no host", () => {
      implementPluginConfig();
      const { host, lines } = hostRecordingBuildLines();
      const noHost = { ...host, adapter: { ...host.adapter, hostApplication: undefined } };

      initCore(noHost);

      expect(lines).toEqual([
        {
          level: "info",
          message: `iRaceDeck 3.10.0 (stream-deck), Windows ${release()} ${arch()}, Node ${process.version}`,
        },
      ]);
    });
  });

  describe("the native components' load report (#1373, #1694)", () => {
    /** Each package's `getNativeLoadStatus` is recorded under the same name; initCore reads iRacing's first. */
    function implementLoadStatuses(...statuses: unknown[]): void {
      const queue = [...statuses];
      implement("getNativeLoadStatus", () => queue.shift());
    }

    /** A host whose logger records every error and warn line, with its scope and level. */
    function hostRecordingLines(): { host: ReturnType<typeof createHost>; lines: [string, string, string][] } {
      const host = createHost();
      const lines: [string, string, string][] = [];
      const createLogger = host.adapter.createLogger;
      host.adapter.createLogger = (scope: string) => ({
        ...createLogger(scope),
        error: (message: string) => lines.push([scope, "error", message]),
        warn: (message: string) => lines.push([scope, "warn", message]),
      });

      return { host, lines };
    }

    /** The issue's error (#1694), path included. */
    const BLOCKED =
      "An Application Control policy has blocked this file.\r\n\\\\?\\C:\\Users\\someone\\AppData\\Roaming\\Elgato\\StreamDeck\\Plugins\\com.iracedeck.sd.core.sdPlugin\\bin\\node_modules\\@iracedeck\\iracing-native\\build\\Release\\iracing_native.node";

    it("logs one error per failed addon, naming it and carrying its error, under NativeAddons", async () => {
      implementLoadStatuses(
        { kind: "load-failed", error: "iracing_native.node is not a valid Win32 application." },
        { kind: "load-failed", error: "audio_native.node: The specified module could not be found." },
      );
      const { host, lines } = hostRecordingLines();

      await settled(initCore(host));

      // #1373's lines byte for byte: neither error names application control, and the registry knows nothing.
      expect(lines).toEqual([
        [
          "NativeAddons",
          "error",
          "iRacing native addon (iracing_native.node) failed to load; iRacing will read as not running: iracing_native.node is not a valid Win32 application.",
        ],
        [
          "NativeAddons",
          "error",
          "Audio native addon (audio_native.node) failed to load; the Race Engineer and the radar will be silent: audio_native.node: The specified module could not be found.",
        ],
      ]);
    });

    it("logs only the addon that failed", async () => {
      implementLoadStatuses({ kind: "native" }, { kind: "load-failed", error: "quarantined" });
      const { host, lines } = hostRecordingLines();

      await settled(initCore(host));

      expect(lines.map(([, , message]) => message)).toEqual([
        expect.stringMatching(/^Audio native addon .*: quarantined$/),
      ]);
    });

    it("names application control in the line, from the error text, without reading the registry", async () => {
      implementLoadStatuses({ kind: "load-failed", error: BLOCKED }, { kind: "native" });
      const { host, lines } = hostRecordingLines();

      const core = initCore(host);
      await settled(core);

      expect(lines).toEqual([
        [
          "NativeAddons",
          "error",
          `iRacing native addon (iracing_native.node) failed to load (blocked by Windows application control); iRacing will read as not running: ${BLOCKED}`,
        ],
      ]);
      expect(core.nativeLoadDiagnosis.causes).toEqual({ iracing: "application-control" });
      expect(smartAppControl.reads).toBe(0);
    });

    it("writes the lines before it returns when the text decides every cause, so a later crash keeps them", () => {
      implementLoadStatuses(
        { kind: "load-failed", error: BLOCKED },
        { kind: "load-failed", error: "audio_native.node: The specified module could not be found." },
      );
      const { host, lines } = hostRecordingLines();

      initCore(host);

      // No await: both texts decided their causes, so nothing waited on a microtask.
      expect(lines.map(([, level]) => level)).toEqual(["error", "error"]);
      expect(smartAppControl.reads).toBe(0);
    });

    it("writes a line the text cannot decide at once, in #1373's wording, then one follow-up when Smart App Control enforces", async () => {
      smartAppControl.state = "enforcing";
      implementLoadStatuses({ kind: "native" }, { kind: "load-failed", error: "Zugriff verweigert" });
      const { host, lines } = hostRecordingLines();

      const core = initCore(host);

      // Before any microtask: the line is there, worded as #1373's, while the read is still out.
      expect(core.nativeLoadDiagnosis.causes).toBeUndefined();
      expect(lines).toEqual([
        [
          "NativeAddons",
          "error",
          "Audio native addon (audio_native.node) failed to load; the Race Engineer and the radar will be silent: Zugriff verweigert",
        ],
      ]);

      await settled(core);

      expect(smartAppControl.reads).toBe(1);
      expect(lines.slice(1)).toEqual([
        [
          "NativeAddons",
          "error",
          "Audio native addon (audio_native.node): Windows application control blocked it (Smart App Control is on); reinstalling will not help",
        ],
      ]);
    });

    it.each<[string, SmartAppControlState]>([
      ["off or evaluating", "not-enforcing"],
      ["unknown", "unknown"],
    ])("writes no follow-up when Smart App Control reads %s", async (_name, state) => {
      smartAppControl.state = state;
      implementLoadStatuses({ kind: "native" }, { kind: "load-failed", error: "Zugriff verweigert" });
      const { host, lines } = hostRecordingLines();

      await settled(initCore(host));

      expect(smartAppControl.reads).toBe(1);
      expect(lines).toHaveLength(1);
    });

    it("writes a decided and an undecided failure's lines before it returns, the rest of the phase run", () => {
      smartAppControl.state = "enforcing";
      implementLoadStatuses({ kind: "load-failed", error: BLOCKED }, { kind: "load-failed", error: "quarantined" });
      const { host, lines } = hostRecordingLines();

      const core = initCore(host);

      // The phase ran to its end with the read still out, and both lines are already written.
      expect(callLog.at(-1)).toBe("registerStateSection");
      expect(core.nativeLoadDiagnosis.causes).toBeUndefined();
      expect(core.nativeLoadDiagnosis.textCauses).toEqual({ iracing: "application-control" });
      expect(lines.map(([, , message]) => message)).toEqual([
        `iRacing native addon (iracing_native.node) failed to load (blocked by Windows application control); iRacing will read as not running: ${BLOCKED}`,
        "Audio native addon (audio_native.node) failed to load; the Race Engineer and the radar will be silent: quarantined",
      ]);
    });

    it("writes the follow-up under the same logger, at the component's level", async () => {
      smartAppControl.state = "enforcing";
      implementLoadStatuses({ kind: "native" }, { kind: "native" });
      implement("getResvgLoadStatus", () => ({ kind: "load-failed", error: "Zugriff verweigert" }));
      const { host, lines } = hostRecordingLines();

      await settled(initCore(host));

      expect(lines.map(([scope, level]) => [scope, level])).toEqual([
        ["NativeAddons", "warn"],
        ["NativeAddons", "warn"],
      ]);
      expect(lines[1][2]).toBe(
        "PNG rasterizer (resvg): Windows application control blocked it (Smart App Control is on); reinstalling will not help",
      );
      expect(host.adapter.scopes.filter((scope) => scope === "NativeAddons")).toHaveLength(1);
    });

    it("logs a rasterizer that failed to load at warn, saying keys go as SVG", async () => {
      implementLoadStatuses({ kind: "native" }, { kind: "native" });
      implement("getResvgLoadStatus", () => ({ kind: "load-failed", error: BLOCKED }));
      const { host, lines } = hostRecordingLines();

      await settled(initCore(host));

      expect(lines).toEqual([
        [
          "NativeAddons",
          "warn",
          `PNG rasterizer (resvg) failed to load (blocked by Windows application control); PNG rasterization is off and keys are sent as SVG: ${BLOCKED}`,
        ],
      ]);
    });

    it("never asks for resvg when the build does not rasterize, and records it disabled", () => {
      vi.stubGlobal("__FEATURE_PNG_RASTERIZATION__", false);

      try {
        implementLoadStatuses({ kind: "native" }, { kind: "native" });

        expect(initCore(createHost()).nativeAddons.rasterizer).toEqual({ kind: "disabled" });
        expect(callLog).not.toContain("getResvgLoadStatus");
      } finally {
        vi.unstubAllGlobals();
      }

      // Positive control: with the flag on, the same phase asks.
      resetRecorder();
      initCore(createHost());
      expect(callLog).toContain("getResvgLoadStatus");
    });

    it("logs nothing, makes no logger and reads no registry for a native or mock load", async () => {
      implementLoadStatuses({ kind: "native" }, { kind: "mock", reason: "forced" });
      implement("getResvgLoadStatus", () => ({ kind: "native" }));
      const { host, lines } = hostRecordingLines();

      const core = initCore(host);
      await settled(core);

      expect(lines).toEqual([]);
      expect(host.adapter.scopes).not.toContain("NativeAddons");
      expect(smartAppControl.reads).toBe(0);
      expect(core.nativeLoadDiagnosis.causes).toEqual({});
    });

    it("hands the statuses on in Core, for the banners and the snapshot", () => {
      const iracing = { kind: "load-failed", error: "x" };
      const audio = { kind: "mock", reason: "platform" };
      const rasterizer = { kind: "native" };
      implementLoadStatuses(iracing, audio);
      implement("getResvgLoadStatus", () => rasterizer);

      expect(initCore(createHost()).nativeAddons).toEqual({ iracing, audio, rasterizer });
    });

    describe("IRACEDECK_SIMULATE_NATIVE_BLOCK (#1694)", () => {
      afterEach(() => vi.unstubAllEnvs());

      /** A healthy start of `version`, with the switch naming `value`. */
      function bootWithSwitch(version: string, value: string) {
        implement("getPluginVersion", () => version);
        implementLoadStatuses({ kind: "native" }, { kind: "native" });
        implement("getResvgLoadStatus", () => ({ kind: "native" }));
        vi.stubEnv("IRACEDECK_SIMULATE_NATIVE_BLOCK", value);
        const { host, lines } = hostRecordingLines();

        return { core: initCore(host), lines };
      }

      it("marks the run with a warn, then logs the application-control line, without a registry read", async () => {
        const { core, lines } = bootWithSwitch("3.11.0-dev.0", "iracing");

        // Before any microtask: both lines are written, the mark first.
        expect(lines).toEqual([
          [
            "NativeAddons",
            "warn",
            "IRACEDECK_SIMULATE_NATIVE_BLOCK is set in this pre-release build: simulating a Windows application control block of iracing; only the lines below marked [simulated] are not real",
          ],
          [
            "NativeAddons",
            "error",
            "iRacing native addon (iracing_native.node) failed to load (blocked by Windows application control); iRacing will read as not running: [simulated] An Application Control policy has blocked this file.",
          ],
        ]);
        expect(core.nativeAddons.iracing).toEqual({
          kind: "load-failed",
          error: "[simulated] An Application Control policy has blocked this file.",
        });
        expect(core.nativeLoadDiagnosis.causes).toEqual({ iracing: "application-control" });

        await settled(core);
        expect(smartAppControl.reads).toBe(0);
        expect(lines).toHaveLength(2);
      });

      it("simulates the rasterizer too, at its warn level", () => {
        const { core, lines } = bootWithSwitch("3.11.0-rc.1", "rasterizer");

        expect(lines.map(([, level]) => level)).toEqual(["warn", "warn"]);
        expect(core.nativeAddons.rasterizer.kind).toBe("load-failed");
      });

      it("does nothing and logs nothing in a release version", async () => {
        const { core, lines } = bootWithSwitch("3.11.0", "iracing,audio,rasterizer");

        await settled(core);

        expect(lines).toEqual([]);
        expect(core.nativeAddons).toEqual({
          iracing: { kind: "native" },
          audio: { kind: "native" },
          rasterizer: { kind: "native" },
        });
        expect(smartAppControl.reads).toBe(0);
      });
    });
  });

  it("returns the bus initializeEventBus made", () => {
    const bus = { subscribe: () => undefined };
    implement("initializeEventBus", () => bus);

    expect(initCore(createHost()).bus).toBe(bus);
  });
});
