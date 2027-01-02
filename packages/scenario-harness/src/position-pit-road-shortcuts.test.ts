/**
 * The position shortcuts against the real pit-road check (#1722).
 *
 * No position readout starts while the player is on pit road or out of the
 * car: each one asks in `where:` and again at speak time, reading the
 * translator's latest tick and its pit-lane answer (`getPlayerInPitLane`,
 * #1926), which is what the harness's wiring hands the catalog; the check
 * below is asked of both, as the readouts ask it. The mock boots out of the
 * car (`IsOnTrack: false`), so every shortcut whose publish reaches a
 * position readout puts the car on track first — `inCarOnTrack` for the
 * position-change and race-status buttons, while the overtake buttons'
 * `atRacingSpeed` already does. This file pins:
 *
 * - WHICH shortcuts need it, derived rather than listed: the catalog is
 *   registered for real and the position lines' own `where:` is asked
 *   about every shortcut's publish, on track and out of the car.
 * - That the setup step works the way the UI runs it — posted to
 *   `/api/telemetry` with the mock's tick loop paused.
 * - That no shortcut leaves the car on pit road for the next one (#1952): the
 *   setup step leaves `OnPitRoad` alone, so a button that did would silence
 *   every position button after it.
 *
 * That the car left on track changes no other shortcut is pinned beside the
 * overtake gate's, in `overtake-gate-shortcuts.test.ts`.
 */
import { _resetAudioScenarios, initializeAudioScenarios } from "@iracedeck/audio-scenarios";
import {
  _resetPositionReadoutCooldown,
  PERMISSIVE_OVERTAKE_GATE,
  playerOnPitRoadOrOutOfCar,
  registerPitCrew,
  stampPositionAnnouncement,
} from "@iracedeck/audio-scenarios/pit-crew";
import { createFakeAudio } from "@iracedeck/audio-service/testing";
import { _resetEventBus, getEventBus, initializeEventBus, type SimEventOf } from "@iracedeck/event-bus";
import { type TelemetryData, TrkLoc } from "@iracedeck/iracing-sdk";
import { silentLogger } from "@iracedeck/logger";
import {
  _resetSimEventsIracing,
  getLatestTelemetry,
  getPlayerInPitLane,
  initializeSimEventsIracing,
} from "@iracedeck/sim-events-iracing";
import type { FastifyInstance } from "fastify";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { getAudioAssetsManifest } from "./bootstrap-settings.js";
import { ALL_EVENT_NAMES } from "./event-names.js";
import type { MockPlatformAdapter } from "./mock-platform-adapter.js";
import { MockSDKController, type TelemetryPatch } from "./mock-sdk-controller.js";
import {
  AT_RACING_SPEED,
  IN_CAR_ON_TRACK,
  inCarOnTrack,
  SCENARIO_SHORTCUTS,
  type TelemetryStep,
} from "./scenario-shortcuts.js";
import { createServer } from "./server.js";

