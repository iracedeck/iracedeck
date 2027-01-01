import { _resetAudioScenarios, initializeAudioScenarios } from "@iracedeck/audio-scenarios";
import {
  forgetBriefings,
  forgetSaidAboutCars,
  readRaceEngineerState,
  registerPitCrew,
} from "@iracedeck/audio-scenarios/pit-crew";
import { _resetEventBus, type IEventBus, initializeEventBus, type SimEventOf } from "@iracedeck/event-bus";
import { silentLogger } from "@iracedeck/logger";
import { createFakeStateSource } from "@iracedeck/sim-contract/testing";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { createIracingSimRuntime, type SimRuntime } from "./sim-runtime.js";
import { type RaceEngineerWiringDeps, wireRaceEngineer } from "./wire-race-engineer.js";

// Hoisted with the mock below, which reads it when registerPitCrew is called.
const order = vi.hoisted((): string[] => []);

vi.mock("@iracedeck/audio-scenarios/pit-crew", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  forgetBriefings: vi.fn(),
  forgetSaidAboutCars: vi.fn(),
  registerPitCrew: vi.fn(() => order.push("registerPitCrew")),
}));

const bus = { subscribe: vi.fn((event: string) => order.push(`subscribe:${event}`)) };

// The settings package is real here: getGlobalSettings() answers the schema defaults, which
// is all these routing tests need. pit-crew-deps.test.ts swaps the settings.
function deps(extra: Partial<RaceEngineerWiringDeps> = {}): RaceEngineerWiringDeps {
  return {
    logger: silentLogger,
    sim: createIracingSimRuntime(createFakeStateSource()),
    voice: { driverNames: [] },
    trafficRejoin: false,
    ...extra,
  };
}

describe("wireRaceEngineer", () => {
  beforeEach(() => {
    order.length = 0;
    vi.clearAllMocks();
  });

  it("subscribes every cache before registerPitCrew, whose where: clauses read them", () => {
    wireRaceEngineer(bus as never, deps());

    const register = order.indexOf("registerPitCrew");
    expect(register).toBeGreaterThan(0);
    expect(order.slice(0, register)).toEqual([
      "subscribe:lap.completed",
      "subscribe:session.changed",
      "subscribe:cornerName.approaching",
      "subscribe:race.finished",
      "subscribe:overtake.completed",
      "subscribe:overtake.lost",
      "subscribe:incident.scored",
    ]);
  });

  it("passes the built dependencies, with an override winning", () => {
    const getQualifyingInvalidationSnapshot = vi.fn(() => null);

    const passed = wireRaceEngineer(bus as never, deps({ overrides: { getQualifyingInvalidationSnapshot } }));

    expect(vi.mocked(registerPitCrew)).toHaveBeenCalledExactlyOnceWith(bus, passed);
    expect(passed.getQualifyingInvalidationSnapshot).toBe(getQualifyingInvalidationSnapshot);
    expect(Object.keys(passed)).toHaveLength(49);
  });

  it("drops an override whose value is undefined rather than erasing the built dependency", () => {
    const built = wireRaceEngineer(bus as never, deps()).getSessionStartSnapshot;

    const passed = wireRaceEngineer(bus as never, deps({ overrides: { getSessionStartSnapshot: undefined } }));

    expect(typeof built).toBe("function");
    expect(typeof passed.getSessionStartSnapshot).toBe("function");
    expect(Object.values(passed).every((value) => value !== undefined)).toBe(true);
  });

  it("forgets what was said about each car, and the last briefings, on every new connection, and on no other update (#2110, #1117)", () => {
    let telemetry: object | null = null;
    let tick = (): void => {};
    const sim = {
      ...createIracingSimRuntime(createFakeStateSource()),
      getLatestTelemetry: () => telemetry,
      onTick: (listener: () => void) => ((tick = listener), () => {}),
    } as SimRuntime;
    const update = (next: object | null): number => {
      telemetry = next;
      tick();

      return vi.mocked(forgetSaidAboutCars).mock.calls.length;
    };

    wireRaceEngineer(bus as never, deps({ sim }));

    expect([update(null), update({}), update({}), update(null), update({})]).toEqual([0, 1, 1, 1, 2]);
    expect(forgetBriefings).toHaveBeenCalledTimes(2);
  });

  it("passes no override key when given none", () => {
    const passed = wireRaceEngineer(bus as never, deps());

    expect(Object.values(passed).every((value) => value !== undefined)).toBe(true);
  });
});

