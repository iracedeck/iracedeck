/**
 * The sim's query side as the Race Engineer reads it (#1349, #1378).
 *
 * One object, built once by the sim phase, so the wiring never imports a
 * translator's getters at a call site and the harness can pass the same
 * object. Declared member by member rather than derived from what the
 * translator happens to export, so the surface the catalog may read is this
 * list and nothing else. `state` is the sim-neutral one (#714), the same source
 * the deck draws its keys from; the other members are iRacing-shaped, their
 * payload types the translator's own, and go as the state gains their fields.
 * Nothing a deck host needs is added here (#1500 declares its own interface in
 * `plugin-runtime`).
 *
 * The only value imports are the getters {@link createIracingSimRuntime}
 * assembles; every payload type is imported type-only.
 */
import type {
  PitReadbackSnapshot,
  QualifyingInvalidationSnapshot,
  RaceStartConditions,
  SessionClass,
  SessionStartConditions,
} from "@iracedeck/event-bus";
import type { RoadCars } from "@iracedeck/race-model";
import type { SimStateSource } from "@iracedeck/sim-contract";
import {
  type CautionEpisode,
  type CautionGap,
  type CautionPhase,
  getCarNumber,
  getCautionEpisode,
  getCautionGap,
  getCautionPhase,
  getDriverFirstName,
  getDriverSetupName,
  getLatestTelemetry,
  getLiveCarPosition,
  getLiveGaps,
  getNearestCarGapMeters,
  getOvertakeTelemetryGate,
  getPaceLineup,
  getPlayerInPitLane,
  getPlayerInPitStall,
  getPlayerOnOvalTrack,
  getQualifyingInvalidationSnapshot,
  getRaceStartConditions,
  getRacingClassNeighbors,
  getReadbackSnapshot,
  getRoadCars,
  getRollingStartFormation,
  getSectorComparison,
  getSessionClass,
  getSessionStartConditions,
  getStandingStart,
  getTrackDirection,
  isCarInPitLane,
  isDamageRepairNeeded,
  isPitActionsAllowed,
  isPlayerFinalLapStarted,
  isPlayerSessionOver,
  isRaceFinished,
  isUnderFullCourseCaution,
  type LiveGaps,
  type LivePosition,
  onTranslatorTick,
  type OvertakeTelemetryGate,
  type PaceLineup,
  type RacingClassNeighbors,
  type RollingStartFormation,
  type SectorComparisonSnapshot,
  type TelemetryData,
  type TrackDirection,
} from "@iracedeck/sim-events-iracing";

/**
 * Every read the Race Engineer makes of the running sim. A member's
 * no-translator value — what it answers before the translator is initialised
 * or after it is reset — is on the member, so injecting nothing changes
 * nothing for a caller that wires no reader.
 */
