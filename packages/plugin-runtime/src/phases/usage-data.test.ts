import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { NativeLoadCauses } from "../native-addons.js";
import { SIMULATED_BLOCK_ERROR } from "../simulated-native-block.js";
import { cleanupTempBinDirs, createFakeCore, FAKE_HOST_APPLICATION } from "../test-support/fake-host.js";
import { MOCK_BINDING_SETTING_KEYS } from "../test-support/module-mocks.js";
import { callLog, implement, resetRecorder } from "../test-support/recorder.js";
import type { Sim, VoicePacks } from "../types.js";
import {
  buildUsageSources,
  classifyActiveVoice,
  initUsageData,
  USAGE_DEVICE_HOSTS,
  USAGE_WARNING_IDS,
  usageDeviceHostOf,
} from "./usage-data.js";

vi.mock("@iracedeck/deck-core", async (io) => (await import("../test-support/module-mocks.js")).recordedModule(io));
vi.mock("@iracedeck/settings", async (io) => (await import("../test-support/module-mocks.js")).recordedModule(io));
vi.mock("@iracedeck/deck-iracing", async (io) => (await import("../test-support/module-mocks.js")).recordedModule(io));
vi.mock("@iracedeck/audio-scenarios", async (io) =>
  (await import("../test-support/module-mocks.js")).recordedModule(io),
);
vi.mock("@iracedeck/voice-packs", async (io) => (await import("../test-support/module-mocks.js")).recordedModule(io));
vi.mock("@iracedeck/usage-data", async (io) => (await import("../test-support/module-mocks.js")).recordedModule(io));
vi.mock("@iracedeck/iracing-native", async (io) =>
  (await import("../test-support/module-mocks.js")).recordedModule(io),
);
vi.mock("@iracedeck/audio-native", async (io) => (await import("../test-support/module-mocks.js")).recordedModule(io));
vi.mock("../actions.js", async () => (await import("../test-support/module-mocks.js")).actionsMock());
// The logger stays real but for the one process-global observer registry, recorded here.
vi.mock("@iracedeck/logger", async (io) => {
  const { stub } = await import("../test-support/recorder.js");

  return { ...(await io<Record<string, unknown>>()), observeBoundaryReports: stub("observeBoundaryReports") };
});

/** A voice-pack handoff with these voices and installed packs: only what the voice classification reads. */
function fakeVoicePacks(
  voices: readonly string[] = [],
  installed: readonly { id: string; provenance: string }[] = [],
): VoicePacks {
  return {
    state: { raceEngineerVoices: [...voices] },
    service: { installed: () => installed },
  } as unknown as VoicePacks;
}

const fakeSim = (): Pick<Sim, "usage"> => ({ usage: { name: "usage sim" } as unknown as Sim["usage"] });

describe("initUsageData (#1814)", () => {
  beforeEach(() => resetRecorder());
  afterAll(() => cleanupTempBinDirs());

  it("only constructs: the client's factory is its one effectful call, handed the sources, the sim, the path, the version and a logger", () => {
    const options: Record<string, unknown>[] = [];
    const built = { recorder: { name: "recorder" }, service: { name: "service" } };
    implement("getPluginPlatform", () => "mirabox");
    implement("getPluginVersion", () => "3.11.0");
    implement("resolveSettingsStorePath", (opts) => {
      expect(opts).toEqual({ platform: "mirabox", env: process.env });

      return "C:/data/Settings/Mirabox/global-settings.json";
    });
    implement("resolveUsageDataPath", (settingsPath) => `${String(settingsPath)} -> usage-data.json`);
    implement("createUsageData", (opts) => {
      options.push(opts as Record<string, unknown>);

      return built;
    });
    const { core, adapter } = createFakeCore();
    const sim = fakeSim();

    const usage = initUsageData(core, sim, fakeVoicePacks());

    expect(usage).toBe(built);
    expect(options).toHaveLength(1);
    expect(Object.keys(options[0]).sort()).toEqual(["logger", "path", "sim", "sources", "version"]);
    expect(options[0].sim).toBe(sim.usage);
    expect(options[0].path).toBe("C:/data/Settings/Mirabox/global-settings.json -> usage-data.json");
    expect(options[0].version).toBe("3.11.0");
    expect(adapter.scopes).toEqual(["UsageData"]);
    // Nothing subscribed, started or observed while building: only reads, the
    // path helpers and the factory.
    expect(
      callLog.filter((name) => /^(on|observe|start|init)|\.(start|subscribe|onCalloutStarted)$/.test(name)),
    ).toEqual([]);
    expect(callLog).toContain("createUsageData");
  });
});

