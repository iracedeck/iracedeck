// @iracedeck/track-store: the per-track store (issue #1112). Pit-lane landmarks
// learned from live telemetry, the player's fuel laps per car (#1081) and the
// cars seen clipping the pit approach zone (#2067), a section each of one file per track under
// %LOCALAPPDATA%\iRaceDeck\Track Data\<sim>, shared by every deck host and
// merged on every write. The models are @iracedeck/track-data's. There
// is no global getter: the plugin threads the handle initializeTrackStore
// returns, and consumers read the translator, never the store.
export {
  buildTrackFile,
  type NewerSections,
  parseTrackFile,
  readTrackFile,
  serializeTrackFile,
  resolveTrackDataDirectory,
  type ResolveTrackDataDirectoryOptions,
  TRACK_DATA_DIR_ENV,
  TRACK_FILE_VERSION,
  type TrackFile,
  type TrackFileEnvelope,
  type TrackFileMismatch,
  trackFileMismatch,
  trackFileName,
  type TrackFileRead,
  type TrackFileSections,
} from "./track-file.js";
export { TRACK_STORE_OWN_SAMPLES_CAP } from "./pit-lane-slot.js";
export {
  _resetTrackStore,
  createTrackStore,
  initializeTrackStore,
  TRACK_STORE_STALE_TEMP_MS,
  TRACK_STORE_WRITE_DEBOUNCE_MS,
  TRACK_STORE_WRITE_MAX_WAIT_MS,
  type TrackStore,
  type TrackStoreFuelLapInput,
  type TrackStoreOptions,
  type TrackStorePitZoneClipInput,
  type TrackStoreSampleInput,
} from "./track-store.js";
