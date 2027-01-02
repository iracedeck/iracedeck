/**
 * iRacing sim-event translator.
 *
 * Subscribes to `sdkController` ticks, diffs each snapshot against the
 * previous tick, and publishes semantic events through the shared
 * `@iracedeck/event-bus`. With the replay recorder it starts
 * (`replay-recorder.ts`: a controller subscription of its own that publishes
 * the `replay.*` events directly, behind its own gate rather than the
 * translator's replay guard), this package is the one producer of bus events
 * from the iRacing SDK; other packages still import `@iracedeck/iracing-sdk`
 * directly (`deck-iracing`, `replay-engine`, `iracing-actions` and the
 * `audio-scenarios` catalog among them). Future sim translators
 * (`sim-events-ac`, …) sit as parallel siblings and emit the same event
 * catalog.
 *
 * Lifecycle:
 *   - initializeSimEventsIracing(bus, sdkController, logger) subscribes
 *     under id "__sim-events-iracing__", then starts the replay recorder
 *     (`replay-recorder.ts`), the second subscriber; call once at plugin
 *     startup after initializeEventBus() and initializeSDK().
 *   - On each tick the translator stores the latest telemetry (available
 *     via getLatestTelemetry()) and invokes each diff module.
 *   - On disconnect it resets per-tick state so a later reconnect
 *     doesn't replay stale transitions.
 */
import type {
  IEventBus,
  PitReadbackSnapshot,
  QualifyingInvalidationSnapshot,
  RaceStartConditions,
  SessionCategory,
  SessionClass,
  SessionDescriptor,
  SessionStartConditions,
  SimEventMap,
  SimEventName,
} from "@iracedeck/event-bus";
import { OpponentPenaltyFlag } from "@iracedeck/event-bus";
import {
  bindingLapsToGo,
  type BindingLimit,
  CarLeftRight,
  classPositionFromOrder,
  classPositionOrOfficial,
  extractQualifyResults,
  extractSectorStarts,
  getCarNumberFromSessionInfo,
  getDriverFirstNameFromSessionInfo,
  IRSDK_UNLIMITED_LAPS,
  isPlayerInPitStall,
  isPostRace,
  isPreGreen,
  isReplayOnlySession,
  nearestCarGapMeters,
  parseTrackPitSpeedLimit,
  type PauseState,
  type QualifyResultEntry,
  readSubSessionId,
  type ReplayState,
  resolveBindingLimit,
  resolveDriverRatings,
  resolveLapsRemaining,
  resolveTimeRemainingS,
  SessionState,
  type TelemetryData,
  TrkLoc,
} from "@iracedeck/iracing-sdk";
import { type ErrorPolicy, type ILogger, silentLogger } from "@iracedeck/logger";
import {
  isRacingSpreadOut,
  type OpponentPitCarCall,
  type RacingClassNeighbors,
  readPairGap,
  resetOpponentPitForReplay,
  resetRoadCarsForReplay,
  type RoadCars,
  type StandingsNeighbors,
} from "@iracedeck/race-model";
import {
  type CornerMarker,
  createPitLaneLandmarkLearner,
  createPitZoneMemory,
  type FuelHistoryIdentity,
  type FuelLapsLoader,
  isPitZoneClippedNow,
  lastZoneEntryPace,
  NO_PIT_ENTRY_SIGNS,
  pitEntryConfirmDistanceM,
  pitEntryConfirmWaitS,
  type PitLaneLandmarkLearner,
  type PitLaneLandmarkName,
  type PitLaneLandmarksLoader,
  type PitLaneResolvedLandmark,
  type PitLaneTrackIdentity,
  type PitZoneLoader,
  type PitZoneMemory,
  resolveCornerMarkers,
  resolvePitLaneLandmarks,
} from "@iracedeck/track-data";

import { type CarPitPlaceTick, stepCarPitPlaces } from "./diff/car-pit-place.js";
import {
  carProgressThisTick,
  type CarProgressTick,
  type ProgressReadings,
  stepCarProgress,
} from "./diff/car-progress.js";
import { type CautionGapMeasurement, measureCautionGap } from "./diff/caution-gap.js";
import { CATCH_UP_CLEAR_MULTIPLE, type CatchUpBlock, diffCaution, resolveCatchUpBlocks } from "./diff/caution.js";
import { diffClassNeighbors } from "./diff/class-neighbors.js";
import { diffClosingCar } from "./diff/closing-car.js";
import { CORNER_CALLOUT_DEFAULT_LEAD_SECONDS, diffCornerName } from "./diff/corner-name.js";
import { diffDamage } from "./diff/damage.js";
import { diffFasterClass } from "./diff/faster-class.js";
import { createFastestLapJudge, diffFastestLap } from "./diff/fastest-lap.js";
import { diffFlags } from "./diff/flags.js";
import { resolveFuelHistoryIdentity, seedFuelLaps } from "./diff/fuel-history.js";
import {
  createFuelReassuranceRearm,
  diffFuelLapsLeft,
  FUEL_CALLOUT_DEFAULT_MARGIN_LAPS,
  FUEL_LAPS_LEFT_WINDOW_LAPS,
  isPlayerFinalLapReached,
  resolveFuelFinalLapStarted,
  resolveFuelSessionBranch,
} from "./diff/fuel-laps-left.js";
import {
  computeFuelStats,
  createFuelLapTracker,
  diffFuelLaps,
  type FuelLap,
  type FuelLapTracker,
  type FuelStats,
} from "./diff/fuel-laps.js";
import {
  diffGaps,
  GAP_DEFAULT_ALERT_THRESHOLD_S,
  GAP_DEFAULT_MIN_CHANGE_S,
  isStartOrRestartLap,
  readNeighborGap,
} from "./diff/gaps.js";
import { diffIncidentAhead } from "./diff/incident-ahead.js";
import {
  COLLISION_CAR_VALUE_PAVEMENT,
  diffIncidents,
  dropPendingIncident,
  pendingIncident,
  resolveCollisionCarValue,
} from "./diff/incidents.js";
import { diffLaps, tookChequeredAt } from "./diff/laps.js";
import { createLeaderWhiteRearm, diffLeaderWhite } from "./diff/leader-white.js";
import { diffLifecycle } from "./diff/lifecycle.js";
import { diffLimiterToggle } from "./diff/limiter-toggle.js";
import { diffLimiter } from "./diff/limiter.js";
import {
  type LineProgressReadings,
  type LineProgressSource,
  stepLiveProgress,
  stepReplayProgress,
} from "./diff/line-progress.js";
import { orderMarkerCalls } from "./diff/marker-call-order.js";
import {
  diffOpponentFlags,
  OPPONENT_FLAG_DEFAULT_RANGE_SECONDS,
  OPPONENT_FLAG_DEFS,
  type OpponentFlagResolvers,
} from "./diff/opponent-flags.js";
import { diffOpponentPit } from "./diff/opponent-pit.js";
import { diffOvertakes } from "./diff/overtakes.js";
import { resolvePaceCarIdx, resolvePaceCars } from "./diff/pace-cars.js";
import { diffPaceLaps } from "./diff/pace-laps.js";
import { type PaceLineup, resolvePaceLineup } from "./diff/pace-lineup.js";
import { diffPitApproach } from "./diff/pit-approach.js";
import { diffPitBoxCountdown } from "./diff/pit-box-countdown.js";
import { diffPitEntryAbandoned } from "./diff/pit-entry-abandoned.js";
import {
  createPitEntryPaceMemory,
  isFirstRacingLapDone,
  type PitEntryPaceMemory,
  readPitEntryLandmark,
  readPitEntrySigns,
} from "./diff/pit-entry-pace.js";
import {
  diffPitLaneLandmarks,
  resolvePitLaneTrackIdentity,
  seedPitLaneLandmarkLearner,
} from "./diff/pit-lane-landmarks.js";
import { diffPitLane } from "./diff/pit-lane.js";
import { buildSnapshot as buildReadbackSnapshot, diffPitReadback } from "./diff/pit-readback.js";
import { diffPitSpeeding } from "./diff/pit-speeding.js";
import { diffPitStatus } from "./diff/pit-status.js";
import { diffPitStopPosition, keepPitStopPositionAcrossReplay } from "./diff/pit-stop-position.js";
import { diffPitStopSummary } from "./diff/pit-stop-summary.js";
import { diffPitZoneClips, seedPitZoneMemory } from "./diff/pit-zone-clips.js";
import { diffPitsOpen } from "./diff/pits-open.js";
import { stepPlayerCrossing } from "./diff/player-crossing.js";
import { diffRaceDistance } from "./diff/race-distance.js";
import { heldBeforeLeavingWorld, updatePositionTracking } from "./diff/race-finish.js";
import { diffRadar, resolveRadarState } from "./diff/radar.js";
import { stepRoadCars } from "./diff/road-cars.js";
import { resolveRoadRoster } from "./diff/road-roster.js";
import { diffRollingStart } from "./diff/rolling-start.js";
import { diffSectorStart } from "./diff/sector-start.js";
import { diffSectorTimes } from "./diff/sector-times.js";
import { type StallVisit, updateStallVisit } from "./diff/stall-visit.js";
import { stepStartGrid } from "./diff/start-grid.js";
import { diffStartCountdown, diffStartLights } from "./diff/start-lights.js";
import { isGreenHeldForPlayer, startPaceCarIdx, stepStartPaceCar } from "./diff/start-pace-car.js";
import { diffStartSettled } from "./diff/start-settled.js";
import { diffTireTemps, readTireTempsLeavingCar } from "./diff/tire-temps.js";
import { diffTireWear } from "./diff/tire-wear.js";
import { diffToggles } from "./diff/toggles.js";
import { diffTrackGaps, readTrackGapTraces } from "./diff/track-gaps.js";
import { playerInPitLane } from "./diff/track-surface.js";
import { diffTrackWetness, resolveReportedTrackWetness } from "./diff/track-wetness.js";
import {
  resolveCarClassId,
  resolveTrafficClassInfo,
  type TrafficClassInfo,
  updateTrafficReferenceCurves,
} from "./diff/traffic-arrival.js";
import { diffTrafficPitExit } from "./diff/traffic-pit-exit.js";
import { diffTrafficRejoin } from "./diff/traffic-rejoin.js";
import {
  FASTER_CLASS_DEFAULT_NOTICE_SECONDS,
  TRAFFIC_DEFAULT_PIT_EXIT_AFTER_SECONDS,
  TRAFFIC_DEFAULT_PIT_EXIT_BEFORE_SECONDS,
  TRAFFIC_DEFAULT_PIT_EXIT_MERGE_WARN_SECONDS,
} from "./diff/traffic-settings.js";
import type { EmitFn, PendingEvent } from "./diff/types.js";
import { readDisplayState } from "./display-state.js";
import {
  isClockExpiryConfirmed,
  LAP_LINE_GUARD_PCT,
  lapCountCrossings,
  type LeaderFinish,
  leaderWhiteCrossingIndex,
  readLapProgress,
  readLeaderGapAt,
  resolveLeaderFinish,
  staysWithinLapAtChequered,
  UNKNOWN_LEADER_FINISH,
} from "./leader-finish.js";
import { numberOrNull } from "./number-or-null.js";
import { readRaceMoment } from "./race-moment.js";
import { calculateCanonicalRacePositions, type CanonicalOrderSource } from "./race-order.js";
import { type ReplayRecorder, startReplayRecorder } from "./replay-recorder.js";
import { resolveSessionDescriptor, resolveSessionKind } from "./session-descriptor.js";
import {
  advanceSessionIdentity,
  createSessionIdentityBaseline,
  readSessionIdentity,
  type SessionIdentityBaseline,
} from "./session-identity.js";
import type { SessionKind } from "./session-kind.js";
import { classifySession, isLoneSession, resolveSessionType } from "./session-type.js";
import { buildDegradedSimState, buildSimState, type SimStateSnapshot } from "./sim-state.js";
import { resolveStandingStart } from "./start-lights.js";
import {
  type CautionEpisode,
  type CautionPhase,
  type CornerNameState,
  createInitialState,
  createTrafficPitExitState,
  createTrafficRejoinState,
  type GapNeighborState,
  type LastStopTireTemps,
  type RaceFinishResult,
  resetFastestLapBaselines,
  resetFlagsForReplay,
  resetFuelCalloutBaselines,
  resetLimiterWarningsForReplay,
  resetRaceDistanceForReplay,
  resetSectorTimesForReplay,
  resetStartPaceCarForReplay,
  resetTrafficArrivalMotion,
  type RollingStartFormation,
  type SectorLap,
  type TrackLengthState,
  type TrackSectorsState,
  type TranslatorState,
} from "./state.js";
import { createTickStepBoundary, TICK_STEP_KEYS_PER_ID, TickSteps, VALUE_UNAVAILABLE } from "./tick-steps.js";
import {
  isOvalTrack,
  parseTrackLengthMeters,
  resolveTrackDirection,
  resolveTrackType,
  type TrackDirection,
  TrackType,
} from "./track-type.js";
import type { TranslatorController } from "./translator-controller.js";

const SUBSCRIPTION_ID = "__sim-events-iracing__";

/**
 * The global cap of the step boundary's reporter table (#1559, decision 7): four
 * throw sites ({@link TICK_STEP_KEYS_PER_ID}, #1558's per-id cap) for every id the
 * boundary can report — each step and value of the translator's `handleTick`
 * (`translator:<function>`), the tick listeners (`translator:onTranslatorTick`) and the
 * replay recorder's four steps (`replay-recorder:<function>`), which share the
 * boundary. With room for every id's sites the global cap can never be what hides
 * one step's first error. `tick-steps.source.test.ts` counts the ids in both
 * `handleTick`s and fails until this number matches; a new step changes it.
 */
export const TRANSLATOR_REPORTER_MAX_KEYS = 94 * TICK_STEP_KEYS_PER_ID;

/** The step name every {@link onTranslatorTick} listener is called under: one id, `translator:onTranslatorTick`. */
const TICK_LISTENER_STEP = "onTranslatorTick";

type TranslatorInstance = {
  bus: IEventBus;
  controller: TranslatorController;
  logger: ILogger;
  state: TranslatorState;
  latestTelemetry: TelemetryData | null;
  /** What {@link getStateMoment} answers; `null` with no telemetry. */
  stateMoment: object | null;
  /**
   * The lineup `getPaceLineup()` last resolved, keyed on the IDENTITY of
   * the telemetry snapshot and session-info object it was resolved from
   * (issue #1127 review). One expansion of a caution callout reads the lineup
   * through up to five vocabulary entries, and every one of them resolved it
   * afresh — session-info lookups and three passes over the car slots each.
   * Identity is a sound key: the SDK builds a fresh telemetry object per read
   * and hands back the same parsed session-info object until the YAML
   * changes, so an unchanged pair means unchanged inputs. `null` until first
   * asked.
   */
  paceLineupMemo: {
    telemetry: TelemetryData;
    sessionInfo: Record<string, unknown> | null;
    lineup: PaceLineup | null;
  } | null;
  /**
   * The measurement `getCautionGap()` last took (issue #1168), on the same
   * identity key as {@link TranslatorInstance.paceLineupMemo} and for the same
   * reason: a speak gate and several vocabulary entries ask within one
   * expansion. Only the MEASUREMENT is kept — what the translator's latches
   * make of it is read fresh on every call. `null` until first asked.
   */
  cautionGapMemo: {
    telemetry: TelemetryData;
    sessionInfo: Record<string, unknown> | null;
    measurement: CautionGapMeasurement;
  } | null;
  /**
   * The canonical order last resolved, keyed on the identity of every input it
   * was computed from (#711). `handleLiveSteps` writes it from its own order
   * step; `readCanonicalOrder` reuses it on a key match and otherwise computes
   * and stores. `null` until first resolved and after a disconnect.
   *
   * Invariant: the key catches a replaced state object, never an in-place
   * write. The order's in-place inputs have two writers, and each leaves the
   * memo right: `positionLastKnownScores` and `positionFrozen` are written
   * only by `updatePositionTracking`, before the order step writes this memo;
   * {@link progressReadings} is written only by the two line-progress steps,
   * the replay guard's `stepReplayProgress` (issue #1682) and the live batch's
   * `stepLiveProgress` (issue #1742), each of which sets the memo to `null`
   * right after it. Any other writer of the order's inputs must set the memo
   * to `null` too.
   *
   * The source the order came from is stored beside it (issue #1758), so the
   * memo holds what {@link resolveCanonicalOrder} returned; the public
   * readers return the positions alone.
   */
  canonicalOrderMemo: {
    telemetry: TelemetryData;
    sessionInfo: Record<string, unknown> | null;
    state: TranslatorState;
    positions: readonly number[];
    source: CanonicalOrderSource;
  } | null;
  /**
   * The last line-progress step's per-car readings (issues #1682, #1742,
   * `diff/line-progress.ts`), paired with the telemetry object they were read
   * from and the step that read them: the live step's on a live tick, the
   * replay step's on a tick the replay guard swallowed. Every reader takes
   * them only for that very telemetry (`progressReadingsFor`,
   * `liveProgressFor`), so a reader between ticks never applies one tick's
   * readings to another's telemetry, nor a replay reading to a live tick. Kept
   * here rather than in `TranslatorState` so no telemetry object lands in the
   * state a Telemetry Snapshot dumps. Cleared before either step runs and
   * written only once it has returned, so a tick it threw on has none; also
   * cleared on the replay exit and a disconnect.
   */
  progressReadings: {
    telemetry: TelemetryData;
    source: LineProgressSource;
    progress: ProgressReadings;
  } | null;
  /** Cached pit speed limit (m/s) parsed from session YAML. 0 = not parsed. */
  pitSpeedLimitMps: number;
  pitSpeedLimitKey: string;
  /**
   * The last approach id handed to a car around the player (issue #1981).
   * Here rather than in the state so an id is never used twice, across a
   * session change or a reconnect either.
   */
  lastRoadApproachId: number;
  /** The last id handed to a first call about a faster class (issue #1119); never reused. */
  lastFasterClassCallId: number;
  /**
   * Whether the last tick was out of the live car view, by the controller's
   * debounced replay state: the replay guard's edge, at which the state is
   * wiped and `sim.liveViewChanged` published (issue #1759). Deliberately NOT
   * reset by `handleDisconnect`, so a reconnect straight back into a replay
   * view is no edge, and the first live tick after a reconnect that left the
   * driver out of the live view publishes the return.
   */
  lastTickInReplay: boolean;
  /**
   * The live-view state the translator last published as
   * `sim.liveViewChanged` (`true`: left), issue #1759. The leave is published
   * first in its tick, ahead of the frame, while the guard's entry runs at the
   * guard, so the two are separate facts for the one case where they part: a
   * frame that throws between them. Then the leave is not published again on
   * the next tick, whose guard runs the entry, and a live tick answers it with
   * the return even if no entry ever ran. Equal to `lastTickInReplay` at the
   * start of every other tick, and, like it, not reset by `handleDisconnect`.
   */
  liveViewLeft: boolean;
  /**
   * The pause state the translator last published as `sim.pauseChanged`
   * (issue #1759), from the controller's pause listener. Starts `false`, as
   * every consumer starts out running, and is never reset: the controller
   * tells "running" itself when a connection ends a pause.
   */
  simPaused: boolean;
  /** Removes the translator's one pause listener from the controller; called by {@link _resetSimEventsIracing}. */
  removePauseListener: () => void;
  /**
   * The `(SubSessionID, SessionNum)` baseline session-change detection reads
   * each tick against (issues #564, #1509; the rule is `session-identity.ts`).
   * Kept on the instance — not in `TranslatorState` — so it survives the
   * replay guard's per-tick state wipes. iRacing's between-session transition
   * commonly passes through `IsReplayPlaying: true` ticks, and if the baseline
   * lived in state the wipe would null it out before the change could be
   * detected. Reset only by `handleDisconnect`.
   */
  sessionIdentity: SessionIdentityBaseline;
  /**
   * The last good answer of each value a tick hands from one step to the next
   * (#1559, decision 3), by the value's name: what a value whose resolver throws
   * falls back to. It belongs to the session the identity above names, so
   * `resetPerSessionState` and `handleDisconnect` clear it, and the replay wipe,
   * which keeps the session, leaves it.
   */
  lastValues: Map<string, unknown>;
  /**
   * `driver.firstOnTrack` tracking — session-scoped (issue #564), not
   * connection-scoped. Kept on the instance (not `TranslatorState`) so it
   * survives the replay guard's per-tick state wipes; reset by
   * `resetPerSessionState` on a `SessionNum` change and by `handleDisconnect`
   * on a fresh connection. Seeding stays `true` across session resets — if
   * the driver is already on track at the moment of the transition,
   * re-seeding would silently mark fired and swallow the very fire we want.
   * See `diffFirstOnTrack`.
   */
  firstOnTrackSeeded: boolean;
  firstOnTrackFired: boolean;
  /**
   * Fresh-connect `session.changed` latch (issues #568, #668). When the
   * plugin connects directly into a session there's no prior SessionNum to
   * drive a `session.changed` delta, so the callouts keyed off it would never
   * fire. We synthesize one `session.changed { from: -1, to: SessionNum }` on
   * the first tick that satisfies the gating conditions. The SessionState gate
   * depends on the classified session type:
   *   - race (#568): pre-green only (GetInCar/Warmup/ParadeLaps), so we don't
   *     fire the grid brief on a mid-race reconnect.
   *   - practice/qualifying (#668): pre-green OR during green (Racing), since
   *     those sessions sit in `Racing` their whole green period and connecting
   *     mid-session is the normal case (the conditions brief is what the
   *     driver wants on connect).
   * Latched once the decision is made — either we fired, or we observed a
   * state that disqualifies the synthesis (a race at/after green, or any
   * session winding down at Checkered/CoolDown). `SessionState.Invalid` keeps
   * the latch open so telemetry that hasn't settled yet doesn't slam the door.
   * Cleared by `handleDisconnect` so a reconnect re-checks.
   */
  freshConnectFireChecked: boolean;
  /**
   * Once-per-episode marker for the replay-only skip log (issue #908). The
   * #604 replay-only gate deliberately does NOT latch
   * `freshConnectFireChecked`, so while a replay-only session is open the
   * gate re-evaluates — and would otherwise log the skip — on every tick
   * (~60 INFO lines/s). Set when the skip is first logged; reset when a
   * non-replay-only tick is observed (checked ahead of the fresh-connect
   * gate in `handleTick`, so a tick without SessionNum still ends the
   * episode) and by `handleDisconnect`, so a later replay episode logs
   * again. Logging only — no effect on the synthesis/latch behavior.
   */
  freshConnectReplaySkipLogged: boolean;
  /**
   * Validated per-lap fuel consumption history (issue #465). Instance-level
   * — NOT `TranslatorState` — so the replay guard's per-tick state wipes and
   * `resetPerSessionState` don't destroy the accumulated stats: garage visits
   * (replay-mode ticks) keep the data visible for fuel planning, and a
   * session change only arms `pendingSessionWipe`, which `diffFuelLaps`
   * executes on the first live-in-car tick of the new session. Fully reset by
   * `handleDisconnect`. Read via `takeFuelLaps()`.
   */
  fuelLaps: FuelLapTracker;
  /**
   * The learned pit-lane landmarks of the track in session (issue #1112),
   * which `diffPitLaneLandmarks` folds each accepted edge into and the
   * pit-exit detector reads. Instance-level — NOT `TranslatorState` —
   * like `fuelLaps`, so the replay guard's wipes (every garage visit) keep
   * it. Emptied by `resetPerSessionState` and `handleDisconnect`, so the
   * first live tick after either loads it again through
   * {@link loadPitLaneLandmarks}: the store's current section, including its
   * unwritten samples.
   */
  pitLaneLearner: PitLaneLandmarkLearner;
  /**
   * Whether the racing line clips this track's approach zone: learned since the
   * connect (#1728, `diff/pit-zone-clips.ts`), or known from the track's file
   * (#2067), which {@link loadPitZone} reads.
   */
  pitZone: PitZoneMemory;
  /**
   * How the player usually drives past the pit entry of this track in this car
   * (#2066, `diff/pit-entry-pace.ts`). Instance-level — NOT `TranslatorState` —
   * like {@link pitZone}: a practice teaches the race after it.
   */
  pitEntryPace: PitEntryPaceMemory;
  /**
   * The track identity `resolvePitLaneTrackIdentity` last built (issue
   * #1112), keyed on the session-info object it read, as
   * {@link TranslatorInstance.paceLineupMemo} is and for the same reason: the
   * SDK hands back the same parsed object until the YAML changes. So a tick
   * with unchanged session info hands the learner the very identity it holds,
   * which `loadPitLaneLandmarkLearner` keeps by reference, and neither the
   * identity, the track length nor its key is rebuilt. Dropped with the
   * learner. `null` until first resolved.
   */
  pitLaneTrackMemo: {
    sessionInfo: Record<string, unknown> | null;
    track: PitLaneTrackIdentity | null;
  } | null;
  /**
   * The class lap times and each car's class `resolveTrafficClassInfo` last
   * read (issue #1113), keyed on the session-info object it read, as
   * {@link TranslatorInstance.pitLaneTrackMemo} is: the SDK hands back the
   * same parsed object until the YAML changes, so the driver list is walked
   * once per change rather than on every tick. Needs no reset: a new object
   * re-reads it. `null` until first resolved.
   */
  trafficClassMemo: {
    sessionInfo: Record<string, unknown> | null;
    classes: TrafficClassInfo | null;
  } | null;
  /**
   * The descriptor `getSessionDescriptor()` last built (issue #1814), keyed on
   * the session-info object it read and the tick's `SessionNum`, as
   * {@link TranslatorInstance.trafficClassMemo} is keyed on the object: the
   * SDK hands back the same parsed object until the YAML changes, and the
   * session number picks the current session's entry in it. So a reader that
   * asks every second gets the same frozen object until either changes, and
   * the driver list is walked once per change. Needs no reset: a new object
   * or number re-reads it. `null` until first resolved.
   */
  sessionDescriptorMemo: {
    sessionInfo: Record<string, unknown> | null;
    sessionNum: number | undefined;
    descriptor: SessionDescriptor | null;
  } | null;
  /**
   * The car and track `resolveFuelHistoryIdentity` last found (issue #1081),
   * keyed on what it read, so the driver list is not searched on every tick:
   * the session-info object, as {@link TranslatorInstance.pitLaneTrackMemo} is,
   * and the tick's track, `null` on one it failed to resolve on. Dropped with
   * that memo. `null` until first resolved.
   */
  fuelHistoryMemo: {
    sessionInfo: Record<string, unknown> | null;
    track: PitLaneTrackIdentity | null;
    identity: FuelHistoryIdentity | null;
  } | null;
  /** The store's loader the fuel history is seeded from (issue #1081); `null` when none was given (start empty). */
  loadFuelLaps: FuelLapsLoader | null;
  /** The store's loader of the track's pit-zone clips (issue #2067); `null` when none was given (each connection learns them). */
  loadPitZone: PitZoneLoader | null;
  /** The store's loader the learner is seeded from (issue #1112); `null` when none was given (learn from empty). */
  loadPitLaneLandmarks: PitLaneLandmarksLoader | null;
  /** Scoped logger for the pit-lane landmark edge diagnostics (issue #1112), all at debug. */
  pitLaneLandmarkLogger: ILogger;
  /**
   * Whether the rejoin detector runs (issue #1113, the spec's fourth
   * amendment): the `trafficRejoin` development flag, fixed for the run. Off,
   * `diffTrafficRejoin` is never called, so its episode never opens and
   * neither `traffic.rejoin` nor `traffic.rejoinTowed` is ever published.
   */
  trafficRejoin: boolean;
  /** Scoped logger for the rejoin detector's debug lines (issue #1113). */
  trafficRejoinLogger: ILogger;
  /** Scoped logger for the pit-exit detector's debug lines (issue #1113). */
  trafficPitExitLogger: ILogger;
  /**
   * Live-read safety margin (laps) for the laps-of-fuel-left callouts
   * (issue #838). Plugins wire it to the `fuelCalloutMarginLaps` global
   * setting (sanitized); defaults to the constant when no closure is given.
   */
  getFuelLapsLeftMarginLaps: () => number;
  /**
   * Live-read announcement lead (seconds) for the corner-name callouts
   * (issue #888). Plugins wire it to the `cornerCalloutLeadSeconds` global
   * setting (sanitized); defaults to the constant when no closure is given.
   */
  getCornerCalloutLeadSeconds: () => number;
  /**
   * Live-read gap alert threshold (seconds) for the gap callouts
   * (issue #933). Plugins wire it to the `gapAlertThresholdSeconds` global
   * setting; defaults to the constant when no closure is given.
   */
  getGapAlertThresholdSeconds: () => number;
  /**
   * Live-read minimum gap movement (seconds) between gap trend
   * announcements — the anti-ping-pong gate (issue #933 follow-up). Plugins
   * wire it to the `gapCalloutMinChangeSeconds` global setting.
   */
  getGapMinChangeSeconds: () => number;
  /**
   * Live-read pit-exit traffic window (issue #1113): how long before and after
   * the player's own arrival at the end of the exit blend a car counts as
   * traffic. Plugins wire them to the `trafficPitExit*Seconds` global
   * settings through their `sanitizeTrafficPitExit*` sanitizers; each
   * defaults to its constant when no closure is given. Rejoin reads no
   * setting: its bands are fixed.
   */
  getTrafficPitExitBeforeSeconds: () => number;
  getTrafficPitExitAfterSeconds: () => number;
  /**
   * Live-read pit-exit merge warning threshold (issue #1113, amended
   * 2026-11-20): in the exit lane, a timed car reaching the end of the blend
   * within this long of the player gets "Watch for cars." once. Plugins wire it
   * to `trafficPitExitMergeWarnSeconds` through
   * `sanitizeTrafficPitExitMergeWarnSeconds`; it defaults to its constant when
   * no closure is given.
   */
  getTrafficPitExitMergeWarnSeconds: () => number;
  /**
   * Live-read notice of the faster-class calls (issue #1119). Plugins
   * wire it to `fasterClassNoticeSeconds` through
   * `sanitizeFasterClassNoticeSeconds`.
   */
  getFasterClassNoticeSeconds: () => number;
  /**
   * The live-read resolvers `diffOpponentFlags` consumes, bound once at init:
   * the per-flag opt-in (issue #936 — enforced in the diff, not only at the
   * audio layer, so a disabled subject never consumes the burst-aggregation
   * budget; plugins wire it to the `calloutEnabledOpponentFlag*` global
   * settings), the race gap from THIS instance's traces (issue #1274), and the
   * race-gap range (plugins wire it to `opponentFlagRangeSeconds`).
   */
  opponentFlagResolvers: OpponentFlagResolvers;
  /** Scoped logger for the opponent-flag debug lines (issue #1273). */
  opponentFlagLogger: ILogger;
  /** See {@link SimEventsIracingSettingsOptions.getOpponentPitCalloutEnabled}. */
  getOpponentPitCalloutEnabled: (relation: OpponentPitCarCall["relation"]) => boolean;
  /** Scoped logger for the start-settled diff (issue #1924): its two info lines and the debug numbers behind them. */
  startSettledLogger: ILogger;
  /** Scoped logger for the race distance diff (issue #1974): an info line per event and the numbers behind it at debug. */
  raceDistanceLogger: ILogger;
  /** Scoped logger for the incident-ahead diff (issue #1978): an info line per event and the numbers behind it at debug. */
  incidentAheadLogger: ILogger;
  fasterClassLogger: ILogger;
  /** Scoped logger for the pit-stop position diff (issue #1756): its two info lines and the debug numbers behind them. */
  pitStopPositionLogger: ILogger;
  /**
   * The replay recorder (issue #1468), the controller subscriber started right
   * after the translator's own; `null` only between the translator's
   * subscription and the recorder's start. Stopped by `_resetSimEventsIracing`.
   */
  replayRecorder: ReplayRecorder | null;
  /**
   * The step boundary of every tick (#1559): each step and value of
   * `handleTick`, and each tick listener, runs through it under
   * `translator:<function>`. It wraps this instance's own #1558 error boundary,
   * which the replay recorder shares; both are built by
   * `initializeSimEventsIracing` and dropped with the instance.
   */
  steps: TickSteps;
};

/**
 * The settings-backed half of {@link SimEventsIracingOptions} (issue #838):
 * knobs the diffs read live, injected as closures so this package stays
 * independent of `@iracedeck/deck-core`. A plugin builds every one of them from
 * the global settings (`race-engineer-wiring`'s `createIracingTranslatorOptions`,
 * typed `Required<…>` of this so a new knob fails its typecheck until it is
 * built there).
 */
export type SimEventsIracingSettingsOptions = {
  /**
   * Live-read margin (laps) subtracted from the raw laps-of-fuel-left
   * estimate before the spoken count is derived. Plugins compose it from
   * the `fuelCalloutMarginLaps` global setting via
   * `sanitizeFuelCalloutMarginLaps`. Default: a constant
   * {@link FUEL_CALLOUT_DEFAULT_MARGIN_LAPS}.
   */
  getFuelLapsLeftMarginLaps?: () => number;
  /**
   * Live-read announcement lead (seconds) for the corner-name callouts
   * (issue #888). Plugins compose it from the `cornerCalloutLeadSeconds`
   * global setting via `sanitizeCornerCalloutLeadSeconds`. Default: a
   * constant {@link CORNER_CALLOUT_DEFAULT_LEAD_SECONDS}.
   */
  getCornerCalloutLeadSeconds?: () => number;
  /**
   * Live-read gap alert threshold (seconds) for the gap callouts
   * (issue #933). Plugins compose it from the `gapAlertThresholdSeconds`
   * global setting. Default: a constant {@link GAP_DEFAULT_ALERT_THRESHOLD_S}.
   */
  getGapAlertThresholdSeconds?: () => number;
  /**
   * Live-read minimum gap movement (seconds) between gap trend
   * announcements (issue #933 follow-up). Plugins compose it from the
   * `gapCalloutMinChangeSeconds` global setting. Default: a constant
   * {@link GAP_DEFAULT_MIN_CHANGE_S}.
   */
  getGapMinChangeSeconds?: () => number;
  /**
   * Live-read per-flag opt-in for the opponent penalty-flag callouts
   * (issue #936). Plugins compose it from the `calloutEnabledOpponentFlag*`
   * global settings. Default: everything enabled.
   */
  getOpponentFlagCalloutEnabled?: (flag: OpponentPenaltyFlag) => boolean;
  /**
   * Live-read opt-in for the pit-entry callouts by what the car is to the
   * player (issue #1995): a car whose call is off is in no wave. Default:
   * everything enabled.
   */
  getOpponentPitCalloutEnabled?: (relation: OpponentPitCarCall["relation"]) => boolean;
  /**
   * Live-read race-gap range (seconds) for the opponent penalty-flag
   * callouts (issue #1274) — only a same-class car this close ahead or
   * behind in the race is announced. Plugins compose it from the
   * `opponentFlagRangeSeconds` global setting via
   * `sanitizeOpponentFlagRangeSeconds`. Default: a constant
   * {@link OPPONENT_FLAG_DEFAULT_RANGE_SECONDS}.
   */
  getOpponentFlagRangeSeconds?: () => number;
  /**
   * Live-read pit-exit window (seconds) before the player's own arrival at the
   * end of the exit blend (issue #1113). Plugins compose it from the
   * `trafficPitExitBeforeSeconds` global setting via
   * `sanitizeTrafficPitExitBeforeSeconds`. Default: a constant
   * {@link TRAFFIC_DEFAULT_PIT_EXIT_BEFORE_SECONDS}.
   */
  getTrafficPitExitBeforeSeconds?: () => number;
  /**
   * Live-read pit-exit window (seconds) after the player's own arrival at the
   * end of the exit blend (issue #1113). Plugins compose it from the
   * `trafficPitExitAfterSeconds` global setting via
   * `sanitizeTrafficPitExitAfterSeconds`. Default: a constant
   * {@link TRAFFIC_DEFAULT_PIT_EXIT_AFTER_SECONDS}.
   */
  getTrafficPitExitAfterSeconds?: () => number;
  /**
   * Live-read pit-exit merge warning threshold (seconds, issue #1113, amended
   * 2026-11-20): a timed car reaching the end of the exit blend within this
   * long of the player, either side, while the player is in the exit lane.
   * Plugins compose it from the `trafficPitExitMergeWarnSeconds` global
   * setting via `sanitizeTrafficPitExitMergeWarnSeconds`. Default: a constant
   * {@link TRAFFIC_DEFAULT_PIT_EXIT_MERGE_WARN_SECONDS}.
   */
  getTrafficPitExitMergeWarnSeconds?: () => number;
  /**
   * Live-read notice (seconds) of the faster-class calls (issue #1119): how
   * long before it arrives a car of a faster class is first called. Plugins
   * compose it from the `fasterClassNoticeSeconds` global setting via
   * `sanitizeFasterClassNoticeSeconds`. Default: a constant
   * {@link FASTER_CLASS_DEFAULT_NOTICE_SECONDS}.
   */
  getFasterClassNoticeSeconds?: () => number;
};

