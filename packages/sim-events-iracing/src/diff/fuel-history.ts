/**
 * Starting the fuel history from the stored laps (issue #1081): iRacing's half
 * of the seeding, which is the player's car and the track in session, the
 * tracker the laps go into, and the logging. When the store is asked is
 * track-data's `loadFuelHistorySeed`.
 *
 * Laps leave the other way as `fuel.lapRecorded` (`fuel-laps.ts`).
 */
import type { ILogger } from "@iracedeck/logger";
import {
  type FuelHistoryIdentity,
  type FuelHistoryLap,
  type FuelLapsLoader,
  isFuelCarIdentity,
  isSameFuelHistory,
  loadFuelHistorySeed,
  type PitLaneTrackIdentity,
} from "@iracedeck/track-data";

import { findPlayerDriver } from "../session-descriptor.js";
import { clearFuelHistory, type FuelLap, type FuelLapTracker, trimFuelHistory } from "./fuel-laps.js";

/**
 * The car and track the player's fuel laps belong to: `track` with the `CarID`
 * and `CarPath` of the player's driver entry. `null` while either is unknown.
 */
export function resolveFuelHistoryIdentity(
  sessionInfo: Record<string, unknown> | null,
  track: PitLaneTrackIdentity | null,
): FuelHistoryIdentity | null {
  const driver = track === null ? null : findPlayerDriver(sessionInfo);

  if (track === null || driver === null) return null;

  const car = { carId: driver.CarID, carPath: typeof driver.CarPath === "string" ? driver.CarPath : "" };

  return isFuelCarIdentity(car) ? { track, car } : null;
}

/** A stored lap as the tracker holds one. Only valid laps are stored, so every flag against it is down. */
function toFuelLap(stored: FuelHistoryLap): FuelLap {
  return {
    lapNumber: stored.lap,
    fuelUsed: stored.fuelUsed,
    lapTime: stored.lapTime,
    isValidForCalc: true,
    isOutLap: false,
    isInLap: false,
    wasTowed: false,
    wasCaution: false,
    wasPreGreen: false,
    isPostRaceLap: false,
    isQualifyingLap: false,
  };
}

/**
 * Put the laps stored for this car and track into the tracker, ahead of any it
 * holds: once per car and track, again after anything cleared the history
 * (`clearFuelHistory`), and on a back-off while the store cannot read them. A
 * no-op on every other tick.
 *
 * Runs AFTER `diffFuelLaps`, which executes the deferred session wipe: seeded
 * first, the stored laps would be wiped with the old session's.
 *
 * Another car or track than the history was seeded for clears it at once,
 * deferred wipe or not: those laps say nothing about this car.
 *
 * @param now - The wall clock, epoch ms.
 */
export function seedFuelLaps(
  t: FuelLapTracker,
  identity: FuelHistoryIdentity | null,
  loader: FuelLapsLoader | null,
  now: number,
  logger: ILogger,
): void {
  if (identity === null) return;

  if (t.seed.identity !== null && !isSameFuelHistory(t.seed.identity, identity)) {
    clearFuelHistory(t);
    // The lap in progress began in the other car.
    t.resumePartial = true;
  }

  const outcome = loadFuelHistorySeed(t.seed, identity, loader, now);
  const what = `car ${identity.car.carId} "${identity.car.carPath}" at track ${identity.track.trackId}`;

  switch (outcome.kind) {
    case "kept":
      return;
    case "unavailable": {
      const message = `Fuel history: the stored laps for ${what} cannot be read yet (attempt ${outcome.attempt}); retrying in ${Math.round(outcome.retryInMs / 1000)} s`;

      if (outcome.attempt === 1) logger.warn(message);
      else logger.debug(message);

      return;
    }
    case "threw":
      logger.warn(`Fuel history: loading the laps for ${what} failed (${String(outcome.error)}); starting empty`);

      return;
    case "loaded":
      t.history = [...outcome.laps.map(toFuelLap), ...t.history];
      trimFuelHistory(t.history);
      logger.debug(`Fuel history: ${outcome.laps.length} stored laps for ${what}`);
  }
}