describe("buildUsageSources (#1814)", () => {
  beforeEach(() => {
    resetRecorder();
    implement("getPluginPlatform", () => "stream-deck");
    implement("getPluginVersion", () => "3.11.0-dev.0");
  });
  afterAll(() => cleanupTempBinDirs());

  it("fills every member UsageSources declares", () => {
    const { core } = createFakeCore();
    const sources = buildUsageSources(core, fakeVoicePacks());

    expect(Object.keys(sources).sort()).toEqual([
      "bindingKeys",
      "build",
      "calloutIds",
      "classifyVoice",
      "deviceHost",
      "nativeAddons",
      "onBoundaryReport",
      "onCalloutStarted",
      "onWarningRaised",
      "raisedWarnings",
      "warningIds",
    ]);

    for (const [name, value] of Object.entries(sources)) expect(value, name).toBeDefined();
  });

  it("maps the build facts onto the wire's build, a pre-release version on the prerelease channel", () => {
    const { core } = createFakeCore();
    const { build } = buildUsageSources(core, fakeVoicePacks());

    expect(build).toEqual(
      expect.objectContaining({
        pluginVersion: "3.11.0-dev.0",
        channel: "prerelease",
        platform: "stream-deck",
        host: { name: FAKE_HOST_APPLICATION.name, version: FAKE_HOST_APPLICATION.version },
      }),
    );
    expect(Object.keys(build).sort()).toEqual(["arch", "channel", "host", "platform", "pluginVersion", "windows"]);
  });

  it.each([
    ["stream-deck", "elgato"],
    ["mirabox", "mirabox"],
    ["ulanzi", "ulanzi"],
  ])("names the deck maker of the %s plugin as %s", (platform, host) => {
    implement("getPluginPlatform", () => platform);
    const { core } = createFakeCore();

    expect(buildUsageSources(core, fakeVoicePacks()).deviceHost).toBe(host);
  });

  it("names every platform the plugins build for, and reports an unknown one under its own name", () => {
    expect(Object.keys(USAGE_DEVICE_HOSTS).sort()).toEqual(["mirabox", "stream-deck", "ulanzi"]);
    expect(usageDeviceHostOf("future-deck")).toBe("future-deck");
  });

  it("carries the native components' kinds and the binding keys", () => {
    const { core } = createFakeCore();
    const sources = buildUsageSources(core, fakeVoicePacks());

    expect(sources.nativeAddons()).toEqual([
      { addon: "iracing", kind: "native" },
      { addon: "audio", kind: "native" },
      { addon: "rasterizer", kind: "native" },
    ]);
    expect(sources.bindingKeys).toBe(MOCK_BINDING_SETTING_KEYS);
  });

  it("reads the diagnosed causes each time it is asked, so a cause settled after startup reads blocked", () => {
    const { core } = createFakeCore();
    let causes: NativeLoadCauses | undefined;
    const sources = buildUsageSources(
      {
        ...core,
        nativeAddons: { ...core.nativeAddons, rasterizer: { kind: "load-failed", error: "C:/x.node" } },
        nativeLoadDiagnosis: {
          textCauses: {},
          get causes() {
            return causes;
          },
          settled: new Promise<NativeLoadCauses>(() => {}),
        },
      },
      fakeVoicePacks(),
    );

    expect(sources.nativeAddons()[2]).toEqual({ addon: "rasterizer", kind: "load-failed" });

    causes = { rasterizer: "application-control" };

    expect(sources.nativeAddons()[2]).toEqual({ addon: "rasterizer", kind: "blocked" });
  });

  it("lists the banners standing now, and hears later ones, but never a simulated block's", () => {
    const listeners: ((id: string) => void)[] = [];
    implement("raisedWarningIds", () => ["native-addon-iracing", "native-addon-audio", "elevation-mismatch"]);
    implement("onWarningRaised", (listener) => {
      listeners.push(listener as (id: string) => void);

      return () => undefined;
    });
    const { core } = createFakeCore();
    const simulated = {
      ...core,
      nativeAddons: {
        ...core.nativeAddons,
        iracing: { kind: "load-failed" as const, error: SIMULATED_BLOCK_ERROR },
        audio: { kind: "load-failed" as const, error: "C:/audio_native.node" },
      },
    };
    const sources = buildUsageSources(simulated, fakeVoicePacks());
    const heard: string[] = [];

    sources.onWarningRaised((id) => heard.push(id));

    for (const id of ["native-addon-iracing", "native-addon-audio", "settings-window-open"]) listeners[0](id);

    expect(sources.raisedWarnings()).toEqual(["native-addon-audio", "elevation-mismatch"]);
    expect(heard).toEqual(["native-addon-audio", "settings-window-open"]);
    // Control: with nothing simulated, all three are listed.
    expect(buildUsageSources(core, fakeVoicePacks()).raisedWarnings()).toHaveLength(3);
  });

  it("lists the registered catalog's contract ids, and observes callouts through the scenario engine", () => {
    const off = (): void => undefined;
    const listeners: unknown[] = [];
    implement("getScenarioEngine().contracts", () => [{ id: "fuel.low" }, { id: "flag.yellow" }]);
    implement("getScenarioEngine().onCalloutStarted", (listener) => {
      listeners.push(listener);

      return off;
    });
    const { core } = createFakeCore();
    const sources = buildUsageSources(core, fakeVoicePacks());
    const listener = (): void => undefined;

    expect(sources.calloutIds).toEqual(["fuel.low", "flag.yellow"]);
    expect(listeners).toEqual([]);
    expect(sources.onCalloutStarted(listener)).toBe(off);
    expect(listeners).toEqual([listener]);
  });

  it("observes boundary reports through the logger's registry and raised warnings through the settings", () => {
    const boundaryOff = (): void => undefined;
    const warningOff = (): void => undefined;
    const seen: [string, unknown][] = [];
    implement("observeBoundaryReports", (listener) => {
      seen.push(["boundary", listener]);

      return boundaryOff;
    });
    implement("onWarningRaised", (listener) => {
      seen.push(["warning", listener]);

      return warningOff;
    });
    const { core } = createFakeCore();
    const sources = buildUsageSources(core, fakeVoicePacks());
    const onBoundary = (): void => undefined;
    const heard: string[] = [];

    expect(seen).toEqual([]);
    expect(sources.onBoundaryReport(onBoundary)).toBe(boundaryOff);
    expect(sources.onWarningRaised((id) => heard.push(id))).toBe(warningOff);
    (seen[1][1] as (id: string) => void)("elevation-mismatch");
    expect(heard).toEqual(["elevation-mismatch"]);
    expect(seen[0]).toEqual(["boundary", onBoundary]);
    expect(seen.map(([name]) => name)).toEqual(["boundary", "warning"]);
  });

  it("hands on the assembled warning ids", () => {
    const { core } = createFakeCore();

    expect(buildUsageSources(core, fakeVoicePacks()).warningIds).toBe(USAGE_WARNING_IDS);
  });
});

