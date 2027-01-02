import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { cleanupTempBinDirs, createHost } from "../test-support/fake-host.js";
import { createFakeProduct } from "../test-support/fake-product.js";
import { callLog, implement, resetRecorder, stub } from "../test-support/recorder.js";
import { initCore } from "./core.js";
import { initInput } from "./input.js";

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

describe("initInput", () => {
  beforeEach(() => resetRecorder());
  afterAll(() => cleanupTempBinDirs());
  afterEach(() => vi.unstubAllGlobals());

  it("asks the sim for its input, then builds the keyboard, clipboard, then the rasterizer when the flag is on", () => {
    const host = createHost();
    const core = initCore(host, createFakeProduct());
    callLog.length = 0;
    host.adapter.scopes.length = 0;

    const simInput = stub("simInput");
    implement("sim.createInput", () => simInput);

    const input = initInput(core);

    expect(callLog).toEqual([
      "sim.createInput",
      "initializeKeyboard",
      "initializeClipboard",
      "createSvgRasterizer",
      "initializeRasterizer",
    ]);
    expect(input).toBe(simInput);
    expect(host.adapter.scopes).toEqual(["Keyboard", "Clipboard", "Rasterizer"]);
  });

  it("lets up every key still down when the plugin stops (#1911)", () => {
    const on = vi.spyOn(process, "on");

    initInput(initCore(createHost(), createFakeProduct()));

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
    const core = initCore(createHost(), createFakeProduct());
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
    const core = initCore(host, createFakeProduct());
    callLog.length = 0;
    host.adapter.scopes.length = 0;

    expect(() => initInput(core)).not.toThrow();

    expect(callLog).toEqual(["sim.createInput", "initializeKeyboard", "initializeClipboard"]);
    // No Rasterizer logger either: the warn line is initCore's, under NativeAddons.
    expect(host.adapter.scopes).toEqual(["Keyboard", "Clipboard"]);
  });

  it("tries the rasterizer when resvg loaded natively (#1694)", () => {
    implement("getResvgLoadStatus", () => ({ kind: "native" }));

    initInput(initCore(createHost(), createFakeProduct()));

    expect(callLog).toContain("createSvgRasterizer");
    expect(callLog).toContain("initializeRasterizer");
  });

  it("survives a rasterizer that fails to start, falling back to SVG (#642)", () => {
    implement("createSvgRasterizer", () => {
      throw new Error("fonts missing");
    });

    expect(() => initInput(initCore(createHost(), createFakeProduct()))).not.toThrow();
    // Positive control: the rasterizer was attempted, so the absence below is the fallback, not a skipped branch.
    expect(callLog).toContain("createSvgRasterizer");
    expect(callLog).not.toContain("initializeRasterizer");
  });

  it("sends the keyboard's and the clipboard's calls to the sim's input (#2293)", () => {
    const keyboard: ((...args: unknown[]) => unknown)[] = [];
    const clipboard: ((text: string) => unknown)[] = [];
    implement("initializeKeyboard", (_logger, ...senders) => keyboard.push(...(senders as typeof keyboard)));
    implement("initializeClipboard", (_logger, set) => clipboard.push(set as (typeof clipboard)[number]));
    implement("sim.createInput", () => stub("simInput"));

    // The exit listener would call `releaseAll` on a keyboard the implementation above does not return.
    vi.spyOn(process, "on").mockReturnValue(process);
    initInput(initCore(createHost(), createFakeProduct()));
    vi.mocked(process.on).mockRestore();
    callLog.length = 0;

    for (const send of [...keyboard, ...clipboard]) send("x");

    expect(callLog).toEqual([
      "simInput.sendKeyDown",
      "simInput.sendKeyUp",
      "simInput.sendKeySequence",
      "simInput.setClipboardText",
    ]);
  });
});