const PACKAGE_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * The contracts that say the player's position on an event a shortcut can
 * publish (#1722 decision 1), the places gained or lost in the pits (#1756)
 * and the pitted-cars line (#943), which ask the same check.
 */
const POSITION_READOUT_IDS = [
  "pit-crew.position-change",
  "pit-crew.race-status",
  "pit-crew.overtake-gained-position",
  "pit-crew.overtake-lost-position",
  "pit-crew.position-pit-visit",
  "pit-crew.overtake-pitted-cars",
];

/** The shortcuts `inCarOnTrack` wrapped: their first step is the shared in-car step. */
const IN_CAR_WRAPPED = SCENARIO_SHORTCUTS.filter((s) => s.telemetrySequence?.[0] === IN_CAR_ON_TRACK);

/**
 * Wrapped shortcuts that reach no readout by design: a silent control given a
 * speaking button's whole setup, so its silence is the readout's own rule and not
 * missing data — the pit stops that may have cost a place unseen, or had none to
 * lose (#2027), which the line's `where:` refuses. Each is checked below to reach no readout, so a control cannot
 * hide a button that needs the wrap.
 */
const SILENT_CONTROLS = ["position-pit-visit-uncounted-silent", "position-pit-visit-nobody-behind-silent"];

/** The shortcuts `atRacingSpeed` wrapped, which put the car on track too. */
const AT_SPEED_WRAPPED = new Set(
  SCENARIO_SHORTCUTS.filter((s) => s.telemetrySequence?.[0] === AT_RACING_SPEED).map((s) => s.id),
);

describe("which shortcuts reach a position readout", () => {
  /** The tick the readouts' check reads, switched between the two states the derivation compares. */
  let telemetry: TelemetryData | null = null;
  const ON_TRACK = { IsOnTrack: true, OnPitRoad: false, PlayerTrackSurface: TrkLoc.OnTrack } as TelemetryData;
  const OUT_OF_CAR = { IsOnTrack: false, OnPitRoad: false, PlayerTrackSurface: TrkLoc.NotInWorld } as TelemetryData;

  /** Each shortcut id, with the position readouts its publish reaches on track. */
  const reached = new Map<string, string[]>();
  /** Shortcut ids whose publish reaches a readout out of the car too — the check would not be the one deciding. */
  const reachedOutOfCar: string[] = [];
  /** Shortcut ids whose publish reaches no readout inside the shared position window (#1952). */
  const refusedInWindow: string[] = [];

  beforeAll(() => {
    const bus = initializeEventBus(silentLogger);
    const engine = initializeAudioScenarios(
      bus,
      createFakeAudio(),
      getAudioAssetsManifest(),
      silentLogger,
      () => "default",
    );
    const defineContract = vi.spyOn(engine, "defineContract");

    // Every other read these `where:`s make is opened, so the pit-road
    // check is the one that decides: a readable live position, the overtake
    // gate clear, and the race neither finished nor under a caution (the
    // defaults).
    registerPitCrew(bus, {
      getLatestTelemetry: () => telemetry,
      getLivePosition: () => ({ position: 5, classPosition: 5, isMultiClass: false }),
      getOvertakeGate: () => PERMISSIVE_OVERTAKE_GATE,
    });

    const readouts = defineContract.mock.calls
      .map(([contract]) => contract)
      .filter((contract) => POSITION_READOUT_IDS.includes(contract.id));

    // All of them, or the derivation below reads a narrower catalog than ships.
    expect(readouts.map((c) => c.id).sort()).toEqual([...POSITION_READOUT_IDS].sort());

    /** Which readouts take one of these events, with the car in `state`. */
    function readoutsTaking(
      events: readonly { event: string; data: Record<string, unknown> }[],
      state: TelemetryData,
    ): string[] {
      telemetry = state;

      return readouts
        .filter((contract) =>
          events.some(({ event, data }) => {
            if (contract.when?.event !== event) return false;

            const ev = { event, timestamp: 0, telemetry: null, data } as unknown as SimEventOf<never>;

            return contract.when.where === undefined || contract.when.where(ev as never);
          }),
        )
        .map((contract) => contract.id);
    }

    for (const shortcut of SCENARIO_SHORTCUTS) {
      if (shortcut.event === undefined) continue;

      const events = [...(shortcut.precedingEvents ?? []), { event: shortcut.event, data: shortcut.data }];
      const onTrack = readoutsTaking(events, ON_TRACK);

      if (onTrack.length > 0) reached.set(shortcut.id, onTrack);

      if (readoutsTaking(events, OUT_OF_CAR).length > 0) reachedOutOfCar.push(shortcut.id);

      stampPositionAnnouncement(Date.now(), 5);

      if (onTrack.length > 0 && readoutsTaking(events, ON_TRACK).length === 0) refusedInWindow.push(shortcut.id);

      _resetPositionReadoutCooldown();
    }
  });

  afterAll(() => {
    _resetAudioScenarios();
    _resetEventBus();
  });

  it("finds shortcuts reaching every one of the position lines — the derivation is not vacuous", () => {
    const readouts = new Set([...reached.values()].flat());

    expect([...readouts].sort()).toEqual([...POSITION_READOUT_IDS].sort());
  });

  it("is decided by the pit-road check: no shortcut reaches a position readout with the car out of it", () => {
    expect(reachedOutOfCar).toEqual([]);
  });

  it("puts the car on track first for exactly the shortcuts reaching a readout the overtake setup does not cover", () => {
    const needsIt = [...reached.keys()].filter((id) => !AT_SPEED_WRAPPED.has(id)).sort();

    expect(
      IN_CAR_WRAPPED.filter((s) => s.event !== "position.startSettled")
        .map((s) => s.id)
        .filter((id) => !SILENT_CONTROLS.includes(id))
        .sort(),
    ).toEqual(needsIt);
  });

  it("refuses inside the shared position window exactly the shortcuts whose only line is dropped there (#1952)", () => {
    // The overtake buttons are left out: their reaction is heard in the window too, but for a
    // place gained on a retirement, which has no reaction (#1874).
    const readoutOnly = (id: string): boolean =>
      (SCENARIO_SHORTCUTS.find((s) => s.id === id)?.data as { fromRetirement?: boolean } | undefined)
        ?.fromRetirement === true;
    const expected = refusedInWindow.filter((id) => !AT_SPEED_WRAPPED.has(id) || readoutOnly(id));

    expect(expected.length).toBeGreaterThan(0);
    expect(
      SCENARIO_SHORTCUTS.filter((s) => s.requires?.includes("position-readout-free"))
        .map((s) => s.id)
        .sort(),
    ).toEqual(expected.sort());
  });

  it("wraps each silent control, which reaches no position readout", () => {
    for (const id of SILENT_CONTROLS) {
      expect(IN_CAR_WRAPPED.map((s) => s.id)).toContain(id);
      expect(reached.has(id)).toBe(false);
    }
  });

  it("wraps every start-review shortcut in inCarOnTrack, with places consistent with the positions, and needs the SDK connected", () => {
    const startReview = SCENARIO_SHORTCUTS.filter((s) => s.event === "position.startSettled");

    expect(startReview.length).toBe(9);

    for (const s of startReview) {
      const d = s.data as { places: number; previousPosition: number; position: number };

      expect(s.telemetrySequence?.[0], s.id).toBe(IN_CAR_ON_TRACK);
      expect(d.previousPosition - d.position, s.id).toBe(d.places);
      // The seeded race order reaches the line through a tick, which a disconnected translator never takes,
      // and is indexed for the race presets' roster.
      expect(s.requires, s.id).toEqual(["race-preset-roster", "sdk-connected"]);
      expect(s.description, s.id).toContain('Needs the "race" or "race-oval" session preset.');
    }
  });

  it("leaves no shortcut that reaches a position readout without a step putting the car on track", () => {
    const unwrapped = [...reached.keys()].filter(
      (id) => !AT_SPEED_WRAPPED.has(id) && !IN_CAR_WRAPPED.some((s) => s.id === id),
    );

    expect(unwrapped).toEqual([]);
  });

  it("wraps no shortcut twice", () => {
    expect(IN_CAR_WRAPPED.filter((s) => AT_SPEED_WRAPPED.has(s.id)).map((s) => s.id)).toEqual([]);
  });
});

describe("what a shortcut leaves the next one (issue #1952)", () => {
  /** The mock's telemetry after a whole press, setup patch to teardown; only the patches decide it. */
  function leftBy(shortcut: (typeof SCENARIO_SHORTCUTS)[number]): TelemetryData {
    const mock = new MockSDKController();

    for (const { patch } of [
      { patch: shortcut.telemetryPatch ?? {} },
      ...(shortcut.telemetrySequence ?? []),
      ...(shortcut.teardownSequence ?? []),
    ]) {
      mock.mutateTelemetry(patch as TelemetryPatch);
    }

    return mock.getState().telemetry;
  }

  it("some shortcut puts the car on pit road, so the rule below is not vacuous", () => {
    expect(SCENARIO_SHORTCUTS.find((s) => s.id === "limiter-missing")?.telemetryPatch).toMatchObject({
      OnPitRoad: true,
    });
  });

  it.each(SCENARIO_SHORTCUTS.map((s) => [s.id, s] as const))(
    "%s leaves neither the car on pit road nor a race order behind",
    (_id, shortcut) => {
      const left = leftBy(shortcut);

      expect(left.OnPitRoad).not.toBe(true);
      expect(left).not.toHaveProperty("CarIdxLapCompleted");
      expect(left).not.toHaveProperty("CarIdxClass");
    },
  );
});

describe("inCarOnTrack", () => {
  const base = { id: "x", category: "Test", label: "X", event: "lap.completed", data: {} } as const;

  it("puts the in-car step ahead of a sequence the shortcut already carries", () => {
    const own: TelemetryStep = { patch: { OnPitRoad: true }, holdMs: 50 };

    expect(inCarOnTrack({ ...base, telemetrySequence: [own] }).telemetrySequence).toEqual([IN_CAR_ON_TRACK, own]);
  });

  it("adds no precondition: with no tick held the check admits, so a disconnected press is heard", () => {
    expect(inCarOnTrack(base).requires).toBeUndefined();
    expect(inCarOnTrack({ ...base, requires: ["player-car-index"] }).requires).toEqual(["player-car-index"]);
    expect(playerOnPitRoadOrOutOfCar(null, null)).toBe(false);
  });

  it("appends its note to a description, and is the whole description when there is none", () => {
    const described = inCarOnTrack({ ...base, description: "A lap." }).description ?? "";
    const bare = inCarOnTrack(base).description ?? "";

    expect(described.startsWith("A lap. Puts the car on track")).toBe(true);
    expect(bare.startsWith("Puts the car on track")).toBe(true);
  });

  it("leaves pit road and the speed alone, so a car parked on pit road hears the real suppression", () => {
    expect(IN_CAR_ON_TRACK.patch).not.toHaveProperty("OnPitRoad");
    expect(IN_CAR_ON_TRACK.patch).not.toHaveProperty("Speed");
    expect(IN_CAR_ON_TRACK.tick).toBe(true);
  });
});

describe("the in-car step, run the way the UI runs it", () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    const bus = initializeEventBus(silentLogger);
    // Connected and seeded at the boot telemetry, and never started: the
    // harness with its tick loop paused, where only the step's own `tick`
    // can put the patch in front of a publish.
    const controller = new MockSDKController({ onSubscriberError: "rethrow" });
    controller.setConnected(true);
    initializeSimEventsIracing(bus, controller, silentLogger, { onStepError: "rethrow" });
    controller.tickOnce();

    app = await createServer({
      controller,
      adapter: {} as unknown as MockPlatformAdapter,
      bus,
      audio: createFakeAudio(),
      packageRoot: PACKAGE_ROOT,
      logger: silentLogger,
      refreshAudioAssets: async () => {},
      wipeAudioCache: async () => {},
    });
  });

  afterEach(async () => {
    await app.close();
    _resetSimEventsIracing();
    _resetEventBus();
  });

  /** Each step posted as the UI posts it: the step object itself is the body. */
  async function postSteps(steps: readonly TelemetryStep[]): Promise<void> {
    for (const step of steps) {
      const res = await app.inject({ method: "POST", url: "/api/telemetry", payload: step });

      expect(res.statusCode).toBe(200);
    }
  }

  it("the mock's boot telemetry is out of the car, which silences every position readout", () => {
    expect(getLatestTelemetry()).not.toBeNull();
    expect(playerOnPitRoadOrOutOfCar(getLatestTelemetry(), getPlayerInPitLane())).toBe(true);
  });

  it("would leave the check refusing before the publish if the step did not ask for a tick", async () => {
    await postSteps([{ patch: IN_CAR_ON_TRACK.patch, holdMs: 100 }]);

    expect(playerOnPitRoadOrOutOfCar(getLatestTelemetry(), getPlayerInPitLane())).toBe(true);
  });

  it.each(IN_CAR_WRAPPED.map((s) => s.id))("%s puts the car on track before its publish", async (id) => {
    await postSteps(SCENARIO_SHORTCUTS.find((s) => s.id === id)?.telemetrySequence ?? []);

    expect(playerOnPitRoadOrOutOfCar(getLatestTelemetry(), getPlayerInPitLane())).toBe(false);
  });

  it("still refuses with the car parked on pit road — the step leaves OnPitRoad alone", async () => {
    await postSteps([{ patch: { OnPitRoad: true }, tick: true }, IN_CAR_ON_TRACK]);

    expect(playerOnPitRoadOrOutOfCar(getLatestTelemetry(), getPlayerInPitLane())).toBe(true);
  });

  it("gets there publishing nothing but the first-on-track event no callout consumes", async () => {
    const events: string[] = [];
    let pressing = "";

    for (const name of ALL_EVENT_NAMES) {
      getEventBus().subscribe(name, (ev) => events.push(`${pressing}: ${ev.event}`));
    }

    for (const shortcut of IN_CAR_WRAPPED) {
      pressing = shortcut.id;
      await postSteps(shortcut.telemetrySequence ?? []);
    }

    // The start review buttons leave pit road inside a replay bracket (#1925),
    // whose live-view change is the bracket's own: allowed there, and only there.
    const bracketed = new Set(
      IN_CAR_WRAPPED.filter((s) => s.event === "position.startSettled").map((s) => `${s.id}: sim.liveViewChanged`),
    );

    expect(events.filter((e) => !e.endsWith(": driver.firstOnTrack") && !bracketed.has(e))).toEqual([]);
  });
});