/**
 * Optional wiring for {@link initializeSimEventsIracing}: the settings-backed
 * knobs, and the step boundary's policy and clock (#1559), which no setting
 * backs and every plugin build leaves at their defaults.
 */
export type SimEventsIracingOptions = SimEventsIracingSettingsOptions & {
  /**
   * What a step of a tick that throws does (#1559, decision 8), #1558's policy
   * type. `"report"`, the default and what every plugin build runs, reports the
   * throw through the bounded reporter (one `error` line per throw site, repeats
   * summarised) and the tick carries on without that step's events. `"rethrow"`
   * reports nothing: every step still runs and the flush still happens, then
   * the first error is thrown out of the translator's controller callback. A test
   * that drives ticks chooses `"rethrow"`, so a diff that starts throwing fails it.
   */
  onStepError?: ErrorPolicy;
  /** The step reporter's clock, in milliseconds. Default: `Date.now()`, read on every call. A test passes a fake. */
  errorClock?: () => number;
  /**
   * The pit-lane landmark store's reader (issue #1112): the learned section of
   * a track, or `null` when there is none. The translator does no file IO; a
   * plugin wires this to `@iracedeck/track-store`. Called from a live tick,
   * once per track identity, again after a session change or a disconnect;
   * what it returns is read leniently and brought in line with the session's
   * track length (a changed length is a rebuild). A throw, a `null` or an
   * unreadable answer leaves the learner empty for that track. Default: no
   * loader, so every session learns from nothing.
   */
  loadPitLaneLandmarks?: PitLaneLandmarksLoader;
  /**
   * The same store's reader of the fuel laps of a car at a track (issue
   * #1081), which the fuel history starts from; `fuel.lapRecorded` is how they
   * get there. Called from a live tick, once per car and track, and again
   * after a session change, a restart or a disconnect. A throw or a `null`
   * leaves the history empty. Default: no loader, so every session starts
   * with no laps.
   */
  loadFuelLaps?: FuelLapsLoader;
  /**
   * The same store's reader of the cars seen clipping a track's pit approach
   * zone (issue #2067); `pitLane.zoneClipped` is how they get there. Called
   * from a live tick, once per track and connection. A throw or a `null` leaves
   * the zone to be learned again. Default: no loader, so every connection
   * learns it.
   */
  loadPitZone?: PitZoneLoader;
  /**
   * Run the rejoin detector (issue #1113): the `trafficRejoin` platform flag,
   * which no setting backs. The rejoin warnings do not ship (the spec's fourth
   * amendment, 2026-11-21): every plugin's committed `platform-features.json`
   * has the flag off, a developer turns it on through
   * `feature-flags.local.json`, and the scenario harness always runs with it.
   * Off, the detector never runs, so no `traffic.rejoin` or
   * `traffic.rejoinTowed` is ever published and no tick spends time on it.
   * Default: `false` — a caller that does not opt in gets no rejoin traffic.
   */
  trafficRejoin?: boolean;
};

let instance: TranslatorInstance | null = null;

/**
 * What runs after the translator on every controller callback (#1500). Module
 * level, so a listener registered before {@link initializeSimEventsIracing}
 * is kept; {@link _resetSimEventsIracing} clears it.
 */
const tickListeners = new Set<() => void>();

/**
 * Registers `listener` to run at the end of the translator's own controller
 * callback (#1500), on every one: a connected tick, a connected callback
 * without telemetry, and a disconnect. It runs after the translator has
 * handled that callback, so a read inside it — {@link getSessionType},
 * {@link getSessionKind}, {@link getLatestTelemetry} — sees this tick's state.
 * That ordering is the contract; a second `sdkController` subscriber would
 * only have had the subscription order. It also runs when the translator
 * throws on the callback, before the throw goes on to the controller. A
 * listener that throws is skipped: the next listener and the translator's
 * next tick still run. Every listener is called through the translator's step
 * boundary (#1559) under one id, `translator:onTranslatorTick`, so a throw is
 * reported as a step's is: one `error` line per throw site, repeats counted and
 * summarised once a minute, recovery declared after a quiet minute. Under the
 * `"rethrow"` policy the throw is held and thrown out of the translator's
 * callback once every listener has run. Returns the unsubscribe.
 */
export function onTranslatorTick(listener: () => void): () => void {
  tickListeners.add(listener);

  return () => {
    tickListeners.delete(listener);
  };
}

/**
 * Run every {@link onTranslatorTick} listener, each isolated from the others by
 * the step boundary, under `translator:onTranslatorTick`. Over a snapshot, so a
 * listener registered during the pass (or one that unsubscribes and registers
 * again) is first called on the next update, never twice on this one; one
 * unsubscribed during the pass is not called. The id is fixed, so a listener
 * that unsubscribes and then throws leaves nothing to forget.
 */
function notifyTickListeners(steps: TickSteps): void {
  for (const listener of [...tickListeners]) {
    if (!tickListeners.has(listener)) continue;

    steps.run(TICK_LISTENER_STEP, listener);
  }
}

/**
 * Initialize the iRacing translator singleton. Subscribes to sdkController
 * and starts publishing events to the shared event bus. Throws on double
 * initialization — call once per plugin process.
 */
export function initializeSimEventsIracing(
  eventBus: IEventBus,
  sdkController: TranslatorController,
  logger: ILogger = silentLogger,
  options: SimEventsIracingOptions = {},
): void {
  if (instance) {
    throw new Error("sim-events-iracing already initialized. initializeSimEventsIracing() should only be called once.");
  }

  // The step boundary (#1559, decision 7): per instance, never at module scope,
  // so two inits after `_resetSimEventsIracing` share no counts. It is the
  // translator's own reporter table, apart from the controller's, shared with
  // the replay recorder below. Named `translator-step`, each throw classified by
  // its step (#1814).
  const boundary = createTickStepBoundary({
    logger,
    policy: options.onStepError,
    now: options.errorClock,
    maxKeys: TRANSLATOR_REPORTER_MAX_KEYS,
  });

  const self: TranslatorInstance = {
    bus: eventBus,
    controller: sdkController,
    logger,
    state: createInitialState(),
    latestTelemetry: null,
    stateMoment: null,
    paceLineupMemo: null,
    cautionGapMemo: null,
    canonicalOrderMemo: null,
    progressReadings: null,
    pitSpeedLimitMps: 0,
    pitSpeedLimitKey: "",
    lastRoadApproachId: 0,
    lastFasterClassCallId: 0,
    lastTickInReplay: false,
    liveViewLeft: false,
    simPaused: false,
    removePauseListener: () => undefined,
    sessionIdentity: createSessionIdentityBaseline(),
    lastValues: new Map(),
    firstOnTrackSeeded: false,
    firstOnTrackFired: false,
    freshConnectFireChecked: false,
    freshConnectReplaySkipLogged: false,
    fuelLaps: createFuelLapTracker(),
    pitLaneLearner: createPitLaneLandmarkLearner(),
    pitZone: createPitZoneMemory(),
    pitEntryPace: createPitEntryPaceMemory(),
    pitLaneTrackMemo: null,
    fuelHistoryMemo: null,
    loadFuelLaps: options.loadFuelLaps ?? null,
    loadPitZone: options.loadPitZone ?? null,
    trafficClassMemo: null,
    sessionDescriptorMemo: null,
    loadPitLaneLandmarks: options.loadPitLaneLandmarks ?? null,
    pitLaneLandmarkLogger: logger.createScope("PitLaneLandmarks"),
    trafficRejoin: options.trafficRejoin === true,
    trafficRejoinLogger: logger.createScope("Rejoin"),
    trafficPitExitLogger: logger.createScope("PitExit"),
    getFuelLapsLeftMarginLaps: options.getFuelLapsLeftMarginLaps ?? (() => FUEL_CALLOUT_DEFAULT_MARGIN_LAPS),
    getCornerCalloutLeadSeconds: options.getCornerCalloutLeadSeconds ?? (() => CORNER_CALLOUT_DEFAULT_LEAD_SECONDS),
    getGapAlertThresholdSeconds: options.getGapAlertThresholdSeconds ?? (() => GAP_DEFAULT_ALERT_THRESHOLD_S),
    getGapMinChangeSeconds: options.getGapMinChangeSeconds ?? (() => GAP_DEFAULT_MIN_CHANGE_S),
    getTrafficPitExitBeforeSeconds:
      options.getTrafficPitExitBeforeSeconds ?? (() => TRAFFIC_DEFAULT_PIT_EXIT_BEFORE_SECONDS),
    getTrafficPitExitAfterSeconds:
      options.getTrafficPitExitAfterSeconds ?? (() => TRAFFIC_DEFAULT_PIT_EXIT_AFTER_SECONDS),
    getTrafficPitExitMergeWarnSeconds:
      options.getTrafficPitExitMergeWarnSeconds ?? (() => TRAFFIC_DEFAULT_PIT_EXIT_MERGE_WARN_SECONDS),
    getFasterClassNoticeSeconds: options.getFasterClassNoticeSeconds ?? (() => FASTER_CLASS_DEFAULT_NOTICE_SECONDS),
    opponentFlagResolvers: {
      getCalloutEnabled: options.getOpponentFlagCalloutEnabled ?? (() => true),
      getRaceGap: (aheadCarIdx, behindCarIdx) => liveGapBetween(self, aheadCarIdx, behindCarIdx),
      getRangeSeconds: options.getOpponentFlagRangeSeconds ?? (() => OPPONENT_FLAG_DEFAULT_RANGE_SECONDS),
    },
    opponentFlagLogger: logger.createScope("OpponentFlags"),
    getOpponentPitCalloutEnabled: options.getOpponentPitCalloutEnabled ?? (() => true),
    startSettledLogger: logger.createScope("StartSettled"),
    raceDistanceLogger: logger.createScope("RaceDistance"),
    incidentAheadLogger: logger.createScope("IncidentAhead"),
    fasterClassLogger: logger.createScope("FasterClass"),
    pitStopPositionLogger: logger.createScope("PitStopPosition"),
    replayRecorder: null,
    steps: new TickSteps({ boundary, prefix: "translator:" }),
  };

  instance = self;

  // The sim's pause state (issue #1759): one listener for the translator's
  // life, removed by `_resetSimEventsIracing`. Registered before the
  // subscription, since registering starts no poll; the controller decides
  // the pause on its own poll, so this is a listener and not a tick stage,
  // and it has no `TICK_ORDER` row.
  self.removePauseListener = sdkController.onPauseChange((paused, atMs) => publishPauseChange(self, paused, atMs));

  sdkController.subscribe(SUBSCRIPTION_ID, (telemetry, isConnected) => {
    let completed = false;

    try {
      handleCallback(self, telemetry, isConnected);
      completed = true;
    } finally {
      // After the translator, on every path out of this callback (#1500), a
      // throw from the tick's frame included (#1559, decision 1). Since #1558
      // the controller isolates each subscriber, so such a throw costs this
      // callback only: the replay recorder after it still runs. The listeners
      // still see it. Then, under the `"rethrow"` policy, the first error a step
      // or a listener held is thrown, after the whole tick has run (decision 8),
      // unless the frame threw: that throw is already on its way out and must
      // not be replaced, so the held error is dropped. Under `"report"` nothing
      // is held.
      notifyTickListeners(self.steps);

      if (completed) self.steps.finish();
      else self.steps.discard();
    }
  });

  // The replay recorders (issue #1468), their own subscriber. Subscribed AFTER
  // the translator, so the controller, which notifies in subscription order,
  // runs the translator's tick first and the recorder's second: on one tick
  // the bus sees the translator's publishes, then the recorder's
  // (`CONTROLLER_TICK_ORDER` in `tick-order.ts`). The logger is the
  // translator's own, unscoped, as the recorders had it inside `handleTick`,
  // and so is the error boundary (#1559, decision 10): one reporter table and
  // one policy for both subscribers' steps.
  self.replayRecorder = startReplayRecorder(eventBus, sdkController, logger, boundary);

  logger.info("sim-events-iracing translator initialized");
}

/** One controller callback of the translator: a disconnect, a connected callback without telemetry, or a tick. */
function handleCallback(self: TranslatorInstance, telemetry: TelemetryData | null, isConnected: boolean): void {
  if (!isConnected) {
    handleDisconnect(self);

    return;
  }

  if (!telemetry) return;

  self.latestTelemetry = telemetry;
  self.stateMoment = {};
  handleTick(self, telemetry);
}

/** Returns the latest telemetry snapshot, or null if never received / disconnected. */
export function getLatestTelemetry(): TelemetryData | null {
  return instance?.latestTelemetry ?? null;
}

/** The session info as it stands, or `null` before the first tick, as for {@link getLatestTelemetry}. */
export function getLatestSessionInfo(): Record<string, unknown> | null {
  return instance?.latestTelemetry ? (instance.controller.getSessionInfo() as Record<string, unknown> | null) : null;
}

/**
 * What stands for what the translator knows now, compared by identity (#2142):
 * new with each tick, and new again once the tick's live steps have run. So an
 * event they publish never meets a state that an event ahead of them had built
 * from the order and gaps before them.
 */
export function getStateMoment(): object | null {
  return instance?.stateMoment ?? null;
}

/**
 * Returns the current iRacing session type ("Race", "Practice", "Open Qualify",
 * "Lone Qualify", …) or empty string if session info is unavailable. Resolved
 * from the SDK's session YAML; action consumers use this to gate session-
 * specific behavior without taking a direct dependency on `@iracedeck/iracing-sdk`.
 */
export function getSessionType(): string {
  if (!instance || !instance.latestTelemetry) return "";

  const sessionInfo = instance.controller.getSessionInfo() as Record<string, unknown> | null;

  return resolveSessionType(sessionInfo, instance.latestTelemetry);
}

/**
 * Returns the current session classified by {@link classifySession} (#1587):
 * its practice / qualifying / race bucket and whether it is a Lone Qualify.
 * `null` when the translator has no telemetry yet or session info does not
 * name the session — the same cases {@link getSessionType} answers `""` for.
 * What the Race Engineer catalog reads through `SimRuntime`, so it holds no
 * iRacing session strings of its own.
 */
export function getSessionClass(): SessionClass | null {
  return classifySession(getSessionType());
}

/** The {@link TranslatorInstance.lastValues} name the kept session type lives under. */
const HELD_SESSION_TYPE = "holdSessionType";

/**
 * The session type, kept through a session-info read that fails (issue
 * #1773): `sessionType` itself when the read named one, else the last one a
 * live tick read this session, else `""`. A failed read answers `""` rather
 * than throwing (#1461), so the last good answer `steps.value` keeps under
 * `resolveSessionType` is overwritten by it; this one is not.
 *
 * Read by the final-lap marker alone: `diffFlags`, which sets it at a
 * crossing that would otherwise be lost, and {@link isPlayerFinalLapStarted}.
 * Every other race-gated step keeps the raw answer and stays closed on such a
 * tick, because the player's car and the classes it also needs are unreadable
 * with the type.
 */
function holdSessionType(values: ReadonlyMap<string, unknown>, sessionType: string): string {
  if (sessionType !== "") return sessionType;

  const held = values.get(HELD_SESSION_TYPE);

  return typeof held === "string" ? held : "";
}

/**
 * Whether the player has started their own last lap of the session — true
 * from that lap's start (which the session's chequered flag being out also
 * implies) until the session changes; null before the first tick, with no
 * translator, or while no live tick of this session has read its type and its
 * chequered flag is not out. A type read once is kept through a session-info
 * read that fails later ({@link holdSessionType}, issue #1773). The chequered
 * flag answers true on its own, whatever the session, so a count queued
 * before it is not heard after it while the session type is unknown.
 *
 * The rule `handleTick` hands `diffFuelLapsLeft` for its final-lap silence,
 * over the latest tick and the state that tick left (issue #1702): the
 * session branch from the kept session type through
 * `resolveFuelSessionBranch`, the final-lap answer from
 * `resolveFuelFinalLapStarted` (the sticky race marker in a race, the White
 * bit elsewhere), joined with the chequered flag by `isPlayerFinalLapReached`.
 * What the Race Engineer's fuel contracts read through `SimRuntime` when a
 * queued count reaches the radio, so a count emitted mid-lap is not heard on
 * the final lap.
 */
export function isPlayerFinalLapStarted(): boolean | null {
  const telemetry = instance?.latestTelemetry ?? null;

  if (!instance || !telemetry) return null;

  const branch = resolveFuelSessionBranch(holdSessionType(instance.lastValues, getSessionType()));

  if (branch === "unknown") return isPostRace(telemetry) ? true : null;

  return isPlayerFinalLapReached(
    telemetry,
    resolveFuelFinalLapStarted(branch === "race", instance.state.flags.playerFinalLapStarted, telemetry),
  );
}

/**
 * Whether the player's car is in the pit lane on the latest tick:
 * `playerInPitLane` (`diff/track-surface.ts`) over the telemetry the
 * translator last processed, the same tick {@link getLatestTelemetry} returns.
 * `null` with no translator, before its first tick, and after a disconnect.
 * An approach still unconfirmed on that tick (#1728) is not the pit lane.
 *
 * The one rule for the player's pit lane on both sides of the sim seam (epic
 * #1923, #1926): what the Race Engineer catalog reads through
 * `SimRuntime.isPlayerInPitLane` in place of its own read of raw `TrkLoc`
 * (`playerOnPitRoadOrOutOfCar`), the route #1702 took for
 * {@link isPlayerFinalLapStarted}.
 */
export function getPlayerInPitLane(): boolean | null {
  const telemetry = instance?.latestTelemetry ?? null;

  if (!telemetry) return null;

  return playerInPitLane(telemetry, instance?.state.pitApproach.episode != null);
}

/**
 * Whether the player's car is in its pit stall on the latest tick:
 * `isPlayerInPitStall` (`@iracedeck/iracing-sdk`, issue #1742) over the
 * telemetry the translator last processed, the same tick
 * {@link getLatestTelemetry} returns. `null` with no translator, before its
 * first tick, and after a disconnect.
 *
 * The one rule for the player's stall on both sides of the sim seam: what the
 * Race Engineer catalog reads through `SimRuntime.isPlayerInPitStall` in place
 * of its own raw `PlayerCarInPitStall` read, the route #1702 took for
 * {@link isPlayerFinalLapStarted} and #1926 for {@link getPlayerInPitLane}.
 */
export function getPlayerInPitStall(): boolean | null {
  const telemetry = instance?.latestTelemetry ?? null;

  if (!telemetry) return null;

  return isPlayerInPitStall(telemetry);
}

/**
 * Whether another car is in the pits, its pit lane or its stall, as of the
 * latest tick (issue #1995): where the pit-place tracker last saw it, so a car
 * blinking out of the world is still there, and one whose entry is not
 * confirmed (#1728) is still on the circuit. `null` for a car not seen yet,
 * with no translator, before its first tick, and after a disconnect.
 */
export function isCarInPitLane(carIdx: number): boolean | null {
  const place = instance?.latestTelemetry ? (instance.state.carPitPlace.places[carIdx] ?? null) : null;

  return place === null ? null : place !== "circuit";
}

/**
 * Returns the kind of the current session for profile switching (#1111): the
 * raw {@link getSessionType} classified by `classifySessionKind` (through
 * `resolveSessionKind`, which the session descriptor shares), a saved
 * replay (`WeekendInfo.SimMode === "replay"`, read through the SDK's
 * `isReplayOnlySession`) winning over the type. `null` when the translator has
 * no telemetry yet or the session type is not one the classifier knows.
 */
export function getSessionKind(): SessionKind | null {
  if (!instance || !instance.latestTelemetry) return null;

  const sessionInfo = instance.controller.getSessionInfo() as Record<string, unknown> | null;

  return resolveSessionKind(sessionInfo, instance.latestTelemetry);
}

/**
 * The current session described in the catalog's sim-neutral terms (issue
 * #1814): its kind (the same answer as {@link getSessionKind}), event type,
 * team flag, scheduled length, track, the player's car and class — built by
 * `resolveSessionDescriptor` (`session-descriptor.ts`, whose header holds the
 * rules). `null` when the translator has no telemetry yet (before the first
 * tick, after a disconnect) or session info names no track. The same frozen
 * object while the session info and the session number are unchanged
 * (`sessionDescriptorMemo`). What usage data reads through `iracing-runtime`'s
 * `UsageSim`; never published on the bus.
 */
export function getSessionDescriptor(): SessionDescriptor | null {
  const telemetry = instance?.latestTelemetry ?? null;

  if (!instance || !telemetry) return null;

  const sessionInfo = instance.controller.getSessionInfo() as Record<string, unknown> | null;
  const sessionNum = telemetry.SessionNum;
  const memo = instance.sessionDescriptorMemo;

  if (memo !== null && memo.sessionInfo === sessionInfo && memo.sessionNum === sessionNum) return memo.descriptor;

  const descriptor = resolveSessionDescriptor(sessionInfo, telemetry);

  instance.sessionDescriptorMemo = { sessionInfo, sessionNum, descriptor };

  return descriptor;
}

/**
 * Whether the player is driving their own car on track right now (issue
 * #1814): the latest tick's `IsOnTrack`, outside any replay. "In a replay" is
 * the controller's debounced replay state (#1324), the same read as the
 * translator's own on-track gate (`diffFirstOnTrack`), never the raw
 * `IsReplayPlaying`: it holds through the ~300 ms false blip after every
 * replay seek, and is true throughout a saved replay (`WeekendInfo.SimMode`
 * of `"replay"`) whatever the flag reads. `null` when the translator has no
 * telemetry (before the first tick, after a disconnect). What usage data
 * counts driven time by, and how it tells a session the player never drove
 * (spectating, the garage) from one they did.
 */
export function isPlayerOnTrack(): boolean | null {
  const telemetry = instance?.latestTelemetry ?? null;

  if (!instance || !telemetry) return null;

  return (telemetry.IsOnTrack ?? false) && !instance.controller.getReplayState().inReplay;
}

/**
 * Returns the current track's rotation direction ({@link TrackDirection}) read
 * from the SDK's session YAML (`WeekendInfo.TrackDirection`). Drives the
 * spotter's road (left/right) vs oval (inside/outside) terminology (issue #651).
 * Resolves to `Neutral` when the translator isn't initialized or session info is
 * unavailable. Read from the same session-YAML source as {@link getSessionType}
 * so consumers don't take a direct dependency on `@iracedeck/iracing-sdk`.
 */
export function getTrackDirection(): TrackDirection {
  const sessionInfo = (instance?.controller.getSessionInfo() ?? null) as Record<string, unknown> | null;

  return resolveTrackDirection(sessionInfo);
}

/**
 * Whether the player's session is on an oval, dirt ovals included (issue
 * #934): {@link isOvalTrack} over the live session info, the same test the
 * caution lines name their lanes by, so two wordings can never disagree about
 * one track. `null` when the translator isn't initialized or there is no
 * session info, which is not an answer of "road course".
 */
export function getPlayerOnOvalTrack(): boolean | null {
  const sessionInfo = (instance?.controller.getSessionInfo() ?? null) as Record<string, unknown> | null;

  return sessionInfo === null ? null : isOvalTrack(sessionInfo);
}

/**
 * The tire carcass temperatures from the last time the car came in from a run
 * (issue #254), per corner and tread zone, in °C and unrounded — callers
 * handle `DisplayUnits` and rounding. `null` when the translator isn't
 * initialized or no reading has been taken: before the first one, and after
 * connecting mid-session until the next, because nothing proves the values
 * iRacing is holding were one.
 *
 * NOT a live temperature. iRacing refreshes these values only as the car comes
 * in — at a pit stop, at a tow or reset to the pits, and when the driver
 * leaves the car — so the reading describes the run that ended there: after a
 * tire change, the set that came off. Each is read once, on the tick that
 * finds the values refreshed, and only after a run on the circuit. A garage
 * "Drive" placement leaves it as it was (`diffTireTemps`).
 *
 * Like the fuel history it survives replay/garage visits and session changes,
 * so a practice stop's temperatures stay readable while the driver tunes the
 * setup in the garage. A disconnect clears it, and so does a saved replay,
 * which never takes one.
 */
export function getLastStopTireTemps(): LastStopTireTemps | null {
  return instance?.state.lastStopTireTemps ?? null;
}

/**
 * @internal Exported for this package's tests only, and off the package
 * barrel (#1743): production reads the learner on the instance (the pit-exit
 * detector, through `handleLiveSteps`), and a consumer outside the translator
 * adds a `SimRuntime` member, as #1112's spec says, rather than a translator
 * getter.
 *
 * The learned pit-lane landmarks of the track in session (issue #1112), by
 * landmark: each one's current values once enough samples agree, the values
 * from before a track rebuild while the new geometry is relearned (`source:
 * "previous"`), else `null` (`resolvePublishedLandmark` in
 * `@iracedeck/track-data`). The whole answer is `null` before the translator
 * is initialised and until a live tick has loaded the track — after a
 * session change or a disconnect too, until the next live tick.
 *
 * A landmark accepted mid-session is in the answer from the tick that
 * accepted it. A consumer that finds `null` — for the whole answer or for the
 * landmark it needs — says nothing and logs at debug (spec decision 5): it
 * never estimates a position from the track length or a default pit-lane
 * fraction, a wrong number spoken with confidence.
 */
export function getPitLaneLandmarks(): Record<PitLaneLandmarkName, PitLaneResolvedLandmark | null> | null {
  return instance ? resolvePitLaneLandmarks(instance.pitLaneLearner) : null;
}

/**
 * `resolveTrafficClassInfo` once per session-info object (issue #1113). See
 * `trafficClassMemo`.
 */
function resolveTrafficClassInfoMemoised(
  self: TranslatorInstance,
  sessionInfo: Record<string, unknown> | null,
): TrafficClassInfo | null {
  const memo = self.trafficClassMemo;

  if (memo !== null && memo.sessionInfo === sessionInfo) return memo.classes;

  const classes = resolveTrafficClassInfo(sessionInfo);

  self.trafficClassMemo = { sessionInfo, classes };

  return classes;
}

/**
 * `resolvePitLaneTrackIdentity` once per session-info object (issue #1112):
 * the same identity object while the SDK hands back the same session info,
 * so the learner keeps it by reference. See `pitLaneTrackMemo`.
 */
function resolvePitLaneTrackMemoised(
  self: TranslatorInstance,
  sessionInfo: Record<string, unknown> | null,
): PitLaneTrackIdentity | null {
  const memo = self.pitLaneTrackMemo;

  if (memo !== null && memo.sessionInfo === sessionInfo) return memo.track;

  const track = resolvePitLaneTrackIdentity(sessionInfo);

  self.pitLaneTrackMemo = { sessionInfo, track };

  return track;
}

/** `resolveFuelHistoryIdentity` once per session-info object and track (issue #1081). See `fuelHistoryMemo`. */
function resolveFuelHistoryMemoised(
  self: TranslatorInstance,
  sessionInfo: Record<string, unknown> | null,
  track: PitLaneTrackIdentity | null,
): FuelHistoryIdentity | null {
  const memo = self.fuelHistoryMemo;

  if (memo !== null && memo.sessionInfo === sessionInfo && memo.track === track) return memo.identity;

  const identity = resolveFuelHistoryIdentity(sessionInfo, track);

  self.fuelHistoryMemo = { sessionInfo, track, identity };

  return identity;
}

/**
 * Whether the current race is a standing start (`WeekendInfo.WeekendOptions.
 * StandingStart === 1`), read from the SDK's session YAML. Resolves to `false`
 * when the translator isn't initialized or session info is unavailable. Lets the
 * audio layer suppress the rolling-only "one pace lap to go" / "green's coming"
 * formation callouts during a standing-start grid (issue #480), where there is
 * no pace lap. Read from the same session-YAML source as {@link getSessionType}.
 */
export function getStandingStart(): boolean {
  const sessionInfo = (instance?.controller.getSessionInfo() ?? null) as Record<string, unknown> | null;

  return resolveStandingStart(sessionInfo);
}

/**
 * Distance (meters) to the nearest car on track, or `null` when unavailable.
 * Computed from `CarIdxLapDistPct` × `WeekendInfo.TrackLength`. Drives the
 * spotter's "clear" confirmation buffer (issue #651) — it holds the "clear" call
 * until this gap has grown, so a car flickering at the lateral detection
 * boundary doesn't stutter "clear".
 */
export function getNearestCarGapMeters(): number | null {
  if (!instance || !instance.latestTelemetry) return null;

  const telemetry = instance.latestTelemetry;
  const sessionInfo = instance.controller.getSessionInfo() as Record<string, unknown> | null;
  const playerCarIdx = resolvePlayerCarIdx(sessionInfo);

  if (playerCarIdx < 0) return null;

  // Reuse the cached track-length parser (#574) — it memoizes per (TrackID,
  // SessionNum) on the `trackLength` slice, so the per-poll clear-buffer path
  // doesn't re-parse the YAML string each tick.
  const trackLengthMeters = resolveTrackLengthMeters(instance.state.trackLength, sessionInfo, telemetry);

  if (trackLengthMeters === null) return null;

  return nearestCarGapMeters(telemetry, playerCarIdx, trackLengthMeters);
}

/**
 * Returns the loaded car setup's name (`DriverInfo.DriverSetupName`) or
 * `undefined` when session info is unavailable or the field is missing. Used by
 * the setup-mismatch warning (issue #625) to heuristically flag a setup whose
 * name looks wrong for the session type. Read from the SDK's session YAML so
 * consumers don't take a direct dependency on `@iracedeck/iracing-sdk`.
 */
export function getDriverSetupName(): string | undefined {
  if (!instance || !instance.latestTelemetry) return undefined;

  const sessionInfo = instance.controller.getSessionInfo() as Record<string, unknown> | null;

  return resolveDriverSetupName(sessionInfo);
}

export function isSimEventsIracingInitialized(): boolean {
  return instance !== null;
}

/**
 * Whether per-toggle pit-action confirmation scenarios are currently
 * allowed to fire (issue #476). Returns `false` while the cooldown set
 * by `pitLane.exited` (4500 ms) or by entering the pre-start grid window
 * (5000 ms) is still in effect — pit-actions stay silent during those
 * windows so iRacing's phantom flag-cascade emissions and the pending
 * readbacks don't double up. Plugin entry-points pass this as the
 * `getPitActionsAllowed` closure to `registerPitCrew`.
 */
export function isPitActionsAllowed(): boolean {
  if (!instance) return true;

  return Date.now() >= instance.state.pitActionCooldownUntil;
}

/**
 * Whether the player's car needs a repair, as the damage diff has SETTLED it
 * (issue #1288): the debounced state behind `damage.repairNeeded.raised`, not
 * the raw `EngineWarnings` repair bits of the latest tick. `null` when the
 * translator isn't initialized or the damage diff has not seeded yet — a new
 * connection, session or replay exit that has seen no live tick since.
 *
 * The bits flicker on collision-frame rebounds and during pit-stall service,
 * which is why the edge is debounced by `DAMAGE_DEBOUNCE_MS`; a consumer
 * that re-reads one raw tick instead can take a flicker for a repair. The
 * damage call's speak-time gate reads this, so a line waiting for the radio
 * is dropped only once the repair has settled as done. Answers `true` from
 * the settle of a rising edge until the falling edge settles, including the
 * stretch where the translator still holds the emit behind an incident burst.
 */
export function isDamageRepairNeeded(): boolean | null {
  if (!instance || !instance.state.damageInitialized) return null;

  return instance.state.damageBaseline;
}

/**
 * Whether the race-end latch has fired in the current race session (issue #569).
 * Set inside `diffLaps` the first time `lap.completed` lands with the checkered
 * flag raised in a race session — the diff publishes `race.finished` first into
 * the pending queue and updates the latch synchronously, so by the time the
 * race-status scenario's `where:` runs against the same `lap.completed`, this
 * returns `true` and the periodic status callout is suppressed for the final
 * lap. Clears on session change / disconnect, so a later race session re-arms.
 * Returns `false` when the translator hasn't been initialized yet.
 */
export function isRaceFinished(): boolean {
  if (!instance) return false;

  return instance.state.raceFinishedFired;
}

/**
 * Whether the session is over for the player (issue #2114): in a race from
 * their own crossing under the chequered flag on, not from the leader's
 * finish, and in any other session once it is chequered. The answer the
 * incident ahead step settled on the latest live tick, so its spoken call
 * ends where its detection does. Known on the crossing tick, up to seconds
 * before {@link isRaceFinished}, and `true` after a connect under the
 * chequered flag, which can't tell. `false` with no translator.
 */
export function isPlayerSessionOver(): boolean {
  return instance?.state.incidentAhead.finish.over ?? false;
}

/**
 * Whether `finish` (`state.raceFinish`) records the player's chequered flag
 * in the session `sessionNum` names (the tick's `SessionNum`): a finish
 * recorded in another session never answers for this one. Shared by
 * {@link getRaceFinishResult} and the gap horizon (#1380).
 */
