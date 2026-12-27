/**
 * Fakes for this package's tests: a clock the test moves, a {@link UsageSim}
 * the test drives, a session descriptor to start from, and a recorder on both.
 * Not exported from the package index.
 */
import type { UnitSystem } from "@iracedeck/app-constants";
import type { SessionDescriptor } from "@iracedeck/event-bus";

import { UsageRecorder, type UsageRecorderOptions } from "./recorder.js";
import type { Clock } from "./time.js";
import type { UsageIncident, UsagePitStop, UsageRaceFacts, UsageSim } from "./types.js";

/** 2026-11-30 (a Monday) 12:00 UTC. */
export const NOON_MONDAY = Date.parse("2026-11-30T12:00:00Z");

export interface FakeClock extends Clock {
  t: number;
  advance(ms: number): void;
}

export function createFakeClock(start = NOON_MONDAY): FakeClock {
  const clock: FakeClock = {
    t: start,
    now: () => clock.t,
    advance: (ms) => {
      clock.t += ms;
    },
  };

  return clock;
}

/** A race at Adelaide, 30 minutes scheduled, the player in car 67. */
export function aDescriptor(overrides: Partial<SessionDescriptor> = {}): SessionDescriptor {
  return {
    sim: "iracing",
    kind: "race",
    eventType: "official",
    team: false,
    scheduledSeconds: 30 * 60,
    scheduledLaps: null,
    track: { sim: "iracing", trackId: 341, trackName: "adelaide", trackConfigName: "" },
    trackDisplayName: "Adelaide Street Circuit",
    car: { sim: "iracing", carId: 67, carName: "Porsche 911 GT3 R" },
    carClass: "GT3",
    ...overrides,
  };
}

export interface FakeUsageSim extends UsageSim {
  connected: boolean;
  descriptor: SessionDescriptor | null;
  onTrack: boolean | null;
  units: UnitSystem | null;
  /** How often `isConnected()` was read: the sampling's positive control. */
  connectedReads: number;
  raceFacts: UsageRaceFacts;
  tick(): void;
  changeSession(): void;
  incident(points: number, replaces?: number | null): void;
  pitStop(stop: UsagePitStop): void;
  terminate(): void;
  listenerCount(): number;
}

export function createFakeSim(): FakeUsageSim {
  const ticks = new Set<() => void>();
  const changes = new Set<() => void>();
  const terminations = new Set<() => void>();
  const incidents = new Set<(incident: UsageIncident) => void>();
  const pitStops = new Set<(stop: UsagePitStop) => void>();
  const subscribe =
    <L>(set: Set<L>) =>
    (listener: L) => {
      set.add(listener);

      return () => {
        set.delete(listener);
      };
    };

  const sim: FakeUsageSim = {
    connected: true,
    descriptor: null,
    onTrack: false,
    units: null,
    connectedReads: 0,
    raceFacts: { incidents: true, refuelling: true, tires: true },
    getSessionDescriptor: () => sim.descriptor,
    isPlayerOnTrack: () => sim.onTrack,
    isConnected: () => {
      sim.connectedReads += 1;

      return sim.connected;
    },
    getUnitSystem: () => sim.units,
    onTick: subscribe(ticks),
    onSessionChanged: subscribe(changes),
    onIncident: subscribe(incidents),
    onPitStop: subscribe(pitStops),
    onSimTerminated: subscribe(terminations),
    tick: () => ticks.forEach((listener) => listener()),
    incident: (points, replaces = null) => incidents.forEach((listener) => listener({ points, replaces })),
    pitStop: (stop) => pitStops.forEach((listener) => listener(stop)),
    changeSession: () => changes.forEach((listener) => listener()),
    terminate: () => terminations.forEach((listener) => listener()),
    listenerCount: () => ticks.size + changes.size + incidents.size + pitStops.size + terminations.size,
  };

  return sim;
}

/** A recorder on `clock`, switched on, Elgato devices, two known callouts and one known warning. */
export function createRecorder(clock: Clock, options: Partial<UsageRecorderOptions> = {}): UsageRecorder {
  const recorder = new UsageRecorder({
    clock,
    deviceHost: "elgato",
    calloutIds: ["pit-crew.flag-blue", "spotter.clear"],
    warningIds: ["settings-window-open"],
    ...options,
  });

  recorder.enabled = true;

  return recorder;
}
