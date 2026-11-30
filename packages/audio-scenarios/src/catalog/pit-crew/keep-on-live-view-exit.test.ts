/**
 * Which catalog contracts survive a live-view exit (issue #1759, spec
 * decision 7): the edge drops every waiting fire and stash, except a fire
 * whose contract sets `keepOnLiveViewExit` — a line reporting something
 * already decided that leaving the car does not make false. The field is not
 * surfaced by `contracts()`, so this reads what the real `registerPitCrew`
 * hands `defineContract` and pins the set: a contract that gains or loses
 * the field fails here, and the change is a decision to name in its PR.
 */
import { createFakeAudio } from "@iracedeck/audio-service/testing";
import type { IEventBus } from "@iracedeck/event-bus";
import { classifySession } from "@iracedeck/sim-events-iracing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ScenarioContract } from "../../dsl.js";
import { _resetAudioScenarios, initializeAudioScenarios, type IScenarioEngine } from "../../interpreter.js";
import { registerPitCrew } from "./index.js";
import { _resetLimiterCueEngine } from "./limiter-cue-engine.js";
import { _resetPitExitCueEngine } from "./pit-exit-cue-engine.js";
import { _resetPitSpeedingEngine } from "./pit-speeding-engine.js";
import { _resetRadarEngine } from "./radar-engine.js";
import { _resetSpotterEngine } from "./spotter-engine.js";

/**
 * The kept contracts, each with why (the sweep of every queueable contract
 * is in the #1759 PR body). Sorted by id.
 */
const KEPT = [
  // A record already set, the first lap-time call by precedence.
  "pit-crew.fastest-lap-race",
  // Disqualified with scoring invalidated: final, and true out of the car.
  "pit-crew.flag-dq-scoring-invalid",
  // The lap is complete when it waits.
  "pit-crew.lap-time-last",
  // The race result, which waits behind a same-tick lap time by design.
  "pit-crew.race-end",
  // The stint's tread readings, true until the next stop.
  "pit-crew.tire-wear-report",
];

const logger = {
  trace: vi.fn(),
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  createScope: vi.fn(),
  withLevel: vi.fn(),
};

const bus = { subscribe: () => () => {}, unsubscribe: () => {}, publish: () => {} } as unknown as IEventBus;

let engine: IScenarioEngine;
let registered: ScenarioContract[];

beforeEach(() => {
  engine = initializeAudioScenarios(
    bus,
    createFakeAudio(),
    { clips: [], ambientLoop: "", ticks: { open: "", close: "" } },
    logger as never,
    () => "default",
  );
  const spy = vi.spyOn(engine, "defineContract");
  registerPitCrew(bus, {
    logger: logger as never,
    getSessionClass: () => classifySession("Race"),
    getStandingStart: () => false,
    getLatestTelemetry: () => null,
  });
  registered = spy.mock.calls.map(([c]) => c);
});

afterEach(() => {
  _resetAudioScenarios();
  _resetRadarEngine();
  _resetSpotterEngine();
  _resetPitSpeedingEngine();
  _resetPitExitCueEngine();
  _resetLimiterCueEngine();
  vi.clearAllMocks();
});

describe("keepOnLiveViewExit across the catalog (issue #1759)", () => {
  it("is set on exactly the finished-result contracts", () => {
    expect(registered.length).toBeGreaterThan(100);

    const kept = registered
      .filter((c) => c.keepOnLiveViewExit === true)
      .map((c) => c.id)
      .sort();

    expect(kept).toEqual(KEPT);
  });

  it("every kept contract is queueable and registers enabled, so the field is never a silent no-op", () => {
    const kept = registered.filter((c) => c.keepOnLiveViewExit === true);

    expect(kept.every((c) => c.queueable === true)).toBe(true);

    const enabled = new Map(engine.describeState().contracts.map((c) => [c.id, c.enabled]));

    expect(KEPT.map((id) => enabled.get(id))).toEqual(KEPT.map(() => true));
  });
});