function isFinishRecordedFor(
  finish: TranslatorState["raceFinish"],
  sessionNum: number | undefined,
): finish is NonNullable<TranslatorState["raceFinish"]> {
  return finish !== null && finish.sessionNum === (sessionNum ?? null);
}

/**
 * Whether the player has taken the chequered flag, from the crossing itself
 * on: the finish is recorded only when its lap is emitted, up to seconds
 * later. `diffFlags` and `diffLaps` must have run this tick.
 */
function hasPlayerFinished(state: TranslatorState, telemetry: TelemetryData): boolean {
  return (
    isFinishRecordedFor(state.raceFinish, telemetry.SessionNum) ||
    tookChequeredAt(
      state,
      typeof telemetry.LapCompleted === "number" ? telemetry.LapCompleted : -1,
      state.flags.checkeredTakenLap,
    )
  );
}

/**
 * The player's official finishing position in the current race (issue #1278),
 * or `null` before they have taken the checkered flag — so once a driver's
 * race is over a display can show their result instead of a running order
 * that keeps moving through the cool-down lap. `sessionNum` is the caller's
 * current `SessionNum`: a finish recorded in another session is never
 * returned.
 *
 * The finish is the translator's record of the crossing at which the player
 * took the flag; the numbers are read live from their `ResultsPositions` row,
 * the official standings, which a finished car's result cannot fall back in
 * but a steward's decision can still correct. A field is `0` while that row
 * is unreadable or has not yet caught up to the finishing lap — a caller
 * falls back to the official telemetry counters then, never to the running
 * order.
 */
export function getRaceFinishResult(sessionNum: number | undefined): RaceFinishResult | null {
  if (!instance) return null;

  return raceFinishResult(
    instance.state.raceFinish,
    sessionNum,
    instance.controller.getSessionInfo() as Record<string, unknown> | null,
  );
}

/** {@link getRaceFinishResult}'s answer from a finish and a session info of the caller's. */
export function raceFinishResult(
  finish: TranslatorState["raceFinish"],
  sessionNum: number | undefined,
  sessionInfo: Record<string, unknown> | null,
): RaceFinishResult | null {
  if (!isFinishRecordedFor(finish, sessionNum)) return null;

  const row = resolvePlayerResultsSnapshot(sessionInfo, resolvePlayerCarIdx(sessionInfo), sessionNum ?? 0);
  const synced = row !== null && row.lapsComplete >= finish.lap;

  return {
    position: synced && row.position > 0 ? row.position : 0,
    classPosition: synced && row.classPosition >= 0 ? row.classPosition + 1 : 0,
  };
}

/**
 * Build a pit-readback snapshot from the latest telemetry tick (issue
 * #481). Returns `null` if no telemetry has arrived yet — callers (the
 * audio scenarios, via the resolver passed into `registerPitCrew`)
 * treat null as "no queued services known", which collapses to the
 * empty-fallback recap rather than speaking a stale or fabricated plan.
 *
 * Read at fire time so a deferred readback (busy-bus low-priority hold
 * or higher-priority preempt that stashed the readback for replay)
 * speaks the user's *current* queue, not the queue from the moment the
 * `pitService.readbackRequested` event was emitted.
 */
export function getReadbackSnapshot(): PitReadbackSnapshot | null {
  if (!instance || !instance.latestTelemetry) return null;

  return buildReadbackSnapshot(instance.latestTelemetry);
}

/**
 * A Celsius reading in the driver's display unit, rounded to an integer, or
 * `null` while iRacing has not reported it (#1284) — never a false zero.
 * Shared by both start-brief snapshots so the two can never disagree.
 */
function toDisplayTemp(celsius: number | undefined, metric: boolean): number | null {
  const known = numberOrNull(celsius);

  return known === null ? null : Math.round(metric ? known : known * 1.8 + 32);
}

/**
 * Build the session-start conditions snapshot from the latest telemetry tick +
 * session info (issues #542, #668). Returns `null` only when telemetry or
 * session info is unavailable. Track wetness and the two temperatures are
 * reported per field (#1284): each is `null` while iRacing has not reported it
 * yet (wetness `Unknown`, a non-finite temperature), so the scenario can speak
 * what is known instead of skipping the whole callout.
 *
 * Units are resolved here ({@link readDisplayState}) so the engineer
 * matches the sim: pit speed and temperatures are converted into the user's
 * display unit and rounded to integers. Pit speed is rounded exactly (never
 * stepped) — the scenario decides whether it can speak the value.
 *
 * Read at fire time (same deferred-snapshot rationale as
 * {@link getReadbackSnapshot}).
 */
export function getSessionStartConditions(): SessionStartConditions | null {
  if (!instance || !instance.latestTelemetry) return null;

  const telemetry = instance.latestTelemetry;
  const sessionInfo = instance.controller.getSessionInfo() as Record<string, unknown> | null;

  if (!sessionInfo) return null;

  // The neutral state's own reading, so a key and a brief can't disagree (#2142).
  const metric = readDisplayState(telemetry).unitSystem === "metric";
  const pitSpeedLimitMps = resolvePitSpeedLimit(instance, sessionInfo, telemetry);
  const wetness = resolveReportedTrackWetness(telemetry.TrackWetness);

  return {
    sessionType: classifySessionType(resolveSessionType(sessionInfo, telemetry)),
    pitSpeedLimit: Math.round(pitSpeedLimitMps * (metric ? 3.6 : 2.236936)),
    speedUnit: metric ? "kmh" : "mph",
    trackTemp: toDisplayTemp(telemetry.TrackTempCrew, metric),
    airTemp: toDisplayTemp(telemetry.AirTemp, metric),
    tempUnit: metric ? "celsius" : "fahrenheit",
    wetness,
  };
}

/**
 * Build the race-start conditions snapshot from the latest telemetry tick +
 * session info (issue #568). Returns `null` only when telemetry or session
 * info is unavailable. Track wetness and the two temperatures are reported per
 * field (#1284): each is `null` while iRacing has not reported it yet (wetness
 * `Unknown`, a non-finite temperature), so the scenario can speak what is known
 * instead of skipping the whole callout.
 *
 * Differs from {@link getSessionStartConditions} in three ways:
 *   - Pit speed limit is **not** read. Race start doesn't speak the limit.
 *   - `sessionType` is not returned — the scenario's `where:` already gates on
 *     `isRaceSession(getSessionClass())` (the catalog's) so the conditions
 *     contract for this readout is fixed.
 *   - Adds `playerCarPosition` — the **starting grid position**. Sourced from
 *     `sessionInfo.QualifyResultsInfo.Results` (the qualifying results, which
 *     are populated even in race-only events: iRacing seeds them from iRating
 *     in that case). Reported `undefined` if the qualify-results lookup
 *     misses; the scenario then skips the position clause and speaks the
 *     greeting + conditions only. We deliberately do NOT use
 *     `telemetry.PlayerCarPosition` here because that field reads `0` in the
 *     garage / pre-grid window — it's a live-standings reading, not a grid
 *     position.
 *
 * Read at fire time (same deferred-snapshot rationale as
 * {@link getReadbackSnapshot}).
 */
export function getRaceStartConditions(): RaceStartConditions | null {
  if (!instance || !instance.latestTelemetry) return null;

  const telemetry = instance.latestTelemetry;
  const sessionInfo = instance.controller.getSessionInfo() as Record<string, unknown> | null;

  if (!sessionInfo) return null;

  // The neutral state's own reading, so a key and a brief can't disagree (#2142).
  const metric = readDisplayState(telemetry).unitSystem === "metric";
  const wetness = resolveReportedTrackWetness(telemetry.TrackWetness);
  const playerCarPosition = resolveStartingGridPosition(sessionInfo);

  return {
    trackTemp: toDisplayTemp(telemetry.TrackTempCrew, metric),
    airTemp: toDisplayTemp(telemetry.AirTemp, metric),
    tempUnit: metric ? "celsius" : "fahrenheit",
    wetness,
    playerCarPosition,
  };
}

/**
 * Look up the player's **starting grid position** from session info (issue
 * #568, made class-aware in #599). Reads
 * `sessionInfo.QualifyResultsInfo.Results[player].Position`, matched by
 * `CarIdx` against `DriverInfo.DriverCarIdx`. iRacing populates this even for
 * race-only events (seeded from iRating in that case), so it's the right field
 * for the race-start brief — unlike `PlayerCarPosition` / `CarIdxPosition`,
 * which both read `0` in the garage / pre-grid window because they're
 * live-standings fields.
 *
 * Returns the **effective** grid slot: the player's **class** grid slot in a
 * multi-class race, the overall qualifying slot otherwise. In multi-class a
 * driver cares about their position within their own class, not their overall
 * rank among faster/slower classes — consistent with the class-aware overtake
 * detection (#588) and the "we're currently P[n]" readout. The race-start
 * callout reads it. The overtake baseline seed does not since issue #1758: it
 * reads the player's slot among the cars that take the start, from the
 * start-grid step (`startingSlot`), so a no-show listed ahead is not counted.
 * See {@link resolveStartingClassPosition} for how the class slot is computed.
 *
 * The raw `Position` value is **0-indexed** (pole sitter reads `0`), matching
 * the `ResultsPositions.ClassPosition` convention elsewhere in iRacing's
 * session YAML. We convert to 1-indexed here so the value is directly usable
 * by the audio scenarios (which speak "P 1" / "P 2" / …) and the
 * {@link RaceStartConditions} contract is 1-indexed.
 *
 * Returns `undefined` when any step misses (no session info, no driver info,
 * no qualify results, no entry for the player) or when `Position` is negative
 * (iRacing's "no result" sentinel) — the scenario then skips the position
 * clause.
 *
 * @internal Exported for testing.
 */
function resolveStartingGridPosition(sessionInfo: Record<string, unknown>): number | undefined {
  const slots = resolveStartingGridSlots(sessionInfo);

  if (!slots) return undefined;

  // Single-class (or undeterminable): the overall qualifying slot IS the grid
  // slot. Multi-class (issue #599): report the CLASS grid slot.
  return resolveIsMultiClass(sessionInfo) !== true ? slots.overall : slots.class;
}

/**
 * Compute BOTH the overall and class starting-grid slots (1-indexed) from the
 * qualifying results, in one lookup. {@link resolveStartingGridPosition} picks
 * the effective one for the race-start callout; the neutral state's standing
 * (`race-state.ts`) needs both. The class slot falls back to the
 * overall slot when the player's class can't be resolved (issue #599).
 *
 * Returns `undefined` when any step misses (no driver info, no qualify results,
 * no entry for the player, or a negative `Position` sentinel).
 *
 * The grid itself is read through `extractQualifyResults` (`grid-utils.ts`), the
 * one place that knows where `QualifyResultsInfo` lives — this resolver only adds
 * the player-slot arithmetic the whole-field {@link calculateCanonicalRacePositions}
 * has no use for.
 *
 * @internal Exported for testing.
 */
export function resolveStartingGridSlots(
  sessionInfo: Record<string, unknown>,
): { overall: number; class: number } | undefined {
  const driverInfo = sessionInfo.DriverInfo as Record<string, unknown> | undefined;
  const playerCarIdx = driverInfo?.DriverCarIdx;

  if (typeof playerCarIdx !== "number" || playerCarIdx < 0) return undefined;

  const results = extractQualifyResults(sessionInfo);

  if (!results) return undefined;

  // Entries can be `null` (an empty YAML list item — the hole `QualifyResultEntry`
  // models and `calculateGridPositions` skips); a bare `r.CarIdx` would throw
  // here, and nothing above `handleTick` catches it.
  const entry = results.find((r) => r?.CarIdx === playerCarIdx);

  if (!entry) return undefined;

  const position = entry.Position;

  if (typeof position !== "number" || position < 0) return undefined;

  const overall = position + 1; // 1-indexed
  const klass = resolveStartingClassPosition(sessionInfo, results, playerCarIdx, position) ?? overall;

  return { overall, class: klass };
}

/**
 * Compute the player's **class** starting grid slot from the qualifying results
 * (issue #599). The session YAML has no direct class-grid field, so count the
 * same-class entries that qualified ahead of the player (a lower overall
 * `Position`) and add one. Build a `CarIdx → CarClassID` map from
 * `DriverInfo.Drivers` to classify each qualifying entry (whose own records
 * carry only `CarIdx` + overall `Position`).
 *
 * `playerPosition` is the player's raw (0-indexed) overall qualifying position,
 * already validated by the caller; the returned value is 1-indexed. Returns
 * `undefined` when the player's own class can't be resolved (no
 * `DriverInfo.Drivers` entry for the player) so the caller falls back to the
 * overall slot.
 *
 * @internal
 */
function resolveStartingClassPosition(
  sessionInfo: Record<string, unknown>,
  results: QualifyResultEntry[],
  playerCarIdx: number,
  playerPosition: number,
): number | undefined {
  const driverInfo = sessionInfo.DriverInfo as Record<string, unknown> | undefined;
  const drivers = driverInfo?.Drivers as Array<Record<string, unknown>> | undefined;

  if (!Array.isArray(drivers)) return undefined;

  const classByCarIdx = new Map<number, number>();

  for (const driver of drivers) {
    if (typeof driver.CarIdx === "number" && typeof driver.CarClassID === "number") {
      classByCarIdx.set(driver.CarIdx, driver.CarClassID);
    }
  }

  const playerClassId = classByCarIdx.get(playerCarIdx);

  if (playerClassId === undefined) return undefined;

  let ahead = 0;

  for (const r of results) {
    // `r` can be null (empty YAML list item) — guard before reading a field.
    if (typeof r?.CarIdx !== "number" || typeof r.Position !== "number") continue;

    // Skip the player and anyone behind (positions are unique, so `>=` excludes
    // the player's own entry); negative is iRacing's no-result sentinel.
    if (r.Position < 0 || r.Position >= playerPosition) continue;

    if (classByCarIdx.get(r.CarIdx) === playerClassId) ahead++;
  }

  return ahead + 1;
}

/**
 * Build the qualifying lap-invalidation snapshot from the latest telemetry
 * tick (issue #567). Returns `null` when telemetry isn't available — the
 * scenario's `where:` short-circuits and the callout stays silent.
 *
 * Adjustments applied here (vs raw telemetry):
 *   - `lapsRemaining` = `SessionLapsRemainEx - 1` (clamped to 0). iRacing
 *     counts the lap the driver is currently on as "remaining"; the
 *     snapshot's contract is "attempts remaining AFTER the current
 *     invalidated lap", so we subtract one before handing it off.
 *   - `lapLimited` = `0 < SessionLapsTotal < IRSDK_UNLIMITED_LAPS` —
 *     distinguishes a lap-limited qualifying from a time-limited one
 *     (sentinel 32767).
 *   - `lapStartedFromPits` = the translator-state flag maintained by the
 *     pit-lane diff (set true on `pitLane.exited`) and the lifecycle diff
 *     (cleared on `lap.started`). Covers both the session out-lap and any
 *     mid-session post-pit-exit lap.
 *   - `lapCounted` (issue #776) = whether the current lap is still a counted
 *     attempt. In a lap-limited qualifying the driver commonly keeps
 *     circulating after the counted laps are done; there `SessionLapsRemainEx`
 *     reads 0 — a value the `lapsRemaining` clamp collapses into the same `0`
 *     the final counted lap (raw 1) reports. This flag preserves the
 *     distinction: `false` only when the session is lap-limited AND the raw
 *     reading says not even the current lap remains. Time-limited sessions
 *     and a missing reading report `true` (don't punish missing data).
 *
 * Read at fire time (same deferred-snapshot rationale as
 * {@link getReadbackSnapshot}) so a callout that gets queued behind another
 * scenario still speaks the live snapshot when it eventually fires.
 */
export function getQualifyingInvalidationSnapshot(): QualifyingInvalidationSnapshot | null {
  if (!instance || !instance.latestTelemetry) return null;

  const telemetry = instance.latestTelemetry;
  const sessionInfo = instance.controller.getSessionInfo() as Record<string, unknown> | null;
  const lapsTotal = telemetry.SessionLapsTotal ?? 0;
  const lapLimited = lapsTotal > 0 && lapsTotal < IRSDK_UNLIMITED_LAPS;
  // Through the session-limit resolver (#1220), so a time-limited
  // qualifying's 32767 sentinel never reads as 32766 attempts left.
  const rawLapsRemaining = resolveLapsRemaining(telemetry) ?? undefined;

  return {
    sessionType: classifyLapSessionType(resolveSessionType(sessionInfo, telemetry)),
    sessionNum: typeof telemetry.SessionNum === "number" ? telemetry.SessionNum : undefined,
    lapsRemaining: rawLapsRemaining !== undefined ? Math.max(0, rawLapsRemaining - 1) : undefined,
    lapLimited,
    lapCompleted: typeof telemetry.LapCompleted === "number" ? telemetry.LapCompleted : 0,
    lapStartedFromPits: instance.state.lapStartedFromPits,
    lapCounted: !lapLimited || rawLapsRemaining === undefined || rawLapsRemaining > 0,
  };
}

/**
 * Player's CURRENT race position read from live telemetry (issue #574). Unlike
 * the standings-first {@link PlayerResultsSnapshot} used by `lap.completed`,
 * this is read from the latest tick's canonical order — the live
 * `CarIdxLapDistPct` order via `calculateFrozenRacePositions`, memoised per tick
 * and frozen (#711) — so it reflects the latest frame, not a value frozen at
 * the last S/F crossing. A finished car that has left the world is kept at its
 * finishing rank (issue #603) so the spoken overall position doesn't climb as
 * leaders peel into the garage. Used by
 * the "We're currently P[n]" voice readouts (overtake, race position-change,
 * race-status) so the spoken position is accurate to speak-time even when the
 * scenario plays seconds after the triggering event.
 *
 * Returns `null` when telemetry / session info / player car index isn't
 * resolvable, or the computed overall position is 0 (inactive) — callers treat
 * null as "can't read position right now" and stay silent.
 */
export type LivePosition = {
  /** Live overall race position (1-based) from the calculated order. */
  position: number;
  /**
   * Live class position (1-based) derived from the same frozen overall order as
   * {@link position} — the count of same-class cars (`CarIdxClass`) ranked ahead,
   * +1 (see `classPositionFromOrder`). For the player it falls back to the
   * iRacing-authoritative `PlayerCarClassPosition` when the car's class is
   * unknown (no `CarIdxClass` entry) — `classPositionOrOfficial`, the one
   * derive-else-official policy (#711). `0` when unavailable. Updates
   * continuously, not only at S/F.
   */
  classPosition: number;
  /** Whether the session has more than one car class on track. */
  isMultiClass: boolean;
};

export function getLivePosition(): LivePosition | null {
  if (!instance || !instance.latestTelemetry) return null;

  const telemetry = instance.latestTelemetry;
  const sessionInfo = instance.controller.getSessionInfo() as Record<string, unknown> | null;

  // The tick's memoised order (#711), as for getLiveCarPosition.
  return playerPositionInOrder(readCanonicalOrder(instance, telemetry, sessionInfo), telemetry, sessionInfo);
}

/** The player's place in `order`, which {@link getLivePosition} and the neutral state's `race` group answer with. */
export function playerPositionInOrder(
  order: readonly number[],
  telemetry: TelemetryData,
  sessionInfo: Record<string, unknown> | null,
): LivePosition | null {
  const playerCarIdx = resolvePlayerCarIdx(sessionInfo);

  if (playerCarIdx < 0) return null;

  // One shared read path (issue #622): the frozen-order rank comes from
  // carPositionInOrder, as for getLiveCarPosition, so the player readout and
  // the per-car reads can never silently diverge.
  const base = carPositionInOrder(order, telemetry, sessionInfo, playerCarIdx);

  if (!base) return null;

  // Player-only extra: the class position falls back to iRacing's official
  // `PlayerCarClassPosition` when the car's class is unknown — the shared
  // derive-else-official policy (#711).
  const classPosition = classPositionOrOfficial(
    order,
    telemetry.CarIdxClass,
    playerCarIdx,
    telemetry.PlayerCarClassPosition,
  );

  return { ...base, classPosition };
}

/**
 * What the neutral state's `race` and `session` groups are worked out from, as
 * of the latest tick (#2142). References only: every value here is replaced,
 * never changed, so a reading of it stays right after the sim has moved on.
 */
export type RaceReadings = {
  readonly telemetry: TelemetryData;
  readonly sessionInfo: Record<string, unknown> | null;
  /** The canonical live order. */
  readonly order: readonly number[];
  readonly raceFinish: TranslatorState["raceFinish"];
  /** The race gaps, or the gaps on the road outside a race; the two are never there together. */
  readonly gaps: LiveGaps | null;
  readonly isInReplay: boolean;
};

export function takeRaceReadings(): RaceReadings | null {
  if (!instance || !instance.latestTelemetry) return null;

  const telemetry = instance.latestTelemetry;
  const sessionInfo = instance.controller.getSessionInfo() as Record<string, unknown> | null;

  return {
    telemetry,
    sessionInfo,
    order: readCanonicalOrder(instance, telemetry, sessionInfo),
    raceFinish: instance.state.raceFinish,
    gaps: getLiveGaps() ?? getTrackGaps(),
    isInReplay: isInReplay(),
  };
}

/** Whether a replay is on screen, the controller's debounced answer. */
export function isInReplay(): boolean {
  return instance?.controller.getReplayState().inReplay ?? false;
}

/**
 * The laps of the fuel history as they are now, oldest first; the history
 * itself changes in place. It survives replay and garage visits, and a session
 * change until the driver is back in the car. A disconnect and a restarted
 * session clear it, and the laps stored for the car and track come back on the
 * first live tick after.
 */
export function takeFuelLaps(): readonly FuelLap[] {
  return instance ? [...instance.fuelLaps.history] : [];
}

/**
 * Live position of an ARBITRARY car from the same canonical frozen order as
 * {@link getLivePosition} (issue #622 — the opponent-pit "P{n}" number
 * resolves at speak time): the latest tick's memoised order (#711). Returns
 * `null` when telemetry isn't resolvable, `carIdx` is invalid, or the car has
 * no rank in the order. `classPosition` is `0` when underivable (no
 * `CarIdxClass`) — there is no official per-car fallback here; consumers fall
 * back to their emit-time payload instead.
 */
export function getLiveCarPosition(carIdx: number): LivePosition | null {
  if (!instance || !instance.latestTelemetry) return null;

  if (!Number.isInteger(carIdx) || carIdx < 0) return null;

  const telemetry = instance.latestTelemetry;
  const sessionInfo = instance.controller.getSessionInfo() as Record<string, unknown> | null;

  return carPositionInOrder(readCanonicalOrder(instance, telemetry, sessionInfo), telemetry, sessionInfo, carIdx);
}

/**
 * One car's number exactly as the session spells it ("09" stays "09"), for a
 * callout that names the car its event is about (issue #1172). Read through
 * the SDK's own session-info reader, which knows the quoted, unquoted (#869)
 * and blank shapes. `null` when the translator is not running, the session
 * holds no such car or no number for it, and for the pace car, which no
 * callout names by number.
 */
export function getCarNumber(carIdx: number): string | null {
  if (!instance) return null;

  const sessionInfo = instance.controller.getSessionInfo() as Record<string, unknown> | null;

  if (resolvePaceCars(sessionInfo).has(carIdx)) return null;

  return getCarNumberFromSessionInfo(sessionInfo, carIdx);
}

/**
 * The first name of whoever drives a car now, for a callout that names the
 * driver its event is about (issue #2230). `null` as for {@link getCarNumber},
 * the pace car included.
 */
export function getDriverFirstName(carIdx: number): string | null {
  if (!instance) return null;

  const sessionInfo = instance.controller.getSessionInfo() as Record<string, unknown> | null;

  return resolvePaceCars(sessionInfo).has(carIdx) ? null : getDriverFirstNameFromSessionInfo(sessionInfo, carIdx);
}

/**
 * One car's slot in the canonical `order`, the shared body of
 * {@link getLivePosition} and {@link getLiveCarPosition}: `null` when the car
 * has no rank, the class position derived from the order with no official
 * fallback (`0` when underivable).
 */
function carPositionInOrder(
  order: readonly number[],
  telemetry: TelemetryData,
  sessionInfo: Record<string, unknown> | null,
  carIdx: number,
): LivePosition | null {
  const position = order[carIdx] ?? 0;

  if (position <= 0) return null;

  const classPosition = classPositionFromOrder(order, telemetry.CarIdxClass, carIdx);

  return {
    position,
    classPosition: classPosition > 0 ? classPosition : 0,
    isMultiClass: resolveIsMultiClass(sessionInfo) === true,
  };
}

/**
 * The LIVE per-car race order — 1-based overall positions indexed by carIdx
 * (`0` for cars not in the order). This is the same canonical calculation that
 * backs {@link getLivePosition} (towed / finished / left-world cars keep their
 * rank instead of churning the order — issues #574, #603; before the green flag
 * of a race the whole field holds its qualifying grid slot — issue #974), but
 * exposed for the WHOLE field so callers that need an arbitrary car's live
 * position can index it directly — e.g. the Telemetry Display / Chat / Race
 * Admin template prefixes (`self`, `track_ahead/behind`, `race_ahead/behind`,
 * `focused`), which would otherwise see only iRacing's start/finish-line-frozen
 * `CarIdxPosition`.
 *
 * Returns `null` when telemetry isn't resolvable yet. The array is meaningful
 * for race sessions; callers gate non-race sessions themselves (where the
 * lap-progress order isn't the standings).
 *
 * It is the latest tick's order, memoised (#711): between ticks every reader
 * gets the very array the tick's order consumers received, frozen, so a
 * reader's write throws rather than corrupting `diffOvertakes`' next-tick
 * baseline. A frame the tick resolved no order for (a replay frame, a tick
 * whose order step threw) is computed on its first read and shared by the
 * reads after it.
 *
 * Note: during replay, `handleTick` returns at the replay guard before
 * `updatePositionTracking` runs, so the frozen-anchor state isn't maintained and
 * there is no tow/finish freezing: a scrubbing/rewinding replay timeline breaks
 * the forward-motion assumption the freezing relies on, so there's no correct
 * frozen order to reconstruct. Instead the guard's own step,
 * `stepReplayProgress` (issue #1682), reads every car's lap progress through
 * the one line-progress reading, in both directions, and this ranks a replay
 * frame by those readings, so a car whose lap counter and lap fraction disagree
 * for a tick at the start/finish line does not blink a lap ahead or behind. On a
 * pre-green frame of a race it is the qualifying grid, which needs no state at
 * all; on a replay frame the step did not complete, the plain lap-progress
 * order. A live tick's order is ranked on the live line-progress step's
 * readings (issue #1742) when they were read from this telemetry, and on the
 * plain sum when the step threw.
 */
export function getLiveRacePositions(): readonly number[] | null {
  if (!instance || !instance.latestTelemetry) return null;

  return readCanonicalOrder(
    instance,
    instance.latestTelemetry,
    instance.controller.getSessionInfo() as Record<string, unknown> | null,
  );
}

/**
 * The canonical order for the latest telemetry and session info, through
 * {@link TranslatorInstance.canonicalOrderMemo} (#711): the memo on a match of
 * the telemetry, session-info and state objects, else a fresh
 * {@link resolveCanonicalOrder}, stored with its source. The memo's one
 * reader, behind every public order accessor, which each check for telemetry
 * first; it returns the positions alone, since no reader between ticks asks
 * for the source.
 */
function readCanonicalOrder(
  self: TranslatorInstance,
  telemetry: TelemetryData,
  sessionInfo: Record<string, unknown> | null,
): readonly number[] {
  const memo = self.canonicalOrderMemo;

  if (memo && memo.telemetry === telemetry && memo.sessionInfo === sessionInfo && memo.state === self.state) {
    return memo.positions;
  }

  const { positions, source } = resolveCanonicalOrder(self, telemetry, sessionInfo);

  self.canonicalOrderMemo = { telemetry, sessionInfo, state: self.state, positions, source };

  return positions;
}

/** The canonical order {@link resolveCanonicalOrder} returns: the frozen positions and the source they came from. */
type ResolvedCanonicalOrder = {
  readonly positions: readonly number[];
  readonly source: CanonicalOrderSource;
};

/**
 * The canonical race order for this telemetry — the ONE place the translator
 * calls {@link calculateCanonicalRacePositions} (issue #974). That function
 * stays a pure decision function taking an explicit `isRaceSession`; this is
 * the single spot that derives it, so no caller can accidentally reach for a
 * different source (`.claude/rules/race-positions.md`).
 *
 * `isRaceSession` is an optional pass-through for `handleTick`, which has
 * already derived it for the rest of the tick — deriving it twice would mean
 * re-reading and re-classifying the session YAML on every tick for no gain.
 *
 * The positions are frozen (#711): the tick's order consumers, `diffOvertakes`'
 * next-tick baseline and every reader between ticks share them, so a write
 * must throw rather than corrupt the others. The source (issue #1758) is
 * carried through as `race-order.ts` chose it.
 */
function resolveCanonicalOrder(
  self: TranslatorInstance,
  telemetry: TelemetryData,
  sessionInfo: Record<string, unknown> | null,
  isRaceSession?: boolean,
): ResolvedCanonicalOrder {
  const { positions, source } = calculateCanonicalRacePositions(
    self.state,
    telemetry,
    sessionInfo,
    isRaceSession ?? resolveSessionType(sessionInfo, telemetry) === "Race",
    progressReadingsFor(self, telemetry),
  );

  return { positions: Object.freeze(positions), source };
}

/**
 * The line-progress readings, and the step that read them, when they were
 * read from this very telemetry object (issues #1682, #1742), else `null`:
 * the pairing that keeps one tick's readings off every other tick, and a
 * replay reading off a live one. The canonical order's input, which chooses
 * its source by theirs.
 */
function progressReadingsFor(self: TranslatorInstance, telemetry: TelemetryData): LineProgressReadings | null {
  const readings = self.progressReadings;

  return readings !== null && readings.telemetry === telemetry ? readings : null;
}

/**
 * The live line-progress step's readings when they were read from this very
 * telemetry object (issue #1742), else `null`: what a reader of live race
 * progress between ticks takes (the pair gap). `null` on a replay frame, and
 * on a live tick the step threw on, where the reader reads the plain sum
 * (`carProgressThisTick`).
 */
function liveProgressFor(self: TranslatorInstance, telemetry: TelemetryData): ProgressReadings | null {
  const readings = progressReadingsFor(self, telemetry);

  return readings !== null && readings.source === "live" ? readings.progress : null;
}

/**
 * The cars around the player on the road (issue #1981): the nearest on each
 * side and every faster-class car coming up behind, any class and any lap, in
 * a race past the green and in the sessions {@link getTrackGaps} answers in.
 * Road order, never a race position. `null` when the player is not on the road.
 */
export function getRoadCars(): RoadCars | null {
  return instance && instance.latestTelemetry ? instance.state.roadCars.live : null;
}

export type { RacingClassNeighbors };

/**
 * The cars one place ahead and behind in class that are racing now (issue
 * #1117): not in the pits, off the track or crawling. `null` when the player is
 * not racing: no race, a caution, the lap after a start, off the track.
 */
export function getRacingClassNeighbors(): RacingClassNeighbors | null {
  if (!instance?.latestTelemetry) return null;

  const { state } = instance;
  const { racing } = state.classNeighbors;

  if (racing === null) return null;

  const neighbor = (side: "ahead" | "behind") => {
    const carIdx = racing[side];

    if (carIdx === null) return null;

    // On a tick the neighbors were not read, the gap may be another car's already.
    const gap = side === "ahead" ? state.gapLiveAhead : state.gapLiveBehind;

    return { carIdx, trend: gap?.carIdx === carIdx ? readNeighborGap(state, side).trend : null };
  };

  return { ahead: neighbor("ahead"), behind: neighbor("behind") };
}

/**
 * Live gap snapshot for one class-standings neighbor (issue #933). The public
 * name for the state's own snapshot shape — an alias, not a copy, so the two
 * can't drift.
 */
export type GapNeighbor = GapNeighborState;

/** Live gaps to the class-standings neighbors (issue #933). */
export type LiveGaps = { ahead: GapNeighbor | null; behind: GapNeighbor | null };

/**
 * Live crossing-time gaps to the cars one class position ahead and behind
 * (issue #933). `null` when unavailable (not initialized, no telemetry, not
 * a race session / pre-green). A side is `null` when there is no such
 * neighbor; a side's `gapSeconds` is `null` while the traces can't cover the
 * lookup (cold start) or the neighbor is a lap or more away (`lapDelta` then
 * carries the count).
 */
export function getLiveGaps(): LiveGaps | null {
  if (!instance || !instance.latestTelemetry) return null;

  if (!instance.state.gapLiveAhead && !instance.state.gapLiveBehind) return null;

  return { ahead: instance.state.gapLiveAhead, behind: instance.state.gapLiveBehind };
}

/**
 * Live crossing-time gaps to the cars physically ahead and behind ON TRACK
 * outside a race (issue #1515): practice, warmup, testing and open
 * qualifying, never a lone session. This is TRACK ORDER, not a race
 * position (`.claude/rules/race-positions.md`): any class, the pace car,
 * spectators and cars on pit road skipped. Mutually exclusive with
 * {@link getLiveGaps}, which answers only in a race past the green; the Race
 * Engineer reads that one alone. `null` when unavailable (not initialized,
 * no telemetry, another session, the player off the road) or with no other
 * car on the road. `lapDelta` is always 0, and a side's `gapSeconds` is
 * `null` until the trace it reads covers the lookup (cold start).
 */
export function getTrackGaps(): LiveGaps | null {
  if (!instance || !instance.latestTelemetry) return null;

  const { ahead, behind } = instance.state.trackGaps;

  if (!ahead.live && !behind.live) return null;

  return { ahead: ahead.live, behind: behind.live };
}

/** One car currently showing a penalty flag (issue #936). */
export type LiveOpponentFlagCar = { carIdx: number; flags: OpponentPenaltyFlag[] };

/** Live opponent penalty-flag snapshot (issue #936). */
export type LiveOpponentFlags = { cars: LiveOpponentFlagCar[] };

/**
 * Cars currently showing any penalty flag (issue #936) — the reusable
 * flag-data seam. Raw decoded truth from the store (no debounce/episodes —
 * announcement policy stays private to the diff). `null` before the store's
 * first tick. The snapshot includes the player's own car when it carries a
 * penalty flag; consumers that want opponents only must filter by carIdx.
 * Consumers read this; never re-derive from `CarIdxSessionFlags`.
 */
export function getLiveOpponentFlags(): LiveOpponentFlags | null {
  if (!instance || !instance.state.opponentFlagsInitialized) return null;

  const bits = instance.state.opponentFlagBits;
  const cars: LiveOpponentFlagCar[] = [];

  for (let i = 0; i < bits.length; i++) {
    const masked = bits[i] ?? 0;

    if (masked === 0) continue;

    // Derived from the announcer's own flag table (`OPPONENT_FLAG_DEFS`) so
    // a future fifth penalty bit reaches the seam and the callouts in
    // lockstep — never a hand-maintained parallel mapping.
    const flags: OpponentPenaltyFlag[] = [];

    for (const def of OPPONENT_FLAG_DEFS) {
      if ((masked & def.bit) !== 0) flags.push(def.flag);
    }

    if (flags.length > 0) cars.push({ carIdx: i, flags });
  }

  return { cars };
}

