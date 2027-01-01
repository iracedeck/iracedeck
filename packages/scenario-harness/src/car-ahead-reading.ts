/**
 * Who is ahead of the player, as a shortcut sets it (issue #2239).
 *
 * The call after a pass reads the car ahead and the gap as it is spoken, and
 * the mock's telemetry has no field to read them from. So a shortcut carries
 * one reading, and `race-engineer-overrides.ts` answers both the class
 * neighbors and the live gaps from it, which therefore can't disagree.
 *
 * Every shortcut's start sets it, so one without a reading clears it: the
 * briefing buttons need the neighbors unknown again. The raw event injector
 * starts no shortcut and clears it with its publish. A session set by hand or
 * by preset, and a change of the mock's connection, clear it too: the car
 * index belongs to the session it was read in.
 */
import type { RacingClassNeighbors } from "@iracedeck/race-model";
import type { LiveGaps } from "@iracedeck/sim-events-iracing";

export type CarAheadReading = { carIdx: number; gapSeconds: number };

let current: CarAheadReading | null = null;

/** Replaces the reading; null means nobody can say. */
export function setCarAheadReading(reading: CarAheadReading | null): void {
  current = reading;
}

/** The class neighbors by the reading, or undefined without one: the event is taken at its word. */
export function getReadNeighbors(): RacingClassNeighbors | undefined {
  return current === null ? undefined : { ahead: { carIdx: current.carIdx, trend: null }, behind: null };
}

/** The live gaps by the reading, or undefined without one. */
export function getReadGaps(): LiveGaps | undefined {
  return current === null ? undefined : { ahead: { ...current, lapDelta: 0, trend: null }, behind: null };
}
