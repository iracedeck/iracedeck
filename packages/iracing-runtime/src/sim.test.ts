import { PROFILE_SWITCH_SESSION_KINDS } from "@iracedeck/app-constants";
import { silentLogger } from "@iracedeck/logger";
import type { RunningSim, SimSubscriberDeps, SimTrackReaders } from "@iracedeck/plugin-runtime";
import { callLog, implement, resetRecorder, stub } from "@iracedeck/plugin-runtime/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { iracingSim } from "./sim.js";
import { createUsageSim } from "./usage-sim.js";

vi.mock("@iracedeck/deck-iracing", async (io) =>
  (await import("@iracedeck/plugin-runtime/testing")).recordedModule(io),
);
vi.mock("@iracedeck/replay-engine", async (io) =>
  (await import("@iracedeck/plugin-runtime/testing")).recordedModule(io),
);
vi.mock("@iracedeck/sim-events-iracing", async (io) =>
  (await import("@iracedeck/plugin-runtime/testing")).recordedModule(io),
);
vi.mock("@iracedeck/iracing-native", async (io) =>
  (await import("@iracedeck/plugin-runtime/testing")).recordedModule(io),
);
vi.mock("@iracedeck/race-engineer-wiring", async () =>
  (await import("./test-support/module-mocks.js")).raceEngineerWiringMock(),
);

const SETTINGS_PATH = "C:/data/Settings/Mirabox/global-settings.json";
const bus = stub("bus");
const scopes: string[] = [];
const createLogger = (scope: string) => {
  scopes.push(scope);

  return silentLogger;
};

/** The sim phase's calls, in its order (`plugin-runtime`'s `phases/sim.ts`, which its own test pins). */
function startSim(
  tracks: SimTrackReaders = trackStore(),
  features: Parameters<typeof iracingSim.createState>[0]["features"] = {},
): RunningSim {
  const state = iracingSim.createState({ bus, createLogger, tracks, features });

  iracingSim.createCommander({ createLogger });

  return iracingSim.finishStart({ bus, createLogger, state, settingsPath: SETTINGS_PATH });
}

/** A track store whose loaders answer `section`, `laps` and `zone`, and keep what they were asked. */
function trackStore(
  section: unknown = null,
  laps: unknown = null,
  zone: unknown = null,
): SimTrackReaders & { loads: unknown[]; fuelLoads: unknown[][]; zoneLoads: unknown[] } {
  const loads: unknown[] = [];
  const fuelLoads: unknown[][] = [];
  const zoneLoads: unknown[] = [];

  return {
    loads,
    fuelLoads,
    zoneLoads,
    load: (track) => {
      loads.push(track);

      return section as ReturnType<SimTrackReaders["load"]>;
    },
    loadFuelLaps: (track, car) => {
      fuelLoads.push([track, car]);

      return laps as ReturnType<SimTrackReaders["loadFuelLaps"]>;
    },
    loadPitZone: (track) => {
      zoneLoads.push(track);

      return zone as ReturnType<SimTrackReaders["loadPitZone"]>;
    },
  };
}