/**
 * Whether a full-course caution is currently out (issue #1127) — the caution
 * episode's phase reduced to the one question a callout's `where:` asks. `true`
 * through every phase of an episode (waving, caught, one to go), until the
 * green that ends it.
 *
 * It does NOT require the caution to have been watched from the start. An
 * episode normally begins at `CautionWaving`, but a `Caution` bit the diff never
 * saw wave moves silently to `"caught"` — a plugin started mid-caution, or a
 * discipline whose cautions do not wave first — and this reads `true` there too.
 * That is the point: it answers "is a caution out", not "did we narrate one".
 * What it costs is that `true` alone does not imply a `caution.fieldCaught` was
 * ever published; a consumer that needs the transition subscribes to the event.
 *
 * `false` when the translator isn't initialized, and equally once the episode
 * expires — the phase returns to `"none"` on the first tick where neither
 * caution bit is set, seed included, so a green swallowed by a replay re-seed
 * cannot leave it standing (see `diff/caution.ts`).
 *
 * Note: during replay, `handleTick` returns at the replay guard before any diff
 * runs, so the phase is not advanced at all and this keeps reporting whatever
 * the last live tick left — a held value rather than a live reading, for as long
 * as the user is in the replay. The first live tick back re-seeds, and that seed
 * is what expires a caution the flags say is over.
 *
 * This is the caution's own state, NOT a re-derivation of `SessionFlags`: it is
 * the same value `diffStartLights` reads to tell a restart from a race start,
 * so a consumer and that gate can never disagree about whether a caution is
 * running. Never re-read the caution bits to answer this question.
 */
export function isUnderFullCourseCaution(): boolean {
  return getCautionPhase() !== "none";
}

/**
 * Where the current full-course caution has got to, as of the latest tick
 * (issue #1127): `"none"`, `"waving"`, `"caught"` or `"one-to-go"`. The same
 * value {@link isUnderFullCourseCaution} answers from — that reader is
 * `getCautionPhase() !== "none"`, so the two can never disagree — exposed
 * whole for the callouts that need to know WHICH stage the caution is in: the
 * pickup call stands down once the phase is already `"one-to-go"` (the road
 * course raises both on one tick), the pace-car-off call waits for it, the
 * follow call speaks only while the field is still `"waving"`.
 *
 * This is the translator's own phase, never a re-derivation of the caution
 * bits, and that is the point of exposing it: the raw `OneLapToGreen` bit
 * also means "formation in progress" (`diff/pace-laps.ts`), and the phase
 * already folds in the F2 withdrawal — a one-to-go flag taken back with the
 * caution still out returns the phase to `"caught"`. A consumer that reads
 * the bits instead has to know all of that again. Holds its last value while
 * no tick can advance it (a replay, a missing telemetry read), so a consumer
 * never has to treat "unknown" as a third answer.
 */
export function getCautionPhase(): CautionPhase {
  if (!instance) return "none";

  return instance.state.cautionPhase;
}

/**
 * The current full-course caution's identity (issue #1286), or `null` while
 * none is out (`getCautionPhase() === "none"`) or the translator isn't
 * initialized. For a consumer that remembers something within ONE caution —
 * the car the engineer last named — and must not carry it into the next: it
 * keys its memory on `id` and treats anything recorded under another id as
 * nothing remembered.
 *
 * The id comes from a counter no session change resets, so a caution in a
 * later session can never match one a consumer still remembers — the audio
 * layer's state outlives a session change, which is exactly the leak this
 * closes. `firstFollowCarIdx` is the caution's first readable follow car, the
 * lineup `caution.lineup.changed` never reports, for a consumer that needs a
 * reference before anything has been said. Survives a replay glance with the
 * phase.
 */
export function getCautionEpisode(): CautionEpisode | null {
  if (!instance || instance.state.cautionEpisodeId === null) return null;

  return { id: instance.state.cautionEpisodeId, firstFollowCarIdx: instance.state.cautionFirstFollowCarIdx };
}

/**
 * The running rolling-start formation's identity (issue #1167), or `null`
 * while none runs — and before the translator is initialized. The formation's
 * counterpart of {@link getCautionEpisode}: for a consumer that remembers
 * something within ONE formation — the car the engineer last named — and must
 * not carry it into a re-grid or a later session. It keys its memory on `id`
 * and treats anything recorded under another id as nothing remembered.
 *
 * A formation runs from the `ParadeLaps` entry edge of a rolling start until
 * the session leaves `ParadeLaps` or the green is held or out, and one already
 * running when the translator first sees the session is adopted silently
 * (`diff/rolling-start.ts`). `firstFollowCarIdx` is the formation's first
 * readable follow car, the lineup `rollingStart.lineup.changed` never
 * reports, for a consumer that needs a reference before anything has been
 * said. Both survive a replay glance; the first tick back closes a formation
 * that ended meanwhile.
 *
 * This is the translator's own state, never a re-derivation of
 * `SessionState` and the green bits, so it holds its last value while no
 * tick can advance it — a replay, a missing telemetry read — and a consumer
 * never has to treat "unknown" as a third answer.
 */
export function getRollingStartFormation(): RollingStartFormation | null {
  if (!instance || instance.state.rollingStartFormationId === null) return null;

  return {
    id: instance.state.rollingStartFormationId,
    firstFollowCarIdx: instance.state.rollingStartFirstFollowCarIdx,
  };
}

/**
 * Whether a rolling-start formation is running (issue #1167) — exactly
 * {@link getRollingStartFormation} not being `null`, so the two can never
 * disagree. What the formation callouts gate on: a queued formation call must
 * never drain into the launch, and once the green is held the green-held line
 * owns the moment. `false` before the translator is initialized.
 */
export function isRollingStartFormation(): boolean {
  return getRollingStartFormation() !== null;
}

/**
 * The player's place in the pace lineup as of the latest tick — under a
 * caution (issue #1127) or in a rolling-start formation (issue #1167), told
 * apart by the tick's own data and reported as `anchor` — who to follow, which
 * lane, and their place in it. `null` when the translator isn't initialized,
 * no telemetry has arrived, or the field carries no readable lineup (no pace
 * arrays, no player index, or a player the re-form has not placed — a car in
 * the pits holds no row).
 *
 * Read at fire time rather than frozen into an event payload (the
 * {@link getReadbackSnapshot} rationale): the lineup keeps moving while the
 * field re-forms, so a callout that plays seconds after its trigger must name
 * the car that is ahead NOW. Everything spoken about the LINEUP comes from
 * here; the position call on the last caution lap does not — it speaks the
 * race position from {@link getLivePosition}, because a lapped car lined up
 * ahead of you is behind you in the race (the 2026-09-19 snapshot: 20th in
 * the lineup, 19th on the display).
 *
 * Deliberately NOT gated on {@link isUnderFullCourseCaution}: the pace arrays
 * are the source of truth for what they describe, and a caller that wants "the
 * lineup, but only under caution" composes the two rather than having the
 * narrower answer forced on it. That is also why it answers before the green
 * of a rolling start, where no caution is out.
 */
export function getPaceLineup(): PaceLineup | null {
  if (!instance || !instance.latestTelemetry) return null;

  const telemetry = instance.latestTelemetry;
  const sessionInfo = instance.controller.getSessionInfo() as Record<string, unknown> | null;
  const memo = instance.paceLineupMemo;

  // Memoised per tick on the identity of both inputs — see `paceLineupMemo`
  // for why identity is a sound key here. One expansion asks up to five times.
  if (memo !== null && memo.telemetry === telemetry && memo.sessionInfo === sessionInfo) return memo.lineup;

  const lineup = resolvePaceLineup(
    telemetry,
    sessionInfo,
    isOvalTrack(sessionInfo),
    startPaceCarIdx(instance.state.startPaceCar),
  );

  instance.paceLineupMemo = { telemetry, sessionInfo, lineup };

  return lineup;
}

/**
 * The live answer to "should the engineer tell this driver to close up", as
 * {@link getCautionGap} gives it (issue #1168).
 */
export type CautionGap = {
  /**
   * A catch-up call is warranted NOW: catch-up is live — nothing in
   * `blockedBy` — and the gap to the car the player follows is at or above
   * `CATCH_UP_CLEAR_MULTIPLE` × the pack's spacing. What the two catch-up
   * callouts' speak gate asks.
   *
   * The CLEAR multiple, deliberately, though `caution.gapOpened` needs the
   * RAISE multiple and a dwell. The gate does not ask "would a gap open
   * now", it asks "is the gap still open", and an open gap stays open down
   * to the clear multiple — that is the hysteresis. A first call queued
   * behind another line with the gap at 2.6× must still be spoken when it
   * has closed to 2.2×, since the driver is still off the pack, and a
   * reminder is emitted for any gap that is still open, band included. A
   * gate on the raise multiple would drop both. Once the ratio is under the
   * clear multiple the call is refused: he has closed up.
   */
  warranted: boolean;
  /**
   * The player has been waved round and has not yet taken his slot at the
   * tail: `WavedAround` set and the drive-round latch not. Issue #1169's
   * condition; nothing reads it yet.
   */
  wavingAround: boolean;
  /** Every reason catch-up cannot be judged right now; empty when it is live. */
  blockedBy: CatchUpBlock[];
  /** The tick's measurement: the gap, the pack spacing, their ratio, and what they were read from. */
  measurement: CautionGapMeasurement;
};

/**
 * Whether the player has dropped back from the car he lines up behind, as of
 * the latest tick (issue #1168). `null` when the translator isn't
 * initialized, no telemetry has arrived, or there is no lineup — a player who
 * holds no row has no car to close up on.
 *
 * Read at SPEAK time, like {@link getPaceLineup} which it is built on: a
 * catch-up call that waits behind another line must be refused if the driver
 * has closed up meanwhile. The lineup is the memoised one, and the measurement
 * is memoised here on the same key — the identity of the telemetry snapshot
 * and the session-info object — so a gate and several vocabulary entries
 * asking within one expansion pay for one measurement. The translator's
 * latches (the caution phase, the pickup's time, the drive-round latch, the
 * pit-exit episode) are read fresh on top of it on every call, and the settle
 * and pit-exit clocks against `Date.now()`.
 *
 * "Live" is `resolveCatchUpBlocks`, the very function the diff that emits
 * `caution.gapOpened` / `caution.gapStillOpen` asks, so the event and the
 * gate cannot disagree about the same tick; the diff has set its state before
 * either event is published, so `warranted` already reads true inside their
 * handlers.
 *
 * Deliberately NOT gated on a caution being out by an early return: the
 * phase is the first entry of `blockedBy`, and a caller sees why.
 */
export function getCautionGap(): CautionGap | null {
  if (!instance || !instance.latestTelemetry) return null;

  const lineup = getPaceLineup();

  if (lineup === null) return null;

  const telemetry = instance.latestTelemetry;
  const sessionInfo = instance.controller.getSessionInfo() as Record<string, unknown> | null;
  const memo = instance.cautionGapMemo;
  let measurement: CautionGapMeasurement;

  if (memo !== null && memo.telemetry === telemetry && memo.sessionInfo === sessionInfo) {
    measurement = memo.measurement;
  } else {
    measurement = measureCautionGap(
      telemetry,
      sessionInfo,
      lineup,
      resolveTrackLengthMeters(instance.state.trackLength, sessionInfo, telemetry),
    );
    instance.cautionGapMemo = { telemetry, sessionInfo, measurement };
  }

  const blockedBy = resolveCatchUpBlocks(instance.state, telemetry, measurement, Date.now());

  return {
    warranted: blockedBy.length === 0 && measurement.ratio !== null && measurement.ratio >= CATCH_UP_CLEAR_MULTIPLE,
    wavingAround: measurement.paceFlags.wavedAround && !instance.state.cautionProcedureJoined,
    blockedBy,
    measurement,
  };
}

/**
 * Race gap in seconds between any two cars (issue #933): normally the
 * crossing time — how long ago `aheadCarIdx` crossed `behindCarIdx`'s current
 * track position — and, when the ahead car is crawling (stopped, wrecked,
 * limping) while the behind car is still at pace, the behind car's ETA over
 * the separation instead (the #1285 ETA regime; needs the track length).
 * This is the same reading the gap display and the gap callouts use for a
 * neighbor pair (`readPairGap` in `@iracedeck/race-model`), so every consumer says the
 * same thing about the same two cars (issue #1274). The reusable primitive
 * behind future consumers ("we're N seconds behind the leader") — resolve
 * the target from the canonical order (`getLiveRacePositions()`), then call
 * this. `null` when the traces don't cover the lookup (and the ETA regime
 * does not engage) or either car has no live progress.
 */
export function getLiveGapBetween(aheadCarIdx: number, behindCarIdx: number): number | null {
  return instance ? liveGapBetween(instance, aheadCarIdx, behindCarIdx) : null;
}

/**
 * {@link getLiveGapBetween} for one translator instance — the opponent-flag
 * qualifier's race gap (issue #1274) is bound to the instance it runs in.
 */
function liveGapBetween(self: TranslatorInstance, aheadCarIdx: number, behindCarIdx: number): number | null {
  if (!self.latestTelemetry) return null;

  const telemetry = self.latestTelemetry;
  const sessionTime =
    typeof telemetry.SessionTime === "number" && Number.isFinite(telemetry.SessionTime) ? telemetry.SessionTime : null;

  if (sessionTime === null) return null;

  // Each car on the scale of the traces (issues #1572, #1742): the live
  // line-progress step's reading of it for this very telemetry, the reading
  // the trace step appended, or the plain sum when the step threw (or the
  // telemetry is a replay frame). A car with no reading has no live progress.
  const readings = liveProgressFor(self, telemetry);
  const behindProgress = carProgressThisTick(telemetry, behindCarIdx, readings);

  if (behindProgress === null) return null;

  // The ahead car must be live too. Its trace stops growing when it tows or
  // exits (no backwards jump ever resets it), yet still covers the behind
  // car's position for up to a lap — so without this check the lookup keeps
  // returning a plausible gap that grows one second per second to a car that
  // is no longer on track.
  const aheadProgress = carProgressThisTick(telemetry, aheadCarIdx, readings);

  if (aheadProgress === null) return null;

  const sessionInfo = self.controller.getSessionInfo() as Record<string, unknown> | null;

  return readPairGap(
    self.state.carProgress.traces,
    aheadCarIdx,
    aheadProgress,
    behindCarIdx,
    behindProgress,
    sessionTime,
    resolveTrackLengthMeters(self.state.trackLength, sessionInfo, telemetry),
  ).gapSeconds;
}

/**
 * One lap a car completed, as the sector timer measured it (issue #1572): the
 * state's own record under its public name — an alias, not a copy, so the two
 * cannot drift. `lap` is the car's completed-lap count once the lap was done
 * (the race's opening lap is 1), `sectorTimes` its sector times in seconds by
 * sector, and `clean` whether it counts for a comparison.
 */
export type SectorLapTimes = SectorLap;

/** A car's recorded laps (issue #1572), newest last, at most the timer's history bound. */
export type CarSectorTimes = { recentLaps: readonly SectorLapTimes[] };

/**
 * Any car's recorded sector times (issue #1572): its last completed laps as
 * the sector timer (`diff/sector-times.ts`) measured them in a race, newest
 * last, unclean laps included with `clean: false`. Facts only; nothing is
 * averaged or compared here. `null` before the translator is initialised and
 * for an index that is no car index; a car with no lap recorded yet answers
 * an empty list. The laps are cleared by a session change and a disconnect
 * and kept through a replay glance.
 */
export function getCarSectorTimes(carIdx: number): CarSectorTimes | null {
  if (!instance || !Number.isInteger(carIdx) || carIdx < 0) return null;

  return { recentLaps: recentSectorLaps(instance, carIdx) };
}

/**
 * A copy of a car's recorded laps, each record and its sector times copied
 * too, so a caller never holds the list the timer appends to nor a record a
 * later comparison reads.
 */
function recentSectorLaps(self: TranslatorInstance, carIdx: number): readonly SectorLapTimes[] {
  return (self.state.sectorTimes.completedLaps[carIdx] ?? []).map((lap) => ({
    ...lap,
    sectorTimes: [...lap.sectorTimes],
  }));
}

/** One car of a {@link SectorComparisonSnapshot} (issue #1572). */
export type SectorCarSnapshot = {
  carIdx: number;
  /** The car's number as the session spells it (`"007"`), `null` when the session info does not name the car. */
  carNumber: string | null;
  /**
   * The live race gap between this car and the player in seconds
   * ({@link getLiveGapBetween}, the gap display's reading), `null` when it
   * cannot be read and for the player's own entry.
   */
  gapSeconds: number | null;
  /**
   * How many laps the car has completed now (`CarIdxLapCompleted`), counted
   * the way {@link SectorLapTimes.lap} is, whether or not the timer measured
   * them; `null` when the sim reads none for the car (iRacing's `-1` for a car
   * out of the world, in the garage or retired).
   */
  lapsCompleted: number | null;
  /** The car's recorded laps, newest last ({@link getCarSectorTimes}). */
  recentLaps: readonly SectorLapTimes[];
};

/**
 * The player's sector times beside those of the cars they are compared with
 * (issue #1572). A target that does not exist is `null`.
 */
export type SectorComparisonSnapshot = {
  /** How many sectors the track has: the count the timer measured the recorded laps against. */
  sectorCount: number;
  player: SectorCarSnapshot;
  /** The player's class position in the canonical order, 1 for the class leader; `null` when the order does not rank them. */
  classPosition: number | null;
  /**
   * The player's class leader; `null` when the player leads the class or no
   * leader is known. It may be the same car as {@link ahead}: whether one car
   * may be the subject of two calls is the catalog's decision, not a fact.
   */
  leader: SectorCarSnapshot | null;
  /** The car one class position ahead of the player. */
  ahead: SectorCarSnapshot | null;
  /** The car one class position behind the player. */
  behind: SectorCarSnapshot | null;
};

/**
 * The sector comparison's facts (issue #1572): the track's sector count and,
 * for the player, the class leader and the two class neighbours, each car's
 * index, number, live gap to the player and recorded laps. The targets are
 * the ones `diffGaps` resolved from the canonical order on the last live tick
 * (`.claude/rules/race-positions.md`), as the sector timer recorded them.
 * Policy — the reference lap, the thresholds, who is named when — is the
 * catalog's.
 *
 * `null` before the translator has a tick, outside a race (the session-type
 * test the gap model is gated on), with no player car index, and at a track
 * with no sectors that can be counted from the line.
 */
export function getSectorComparison(): SectorComparisonSnapshot | null {
  if (!instance || !instance.latestTelemetry) return null;

  const self = instance;
  const telemetry = instance.latestTelemetry;
  // The count the timer measured with on its last tick, never the sectors
  // resolved again here: the two could disagree for a tick, and the laps are
  // the timer's.
  const sectorCount = self.state.sectorTimes.sectorCount;

  if (sectorCount === null) return null;

  const sessionInfo = self.controller.getSessionInfo() as Record<string, unknown> | null;

  if (resolveSessionType(sessionInfo, telemetry) !== "Race") return null;

  const playerCarIdx = resolvePlayerCarIdx(sessionInfo);

  if (playerCarIdx < 0) return null;

  const { leaderIdx, aheadIdx, behindIdx } = self.state.sectorTimes.targets;
  const lapCompleted = telemetry.CarIdxLapCompleted as readonly number[] | undefined;
  const car = (carIdx: number, gapSeconds: number | null): SectorCarSnapshot => ({
    carIdx,
    carNumber: getCarNumberFromSessionInfo(sessionInfo, carIdx),
    gapSeconds,
    lapsCompleted: readLapsCompleted(lapCompleted, carIdx),
    recentLaps: recentSectorLaps(self, carIdx),
  });
  // A target ahead of the player in the race: the gap from it back to the player.
  const carAhead = (carIdx: number): SectorCarSnapshot => car(carIdx, liveGapBetween(self, carIdx, playerCarIdx));

  const classPosition =
    carPositionInOrder(readCanonicalOrder(self, telemetry, sessionInfo), telemetry, sessionInfo, playerCarIdx)
      ?.classPosition ?? 0;

  return {
    sectorCount,
    player: car(playerCarIdx, null),
    classPosition: classPosition > 0 ? classPosition : null,
    leader: leaderIdx < 0 || leaderIdx === playerCarIdx ? null : carAhead(leaderIdx),
    ahead: aheadIdx < 0 ? null : carAhead(aheadIdx),
    behind: behindIdx < 0 ? null : car(behindIdx, liveGapBetween(self, playerCarIdx, behindIdx)),
  };
}

/** A car's `CarIdxLapCompleted` as a count: `null` when absent, not finite or negative (a car out of the world). */
function readLapsCompleted(lapCompleted: readonly number[] | undefined, carIdx: number): number | null {
  const laps = lapCompleted?.[carIdx];

  return typeof laps === "number" && Number.isFinite(laps) && laps >= 0 ? laps : null;
}

/**
 * Whether the player currently LEADS the race per the canonical live order
 * (issue #771 — the winner grace on the checkered deferral). Consumes the
 * same canonical calculation as {@link getLivePosition} per
 * `.claude/rules/race-positions.md`; the official `PlayerCarPosition` is the
 * fallback only when the player's slot can't be read from the live order
 * (no car index yet / not classified).
 */
function resolvePlayerIsLeader(
  self: TranslatorInstance,
  telemetry: TelemetryData,
  playerCarIdx: number,
  sessionInfo: Record<string, unknown> | null,
  isRaceSession: boolean,
): boolean {
  if (playerCarIdx >= 0) {
    const { positions } = resolveCanonicalOrder(self, telemetry, sessionInfo, isRaceSession);
    const position = positions[playerCarIdx] ?? 0;

    if (position > 0) return position === 1;
  }

  return telemetry.PlayerCarPosition === 1;
}

/**
 * The race leader's recent lap time (s) for the timed-race fuel-coverage
 * estimate (issue #880), or `null` when unknown. The leader comes from the
 * canonical live order (per `.claude/rules/race-positions.md`) — `positions`
 * is the tick's already-computed `calculateFrozenRacePositions` result
 * (threaded from `handleTick` like `diffOvertakes`', so a second call site
 * can't diverge from the canonical per-tick order) — and the OVERALL leader
 * deliberately, since their clock expiry plus final crossing is what ends a
 * timed race for every class. Pace preference: `CarIdxLastLapTime` (tracks a
 * slowing leader — e.g. under caution — better than the session best)
 * falling back to `CarIdxBestLapTime`; a `null` return lets the fuel diff
 * fall back to the player's own validated average.
 *
 * **Nothing pre-green.** Since #974 the canonical order names a leader before
 * the green (the pole sitter), where it previously named nobody — but no lap
 * on the board there is a racing lap: on a rolling start the pole sitter's
 * `CarIdxLastLapTime` is the PARADE lap, minutes long. Feeding that to the
 * timed-race coverage estimate would divide the remaining clock by a lap time
 * two to three times too long, UNDER-count the laps left and suppress fuel
 * warnings — the opposite of that estimate's documented safe direction
 * (overestimating remaining laps keeps warnings on longer, #880). Report
 * unknown instead, which is what the fuel diff already handles by falling back
 * to the player's own validated average.
 *
 * It stays pure: the caller supplies the canonical order
 * (`@.claude/rules/race-positions.md`), which is what keeps this the project's
 * one leader-pace reading rather than a second source.
 */
export function resolveLeaderLapTimeS(telemetry: TelemetryData, positions: readonly number[]): number | null {
  return leaderRecentLapS(
    telemetry,
    positions.findIndex((position) => position === 1),
  );
}

/**
 * {@link resolveLeaderLapTimeS} for a caller that has already found the
 * leader in the canonical order (`leaderIdx`, `-1` when there is none): the
 * gap horizon, which resolves the leader once per tick.
 */
function leaderRecentLapS(telemetry: TelemetryData, leaderIdx: number): number | null {
  if (isPreGreen(telemetry) || leaderIdx < 0) return null;

  return (
    positiveLapS(telemetry.CarIdxLastLapTime?.[leaderIdx]) ?? positiveLapS(telemetry.CarIdxBestLapTime?.[leaderIdx])
  );
}

/**
 * What the gap horizon ({@link resolveGapLapsRemaining}) is told about the
 * player, beyond the tick's telemetry and canonical order.
 */
export type GapHorizonPlayer = {
  /** The player's car index (`DriverInfo.DriverCarIdx`), `-1` when unknown. */
  carIdx: number;
  /**
   * The player's validated average lap time (s), `fuelLapsLeftStats(self).avgLapTime`,
   * which leaves out caution and pit laps; `null` when there is none yet.
   */
  avgLapTimeS: number | null;
  /**
   * Whether the player has taken the chequered flag in this session, from
   * the crossing tick on: `state.raceFinish` recorded for the current
   * `SessionNum`, or the crossing this tick's `diffLaps` recorded taken under
   * the flag (`tookChequeredAt`). The second is what covers the crossing
   * itself: `diffLaps` writes `raceFinish` only when it emits the lap, after
   * its lap-time and standings waits, up to seconds later.
   */
  finished: boolean;
};

/**
 * The gap callouts' closing-announcement horizon (issues #933, #1311,
 * #1380): the player's distance to their own chequered flag, in laps, or
 * `null` when neither session limit is known — which `diffGaps` reads as "no
 * cap", never as zero. `diffGaps` compares a projected catch's laps to
 * contact with it, so a catch that completes after the player's flag is
 * never announced.
 *
 * The distance is `C_p − f_p`, never below `0`: the player's remaining line
 * crossings, the chequered one included ({@link playerCrossingsToGo}), less
 * their lap fraction `f_p` (`CarIdxLapDistPct`, `0` when unknown). It is built
 * from the leader's crossings `C_L` ({@link leaderCrossingsToGo}), the
 * horizon #1311 shipped. Before #1380 the horizon WAS `C_L`: a lapped or
 * slower-class player was given the leader's crossings, which overstate their
 * own (a GT4 on 120 s laps behind a GTP leader on 90 s laps, 600 s left, ran
 * 6 or 7 while the horizon allowed 9); the leader's flag zeroed it while the
 * player still had their last lap to run; and every count overstated the
 * distance by the player's lap fraction.
 *
 * Spec: `docs/superpowers/specs/2026-11-07-issue-1380-gap-horizon-player-laps.md`
 * (and the #1311 spec, `2026-10-10-issue-1311-gap-horizon-end-of-race.md`, for
 * the leader's side).
 *
 * @param telemetry - The tick's telemetry
 * @param positions - The tick's canonical live order (`calculateFrozenRacePositions`)
 * @param leaderCrossedSinceExpiry - `state.leaderWhitePostExpiryCrossed` after this tick's `diffLeaderWhite`
 * @param player - The player's car index, validated average lap and whether they have finished
 * @internal Exported for testing
 */
export function resolveGapLapsRemaining(
  telemetry: TelemetryData,
  positions: readonly number[],
  leaderCrossedSinceExpiry: boolean,
  player: GapHorizonPlayer,
): number | null {
  // The player's flag ends their race whatever the limits read.
  if (player.finished) return 0;

  // The leader is found once, and everything below reads them by index.
  const leaderIdx = positions.findIndex((position) => position === 1);
  const leaderCrossings = leaderCrossingsToGo(telemetry, leaderIdx, leaderCrossedSinceExpiry);

  if (leaderCrossings === null) return null;

  const playerCrossings = playerCrossingsToGo(telemetry, leaderIdx, leaderCrossings, player);

  return Math.max(0, playerCrossings - (readLapProgress(telemetry, player.carIdx) ?? 0));
}

/**
 * The race leader's remaining line crossings, the chequered one included, by
 * whichever limit ends the session sooner, or `null` when neither is known —
 * the gap horizon as #1311 shipped it, now the input
 * {@link playerCrossingsToGo} converts.
 *
 * Whichever limit ends the session sooner, by the rule
 * `@iracedeck/iracing-sdk`'s `session-limit.ts` owns (#1311), with both sides
 * in the lap counter's unit: the leader's remaining line crossings, the
 * chequered one included (`SessionLapsRemainEx` reads 1 on the last lap).
 * The lap side is `resolveLapsRemaining`. The time side counts the crossings
 * a timed race still runs: the white at the leader's first crossing at or
 * after expiry and the chequered one lap later (the #880 model
 * `leader-white.ts` and the fuel callouts share) — see
 * {@link timeSideCrossings}. `bindingLapsToGo` then picks the smaller, a tie
 * going to the counter. Before #1311 the lap cap won whenever one existed, so
 * a timed race that also carried a larger cap announced catches that would
 * only complete after the chequered flag.
 *
 * This shares the RULE with the fuel callouts, not their operands — the fuel
 * estimate counts the player's laps after the current one — so the two can
 * still reach different verdicts about which limit binds.
 */
function leaderCrossingsToGo(
  telemetry: TelemetryData,
  leaderIdx: number,
  leaderCrossedSinceExpiry: boolean,
): number | null {
  return bindingLapsToGo(
    resolveLapsRemaining(telemetry),
    timeSideCrossings(telemetry, leaderIdx, leaderCrossedSinceExpiry, leaderRecentLapS(telemetry, leaderIdx)),
  );
}

/**
 * Which limit ends the race (issue #1974), or `null` when that cannot be told
 * yet. `session-limit.ts`' rule over the gap horizon's two sides
 * ({@link leaderCrossingsToGo}), with a pace of its own, because the horizon's
 * safe direction is not this one's: a count too low only withholds a gap call,
 * but here it names the wrong limit.
 *
 * - **A race with one limit** ends on it, whatever is known of the leader.
 * - **With both**, the clock is converted by the leader's faster known lap
 *   ({@link leaderConversionLapS}), so a caution or pit lap never moves the
 *   verdict to the clock. Once the clock wins at that pace, slower laps cannot
 *   change it back.
 * - **With both and no racing lap of the leader's**, the answer is `null`: on
 *   the first lap their last lap is unset or the parade lap, and it stays so
 *   for up to a second after the line ({@link LEADER_FIRST_LAP_SETTLED_PCT}).
 *
 * It answers for a running clock: `diffRaceDistance` leaves out a tick whose
 * clock reads zero or less, so whether the leader has crossed since the expiry
 * is not asked for.
 *
 * @param telemetry - The tick's telemetry
 * @param positions - The tick's canonical live order (`calculateFrozenRacePositions`)
 * @internal Exported for testing
 */
export function raceBindingLimit(telemetry: TelemetryData, positions: readonly number[]): BindingLimit | null {
  const lapsSide = resolveLapsRemaining(telemetry);
  const clockKnown = resolveTimeRemainingS(telemetry) !== null;

  // One limit or none: the clock counts as unbounded laps, which is enough for the rule to name it.
  if (lapsSide === null || !clockKnown) return resolveBindingLimit(lapsSide, clockKnown ? Infinity : null);

  const leaderIdx = positions.findIndex((position) => position === 1);
  const leaderLapS = hasRacingLap(telemetry, leaderIdx) ? leaderConversionLapS(telemetry, leaderIdx) : null;
  const timeSide = timeSideCrossings(telemetry, leaderIdx, false, leaderLapS);

  return timeSide === null ? null : resolveBindingLimit(lapsSide, timeSide);
}

/**
 * How far into their second lap the leader's last lap time is taken as their
 * first racing lap (issue #1974): it can arrive up to about a second after
 * the counter, and until then reads the parade lap. A tenth of a lap is
 * longer than that on the shortest oval.
 */
const LEADER_FIRST_LAP_SETTLED_PCT = 0.1;

/** Whether the leader has completed a racing lap and its time has had time to arrive. */
export function hasRacingLap(telemetry: TelemetryData, leaderIdx: number): boolean {
  const completed = telemetry.CarIdxLapCompleted?.[leaderIdx] ?? -1;

  if (completed !== 1) return completed > 1;

  return (readLapProgress(telemetry, leaderIdx) ?? 0) >= LEADER_FIRST_LAP_SETTLED_PCT;
}

/**
 * The player's remaining line crossings, the chequered one included, from
 * the leader's `C_L` (issue #1380). The first rule that applies decides:
 *
 * 1. **The leader has the chequered flag** (`C_L = 0`, or `SessionState`
 *    reads `Checkered` or `CoolDown`): `1` — the player finishes at their
 *    next crossing, whatever lap they are on. `SessionState` is needed for a
 *    time-only race, whose lap counter reads the unlimited sentinel, so `C_L`
 *    stays at the clock side's `1` after the leader's flag. (A player who has
 *    the flag themselves was answered `0` by the caller.)
 * 2. **The player is the leader** (position 1 of the canonical order): `C_L`.
 * 3. **By lap count**, when the player is within a lap of the leader on
 *    distance now and projected to stay so at the leader's flag
 *    (`staysWithinLapAtChequered`, the fuel estimate's test, #1405):
 *    `LC_L + C_L − LC_p` (`lapCountCrossings`). Every car within a lap of the
 *    leader at the flag finishes on the lap count the leader's chequered
 *    brings up, so this needs no tolerance. Floored at `1`: a player who has
 *    not finished has at least their chequered crossing to run.
 * 4. **By time** otherwise, when `T`, `P` and `f_p` are known: the player's
 *    k-th crossing is at `(k − f_p) · P`, and their chequered is their first
 *    at or after the leader's, so `ceil(T / P + f_p)`, at least `1` and at
 *    most `C_L + 1`. No car but the leader finishes more than one crossing
 *    after the leader's count — a car a lap down within a lap finishes on
 *    `C_L + 1`, any other on fewer — so the cap catches what the pace model
 *    over-counts: a faster player within a lap whose lap counters sit inside
 *    the line guard, or a `T` stretched by a leader pace slower than the
 *    leader really runs. No near-tie tolerance: here a crossing counted one
 *    too few only withholds an announcement on the last lap.
 *
 *    **A leader just past the line is read one crossing short.** With the
 *    leader's fraction inside `LAP_LINE_GUARD_PCT`, the time path takes
 *    `C_L − 1` for both `T` and the cap. In a lap race `C_L` is the lap
 *    counter, and around the leader's crossing their fraction can wrap a
 *    tick or more before the counter moves: `C_L` still names the lap just
 *    finished while `f_L` already reads the new one, so `T` and the cap come
 *    out a lap long — a count too high, the unsafe direction. When the
 *    reading is consistent (the counter has moved too) the same rule counts
 *    one crossing too few, which only withholds an announcement, and only
 *    until the leader is past the guard, a few seconds. The lap-count path is
 *    not affected: its gap is unknown while either car is inside the guard.
 * 5. **Otherwise** `C_L` — no leader pace, no leader lap fraction, no player
 *    average, or the lap counters unreadable near the line with no player
 *    fraction to fall back on. It overstates for a lapped or slower-class
 *    player, as #1311 did, and never mutes.
 *
 * `T = (C_L − f_L) · L` is the leader's chequered in seconds, with `f_L` the
 * leader's lap fraction and `L` their faster known pace
 * ({@link leaderConversionLapS}: the smaller of their last and best laps);
 * `P` is the player's validated average. The two consumers of the lap-count
 * test err in opposite directions, so each picks its own pace. For fuel a
 * count too low silences a warning, so it caps the leader's lap at the
 * player's average and adds a near-tie tolerance on the time path. For the
 * horizon a count too high announces a catch that cannot happen, and a
 * leader lap too slow does exactly that twice over: it lengthens `T`, adding
 * crossings on the time path, and it keeps a car the leader will lap on the
 * lap-count path, one crossing more. A slow last lap is common — a pit stop,
 * a spin, the last lap of a caution — so the conversion takes the leader's
 * best when it is faster, and no tolerance. The leader's own count `C_L`
 * keeps {@link resolveLeaderLapTimeS}, the recent lap (#1311).
 */