export interface SimRuntime {
  /** One car's number exactly as the session spells it (#1172); `null` when the session cannot name the car, for the pace car, and with no translator. */
  getCarNumber(carIdx: number): string | null;
  /** The first name of whoever drives a car now (#2230); `null` as for {@link getCarNumber}. */
  getDriverFirstName(carIdx: number): string | null;
  /** WHICH caution is out (#1286): an id that never repeats plus its first readable follow car; `null` outside one. */
  getCautionEpisode(): CautionEpisode | null;
  /** The gap to the car you line up behind under caution, and whether closing it is warranted (#1168); `null` while the player holds no pace row. */
  getCautionGap(): CautionGap | null;
  /** WHICH stage the full-course caution is in (#1127); `"none"` outside one. */
  getCautionPhase(): CautionPhase;
  /** The loaded setup's file name, for the setup-mismatch warning (#625); `undefined` when unknown. */
  getDriverSetupName(): string | undefined;
  /** The latest telemetry tick as the sim reported it; `null` before the first tick or once disconnected. */
  getLatestTelemetry(): TelemetryData | null;
  /** One car's canonical live position in both projections (`race-positions.md`); `null` when unknown. */
  getLiveCarPosition(carIdx: number): LivePosition | null;
  /** The live gaps to the cars ahead and behind (#933); `null` when unavailable. */
  getLiveGaps(): LiveGaps | null;
  /** Distance in metres to the nearest car on track, for the spotter's clear buffer (#651); `null` when unavailable. */
  getNearestCarGapMeters(): number | null;
  /** The telemetry half of the overtake gate (#574); `null` when telemetry is unavailable. */
  getOvertakeTelemetryGate(): OvertakeTelemetryGate | null;
  /** The pace lineup the caution and formation callouts name cars from (#1127, #1167); `null` outside one. */
  getPaceLineup(): PaceLineup | null;
  /** The qualifying lap-invalidation snapshot (#567); `null` when it cannot be built. */
  getQualifyingInvalidationSnapshot(): QualifyingInvalidationSnapshot | null;
  /** The race-start brief's conditions (#568); `null` when they cannot be read. */
  getRaceStartConditions(): RaceStartConditions | null;
  /** The queued pit services as of the latest tick (#481); `null` when unavailable. */
  getReadbackSnapshot(): PitReadbackSnapshot | null;
  /** WHICH rolling-start formation is running (#1167); `null` while none is. */
  getRollingStartFormation(): RollingStartFormation | null;
  /** The sector comparison (#1572): the track's sector count and, for the player, the class leader and the two class neighbours, each car's recent laps' sector times with a clean flag, its car number and its live gap to the player; `null` outside a race, with no sectors or before the translator runs. Facts only: the reference and every threshold are the catalog's. */
  getSectorComparison(): SectorComparisonSnapshot | null;
  /** The session classified by the translator's one classifier (#1587): practice / qualifying / race and whether it is a solo qualifying run; `null` when unavailable. */
  getSessionClass(): SessionClass | null;
  /** The session-start brief's conditions (#542); `null` when they cannot be read. */
  getSessionStartConditions(): SessionStartConditions | null;
  /** The track's rotation direction, for the spotter's road / oval terminology (#651); `Neutral` when unknown. */
  getTrackDirection(): TrackDirection;
  /** Whether the car needs a repair, debounced by the translator (#1138); `null` before the first damage read. */
  isDamageRepairNeeded(): boolean | null;
  /** Whether the session is on an oval, dirt ovals included, by the test the caution lanes use (#934); `null` with no translator or no session info. */
  isOvalTrack(): boolean | null;
  /** Whether the pit-service toggle confirmations may speak right now (#476). */
  isPitActionsAllowed(): boolean;
  /** Whether the player has started their own last lap of the session — true from that lap's start (which the session's chequered flag being out also implies) until the session changes; `null` before the first tick, with no translator, or while the session type has not been read yet and its chequered flag is not out (once read it is kept through a failed read, #1773) — the flag answers `true` on its own (#1702). */
  isPlayerFinalLapStarted(): boolean | null;
  /** Whether the player's car is in the pit lane on the latest tick (#1926): `OnPitRoad`, or a pit-lane surface (the stall or the approach lane), the one rule the translator states for the player; `null` before the first tick, with no translator, or once disconnected. The catalog's pit-road check reads it in place of raw track-surface values. */
  isPlayerInPitLane(): boolean | null;
  /** Whether the player's car is in its pit stall on the latest tick (#1742), the translator's one reading of `PlayerCarInPitStall`; `null` before the first tick, with no translator, or once disconnected. The pit-limiter's missing-limiter speak gate reads it in place of the raw telemetry field. */
  isPlayerInPitStall(): boolean | null;
  /** Whether another car is in its pit lane or stall as of the latest tick (#1995), by the translator's pit-place tracker; `null` for a car not seen yet, before the first tick, with no translator, or once disconnected. */
  isCarInPitLane(carIdx: number): boolean | null;
  /** Whether the session is over for the player on the latest live tick (#2114): in a race from their own finish on, known at the crossing itself and not when the lap is counted; elsewhere once the session is chequered; `false` with no translator. */
  isPlayerSessionOver(): boolean;
  /** Whether the race has finished for the player this session (#569). */
  isRaceFinished(): boolean;
  /** The cars one place ahead and behind in class that are racing now (#1117); `null` when the player is not. */
  getRacingClassNeighbors(): RacingClassNeighbors | null;
  /** The nearest car on each side on the road, any class and any lap (#1981); `null` when the player is not on it. */
  getRoadCars(): RoadCars | null;
  /** Whether the race starts from a standing grid rather than behind the pace car (#480); `false` when unknown. */
  isStandingStart(): boolean;
  /** Whether a full-course caution is out (#1127). */
  isUnderFullCourseCaution(): boolean;
  /** Calls `listener` after every update from the sim, a lost connection included, once the reads above answer for it (#2110). Returns the unsubscribe. */
  onTick(listener: () => void): () => void;
  /** The neutral state (#714), read by the buttons and the callouts alike. */
  readonly state: SimStateSource;
}

/**
 * The iRacing translator's getters, the one implementation of
 * {@link SimRuntime}. The translator itself is initialised by the caller
 * first. Five members' translator names differ: `isStandingStart`, over the
 * translator's `getStandingStart`, `isPlayerInPitLane`, over its
 * `getPlayerInPitLane`, `isPlayerInPitStall`, over its `getPlayerInPitStall`,
 * `isOvalTrack`, over its `getPlayerOnOvalTrack`, and `onTick`, over its
 * `onTranslatorTick`.
 *
 * @param state - The one neutral state source, from `createIracingStateSource`
 */
export function createIracingSimRuntime(state: SimStateSource): SimRuntime {
  return {
    getCarNumber,
    getCautionEpisode,
    getCautionGap,
    getCautionPhase,
    getDriverFirstName,
    getDriverSetupName,
    getLatestTelemetry,
    getLiveCarPosition,
    getLiveGaps,
    getNearestCarGapMeters,
    getOvertakeTelemetryGate,
    getPaceLineup,
    getQualifyingInvalidationSnapshot,
    getRaceStartConditions,
    getReadbackSnapshot,
    getRacingClassNeighbors,
    getRoadCars,
    getRollingStartFormation,
    getSectorComparison,
    getSessionClass,
    getSessionStartConditions,
    getTrackDirection,
    isCarInPitLane,
    isDamageRepairNeeded,
    isOvalTrack: getPlayerOnOvalTrack,
    isPitActionsAllowed,
    isPlayerFinalLapStarted,
    isPlayerInPitLane: getPlayerInPitLane,
    isPlayerInPitStall: getPlayerInPitStall,
    isPlayerSessionOver,
    isRaceFinished,
    isStandingStart: getStandingStart,
    isUnderFullCourseCaution,
    onTick: onTranslatorTick,
    state,
  };
}
