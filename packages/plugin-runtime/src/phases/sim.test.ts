import { PROFILE_SWITCH_SESSION_KINDS } from "@iracedeck/app-constants";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { cleanupTempBinDirs, createHost } from "../test-support/fake-host.js";
import { callLog, implement, resetRecorder } from "../test-support/recorder.js";
import type { TrackData } from "../types.js";
import { initCore } from "./core.js";
import { createUsageSim, initSim } from "./sim.js";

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

/** A track store whose loaders answer `section`, `laps` and `zone`, and keep what they were asked. */
function trackData(
  section: unknown = null,
  laps: unknown = null,
  zone: unknown = null,
): TrackData & { loads: unknown[]; fuelLoads: unknown[][]; zoneLoads: unknown[] } {
  const loads: unknown[] = [];
  const fuelLoads: unknown[][] = [];
  const zoneLoads: unknown[] = [];

  return {
    loads,
    fuelLoads,
    zoneLoads,
    directory: "C:/data/Track Data",
    store: {
      directory: "C:/data/Track Data",
      load: (track) => {
        loads.push(track);

        return section as ReturnType<TrackData["store"]["load"]>;
      },
      loadFuelLaps: (track, car) => {
        fuelLoads.push([track, car]);

        return laps as ReturnType<TrackData["store"]["loadFuelLaps"]>;
      },
      recordSample: () => true,
      recordFuelLap: () => true,
      loadPitZone: (track) => {
        zoneLoads.push(track);

        return zone as ReturnType<TrackData["store"]["loadPitZone"]>;
      },
      recordPitZoneClip: () => true,
      flushSync: () => undefined,
    },
  };
}