function playerCrossingsToGo(
  telemetry: TelemetryData,
  leaderIdx: number,
  leaderCrossings: number,
  player: GapHorizonPlayer,
): number {
  const sessionState = telemetry.SessionState;

  if (leaderCrossings === 0 || sessionState === SessionState.Checkered || sessionState === SessionState.CoolDown) {
    return 1;
  }

  if (player.carIdx >= 0 && player.carIdx === leaderIdx) return leaderCrossings;

  const leaderLapS = leaderConversionLapS(telemetry, leaderIdx);
  const leaderPct = readLapProgress(telemetry, leaderIdx);
  const playerLapS = player.avgLapTimeS;
  const playerLapKnown = playerLapS !== null && Number.isFinite(playerLapS) && playerLapS > 0;

  if (leaderLapS === null || leaderPct === null || !playerLapKnown) return leaderCrossings;

  const chequeredInS = (leaderCrossings - leaderPct) * leaderLapS;
  const gap = readLeaderGapAt(telemetry, leaderIdx, player.carIdx);

  if (gap !== null && staysWithinLapAtChequered(gap, chequeredInS, leaderLapS, playerLapS)) {
    return Math.max(1, lapCountCrossings(gap, leaderCrossings));
  }

  const playerPct = readLapProgress(telemetry, player.carIdx);

  if (playerPct === null) return leaderCrossings;

  // A leader just past the line may read a stale counter: one crossing
  // fewer, the cautious count (see step 4 above).
  const timeCrossings = leaderPct < LAP_LINE_GUARD_PCT ? leaderCrossings - 1 : leaderCrossings;
  const timeChequeredInS = (timeCrossings - leaderPct) * leaderLapS;

  return Math.min(timeCrossings + 1, Math.max(1, Math.ceil(timeChequeredInS / playerLapS + playerPct)));
}

/**
 * The race leader's pace for converting their crossings into the player's
 * ({@link playerCrossingsToGo}, issue #1380): the smaller of their
 * `CarIdxLastLapTime` and `CarIdxBestLapTime`, each only when finite and
 * positive, either alone when the other is not, or `null` when neither is,
 * the leader is unresolved (`leaderIdx < 0`), or the race has not gone green
 * — before the green the board holds the parade lap, as
 * {@link resolveLeaderLapTimeS} documents. The faster of the two because a
 * slow last lap (a pit stop, a spin, a caution's last lap) over-counts the
 * player's crossings both ways the conversion reads it.
 */
function leaderConversionLapS(telemetry: TelemetryData, leaderIdx: number): number | null {
  if (isPreGreen(telemetry) || leaderIdx < 0) return null;

  const last = positiveLapS(telemetry.CarIdxLastLapTime?.[leaderIdx]);
  const best = positiveLapS(telemetry.CarIdxBestLapTime?.[leaderIdx]);

  if (last === null) return best;

  return best === null ? last : Math.min(last, best);
}

/** A lap time (s) when it is finite and positive, otherwise `null` (unset `-1`, `0`, missing). */
function positiveLapS(lapS: number | undefined): number | null {
  return typeof lapS === "number" && Number.isFinite(lapS) && lapS > 0 ? lapS : null;
}

/**
 * The leader's remaining line crossings the session clock allows, the
 * chequered one included, or `null` when the clock is unknown or unlimited,
 * or still running with no leader pace to project it by.
 *
 * - **Clock at zero or below**: `1` once the leader has crossed since expiry
 *   (they are on the white lap), otherwise `2`. Known without a lap time, so
 *   the white and chequered laps keep a horizon instead of falling back to
 *   the lap cap. A one-tick negative blip mid-race also reads `2` for that
 *   tick, and the marker can be set by a leader change while expired; both
 *   under-count, which only withholds an announcement.
 * - **Clock running** (`t` seconds, leader lap `L`, `leaderLapTimeS`, the pace
 *   the caller chose, and leader lap fraction `f`):
 *   the leader's k-th crossing from now is at `(k − f) · L`, the white is the
 *   first at or after expiry, `k = ceil(t / L + f)`, and the chequered is the
 *   one after it. The crossing model is `leader-finish.ts`' (#1405), which the
 *   fuel estimate shares; here it runs with no tolerance. An unknown fraction
 *   counts as `0`, the smaller result — the gap horizon's own safe direction,
 *   where the fuel estimate answers unknown instead.
 */
function timeSideCrossings(
  telemetry: TelemetryData,
  leaderIdx: number,
  leaderCrossedSinceExpiry: boolean,
  leaderLapTimeS: number | null,
): number | null {
  const raw = telemetry.SessionTimeRemain;

  if (typeof raw === "number" && Number.isFinite(raw) && raw <= 0) return leaderCrossedSinceExpiry ? 1 : 2;

  const timeRemainS = resolveTimeRemainingS(telemetry);

  if (timeRemainS === null) return null;

  if (leaderLapTimeS === null) return null;

  return leaderWhiteCrossingIndex(timeRemainS, leaderLapTimeS, readLapProgress(telemetry, leaderIdx) ?? 0, 0) + 1;
}

/**
 * Player's STARTING GRID position (overall + class, both 1-based) from the
 * qualifying results — the source the race-start callout already uses
 * ({@link resolveStartingGridPosition}). Exposed for the Session Info position
 * display so it can show the qualifying grid slot before the green flag (issue
 * #647): pre-green, neither the live calculated order nor iRacing's
 * live-standings `PlayerCarPosition` is usable (a rolling-start formation lap
 * reads `0` for the whole field until cars cross start/finish), but
 * `QualifyResultsInfo` is populated the moment the grid is set.
 *
 * Returns `null` when the translator isn't initialized, session info isn't
 * available, or the grid slot can't be resolved (no qualify results / no entry
 * for the player) — the caller then falls back to live-standings telemetry.
 */
export function getStartingGridPosition(): { overall: number; class: number } | null {
  if (!instance) return null;

  const sessionInfo = instance.controller.getSessionInfo() as Record<string, unknown> | null;

  if (!sessionInfo) return null;

  return resolveStartingGridSlots(sessionInfo) ?? null;
}

/**
 * Telemetry-derived gating signals for the overtake callouts (issue #574
 * follow-up). All read from the latest tick so the gate reflects the moment
 * the overtake scenario evaluates its `where:`. The plugin combines this with
 * an incident timestamp (tracked off the bus) to form the full overtake gate.
 *
 * Returns `null` when telemetry isn't available — the scenario treats null as
 * "can't verify it's a clean racing moment" and stays silent.
 */
export type OvertakeTelemetryGate = {
  /** A car is immediately alongside (radar state is not "clear"). */
  carsAlongside: boolean;
  /**
   * The player is genuinely on the racing surface (not off-track / pits / tow).
   * The pit approach zone counts until a pit entry is confirmed (#2066): at some
   * tracks the racing line runs through it.
   */
  onTrack: boolean;
  /** Current speed in km/h. */
  speedKmh: number;
  /** The player is on pit road. */
  onPitRoad: boolean;
};

export function getOvertakeTelemetryGate(): OvertakeTelemetryGate | null {
  if (!instance || !instance.latestTelemetry) return null;

  const telemetry = instance.latestTelemetry;

  return {
    carsAlongside: resolveRadarState(telemetry.CarLeftRight ?? CarLeftRight.Off) !== "clear",
    onTrack:
      telemetry.PlayerTrackSurface === TrkLoc.OnTrack ||
      (telemetry.PlayerTrackSurface === TrkLoc.AproachingPits && instance.state.pitApproach.episode !== null),
    speedKmh: (telemetry.Speed ?? 0) * 3.6,
    onPitRoad: telemetry.OnPitRoad === true,
  };
}

/**
 * The fuel stats the laps-of-fuel-left callout reads: the validated history
 * over the callout's own window. One definition for `handleTick`, which hands
 * it to `diffFuelLapsLeft`, and {@link readSimState}, which reports the
 * figure that diff would compute (issue #1387) — so a snapshot can never show
 * an estimate made from a different window than the one that was spoken.
 */
function fuelLapsLeftStats(self: TranslatorInstance): FuelStats {
  return computeFuelStats(self.fuelLaps.history, FUEL_LAPS_LEFT_WINDOW_LAPS);
}

/**
 * The race leader as the laps-of-fuel-left race coverage reads them (issues
 * #880, #1405): their recent lap time ({@link resolveLeaderLapTimeS}), the
 * predicted chequered flag in seconds and in crossings, and the player's
 * place against them on the lap counters (`resolveLeaderFinish`), over the
 * canonical live order. One definition for `handleTick` and
 * {@link readSimState}, like {@link fuelLapsLeftStats}, so the two read the
 * same expired-clock state: the confirmation count `diffFuelLapsLeft` has
 * already advanced for the tick (`fuelCallout.clockExpiredTicks`) and the
 * post-expiry crossing marker `diffLeaderWhite` left
 * (`leaderWhitePostExpiryCrossed`).
 */
function fuelLeaderFinish(
  telemetry: TelemetryData,
  positions: readonly number[],
  playerCarIdx: number,
  state: TranslatorState,
  playerLapS: number,
): LeaderFinish {
  return resolveLeaderFinish(
    telemetry,
    positions,
    playerCarIdx,
    resolveLeaderLapTimeS(telemetry, positions),
    {
      confirmed: isClockExpiryConfirmed(state.fuelCallout.clockExpiredTicks),
      leaderCrossed: state.leaderWhitePostExpiryCrossed,
    },
    playerLapS,
  );
}

/**
 * The translator's state for a Telemetry Snapshot (issue #1387): what it had
 * computed as of its latest tick — the fuel history and the laps-of-fuel-left
 * figure, the live order, the gaps, the caution — then the whole
 * `TranslatorState` and the instance's own flags under `raw`. Exactly
 * `{ initialized: false }` while there is no translator.
 *
 * Read ONLY when a snapshot is taken. It is synchronous and logs nothing, and
 * it changes nothing that is being reported. What it does write is what its
 * accessors write for every caller: the two per-tick memos, the lineup's
 * (`getPaceLineup()`) and the caution gap's measurement (`getCautionGap()`),
 * and the track-length cache that `getCautionGap()` reads through, which
 * re-parses `WeekendInfo.TrackLength` when the track or the session has
 * changed since it was last read. Each holds a pure function of the tick, so
 * the next reader gets the answer it would have computed. Nothing here runs
 * per tick.
 *
 * The curated keys are what the public accessors answer, called as any other
 * consumer calls them, so the snapshot shows what the actions and the Race
 * Engineer were reading. `fuel.lapsLeft.now` is the exception — no accessor
 * holds it, because `diffFuelLapsLeft` computes it as locals at its mid-lap
 * sample — and is made from that diff's own inputs: the stats of
 * {@link fuelLapsLeftStats}, the instance's margin closure, and
 * {@link fuelLeaderFinish} over the canonical order. The shaping is
 * `buildSimState` in `sim-state.ts`.
 *
 * **The result holds live objects** (the lap history, the gap traces, the
 * Sets in the state), not copies. The snapshot's JSON-safe encoder copies
 * them at the press; a caller that keeps the result holds state the next tick
 * mutates. The bus, the controller, the loggers and the settings closures
 * are never part of it.
 *
 * **The raw half survives a curated half that throws.** The snapshot's
 * collector isolates per section, so a throw from here would replace the
 * whole of `sim` with an error entry and lose `raw` — the dump that explains
 * that kind of defect. So the state, the instance's flags and the replay
 * recorder's state are read first, as plain field reads, and everything that calls something (the accessors,
 * the two closures, the controller's replay state) runs inside one `try`:
 * when it throws, the answer is the degraded shape, `raw` plus a
 * `curatedError` naming what was thrown. Nothing is logged for it; the
 * reason is in the file.
 */
export function readSimState(): SimStateSnapshot {
  if (!instance) return { initialized: false };

  const self = instance;
  const state = self.state;
  const flags = {
    lastTickInReplay: self.lastTickInReplay,
    simPaused: self.simPaused,
    liveViewLeft: self.liveViewLeft,
    lastObservedSessionNum: self.sessionIdentity.lastObservedSessionNum,
    lastObservedSubSessionId: self.sessionIdentity.lastObservedSubSessionId,
    firstOnTrackSeeded: self.firstOnTrackSeeded,
    firstOnTrackFired: self.firstOnTrackFired,
    freshConnectFireChecked: self.freshConnectFireChecked,
    freshConnectReplaySkipLogged: self.freshConnectReplaySkipLogged,
    pitSpeedLimitMps: self.pitSpeedLimitMps,
    pitSpeedLimitKey: self.pitSpeedLimitKey,
    // A call, but one that only hands back a field of the SDK's
    sessionInfoRepairedKeys: self.controller.getSessionInfoHealth().repairedKeys,
  };
  // The replay recorder's state (issue #1468), which left `TranslatorState`
  // for its own subscriber. A call, but one that only hands back three fields
  // and cannot throw, so it is read with the fields above.
  const replayRecorder = self.replayRecorder?.read() ?? null;
  // A call, unlike the fields above, so it is made inside the `try`; it stays
  // `null` in the degraded shape only when it is itself what threw.
  let replay: ReplayState | null = null;
  // The controller's pause state (issue #1759), beside its replay state; a
  // call too, so read in the `try` and `null` in the degraded shape only when
  // it is itself what threw, or the replay read before it did.
  let pause: PauseState | null = null;

  try {
    // The read `handleTick`'s replay guard makes (#1324), taken at the press.
    replay = self.controller.getReplayState();
    pause = self.controller.getPauseState();

    const telemetry = self.latestTelemetry;
    const positions = getLiveRacePositions();
    const sessionType = getSessionType();

    return buildSimState({
      telemetry,
      replay,
      pause,
      fuel: {
        windowLaps: FUEL_LAPS_LEFT_WINDOW_LAPS,
        // `handleTick`'s own branch, on the session type its accessor resolves.
        session: resolveFuelSessionBranch(sessionType),
        stats: fuelLapsLeftStats(self),
        tracker: self.fuelLaps,
        getMarginLaps: self.getFuelLapsLeftMarginLaps,
        // The expression `handleTick` hands `diffFuelLapsLeft`, over the same
        // canonical order (`resolveCanonicalOrder`, read here through its
        // public accessor) and the expired-clock state the latest tick left:
        // `diffFuelLapsLeft`'s confirmation count and `diffLeaderWhite`'s
        // post-expiry marker, read after the tick as the diff read them in
        // it, with the player's car index `handleTick` resolves from the same
        // session info. `positions` is null only without telemetry, where
        // there is no estimate to ask for.
        getLeaderFinish: (playerLapS) =>
          telemetry !== null && positions !== null
            ? fuelLeaderFinish(
                telemetry,
                positions,
                resolvePlayerCarIdx(self.controller.getSessionInfo() as Record<string, unknown> | null),
                state,
                playerLapS,
              )
            : UNKNOWN_LEADER_FINISH,
      },
      order: {
        positions,
        player: getLivePosition(),
        startingGrid: getStartingGridPosition(),
        raceFinish: getRaceFinishResult(telemetry?.SessionNum),
      },
      gaps: getLiveGaps(),
      trackGaps: getTrackGaps(),
      opponentFlags: getLiveOpponentFlags(),
      caution: {
        phase: getCautionPhase(),
        episode: getCautionEpisode(),
        lineup: getPaceLineup(),
        gap: getCautionGap(),
      },
      rollingStart: { formation: getRollingStartFormation() },
      session: {
        type: sessionType,
        trackDirection: getTrackDirection(),
        standingStart: getStandingStart(),
        pitActionsAllowed: isPitActionsAllowed(),
        damageRepairNeeded: isDamageRepairNeeded(),
        raceFinished: isRaceFinished(),
      },
      state,
      instance: flags,
      replayRecorder,
    });
  } catch (error) {
    return buildDegradedSimState({ state, instance: flags, replay, pause, replayRecorder }, error);
  }
}

/**
 * Reset the translator singleton and drop every {@link onTranslatorTick} listener.
 * @internal Exported for test isolation only.
 */
export function _resetSimEventsIracing(): void {
  if (instance) {
    try {
      instance.controller.unsubscribe(SUBSCRIPTION_ID);
    } catch {
      // Ignore — controller may be in a weird state in tests.
    }

    try {
      instance.replayRecorder?.stop();
    } catch {
      // Ignore, for the same reason.
    }

    try {
      instance.removePauseListener();
    } catch {
      // Ignore, for the same reason.
    }
  }

  instance = null;
  tickListeners.clear();
}

// ── Internals ──────────────────────────────────────────────────────────────

/**
 * The translator's pause listener (issue #1759): publishes the controller's
 * pause edge as `sim.pauseChanged`, on change only. Not a tick stage: the
 * controller tells it from its own poll, a resume before the subscribers hear
 * the advancing tick and a pause before that poll's re-delivery, so the
 * envelope's telemetry is the translator's latest tick, and its timestamp the
 * moment the controller decided the edge. The latest tick is `null` only
 * before the translator has seen one since it started or since a disconnect,
 * where no pause can be decided in practice (the rule needs a read first);
 * the edge is published anyway, since a pause consumer that missed one would
 * stay silent, or loud, until the next.
 */
function publishPauseChange(self: TranslatorInstance, paused: boolean, atMs: number): void {
  if (paused === self.simPaused) return;

  const from = self.simPaused;

  self.simPaused = paused;
  publish(self, { event: "sim.pauseChanged", data: { from, to: paused } }, self.latestTelemetry, atMs);
}

/**
 * Publish teardown edges for every active-state subsystem, releasing any
 * consumer that holds a loop or a latched mode until it sees a closing edge.
 *
 * Called from all three state-wiping paths — disconnect, session change, and
 * entering replay. It is one function rather than three copies because the
 * failure it prevents is silent: a subsystem wired into two of the three
 * sites leaves its loop running on the third, and nothing type-checks the
 * omission. **Add a new teardown here, once.**
 *
 * Must run BEFORE the wipe. Afterwards the state already reads inactive, the
 * edge is gone, and the emit is skipped.
 *
 * Published via the live envelope shape so consumers need no separate
 * disconnect code path.
 */
function publishActiveStateTeardown(self: TranslatorInstance, telemetry: TelemetryData): void {
  const now = Date.now();

  // Radar's tick loop runs until it sees a `radar.changed → clear`.
  if (self.state.radarState !== "clear") {
    publish(self, { event: "radar.changed", data: { from: self.state.radarState, to: "clear" } }, telemetry, now);
  }

  // The pit-road speeding cue's tick loop runs until it sees `ended` (issue
  // #912). A missed edge here leaves audio looping over a live race.
  if (self.state.pitSpeedingActive) {
    self.state.pitSpeedingActive = false;
    self.state.pitSpeedingUnderLimitSince = 0;
    publish(self, { event: "pitSpeeding.ended", data: {} }, telemetry, now);
  }

  // The rejoin lines end on `traffic.rejoinTowed` (issue #1113): a stop wiped
  // here — the driver leaving the car for the garage, which the replay guard
  // swallows before the rejoin detector could see it, a session change, the
  // sim going away — is a stop taken off the track, and a line in flight about
  // it would otherwise play on. The episode is reset first, as the speeding
  // cue's flag is, so nothing after this on the tick can publish about it.
  if (self.state.trafficRejoin.active) {
    Object.assign(self.state.trafficRejoin, createTrafficRejoinState());
    publish(self, { event: "traffic.rejoinTowed", data: {} }, telemetry, now);
  }

  // A pit exit wiped here ends as one the detector ends does (issue #1113):
  // `traffic.pitExitEnded` drops a line about it still waiting for the radio.
  // Reset first, for the same reason as the stop above.
  if (self.state.trafficPitExit.active) {
    Object.assign(self.state.trafficPitExit, createTrafficPitExitState());
    publish(self, { event: "traffic.pitExitEnded", data: {} }, telemetry, now);
  }

  // An incident still settling when the driver leaves the car, whose ticks the
  // replay guard swallows, or when the session ends, is never announced; it did
  // happen, so whoever counts incidents is told (issue #1883).
  const incident = pendingIncident(self.state.incidents);

  if (incident !== null) {
    dropPendingIncident(self.state.incidents);
    publish(self, { event: "incident.unannounced", data: incident }, telemetry, now);
  }
}

function handleDisconnect(self: TranslatorInstance): void {
  // Dropped ahead of the teardown, so a consumer can tell its closing edges
  // from live ones: the spotter must not say "Clear." for a sim that is gone
  // (issue #1890).
  const lastTelemetry = self.latestTelemetry;
  self.latestTelemetry = null;

  if (lastTelemetry !== null) {
    publishActiveStateTeardown(self, lastTelemetry);
  }

  // Fresh state so reconnect seeds cleanly. This is also where the last stop's
  // tire temperatures end (issue #254): they outlive a replay visit and a
  // session change, but not the sim going away.
  self.state = createInitialState();
  self.stateMoment = null;
  // The order belongs to the telemetry just dropped (#711), and so do the
  // line-progress steps' readings (issues #1682, #1742).
  self.canonicalOrderMemo = null;
  self.progressReadings = null;
  self.pitSpeedLimitMps = 0;
  self.pitSpeedLimitKey = "";
  self.sessionIdentity = createSessionIdentityBaseline();
  // The values' last answers belong to the session that just ended (#1559).
  self.lastValues.clear();
  // `driver.firstOnTrack` seeding is reset only here (not on session change)
  // so a mid-drive reconnect seeds silently and doesn't synthesize a welcome.
  // Session-change resets clear only `firstOnTrackFired` — see
  // `resetPerSessionState`.
  self.firstOnTrackSeeded = false;
  self.firstOnTrackFired = false;
  // Re-arm the fresh-connect session.changed synthesis so a reconnect into a
  // session re-checks the SessionState gate (issues #568, #668). The replay
  // skip log marker re-arms with it — a reconnect is a new episode (#908).
  self.freshConnectFireChecked = false;
  self.freshConnectReplaySkipLogged = false;
  // The fuel lap history survives replays and session changes, but a
  // disconnect means the sim is gone — reset it fully so a later reconnect
  // seeds cleanly (issue #465).
  self.fuelLaps = createFuelLapTracker();
  // The learned pit-lane landmarks (issue #1112) are reloaded from the store
  // on the first live tick after a reconnect.
  self.pitLaneLearner = createPitLaneLandmarkLearner();
  // The next connection may be at another track.
  self.pitZone = createPitZoneMemory();
  self.pitEntryPace = createPitEntryPaceMemory();
  self.pitLaneTrackMemo = null;
  self.fuelHistoryMemo = null;
}

/**
 * Wipe `TranslatorState` for a replay-mode transition (both edges — entering
 * and leaving replay), preserving the checkered-deferral cluster (issue
 * #771) and the standing-start countdown cluster (issue #829): a checkered
 * held for the player's S/F crossing must survive a replay glance
 * mid-deferral, or the callout is silently lost — the flag diff's post-wipe
 * re-seed sees the `Checkered` bit already set and never re-emits — and the
 * pre-guard countdown keeps counting through garage/replay views, so a wipe
 * would re-seed its ceiling lower and drop a mark at the flip boundary. The
 * flag seed deliberately leaves these fields alone. A genuine session change
 * still clears them (`resetPerSessionState` wipes without preservation), so
 * neither cluster can leak into the next session — with one exception, the
 * last stop's tire temperatures (issue #254), which that wipe carries over
 * too. The replay recorders' state is not here: it is the replay recorder's
 * own (`replay-recorder.ts`, issue #1468), with resets of its own.
 */
function wipeStateForReplay(self: TranslatorInstance): void {
  const preservedAcrossReplay = {
    // The checkered deferral, the two-stage white and the sticky final-lap
    // marker (issues #771, #772, #880): which part, and why, is
    // `resetFlagsForReplay`'s (issue #1773, under #1588's convention).
    flags: resetFlagsForReplay(self.state.flags),
    // The standing-start countdown cluster (issue #829): the countdown runs
    // PRE-guard and keeps counting while the user sits in the garage (a
    // replay-mode view), so both replay edges must leave it alone — a
    // re-seed at the flip would lower the ceiling and silently drop a mark
    // right at the boundary. The countdown's own window-exit reset (and
    // `resetPerSessionState`) still clears it at the real end of the window.
    startCountdownCeiling: self.state.startCountdownCeiling,
    startCountdownFired: self.state.startCountdownFired,
    startCountdownObserved: self.state.startCountdownObserved,
    // The laps-of-fuel-left announce state (issue #838): the previous fuel
    // level, the announce floor and the enough-fuel reassurance latch (issue
    // #880) survive the glance, the sampling baselines and the expired-clock
    // count (issue #1405) re-seed; which part, and why, is
    // `resetFuelCalloutBaselines`' (issue #1405, under #1588's convention).
    fuelCallout: resetFuelCalloutBaselines(self.state.fuelCallout),
    // The race distance (issue #1974): which marks have passed and whether
    // halfway was published, by `resetRaceDistanceForReplay`.
    raceDistance: resetRaceDistanceForReplay(self.state.raceDistance),
    // The opponent-pit episode state (issue #622): glancing at the incident
    // replay mid-caution-pit-train must not reset the count of calls made in
    // the window or the per-car cooldowns — the wipe would make cars still
    // streaming into the pits re-announce after their wave was already
    // called (issue #1995). Which part, and
    // why, is `resetOpponentPitForReplay`'s (issue #1926, under #1588's
    // convention). The pit-place tracker it reads (`carPitPlace`) is not
    // kept: it deliberately re-seeds — replay-timeline surface values are
    // meaningless.
    opponentPit: resetOpponentPitForReplay(self.state.opponentPit),
    // The opponent-flag episode state (issue #936) — the #622
    // rationale, verbatim-adapted: glancing at the replay mid-burst must not
    // reset the aggregation window, the once-per-episode aggregate flag, the
    // per-(car, flag) episode latch, or the per-(car, flag) cooldowns — the
    // wipe would make cars whose flags the aggregate already covered
    // re-announce individually, and a car whose flag cooldown hasn't expired
    // would re-announce the same episode. `opponentFlagBits` /
    // `opponentFlagsInitialized` / `opponentFlagSeededAt` /
    // `opponentFlagHeldSinceAt` / `opponentFlagEffectiveMask` deliberately
    // re-seed — replay-timeline bit
    // and hold-timer values are meaningless (see `opponentFlagEffectiveMask`'s
    // JSDoc in `state.ts` for why the effective-mask baseline must re-seed in
    // lockstep with the raw-bit baseline rather than being preserved here).
    // `opponentFlagHeldBackLoggedMask` (#1273) re-seeds too: it is a logging
    // latch, and the worst a wipe can do is repeat one debug line.
    opponentFlagAnnouncedMask: self.state.opponentFlagAnnouncedMask,
    opponentFlagCooldownUntil: self.state.opponentFlagCooldownUntil,
    opponentFlagRecentEntries: self.state.opponentFlagRecentEntries,
    opponentFlagAggregateAnnounced: self.state.opponentFlagAggregateAnnounced,
    // The leader's white-flag once-per-race latch (issue #936) is STICKY,
    // the same shape as `playerFinalLapStarted` above: a replay glance
    // mid-final-lap must not replay the announcement. `leaderWhitePostExpiryCrossed`
    // rides along with the same lifetime — it's the literal first-crossing
    // guard, and losing it at a replay flip would re-arm a timed race's
    // checkered crossing to fire as if it were the still-unseen white. The
    // three baseline fields (`leaderWhiteLastLeaderIdx` / `Lap` /
    // `LapsRemainEx`) deliberately re-seed — replay-timeline leader/lap-count
    // values are as meaningless as the opponent-flag bits baseline (see that
    // field's JSDoc in state.ts).
    leaderWhiteFired: self.state.leaderWhiteFired,
    leaderWhitePostExpiryCrossed: self.state.leaderWhitePostExpiryCrossed,
    // The caution episode's phase (issue #1127): a replay glance mid-caution
    // must not make the next tick re-report a moment the episode is already
    // past — most visibly the pickup, which would repeat the whole "we've
    // caught the pace car, you're restarting Nth" call. The caution diff's own
    // seed leaves this field alone for the same reason — with one exception it
    // owns: a phase the flags CONTRADICT is expired there, so a caution that
    // ended during the glance can't survive as a latch into the tick where
    // `diffStartLights` reads it (see `diff/caution.ts`). Its two
    // baselines (`cautionLastFlags` / `cautionLeaderLapCompleted`) are
    // pointedly NOT preserved — replay-timeline flag bits and lap counters are
    // as meaningless as the opponent-flag bits baseline above, and both
    // re-seed from the first tick back, which is exactly right.
    cautionPhase: self.state.cautionPhase,
    // Whether the leader is still to catch the pace car in this caution (issue
    // #1170) rides with the phase: a glance must neither lose the call nor
    // repeat it. The phase's expiry on the seed ends it too. The pace car's
    // last LIVE surface rides along, so one that came out during the glance
    // still starts the wait on the first tick back.
    leaderCatch: self.state.leaderCatch,
    cautionPaceCarSurface: self.state.cautionPaceCarSurface,
    // The episode's identity and first follow car (issue #1286) live and die
    // with the phase, so they ride with it.
    cautionEpisodeId: self.state.cautionEpisodeId,
    cautionFirstFollowCarIdx: self.state.cautionFirstFollowCarIdx,
    // What catch-up keeps (issue #1168): six fields, and nothing else of it.
    //
    // With the phase, the drive-round latch: a car waved round to the tail
    // that has taken its slot must not be silenced again by a glance, and one
    // still on its way round must not be told to "catch" a car a lap up the
    // road. And the pickup's timestamp: the settle window is the phase's, and
    // re-starting it on the way back would hold an open gap for ten seconds
    // for nothing.
    //
    // The pit stop: whether the player was on pit road at the last reading
    // and since when, and the pit-exit episode an exit opened — when, and
    // whether its one call has been made. These are facts about the live car,
    // and the rules that hang on them cannot be re-derived from the first
    // tick back: a driver who opens the replay from his stall and drives out
    // a second after closing it would otherwise be met as an ordinary
    // dropped-back car — no grace to get up to speed, the ahead-of-slot rule
    // back in force, reminders — and one who glances after the pit-exit call
    // would get it a second time. The baseline also has to ride through for
    // the diff's own first-sight rule: with none, the first reading back that
    // found him on pit road would count as a stop, and a blink there as an
    // exit. A session change clears all six with everything else
    // (`resetPerSessionState`), and a caution that ended during the glance
    // takes the latch, the timestamp and the pit-exit episode with it on the
    // first tick back; the baseline is not the caution's and stays.
    //
    // The ORDINARY episode (`cautionCatchUpFollowCarIdx` and below: the
    // dwell, a suspense and its candidate, the last call and the reminder
    // count) is pointedly NOT preserved — the machine is level-armed and
    // re-derives an open gap within one dwell of the first live tick back.
    // The accepted cost is exactly that a driver who had heard the first call
    // and up to both reminders for a gap hears a fresh first call for it, and
    // may be reminded again. Nor is what the latch has merely OBSERVED of a
    // drive-round still in progress (`cautionProcedureAwaySeen`, the in-place
    // clock): it is observed again from the first tick back, and until then
    // the car stays suppressed, which is the safe side.
    cautionProcedureJoined: self.state.cautionProcedureJoined,
    cautionCaughtAt: self.state.cautionCaughtAt,
    cautionCatchUpLastOnPitRoad: self.state.cautionCatchUpLastOnPitRoad,
    cautionCatchUpPitRoadSince: self.state.cautionCatchUpPitRoadSince,
    cautionCatchUpPitExitAt: self.state.cautionCatchUpPitExitAt,
    cautionCatchUpPitExitCalled: self.state.cautionCatchUpPitExitCalled,
    // The rolling-start formation's identity and first follow car (issue
    // #1167), for the episode's reason: a glance at the replay during the
    // formation is the same formation still running, and the callouts that
    // gate on it must not go quiet for the rest of it. The rolling-start
    // diff's seed, which the first tick back runs, closes a formation the
    // tick contradicts — one that ended during the glance — so it cannot
    // survive as a latch. Its baselines (`rollingStartInitialized`,
    // `lastInParadeLaps`, `rollingStartFollowCarIdx`) are pointedly NOT
    // preserved: the cue must not re-fire on the way back, and a change of the
    // car ahead is never announced across two timelines' lineups.
    startPaceCar: resetStartPaceCarForReplay(self.state.startPaceCar),
    rollingStartFormationId: self.state.rollingStartFormationId,
    rollingStartFirstFollowCarIdx: self.state.rollingStartFirstFollowCarIdx,
    // …and whether the one-to-green lap's position call is still owed, for
    // the same reason: a glance on the last caution lap must neither lose that
    // call nor repeat it. Its baseline (`cautionLastLapDistPct`) re-seeds.
    cautionCheckpointArmed: self.state.cautionCheckpointArmed,
    // The per-lap caution latch (issue #1127, R16) rides with the phase: the
    // lap that ends a caution completes seconds after the green, and a glance
    // at the replay in that window must not turn it back into a clean lap —
    // the whole point of the latch is that lap. The lap diff re-seeds its
    // counters on the way back and picks the latch up where it was. The pit
    // latch (issue #1163) rides on the same counter for the same reason: a
    // driver who pits, visits the garage (replay-mode ticks) and drives out
    // completes the lap that went into the pits on the way out, and its
    // `lap.completed` must still say so.
    lapLatchLap: self.state.lapLatchLap,
    lapCautionSeen: self.state.lapCautionSeen,
    lapCompletedWasCaution: self.state.lapCompletedWasCaution,
    lapPitLatch: self.state.lapPitLatch,
    lapCompletedPit: self.state.lapCompletedPit,
    // The fastest lap of the race (issue #1571): the record and its first-seed
    // mark survive the glance, the rest re-seeds; which part, and why, is
    // `resetFastestLapBaselines`' (issue #1588).
    fastestLap: resetFastestLapBaselines(self.state.fastestLap),
    // The sector timer's completed laps (issue #1572) are facts about laps
    // already run, so they survive the glance; the laps in progress, the
    // previous readings and the targets do not (`resetSectorTimesForReplay`).
    sectorTimes: resetSectorTimesForReplay(self.state.sectorTimes),
    // The car being in its box, or just out of it (issue #1993), so a driver
    // who pulls away as a replay closes is still reminded of the limiter; the
    // other limiter readings re-seed (`resetLimiterWarningsForReplay`).
    limiterWarnings: resetLimiterWarningsForReplay(self.state.limiterWarnings),
    // The player's pit-stop window (issue #1756): a stop keeps its window
    // while the driver is away from the car, in the garage or watching a
    // replay through a long repair, so its entry, its `reachedPitRoad` latch
    // and its rejoin edge survive the stretch, the #771 precedent for a pending
    // one-shot; which part, and why, is `resetPitStopPositionForReplay`'s. The
    // wipe below recreates the order's memory of the cars it holds at their
    // last known score, so an open window first leaves those cars out of its
    // car-by-car count, and recreates the pit-place tracker, so it records
    // where each entry car was last seen first, to tell a car towed to its
    // stall during the stretch from one that drove in
    // (`keepPitStopPositionAcrossReplay`).
    pitStopPosition: keepPitStopPositionAcrossReplay(
      self.state.pitStopPosition,
      self.state.positionFrozen,
      self.state.carPitPlace,
      self.pitStopPositionLogger,
    ),
    // The gap diff's restart mark (issue #1171) is the one piece of gap state
    // kept: it is a point in the live race's distance, one lap past where the
    // player was when the caution ended, and the lap up to it is kept out of
    // the lap history and has its threshold call held to the movement gate, as
    // the opening lap is. The opening lap itself survives a glance because it
    // is read from telemetry; without this the restart lap would not, and its
    // strung-out gaps would be recorded and called as ordinary racing. A
    // caution still out on the way back overwrites it on the first tick.
    gapRestartMark: self.state.gapRestartMark,
    // The race-end latch and the result it captured (issue #1278): once the
    // driver has taken the checkered flag their race is over, and leaving the
    // car or opening the replay (both replay-mode ticks) must not undo that —
    // a wiped latch put Session Info back on the moving cool-down order and
    // re-armed `race.finished`. Both still clear on a real session change.
    raceFinishedFired: self.state.raceFinishedFired,
    raceFinish: self.state.raceFinish,
    // The last stop's tire temperatures (issue #254): a garage visit is
    // replay-mode ticks, and the garage is exactly where the reading is wanted
    // — a driver tuning pressures and camber against the run just driven. The
    // run a reading is taken from (`tireTempsOnCircuit`) is pointedly NOT
    // preserved: leaving the car ends it, which is what makes the "Drive"
    // placement after the garage leave this reading alone. A saved replay is
    // the one replay that must not keep it; the guard in `handleTick` clears
    // it there.
    lastStopTireTemps: self.state.lastStopTireTemps,
    // The approaching-traffic arrival model (issue #1113): its reference
    // curves are kept, each car's measured progress is not. Which part, and
    // why, is `resetTrafficArrivalMotion`'s. A session change and a disconnect
    // still recreate it whole.
    trafficArrival: resetTrafficArrivalMotion(self.state.trafficArrival),
    // The cars around the player (issue #1981): each car's approach is kept,
    // the measurements are not (`resetRoadCarsForReplay`).
    roadCars: resetRoadCarsForReplay(self.state.roadCars),
    // The faster-class cars already called (issue #1119).
    fasterClass: { ...self.state.fasterClass, backFromReplay: true },
    // The incidents on the road (issue #1978): kept whole, so one already
    // published stays published. The diff sees the gap in its ticks itself.
    incidentAhead: self.state.incidentAhead,
    // The detectors' slices (`trafficRejoin`, `trafficPitExit`) are
    // deliberately not here: each episode is wiped whole and re-seeds from the
    // first tick back, for the reasons on `TrafficRejoinState` and
    // `TrafficPitExitState` in `state.ts`.
  };

  self.state = createInitialState();
  Object.assign(self.state, preservedAcrossReplay);
}

