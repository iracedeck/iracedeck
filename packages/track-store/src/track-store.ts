/**
 * The per-track store (issue #1112): a process singleton and the only owner
 * of `%LOCALAPPDATA%\iRaceDeck\Track Data\<sim>\track_<TrackID>.json`. The
 * folder is the identity's `sim`, so the tracks of two simulators never share
 * a file even when their ids collide; the store is told no sim of its own.
 *
 * It persists what the translator learns about a track, a section each: the
 * pit-lane landmarks, the player's fuel laps per car (#1081), and the cars
 * seen clipping the pit approach zone (#2067). The translator publishes each
 * accepted edge as `pitLane.landmarkLearned`, each valid lap as
 * `fuel.lapRecorded` and each clip as `pitLane.zoneClipped`; the plugin hands
 * the payloads to {@link TrackStore.recordSample},
 * {@link TrackStore.recordFuelLap} and {@link TrackStore.recordPitZoneClip}, which
 * fold them with `@iracedeck/track-data`'s models — the ones the translator
 * uses, never a copy — and schedule a write. At session start the plugin seeds
 * the translator from {@link TrackStore.load}, {@link TrackStore.loadFuelLaps}
 * and {@link TrackStore.loadPitZone}.
 *
 * The folder is shared by every deck host (spec decision 3), so two plugin
 * processes may write one file. How that is made safe, and everything else
 * about the file, is `@iracedeck/shared-file-store`'s (#2111); what it holds
 * is described in `track-file.ts`, and what happens inside a section is its
 * slot's (`pit-lane-slot.ts`, `fuel-slot.ts`, `pit-zone-slot.ts`). Merging on every write is safe
 * here, where the replay store had to go per ecosystem, because folding a
 * sample or a lap that is already on disk changes nothing, and nothing but a
 * track rebuild ever removes one.
 */
import {
  createSharedFileStore,
  SHARED_FILE_STALE_TEMP_MS,
  SHARED_FILE_WRITE_DEBOUNCE_MS,
  SHARED_FILE_WRITE_MAX_WAIT_MS,
  type SharedFileStoreOptions,
} from "@iracedeck/shared-file-store";
import {
  FUEL_LAPS_UNAVAILABLE,
  type FuelCarIdentity,
  type FuelHistoryLap,
  isFuelCarIdentity,
  PIT_LANE_LANDMARK_NAMES,
  PIT_LANE_SECTION_UNAVAILABLE,
  PIT_ZONE_UNAVAILABLE,
  type PitLaneLandmarkName,
  type PitLaneLandmarkSample,
  type PitLaneSection,
  type PitLaneTrackIdentity,
  type PitZoneClip,
  type PitZoneSection,
} from "@iracedeck/track-data";

import { TRACK_FILE_DESCRIPTION } from "./track-file.js";

/** Trailing debounce for a track's write: a burst of edges (a pit cycle's four) lands as one file. */
export const TRACK_STORE_WRITE_DEBOUNCE_MS = SHARED_FILE_WRITE_DEBOUNCE_MS;

/** The longest an unsaved sample waits for the disk, however many follow it. */
export const TRACK_STORE_WRITE_MAX_WAIT_MS = SHARED_FILE_WRITE_MAX_WAIT_MS;

/** How old a running process's temp file must be for the sweep to remove it. */
export const TRACK_STORE_STALE_TEMP_MS = SHARED_FILE_STALE_TEMP_MS;

/** The `pitLane.landmarkLearned` payload as the store reads it; its `summary` is not read. */
export interface TrackStoreSampleInput {
  track: PitLaneTrackIdentity;
  landmark: PitLaneLandmarkName;
  sample: PitLaneLandmarkSample;
}

/** The `fuel.lapRecorded` payload. */
export interface TrackStoreFuelLapInput {
  track: PitLaneTrackIdentity;
  car: FuelCarIdentity;
  lap: FuelHistoryLap;
}

/** The `pitLane.zoneClipped` payload. */
export interface TrackStorePitZoneClipInput {
  track: PitLaneTrackIdentity;
  clip: PitZoneClip;
}

