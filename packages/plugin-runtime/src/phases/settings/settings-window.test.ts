import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { cleanupTempBinDirs, createFakeCore } from "../../test-support/fake-host.js";
import { callLog, implement, resetRecorder, stub } from "../../test-support/recorder.js";
import { initSettingsWindow } from "./settings-window.js";

vi.mock("@iracedeck/audio-feedback", async (io) =>
  (await import("../../test-support/module-mocks.js")).recordedModule(io),
);
vi.mock("@iracedeck/deck-core", async (io) => (await import("../../test-support/module-mocks.js")).recordedModule(io));
vi.mock("@iracedeck/diagnostics", async (io) =>
  (await import("../../test-support/module-mocks.js")).recordedModule(io),
);
vi.mock("@iracedeck/settings-window", async (io) =>
  (await import("../../test-support/module-mocks.js")).recordedModule(io),
);
vi.mock("@iracedeck/app-updates", async (io) =>
  (await import("../../test-support/module-mocks.js")).recordedModule(io),
);
vi.mock("@iracedeck/settings", async (io) => (await import("../../test-support/module-mocks.js")).recordedModule(io));
vi.mock("@iracedeck/audio-native", async (io) =>
  (await import("../../test-support/module-mocks.js")).recordedModule(io),
);

const TRACK_DATA_PATH = "C:/data/Track Data";

/** A store whose path counts its reads, to tell an eager read from a deferred one. */
function countingStore(path: string): { readonly path: string; reads: number } {
  return {
    reads: 0,
    get path() {
      this.reads++;

      return path;
    },
  };
}