/**
 * Wipe per-session state on a `SessionNum` change (issue #564). The Race
 * Engineer's "everything is in session context" model: practice, qualifying,
 * and race each get a fresh slate for callouts that should fire once per
 * session (session-start, fuel thresholds, incident counters, …).
 *
 * Calls `publishActiveStateTeardown` before wiping state, so every latched
 * subsystem gets its closing edge — without it the post-wipe state already
 * reads inactive, the edge is gone and the emit is skipped, leaving a
 * downstream engine mid-loop indefinitely. **A new teardown is added in that
 * helper, once — not here**, which is the whole reason it exists.
 *
 * The lifecycle diff's baselines (`lifecycleInitialized`, `lastSessionNum`,
 * `lastEngineRunning`, `lastLap`) are preserved across the wipe. Without
 * that, the reset would put `lifecycleInitialized = false`, the next
 * `diffLifecycle` call this same tick would silently re-seed
 * `lastEngineRunning` against the still-running engine and synthesize a
 * spurious `engine.startup`. `session.changed` is published directly from
 * `handleTick` (it can't rely on `state` surviving the replay-mode wipe), but
 * we still preserve `lastSessionNum` here so handleTick can use it as a
 * dedup signal on non-replay session-change ticks.
 *
 * `firstOnTrackSeeded` stays `true`; only `firstOnTrackFired` clears. Re-
 * seeding would silently mark fired = true if the driver is already on track
 * at the transition and swallow the very fire we want.
 *
 * The last stop's tire temperatures (`lastStopTireTemps`, issue #254) are
 * carried over as well — the one reading here that is not per-session: a
 * practice stop's temperatures are what a driver sets the car up from before
 * qualifying. The next reading replaces them, and a disconnect clears them.
 * The run a reading is taken from (`tireTempsOnCircuit`) rides along: a
 * session that ends with the car on track takes the driver out of it on the
 * very tick `SessionNum` changes, or soon after, and the leaving-the-car read
 * further down `handleTick` needs the run to still be there. The sim does not
 * swap the values for a fresh set's at a session change — the 2026-10-11 tow
 * capture starts its race on the values the previous session left — so what
 * that read finds is the run's own refresh, or nothing.
 *
 * Track-level instance fields (`pitSpeedLimitMps` / `pitSpeedLimitKey`) self-
 * invalidate via `resolvePitSpeedLimit`'s `${TrackID}|${SessionNum}` cache key
 * and need no reset here.
 */
function resetPerSessionState(self: TranslatorInstance, telemetry: TelemetryData): void {
  publishActiveStateTeardown(self, telemetry);

  const preservedLifecycle = {
    lifecycleInitialized: self.state.lifecycleInitialized,
    lastSessionNum: self.state.lastSessionNum,
    lastEngineRunning: self.state.lastEngineRunning,
    lastLap: self.state.lastLap,
  };
  const preservedAcrossSessions = {
    lastStopTireTemps: self.state.lastStopTireTemps,
    tireTempsOnCircuit: self.state.tireTempsOnCircuit,
  };

  self.state = createInitialState();
  Object.assign(self.state, preservedLifecycle, preservedAcrossSessions);

  self.firstOnTrackFired = false;
  // A value's last answer is the old session's; the new one starts from the
  // absent-session-info answers (#1559, decision 3).
  self.lastValues.clear();

  // Fuel lap history (issue #465): don't wipe here — the previous session's
  // consumption stays readable while the driver sits in the garage planning
  // fuel. `diffFuelLaps` executes the wipe on the first live-in-car tick of
  // the new session.
  self.fuelLaps.pendingSessionWipe = true;

  // The learned pit-lane landmarks (issue #1112): emptied, so the first live
  // tick of the new session loads them again from the store — its current
  // section, including its unwritten samples — whether or not the track
  // changed.
  self.pitLaneLearner = createPitLaneLandmarkLearner();
  self.pitLaneTrackMemo = null;
  self.fuelHistoryMemo = null;
}

/**
 * `driver.firstOnTrack` detection — issue #542.
 *
 * Runs on EVERY tick, including replay-mode ticks, BEFORE the replay guard
 * in `handleTick`. "Live on track" is `IsOnTrack` outside a replay — true
 * only when the driver is genuinely in the car, not watching a replay or
 * sitting in the session menu (where iRacing reports `IsReplayPlaying: true`
 * and `IsOnTrack: false`). `inReplay` is the controller's debounced replay
 * state (#1324), the same read as the guard's, so a seek's `IsReplayPlaying`
 * blip is not a drive-out and a real one fires once the grace has run.
 *
 * The first tick after connect seeds `firstOnTrackFired` to the current
 * live-on-track value: a plugin that connects mid-drive seeds `true` and
 * stays silent (not the driver's first on-track moment), while a connect in
 * the garage / replay seeds `false` and fires on the genuine transition.
 * Tracking lives on the instance (not `TranslatorState`) so the replay
 * guard's per-tick resets can't re-run the seed and swallow the event.
 *
 * A pre-guard step (#1559): it emits through `emitNow`, the step boundary's
 * buffer, which publishes when the step returns.
 */
function diffFirstOnTrack(
  self: TranslatorInstance,
  telemetry: TelemetryData,
  inReplay: boolean,
  emitNow: EmitFn<"driver.firstOnTrack">,
): void {
  const liveOnTrack = (telemetry.IsOnTrack ?? false) && !inReplay;

  if (!self.firstOnTrackSeeded) {
    self.firstOnTrackSeeded = true;
    self.firstOnTrackFired = liveOnTrack;

    return;
  }

  if (!self.firstOnTrackFired && liveOnTrack) {
    self.firstOnTrackFired = true;
    emitNow({ event: "driver.firstOnTrack", data: {} });
  }
}

function handleTick(self: TranslatorInstance, telemetry: TelemetryData): void {
  // Session-change detection + reset (issues #564, #568). Runs on every tick
  // — including replay ticks — because iRacing's between-session transition
  // commonly passes through replay-mode ticks (waiting for the next session
  // to load). Using the instance-level `sessionIdentity` baseline (not
  // `state.lastSessionNum`) means the tracker survives the replay guard's
  // per-tick state wipes that would otherwise null out the comparison
  // baseline and let the transition slip past. The reset wipes `state` and
  // clears `firstOnTrackFired` so the `driver.firstOnTrack` event (published
  // once per session; no catalog scenario consumes it today) re-fires on the
  // next live-on-track tick. `session.changed` is published from here
  // directly (not via diffLifecycle's `emit` aggregator) so the event reaches
  // subscribers even when the replay state wipe later this tick destroys
  // `state.lastSessionNum` — the race-start callout (issue #568) depends on
  // this.
  //
  // Issue #604: both pre-guard `session.changed` paths (the fresh-connect
  // synthesis below and the SessionNum-delta block after it) are
  // additionally gated on `!isReplayOnlySession(sessionInfo)`. The
  // discriminator is iRacing's own `WeekendInfo.SimMode` — `"replay"` while
  // the user is in the replay UI, `"full"` while live. It does NOT flip
  // during the brief `IsReplayPlaying` flicker between live sessions, so the
  // #568 path is preserved while replay-only scrubbing / standalone replay
  // viewing stays silent.
  //
  // Issue #1509: "a different session" means a different
  // `(SubSessionID, SessionNum)` pair, not only a different `SessionNum` —
  // see the identity check below, whose rule is `session-identity.ts`.
  const currentSessionNum = telemetry.SessionNum ?? null;
  // The ONE "in a replay" answer for this tick (issue #1324): the controller's
  // debounced replay state, stepped before this callback ran. It holds for
  // `REPLAY_EXIT_GRACE_MS` after the last `IsReplayPlaying: true` tick, so
  // the ~300 ms false blip after every replay seek is not a trip to live, and
  // it is true throughout a saved replay (`SimMode === "replay"`), whatever
  // the flag reads. The live-view edges, the guard below and
  // `diffFirstOnTrack` read it; the `session.changed` paths and
  // `diffStartCountdown` deliberately do not gate on the replay view at all
  // (#568, #829) and read only the `SimMode` discriminator, as before. The
  // replay recorders read the same state in their own subscriber, a moment
  // after this callback (`replay-recorder.ts`, issue #1468).
  const replayState = self.controller.getReplayState();
  const inReplay = replayState.inReplay;
  // The guard's entry edge, decided once for the whole tick: the live-view
  // leave below, the leaving-the-car tire read and the guard's entry branch
  // all read this one value, so the edge and the teardown cannot disagree.
  const enteringReplay = inReplay && !self.lastTickInReplay;

  // The live car view left the screen (issue #1759): a replay opened, a saved
  // replay loaded, or the driver out of the car, all of which iRacing reports
  // through `IsReplayPlaying`. Published FIRST in the tick, before every other
  // event of it: the pre-guard `session.changed` (and the teardown a session
  // change runs ahead of it), the start countdown, and the guard's entry
  // teardown. A line those fire on this tick then queues after the scenario
  // engine's live-view clear and plays, as any line fired outside the car
  // does; and whatever reacts to the teardown's closing edges (the spotter at
  // the radar's `clear`) already knows the view was left. Once per entry: a
  // frame that throws below leaves the guard's entry to the next tick, which
  // must not announce the leave a second time (`liveViewLeft`).
  if (enteringReplay && !self.liveViewLeft) {
    self.liveViewLeft = true;
    publish(self, { event: "sim.liveViewChanged", data: { from: false, to: true } }, telemetry, Date.now());
  }

  // Issue #908: a non-replay-only tick ends the replay episode for the skip
  // log in the fresh-connect gate below, so a later replay episode logs
  // again. Checked ahead of the gate — a tick without SessionNum never
  // enters it but still ends the episode — and only while the marker is
  // set, so the session-info read isn't added to every tick.
  if (
    self.freshConnectReplaySkipLogged &&
    !isReplayOnlySession(self.controller.getSessionInfo() as Record<string, unknown> | null)
  ) {
    self.freshConnectReplaySkipLogged = false;
  }

  // Fresh-connect session.changed synthesis (issues #568, #668). On the first
  // tick after connect (or reconnect) that satisfies the gating conditions,
  // synthesize a `session.changed { from: -1, to: SessionNum }` so the
  // callouts keyed off `session.changed` fire when the plugin lands directly
  // in a session (no prior session to drive a real delta). Two consumers with
  // different SessionState gates by classified session type:
  //   - race (#568): fire pre-green only (GetInCar/Warmup/ParadeLaps). A race
  //     at/after green is a mid-race reconnect — too late to brief the grid,
  //     so we latch silently.
  //   - practice/qualifying (#668): fire pre-green OR during green (Racing).
  //     These sessions sit in `Racing` their entire green period and
  //     connecting mid-session is the normal case (e.g. a lone-qualify driver
  //     in the garage) — the conditions brief is exactly what the driver wants
  //     on connect. A non-race session winding down (Checkered/CoolDown) makes
  //     the brief pointless, so we latch silently there.
  // Resolution latches the check — `SessionState.Invalid` (telemetry still
  // settling) keeps it open. Runs BEFORE the delta check below so the latch is
  // set before a real delta could trigger on a later tick.
  if (!self.freshConnectFireChecked && currentSessionNum !== null) {
    const sessionInfo = self.controller.getSessionInfo() as Record<string, unknown> | null;

    // Issue #604: skip the synthesis (and don't latch) while the user is
    // watching a replay. The session YAML's `SimMode` distinguishes replay
    // viewing from a live session that's transiently in replay mode during
    // a qual → race transition — see `isReplayOnlySession`. Without this,
    // connecting while a saved race replay is open synthesizes a
    // session.changed { from: -1, to: N } and the briefing callout briefs a
    // session the user isn't actually in.
    if (isReplayOnlySession(sessionInfo)) {
      // Don't latch — a later live tick (e.g. user exits the replay UI) re-
      // evaluates and can still fire the synthesis. Log once per replay
      // episode, not per evaluated tick (issue #908) — the held replay state
      // is not an event.
      if (!self.freshConnectReplaySkipLogged) {
        self.freshConnectReplaySkipLogged = true;
        self.logger.info(
          `Fresh-connect session.changed: skipped (replay-only session, SessionNum=${currentSessionNum})`,
        );
      }
    } else {
      // Capture the RAW session type first. `classifySessionType("")` returns
      // "race" (its safe default), so classifying before the session YAML has
      // loaded would misread a not-yet-known session as race and could fire a
      // false synthetic session.changed. Only classify once the raw value is
      // non-empty; an empty raw value keeps the latch open (same as
      // SessionState.Invalid) so we wait for session info to settle.
      const rawSessionType = resolveSessionType(sessionInfo, telemetry);
      const sessionType = rawSessionType ? classifySessionType(rawSessionType) : undefined;
      const rawState = typeof telemetry.SessionState === "number" ? telemetry.SessionState : SessionState.Invalid;
      const isPreGreen =
        rawState === SessionState.GetInCar || rawState === SessionState.Warmup || rawState === SessionState.ParadeLaps;
      const isRacing = rawState === SessionState.Racing;
      const isWindingDown = rawState === SessionState.Checkered || rawState === SessionState.CoolDown;

      // Race sessions fire pre-green only; practice/qualifying also fire during
      // green (Racing) because that's their normal connect-in state.
      const shouldFire = sessionType !== undefined && (isPreGreen || (sessionType !== "race" && isRacing));
      // Disqualifying states that latch the check silently: a race mid-session
      // reconnect (race + Racing), or any session winding down (Checkered/
      // CoolDown) where briefing is pointless regardless of session type.
      const isTooLate = (sessionType === "race" && isRacing) || isWindingDown;

      if (sessionType === undefined) {
        // Raw session type not known yet (session YAML still loading). Keep the
        // latch open — don't classify or fire until we have a real value.
      } else if (shouldFire) {
        self.logger.info(
          `Fresh-connect session.changed: firing synthetic (sessionType="${sessionType}", SessionNum=${currentSessionNum}, SessionState=${rawState})`,
        );
        publish(self, { event: "session.changed", data: { from: -1, to: currentSessionNum } }, telemetry, Date.now());
        self.freshConnectFireChecked = true;
      } else if (isTooLate) {
        // Too late to brief: race mid-session reconnect, or a non-race session
        // winding down. Latch silently.
        self.logger.info(
          `Fresh-connect session.changed: skipped (too late to brief, sessionType="${sessionType}", SessionState=${rawState}, SessionNum=${currentSessionNum})`,
        );
        self.freshConnectFireChecked = true;
      }
      // SessionState.Invalid (or any unknown value): keep waiting. Telemetry
      // may still be settling on the first ticks after connect.
    }
  }

  // Issue #604: any update that touches the SessionNum delta path must check
  // for replay-only first. When the user scrubs across a session boundary in
  // the replay UI, `currentSessionNum` flips to the scrubbed-to value — we
  // must NOT publish session.changed (that would brief a race they're not in)
  // AND we must NOT advance the identity baseline (otherwise exiting back to
  // live would emit a phantom session.changed measured against the scrubbed
  // value rather than the last live SessionNum). The `SimMode` field is
  // unaffected by the brief `IsReplayPlaying` flicker during a live
  // qual → race transition, so the #568 path stays intact.
  //
  // Issue #1509: the session identity is `(SubSessionID, SessionNum)`. An
  // official race's registration practice and the race event's own practice
  // are both `SessionNum 0` on one live connection, so only the subsession
  // tells them apart. Both rules, and what a tick without a readable
  // `SubSessionID` does, are `session-identity.ts`'s, shared with the replay
  // recorder; the reading changes nothing, and the baseline advances only
  // after the publish below.
  const identity = readSessionIdentity(
    self.sessionIdentity,
    telemetry,
    () => self.controller.getSessionInfo() as Record<string, unknown> | null,
  );
  const replayOnlySession = identity.replayOnlySession;
  const change = identity.change;

  if (change !== null) {
    resetPerSessionState(self, telemetry);
    // Publish `session.changed` directly from the instance-level tracker so it
    // survives the replay-mode state wipe below (issue #568 follow-up). When
    // iRacing transitions between sessions through a replay-mode tick, the
    // wipe at `IsReplayPlaying === true` clears `state.lastSessionNum` and the
    // diffLifecycle path swallows the delta on the next non-replay tick (it
    // re-seeds via `lifecycleInitialized = false` instead of comparing). Bug
    // surface: race-start callout never fired through a qualifying → race
    // transition. Pre-setting `state.lastSessionNum` to the new value here
    // prevents `diffLifecycle` from double-emitting on the same tick when the
    // transition does NOT pass through replay mode.
    //
    // A subsession change keeps `SessionNum` as it is, so the event carries
    // `from === to` then (the spec's decision: no payload field, and not the
    // fresh-connect `-1`, which the #871 on-track gate would swallow).
    const subSessionNote = change.subSessionChanged
      ? `, SubSessionID ${change.previousSubSessionId} → ${change.subSessionId}`
      : "";
    self.logger.info(
      `session.changed: SessionNum ${change.previousSessionNum} → ${change.sessionNum}${subSessionNote} (IsReplayPlaying=${telemetry.IsReplayPlaying ?? false})`,
    );
    publish(
      self,
      { event: "session.changed", data: { from: change.previousSessionNum, to: change.sessionNum } },
      telemetry,
      Date.now(),
    );
    self.state.lastSessionNum = change.sessionNum;
  }

  self.sessionIdentity = advanceSessionIdentity(self.sessionIdentity, identity);

  // The steps of the tick (#1559). Everything above is the frame (decision 1):
  // it rewrites the state every step below reads and retries itself on a
  // throw, so it is not split. From here every call is a step, named by its
  // function and run through the step boundary, so a throw costs that step's
  // events for the tick and nothing else; `tick-steps.source.test.ts` checks
  // that no call below is made outside one. A pre-guard step publishes
  // directly, through `publishNow`, when it returns.
  const steps = self.steps;
  const publishNow = (ev: PendingEvent): void => publish(self, ev, telemetry, Date.now());

  // Standing-start numeric countdown (issue #829). Runs on every tick BEFORE
  // the replay guard: the countdown is the "get in the car" reminder, and
  // iRacing reports `IsReplayPlaying: true` while the user sits in the garage
  // / session screen / in-session replay view — exactly where the reminder
  // matters most. Gated on `!replayOnlySession` (the #604 `SimMode`
  // discriminator) so a standalone saved replay stays silent, and its state
  // is preserved by `wipeStateForReplay` so a garage↔car flip can neither
  // drop a boundary mark nor replay a spoken one. The gantry edges stay
  // post-guard (`diffStartLights` below) — out of the car at lights-out means
  // the start was missed, so "go, go, go" would be noise.
  if (!replayOnlySession) {
    steps.direct("diffStartCountdown", publishNow, (emitNow) =>
      diffStartCountdown(
        self.state,
        telemetry,
        self.controller.getSessionInfo() as Record<string, unknown> | null,
        emitNow,
      ),
    );
  }

  // `driver.firstOnTrack` is detected on every tick — including replay ticks
  // — so the genuine garage/replay → live-on-track transition is never
  // missed. Must run before the replay guard's early return below.
  steps.direct("diffFirstOnTrack", publishNow, (emitNow) => diffFirstOnTrack(self, telemetry, inReplay, emitNow));

  // The tire temperatures a run ends with (issue #254): iRacing refreshes them
  // on the very tick the driver leaves the car, and that tick is the first one
  // the guard below swallows — the garage is replay-mode ticks. So the reading
  // is taken here, on the guard's entry tick, while the values the car held on
  // the circuit are still in `state` to compare against; the entry wipe below
  // then drops them, which ends the run. Never in a saved replay, where the
  // guard clears the reading instead.
  if (enteringReplay && !replayState.replayOnlySession) {
    steps.run("readTireTempsLeavingCar", () => readTireTempsLeavingCar(self.state, telemetry));
  }

  // Suppress every semantic event while a replay is on screen. The
  // engineer voice should be quiet whenever the user isn't actively in
  // the car — replay scrubbing fires phantom flag transitions and pit
  // toggles as the timeline jumps, which would queue audio that has no
  // relationship to the live session. Mirrors the existing
  // disconnect-resets-state pattern so when replay ends the diff
  // modules' first-tick / off-track seed branches reseed cleanly. The
  // debounced state (#1324) makes the two edges below a real entry and a
  // real exit: they used to fire twice per seek, on the blip's first false
  // tick and again on the first true one after it, running every diff
  // against the replay telemetry in between. Past this point a tick is
  // live: not a replay tick, not inside the grace, and not a saved replay —
  // so no diff below needs a `SimMode` gate of its own.
  if (inReplay) {
    if (enteringReplay) {
      // The live view's leave is already on the bus, first in this tick
      // (issue #1759, above).
      //
      // Release every active-state subsystem before resetting state, so a
      // latched mode or a running tick loop gets its closing edge instead of
      // staying live through the replay. Mirrors `handleDisconnect()`.
      publishActiveStateTeardown(self, telemetry);

      wipeStateForReplay(self);
      self.lastTickInReplay = true;
      // Fuel lap history (issue #465): survives the wipe (it lives on the
      // instance), but telemetry will have jumped by the time live ticks
      // resume — a garage visit moves the car, fuel, and lap counter — so the
      // open segment must re-anchor as partial on the first tick back.
      self.fuelLaps.resumePartial = true;
    }

    // A saved replay is not a garage visit (issue #254): the last stop's tire
    // temperatures ride through the wipe above for the driver who steps out
    // of the car, but nothing a saved replay shows is the driver's own stop,
    // so there the reading is dropped — on every tick, not only the entry
    // edge, so a replay loaded while the guard already held clears it too.
    // None is ever taken there: no saved-replay tick gets past this return.
    if (replayState.replayOnlySession) {
      self.state.lastStopTireTemps = null;
    }

    // The replay order's progress (issue #1682): every car read through the
    // one line-progress reading against its replay memory, on every tick the
    // guard swallows, whether or not anyone reads the order, so the memory has
    // no gaps that depend on how often a dial renders. The translator's step,
    // not the replay recorder's (#1468): it feeds the canonical order, which
    // the translator owns. The readings are cleared first and paired with
    // this telemetry only once the step returns, so a throw leaves none.
    self.progressReadings = null;
    steps.run("stepReplayProgress", () => {
      const progress = stepReplayProgress(self.state.replayProgress, telemetry, steps.runUnit);

      if (progress !== null) self.progressReadings = { telemetry, source: "replay", progress };
    });
    // The step wrote the order's inputs: an order a pre-guard reader memoised
    // from this telemetry is stale (the memo's invariant, #711).
    self.canonicalOrderMemo = null;

    return;
  }

  // The live car view is back (issue #1759), published at the exit wipe and
  // ahead of the live batch below, so this tick's own live events follow it.
  // `handleDisconnect` leaves `liveViewLeft` set, so the first live tick after
  // a reconnect that lost a replay view publishes this too. Keyed on what the
  // bus was told rather than on the guard's state: the two part only when a
  // frame threw after the leave and before the guard's entry, and a leave
  // must still be answered then.
  if (self.liveViewLeft) {
    self.liveViewLeft = false;
    publish(self, { event: "sim.liveViewChanged", data: { from: true, to: false } }, telemetry, Date.now());
  }

  if (self.lastTickInReplay) {
    wipeStateForReplay(self);
    self.lastTickInReplay = false;
    // The replay's readings end with it (issue #1682); the pairing already
    // keeps them off this tick, and this keeps them from being held.
    self.progressReadings = null;
  }

  const now = Date.now();
  const pending: PendingEvent[] = [];
  const emit = (ev: PendingEvent): void => {
    pending.push(ev);
  };

  const sessionInfo = self.controller.getSessionInfo() as Record<string, unknown> | null;

  // The flush runs whatever happens below (#1559, decision 5): every step that
  // completed has its events published in call order, even when a throw
  // escapes the step boundaries (glue code between steps).
  try {
    handleLiveSteps(self, telemetry, sessionInfo, now, pending, emit);
  } finally {
    self.stateMoment = {};

    for (const p of pending) {
      publish(self, p, telemetry, now);
    }
  }
}

/**
 * The live half of a tick (#1559): every step past the replay guard, each run
 * through the step boundary, pushing its events into `pending`. A step that
 * throws is truncated out of `pending` and reported as `translator:<function>`;
 * the steps after it still run. A value a step hands on is resolved in its own
 * boundary and falls back as decision 3 of the #1559 spec says: to its last
 * value this session (`self.lastValues`), else to its resolver's answer for
 * absent session info; the canonical order and the stall visit have no
 * fallback, and their consumers are skipped for the tick.
 */
