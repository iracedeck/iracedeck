/**
 * What the driver has been told about each car (issue #2110): one record that
 * every family naming a car writes to and may ask, so that a line need not
 * repeat what another family has just said.
 *
 * **It holds facts, not rules.** It answers what was said and when. Whether
 * that is too recent to say again is the asking family's decision.
 *
 * **It is written as a line takes the radio**, in the contract's
 * `speakGate.admit`, and taken back in its `release` when the line was dropped
 * before the driver heard it. A line cut part-way and never finished counts as
 * unheard, since nobody knows how far it got. Taking back brings the older
 * entry of the same fact into force again. A line heard to its end and played
 * again all the same first calls {@link keepSaid} in `readmit`. An entry is
 * known by the payload of the event its line is about, so **only one contract
 * may write for an event**.
 *
 * **It lasts for one session and one connection to the sim**, because a car
 * index means another car after either. `session.changed` clears it, and the
 * wiring calls {@link forgetSaidAboutCars} on a new connection, which the event
 * catalog has no event for. A pause or a look at the replay keeps it. A line
 * cleared away while it plays has nothing left to take back.
 */
import type { DriverRating, IEventBus, SimEventName, SimEventOf } from "@iracedeck/event-bus";

/** The facts there are, each with what is kept of the words said. */
export type CarFacts = {
  /** The license together with the safety rating, which no line says apart, and the approach they were said in. */
  license: Pick<DriverRating, "licenseClass" | "safetyRatingHundredths"> & { approachId: number | null };
  irating: number;
  /** The gap to the player in seconds: as spoken, or as it was when a line said the car is within the alert threshold. */
  gap: number;
  /** Whether it is of a slower or a faster class than the player. */
  class: "slower" | "faster";
  /** That it is the car ahead, said with its name or number (issue #2239). */
  isAhead: true;
  /** The same, said by the call after a pass alone, which the briefing on the car waits after. */
  calledAhead: true;
};

export type CarFact = keyof CarFacts;

/** The facts about a driver, which stop being true when a team changes driver. */
export type DriverFact = Extract<CarFact, "license" | "irating">;

/** One thing said about a car: what, and when (`Date.now()`). */
export type SaidFact<F extends CarFact> = { readonly value: CarFacts[F]; readonly at: number };

type Entry = {
  readonly [F in CarFact]: SaidFact<F> & { readonly carIdx: number; readonly fact: F; readonly line: unknown };
}[CarFact];

type FireEvent = SimEventOf<SimEventName> | null;

/**
 * How many entries of one fact about one car are kept: the one in force and
 * those it may fall back to. Every line that can still be taken back is
 * playing or in the bus's queue of four.
 */
const ENTRIES_KEPT = 6;

/** Everything said and not taken back, oldest first. */
let entries: readonly Entry[] = [];

let trackedBus: IEventBus | null = null;
let stopTracking: (() => void) | null = null;

/**
 * Records what the line about `event` says of the car, in place of anything
 * that line recorded before: one that was cut and is said again may say
 * something else. An imperative fire (`null`) is about no car.
 */
export function recordSaid(event: FireEvent, carIdx: number, facts: Partial<CarFacts>, now: number): void {
  if (event === null) return;

  takeBackSaid(event);

  for (const [fact, value] of Object.entries(facts)) {
    if (value === undefined) continue;

    const entry = { carIdx, fact, value, at: now, line: event.data } as Entry;
    const older = entries.filter((e) => e.carIdx === carIdx && e.fact === fact);
    const outdated = older.slice(0, Math.max(0, older.length + 1 - ENTRIES_KEPT));

    entries = [...entries.filter((e) => !outdated.includes(e)), entry];
  }
}

/** Takes back what the line about `event` recorded: the driver did not hear it. */
export function takeBackSaid(event: FireEvent): void {
  if (event !== null) entries = entries.filter((e) => e.line !== event.data);
}

/**
 * Keeps for good what the line about `event` recorded: the driver heard it to
 * its end. Said again, the line adds to that instead of replacing it. The
 * scheduler releases no such line, so the addition stays even when the replay
 * is cut before its facts.
 */
export function keepSaid(event: FireEvent): void {
  if (event !== null) entries = entries.map((e) => (e.line === event.data ? { ...e, line: null } : e));
}

/** What the driver was last told of `fact` about the car, or null when nothing. */
export function lastSaid<F extends CarFact>(carIdx: number, fact: F): SaidFact<F> | null {
  const last = entries.findLast((e) => e.carIdx === carIdx && e.fact === fact) as SaidFact<F> | undefined;

  return last ? { value: last.value, at: last.at } : null;
}

/**
 * When the driver was told this very `fact` about who is driving the car now,
 * or null. A rating other than the one told belongs to somebody else, a
 * teammate who took over, so it counts as unsaid.
 */
export function driverFactSaidAt<F extends DriverFact>(carIdx: number, fact: F, driver: DriverRating): number | null {
  const last = lastSaid<DriverFact>(carIdx, fact);

  if (last === null) return null;

  const isSame =
    typeof last.value === "number"
      ? last.value === driver.irating
      : last.value.licenseClass === driver.licenseClass &&
        last.value.safetyRatingHundredths === driver.safetyRatingHundredths;

  return isSame ? last.at : null;
}

/** Forgets every car: the indices mean other cars from here on. */
export function forgetSaidAboutCars(): void {
  entries = [];
}

/**
 * Clears the record on `bus`'s `session.changed`. Registering again on the
 * same bus does nothing; another bus, a fresh engine, starts from nothing said.
 */
export function registerSaidAboutCarTracking(bus: IEventBus): void {
  if (trackedBus === bus) return;

  _resetSaidAboutCars();
  trackedBus = bus;
  stopTracking = bus.subscribe("session.changed", forgetSaidAboutCars);
}

/** @internal Exported for test isolation only: stops listening and forgets everything. */
export function _resetSaidAboutCars(): void {
  stopTracking?.();
  stopTracking = null;
  trackedBus = null;
  forgetSaidAboutCars();
}

/**
 * This file's module state, for the Telemetry Snapshot (issue #1387): whether
 * it listens for a new session, and everything it holds. A pure read.
 */
export function readSaidAboutCarDebugState(): { registered: boolean; said: Omit<Entry, "line">[] } {
  return {
    registered: trackedBus !== null,
    said: entries.map(({ carIdx, fact, value, at }) => ({ carIdx, fact, value, at }) as Omit<Entry, "line">),
  };
}