describe("initSettingsWindow (#1377)", () => {
  let handlerDeps: Record<string, unknown>[];
  let controllerOptions: Record<string, unknown>[];
  let reporterOptions: Record<string, unknown>[];

  beforeEach(() => {
    resetRecorder();
    handlerDeps = [];
    controllerOptions = [];
    reporterOptions = [];
    implement("createSettingsWindowCommandHandler", (deps) => handlerDeps.push(deps as Record<string, unknown>));
    implement("createSettingsWindowWarningReporter", (options) =>
      reporterOptions.push(options as Record<string, unknown>),
    );
    implement("createSettingsWindowController", (options) => {
      controllerOptions.push(options as Record<string, unknown>);

      return stub("controller");
    });
  });
  afterAll(() => cleanupTempBinDirs());

  it("builds the publisher, capture, update check, handler and controller in today's order and scopes", () => {
    const { core, adapter } = createFakeCore();

    initSettingsWindow({
      core,
      store: { path: "C:/settings.json" },
      voicePacks: stub("voicePacks"),
      trackDataPath: TRACK_DATA_PATH,
      raceEngineer: undefined,
      cameraGroups: undefined,
      usage: stub("usage"),
    });

    expect(callLog.filter((n) => n.startsWith("create") || n.startsWith("init"))).toEqual([
      "createSettingsChannelPublisher",
      "initializeCpuProfileCapture",
      "createUpdateCheckService",
      "createSettingsWindowCommandHandler",
      "createSettingsWindowWarningReporter",
      "createSettingsWindowController",
    ]);
    expect(adapter.scopes).toEqual(["SettingsWindow", "CpuProfile", "UpdateCheck"]);
  });

  it("reads the store path at construction, for the command handler, and again for each warning", () => {
    const { core } = createFakeCore();
    const store = countingStore("C:/settings.json");

    initSettingsWindow({
      core,
      store,
      voicePacks: stub("voicePacks"),
      trackDataPath: TRACK_DATA_PATH,
      raceEngineer: undefined,
      cameraGroups: undefined,
      usage: stub("usage"),
    });

    expect(handlerDeps[0].storePath).toBe("C:/settings.json");
    expect(store.reads).toBe(1);
    expect((reporterOptions[0].getStorePath as () => string)()).toBe("C:/settings.json");
    expect(store.reads).toBe(2);
  });

  it("hands the command handler the track store's folder for the Diagnostics card's Open folder button (#1112)", () => {
    const { core } = createFakeCore();

    initSettingsWindow({
      core,
      store: { path: "C:/settings.json" },
      voicePacks: stub("voicePacks"),
      trackDataPath: TRACK_DATA_PATH,
      raceEngineer: undefined,
      cameraGroups: undefined,
      usage: stub("usage"),
    });

    expect(handlerDeps).toHaveLength(1);
    expect(handlerDeps[0].trackDataPath).toBe(TRACK_DATA_PATH);
  });

  it("routes the Camera groups card's Remove and Remove unseen to the sim's camera groups (#1653, #1987)", () => {
    const { core } = createFakeCore();
    const calls: unknown[][] = [];

    initSettingsWindow({
      core,
      store: { path: "C:/settings.json" },
      voicePacks: stub("voicePacks"),
      trackDataPath: TRACK_DATA_PATH,
      raceEngineer: undefined,
      cameraGroups: {
        remove: (...args) => calls.push(["remove", ...args]),
        removeUnseen: (...args) => calls.push(["removeUnseen", ...args]),
      },
      usage: stub("usage"),
    });

    expect(handlerDeps).toHaveLength(1);
    (handlerDeps[0].removeCameraGroup as (name: string) => void)("DynamicTV");
    const removeUnseen = handlerDeps[0].removeUnseenCameraGroups as (days: number | null) => void;
    removeUnseen(90);
    removeUnseen(null);

    expect(calls).toEqual([
      ["remove", "DynamicTV"],
      ["removeUnseen", 90],
      ["removeUnseen", null],
    ]);
  });

  it("leaves the commands of the parts a product lacks out, and plays only the deck's own previews (#2293)", () => {
    const { core } = createFakeCore();
    implement("isPressSoundPreviewKind", (kind) => kind === "press-tap");

    const step = initSettingsWindow({
      core,
      store: { path: "C:/settings.json" },
      voicePacks: undefined,
      raceEngineer: undefined,
      trackDataPath: TRACK_DATA_PATH,
      cameraGroups: undefined,
      usage: stub("usage"),
    });

    for (const command of ["removeCameraGroup", "removeUnseenCameraGroups", "installVoicePack", "refreshVoicePacks"]) {
      expect(handlerDeps[0], command).not.toHaveProperty(command);
    }

    // The CPU profiles' and the track data's Open folder buttons need no voice packs.
    (handlerDeps[0].openDirectory as (path: string) => void)(TRACK_DATA_PATH);
    expect(callLog).toContain("openDirectoryInExplorer");

    callLog.length = 0;
    (handlerDeps[0].previewAudio as (kind: string) => void)("radar");
    expect(callLog.filter((name) => name.startsWith("run"))).toEqual([]);
    (handlerDeps[0].previewAudio as (kind: string) => void)("press-tap");
    expect(callLog.filter((name) => name.startsWith("run"))).toEqual(["runPressSoundPreview"]);

    callLog.length = 0;
    void step.openSettingsWindow();
    expect(callLog).toEqual(["controller.open"]);
  });

  it("publishes the channel of a server that starts later, through the publisher", () => {
    const { core } = createFakeCore();
    const published: unknown[] = [];
    implement("createSettingsChannelPublisher().publish", (channel) => published.push(channel));

    const step = initSettingsWindow({
      core,
      store: { path: "C:/settings.json" },
      voicePacks: stub("voicePacks"),
      trackDataPath: TRACK_DATA_PATH,
      raceEngineer: undefined,
      cameraGroups: undefined,
      usage: stub("usage"),
    });
    (controllerOptions[0].onStarted as (channel: unknown) => void)({ port: 2, token: "t" });

    expect(published).toEqual([{ port: 2, token: "t" }]);
    // The store-ready block publishes through the same publisher.
    callLog.length = 0;
    step.channel.publishUnavailable();
    expect(callLog).toEqual(["createSettingsChannelPublisher().publishUnavailable"]);
  });

  it("asks the catalog before opening the window (#1100), passing the options through", () => {
    const { core } = createFakeCore();
    const options: unknown[] = [];
    implement("controller.open", (o) => options.push(o));
    const step = initSettingsWindow({
      core,
      store: { path: "C:/settings.json" },
      voicePacks: stub("voicePacks"),
      trackDataPath: TRACK_DATA_PATH,
      raceEngineer: undefined,
      cameraGroups: undefined,
      usage: stub("usage"),
    });
    callLog.length = 0;

    void step.openSettingsWindow({ pane: "getting-started" });

    expect(callLog).toEqual(["voicePacks.refreshCatalog", "controller.open"]);
    expect(options).toEqual([{ pane: "getting-started" }]);
  });

  it("routes the Usage data card's commands to the usage data service and serves its preview (#1814)", async () => {
    const { core } = createFakeCore();
    const preview = { state: "off" };
    const calls: string[] = [];
    const usage = {
      askShown: () => {
        calls.push("askShown");
      },
      reset: () => {
        calls.push("reset");

        return Promise.resolve(true);
      },
      erase: () => {
        calls.push("erase");

        return Promise.resolve();
      },
      preview: () => {
        calls.push("preview");

        return Promise.resolve(preview as never);
      },
    };

    initSettingsWindow({
      core,
      store: { path: "C:/settings.json" },
      voicePacks: stub("voicePacks"),
      trackDataPath: TRACK_DATA_PATH,
      raceEngineer: undefined,
      cameraGroups: undefined,
      usage,
    });

    expect(calls).toEqual([]);
    (handlerDeps[0].usageDataAskShown as () => void)();
    (handlerDeps[0].usageDataReset as () => void)();
    (handlerDeps[0].usageDataErase as () => void)();
    expect(calls).toEqual(["askShown", "reset", "erase"]);

    const served = controllerOptions[0].usagePreview as { get(): Promise<unknown> };
    await expect(served.get()).resolves.toBe(preview);
    expect(calls).toEqual(["askShown", "reset", "erase", "preview"]);
  });
});