function handleLiveSteps(
  self: TranslatorInstance,
  telemetry: TelemetryData,
  sessionInfo: Record<string, unknown> | null,
  now: number,
  pending: PendingEvent[],
  emit: (ev: PendingEvent) => void,
): void {
  const steps = self.steps;
  const values = self.lastValues;
  // The live line progress (issue #1742, decision 1): every car's race
  // progress, read once through the one line-progress reading against its
  // live memory, before anything reads progress — the order's first live
  // reader (`resolvePlayerIsLeader`), the freeze, the standings and opponent
  // readers, the pair gap and the traces all read these readings. It has no
  // gate but the data (both per-car arrays; a non-finite `SessionTime` reads
  // every car uncorrected, which is the plain sum, and leaves no previous
  // tick), so its memory runs on through the ticks the trace step's gate
  // refuses. On a throw there are no readings, and every reader reads the
  // plain sum (`plainCarProgress`) through the same core. The pairing is
  // cleared first and written once the step returns, so a throw leaves none;
  // the step wrote the order's inputs, so an order a pre-guard reader
  // memoised from this telemetry is stale (the memo's invariant, #711).
  self.progressReadings = null;
  const liveReadings = steps.fallbackValue<ProgressReadings | null>("stepLiveProgress", null, () =>
    stepLiveProgress(self.state.liveProgress, telemetry, steps.runUnit),
  );

  if (liveReadings !== null) self.progressReadings = { telemetry, source: "live", progress: liveReadings };

  self.canonicalOrderMemo = null;
  const sessionType = steps.value("resolveSessionType", values, "", () => resolveSessionType(sessionInfo, telemetry));
  const isRaceSession = sessionType === "Race";
  // The type `diffFlags` reads: kept through a failed session-info read, so a
  // crossing under the white there still sets the final-lap marker (#1773).
  const flagsSessionType = steps.value("holdSessionType", values, sessionType, () =>
    holdSessionType(values, sessionType),
  );
  const playerCarIdx = steps.value("resolvePlayerCarIdx", values, -1, () => resolvePlayerCarIdx(sessionInfo));
  const pitSpeedLimitMps = steps.value("resolvePitSpeedLimit", values, self.pitSpeedLimitMps, () =>
    resolvePitSpeedLimit(self, sessionInfo, telemetry),
  );
  // The track length (issue #574): it measures how far a car has driven into
  // the pit approach zone (`diffPitApproach`, the pit-place tracker, #1728) and
  // powers the overtake diff's 10 m physical-gap gate, the pit-box count-in and
  // the gap diffs. Resolved here so the diffs stay out of session-info parsing;
  // `null` until the YAML has been parsed, which each reader treats as "no
  // distance data".
  const trackLengthMeters = steps.value("resolveTrackLengthMeters", values, self.state.trackLength.meters, () =>
    resolveTrackLengthMeters(self.state.trackLength, sessionInfo, telemetry),
  );
  // Track discipline drives the pit-entry signal in diffPitApproach (dirt ovals
  // fire on pit-road drive-in; everything else on a confirmed approach).
  const trackType = steps.value("resolveTrackType", values, TrackType.Unknown, () => resolveTrackType(sessionInfo));
  // Read once for the tick (#1559): `diffLaps`, the two opponent diffs,
  // `diffFastestLap` and `diffOvertakes` take the multi-class flag, and the two
  // opponent diffs, `diffFastestLap` and the two gap diffs the pace cars.
  const isMultiClass = steps.value<boolean | null>("resolveIsMultiClass", values, null, () =>
    resolveIsMultiClass(sessionInfo),
  );
  const paceCarIdx = steps.value<number | null>("resolvePaceCarIdx", values, null, () =>
    resolvePaceCarIdx(sessionInfo),
  );

  const paceCars = steps.value<ReadonlySet<number>>("resolvePaceCars", values, new Set(), () =>
    resolvePaceCars(sessionInfo),
  );
  // Which pace car the player follows at a multi-class rolling start, and
  // whether the green is held for his class: ahead of every diff that asks. A
  // throw hands on what the last tick knew, so it ends no start.
  const lastStart = self.state.startPaceCar;
  const startPaceCar = steps.fallbackValue(
    "stepStartPaceCar",
    lastStart.active ? { carIdx: lastStart.own.carIdx, droveOff: false, greenHeld: lastStart.held } : null,
    () => stepStartPaceCar(self.state.startPaceCar, telemetry, sessionInfo, playerCarIdx, trackLengthMeters),
  );

  // Diff modules. Their emits are flushed in call order at the end of the
  // tick, so a reorder of any diff call here (or above the guard), or a new
  // call handed `emit`, must update `TICK_ORDER` (`tick-order.ts`, issue
  // #1499); `tick-order.test.ts` fails until it does. The orders that matter are explained at each call.
  steps.live("diffLifecycle", pending, () => diffLifecycle(self.state, telemetry, emit));
  // Checkered deferral (issue #771): the leader guard on the winner grace
  // consumes the canonical live order (`.claude/rules/race-positions.md`),
  // falling back to the official position only when no live order exists —
  // the same read `getLivePosition()` serves between ticks (the freeze
  // tracking is updated further down this tick, so the anchors are at most
  // one tick stale here, which the leader check tolerates). Leader
  // resolution is gated on race sessions — the winner grace it feeds is
  // race-only, so non-race ticks skip the frozen-order computation.
  // Practice-like sessions (Practice / Testing — the shared `classifySession`
  // convention) are flagged so the checkered speaks immediately at the
  // raise there.
  //
  // Runs BEFORE `diffLaps` (issue #1278, PR #1280): the lap diff decides the
  // player's race finish from `checkeredTakenLap`, which this diff records
  // when its winner grace resolves the checkered at the player's crossing. The
  // crossing, the flag's rise and a synced standings row can share one tick,
  // and a lap emitted on that tick is never revisited — run after, the winner's
  // finish would be missed. It also puts `flag.checkered.raised` ahead of
  // `race.finished` when both land on one tick, the order they are spoken in.
  //
  // The leader flag is a value of its own (#1559): on a throw it is `false`,
  // never its last value, which leaves the checkered to the player's own
  // crossing, the normal path, and keeps an order fault from costing the flags.
  const playerIsLeader =
    isRaceSession &&
    steps.fallbackValue("resolvePlayerIsLeader", false, () =>
      resolvePlayerIsLeader(self, telemetry, playerCarIdx, sessionInfo, isRaceSession),
    );
  // Whether the crossing the player's lap count names was made under the
  // checkered (issue #2122): read once, for the flag diff and the lap diff. A
  // throw answers `false`, which leaves the finish to the next crossing rather
  // than ending a race that may have a lap left.
  const crossedUnderCheckered = steps.fallbackValue("stepPlayerCrossing", false, () =>
    stepPlayerCrossing(self.state.playerCrossing, telemetry, liveReadings?.[playerCarIdx] ?? null),
  );
  steps.live("diffFlags", pending, () =>
    diffFlags(
      self.state.flags,
      telemetry,
      now,
      emit,
      flagsSessionType === "Race",
      playerIsLeader,
      classifySession(flagsSessionType)?.category === "practice",
      // The first write `diffFlags` makes into another family's slice: a green
      // re-opening the final lap re-arms the fuel reassurance (issue #880).
      createFuelReassuranceRearm(self.state.fuelCallout),
      // And the second: any green re-opens the leader's white (issue #936).
      createLeaderWhiteRearm(self.state),
      self.state.cautionPhase !== "none",
      isGreenHeldForPlayer(startPaceCar, telemetry),
      crossedUnderCheckered,
    ),
  );
  // Lap completion (issue #555). Runs alongside diffLifecycle since they
  // share the lap counter; classified session type passed through so the
  // payload's `sessionType` field doesn't require a re-classification pass.
  // `classifyLapSessionType` is stricter than `classifySessionType` —
  // unresolved/unrecognized raw values yield `undefined` so the payload
  // omits `sessionType` rather than defaulting it to "race".
  //
  // Multi-class flag (issue #566) is resolved from session info here and
  // passed through; the diff has no business poking at `DriverInfo.Drivers`
  // itself. `null` is the absent-session-info sentinel — the diff treats it
  // as "unknown" and omits `isMultiClass` from the payload.
  //
  // Position is sourced from `ResultsPositions` (issue #566), not the live
  // `PlayerCarPosition` telemetry field — the latter can momentarily report
  // 0 at the lap-completion tick in qualifying. Resolved here so the diff
  // stays out of session-info parsing; null means "unavailable, can't read
  // standings" and the diff will defer the emit (with a timeout) until the
  // standings catch up.
  //
  // The fastest-lap judge (issue #1571): whether the lap this diff is about
  // to report is a new fastest lap of the race in the player's class, decided
  // on that payload's own lap and time against the record
  // `diff/fastest-lap.ts` keeps, and asked only of a lap iRacing took as a
  // new best (issue #1582). Built here, closed over this tick's state,
  // session and telemetry, so `laps.ts` reaches the record only through
  // `(lap, lapTime) => boolean` and never imports that module. A
  // lap it passes leaves a claim `diffFastestLap` publishes further down this
  // tick, after `lap.completed` in the same flush.
  //
  // The standings snapshot falls back to `null` on a throw, never to its last
  // value (#1559): `null` is "the standings have not caught up, wait", while a
  // last snapshot would hand the diff the previous lap's standings as this lap's.
  const playerResults = steps.fallbackValue("resolvePlayerResultsSnapshot", null, () =>
    resolvePlayerResultsSnapshot(sessionInfo, playerCarIdx, telemetry.SessionNum ?? 0),
  );
  steps.live("diffLaps", pending, () =>
    diffLaps(
      self.state,
      telemetry,
      classifyLapSessionType(sessionType),
      isMultiClass,
      playerResults,
      now,
      emit,
      createFastestLapJudge(self.state.fastestLap, telemetry, sessionInfo, playerCarIdx, isRaceSession),
      // Written by `diffFlags` just above, this tick's included (issue #1278).
      self.state.flags.checkeredTakenLap,
      crossedUnderCheckered,
      self.logger,
    ),
  );
  // `diffLimiter` runs BEFORE `diffPitLane`: `pit-crew.limiter-dropped` and
  // `pit-crew.limiter-missing` end on `pitLane.exited` (`endsOn`, #1407, #1993),
  // so `limiter.dropped` and `limiter.missing` must never be published after `pitLane.exited` on one tick — checked against
  // `TICK_ORDER` (#1499). The limiter's `OnPitRoad`
  // gate already keeps the two off the same tick (it emits nothing once the
  // car is off pit road, the tick `pitLane.exited` fires on), so the order is
  // the second guard.
  steps.live("diffLimiter", pending, () =>
    diffLimiter(self.state.limiterWarnings, telemetry, pitSpeedLimitMps, now, emit),
  );
  steps.live("diffPitLane", pending, () => diffPitLane(self.state, telemetry, emit));
  // The player's pit-entry signal (issues #476, #1728): published once the
  // entry is confirmed. Ahead of `diffPitReadback` and `diffTireWear`, which
  // read it out of `pending`. Its return, whether an approach is still
  // unconfirmed, is a same-tick value (#1559) for the readers of the player's
  // pit-lane test below; a throw leaves `false`, the plain surface test.
  let approachUnconfirmed = false;
  // Which signs of a pit entry count before that confirmation (#2066): the
  // zone's edge, or the player slowing where they usually speed up. Directly
  // before `diffPitApproach`, its one reader. It reads the approach as the last
  // tick left it, and the landmark learner likewise. On a throw no sign counts,
  // so the entry is called once it is confirmed.
  const firstRacingLapDone = steps.fallbackValue("isFirstRacingLapDone", false, () =>
    isFirstRacingLapDone(telemetry, sessionType === "" ? null : isRaceSession),
  );
  const pitEntrySigns = steps.fallbackValue("readPitEntrySigns", NO_PIT_ENTRY_SIGNS, () =>
    readPitEntrySigns(self.pitEntryPace, telemetry, sessionInfo, {
      approach: self.state.pitApproach,
      learner: self.pitLaneLearner,
      trackLengthM: trackLengthMeters,
      zoneClipped: isPitZoneClippedNow(self.pitZone),
      firstRacingLapDone,
      now,
    }),
  );

  // The distance in the zone that confirms an entry (#2227), one answer for the
  // player's approach here and every car's in `handleOrderSteps`. On a throw none
  // does, and the pit-road line confirms.
  const pitConfirmDistanceM = steps.fallbackValue("pitEntryConfirmDistanceM", null, () =>
    pitEntryConfirmDistanceM(isPitZoneClippedNow(self.pitZone)),
  );

  steps.live("diffPitApproach", pending, () => {
    approachUnconfirmed = diffPitApproach(
      self.state.pitApproach,
      telemetry,
      trackType,
      trackLengthMeters,
      pitConfirmDistanceM,
      pitEntrySigns,
      now,
      emit,
    );
  });
  // Start-light gantry edges (issue #480). Sits beside diffFlags (after the
  // replay guard — the gantry lines are in-car only) and reads the
  // already-resolved `sessionInfo` for the standing-start gate. The numeric
  // pre-start countdown runs PRE-guard instead (`diffStartCountdown` above,
  // issue #829) so it reaches a driver who's still in the garage.
  //
  // Stays ABOVE `diffCaution` (issue #1127) — this diff reads a caution
  // phase that one clears on the very tick it would be read. For THIS reader
  // the order is belt and braces since the second review: `diffCaution`
  // stamps the restart, and the go gate holds for `RESTART_GO_GRACE_MS`
  // after it whatever the order. It is still load-bearing for `diffFlags`'
  // green suppression, which reads the phase alone; the full reasoning is at
  // the `diffCaution` call further down.
  steps.live("diffStartLights", pending, () => diffStartLights(self.state, telemetry, sessionInfo, emit, now));
  // Rolling-start "one pace lap to go" (issue #657) — a start/finish-crossing
  // heuristic, NOT iRacing's `OneLapToGreen` edge. Reads `sessionInfo` for the
  // standing-start guard, beside the other formation diffs.
  steps.live("diffPaceLaps", pending, () => diffPaceLaps(self.state, telemetry, sessionInfo, emit, startPaceCar));
  // Rolling-start "pace car is moving" (issue #660) — fires at the ParadeLaps
  // ENTRY edge (field released into the formation lap), unlike diffPaceLaps
  // which fires later after a start/finish crossing completes the first pace lap.
  steps.live("diffRollingStart", pending, () =>
    diffRollingStart(self.state, telemetry, sessionInfo, emit, startPaceCar),
  );
  // Pit window open/closed (issue #655) — emits `pitsOpen.changed` on a real
  // `PitsOpen` boolean transition. `isRaceSession` keeps it out of practice /
  // qualifying; a paused or frame-scrubbed saved replay, which reads
  // `IsReplayPlaying === false` while `SimMode === "replay"`, never gets past
  // the guard above since #1324, so the diff's own replay-only gate went.
  steps.live("diffPitsOpen", pending, () => diffPitsOpen(self.state, telemetry, isRaceSession, emit));
  // Whether the fuel plan changed this tick, for `diffPitReadback` (#1559,
  // decision 4): a value the toggle diff returns rather than a state field, so a
  // throw in it leaves `false` (no change seen) instead of the previous tick's
  // answer, which would fire a second readback.
  let fuelPlanChanged = false;
  steps.live("diffToggles", pending, () => {
    fuelPlanChanged = diffToggles(self.state, telemetry, now, emit);
  });
  // The pit limiter on / off edge (issue #1272), out of `diffToggles` because it
  // publishes in the pit stall too, where that diff seeds every toggle; silent
  // during pit service and around a tow or reset instead. Placed where its
  // emit used to be, at the end of the toggle group.
  steps.live("diffLimiterToggle", pending, () => diffLimiterToggle(self.state.limiterToggle, telemetry, now, emit));
  // diffPitStatus emits `pitService.statusChanged` for in-progress / complete
  // / positioning / can't-fix-that transitions (issue #479), and
  // `pitService.stopEmpty` when a short `PitstopActive` pulse falls while the
  // car sits in its box — a stop with nothing done (issue #1180). Independent
  // of diffToggles' bit-flag world; placed adjacent for cohesion of the
  // pit-service event group. `now` drives the positioning-error repeat
  // cadence and its movement hold (issue #951) and the pulse's duration bound
  // (issue #1180) — the `diffPitLane` / `diffLimiter` threading precedent.
  steps.live("diffPitStatus", pending, () => diffPitStatus(self.state, telemetry, now, emit));
  // diffPitReadback runs after diffToggles so it sees the per-tick toggle
  // emissions (`pitService.toggled` / `tireService.changed` /
  // `tireService.compoundChanged`) in `pending` — those signal user intent
  // and trigger an `entry-refire` readback.
  steps.live("diffPitReadback", pending, () =>
    diffPitReadback(self.state, telemetry, now, emit, pending, fuelPlanChanged),
  );
  // How the car reached its stall (issues #1108, #254): a drive-in or a
  // placement. Resolved ONCE per tick, from `diffPitLane`'s edges in `pending`,
  // and handed to the diffs that ask whether a stall visit is a pit stop. It has
  // no fallback (#1559): when it throws, `diffTireWear` and `diffPitStopSummary`
  // are skipped for the tick.
  const stallVisit = steps.requiredValue("updateStallVisit", () =>
    updateStallVisit(self.state.stallVisit, telemetry, pending, approachUnconfirmed),
  );

  // The tire wear of a stop (issue #1108) rides the exit readback: it reads the
  // stall visit above and the exit `pitService.readbackRequested` out of
  // `pending`, so it must run immediately after `diffPitReadback` — pushed
  // after it, the report is always flushed behind the readback of the same tick.
  if (stallVisit.ok) {
    const visit = stallVisit.value;

    steps.live("diffTireWear", pending, () => diffTireWear(self.state, telemetry, emit, pending, visit));
    // What the stop did (issue #1883), published behind the `pitLane.exited` of
    // the same tick in `pending`.
    steps.live("diffPitStopSummary", pending, () =>
      diffPitStopSummary(self.state.pitStopSummary, telemetry, emit, pending, visit),
    );
  }

  // An announced entry the driver does not take (issue #2034): it reads the
  // `pitLane.approaching` of this tick out of `pending`. After the readback and
  // the tire wear, which has to follow the readback directly, because the calls
  // it ends are triggered by both and an end is never published before its
  // trigger on one tick (#1499).
  steps.live("diffPitEntryAbandoned", pending, () =>
    diffPitEntryAbandoned(self.state.pitEntryAbandoned, telemetry, emit, pending),
  );

  // The tire temperatures of the last stop (issue #254) — tracker-only, no
  // events: it reads the values once, on the tick it finds them refreshed with
  // the car standing in its box after a run — a stop, a tow or a reset alike,
  // so it does not ask the stall visit which. Leaving the car is read ahead of
  // the replay guard above. Read via `getLastStopTireTemps()`.
  steps.run("diffTireTemps", () => diffTireTemps(self.state, telemetry));
  // The discipline-resolved collision-car value (Sporting Code §3.5.1:
  // 4x pavement / 2x dirt) feeds the spoken incident value (#938).
  const collisionCarValue = steps.value("resolveCollisionCarValue", values, COLLISION_CAR_VALUE_PAVEMENT, () =>
    resolveCollisionCarValue(sessionInfo),
  );
  steps.live("diffIncidents", pending, () =>
    diffIncidents(self.state.incidents, telemetry, now, emit, collisionCarValue, self.logger),
  );
  steps.live("diffDamage", pending, () =>
    diffDamage(self.state, telemetry, now, emit, self.state.incidents.burstFirstAt > 0),
  );
  // Self-managed running order (issue #603). iRacing zeroes a car's
  // lc/dp/ts to -1 the instant it's NotInWorld and teleports dp on a tow, so
  // we maintain a per-car last-known on-track score ourselves and freeze cars
  // whose telemetry is invalid or has drifted discontinuously from that anchor.
  // Subsumes the earlier per-symptom patches (checkered finished-freeze,
  // tow `-isTowed`, NotInWorld-blink churn). Runs every tick before the frozen
  // positions are read.
  // It reads the live line-progress readings (issue #1742, decision 4): a
  // one-tick disagreement at the line is the continuous step it is, not a
  // teleport, and with none (the live step threw) the plain sum.
  const tracked = steps.run("updatePositionTracking", () =>
    updatePositionTracking(self.state, telemetry, liveReadings),
  );
  // Before the green flag of a race the lap-progress order ranks nobody (every
  // `CarIdxLapCompleted` is -1 until the car crosses S/F), so the canonical
  // order falls back to the qualifying grid there — issue #974, see
  // `race-order.ts`. Everywhere else this IS `calculateFrozenRacePositions`.
  //
  // The order has no fallback (#1559, decision 3): when it, or the tracking it
  // is read from, throws, its consumers in `handleOrderSteps` are not called this tick — an
  // order computed from half-written anchors is not the canonical one, and a
  // stale one would present the field as it was while the traces move on. A
  // skipped step advances no baseline, so it sees the change on the next tick
  // it runs. `diffFuelLapsLeft` still runs, its leader closure answering no
  // lap time and no chequered prediction (no leader known: a running clock
  // falls back to the bound on the player's own average, #1405).
  const order = tracked
    ? steps.requiredValue("resolveCanonicalOrder", () =>
        resolveCanonicalOrder(self, telemetry, sessionInfo, isRaceSession),
      )
    : VALUE_UNAVAILABLE;
  // The readers between ticks share this order (#711): written unconditionally
  // here, after the tracking update, so it replaces any entry a mid-tick reader
  // stored from this telemetry's pre-tracking anchors. Every reset this tick
  // (session change, replay wipe) ran before this point and nothing since has
  // replaced `self.state`, so it is the state the order was computed from.
  // When the order or its tracking threw, no order is kept and a reader
  // recomputes, as it would without the memo.
  self.canonicalOrderMemo = order.ok
    ? { telemetry, sessionInfo, state: self.state, positions: order.value.positions, source: order.value.source }
    : null;
  // The track's sectors (issue #1573), resolved in every session type — not
  // gated on practice like the corner names — because this value is the one
  // place any feature reads them: the race sector timer in the order steps
  // (issue #1572), which is why it is resolved ahead of them, and the
  // sector-start diff further down. Keyed like the corner markers, resolved
  // on live ticks only and wiped at a replay like them. Captured as a value
  // so each diff reads it at the call (#1588), with `steps.value`'s last-good
  // fallback should the resolution throw. A reader outside the translator
  // would get a sim-neutral `SimRuntime` member, never a getter over this
  // cache.
  const trackSectors = steps.value("resolveTrackSectorsCached", values, self.state.trackSectors.starts, () =>
    resolveTrackSectorsCached(self.state.trackSectors, sessionInfo, telemetry),
  );

  // The track in session, for the two stores of what was learned about it (#1112,
  // #2067). It falls back to its last good answer this session, else to `null`,
  // the answer for absent session info, which loads and learns nothing. It is
  // built once per session-info object (`pitLaneTrackMemo`), so the per-tick
  // loads are a reference check.
  const pitLaneTrack = steps.value("resolvePitLaneTrackIdentity", values, null, () =>
    resolvePitLaneTrackMemoised(self, sessionInfo),
  );
  // Its stored pit-zone clips (#2067), once per track and connection, and on a
  // back-off by this tick's `now` while the store cannot read the file yet.
  // Ahead of the order steps, whose `diffPitZoneClips` files each new clip under
  // the track loaded here. What it settles is what `readPitEntrySigns` is told
  // from the next tick on.
  steps.run("seedPitZoneMemory", () =>
    seedPitZoneMemory(self.pitZone, pitLaneTrack, self.loadPitZone, now, self.logger),
  );

  // This tick's car progress, class neighbours and pit places, `null` on a tick the order steps did not run.
  let carProgressTick: CarProgressTick | null = null;
  let classNeighbors: StandingsNeighbors | null = null;
  let carPitPlaces: CarPitPlaceTick | null = null;

  if (order.ok) {
    ({ carProgressTick, classNeighbors, carPitPlaces } = handleOrderSteps(
      self,
      telemetry,
      sessionInfo,
      now,
      pending,
      emit,
      {
        canonicalPositions: order.value.positions,
        orderSource: order.value.source,
        isRaceSession,
        sessionTypeRead: sessionType !== "",
        playerCarIdx,
        paceCars,
        ownPaceCarIdx: startPaceCar?.carIdx ?? null,
        isMultiClass,
        trackLengthMeters,
        trackSectors,
        liveReadings,
        stallVisit: stallVisit.ok ? stallVisit.value : null,
        approachUnconfirmed,
        pitConfirmDistanceM,
        firstRacingLapDone,
      },
    ));
  }

  // Track-order gaps outside a race (issue #1515): the cars physically ahead
  // and behind on the road in practice, warmup, testing and open qualifying,
  // for `getTrackGaps()`. Its gate and `diffGaps`' are disjoint, so only one
  // of the two stores grows in a session. Who is in the pits is the pit-place
  // tracker's view (#2079); without one it records nothing. Publishes no event.
  steps.run("diffTrackGaps", () =>
    diffTrackGaps(
      self.state.trackGaps,
      telemetry,
      sessionType,
      sessionInfo,
      playerCarIdx,
      paceCars,
      trackLengthMeters,
      carPitPlaces,
    ),
  );
  // Pit-box count-in (issue #600). Reuses the cached `trackLengthMeters` to
  // convert the LapDistPct→box gap into meters; the box itself comes from
  // `DriverInfo.DriverPitTrkPct`. Runs after the track-length resolution above.
  const pitBoxTrkPct = steps.value<number | null>("resolvePitBoxTrkPct", values, null, () =>
    resolvePitBoxTrkPct(sessionInfo),
  );
  steps.live("diffPitBoxCountdown", pending, () =>
    diffPitBoxCountdown(self.state, telemetry, pitBoxTrkPct, trackLengthMeters, emit),
  );
  // Learned pit-lane landmarks (issue #1112), from every car but the pace car.
  // The learner is loaded from the store once per identity, again after a
  // session change or a disconnect empties it, and on the same back-off; the
  // diff then folds each accepted edge into it. Live in-car only: a replay tick
  // never gets here.
  steps.run("seedPitLaneLandmarkLearner", () =>
    seedPitLaneLandmarkLearner(self.pitLaneLearner, pitLaneTrack, self.loadPitLaneLandmarks, now, self.logger),
  );
  steps.live("diffPitLaneLandmarks", pending, () =>
    diffPitLaneLandmarks(
      self.state.pitLaneLandmarks,
      self.pitLaneLearner,
      telemetry,
      paceCars,
      readSubSessionId(sessionInfo),
      now,
      emit,
      steps.runUnit,
      self.pitLaneLandmarkLogger,
    ),
  );
  // Approaching-traffic reference curves (issue #1113): every car on the
  // racing surface is a sample of its class's reference time at its lap
  // position, in every session type, so a class's curve is learned by the time
  // a rejoin or a pit exit asks for it. Each car's progress is measured on the
  // same walk, over the track length, so a car standing still is left out of
  // the arrivals. The class info (lap times, the pace
  // car's class) is read once per session-info object and falls back to its
  // last good answer this session, else to `null`, the answer for absent
  // session info, which still learns every car the telemetry gives a class.
  // Each car is a unit of the step (#1559), so one car's throw drops that
  // car's sample only. Publishes no event.
  const trafficClasses = steps.value("resolveTrafficClassInfo", values, null, () =>
    resolveTrafficClassInfoMemoised(self, sessionInfo),
  );
  steps.run("updateTrafficReferenceCurves", () =>
    updateTrafficReferenceCurves(
      self.state.trafficArrival,
      telemetry,
      trafficClasses,
      trackLengthMeters,
      steps.runUnit,
    ),
  );

  // The cars around the player on the road (issue #1981): one gap, trend and
  // approach per car, for the calls about a car closing on them. It keeps no
  // trace of its own: in a race it reads this tick's car progress, elsewhere
  // the track-order gaps' store, and only one of the two ever has any. That
  // store stands still on a tick without the pit places, so it is no reading of
  // this tick then. After
  // both, and after the class info that says which class is faster. Each car is
  // a unit of the step. Publishes no event.
  steps.run("stepRoadCars", () =>
    stepRoadCars(
      self.state.roadCars,
      carProgressTick ?? (carPitPlaces === null ? null : readTrackGapTraces(self.state.trackGaps, telemetry)),
      telemetry,
      {
        playerCarIdx,
        playerInPitLane: playerInPitLane(telemetry, approachUnconfirmed),
        paceCarIdx,
        roster: resolveRoadRoster(sessionInfo),
        classes: trafficClasses,
        trackLengthMeters,
        nextApproachId: () => ++self.lastRoadApproachId,
      },
      steps.runUnit,
    ),
  );

  // The facts about the moment the calls below are made by (#2108), once per
  // tick and after the steps that settle them: `diffFlags` and `diffLaps` the
  // player's finish, `diffCaution` the phase, `diffGaps` the restart mark. On a
  // throw there are none, and those calls say nothing this tick.
  const moment = steps.fallbackValue("readRaceMoment", null, () => {
    const playerProgress = carProgressTick?.progress[playerCarIdx] ?? null;

    return readRaceMoment(telemetry, {
      isRaceSession,
      underCaution: self.state.cautionPhase !== "none",
      tookChequered: hasPlayerFinished(self.state, telemetry),
      startOrRestartLap: playerProgress === null ? null : isStartOrRestartLap(self.state, telemetry, playerProgress),
    });
  });

  // The cars one place ahead and behind in class, for the briefing (issue
  // #1117): after `diffGaps`, whose neighbours, gaps and lap rate it reads. On
  // a tick without an order there is nobody to read, so it waits for the next.
  steps.live("diffClassNeighbors", pending, () => {
    if (moment === null || !order.ok) return;

    diffClassNeighbors(
      self.state.classNeighbors,
      telemetry,
      {
        progressTick: isRacingSpreadOut(moment) ? carProgressTick : null,
        playerCarIdx,
        neighbors: classNeighbors,
        trackLengthMeters,
        readGap: (side) => readNeighborGap(self.state, side),
        ratings: resolveDriverRatings(sessionInfo),
        readFirstName: (carIdx) => getDriverFirstNameFromSessionInfo(sessionInfo, carIdx),
        readApproachId: (carIdx) => self.state.roadCars.cars[carIdx]?.approachId ?? null,
      },
      emit,
    );
  });

  // A faster class coming up behind (issue #1119): judged on the step above,
  // so it takes this tick's answer.
  steps.live("diffFasterClass", pending, () => {
    if (moment === null) return;

    const playerClass = resolveCarClassId(telemetry, trafficClasses, playerCarIdx);

    diffFasterClass(
      self.state.fasterClass,
      telemetry,
      {
        playerCarIdx,
        fasterBehind: self.state.roadCars.live?.fasterBehind ?? null,
        playerLapTime: playerClass === null ? null : (trafficClasses?.lapTimeByClass[playerClass] ?? null),
        slowRunning: moment.slowRunning,
        playerOnPitRoad: moment.playerOnPitRoad,
        finished: moment.finished,
        carsAlongside: resolveRadarState(telemetry.CarLeftRight ?? CarLeftRight.Off) !== "clear",
        getNoticeSeconds: self.getFasterClassNoticeSeconds,
        nextCallId: () => ++self.lastFasterClassCallId,
      },
      emit,
      self.fasterClassLogger,
    );
  });

  // The car about to be beside the player (issue #1199): the same measurement,
  // after the faster class, whose call for one car comes before this one's.
  steps.live("diffClosingCar", pending, () => {
    if (moment === null) return;

    diffClosingCar(
      self.state.closingCar,
      telemetry,
      {
        roadCars: self.state.roadCars.live,
        moment,
        ratings: resolveDriverRatings(sessionInfo),
      },
      emit,
    );
  });

  // The approaching-traffic detectors (issue #1113): stopped on the circuit,
  // and driving out of the pits. Both after the curve update, so they time
  // the cars against curves that include this tick's samples, and both read
  // the curves as a value; each owns its own slice (`trafficRejoin`, `trafficPitExit`).
  // The pit exit reads #1112's learner through a closure, so the landmark
  // view is built only when it reads it (in a running exit, at an evaluation
  // and on each tick between two), and the track length
  // and pit speed limit this tick already resolved. Each logs at debug
  // through its own scope of the translator's logger, `Rejoin` / `PitExit`.
  // Each car an evaluation times is a unit of the step (#1559), so one car's
  // throw leaves that car untimed and the rest timed. The rejoin detector runs only behind the `trafficRejoin` development flag
  // (the spec's fourth amendment): off, its step is skipped whole, so its
  // episode never opens and nothing it would publish, the tow's end included,
  // can reach the bus.
  if (self.trafficRejoin) {
    steps.live("diffTrafficRejoin", pending, () =>
      diffTrafficRejoin(
        self.state.trafficRejoin,
        self.state.trafficArrival,
        telemetry,
        playerCarIdx,
        trafficClasses,
        trackLengthMeters,
        now,
        emit,
        self.trafficRejoinLogger,
        steps.runUnit,
      ),
    );
  }

  steps.live("diffTrafficPitExit", pending, () =>
    diffTrafficPitExit(
      self.state.trafficPitExit,
      self.state.trafficArrival,
      telemetry,
      {
        playerCarIdx,
        classes: trafficClasses,
        trackLengthMeters,
        pitSpeedLimitMps,
        readLandmarks: () => resolvePitLaneLandmarks(self.pitLaneLearner),
      },
      {
        getBeforeSeconds: self.getTrafficPitExitBeforeSeconds,
        getAfterSeconds: self.getTrafficPitExitAfterSeconds,
        getMergeWarnSeconds: self.getTrafficPitExitMergeWarnSeconds,
      },
      now,
      emit,
      self.trafficPitExitLogger,
      steps.runUnit,
    ),
  );
  // The corner-name markers (issue #888), resolved from the bundled
  // lovely-track-data snapshot keyed by WeekendInfo.TrackName.
  const cornerMarkers = steps.value("resolveCornerMarkersCached", values, self.state.cornerName.markers, () =>
    resolveCornerMarkersCached(self.state.cornerName, sessionInfo, telemetry),
  );
  // A stopped or crashed car ahead (issue #1978, epic #937). After
  // `updateTrafficReferenceCurves`, whose measured speeds it reads, after
  // `diffCaution`, whose phase silences it, and after the corner markers that
  // name the place. Each car is a unit of the step.
  steps.live("diffIncidentAhead", pending, () => {
    if (moment === null) return;

    diffIncidentAhead(
      self.state.incidentAhead,
      self.state.trafficArrival,
      telemetry,
      {
        // `null` while the session type can't be read: the tick says nothing.
        othersOnTheRoad: sessionType === "" ? null : !isLoneSession(sessionType),
        underCaution: self.state.cautionPhase !== "none",
        finished: moment.finished,
        playerCarIdx,
        playerInPits: playerInPitLane(telemetry, approachUnconfirmed),
        paceCarIdx,
        roster: resolveRoadRoster(sessionInfo),
        trackLengthMeters,
        cornerMarkers,
      },
      emit,
      self.incidentAheadLogger,
      steps.runUnit,
    );
  });
  // Sector-start calls (issue #1573): the corner names' lead point and sweep
  // over the track's sector starts, practice/test only (gated in the diff).
  // Called right BEFORE the corner names (#1676), and the two calls one tick
  // sweeps are published in the order their markers were crossed, a tie to the
  // sector call: each diff returns how far behind the lead point its crossed
  // start sits, and `orderMarkerCalls` below swaps the two when the corner
  // came first (a tick wider than one frame). A tie is a corner at the sector
  // line, where the sector call is the one on the line; the second call queues
  // behind the first on the voice bus. Behind the replay guard like everything
  // here, so a replay never publishes one. It reads no corner markers: a track
  // without them still gets every sector start.
  const markerCallsFrom = pending.length;
  const markerCallsBehind: { sector: number | null; corner: number | null } = { sector: null, corner: null };
  steps.live("diffSectorStart", pending, () => {
    markerCallsBehind.sector = diffSectorStart(
      self.state.sectorStart,
      telemetry,
      classifySession(sessionType)?.category === "practice",
      trackSectors,
      trackLengthMeters,
      self.getCornerCalloutLeadSeconds,
      emit,
    );
  });
  // Corner-name callouts (issue #888). Practice/test only — the diff gates on
  // the classified session type (diff-side per #655, so the harness can fire
  // the event directly). Reuses the cached trackLengthMeters for the
  // speed→lap-fraction conversion. An empty raw session type means session
  // info hasn't resolved — stay silent.
  steps.live("diffCornerName", pending, () => {
    markerCallsBehind.corner = diffCornerName(
      self.state.cornerName,
      telemetry,
      classifySession(sessionType)?.category === "practice",
      cornerMarkers,
      trackLengthMeters,
      self.getCornerCalloutLeadSeconds,
      emit,
    );
  });
  // A step that threw left its value `null` and its events truncated out of
  // `pending`, so this reorders only two calls that both completed.
  steps.run("orderMarkerCalls", () =>
    orderMarkerCalls(pending, markerCallsFrom, markerCallsBehind.sector, markerCallsBehind.corner),
  );
  // Laps-of-fuel-left callout crossings (issue #838), in every session kind
  // since #1702. Reads the SAME validated estimator as Session Info's Laps to
  // Empty (issue #748), over the same default window, so the spoken count
  // tracks the display. Runs after diffFlags so the race-coverage suppression
  // (#866) reads a same-tick-fresh sticky `playerFinalLapStarted` final-lap
  // marker, and after diffLeaderWhite so the leader's chequered prediction
  // (#1405) reads a current post-expiry crossing marker. Without a canonical
  // order this tick the leader is unknown (#1559).
  const leaderPositions = order.ok ? order.value.positions : null;
  steps.live("diffFuelLapsLeft", pending, () =>
    diffFuelLapsLeft(
      self.state.fuelCallout,
      telemetry,
      // Race, any other session, or unreadable, when it consumes nothing (#1702).
      resolveFuelSessionBranch(sessionType),
      // The sticky marker as `diffFlags` left it above in a race, the White
      // bit elsewhere (#1702).
      resolveFuelFinalLapStarted(isRaceSession, self.state.flags.playerFinalLapStarted, telemetry),
      () => fuelLapsLeftStats(self),
      self.getFuelLapsLeftMarginLaps,
      (playerLapS) =>
        leaderPositions === null
          ? UNKNOWN_LEADER_FINISH
          : fuelLeaderFinish(telemetry, leaderPositions, playerCarIdx, self.state, playerLapS),
      emit,
    ),
  );

  // Validated per-lap fuel history (issue #465), each valid lap published for
  // the store (#1081), whose laps then start the history: after the diff,
  // which executes the deferred session wipe (`seedFuelLaps`).
  // Deliberately NOT race-gated: consumption stats are just as useful on a
  // practice long run. Read via `takeFuelLaps()`. A paused / frame-scrubbed
  // saved replay (`IsReplayPlaying === false` while `SimMode === "replay"`)
  // used to need its own gate here, since feeding that replay-timeline
  // telemetry into the tracker would record bogus laps or trip the
  // session-restart fence on a backward scrub; since #1324 the guard above
  // treats every tick of a saved replay as a replay visit, with the same
  // `resumePartial` gap the entry edge sets.
  const fuelHistory = steps.value("resolveFuelHistoryIdentity", values, null, () =>
    resolveFuelHistoryMemoised(self, sessionInfo, pitLaneTrack),
  );
  steps.live("diffFuelLaps", pending, () =>
    diffFuelLaps(
      self.fuelLaps,
      telemetry,
      { sessionType, subSessionId: readSubSessionId(sessionInfo), identity: fuelHistory },
      now,
      emit,
    ),
  );
  steps.run("seedFuelLaps", () => seedFuelLaps(self.fuelLaps, fuelHistory, self.loadFuelLaps, now, self.logger));

  steps.live("diffRadar", pending, () => diffRadar(self.state, telemetry, emit));
  // Sequenced deliberately AFTER `diffRadar` (issue #912). Both publish onto
  // `AudioChannel.Radar`, and the pending array is flushed in push order, so
  // pushing first would publish `pitSpeeding.started` before radar's
  // `changed → clear` — the radar engine's `forceClear()` calls
  // `stopChannel(AudioChannel.Radar)`, which would then cut this cue's opening
  // tick. Entering pit road alongside another car is the ordinary case, not a
  // corner one, and the opening tick is the whole point of the feature.
  //
  // A REPEATING cue fed replay-timeline telemetry would be worse than
  // `diffPitsOpen` or `diffFuelLaps` fed it: parking a replay on a frame where
  // the car is over the pit limit would beep over the replay UI until it was
  // scrubbed away. The diff carried its own replay-only term for the paused
  // saved replay until #1324; now the guard above keeps every replay tick out,
  // and `publishActiveStateTeardown` on the entry edge ends an episode in
  // flight rather than stranding it.
  steps.live("diffPitSpeeding", pending, () => diffPitSpeeding(self.state, telemetry, pitSpeedLimitMps, now, emit));
  steps.live("diffTrackWetness", pending, () => diffTrackWetness(self.state, telemetry, emit));
}

/** What {@link handleOrderSteps} hands the later steps; every member is valid for this tick only. */
type OrderStepResults = {
  /** This tick's car progress (`stepCarProgress`). */
  carProgressTick: CarProgressTick | null;
  /** This tick's class neighbours (`diffGaps`). */
  classNeighbors: StandingsNeighbors | null;
  /** This tick's pit places (`stepCarPitPlaces`). */
  carPitPlaces: CarPitPlaceTick | null;
};