describe("initSim", () => {
  beforeEach(() => {
    resetRecorder();
    // The camera catalog registers an exit flush; keep it off the test worker.
    vi.spyOn(process, "on").mockReturnValue(process);
  });
  afterEach(() => vi.restoreAllMocks());
  afterAll(() => cleanupTempBinDirs());

  it("builds the translator's options, constructs the translator, installs the neutral state and commander, feeds live positions through core.controller, starts the camera catalog, then hands out the runtime and the host's sim", () => {
    const host = createHost();
    const core = initCore(host);
    callLog.length = 0;
    host.adapter.scopes.length = 0;

    initSim(core, trackData());

    // Unfiltered but for the settings reads: a bare "getController" here would
    // mean the phase went back to the singleton instead of core.controller.
    // Building the host's sim calls nothing: each member calls through when used.
    expect(callLog.filter((n) => n !== "getGlobalSettings")).toEqual([
      "createIracingTranslatorOptions",
      "initializeSimEventsIracing",
      "createIracingStateSource",
      "initializeSimState",
      "createIracingCommander",
      "initializeSimCommander",
      "getController().setLivePositionsProvider",
      // The camera catalog (#1653): its path beside the settings file, its banner, its load.
      "getPluginPlatform",
      "resolveSettingsStorePath",
      "resolveCameraCatalogPath",
      "createCameraCatalogRejectionReporter",
      "createCameraCatalogService",
      "createCameraCatalogService().start",
      "createIracingSimRuntime",
    ]);
    expect(host.adapter.scopes).toEqual(["SimEventsIracing", "SimState", "SimCommander", "CameraCatalog"]);
  });

  it("builds the camera catalog beside the settings file, with the rejection banner, flushes it on exit and hands it out (#1653)", () => {
    const catalog = { start: vi.fn(() => Promise.resolve()), flushSync: vi.fn() };
    const serviceOptions: Record<string, unknown>[] = [];
    const reporter = (): void => undefined;
    implement("getPluginPlatform", () => "mirabox");
    implement("resolveSettingsStorePath", (options) => {
      expect(options).toEqual({ platform: "mirabox", env: process.env });

      return "C:/data/Settings/Mirabox/global-settings.json";
    });
    implement("resolveCameraCatalogPath", (settingsPath) => `${String(settingsPath)} -> cameras.json`);
    implement("createCameraCatalogRejectionReporter", () => reporter);
    implement("createCameraCatalogService", (options) => {
      serviceOptions.push(options as Record<string, unknown>);

      return catalog;
    });

    const sim = initSim(initCore(createHost()), trackData());

    expect(sim.cameraCatalog).toBe(catalog);
    expect(serviceOptions).toHaveLength(1);
    expect(serviceOptions[0].path).toBe("C:/data/Settings/Mirabox/global-settings.json -> cameras.json");
    expect(serviceOptions[0].onRejected).toBe(reporter);
    expect(catalog.start).toHaveBeenCalledOnce();

    const exitHandlers = vi
      .mocked(process.on)
      .mock.calls.filter(([event]) => event === "exit")
      .map(([, handler]) => handler as () => void);

    expect(exitHandlers).toHaveLength(1);
    exitHandlers[0]();
    expect(catalog.flushSync).toHaveBeenCalledOnce();
  });

  it("returns the runtime createIracingSimRuntime built", () => {
    const runtime = { isRaceFinished: () => false };
    implement("createIracingSimRuntime", () => runtime);

    expect(initSim(initCore(createHost()), trackData()).runtime).toBe(runtime);
  });

  it("gives the deck and the Race Engineer the same state source, and the deck iRacing's commander (#714)", () => {
    const state = { name: "state" };
    const commander = { name: "commander" };
    const installed: Record<string, unknown> = {};
    implement("createIracingStateSource", () => state);
    implement("createIracingCommander", () => commander);
    implement("initializeSimState", (source) => (installed.state = source));
    implement("initializeSimCommander", (given) => (installed.commander = given));
    implement("createIracingSimRuntime", (source) => (installed.runtimeState = source));

    initSim(initCore(createHost()), trackData());

    expect(installed.state).toBe(state);
    expect(installed.commander).toBe(commander);
    expect(installed.runtimeState).toBe(state);
  });

  describe("the host's sim (#1500)", () => {
    it("reads the session kind and the raw session type from the translator", () => {
      implement("getSessionKind", () => "qualifying");
      implement("getSessionType", () => "Lone Qualify");
      const { host } = initSim(initCore(createHost()), trackData());
      callLog.length = 0;

      expect(host.getSessionKind()).toBe("qualifying");
      expect(host.getRawSessionType()).toBe("Lone Qualify");
      expect(callLog).toEqual(["getSessionKind", "getSessionType"]);
    });

    it("subscribes a tick listener through the translator's after-tick registry and hands back its unsubscribe", () => {
      const unsubscribe = (): void => undefined;
      const registered: unknown[] = [];
      implement("onTranslatorTick", (listener) => {
        registered.push(listener);

        return unsubscribe;
      });
      const { host } = initSim(initCore(createHost()), trackData());
      callLog.length = 0;
      const listener = (): void => undefined;

      expect(host.onTick(listener)).toBe(unsubscribe);
      expect(registered).toEqual([listener]);
      expect(callLog).toEqual(["onTranslatorTick"]);
    });

    it("subscribes a sim-terminated listener through the app monitor and hands back its unsubscribe", () => {
      const unsubscribe = (): void => undefined;
      const registered: unknown[] = [];
      implement("onIRacingTerminated", (listener) => {
        registered.push(listener);

        return unsubscribe;
      });
      const { host } = initSim(initCore(createHost()), trackData());
      callLog.length = 0;
      const listener = (): void => undefined;

      expect(host.onSimTerminated(listener)).toBe(unsubscribe);
      expect(registered).toEqual([listener]);
      expect(callLog).toEqual(["onIRacingTerminated"]);
    });
  });

  describe("the usage data client's sim (#1814)", () => {
    it("is built with the rest and calls nothing until a member is used", () => {
      const host = createHost();
      const core = initCore(host);
      callLog.length = 0;

      const sim = initSim(core, trackData());

      expect(Object.keys(sim.usage).sort()).toEqual([
        "getSessionDescriptor",
        "getUnitSystem",
        "isConnected",
        "isPlayerOnTrack",
        "onIncident",
        "onPitStop",
        "onSessionChanged",
        "onSimTerminated",
        "onTick",
        "raceFacts",
      ]);
      expect(sim.usage.raceFacts).toEqual({ incidents: true, refuelling: true, tires: true });
      expect(
        callLog.filter((n) =>
          /Descriptor|OnTrack|Telemetry|Connection|session\.changed|incident\.|pitStop\.completed/.test(n),
        ),
      ).toEqual([]);
    });

    it("reads the session descriptor and the on-track state from the translator", () => {
      const descriptor = { sim: "iracing", kind: "race" };
      implement("getSessionDescriptor", () => descriptor);
      implement("isPlayerOnTrack", () => true);
      const { usage } = initSim(initCore(createHost()), trackData());
      callLog.length = 0;

      expect(usage.getSessionDescriptor()).toBe(descriptor);
      expect(usage.isPlayerOnTrack()).toBe(true);
      expect(callLog).toEqual(["getSessionDescriptor", "isPlayerOnTrack"]);
    });

    it("answers the connection from the core's controller", () => {
      const statuses = [true, false];
      const sim = createUsageSim({
        bus: undefined as never,
        controller: { getConnectionStatus: () => statuses.shift() } as never,
      });

      expect([sim.isConnected(), sim.isConnected()]).toEqual([true, false]);
    });

    it("subscribes ticks through the translator's after-tick hook and exits through the app monitor", () => {
      const tickOff = (): void => undefined;
      const exitOff = (): void => undefined;
      const ticks: unknown[] = [];
      const exits: unknown[] = [];
      implement("onTranslatorTick", (listener) => {
        ticks.push(listener);

        return tickOff;
      });
      implement("onIRacingTerminated", (listener) => {
        exits.push(listener);

        return exitOff;
      });
      const { usage } = initSim(initCore(createHost()), trackData());
      const listener = (): void => undefined;

      expect(usage.onTick(listener)).toBe(tickOff);
      expect(usage.onSimTerminated(listener)).toBe(exitOff);
      expect(ticks).toEqual([listener]);
      expect(exits).toEqual([listener]);
    });

    it("follows the bus's session.changed, calling the listener with no payload, and hands back its unsubscribe", () => {
      const off = (): void => undefined;
      const subscriptions: [string, (event: unknown) => void][] = [];
      const bus = {
        subscribe: (name: string, handler: (event: unknown) => void) => {
          subscriptions.push([name, handler]);

          return off;
        },
      };
      const sim = createUsageSim({ bus: bus as never, controller: undefined as never });
      const calls: unknown[][] = [];

      expect(sim.onSessionChanged((...args: unknown[]) => calls.push(args))).toBe(off);
      expect(subscriptions.map(([name]) => name)).toEqual(["session.changed"]);
      subscriptions[0][1]({ name: "session.changed", payload: { from: 1, to: 2 } });
      expect(calls).toEqual([[]]);
    });

    it.each([
      ["onIncident", ["incident.occurred", "incident.unannounced"], { points: 4, replaces: 1 }],
      ["onPitStop", ["pitStop.completed"], { refuelled: true, tiresChanged: null }],
    ] as const)("%s follows the bus's %j, handing on the payload (#1883)", (member, names, data) => {
      const handlers = new Map<string, (event: unknown) => void>();
      const bus = {
        subscribe: (event: string, handler: (event: unknown) => void) => {
          handlers.set(event, handler);

          return () => handlers.delete(event);
        },
      };
      const sim = createUsageSim({ bus: bus as never, controller: undefined as never });
      const heard: unknown[] = [];
      const off = sim[member]((payload: unknown) => heard.push(payload));

      expect([...handlers.keys()]).toEqual(names);

      for (const [event, handler] of handlers) handler({ event, data });

      expect(heard).toEqual(names.map(() => data));
      off();
      expect(handlers.size).toBe(0);
    });

    it.each([
      ["no telemetry yet", null, null],
      ["telemetry without DisplayUnits", {}, null],
      ["metric (1)", { DisplayUnits: 1 }, "metric"],
      ["imperial (0)", { DisplayUnits: 0 }, "imperial"],
    ])("maps the controller's current DisplayUnits through unitSystemOf: %s", async (_label, telemetry, expected) => {
      const { unitSystemOf } =
        await vi.importActual<typeof import("@iracedeck/deck-iracing")>("@iracedeck/deck-iracing");
      implement("unitSystemOf", (units) => unitSystemOf(units as number));
      const getCurrentTelemetry = vi.fn(() => telemetry);
      const sim = createUsageSim({ bus: undefined as never, controller: { getCurrentTelemetry } as never });

      expect(sim.getUnitSystem()).toBe(expected);
      expect(getCurrentTelemetry).toHaveBeenCalledTimes(1);
      // unitSystemOf is asked only when the sim has said.
      expect(callLog.filter((n) => n === "unitSystemOf")).toHaveLength(expected === null ? 0 : 1);
    });

    it("initSim's sim reads the units from the core's controller, never the translator's latest telemetry", async () => {
      const { unitSystemOf } =
        await vi.importActual<typeof import("@iracedeck/deck-iracing")>("@iracedeck/deck-iracing");
      implement("unitSystemOf", (units) => unitSystemOf(units as number));
      implement("getLatestTelemetry", () => ({ DisplayUnits: 0 }));
      implement("getController().getCurrentTelemetry", () => ({ DisplayUnits: 1 }));
      const { usage } = initSim(initCore(createHost()), trackData());
      callLog.length = 0;

      expect(usage.getUnitSystem()).toBe("metric");
      expect(callLog).toEqual(["getController().getCurrentTelemetry", "unitSystemOf"]);
    });
  });

  it.each([
    [{ trafficRejoin: true }, true],
    [{ trafficRejoin: false }, false],
    [{}, false],
  ])(
    "hands the translator the build's trafficRejoin flag: %o runs the rejoin detector = %s (#1113)",
    (features, on) => {
      const seen: unknown[][] = [];
      implement("initializeSimEventsIracing", (...args) => seen.push(args));

      initSim({ ...initCore(createHost()), features }, trackData());

      expect((seen[0][3] as Record<string, unknown>).trafficRejoin).toBe(on);
    },
  );

  it("hands the translator the options the Race Engineer's wiring built, untouched (#1378), beside the track store's readers (#1112, #1081, #2067)", () => {
    const fuelMargin = (): number => 0.5;
    const options = { getFuelLapsLeftMarginLaps: fuelMargin };
    implement("createIracingTranslatorOptions", () => options);
    const seen: unknown[][] = [];
    implement("initializeSimEventsIracing", (...args) => seen.push(args));
    const section = { name: "pit-lane section" };
    const laps = [{ lap: 7 }];
    const zone = { clips: [] };
    const store = trackData(section, laps, zone);

    const core = initCore(createHost());
    initSim(core, store);

    expect(seen).toHaveLength(1);
    expect(seen[0][0]).toBe(core.bus);
    expect(seen[0][1]).toBe(core.controller);
    const passed = seen[0][3] as Record<string, unknown>;
    // Every option the wiring built, the same function, and only the three loaders and the rejoin flag added.
    expect(Object.keys(passed).sort()).toEqual([
      "getFuelLapsLeftMarginLaps",
      "loadFuelLaps",
      "loadPitLaneLandmarks",
      "loadPitZone",
      "trafficRejoin",
    ]);
    expect(passed.getFuelLapsLeftMarginLaps).toBe(fuelMargin);
    // A config.json carrying no flags runs no rejoin detector (#1113).
    expect(passed.trafficRejoin).toBe(false);
    // The wiring's own object is not written to: the scenario harness builds the same options.
    expect(Object.keys(options)).toEqual(["getFuelLapsLeftMarginLaps"]);

    // Each loader asks the store only when the translator calls it, and answers what the store answers.
    expect(store.loads).toEqual([]);
    const track = {
      sim: "iracing",
      trackId: 7,
      trackName: "t",
      trackConfigName: "c",
      trackLength: "1 km",
      trackLengthM: 1000,
      trackVersion: null,
    };
    expect((passed.loadPitLaneLandmarks as (track: unknown) => unknown)(track)).toBe(section);
    expect(store.loads).toEqual([track]);
    expect(store.fuelLoads).toEqual([]);
    const car = { carId: 67, carPath: "mx5" };
    expect((passed.loadFuelLaps as (track: unknown, car: unknown) => unknown)(track, car)).toBe(laps);
    expect(store.fuelLoads).toEqual([[track, car]]);
    expect((passed.loadPitZone as (track: unknown) => unknown)(track)).toBe(zone);
    expect(store.zoneLoads).toEqual([track]);
  });
});

describe("the session kinds the profile switch maps (#1500)", () => {
  // iRacing's SessionType strings, the classifier's and two it does not know,
  // each in a live session, a saved replay and with no SimMode at all.
  // `phases/sim.ts` checks that the two kind types agree; this checks that the
  // translator's classifier can produce each kind, so one both types gain
  // without a classifier entry fails here.
  const SESSION_TYPES = [
    "Offline Testing",
    "Practice",
    "Lone Practice",
    "Warmup",
    "Open Qualify",
    "Lone Qualify",
    "Race",
    "Heat Race",
    "",
  ];
  const SIM_MODES = ["full", "replay", undefined];

  it("are each produced by the translator's classifier for some input", async () => {
    const { classifySessionKind } = await vi.importActual<typeof import("@iracedeck/sim-events-iracing")>(
      "@iracedeck/sim-events-iracing",
    );
    const produced = new Set(
      SESSION_TYPES.flatMap((type) => SIM_MODES.map((mode) => classifySessionKind(type, mode))).filter(
        (kind) => kind !== null,
      ),
    );

    expect([...produced].sort()).toEqual([...PROFILE_SWITCH_SESSION_KINDS].sort());
  });
});