export interface TrackStore {
  /** The track data root; each sim's `track_*.json` files are in `<directory>\<sim>`. */
  readonly directory: string;
  /**
   * The track's pit-lane section, for seeding the translator: the file
   * (read once per track, then cached) brought to the session's track length
   * (`applyTrackLength`, a rebuild when it differs) with this process's
   * samples not yet written folded in. A copy. `null` when nothing is known:
   * no file, a file of another track (logged once, never written over), the
   * track's file under the names it had before the sim renamed it (set aside
   * by the next write, never by a load), a newer build's file, or one that
   * cannot be parsed — and no sample
   * recorded meanwhile — and for an identity whose `sim` cannot name a
   * folder (`isTrackDataSim`; warned once). `PIT_LANE_SECTION_UNAVAILABLE`
   * when the file exists but cannot be read right now (a lock, a permission,
   * a scanner): the learner asks again later, and that later load holds this
   * process's samples recorded meanwhile, folded in as always.
   * SYNCHRONOUS, and never throws.
   */
  load(track: PitLaneTrackIdentity): PitLaneSection | null | typeof PIT_LANE_SECTION_UNAVAILABLE;
  /**
   * Fold one accepted sample (the `pitLane.landmarkLearned` payload) into the
   * track's section and schedule a write. Returns whether the fold accepted
   * it; a duplicate, a stale or a malformed sample, or one whose identity's
   * `sim` cannot name a folder (warned once), changes nothing. Never throws.
   */
  recordSample(input: TrackStoreSampleInput): boolean;
  /**
   * The stored fuel laps of a car at the track, oldest first, with this
   * process's laps not yet written among them: the seed of the translator's
   * fuel history. A copy. `null` when there are none, by the rules of
   * {@link load}; `FUEL_LAPS_UNAVAILABLE` when the file cannot be read right
   * now. SYNCHRONOUS, and never throws.
   */
  loadFuelLaps(
    track: PitLaneTrackIdentity,
    car: FuelCarIdentity,
  ): FuelHistoryLap[] | null | typeof FUEL_LAPS_UNAVAILABLE;
  /**
   * Add one lap (the `fuel.lapRecorded` payload) to the car's stored laps and
   * schedule a write. Returns whether it was new; a duplicate, a stale or a
   * malformed lap changes nothing. Never throws.
   */
  recordFuelLap(input: TrackStoreFuelLapInput): boolean;
  /**
   * The track's stored pit-zone clips, with this process's not yet written
   * among them: what the translator starts from. A copy. `null` when there are
   * none, by the rules of {@link load}, or when they were seen at another track
   * length; `PIT_ZONE_UNAVAILABLE` when the file cannot be read right now.
   * SYNCHRONOUS, and never throws.
   */
  loadPitZone(track: PitLaneTrackIdentity): PitZoneSection | null | typeof PIT_ZONE_UNAVAILABLE;
  /**
   * Add one clip (the `pitLane.zoneClipped` payload) and schedule a write.
   * Returns whether it was new; a duplicate, a stale or a malformed one
   * changes nothing. Never throws.
   */
  recordPitZoneClip(input: TrackStorePitZoneClipInput): boolean;
  /**
   * Write every pending track SYNCHRONOUSLY, merged as any write is, for
   * `process.on("exit")`. Clears the timers; the store stays usable.
   */
  flushSync(): void;
}

/** `directory` is the track data root, `resolveTrackDataDirectory({ env: process.env })`. */
export type TrackStoreOptions = SharedFileStoreOptions;

/** Per store, clears its timers without writing; used by {@link _resetTrackStore}. */
const timerCleaners = new WeakMap<TrackStore, () => void>();

