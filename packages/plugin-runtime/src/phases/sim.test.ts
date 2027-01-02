import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { PluginProduct, SimFinishDeps, SimStateDeps } from "../product.js";
import { cleanupTempBinDirs, createFakeCore } from "../test-support/fake-host.js";
import { createFakeProduct, createFakeRunningSim, createFakeSim } from "../test-support/fake-product.js";
import { callLog, implement, resetRecorder, stub } from "../test-support/recorder.js";
import type { TrackData } from "../types.js";
import { initSim } from "./sim.js";

vi.mock("@iracedeck/deck-core", async (io) => (await import("../test-support/module-mocks.js")).recordedModule(io));
vi.mock("@iracedeck/settings", async (io) => (await import("../test-support/module-mocks.js")).recordedModule(io));

const TRACK_DATA: TrackData = { store: stub("trackStore"), directory: "C:/data/Track Data" };

describe("initSim (#2293)", () => {
  beforeEach(() => resetRecorder());
  afterAll(() => cleanupTempBinDirs());

  it("installs the state before the commander is made and the commander before the sim starts the rest, and makes the engineer's runtime last", () => {
    const { core } = createFakeCore();

    initSim(core, createFakeProduct(), TRACK_DATA);

    expect(callLog).toEqual([
      "sim.createState",
      "initializeSimState",
      "sim.createCommander",
      "initializeSimCommander",
      "getPluginPlatform",
      "resolveSettingsStorePath",
      "sim.finishStart",
      "running.createEngineerRuntime",
    ]);
  });

  it("installs the state and the commander the sim made, and hands the sim its state back", () => {
    const state = { name: "state" };
    const commander = { name: "commander" };
    const installed: unknown[] = [];
    const finished: SimFinishDeps[] = [];
    const running = createFakeRunningSim();
    const sim = {
      ...createFakeSim(),
      finishStart: (deps: SimFinishDeps) => {
        finished.push(deps);

        return running;
      },
    };
    implement("sim.createState", () => state);
    implement("sim.createCommander", () => commander);
    implement("initializeSimState", (source) => installed.push(source));
    implement("initializeSimCommander", (given) => installed.push(given));
    implement("getPluginPlatform", () => "mirabox");
    implement("resolveSettingsStorePath", (options) => {
      expect(options).toEqual({ platform: "mirabox", env: process.env });

      return "C:/data/Settings/Mirabox/global-settings.json";
    });
    const { core } = createFakeCore();

    expect(initSim(core, { sim }, TRACK_DATA).running).toBe(running);

    expect(installed).toEqual([state, commander]);
    expect(finished).toHaveLength(1);
    expect(finished[0].state).toBe(state);
    expect(finished[0].bus).toBe(core.bus);
    expect(finished[0].settingsPath).toBe("C:/data/Settings/Mirabox/global-settings.json");
  });

  it("gives the sim the bus, the track store, the build's flags and loggers of its own", () => {
    const seen: SimStateDeps[] = [];
    implement("sim.createState", (deps) => seen.push(deps as SimStateDeps));
    const { core, adapter } = createFakeCore();
    const features = { trafficRejoin: true };

    initSim({ ...core, features }, createFakeProduct(), TRACK_DATA);

    expect(seen).toHaveLength(1);
    expect(seen[0].bus).toBe(core.bus);
    expect(seen[0].tracks).toBe(TRACK_DATA.store);
    expect(seen[0].features).toBe(features);
    expect(adapter.scopes).toEqual([]);
    seen[0].createLogger("SimState");
    expect(adapter.scopes).toEqual(["SimState"]);
  });

  it("hands on the Race Engineer with the runtime the sim made for it, and makes none without one", () => {
    const runtime = { name: "runtime" };
    implement("running.createEngineerRuntime", () => runtime);
    const product = createFakeProduct();
    const { core } = createFakeCore();

    expect(initSim(core, product, TRACK_DATA).engineer).toEqual({ module: product.raceEngineer, runtime });

    callLog.length = 0;
    const silent: PluginProduct = { sim: product.sim, actions: product.actions };
    expect(initSim(core, silent, TRACK_DATA)).not.toHaveProperty("engineer");
    expect(callLog).not.toContain("running.createEngineerRuntime");
  });
});
