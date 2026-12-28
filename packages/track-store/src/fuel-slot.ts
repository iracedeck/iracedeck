/** The fuel section of one track's file, as the store keeps it (issue #1081). */
import type { SectionSlot } from "@iracedeck/shared-file-store";
import {
  foldFuelLap,
  FUEL_HISTORY_CAP,
  type FuelCarIdentity,
  type FuelHistoryLap,
  fuelLapsOf,
  type FuelSection,
  type PitLaneTrackIdentity,
} from "@iracedeck/track-data";

/** One of this process's own laps, with the car it was driven in. */
interface OwnLap {
  car: FuelCarIdentity;
  lap: FuelHistoryLap;
}

export class FuelSlot implements SectionSlot<PitLaneTrackIdentity, FuelSection> {
  dirty = false;
  /** The file's section plus this process's laps; `undefined` when neither has any. */
  private section: FuelSection | undefined;
  /**
   * This process's own laps per car id, oldest first. As many as a car keeps:
   * an older one could not re-enter the section.
   */
  private readonly own = new Map<number, OwnLap[]>();

  /** A copy of a car's laps, oldest first, or `null` when it has none. */
  read(carId: number): FuelHistoryLap[] | null {
    const laps = fuelLapsOf(this.section, carId);

    return laps.length > 0 ? structuredClone([...laps]) : null;
  }

  /** Fold one lap in and remember it as this process's own; why not, when it is refused. */
  record(car: FuelCarIdentity, lap: FuelHistoryLap): string | null {
    const result = foldFuelLap(this.section, car, lap);

    if (!result.accepted) return result.reason;

    this.section = result.section;

    const laps = this.own.get(car.carId) ?? [];

    laps.push({ car: { ...car }, lap: { ...lap } });
    laps.sort((a, b) => Date.parse(a.lap.endedAt) - Date.parse(b.lap.endedAt));
    this.own.set(car.carId, laps.slice(-FUEL_HISTORY_CAP));

    return null;
  }

  /** A track's fuel laps outlive a changed length or version: nothing of them is measured in positions. */
  setIdentity(): void {}

  rebase(stored: FuelSection | undefined): void {
    this.section = this.merge(stored).section;
  }

  merge(stored: FuelSection | undefined): { section: FuelSection | undefined; missing: number } {
    let section = stored;
    let missing = 0;

    for (const laps of this.own.values()) {
      for (const { car, lap } of laps) {
        const result = foldFuelLap(section, car, lap);

        if (result.accepted) {
          section = result.section;
          missing++;
        }
      }
    }

    return { section, missing };
  }
}