describe("USAGE_WARNING_IDS (#1814)", () => {
  it("lists each producer's banner id once", () => {
    expect([...USAGE_WARNING_IDS].sort()).toEqual(
      [
        "camera-catalog-rejected",
        "elevation-mismatch",
        "native-addon-audio",
        "native-addon-iracing",
        "native-addon-rasterizer",
        "session-info-legacy-mode",
        "settings-file-rejected",
        "settings-window-open",
        "settings-window-server",
        "setup-warning-qualifying-pattern-invalid",
        "setup-warning-race-pattern-invalid",
        "voice-script-missing",
      ].sort(),
    );
    expect(new Set(USAGE_WARNING_IDS).size).toBe(USAGE_WARNING_IDS.length);
  });

  it("includes every exported *_WARNING_ID constant of the packages that raise banners", async () => {
    const barrels = await Promise.all([
      vi.importActual<Record<string,
          unknown>>("@iracedeck/settings"),
      vi.importActual<Record<string,
          unknown>>("@iracedeck/deck-iracing"),
      vi.importActual<Record<string,
          unknown>>("@iracedeck/voice-packs"),
      vi.importActual<Record<string,
          unknown>>("@iracedeck/app-constants"),
      vi.importActual<Record<string,
          unknown>>("@iracedeck/settings-window"),
    ]);
    const exported = barrels.flatMap((barrel) =>
      Object.entries(barrel)
        .filter(([name, value]) => /_WARNING_ID$/.test(name) && typeof value === "string")
        .map(([, value]) => value as string),
    );

    // Positive control: the scan finds the constants at all.
    expect(exported.length).toBeGreaterThanOrEqual(8);

    for (const id of exported) expect(USAGE_WARNING_IDS, id).toContain(id);
  });

  it("lists no pack-specific id: the voice-pack removal banners count as other", () => {
    expect(USAGE_WARNING_IDS.some((id) => id.startsWith("voice-pack-remove"))).toBe(false);
  });
});