describe("iracingSim (#2293)", () => {
  beforeEach(() => {
    resetRecorder();
    scopes.length = 0;
    // The camera catalog registers an exit flush; keep it off the test worker.
    vi.spyOn(process, "on").mockReturnValue(process);
  });
  afterEach(() => vi.restoreAllMocks());

  it("builds the translator's options, constructs the translator, makes the neutral state and the commander, feeds live positions through the controller and starts the camera catalog", () => {
    startSim();

    // Building the host's sim calls nothing: each member calls through when used.
    expect(callLog).toEqual([
      "getController",
      "createIracingTranslatorOptions",
      "initializeSimEventsIracing",
      "createReplayStateGroup",
      "createCameraStateGroup",
      "createIracingStateSource",
      "createIracingCommander",
      "getController",
      "getController().setLivePositionsProvider",
      // The camera catalog (#1653): its path beside the settings file, its banner, its load.
      "resolveCameraCatalogPath",
      "createCameraCatalogRejectionReporter",
      "createCameraCatalogService",
      "createCameraCatalogService().start",
    ]);
    expect(scopes).toEqual(["SimEventsIracing", "SimState", "SimCommander", "CameraCatalog"]);
  });

  it("builds the camera catalog beside the settings file, with the rejection banner, flushes it on exit and removes groups through it, sparing the running session's (#1653, #1987)", () => {
    const catalog = {
      start: vi.fn(() => Promise.resolve()),
      flushSync: vi.fn(),
      remove: vi.fn(),
      removeUnseen: vi.fn(),
    };
    const serviceOptions: Record<string, unknown>[] = [];
    const reporter = (): void => undefined;
    implement("resolveCameraCatalogPath", (settingsPath) => `${String(settingsPath)} -> cameras.json`);
    implement("createCameraCatalogRejectionReporter", () => reporter);
    implement("createCameraCatalogService", (options) => {
      serviceOptions.push(options as Record<string, unknown>);

      return catalog;
    });

    const { cameraGroups } = startSim();

    cameraGroups?.remove("TV1");
    expect(catalog.remove).toHaveBeenCalledExactlyOnceWith("TV1");

    const sessionInfo = { name: "session info" };
    const current = { groups: ["Cockpit"] };
    implement("getController().getSessionInfo", () => sessionInfo);
    implement("readCurrentCameraGroups", (info) => (info === sessionInfo ? current : null));
    cameraGroups?.removeUnseen(30);
    implement("readCurrentCameraGroups", () => null);
    cameraGroups?.removeUnseen(null);
    expect(catalog.removeUnseen.mock.calls).toEqual([
      [30, current.groups],
      [null, []],
    ]);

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

  it("makes the Race Engineer's runtime only when asked, over the state source createState made (#714)", () => {
    const state = { name: "state" };
    const runtime = { isRaceFinished: () => false };
    const readers: unknown[] = [];
    implement("createIracingStateSource", () => state);
    implement("createIracingSimRuntime", (source) => {
      readers.push(source);

      return runtime;
    });

    const running = startSim();

    expect(readers).toEqual([]);
    expect(running.createEngineerRuntime()).toBe(runtime);
    expect(readers).toEqual([state]);
  });

  describe("the host's sim (#1500)", () => {
    it("reads the session kind and the raw session type from the translator", () => {
      implement("getSessionKind", () => "qualifying");
      implement("getSessionType", () => "Lone Qualify");
      const { host } = startSim();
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
      const { host } = startSim();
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
      const { host } = startSim();
      callLog.length = 0;
      const listener = (): void => undefined;

      expect(host.onSimTerminated(listener)).toBe(unsubscribe);
      expect(registered).toEqual([listener]);
      expect(callLog).toEqual(["onIRacingTerminated"]);
    });
  });

  describe("the usage data client's sim (#1814)", () => {
    it("is built with the rest and calls nothing until a member is used", () => {
      const sim = startSim();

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
      const { usage } = startSim();
      callLog.length = 0;

      expect(usage.getSessionDescriptor()).toBe(descriptor);
      expect(usage.isPlayerOnTrack()).toBe(true);
      expect(callLog).toEqual(["getSessionDescriptor", "isPlayerOnTrack"]);
    });

    it("answers the connection from the controller", () => {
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
      const { usage } = startSim();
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
    ])("maps the controller's current DisplayUnits through unitSystemOf: %s", (_label, telemetry, expected) => {
      const getCurrentTelemetry = vi.fn(() => telemetry);
      const sim = createUsageSim({ bus: undefined as never, controller: { getCurrentTelemetry } as never });

      expect(sim.getUnitSystem()).toBe(expected);
      expect(getCurrentTelemetry).toHaveBeenCalledTimes(1);
    });

    it("reads the units from the sim's own controller, never the translator's latest telemetry", () => {
      implement("getLatestTelemetry", () => ({ DisplayUnits: 0 }));
      implement("getController().getCurrentTelemetry", () => ({ DisplayUnits: 1 }));
      const { usage } = startSim();
      callLog.length = 0;

      expect(usage.getUnitSystem()).toBe("metric");
      expect(callLog).toEqual(["getController().getCurrentTelemetry"]);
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

      startSim(trackStore(), features);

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
    const controller = stub("controller");
    implement("getController", () => controller);
    const store = trackStore(section, laps, zone);

    startSim(store);

    expect(seen).toHaveLength(1);
    expect(seen[0][0]).toBe(bus);
    expect(seen[0][1]).toBe(controller);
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

describe("iracingSim's input", () => {
  beforeEach(() => resetRecorder());

  it("constructs the native layer once and sends every member to its own native call", () => {
    const input = iracingSim.createInput();

    expect(callLog).toEqual(["new IRacingNative"]);
    callLog.length = 0;

    input.sendKeyDown([1]);
    input.sendKeyUp([1]);
    input.sendKeySequence([[1]]);
    input.setClipboardText("text");
    input.focusWindow();
    input.movePointer(0.5, 0.5);
    input.getElevationStatus();

    expect(callLog).toEqual([
      "new IRacingNative().sendScanKeyDown",
      "new IRacingNative().sendScanKeyUp",
      "new IRacingNative().sendScanKeySequence",
      "new IRacingNative().setClipboardText",
      "new IRacingNative().focusIRacingWindow",
      "new IRacingNative().moveMouseToIRacingWindow",
      "new IRacingNative().getElevationStatus",
    ]);
  });
});

describe("iracingSim's subscribers (#2293)", () => {
  beforeEach(() => {
    resetRecorder();
    vi.spyOn(process, "on").mockReturnValue(process);
  });
  afterEach(() => vi.restoreAllMocks());

  /** The names the controller is subscribed under, once each subscriber has started. */
  function startSubscribers(replayStore?: SimSubscriberDeps["replayStore"]) {
    const subscribed: unknown[] = [];
    implement("getController().subscribe", (name) => subscribed.push(name));
    const input = iracingSim.createInput();
    const subscribers = startSim().subscribers({ createLogger, input, ...(replayStore ? { replayStore } : {}) });
    const names = subscribers.map(({ name }) => name);

    expect(subscribed, "nothing is subscribed before it is started").toEqual([]);

    for (const subscriber of subscribers) subscriber.start();

    expect(subscribed).toEqual(names);

    return names;
  }

  it("are the elevation check, the session string check, the replay session and the camera catalog, in that order", () => {
    expect(startSubscribers(stub("replayStore"))).toEqual([
      "elevation-check",
      "session-string-check",
      "replay-session",
      "camera-catalog",
    ]);
  });

  it("leave the replay session out when the product has no replay", () => {
    expect(startSubscribers()).toEqual(["elevation-check", "session-string-check", "camera-catalog"]);
  });
});

describe("iracingSim's banners (#1814)", () => {
  it("names every banner deck-iracing raises, so usage data counts each under its own ID", async () => {
    const exported = Object.entries(await vi.importActual<Record<string, unknown>>("@iracedeck/deck-iracing")).flatMap(
      ([name, value]) => (/_WARNING_ID$/.test(name) && typeof value === "string" ? [value] : []),
    );

    expect([...iracingSim.warningIds].sort()).toEqual(exported.sort());
    expect(iracingSim.warningIds).toEqual([
      "elevation-mismatch",
      "camera-catalog-rejected",
      "session-info-legacy-mode",
    ]);
  });
});

describe("iracingSim's native add-on", () => {
  it("keeps the names support knows it by: the banner's ID, the file in the log line and the snapshot's key", () => {
    const { loadStatus, ...words } = iracingSim.native;

    expect(loadStatus).toBeDefined();
    expect(words).toEqual({
      key: "iracing",
      warningId: "native-addon-iracing",
      logSubject: "iRacing native addon (iracing_native.node)",
      logConsequence: "iRacing will read as not running",
      component: "iRacing component",
      bannerConsequence: "keys cannot read or control iRacing",
    });
  });
});

describe("the session kinds the profile switch maps (#1500)", () => {
  // iRacing's SessionType strings, the classifier's and two it does not know,
  // each in a live session, a saved replay and with no SimMode at all.
  // `sim.ts` checks that the two kind types agree; this checks that the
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
