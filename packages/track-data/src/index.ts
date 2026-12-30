/**
 * @iracedeck/track-data
 *
 * Bundled track datasets. Ships a pruned snapshot of Lovely Sim Racing's
 * lovely-track-data corner markers (CC BY-NC-SA 4.0, used with permission —
 * attribution is a grant condition, see `attribution.ts`), keyed by
 * iRacing's `WeekendInfo.TrackName`.
 *
 * Also the pure model of learned pit-lane landmarks (`pit-lane-landmarks.ts`,
 * #1112) and the sim-neutral learner over it (`pit-lane-learner.ts`):
 * positions measured from live telemetry, not Lovely Sim Racing data. Beside
 * it, the model of the fuel laps stored per car (`fuel-history.ts`, #1081) and
 * the rule that loads them into a session (`fuel-history-seed.ts`). And how the
 * player usually drives past the pit entry (`pit-entry-pace.ts`, #2066), which
 * is what a real entry is told from; it is kept in memory only. And the cars
 * seen driving through the pit approach zone and out of it again
 * (`pit-zone.ts`, #2067), with what they say about the track in a running
 * session (`pit-zone-memory.ts`).
 */
export { CORNER_DATA_ATTRIBUTION } from "./attribution.js";
export { type CornerMarker, listCornerNames, resolveCornerMarkers } from "./corner-data.js";
export {
  createFuelSection,
  foldFuelLap,
  FUEL_HISTORY_CAP,
  FUEL_LAP_DUPLICATE_WINDOW_MS,
  FUEL_SECTION_VERSION,
  type FuelCarIdentity,
  type FuelCarRecord,
  type FuelHistoryLap,
  type FuelLapFoldResult,
  fuelLapsOf,
  type FuelSection,
  isDuplicateFuelLap,
  isFuelCarIdentity,
  isFuelHistoryLap,
  isNewerFuelSection,
  normalizeFuelSection,
} from "./fuel-history.js";
export { averageFuelUse, type FuelUse } from "./fuel-use.js";
export {
  createFuelHistorySeed,
  FUEL_LAPS_UNAVAILABLE,
  type FuelHistoryIdentity,
  type FuelHistorySeed,
  type FuelHistorySeedLoad,
  type FuelLapsLoader,
  isSameFuelHistory,
  loadFuelHistorySeed,
  noteRecordedFuelLap,
} from "./fuel-history-seed.js";
export { LOAD_RETRY_MAX_MS, LOAD_RETRY_MS, type LoadRetry } from "./load-retry.js";
export { normalizeCornerName, normalizeTrackKey, slugifyCornerName } from "./normalize.js";
export {
  createPitEntryPace,
  lastZoneEntryPace,
  NO_PIT_ENTRY_SIGNS,
  PIT_ENTRY_CLEAR_AHEAD_M,
  PIT_ENTRY_HOLD_S,
  PIT_ENTRY_MARK_M,
  PIT_ENTRY_MIN_PASSES,
  PIT_ENTRY_PASSES,
  PIT_ENTRY_REJOIN_S,
  PIT_ENTRY_CONFIRM_M,
  PIT_ENTRY_RUN_UP_M,
  PIT_ENTRY_SETTLE_S,
  PIT_ENTRY_SLOW_FRACTION,
  PIT_ENTRY_SPEED_LOSS_M,
  PIT_ENTRY_SPEED_LOSS_MPS,
  PIT_ENTRY_START_TOLERANCE_M,
  PIT_ENTRY_MAX_ZONE_M,
  PIT_ENTRY_PAST_LINE_M,
  PIT_ENTRY_ZONE_M,
  type PitEntryPace,
  type PitEntryPaceReading,
  type PitEntrySigns,
  pitEntryConfirmDistanceM,
  pitEntryConfirmWaitS,
  type PitZoneEntryPace,
  stepPitEntryPace,
} from "./pit-entry-pace.js";
export {
  applyTrackLength,
  foldSample,
  isDuplicatePitLaneSample,
  isNewerPitLaneSection,
  isPitLaneLandmarkSample,
  normalizePitLaneLandmarkRecord,
  normalizePitLanePct,
  normalizePitLaneSection,
  PIT_LANE_DUPLICATE_WINDOW_MS,
  PIT_LANE_LANDMARK_NAMES,
  PIT_LANE_MIN_AGREEING_SAMPLES,
  PIT_LANE_SECTION_VERSION,
  PIT_LANE_TOLERANCE_M,
  PIT_LANE_TOLERANCE_PCT,
  PIT_LANE_WINDOW_CAP,
  type PitLaneFoldResult,
  type PitLaneLandmarkName,
  type PitLaneLandmarkOrigin,
  type PitLaneLandmarkPrevious,
  type PitLaneLandmarkRecord,
  type PitLaneLandmarks,
  type PitLaneLandmarkSample,
  type PitLaneLandmarkSummary,
  type PitLaneResolvedLandmark,
  type PitLaneSection,
  type PitLaneTrackIdentity,
  pitLaneCircularMedianPct,
  pitLaneMidpointPct,
  pitLaneSignedDeltaPct,
  pitLaneTolerancePct,
  resolvePublishedLandmark,
  summarizeLandmark,
} from "./pit-lane-landmarks.js";
export {
  createPitLaneLandmarkLearner,
  learnPitLaneLandmarks,
  loadPitLaneLandmarkLearner,
  PIT_LANE_LOAD_RETRY_MAX_MS,
  PIT_LANE_LOAD_RETRY_MS,
  PIT_LANE_SECTION_UNAVAILABLE,
  type PitLaneLandmarkLearner,
  type PitLaneLandmarksLoader,
  type PitLaneLearnerEdge,
  type PitLaneLearnerLoad,
  type PitLaneLearnerResult,
  type PitLaneLoadRetry,
  pitLaneTrackKey,
  resolvePitLaneLandmarks,
} from "./pit-lane-learner.js";
export {
  applyPitZoneTrackLength,
  createPitZoneSection,
  dropPitZoneClipsAhead,
  foldPitZoneClip,
  foldPitZoneClips,
  isDuplicatePitZoneClip,
  isNewerPitZoneSection,
  isPitZoneClip,
  isPitZoneClipped,
  normalizePitZoneSection,
  PIT_ZONE_CLIP_MAX_AGE_MS,
  PIT_ZONE_CLIPS_CAP,
  PIT_ZONE_DUPLICATE_WINDOW_MS,
  PIT_ZONE_KNOWN_PLAYER_LAPS,
  PIT_ZONE_KNOWN_RIVALS,
  PIT_ZONE_PAST_LINE_M,
  PIT_ZONE_MAX_AHEAD_MS,
  PIT_ZONE_SAME_LAP_MS,
  PIT_ZONE_SECTION_VERSION,
  PIT_ZONE_SESSION_MS,
  type PitZoneClip,
  type PitZoneFoldResult,
  type PitZoneSection,
} from "./pit-zone.js";
export {
  isPitZoneClippedNow,
  PIT_ZONE_HELD_CAP,
  type PitZoneClipSighting,
  createPitZoneMemory,
  loadPitZoneMemory,
  PIT_ZONE_CLIP_RIVALS,
  PIT_ZONE_UNAVAILABLE,
  type PitZoneLoad,
  type PitZoneLoader,
  type PitZoneMemory,
  takePitZoneClips,
} from "./pit-zone-memory.js";
