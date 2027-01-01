/**
 * @iracedeck/race-model
 *
 * The race around the player, for any sim (#2108): how far away the other cars
 * are in time, and which way that is moving. Everything arrives as a plain
 * value, the race order and the session time included. Nothing here ranks cars
 * or reads a clock, a file or a setting.
 */
export {
  type BoxDepartureInput,
  type BoxDepartureState,
  createBoxDepartureState,
  PIT_CRAWL_SPEED_MPS,
  stepBoxDeparture,
} from "./box-departure.js";
export { type CarRunner, runCarDirectly } from "./car-runner.js";
export { type CarWalkDirection, walkCars, wrapIndex } from "./car-walk.js";
export {
  type ClassNeighborMoment,
  type ClassNeighborReading,
  type ClassNeighborsState,
  createClassNeighborsState,
  isCarCrawling,
  NEIGHBOR_LAP_OFFER_DELAY_SECONDS,
  NEIGHBOR_REOFFER_SECONDS,
  NEIGHBOR_SETTLE_SECONDS,
  pauseClassNeighbors,
  type RacingClassNeighbor,
  type RacingClassNeighbors,
  stepClassNeighbors,
} from "./class-neighbor-watch.js";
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
export { driverStanding, type DriverStandingInput, type Places } from "./driver-standing.js";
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
  hasDrivenOff,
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
export {
  createPitEntryAbandonedState,
  PIT_ABANDON_ON_TRACK_S,
  PIT_ABANDON_SPEED_GAIN_MPS,
  type PitEntryAbandonedState,
  type PitEntryPlace,
  type PitEntryReading,
  stepPitEntryAbandoned,
} from "./pit-entry-abandoned.js";
export {
  comparePitVisitPlaces,
  type PitVisitPlaces,
  type PitVisitPlacesInput,
  type PitVisitRival,
} from "./pit-visit-places.js";
export { computeRacePositionTarget } from "./position-walk.js";
export { isRacingSpreadOut, type RaceMoment } from "./race-moment.js";
export { type ClosingCarSide, type ClosingCarState, createClosingCarState } from "./closing-car-state.js";
export {
  CLOSING_CAR_REOFFER_S,
  CLOSING_CAR_TRIGGER_S,
  type ClosingCarInput,
  type ClosingCarOffer,
  stepClosingCar,
} from "./closing-car.js";
export {
  type ClassPace,
  createRoadCarMemory,
  createRoadCarsState,
  type FasterCarBehind,
  resetRoadCarsForReplay,
  type RoadCar,
  type RoadCarMemory,
  type RoadCars,
  type RoadCarsState,
} from "./road-cars-state.js";
export {
  ROAD_ABSENCE_GRACE_S,
  ROAD_APPROACH_MARGIN_S,
  ROAD_APPROACH_RELEASE_S,
  ROAD_FASTER_WINDOW_S,
  type RoadCarReading,
  type RoadCarsInput,
  stepRoadCars,
} from "./road-cars.js";
export {
  createOpponentPitState,
  type OpponentPitCall,
  type OpponentPitCarCall,
  type OpponentPitState,
  resetOpponentPitForReplay,
} from "./opponent-pit-state.js";
export {
  type CarPitPlace,
  OPPONENT_PIT_CAR_COOLDOWN_S,
  OPPONENT_PIT_EPISODE_LINES,
  OPPONENT_PIT_EPISODE_S,
  OPPONENT_PIT_VISIBLE_AHEAD_S,
  OPPONENT_PIT_WAVE_MAX_S,
  OPPONENT_PIT_WAVE_QUIET_S,
  type OpponentPitInput,
  type OpponentPitPlaces,
  type OpponentRoadPlace,
  type OpponentStanding,
  stepOpponentPit,
} from "./opponent-pit.js";