/** What {@link handleOrderSteps} reads besides the tick: the values `handleLiveSteps` resolved. */
type OrderStepValues = {
  canonicalPositions: readonly number[];
  /** Which source `canonicalPositions` came from (`race-order.ts`, issue #1758). */
  orderSource: CanonicalOrderSource;
  isRaceSession: boolean;
  /** Whether the session type was read this tick; `isRaceSession` is `false` when it was not (#1461). */
  sessionTypeRead: boolean;
  playerCarIdx: number;
  paceCars: ReadonlySet<number>;
  /** The pace car the player follows at a start behind several; `null` otherwise. */
  ownPaceCarIdx: number | null;
  isMultiClass: boolean | null;
  trackLengthMeters: number | null;
  /** The track's sector starts this tick (`resolveTrackSectorsCached`); `null` = none. */
  trackSectors: readonly number[] | null;
  /** This tick's stall visit (`updateStallVisit`), read by the pit-stop position diff; `null` when that step threw. */
  stallVisit: StallVisit | null;
  /** Whether the player's approach is still unconfirmed (`diffPitApproach`, #1728), read by the pit-stop position diff. */
  approachUnconfirmed: boolean;
  /** The distance in the approach zone that confirms a pit entry; `null` when none does (#2227). */
  pitConfirmDistanceM: number | null;
  /** Whether the player has completed the first racing lap (`isFirstRacingLapDone`, #2066), read by the pit-place tracker. */
  firstRacingLapDone: boolean;
  /**
   * The live line-progress step's readings for this telemetry
   * (`stepLiveProgress`, issue #1742), which every reader of race progress in
   * these steps takes; `null` when that step threw, and each reader then reads
   * the plain sum.
   */
  liveReadings: ProgressReadings | null;
};

/**
 * The steps that consume the tick's canonical order (#1559, decision 3), in
 * their call order: called only on a tick whose order resolved, so each is
 * handed the canonical order and never a substitute.
 *
 * @returns what the later steps read of this tick
 */
function handleOrderSteps(
  self: TranslatorInstance,
  telemetry: TelemetryData,
  sessionInfo: Record<string, unknown> | null,
  now: number,
  pending: PendingEvent[],
  emit: (ev: PendingEvent) => void,
  values: OrderStepValues,
): OrderStepResults {
  const steps = self.steps;
  const {
    canonicalPositions,
    orderSource,
    isRaceSession,
    sessionTypeRead,
    playerCarIdx,
    paceCars,
    ownPaceCarIdx,
    isMultiClass,
    trackLengthMeters,
    trackSectors,
    stallVisit,
    approachUnconfirmed,
    pitConfirmDistanceM,
    firstRacingLapDone,
    liveReadings,
  } = values;

  // The full-course caution sequence (issue #1127). MUST run AFTER
  // `diffStartLights` AND `diffFlags`: a restart carries `StartGo`, and the
  // start-light diff tells it from a race start by reading `state.cautionPhase`
  // — which this diff CLEARS on the green's own rising edge, the very tick that
  // bit rises. The flag diff reads the same phase on the same edge to stand its
  // green line down for `caution.restarted`. Run first and the phase is already
  // `"none"` when either edge is judged. The go line is covered either way
  // since the second review (this diff stamps `cautionRestartedAt`, and the
  // gantry gate holds for a grace window after it — the guard for a `StartGo`
  // trailing the green); the green line is NOT, so the order stands.
  // `diff/start-lights.test.ts` exercises both orders, and the translator-level
  // tests in `translator.test.ts` pin this wiring for both readers.
  //
  // It sits HERE rather than directly under `diffStartLights` because it needs
  // the tick's canonical order and must never be handed `null` — that would run
  // the leader lookup permanently on the pace-lineup fallback, which the capture
  // showed disagreeing with the running order for a whole lap. Hoisting the
  // order's computation up to the gantry diff would mean hoisting
  // `updatePositionTracking` with it (the order is read FROM what that writes),
  // moving a state-mutating call across nine diffs to buy a proximity the
  // comments and the tests already buy. Any diff added between `diffFlags` and
  // this one must not write `cautionPhase`, and one that reads it there reads
  // the phase the PREVIOUS tick settled; today `diffFlags`, `diffLaps` (the
  // `wasCaution` latch) and `diffStartLights` read it ahead of this diff, this
  // diff alone writes it, and `diffGaps` is handed it after this diff has run.
  //
  // It takes no `isRaceSession`, unlike most of its neighbours, and that is
  // deliberate rather than an omission. The #480 precedent, recorded in
  // `docs/race-engineer-callout-examples/480-start-light-family-window-gated-countdown.md`,
  // puts this gate on the SCENARIO instead: the event still emits — so the scenario
  // harness can fire the whole caution sequence without pretending to be in a
  // race — while the callout family's own `liveRaceCar` predicate is what keeps
  // the engineer quiet outside one. Adding the parameter here would move a
  // decision the audio layer owns into the diff, and take the sequence out of
  // reach of the harness. Don't.
  //
  // Nor for the PHASE it writes, which `diffFlags` and `diffStartLights` read
  // to stand their green and go lines down (asked at the first CodeRabbit
  // review of #1127). No replay tick reaches this line at all — the guard
  // above returns first, for the in-session replay and a saved replay alike
  // (#1324) — and the phase is carried across that wipe on purpose, the
  // seed on the first tick back expiring one the live flags contradict while
  // both readers re-seed silently on that same tick (the "replay glance"
  // tests in `translator.test.ts`). Leaving a replay for a live session is a
  // disconnect (`handleDisconnect`) or a session change
  // (`resetPerSessionState`), and both recreate the state whole.
  steps.live("diffCaution", pending, () =>
    diffCaution(self.state, telemetry, sessionInfo, canonicalPositions, emit, {
      now,
      trackLengthMeters,
      startPaceCarIdx: ownPaceCarIdx,
    }),
  );

  // The pit-place tracker (issue #1926): every car's place relative to the pit
  // lane this tick, and its last in-world place, handed on as a value valid
  // for this tick. It needs no order, and it sits here rather than at the head
  // of the live steps because the readers of its edges are order consumers
  // (`diffTrackGaps`, after these steps, reads only the places): beside
  // them, a tick on which the order threw is skipped by the tracker and its
  // readers alike, so an edge on that tick is seen on the next one. Run
  // earlier, its baseline would advance on a tick its readers never saw, and
  // that edge would be lost. Directly before `diffOpponentPit`, its first
  // reader. Its seed tick and a throw hand on `null`, never a stale view; a
  // throw leaves the baseline for the next tick, which then sees the edge.
  const carPitPlaces = steps.fallbackValue("stepCarPitPlaces", null, () =>
    stepCarPitPlaces(
      self.state.carPitPlace,
      telemetry,
      trackLengthMeters,
      pitConfirmDistanceM,
      firstRacingLapDone,
      now,
      steps.runUnit,
    ),
  );
  // The cars it saw clip the approach zone (#1728), which `diffPitApproach` is
  // told from the next tick on, and the store for the next visit (#2067).
  steps.live("diffPitZoneClips", pending, () =>
    diffPitZoneClips(
      self.pitZone,
      carPitPlaces?.clipped ?? [],
      {
        playerCarIdx,
        paceCars,
        subSessionId: readSubSessionId(sessionInfo),
        sessionNum: telemetry.SessionNum ?? null,
        pitRoadStartPct: readPitEntryLandmark(self.pitLaneLearner, "pitRoadStart"),
        playerPace: lastZoneEntryPace(self.pitEntryPace.pace),
      },
      emit,
    ),
  );

  // Opponent pit entries (issue #622) — consumes the same canonical frozen
  // order as diffOvertakes on the same tick, and the tracker's view above for
  // the arrival edge. Race-only gating is diff-side
  // (the diffPitsOpen precedent) plus pre-green (#647 — grid/formation
  // positions are meaningless) and post-race (the whole field pits after the
  // checkered) gates; the pace car drives into the pits when picking up the
  // field and must never announce. Each car's detection and classification is
  // a unit of its own (#1559), so one car with an odd row cannot silence the field.
  steps.live("diffOpponentPit", pending, () =>
    diffOpponentPit(
      self.state.opponentPit,
      carPitPlaces,
      telemetry,
      playerCarIdx,
      paceCars,
      isRaceSession,
      isPreGreen(telemetry),
      isPostRace(telemetry),
      isMultiClass === true,
      canonicalPositions,
      telemetry.SessionTime,
      pitEntryConfirmWaitS(pitConfirmDistanceM),
      emit,
      steps.runUnit,
      liveReadings,
      { traces: self.state.carProgress.traces, trackLengthMeters },
      self.getOpponentPitCalloutEnabled,
    ),
  );

  // The fastest lap of the race (issue #1571) — the class record over every
  // remote car's `CarIdxBestLapTime`, and the publish of the player's own
  // claim the judge above left in `diffLaps`. Beside the opponent diffs
  // because it consumes the same canonical order for the payload's positions,
  // and after `diffLaps` so the player's `fastestLap.set` flushes after its
  // `lap.completed` on the same tick. Race-only and pre-green gating is diff-side,
  // the `diffOpponentPit` shape; it takes no post-race gate on purpose, since
  // the field's last laps after the checkered still count for the record and
  // the audio layer stands down after the player's own finish. Session info
  // names the car (`carNumber`), as for the opponent flags. The scan holds
  // while the player's own crossing awaits `diffLaps`' emit (handed in as
  // `lapsJudgedThrough`, `lastLapCompletedCounter` once the lap diff is
  // seeded), on the tick's `now`, bounded.
  steps.live("diffFastestLap", pending, () =>
    diffFastestLap(
      self.state.fastestLap,
      telemetry,
      sessionInfo,
      playerCarIdx,
      paceCars,
      isRaceSession,
      isMultiClass,
      canonicalPositions,
      emit,
      now,
      self.state.lapCompletedInitialized ? self.state.lastLapCompletedCounter : null,
    ),
  );

  // Opponent penalty flags (issues #936, #1274) — advances the per-car flag
  // store (the `getLiveOpponentFlags()` seam) every tick, then qualifies
  // same-class cars near the player and emits `opponentFlag.flagged`
  // (individual lines + the distinct-car burst aggregate). Consumes the same
  // canonical frozen order as the diffs above; the race gap is the gap
  // display's own pair reading (#933's crossing time, or the #1285 ETA behind
  // a crawling car) from the traces `stepCarProgress` last advanced (one tick old
  // here, which a seconds-scale range cannot notice), and the per-flag
  // opt-in resolver is enforced here so disabled subjects never feed the
  // aggregation. Session info names the car (`carNumber`). The per-car store
  // advance and qualification run each car as a unit (#1559).
  steps.live("diffOpponentFlags", pending, () =>
    diffOpponentFlags(
      self.state,
      telemetry,
      sessionInfo,
      playerCarIdx,
      paceCars,
      isRaceSession,
      isPreGreen(telemetry),
      isPostRace(telemetry),
      isMultiClass === true,
      canonicalPositions,
      self.opponentFlagResolvers,
      now,
      emit,
      self.opponentFlagLogger,
      steps.runUnit,
      liveReadings,
    ),
  );

  // Leader's white flag (issue #936) — detected by lap counting against the
  // OVERALL leader (never the per-car White bit, which can't answer this for
  // anyone but the leader themselves). Consumes the same canonical frozen
  // order as the diffs above; runs directly after diffOpponentFlags since
  // both read the leader-relative race-limit fields.
  steps.live("diffLeaderWhite", pending, () =>
    diffLeaderWhite(
      self.state,
      telemetry,
      playerCarIdx,
      isRaceSession,
      isPreGreen(telemetry),
      isPostRace(telemetry),
      canonicalPositions,
      emit,
    ),
  );

  // Race distance (issue #1974, epic #939): the laps or time to go at the
  // marks, and halfway, by the limit that ends the race.
  steps.live("diffRaceDistance", pending, () =>
    diffRaceDistance(
      self.state.raceDistance,
      telemetry,
      sessionTypeRead ? isRaceSession : null,
      raceBindingLimit(telemetry, canonicalPositions),
      emit,
      self.raceDistanceLogger,
    ),
  );

  // The start grid (issue #1758): on a tick whose order is the qualifying
  // grid, it records that order and the cars that take the start, and it
  // returns a read-only view of the last grid tick's record on every tick,
  // valid for this tick only. It runs ahead of `diffOvertakes`, whose
  // race-start seed reads the player's starting slot from it. A throw hands
  // on `null`, never a stale view; the seed then seeds live.
  const startGrid = steps.fallbackValue("stepStartGrid", null, () =>
    stepStartGrid(self.state.startGrid, telemetry, canonicalPositions, orderSource, paceCars),
  );

  // The player's pit visit (issue #1756): the stop window opens on the
  // pit-lane entry, counts once the car reaches pit road, and reads the
  // canonical order ten seconds after the rejoin for `position.pitVisitSettled`,
  // counting the places car by car: session info names each car, and the
  // order's frozen set marks the cars a replay wipe leaves it unable to place.
  // Its return is the hold `diffOvertakes` takes below, a same-tick flag one
  // step hands another (#1559): while the window is open every place that
  // changes hands is the visit's, never an overtake. A throw leaves it `false`,
  // the behaviour before #1756 (the overtake diff seeds at the `OnPitRoad`
  // falling edge). It runs after `diffPitLane`, whose `pitLane.entered` ends
  // the stop's line (`endsOn`); that order is safe only because the diff never
  // publishes on a tick the player is in the pit lane, which
  // `diff/pit-stop-position.test.ts` proves for the `ends-on-order.test.ts`
  // exemption.
  let heldForPitStop = false;

  steps.live("diffPitStopPosition", pending, () => {
    heldForPitStop = diffPitStopPosition(
      self.state.pitStopPosition,
      telemetry,
      stallVisit,
      approachUnconfirmed,
      canonicalPositions,
      self.state.positionFrozen,
      sessionInfo,
      isRaceSession,
      isMultiClass,
      playerCarIdx,
      now,
      emit,
      self.pitStopPositionLogger,
    );
  });

  // Overtake gain / loss (issues #574, #1758): detected in the canonical
  // order's class projection in a multi-class race and its overall rank
  // otherwise, with the class neighbour (pace car excluded) for the gap gate
  // in class space. The other families' facts arrive as values: the freeze
  // sets `updatePositionTracking` wrote this tick (the retirement
  // classifier), the order's source (a grid tick arms the race-start seed)
  // and the start-grid view (the slot that seed reads). The pit-stop hold
  // above (issue #1756) puts it on its pit-road path for the whole window.
  //
  // Pit cycles (issue #943): the pit-place tracker's view above gives each
  // crossing of the player its cause, and the learned pit-lane landmarks say
  // when the player is past the pits, read only while the quiet window (issue
  // #1990) is open. The diff returns the cars behind a change it confirmed,
  // valid for this tick;
  // nothing reads them until #942's diff takes them from here.
  steps.live("diffOvertakes", pending, () => {
    diffOvertakes(
      self.state.overtakes,
      self.state.pitCycle,
      telemetry,
      playerCarIdx,
      isRaceSession,
      isMultiClass,
      trackLengthMeters,
      now,
      emit,
      canonicalPositions,
      {
        positionFrozen: self.state.positionFrozen,
        positionJustReleased: self.state.positionJustReleased,
        paceCars,
        orderSource,
        startGrid,
        heldForPitStop,
        approachUnconfirmed,
        pitEntryWaitMs: pitEntryConfirmWaitS(pitConfirmDistanceM) * 1000,
        carPitPlaces,
        heldBeforeLeavingWorld: (carIdx) => heldBeforeLeavingWorld(self.state, carIdx),
        readPitLaneLandmarks: () => resolvePitLaneLandmarks(self.pitLaneLearner),
      },
      steps.runUnit,
    );
  });
  // The race start settled (issue #1924, epic #623): once the player has
  // driven `START_SETTLED_LAP_FRACTION` of a lap since the green, in the car
  // and off pit road, `position.startSettled` counts the places made against
  // the cars that took the start. It reads the start grid through the view
  // the step above returned (`starterOrder`, `startingSlot`), during this
  // tick only, and this tick's canonical order for the live side; a `null`
  // view publishes nothing this tick. After `diffOvertakes` as the spec
  // places it, so after `diffPitLane` too, whose `pitLane.entered` ends the
  // start review (`endsOn`). That order is safe only because the diff abandons
  // on the tick `OnPitRoad` reads true and never publishes on it, which
  // `diff/start-settled.test.ts` proves for the `ends-on-order.test.ts`
  // exemption.
  steps.live("diffStartSettled", pending, () =>
    diffStartSettled(
      self.state.startSettled,
      telemetry,
      startGrid,
      canonicalPositions,
      isRaceSession,
      isMultiClass === true,
      playerCarIdx,
      emit,
      self.startSettledLogger,
    ),
  );
  // Gap tracking (issue #933): crossing-time traces + class-neighbor live
  // gaps + relevance/threshold callout events. Consumes the same canonical
  // frozen order as diffOvertakes; the pace car is excluded explicitly
  // because the canonical order carries no pace-car filter of its own. The
  // player's distance to their own chequered flag caps the
  // closing-announcement horizon (a catch that completes after the player's
  // flag is never announced, #1380) — see `resolveGapLapsRemaining`.
  // `diffLeaderWhite` ran earlier this tick, so the post-expiry crossing
  // marker is current. The player's finish is read at the crossing, not
  // from `raceFinish` alone: `diffLaps` records that only when it emits the
  // lap, after its lap-time and standings waits, while `diffFlags` and
  // `diffLaps`' crossing record, both earlier this tick, have already
  // written what `tookChequeredAt` reads. The estimate is read from
  // telemetry for this one diff, so it is part of its step (#1559).
  //
  // The car-progress step (issue #1572) runs first, once: it holds the gate
  // on when race progress is traced, appends each car's reading — the live
  // line-progress step's, handed in (issue #1742) — to its trace in the
  // `carProgress` slice and hands the tick's readings on as a value. No
  // readings (the live step threw) fail its gate. A throw reads as the failed
  // gate (`null`), never as the last tick's readings, which would be stale
  // progress stamped as this tick's.
  const carProgressTick = steps.fallbackValue("stepCarProgress", null, () =>
    stepCarProgress(self.state.carProgress, telemetry, isRaceSession, playerCarIdx, canonicalPositions, liveReadings),
  );
  // The class neighbours and class leader `diffGaps` resolved this tick, a
  // same-tick fact handed on as a returned value (#1559): `null` on a tick it
  // resolved none, and when the step threw. The sector timer (issue #1572)
  // takes it from here, with `carProgressTick`, right after this step.
  // Declared with a cast so the type survives the assignment in the closure.
  let classNeighbors = null as StandingsNeighbors | null;

  steps.live("diffGaps", pending, () => {
    classNeighbors = diffGaps(
      self.state,
      telemetry,
      carProgressTick,
      playerCarIdx,
      paceCars,
      canonicalPositions,
      self.getGapAlertThresholdSeconds,
      emit,
      // Only a race has a horizon; in any other session the progress step's
      // gate has refused the tick and `diffGaps` blanks and returns on it, so
      // the estimate is not computed there.
      isRaceSession
        ? resolveGapLapsRemaining(telemetry, canonicalPositions, self.state.leaderWhitePostExpiryCrossed, {
            carIdx: playerCarIdx,
            avgLapTimeS: fuelLapsLeftStats(self).avgLapTime,
            finished: hasPlayerFinished(self.state, telemetry),
          })
        : null,
      self.getGapMinChangeSeconds,
      trackLengthMeters,
      // `diffCaution` ran earlier this tick, so this is the current phase —
      // which is what keeps a gap call off the very tick a caution is thrown
      // and lets the restart mark stop on the green's own tick (issue #1171).
      self.state.cautionPhase !== "none",
    );
  });

  // The sector timer (issue #1572): every car's sector times, interpolated
  // between this progress tick and the one before, and the cars the player is
  // compared with. Right after `diffGaps`, whose neighbours it records; it
  // reads none of that diff's state and publishes nothing. A progress tick the
  // step threw on reads as no tick, never as a broken lap, and a wider tick
  // pair after it is caught by the timer's own span bound. The caution phase
  // is the one `diffCaution` settled earlier this tick.
  steps.run("diffSectorTimes", () =>
    diffSectorTimes(
      self.state.sectorTimes,
      carProgressTick,
      trackSectors,
      telemetry.CarIdxTrackSurface as number[] | undefined,
      self.state.cautionPhase !== "none",
      classNeighbors,
      steps.runUnit,
    ),
  );

  return { carProgressTick, classNeighbors, carPitPlaces };
}

/**
 * Publish one event in the live envelope. `telemetry` is the tick's; `null`
 * only for the pause listener's edge before any tick ({@link publishPauseChange}),
 * which the catalog's `unknown` envelope telemetry allows.
 */
function publish(
  self: TranslatorInstance,
  pending: PendingEvent,
  telemetry: TelemetryData | null,
  timestamp: number,
): void {
  const envelope = {
    event: pending.event,
    timestamp,
    telemetry,
    data: pending.data,
  } as SimEventMap[SimEventName];
  self.bus.publish(envelope);
}

/**
 * The shared {@link classifySession} bucket of iRacing's raw `SessionType`,
 * with an unreadable one (`""`) read as "race": the safe default for the
 * session-start conditions and the session-change latch, which classify only
 * once the raw value is non-empty anyway.
 */
function classifySessionType(raw: string): SessionCategory {
  return classifySession(raw)?.category ?? "race";
}

/**
 * Stricter variant of {@link classifySessionType} for the `lap.completed`
 * payload (issue #555): unresolved or unrecognized raw values return
 * `undefined` so the bus event omits `sessionType` rather than reporting a
 * false-positive "race" classification. Used only by `diffLaps` — callers
 * outside `lap.completed` retain the looser {@link classifySessionType}
 * because its "race" default is the right safe choice when the session info
 * isn't yet available. The practice and qualifying buckets are the shared
 * classifier's; only a session type naming "Race" counts as a race here, so a
 * Warmup or a future name is left out rather than guessed.
 */
function classifyLapSessionType(raw: string): SessionCategory | undefined {
  const category = classifySession(raw)?.category;

  if (category === "race" && !raw.includes("Race")) return undefined;

  return category;
}

function resolvePlayerCarIdx(sessionInfo: Record<string, unknown> | null): number {
  if (!sessionInfo) return -1;

  const driverInfo = sessionInfo.DriverInfo as Record<string, unknown> | undefined;

  return (driverInfo?.DriverCarIdx as number) ?? -1;
}

/**
 * Reads `DriverInfo.DriverSetupName` from session YAML, returning `undefined`
 * when missing or not a non-empty string (issue #625).
 */
function resolveDriverSetupName(sessionInfo: Record<string, unknown> | null): string | undefined {
  if (!sessionInfo) return undefined;

  const driverInfo = sessionInfo.DriverInfo as Record<string, unknown> | undefined;
  const name = driverInfo?.DriverSetupName;

  return typeof name === "string" && name !== "" ? name : undefined;
}

/**
 * Player's pit-box position as a 0–1 fraction of the lap, from
 * `SessionInfo.DriverInfo.DriverPitTrkPct` (issue #600). iRacing reports the
 * box up front, so the pit-box count-in works on the very first stop without
 * having to learn the location. Returns `null` when session info is missing or
 * the value is out of the open (0, 1) range (iRacing uses 0 / out-of-range as
 * the "no assigned box" sentinel) — the count-in diff then stays silent.
 *
 * @internal Exported for testing.
 */
export function resolvePitBoxTrkPct(sessionInfo: Record<string, unknown> | null): number | null {
  if (!sessionInfo) return null;

  const driverInfo = sessionInfo.DriverInfo as Record<string, unknown> | undefined;
  const pct = driverInfo?.DriverPitTrkPct;

  if (typeof pct !== "number" || pct <= 0 || pct >= 1) return null;

  return pct;
}

/**
 * Player's standings snapshot pulled from
 * `SessionInfo.Sessions[current].ResultsPositions[player]` (issue #566). The
 * authoritative leaderboard source, used in preference to the live
 * `PlayerCarPosition` / `PlayerCarClassPosition` telemetry fields — the latter
 * can transiently read 0 at the lap-completion tick in qualifying while the
 * sim recomputes order.
 *
 * `lapsComplete` is paired with the position fields so the lap diff can verify
 * ResultsPositions has caught up to the lap counter before emitting the
 * `lap.completed` event (the standings table updates a tick or two after the
 * lap counter increments).
 *
 * `classPosition` is the **raw 0-indexed value** from `ResultsPositions`. The
 * diff converts to 1-indexed (`+1`) when populating the event payload so it
 * matches the `PlayerCarClassPosition` telemetry convention.
 *
 * Returns `null` when session info / current session / player entry isn't
 * resolvable — the diff treats null as "ResultsPositions unavailable for this
 * tick" and waits (up to a timeout) before emitting.
 */
export type PlayerResultsSnapshot = {
  lapsComplete: number;
  /** 1-indexed overall position. */
  position: number;
  /** Raw 0-indexed class position straight from `ResultsPositions`. */
  classPosition: number;
};

/**
 * Look up the player's `ResultsPositions` entry for the **current** session
 * (matched by `SessionNum`, not array index — the Sessions array order isn't
 * a contract). Returns `null` when any step misses.
 */
function resolvePlayerResultsSnapshot(
  sessionInfo: Record<string, unknown> | null,
  playerCarIdx: number,
  currentSessionNum: number,
): PlayerResultsSnapshot | null {
  if (!sessionInfo || playerCarIdx < 0) return null;

  const info = sessionInfo.SessionInfo as Record<string, unknown> | undefined;
  const sessions = info?.Sessions as Array<Record<string, unknown>> | undefined;

  if (!Array.isArray(sessions)) return null;

  const currentSession = sessions.find((s) => s.SessionNum === currentSessionNum);

  if (!currentSession) return null;

  const results = currentSession.ResultsPositions as Array<Record<string, unknown>> | undefined;

  if (!Array.isArray(results)) return null;

  const entry = results.find((r) => r.CarIdx === playerCarIdx);

  if (!entry) return null;

  const lapsComplete = typeof entry.LapsComplete === "number" ? entry.LapsComplete : -1;
  const position = typeof entry.Position === "number" ? entry.Position : 0;
  const classPosition = typeof entry.ClassPosition === "number" ? entry.ClassPosition : -1;

  return { lapsComplete, position, classPosition };
}

/**
 * Whether the current session has more than one distinct car class on track
 * (issue #566). Returns `null` when session info isn't available so the
 * lap-completed diff can omit `isMultiClass` from the payload rather than
 * fabricate a default. Filters out the pace car and spectators — those
 * entries share `CarClassID: -1` (pace car) or aren't competing for
 * position. A single class with a pace car is still single-class.
 *
 * Exported for the scenario harness (issue #1874), whose shortcut
 * preconditions ask this reader rather than restate its rule.
 */
export function resolveIsMultiClass(sessionInfo: Record<string, unknown> | null): boolean | null {
  if (!sessionInfo) return null;

  const driverInfo = sessionInfo.DriverInfo as Record<string, unknown> | undefined;
  const drivers = driverInfo?.Drivers as Array<Record<string, unknown>> | undefined;

  if (!Array.isArray(drivers)) return null;

  const classIds = new Set<number>();

  for (const driver of drivers) {
    if (driver.CarIsPaceCar === 1) continue;

    if (driver.IsSpectator === 1) continue;

    const id = driver.CarClassID;

    if (typeof id === "number" && id >= 0) classIds.add(id);
  }

  return classIds.size > 1;
}

/**
 * The cache key every per-track, per-session cache of the translator is keyed
 * by (issue #1573): `${TrackID}|${SessionNum}`, from `WeekendInfo.TrackID` and
 * the tick's `SessionNum`, each `""` when absent. The track length (#574), the
 * corner markers (#888), the pit speed limit and the track's sectors (#1573)
 * all invalidate on it, so a new track, or a new session at the same track,
 * re-resolves each of them the same way. Built here once, so no cache can key
 * differently from the others.
 *
 * @internal Exported for testing.
 */
export function trackSessionKey(sessionInfo: Record<string, unknown>, telemetry: TelemetryData): string {
  const weekend = sessionInfo.WeekendInfo as Record<string, unknown> | undefined;

  return `${String(weekend?.TrackID ?? "")}|${String(telemetry.SessionNum ?? "")}`;
}

/**
 * Read `SessionInfo.WeekendInfo.TrackLength` ("X.XXX km" or "X.XXX miles") in
 * meters and cache the result on the `trackLength` slice keyed by
 * {@link trackSessionKey} (issue #574). Returns `null` when the YAML hasn't been
 * seen yet, the field is absent, or the format doesn't parse — the overtake
 * diff treats null as "no gap data" and lets emissions through without the
 * physical-gap gate. Re-parses automatically on track or session change since
 * the cache key invalidates.
 */
function resolveTrackLengthMeters(
  slice: TrackLengthState,
  sessionInfo: Record<string, unknown> | null,
  telemetry: TelemetryData,
): number | null {
  if (!sessionInfo) return slice.meters;

  const trackId = trackSessionKey(sessionInfo, telemetry);

  if (trackId !== slice.key) {
    slice.key = trackId;
    slice.meters = null;
  } else if (slice.meters !== null) {
    return slice.meters;
  }

  // The parse itself is `parseTrackLengthMeters` (`track-type.ts`), a pure
  // function of the session info; only the cache lives here.
  slice.meters = parseTrackLengthMeters(sessionInfo);

  return slice.meters;
}

/**
 * Resolve (and cache) the bundled corner markers for the current track
 * (issue #888). Keyed by {@link trackSessionKey} like the track-length cache;
 * re-resolves when the key changes and retries while null in case the first
 * YAML tick lacked `TrackName`. Returns `null` for tracks not in the dataset.
 */
function resolveCornerMarkersCached(
  slice: CornerNameState,
  sessionInfo: Record<string, unknown> | null,
  telemetry: TelemetryData,
): CornerMarker[] | null {
  if (!sessionInfo) return slice.markers;

  const weekend = sessionInfo.WeekendInfo as Record<string, unknown> | undefined;
  const key = trackSessionKey(sessionInfo, telemetry);

  if (key !== slice.markersKey) {
    slice.markersKey = key;
    slice.markers = null;
  } else if (slice.markers !== null) {
    return slice.markers;
  }

  const trackName = typeof weekend?.TrackName === "string" ? weekend.TrackName : "";

  if (trackName !== "") slice.markers = resolveCornerMarkers(trackName);

  return slice.markers;
}

/**
 * Resolve (and cache) the current track's sector starts (issue #1573) from
 * `SplitTimeInfo.Sectors`, through `extractSectorStarts`, which returns `null`
 * for sectors it cannot count from the start/finish line. Keyed by
 * {@link trackSessionKey} like the corner markers: re-resolves when the key
 * changes. A null is retried only while the session info has not carried the
 * `Sectors` list, in case the first read lacked `SplitTimeInfo`; once a parse
 * has seen the list its result stands for the key (`settled`), so sectors that
 * fail validation are not re-parsed on every tick of the session. Absent
 * session info keeps what the slice holds.
 */
function resolveTrackSectorsCached(
  slice: TrackSectorsState,
  sessionInfo: Record<string, unknown> | null,
  telemetry: TelemetryData,
): readonly number[] | null {
  if (!sessionInfo) return slice.starts;

  const key = trackSessionKey(sessionInfo, telemetry);

  if (key !== slice.key) {
    slice.key = key;
    slice.starts = null;
    slice.settled = false;
  } else if (slice.starts !== null || slice.settled) {
    return slice.starts;
  }

  slice.starts = extractSectorStarts(sessionInfo);

  const splitTimeInfo = sessionInfo.SplitTimeInfo as Record<string, unknown> | null | undefined;

  slice.settled = Array.isArray(splitTimeInfo?.Sectors);

  return slice.starts;
}

function resolvePitSpeedLimit(
  self: TranslatorInstance,
  sessionInfo: Record<string, unknown> | null,
  telemetry: TelemetryData,
): number {
  if (!sessionInfo) return self.pitSpeedLimitMps;

  const weekend = sessionInfo.WeekendInfo as Record<string, unknown> | undefined;
  const trackId = trackSessionKey(sessionInfo, telemetry);

  // Track or session changed — invalidate the cache. We re-parse below; if
  // the new session YAML is missing or malformed, the cached limit resets
  // to 0 so `diffLimiter` won't fire `limiter.speeding` against a stale
  // threshold from the previous track.
  if (trackId !== self.pitSpeedLimitKey) {
    self.pitSpeedLimitKey = trackId;
    self.pitSpeedLimitMps = 0;
  } else if (self.pitSpeedLimitMps > 0) {
    return self.pitSpeedLimitMps;
  }

  // The string is parsed by the shared reader (#1476), which returns what was
  // published — value, unit, decimals — and leaves the correction below to us.
  const parsed = parseTrackPitSpeedLimit(weekend?.TrackPitSpeedLimit);

  if (parsed) {
    const { value, decimals } = parsed;
    const toMps = parsed.unit === "mph" ? 0.44704 : 1 / 3.6;

    // Recover the value iRacing rounded away (issue #1059). This is NOT a
    // tolerance and must not be removed as one — two specs argue against
    // grace margins, so it is at real risk of being read as a reintroduced
    // margin. `TrackPitSpeedLimit` is published as a fixed-decimal string,
    // and at an imperial-native track that string is a CONVERTED value:
    // 45.00 mph is 72.420480 kph, published "72.42 kph", which parses back
    // to a threshold 0.00048 kph BELOW the true limit. A car held exactly
    // at the posted limit then satisfies `speed > limit` and the cue fires
    // — which is precisely what a pit limiter does, indefinitely.
    //
    // So the parsed number is not the limit; it is the limit ±half a unit
    // in the last published decimal place. Taking the TOP of that window is
    // the only choice that satisfies the acceptance criterion ("can't
    // happen while driver is within speed limit"): wherever the truth lies
    // in the window, a compliant car is at or under our threshold. The cost
    // is tolerating under half a unit of genuine overspeed — 0.005 kph on
    // the two-decimal strings iRacing actually publishes.
    // Correct ONLY when the publisher actually used decimals. With none, we
    // cannot tell "60" meaning exactly 60 from "60" meaning 59.5–60.4, and
    // half a unit there is 0.5 km/h — 1.67x the deliberate limiter buffer,
    // granted unconditionally to every car, which is the blanket grace
    // margin this change exists to refuse. A rounded conversion also gives
    // itself away by being un-round (72.42), whereas a bare integer is far
    // more likely to be exact. So no decimals means no correction, which is
    // simply the behaviour that shipped before this fix.
    //
    // This threshold feeds `diffLimiter` as well as `diffPitSpeeding`, so an
    // over-wide window here would silently widen `limiter.speeding` too.
    const halfUnit = decimals >= 1 ? 0.5 * Math.pow(10, -decimals) : 0;

    // A published zero must stay indistinguishable from an unparsed one:
    // `pitSpeedLimitMps > 0` is the "limit unknown, stay disarmed" sentinel
    // in BOTH consumers, and adding halfUnit to a 0 would arm them against a
    // ~0 threshold — a cue firing at walking pace and never ending.
    if (value > 0) self.pitSpeedLimitMps = (value + halfUnit) * toMps;
  }

  return self.pitSpeedLimitMps;
}
