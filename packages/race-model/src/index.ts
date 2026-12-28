/**
 * @iracedeck/race-model
 *
 * The race around the player, for any sim (#2108): how far away the other cars
 * are in time, and which way that is moving. Everything arrives as a plain
 * value, the race order and the session time included. Nothing here ranks cars
 * or reads a clock, a file or a setting.
 */
export {
  createGapStabilityState,
  GAP_GLITCH_JUMP_S,
  GAP_MAX_RATE,
  GAP_READING_MAX_STEP_S,
  GAP_STABLE_SECONDS,
  type GapStabilitySide,
  type GapStabilityState,
  resetGapStability,
  stepGapStability,
} from "./gap-stability.js";
export {
  classifyTrendChain,
  classifyTrendRate,
  createTrendChain,
  GAP_CHECKPOINT_STEP,
  GAP_DISPLAY_TREND_DEADBAND_S,
  type GapCheckpoint,
  resetTrendChain,
  type TrendChain,
  updateTrendChain,
} from "./gap-trend.js";
export {
  appendProgressSample,
  classifyGapTrend,
  crossingTimeAt,
  GAP_TRACE_MAX_STEP,
  GAP_TRACE_MIN_STEP,
  GAP_TRACE_SPAN_LAPS,
  type GapTrendDirection,
  lapDeltaBetween,
  type ProgressSample,
  type ProgressSampleVerdict,
  type ProgressTrace,
  type ReadonlyProgressTrace,
  recentProgressRate,
  resolveClassNeighbors,
  type StandingsNeighbors,
} from "./gap-utils.js";
export { lapPosition } from "./lap-position.js";
export {
  createLapRateChain,
  type LapRateChain,
  readLapRate,
  resetLapRateChain,
  updateLapRateChain,
} from "./lap-rate.js";
export {
  createLeaderCatchState,
  forwardDistanceMeters,
  LEADER_CATCH_DISTANCE_M,
  type LeaderCatch,
  type LeaderCatchPositions,
  type LeaderCatchState,
  type LeaderCatchWindowInput,
  readLeaderCatch,
  stepLeaderCatchWindow,
} from "./leader-catch.js";
export {
  GAP_ETA_LEADER_CRAWL_MPS,
  GAP_RATE_WINDOW_S,
  type GapReadingInput,
  type PairGapReading,
  readGapAt,
  readPairGap,
  readRoadGap,
  type RoadGapCar,
} from "./pair-gap.js";
export type { RaceMoment } from "./race-moment.js";