export function createTrackStore(opts: TrackStoreOptions): TrackStore {
  const { directory, logger } = opts;
  const files = createSharedFileStore(TRACK_FILE_DESCRIPTION, opts);

  const store: TrackStore = {
    directory,

    load(track) {
      try {
        const file = files.open(track);

        if (file === null) return null;

        // The file is there but could not be read: not "none", which the
        // learner would keep for the session, but "ask again".
        if (!file.readable) return PIT_LANE_SECTION_UNAVAILABLE;

        return file.slots.pitLane.read();
      } catch (error: unknown) {
        logger.error(`Track data for track ${track.trackId} could not be loaded: ${String(error)}`);

        return null;
      }
    },

    recordSample({ track, landmark, sample }) {
      try {
        if (!(PIT_LANE_LANDMARK_NAMES as readonly string[]).includes(landmark)) {
          logger.debug(`Track data sample for an unknown landmark ignored: ${String(landmark)}`);

          return false;
        }

        const file = files.open(track);

        if (file === null) return false;

        const refused = file.record("pitLane", (slot) => slot.record(landmark, sample, track.trackLengthM));

        if (refused !== null) {
          logger.debug(`Track data sample for ${landmark} not folded: ${refused}`);

          return false;
        }

        return true;
      } catch (error: unknown) {
        logger.error(`Track data sample could not be recorded: ${String(error)}`);

        return false;
      }
    },

    loadFuelLaps(track, car) {
      try {
        const file = files.open(track);

        if (file === null) return null;

        if (!file.readable) return FUEL_LAPS_UNAVAILABLE;

        return file.slots.fuel.read(car.carId);
      } catch (error: unknown) {
        logger.error(`Fuel laps for track ${track.trackId} could not be loaded: ${String(error)}`);

        return null;
      }
    },

    recordFuelLap({ track, car, lap }) {
      try {
        const file = files.open(track);

        if (file === null) return false;

        const refused = file.record("fuel", (slot) => slot.record(car, lap));

        if (refused !== null) {
          logger.debug(`Fuel lap for car ${isFuelCarIdentity(car) ? car.carId : "?"} not stored: ${refused}`);

          return false;
        }

        return true;
      } catch (error: unknown) {
        logger.error(`Fuel lap could not be recorded: ${String(error)}`);

        return false;
      }
    },

    loadPitZone(track) {
      try {
        const file = files.open(track);

        if (file === null) return null;

        if (!file.readable) return PIT_ZONE_UNAVAILABLE;

        return file.slots.pitZone.read();
      } catch (error: unknown) {
        logger.error(`Pit-zone clips for track ${track.trackId} could not be loaded: ${String(error)}`);

        return null;
      }
    },

    recordPitZoneClip({ track, clip }) {
      try {
        const file = files.open(track);

        if (file === null) return false;

        const refused = file.record("pitZone", (slot) => slot.record(clip));

        if (refused !== null) {
          logger.debug(`Pit-zone clip not stored: ${refused}`);

          return false;
        }

        return true;
      } catch (error: unknown) {
        logger.error(`Pit-zone clip could not be recorded: ${String(error)}`);

        return false;
      }
    },

    flushSync: files.flushSync,
  };

  timerCleaners.set(store, files.cancelTimers);

  return store;
}

/**
 * The one store of this process. Nothing reads it back: there is no getter,
 * because the plugin threads the handle `initializeTrackStore` returns to the
 * one place that needs it, and a global one would invite reading the file
 * around the translator (spec decision 4: consumers read the translator).
 * It is kept only so a second store cannot be created, since two stores in
 * one process would share its pid in their temp-file names and each re-fold
 * only its own samples.
 */
let trackStore: TrackStore | null = null;

/**
 * Create the process's track store. Called once at plugin startup; the
 * plugin also registers `process.on("exit", () => store.flushSync())` and
 * threads the returned handle to its consumers.
 *
 * @throws Error if called more than once
 */
export function initializeTrackStore(options: TrackStoreOptions): TrackStore {
  if (trackStore) {
    throw new Error("Track store already initialized. initializeTrackStore() should only be called once.");
  }

  trackStore = createTrackStore(options);

  return trackStore;
}

/**
 * Reset the singleton (for testing purposes only).
 * @internal
 */
export function _resetTrackStore(): void {
  if (trackStore) timerCleaners.get(trackStore)?.();

  trackStore = null;
}
