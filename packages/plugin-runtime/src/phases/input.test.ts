import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { cleanupTempBinDirs, createHost } from "../test-support/fake-host.js";
import { callLog, implement, resetRecorder } from "../test-support/recorder.js";
import { initCore } from "./core.js";
import { initInput } from "./input.js";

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

describe("initInput", () => {
  beforeEach(() => resetRecorder());
  afterAll(() => cleanupTempBinDirs());
  afterEach(() => vi.unstubAllGlobals());

  it("builds the native layer, keyboard, clipboard, then the rasterizer when the flag is on", () => {
    const host = createHost();
    const core = initCore(host);
    callLog.length = 0;
    host.adapter.scopes.length = 0;

    const input = initInput(core);

    expect(callLog).toEqual([
      "new IRacingNative",
      "initializeKeyboard",
      "initializeClipboard",
      "createSvgRasterizer",
      "initializeRasterizer",
    ]);
    expect(input.native).toBeDefined();
    expect(host.adapter.scopes).toEqual(["Keyboard", "Clipboard", "Rasterizer"]);
  });

  it("lets up every key still down when the plugin stops (#1911)", () => {
    const on = vi.spyOn(process, "on");

    initInput(initCore(createHost()));

    const exits = on.mock.calls.filter(([event]) => event === "exit").map(([, listener]) => listener as () => void);

    on.mockRestore();
    expect(exits).toHaveLength(1);
    callLog.length = 0;
    exits[0]();
    process.off("exit", exits[0]);

    expect(callLog).toEqual(["initializeKeyboard().releaseAll"]);
  });

  it("leaves the rasterizer uninitialised when pngRasterization is off (#642)", () => {
    vi.stubGlobal("__FEATURE_PNG_RASTERIZATION__", false);
    const core = initCore(createHost());
    callLog.length = 0;

    initInput(core);

    expect(callLog).not.toContain("initializeRasterizer");
    expect(callLog).not.toContain("createSvgRasterizer");

    // Positive control: the same phase with the flag back on reaches both.
    vi.stubGlobal("__FEATURE_PNG_RASTERIZATION__", true);
    callLog.length = 0;
    initInput(core);
    expect(callLog).toContain("createSvgRasterizer");
    expect(callLog).toContain("initializeRasterizer");
  });

  it("skips the rasterizer when resvg failed to load, which initCore already reported (#1694)", () => {
    implement("getResvgLoadStatus", () => ({ kind: "load-failed", error: "error: 4551" }));
    const host = createHost();
    const core = initCore(host);
    callLog.length = 0;
    host.adapter.scopes.length = 0;

    expect(() => initInput(core)).not.toThrow();

    expect(callLog).toEqual(["new IRacingNative", "initializeKeyboard", "initializeClipboard"]);
    // No Rasterizer logger either: the warn line is initCore's, under NativeAddons.
    expect(host.adapter.scopes).toEqual(["Keyboard", "Clipboard"]);
  });

  it("tries the rasterizer when resvg loaded natively (#1694)", () => {
    implement("getResvgLoadStatus", () => ({ kind: "native" }));

    initInput(initCore(createHost()));

    expect(callLog).toContain("createSvgRasterizer");
    expect(callLog).toContain("initializeRasterizer");
  });

  it("survives a rasterizer that fails to start, falling back to SVG (#642)", () => {
    implement("createSvgRasterizer", () => {
      throw new Error("fonts missing");
    });

    expect(() => initInput(initCore(createHost()))).not.toThrow();
    // Positive control: the rasterizer was attempted, so the absence below is the fallback, not a skipped branch.
    expect(callLog).toContain("createSvgRasterizer");
    expect(callLog).not.toContain("initializeRasterizer");
  });
});