// The pause and the live-view exit (issue #1759) reach the engine through no
// dependency of the wiring's: every audio owner subscribes on the bus it is
// registered with. So this registers the REAL pit crew on a real bus, the way
// a plugin does, and reads the result the way the Telemetry Snapshot's Race
// Engineer section does (`readRaceEngineerState`, #1387): the scheduler's
// context and each imperative engine's own `simPaused`. The engines bind to
// the first bus they are registered with and their resets are not exported,
// so one wired bus serves the whole block.
describe("the context edges on the wired bus (issue #1759)", () => {
  /** Nothing here plays a clip, so an audio service whose every method does nothing is all the engine needs. */
  const silentAudio = new Proxy({}, { get: () => vi.fn() }) as unknown as Parameters<
    typeof initializeAudioScenarios
  >[1];

  const EMPTY_MANIFEST: Parameters<typeof initializeAudioScenarios>[2] = {
    clips: [],
    ambientLoop: "",
    ticks: { open: "", close: "" },
  };

  function publish<E extends "sim.pauseChanged" | "sim.liveViewChanged">(
    bus: IEventBus,
    event: E,
    data: SimEventOf<E>["data"],
  ): void {
    bus.publish({ event, timestamp: Date.now(), telemetry: null, data } as SimEventOf<E>);
  }

  /** The scheduler's context as the snapshot's Race Engineer section reports it. */
  function contextAsTheSnapshotReadsIt(): unknown {
    const state = readRaceEngineerState();

    if (!state.initialized || "error" in state.engine) throw new Error("the engine did not describe itself");

    return state.engine.context;
  }

  /** What the snapshot's Race Engineer section says about a pause: the scheduler's flag and each engine's own. */
  function pauseAsTheSnapshotReadsIt(): Record<string, unknown> {
    const state = readRaceEngineerState();

    if (!state.initialized || "error" in state.engine) throw new Error("the engine did not describe itself");

    const flag = (part: unknown): unknown => (part as { simPaused?: unknown }).simPaused;

    return {
      scheduler: state.engine.context.paused,
      radar: flag(state.families.radar),
      spotter: flag(state.families.spotter),
      pitSpeeding: flag(state.families.pitSpeeding),
      limiterCue: flag(state.families.limiterCue),
      pitExitCue: flag(state.families.pitExitCue),
    };
  }

  const ALL = (paused: boolean): Record<string, boolean> => ({
    scheduler: paused,
    radar: paused,
    spotter: paused,
    pitSpeeding: paused,
    limiterCue: paused,
    pitExitCue: paused,
  });

  describe("with the pit crew registered", () => {
    let bus: IEventBus;

    // The plugins' sequence: the bus, the engine, then the wiring, with the real `registerPitCrew`.
    beforeAll(async () => {
      const actual = await vi.importActual<typeof import("@iracedeck/audio-scenarios/pit-crew")>(
        "@iracedeck/audio-scenarios/pit-crew",
      );

      vi.mocked(registerPitCrew).mockImplementationOnce(actual.registerPitCrew);
      bus = initializeEventBus(silentLogger);
      initializeAudioScenarios(bus, silentAudio, EMPTY_MANIFEST, silentLogger);
      wireRaceEngineer(bus, deps());
    });

    afterAll(() => {
      _resetAudioScenarios();
      _resetEventBus();
    });

    it("a sim.pauseChanged reaches the scheduler and every imperative engine, and the snapshot reports each", () => {
      expect(pauseAsTheSnapshotReadsIt()).toEqual(ALL(false));

      publish(bus, "sim.pauseChanged", { from: false, to: true });

      expect(pauseAsTheSnapshotReadsIt()).toEqual(ALL(true));
      expect(contextAsTheSnapshotReadsIt()).toEqual({
        paused: true,
        contextGeneration: 1,
        lastContextChange: "sim paused",
      });

      publish(bus, "sim.pauseChanged", { from: true, to: false });

      expect(pauseAsTheSnapshotReadsIt()).toEqual(ALL(false));
    });

    it("a sim.liveViewChanged leaving the live view bumps the context the snapshot reports, and pauses nothing", () => {
      const before = contextAsTheSnapshotReadsIt() as { contextGeneration: number };

      publish(bus, "sim.liveViewChanged", { from: false, to: true });

      expect(contextAsTheSnapshotReadsIt()).toEqual({
        paused: false,
        contextGeneration: before.contextGeneration + 1,
        lastContextChange: "live view left",
      });
      expect(pauseAsTheSnapshotReadsIt()).toEqual(ALL(false));
    });
  });

  describe("control: with registerPitCrew left out", () => {
    afterAll(() => {
      _resetAudioScenarios();
      _resetEventBus();
    });

    it("the scheduler still hears the pause, and no engine does", () => {
      // The scheduler's edges are the engine's own subscriptions; the
      // engines' are registerPitCrew's. A wiring that stopped registering the
      // pit crew would leave the scheduler alone paused. The engines here are
      // the ones bound to the block above's bus, left running.
      const bus = initializeEventBus(silentLogger);

      initializeAudioScenarios(bus, silentAudio, EMPTY_MANIFEST, silentLogger);
      wireRaceEngineer(bus, deps());
      publish(bus, "sim.pauseChanged", { from: false, to: true });

      expect(pauseAsTheSnapshotReadsIt()).toEqual({ ...ALL(false), scheduler: true });
    });
  });
});