describe("classifyActiveVoice (#1814)", () => {
  beforeEach(() => resetRecorder());

  it("is none when there is no active voice", () => {
    implement("resolveActiveRaceEngineerVoice", () => null);

    expect(classifyActiveVoice(fakeVoicePacks())).toBe("none");
  });

  it.each(["catalog", "bundled-seed"])(
    "names a voice whose pack came from us (%s) as <pack>::<voice>",
    (provenance) => {
      implement("resolveActiveRaceEngineerVoice", () => "default::shawn");

      expect(classifyActiveVoice(fakeVoicePacks(["default::shawn"], [{ id: "default", provenance }]))).toBe(
        "default::shawn",
      );
    },
  );

  it.each(["sideload", "development"])("reports a voice from a %s pack as custom", (provenance) => {
    implement("resolveActiveRaceEngineerVoice", () => "mypack::ann");

    expect(classifyActiveVoice(fakeVoicePacks(["mypack::ann"], [{ id: "mypack", provenance }]))).toBe("custom");
  });

  it("reports a voice whose pack is not installed, or an id with no pack, as custom", () => {
    implement("resolveActiveRaceEngineerVoice", () => "gone::ann");
    expect(classifyActiveVoice(fakeVoicePacks(["gone::ann"], [{ id: "default", provenance: "catalog" }]))).toBe(
      "custom",
    );

    implement("resolveActiveRaceEngineerVoice", () => "bare");
    expect(classifyActiveVoice(fakeVoicePacks(["bare"], [{ id: "bare", provenance: "catalog" }]))).toBe("custom");
  });

  it("resolves the active voice from the voice-pack state's voices, read at each call", () => {
    const asked: unknown[] = [];
    implement("resolveActiveRaceEngineerVoice", (voices) => {
      asked.push(voices);

      return null;
    });
    const voicePacks = fakeVoicePacks(["default::shawn"]);
    const { core } = createFakeCore();
    const sources = buildUsageSources(core, voicePacks);

    expect(asked).toEqual([]);
    expect(sources.classifyVoice()).toBe("none");
    expect(asked).toEqual([["default::shawn"]]);
  });
});
