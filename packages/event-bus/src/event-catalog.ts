/**
 * Canonical sim-event catalog.
 *
 * The event catalog is the single source of truth for the names and shapes
 * of events that flow through `@iracedeck/event-bus`. Publishers and
 * subscribers both index into `SimEventMap` by event name and receive a
 * fully typed envelope.
 *
 * See `docs/plans/2026-04-19-audio-architecture-design.md` §6 for the
 * rationale behind the event names and the transition/value-change split.
 */

/**
 * Event envelope. Every published sim event carries the name, timestamp,
 * the current-tick telemetry snapshot, and an event-specific payload.
 *
 * `TTelemetry` defaults to `unknown` so this package stays sim-agnostic:
 * the canonical `SimEventMap` below binds every entry at the default. Sim
 * translators that want typed telemetry on subscribers' envelopes declare
 * their own bound envelope (e.g. `SimEvent<TEvent, TData, TelemetryData>`)
 * and expose it via a parallel typed map; the bus itself dispatches on
 * event name and does not need to know the telemetry type.
 */
export type SimEvent<TEvent extends string, TData, TTelemetry = unknown> = {
  event: TEvent;
  timestamp: number;
  telemetry: TTelemetry;
  data: TData;
};

/**
 * Payload type for events that carry no event-specific data beyond the
 * envelope. Pure transition events (e.g. `pitLane.entered`, `engine.startup`)
 * use this permanently; events that need a payload bind a concrete shape
 * in their catalog entry.
 */
export type EmptySimEventPayload = Record<string, never>;

/**
 * Proximity radar state. Sim-agnostic string union so future translators
 * (AC, rFactor, …) can emit the same `radar.changed` shape without
 * redefining it.
 */
export type RadarState = "clear" | "left" | "right" | "both" | "two-left" | "two-right";

/** Pit service toggle categories that can be individually enabled/disabled. */
export type PitServiceKind = "fuel" | "windshield" | "fastRepair";

/**
 * The laps to go `race.lapsRemaining.crossed` is published at (issue #939),
 * largest first. Shared by the translator that publishes a mark and the
 * callout that has a setting and a clip for each. None at 1: the leader's
 * white flag (`flag.white-leader.raised`) is that moment.
 */
export const RACE_LAPS_REMAINING_MARKS = [400, 300, 200, 100, 50, 25, 20, 15, 10, 5, 3, 2] as const;

/** One of {@link RACE_LAPS_REMAINING_MARKS}. */
export type RaceLapsRemainingMark = (typeof RACE_LAPS_REMAINING_MARKS)[number];

/**
 * The minutes to go `race.timeRemaining.crossed` is published at (issue
 * #939), largest first: every full hour from 23 down to 1, then the minute
 * marks. Always minutes, so a full hour is a multiple of 60.
 */
export const RACE_TIME_REMAINING_MARKS = [
  1380,
  1320,
  1260,
  1200,
  1140,
  1080,
  1020,
  960,
  900,
  840,
  780,
  720,
  660,
  600,
  540,
  480,
  420,
  360,
  300,
  240,
  180,
  120,
  60,
  50,
  40,
  30,
  20,
  15,
  10,
  5,
] as const;

/** One of {@link RACE_TIME_REMAINING_MARKS}. */
export type RaceTimeRemainingMark = (typeof RACE_TIME_REMAINING_MARKS)[number];

/**
 * Pit-box count-in distance marks (issue #600). One per spoken cue as the
 * driver closes on their pit box: `five`..`one` are the numeric countdown,
 * `pit-now` is the final "stop here" cue. Sim-agnostic string union so any
 * future translator can emit the same `pitBox.countdown` shape; the audio
 * scenario maps each mark to its own clip. The marks are spaced by remaining
 * distance to the box (`DriverPitTrkPct`), not by time, so the count tracks
 * the approach regardless of pit-lane speed.
 */
export type PitBoxMark = "five" | "four" | "three" | "two" | "one" | "pit-now";

/** Flag scope — "local" is a sector/area yellow, "full" is a full-course yellow. */
export type FlagScope = "local" | "full";

/** Which lane a car lines up in on a double-file restart. `inside` is pace line 0 (measured on an oval; see the #1127 spec). */
export type CautionLine = "inside" | "outside";

/** Which standings neighbor a gap event refers to (issue #933). */
export type GapSide = "ahead" | "behind";

/**
 * Who a pitting opponent is relative to the player (issue #622). `"others"`
 * stands for the rest of a group that went in together (issue #1995). Sim-agnostic string union so future translators can
 * emit the same `opponentPit.entered` shape.
 */
export type OpponentPitRelation = "leader" | "ahead" | "behind" | "nearby" | "others";

/**
 * Pre-start countdown thresholds (issue #480). One value per spoken number as
 * the standing-start `SessionTimeRemain` crosses each mark in the trustworthy
 * pre-start window. Sim-agnostic literal union (mirrors {@link PitBoxMark}) so
 * any future translator can emit the same `startLight.countdown.raised` shape;
 * the audio scenario maps each value to its own clip.
 */
export type StartCountdownSeconds = 90 | 60 | 30 | 10;

/**
 * Canonical incident-report type (issue #530). Maps the report byte of
 * iRacing's `irsdk_IncidentFlags` onto a sim-agnostic discriminator so future
 * translators (AC, ACC, …) can emit the same `incident.occurred` shape.
 *
 * The audio-scenarios catalog branches one scenario per value:
 *   - OffTrack       — track-limits nudge
 *   - OutOfControl   — composure / get-it-back
 *   - ContactWorld   — light wall rub, no penalty
 *   - CollisionWorld — heavier wall hit, deterministic 2x penalty
 *   - ContactCar     — light car rub, no penalty
 *   - CollisionCar   — heavier car hit, deterministic 4x penalty
 *
 * `RepOffTrackOngoing` (0x03) and `RepCollisionWithWorldOngoing` (0x06) are
 * not surfaced — iRacing's own header notes they are never emitted by the
 * sim. `RepNoReport` (0x00) is suppressed because it carries no actionable
 * type information.
 */
export type IncidentType =
  "off-track" | "out-of-control" | "contact-world" | "collision-world" | "contact-car" | "collision-car";

/**
 * Canonical track-wetness state (issue #526). Mirrors iRacing's
 * `irsdk_TrackWetness` enum but lives here on the sim-agnostic bus so future
 * adapters (AC, ACC, …) can map their own concepts onto the same shape.
 * `Unknown` represents the period before the sim has reported a state — events
 * never fire for transitions involving it.
 */
export enum TrackWetness {
  Unknown = 0,
  Dry = 1,
  MostlyDry = 2,
  VeryLightlyWet = 3,
  LightlyWet = 4,
  ModeratelyWet = 5,
  VeryWet = 6,
  ExtremelyWet = 7,
}

/**
 * Penalty/status flags another car can carry in `CarIdxSessionFlags` (issue
 * #936). String-valued so payloads read naturally in logs and the harness;
 * `Repair` is the meatball — the canonical name follows the sim bit.
 */
export enum OpponentPenaltyFlag {
  Furled = "furled",
  Black = "black",
  Repair = "repair",
  Disqualify = "disqualify",
}

/**
 * Who a flagged car is relative to the player (issue #1274): `"ahead"` is a
 * same-class, same-lap car one to three class positions ahead, `"behind"` the
 * one directly behind, both within the driver's race-gap range. `"others"` is
 * the aggregate tail.
 */
export type OpponentFlagRelation = "ahead" | "behind" | "others";

/** One tire, by the car's own front/rear and left/right (issue #1108). */
export type TireCorner = "lf" | "rf" | "lr" | "rr";

/**
 * A zone of one tire's tread, named from the car's centreline rather than from
 * the sim's left/middle/right (issue #1108): `inside` is the shoulder nearer the
 * centreline. The translator owns the mapping, which mirrors between the two
 * sides of the car.
 */
export type TireZone = "inside" | "middle" | "outside";

/** Remaining tread on one tire, each zone in percent (0–100, unrounded) (issue #1108). */
export type TireCornerWear = {
  inside: number;
  middle: number;
  outside: number;
  /** The lowest of the three zones — the figure that ends the tire's life. */
  tread: number;
  /** The zone `tread` was read from. */
  zone: TireZone;
};

/**
 * The tire-wear report of one pit stop (issue #1108). `heaviest` names the tire
 * with the lowest `tread` and, within it, the zone. Ties resolve to the first in
 * the order lf, rf, lr, rr and, within a tire, inside, middle, outside.
 */
export type TireWearReport = {
  corners: Record<TireCorner, TireCornerWear>;
  heaviest: { corner: TireCorner; zone: TireZone };
};

/**
 * What a Session Info key press asks the Race Engineer to speak
 * (issue #466). Sim-agnostic: every kind is a figure any sim can supply.
 */
export type TelemetryReadoutKind = "fuel-last-lap" | "fuel-average" | "track-temp" | "air-temp";

/** The display unit a readout's `value` is already in (issue #466). */
export type TelemetryReadoutUnit = "liters" | "gallons" | "celsius" | "fahrenheit";

/**
 * Payload of `telemetryReadout.requested` (issue #466). The publisher converts
 * the figure into the driver's display unit and names that unit, so every
 * contract reads the same shape whatever sim produced it.
 *
 * - `value` — the figure in `unit`, unrounded (the audio layer rounds for
 *   speech). `null` only for a fuel kind with no valid lap on record yet.
 * - `laps` — for `fuel-average` only: the laps the average actually covers,
 *   which early in a stint is fewer than the key's window. `null` otherwise.
 */
export type TelemetryReadoutRequest = {
  kind: TelemetryReadoutKind;
  value: number | null;
  unit: TelemetryReadoutUnit;
  laps: number | null;
};

/**
 * Pit-service readback snapshot — the queued-services view the readback
 * scenarios speak to (issue #476). Lives next to the catalog because it's
 * shared between the sim translator (which builds it from current
 * telemetry) and the audio scenarios (which read it at fire time via a
 * resolver closure). Sim-agnostic: any future translator can populate the
 * same shape.
 *
 * Decoupled from `pitService.readbackRequested` event payload (which now
 * carries only `reason`) so that deferred replay reads a fresh snapshot
 * at the moment the engineer speaks rather than the one frozen into the
 * original event.
 */
export type PitReadbackSnapshot = {
  /**
   * `queued` is whether the fuel request is set. `auto` is whether the sim
   * will decide the next stop's fuel itself (iRacing's autofuel, issue #1869);
   * `false` for a car or a sim without such a feature. The readback speaks
   * only `queued`; the autofuel lines check both before they play.
   */
  fuel: { queued: boolean; auto: boolean };
  tires: { lf: boolean; rf: boolean; lr: boolean; rr: boolean };
  compoundChange: { from: number; to: number } | null;
  fastRepair: { queued: boolean; available: boolean };
  windshield: { queued: boolean; available: boolean };
  limiterEngaged: boolean;
  /**
   * Whether the player's car HAS a pit limiter at all — derived from the
   * presence of the `dcPitSpeedLimiterToggle` driver-control field via
   * `hasPitLimiter` (issue #637). Distinct from `limiterEngaged` (limiter
   * currently on). Used to gate the limiter reminder, a call of its own ahead
   * of the readback (issue #2157), so cars without a limiter never hear
   * limiter chatter (issue #639). Sim-agnostic boolean so future translators can map their
   * own capability model onto the same readback shape.
   */
  hasPitLimiter: boolean;
  /**
   * Whether the player's car currently has damage that requires repair —
   * `EngineWarnings & (MandRepNeeded | OptRepNeeded)`. Used by the readback
   * to gate the fast-repair slot: the engineer stays silent about repairs
   * on a clean car, regardless of whether the user happened to queue
   * fast-repair (issue #489). Sim-agnostic boolean so future translators
   * can map their own damage model onto the same readback shape.
   */
  hasDamage: boolean;
};

/**
 * The three buckets a sim's session type collapses into (#1587): what the
 * session-start brief records, what a Race Engineer gate asks ("is this a
 * race"), and the keys of the catalog's `session.type` vocabulary. One name
 * for the union the session-start conditions, the qualifying-invalidation
 * snapshot and the `lap.completed` payload carry. Sim-agnostic: a translator
 * maps its own session names onto it.
 */
export type SessionCategory = "practice" | "qualifying" | "race";

/**
 * The five kinds of session a reader tells apart without folding testing into
 * practice or guessing at a name it does not know (#1111, moved here in #1814):
 * the deck's profile switch maps a profile to each, and usage data counts
 * sessions by it. Deliberately not {@link SessionCategory}: testing and a saved
 * replay are kinds of their own here, and a session the sim names in a way that
 * fits none of the five is `null` at the reader, never a guess. A translator
 * maps its own session names onto it; iRacing's is `classifySessionKind` in
 * `@iracedeck/sim-events-iracing`.
 */
export type SessionKind = "test" | "practice" | "qualifying" | "race" | "replay";

/**
 * A session classified once by the translator, for every reader that must not
 * classify a sim's session strings itself (#1587). Read through
 * `SimRuntime.getSessionClass`, never published on the bus.
 */
export type SessionClass = {
  readonly category: SessionCategory;
  /**
   * A qualifying session the player runs alone, so no other car is on their
   * road (iRacing's "Lone Qualify"): the radar and spotter stay silent in it.
   */
  readonly soloQualifying: boolean;
  /**
   * A session the player runs alone to test, with no event around it
   * (iRacing's "Offline Testing"; a private test day elsewhere). A qualifier
   * within `practice`, the way `soloQualifying` is within `qualifying`, so a
   * reader of `category` alone still treats it as practice; the fuel
   * countdown's Test toggle tells it apart (#1702). `true` with any other
   * category does not occur, by convention.
   */
  readonly testing: boolean;
};

/**
 * A car as the sim names it (#1814): the sim, its id of the car model and its
 * name of it. Sim-agnostic in the way {@link TrackIdentity} is: `sim` says
 * whose terms the other two fields are in.
 */
export type CarIdentity = {
  /**
   * The simulator the car belongs to, e.g. `"iracing"` (lowercase letters,
   * digits and hyphens); every other field is in this sim's terms.
   */
  sim: string;
  /** The sim's id of the car model (iRacing's `CarID`), not of a car in the session. */
  carId: number;
  /** The sim's name of the car model (iRacing's `CarScreenName`). */
  carName: string;
};

/**
 * The session the player is in, described once by the translator for a reader
 * that must not read a sim's session data itself (#1814). Read through a
 * resolver (the iRacing translator's `getSessionDescriptor()`, reaching usage
 * data through `iracing-runtime`'s `UsageSim`), never published on the bus, the
 * way {@link SessionClass} is.
 *
 * General rather than shaped for one reader, and raw: the scheduled length is
 * seconds and laps, not a bucket, and an unknown answer is `null`, never a
 * catch-all value (a reader that sends one, like usage data's `other`, maps
 * `null` itself). It carries no identifier of the event or of anyone in it:
 * the translator reads the sim's ids to classify the event type and returns
 * only the class.
 */
export type SessionDescriptor = {
  /** The sim's id, in the catalog's sim-id grammar (`"iracing"`). */
  readonly sim: string;
  /** null when the sim's session does not fit one of the five kinds. */
  readonly kind: SessionKind | null;
  /**
   * What the session belongs to: an official series event, a hosted online
   * session (AI cars in it or not), a league event, a race against the AI
   * offline, or a test session. null when the sim's description fits none.
   */
  readonly eventType: "official" | "hosted" | "league" | "ai" | "test" | null;
  /** Whether the event is a team event (drivers share a car). */
  readonly team: boolean;
  /** The current session's scheduled length in seconds; null for a session with no time limit. */
  readonly scheduledSeconds: number | null;
  /** The current session's scheduled laps; null for a session with no lap limit. */
  readonly scheduledLaps: number | null;
  /**
   * The track layout in session, its `trackName` the sim's raw name as everywhere
   * a {@link TrackIdentity} appears. Read-only to the end: the translator hands out
   * one frozen object.
   */
  readonly track: Readonly<TrackIdentity>;
  /**
   * The name the sim shows for the track (iRacing's `TrackDisplayName`, falling
   * back to its raw name), for a reader that names the track to people; `""` when
   * the sim gives neither.
   */
  readonly trackDisplayName: string;
  /**
   * The player's own car, read-only like the track; null when the sim has not said
   * (spectating, a replay with no player car).
   */
  readonly car: Readonly<CarIdentity> | null;
  /** The player's car class as the sim names it; `""` when it names none. */
  readonly carClass: string;
};

/**
 * Telemetry-derived half of the session-start readout snapshot (issues #542,
 * #668). Built by the sim translator from live telemetry + session info at the
 * time the session.changed event fires, read at fire time by the session-start
 * scenario via a
 * resolver closure (same deferred-snapshot pattern as {@link PitReadbackSnapshot}).
 *
 * Units are resolved here, not in the scenario: the translator reads iRacing's
 * `DisplayUnits` and converts pit speed / temperatures into the user's display
 * unit so the engineer matches the sim. `pitSpeedLimit` is the exact rounded
 * integer — never stepped — because a rounded-up value would imply a false
 * pit-speed-penalty risk; the scenario skips the pit-speed clause when the
 * value isn't a clip it can speak.
 */
export type SessionStartConditions = {
  sessionType: SessionCategory;
  /** Exact pit speed limit in `speedUnit`, rounded to the nearest integer. */
  pitSpeedLimit: number;
  speedUnit: "kmh" | "mph";
  /**
   * Track temperature in `tempUnit`, rounded to the nearest integer. `null`
   * when iRacing has not reported it yet (it can read unknown for a few
   * seconds after a session transition, #1284).
   */
  trackTemp: number | null;
  /** Air temperature in `tempUnit`, rounded to the nearest integer. `null` when not reported yet (#1284). */
  airTemp: number | null;
  tempUnit: "celsius" | "fahrenheit";
  /** Track wetness, or `null` when iRacing has not reported it yet (#1284). */
  wetness: TrackWetness | null;
};

/**
 * Full session-start snapshot the scenario speaks to (issue #542):
 * {@link SessionStartConditions} plus the driver name, which is not
 * telemetry-derived — each plugin composes it from the Property Inspector
 * "Your Name" picker (falling back to `"driver"`).
 */
export type SessionStartSnapshot = SessionStartConditions & {
  driverName: string;
};

/**
 * Telemetry-derived half of the race-start readout snapshot (issue #568).
 * Built by the sim translator at the moment the race-start scenario fires
 * (~3 s after a `session.changed` lands in a race session) and read at fire
 * time via a resolver closure (same deferred-snapshot pattern as
 * {@link SessionStartConditions}).
 *
 * Differs from {@link SessionStartConditions} in two ways:
 *   - No `pitSpeedLimit` / `speedUnit`. Race start doesn't speak the pit
 *     limit — the driver heard it during practice / qualifying and the
 *     opening lap is full-attack. Dropped to keep the readout tight.
 *   - Adds `playerCarPosition` — the grid position iRacing assigns from the
 *     qualifying result (or starting grid lineup for race-only events).
 *     `undefined` when telemetry hasn't populated `PlayerCarPosition` yet;
 *     the scenario then skips the position clause and speaks the greeting +
 *     conditions only.
 *
 * Sim-agnostic: any future translator can populate the same shape.
 */
export type RaceStartConditions = {
  /**
   * Track temperature in `tempUnit`, rounded to the nearest integer. `null`
   * when iRacing has not reported it yet (it can read unknown for a few
   * seconds after a session transition, #1284).
   */
  trackTemp: number | null;
  /** Air temperature in `tempUnit`, rounded to the nearest integer. `null` when not reported yet (#1284). */
  airTemp: number | null;
  tempUnit: "celsius" | "fahrenheit";
  /** Track wetness, or `null` when iRacing has not reported it yet (#1284). */
  wetness: TrackWetness | null;
  /** Grid position (`PlayerCarPosition`), or `undefined` if not yet populated. */
  playerCarPosition: number | undefined;
};

/**
 * Full race-start snapshot the scenario speaks to (issue #568):
 * {@link RaceStartConditions} plus the driver name, which is not
 * telemetry-derived — each plugin composes it from the Property Inspector
 * "Your Name" picker (falling back to `"driver"`).
 */
export type RaceStartSnapshot = RaceStartConditions & {
  driverName: string;
};

/**
 * Snapshot the qualifying lap-invalidation scenario reads at fire time
 * (issue #567). Built by the sim translator from the latest telemetry tick
 * plus the active session info. `sessionType: "qualifying"` is the only
 * value that gates the callout open — `practice`, `race`, and `undefined`
 * all suppress it.
 *
 * `lapLimited` is the build-side classification of `SessionLapsTotal <
 * UNLIMITED_LAPS` (32767 is iRacing's "time-limited" sentinel). The
 * scenario doesn't re-check the sentinel; the translator resolves it once.
 *
 * `lapsRemaining` is the **effective attempts remaining AFTER the current
 * (about-to-be-invalidated) lap finishes** — not iRacing's raw
 * `SessionLapsRemainEx`, which counts the current lap. The translator
 * pre-adjusts (subtracts 1, clamped to 0) so a 2-lap qual on the first
 * flying lap reports `1`, the second flying lap reports `0` (out-of-laps
 * tail), etc. Snapshot authors that don't have this quirk (test fixtures,
 * harness) populate the field directly with the post-adjustment value.
 *
 * `lapCompleted` is the per-lap latch key — iRacing resets it per session,
 * so the latch composite `(sessionNum, lapCompleted)` rolls over cleanly on
 * session change.
 *
 * `lapStartedFromPits` is the pit-exit lap detector. The translator sets it
 * to `true` between `pitLane.exited` and the next `lap.started`, covering
 * both the session out-lap (driver exited the pit box at session start) and
 * any mid-session post-pit-exit lap. Neither is a timed attempt, so an
 * incident there shouldn't fire the "this lap will be invalidated" line.
 *
 * `lapCounted` is the beyond-counted-laps detector (issue #776). In a
 * lap-limited qualifying iRacing lets the driver keep circulating after
 * their counted laps are done — on those extra laps the raw
 * `SessionLapsRemainEx` reads 0 (not even the current lap remains), which
 * the `lapsRemaining` clamp would otherwise collapse into the same `0` the
 * final counted lap reports. `false` means the current lap is not a counted
 * attempt at all, so an incident invalidates nothing and the whole callout
 * stays silent. Time-limited sessions and missing telemetry report `true`
 * (don't punish missing data).
 *
 * Sim-agnostic: any future translator can populate the same shape.
 */
export type QualifyingInvalidationSnapshot = {
  sessionType: SessionCategory | undefined;
  sessionNum: number | undefined;
  lapsRemaining: number | undefined;
  lapLimited: boolean;
  lapCompleted: number;
  lapStartedFromPits: boolean;
  lapCounted: boolean;
};

/**
 * The fields every `lap.completed` carries, counted or refused (issue #1582).
 */
export type LapCompletedCommon = {
  /** The number of the lap just completed: the driver's completed-lap count after it. */
  lap: number;
  /** The driver's session best after this lap, in seconds, if there is one. */
  bestLapTime?: number;
  /** The driver's session best before this lap, in seconds, if there was one. */
  previousBestLapTime?: number;
  /**
   * Laps remaining in the session, including the lap in progress, if
   * lap-limited. Absent when the session has no lap
   * cap. A session can carry both limits; this field does not say which
   * one ends it.
   */
  lapsRemaining?: number;
  /**
   * Time remaining in the session in seconds, if time-limited. Absent when the session has no clock, and also once a
   * timed race's clock has run past zero. A session can carry both
   * limits; this field does not say which one ends it.
   */
  timeRemaining?: number;
  /** Current session type, if resolvable. */
  sessionType?: SessionCategory;
  /**
   * Overall position at lap completion (issue #566), standings-first: the
   * sim's official standings once they include this lap, else the live
   * running position when the standings have not caught up within the
   * translator's wait. Omitted entirely when neither has a valid position. Together with {@link previousPosition} powers the
   * position-change callout. `classPosition` is the parallel field for
   * multi-class series — consumers decide which to use via {@link isMultiClass}.
   */
  position?: number;
  /**
   * Overall position before this lap (issue #566): the {@link position} of
   * the session's previous `lap.completed` that carried one, counted or
   * refused. `undefined` until one has, so on the driver's first
   * positioned lap of the session; the position-change callout treats "no
   * previous position" as a "better" trigger.
   */
  previousPosition?: number;
  /**
   * Class position at lap completion (issue #566), 1-indexed, sourced like
   * {@link position} and with the same omission semantics.
   */
  classPosition?: number;
  /**
   * Class position before this lap (issue #566), carried like
   * {@link previousPosition}.
   */
  previousClassPosition?: number;
  /**
   * True iff the current session has more than one car class on track
   * (issue #566), the pace car not counted. Position-aware callouts use this to pick
   * `classPosition` over `position`.
   */
  isMultiClass?: boolean;
  /**
   * Number of laps completed since the driver's effective position last
   * changed (issue #569). `0` on the lap where the change was detected,
   * `1` on the next lap, etc. Omitted when no baseline has been
   * established (e.g. driver's first valid lap of the session).
   *
   * The race-status callout uses this to fire the every-3-laps
   * status update during races: a value of N where `N > 0 && N % 3 === 0`
   * triggers the announcement.
   *
   * "Effective" position uses the same class-vs-overall pick as the
   * other position fields above (driven by {@link isMultiClass}).
   */
  lapsSincePositionChange?: number;
  /**
   * True when a full-course caution was out at ANY point during this lap
   * (issue #1127). Optional, and only ever present as `true`: a lap run
   * wholly under green omits it, so every consumer that predates the
   * field reads exactly what it always did. Derived from the translator's
   * own caution phase, not from the raw caution bits. It exists because
   * the lap that ENDS a caution is completed AFTER the green — 2.2–11.6 s
   * after it across the committed captures — so a consumer that only asks
   * "is a caution out now" when this event arrives would treat the last
   * caution lap as a green one. The lap-time, position-change and
   * race-status callouts refuse a lap carrying it (the race status since
   * issue #1171).
   */
  wasCaution?: boolean;
  /**
   * The lap started on pit road (issue #1163): the car was on pit road at
   * the start/finish crossing that opened it, the lap out of the pits.
   * Only ever present as `true`, like `wasCaution`. The every-lap call is
   * silent on a lap carrying it: an out lap does not describe pace. One
   * definition with the fuel tracker's out lap (`diff/pit-lap.ts` in the
   * iRacing translator).
   */
  isOutLap?: true;
  /**
   * The lap ended on pit road (issue #1163): the car entered pit road
   * during the lap after having been off it, the lap into the pits. Only
   * ever present as `true`, like `wasCaution`. The every-lap call is
   * silent on a lap carrying it: an in lap does not describe pace. One
   * definition with the fuel tracker's in lap (`diff/pit-lap.ts` in the
   * iRacing translator).
   */
  isInLap?: true;
};

/**
 * A lap the sim counted: it has a time (issue #555).
 */
export type CountedLapCompleted = LapCompletedCommon & {
  /** The lap time in seconds. */
  lapTime: number;
  /**
   * True iff the sim's own session best moved to this lap (issue #1582). A
   * lap the sim times but does not take as a best is not one, however fast.
   */
  isBest: boolean;
  /** True iff this is the first lap of the session to set a sim best: `isBest` with no best before it. */
  isFirstValid: boolean;
  /**
   * The sim counted this lap (issue #1582). Optional so a payload that
   * predates the refused shape stays valid; absent and `true` mean the same.
   */
  lapIsValid?: true;
  /**
   * In the player's class, this lap set a new fastest lap of the race
   * (issue #1571). Race sessions only; only ever present as `true`.
   *
   * Pairing rule, kept by every translator: a `lap.completed` carrying this
   * field is paired with exactly one `fastestLap.set` with `isPlayer: true`
   * and the same `lap`, and no `fastestLap.set` with `isPlayer: true` is
   * published without it. The order of the two on the bus is not guaranteed.
   */
  isClassFastestLapOfRace?: true;
};

/**
 * A lap the sim did not count (issue #1582): a track-limits cut, say. It is
 * never a best and never the fastest lap of the race; `bestLapTime` /
 * `previousBestLapTime` carry the standing best.
 */
export type RefusedLapCompleted = LapCompletedCommon & {
  /**
   * The time the sim reports for the lap, when it reports one; a translator
   * whose sim reports none omits it. A consumer that would speak or compare
   * a lap time narrows on `lapIsValid`, never on whether this is present.
   */
  lapTime?: number;
  isBest: false;
  isFirstValid: false;
  /** The sim did not count this lap. */
  lapIsValid: false;
  isClassFastestLapOfRace?: never;
};

/** The `lap.completed` payload: a counted lap or a refused one, told apart by `lapIsValid`. */
export type LapCompletedData = CountedLapCompleted | RefusedLapCompleted;

/**
 * The four pit-lane landmarks (issue #1112), in driving order: where a car
 * starts approaching the pits, where pit road (the cones) starts and ends, and
 * where the car blends back onto the racing surface after pit road.
 * Sim-agnostic names for positions every sim's pit lane has; the iRacing
 * translator reads each from a track-surface or on-pit-road edge.
 *
 * Declared here rather than imported, so the catalog stays a leaf;
 * `@iracedeck/track-data` declares the same union as the landmark model's
 * names, and the two must stay identical.
 */
export type PitLaneLandmarkName = "approachStart" | "pitRoadStart" | "pitRoadEnd" | "blendEnd";

/**
 * A track layout as the sim names it (#1814, extracted from
 * {@link PitLaneTrackIdentity}, which extends it): the one track identity in
 * the catalog. `trackName` is always the sim's raw name (iRacing's
 * `WeekendInfo.TrackName`), the name the track store is keyed by; a reader
 * that needs the name the sim shows people gets it beside the identity, as
 * {@link SessionDescriptor}'s `trackDisplayName`, never in this field.
 */
export type TrackIdentity = {
  /**
   * The simulator the track belongs to, e.g. `"iracing"` (lowercase letters,
   * digits and hyphens); every other field is in this sim's terms.
   */
  sim: string;
  /** The sim's id of the track layout. */
  trackId: number;
  /** The sim's raw name of the track (iRacing's `WeekendInfo.TrackName`), not the name it shows. */
  trackName: string;
  /** The sim's name of the layout, `""` when it has none. */
  trackConfigName: string;
};

/**
 * The track a pit-lane landmark belongs to (issue #1112), as the session
 * describes it: its {@link TrackIdentity}. The raw names travel with the id so a
 * learned record can be re-keyed if the identity scheme ever changes, and the
 * raw length so a rebuilt track (same id, new length) is noticed. Same shape as
 * track-data's.
 */
export interface PitLaneTrackIdentity extends TrackIdentity {
  /** The sim's raw track version as reported (iRacing's `WeekendInfo.TrackVersion`), or `null` when it reports none. */
  trackVersion: string | null;
  /** The sim's track length string as reported, e.g. `"5.51 km"`. */
  trackLength: string;
  /** That length in metres, or `null` when it does not parse. */
  trackLengthM: number | null;
}

/**
 * One accepted pit-lane landmark edge from one car (issue #1112). Same shape as
 * track-data's, which folds it into a landmark record.
 */
export type PitLaneLandmarkSample = {
  /** Lap fraction where the edge happened, `0 <= pct < 1` (the wrap-aware midpoint of the edge's two ticks). */
  pct: number;
  /**
   * The car's reference-lap time at the landmark, in seconds, per its class,
   * taken from the edge tick on the same side of the start/finish line as `pct`.
   */
  estTime: number;
  /** The sim's car-class id of the car that drove the edge. */
  carClassId: number;
  /**
   * Opaque: unique per crossing of one landmark by one car; the publisher
   * builds it (the iRacing translator, for example, from the subsession,
   * session, car, landmark and lap). Two samples with the same key close
   * together in time are the same edge.
   */
  key: string;
  /** Wall-clock epoch milliseconds when the edge was accepted. */
  at: number;
};

/**
 * What a consumer reads about one pit-lane landmark (issue #1112), after the
 * sample that carried it was folded in. Same shape as track-data's.
 */
export type PitLaneLandmarkSummary = {
  /** Median lap fraction over the landmark's sample window. */
  pct: number;
  /**
   * Median `estTime` per car class, keyed by the class id as a string; only
   * classes with a sample on the median's side of the start/finish line.
   */
  estTimeByClass: Record<string, number>;
  /** Accepted samples behind the landmark, cumulative. */
  samples: number;
  /** Whether enough samples agree for consumers to trust the landmark. */
  published: boolean;
};

/** Payload of `pitLane.landmarkLearned` (issue #1112). */
export type PitLaneLandmarkLearned = {
  track: PitLaneTrackIdentity;
  landmark: PitLaneLandmarkName;
  sample: PitLaneLandmarkSample;
  summary: PitLaneLandmarkSummary;
};

/**
 * One car driving through the pit approach zone and back onto the track (issue
 * #2067). Same shape as track-data's, which keeps it per track.
 */
export type PitZoneClip = {
  by: "player" | "other";
  /** The sim's id of the subsession; `0` offline. */
  subSessionId: number;
  /** The session within it. */
  sessionNum: number;
  /** The car's number in that session. */
  carIdx: number;
  /** The lap the car was on as it left the zone. */
  lap: number;
  /** ISO wall-clock time it left the zone. */
  at: string;
};

/** Payload of `pitLane.zoneClipped` (issue #2067). */
export type PitLaneZoneClipped = {
  track: PitLaneTrackIdentity;
  clip: PitZoneClip;
};

/** The car a fuel lap was driven in (issue #1081). Same shape as track-data's. */
export type FuelCarIdentity = {
  /** The sim's id of the car. */
  carId: number;
  /** The sim's own name of the car, for whoever reads what is stored. */
  carPath: string;
};

/** One lap's fuel use (issue #1081), fit for an average. Same shape as track-data's `FuelHistoryLap`. */
export type RecordedFuelLap = {
  /** The sim's id of the subsession; `0` offline. */
  subSessionId: number;
  /** The session within it. */
  sessionNum: number;
  /** The sim's number of the lap. */
  lap: number;
  /** ISO wall-clock time the lap ended. */
  endedAt: string;
  /** The kind of session, or `null` for one the translator does not know. Never qualifying or a replay. */
  sessionKind: Exclude<SessionKind, "qualifying" | "replay"> | null;
  /** Fuel used, liters. */
  fuelUsed: number;
  /** Lap time, seconds. */
  lapTime: number;
};

/** Payload of `fuel.lapRecorded` (issue #1081). */
export type FuelLapRecorded = {
  track: PitLaneTrackIdentity;
  car: FuelCarIdentity;
  lap: RecordedFuelLap;
};

/**
 * The Race Engineer's warning on rejoining the track from a stop (issue
 * #1113, amended 2026-11-11 and 2026-11-20): the fixed band the nearest
 * predicted arrival at the player's position falls in, `rightBehind` under
 * 2 s and `near` from 2 s to under 10 s. The engineer alerts, never
 * instructs: no verdict tells a stopped driver to hold or go. Nor does any
 * reassure him: the `overTen` (10 s to under 15 s) and `clear` (15 s or more,
 * or no car) verdicts were removed on 2026-11-20, so nothing is published
 * while no car is under 10 s away. That silence means only that no new
 * warning was published, never that there is nothing to warn about, and a
 * subscriber must not read it as an all-clear: a car the arrival model cannot
 * time is in no band, so it gets no verdict at all, and a car already warned
 * about keeps coming without another one until its band or its count changes
 * (`traffic.rejoin`'s cadence).
 *
 * `pack` (amended 2026-11-18) names no band: it is said once, in place of the
 * first car's band, when the nearest car is under 10 s and at least one more
 * arrives close behind it, a group the engineer calls once rather than car by
 * car.
 */
export type TrafficRejoinVerdict = "rightBehind" | "near" | "pack";

/*
 * The rejoin bands' edges (issue #1113, amended 2026-11-11), in seconds of the
 * nearest predicted arrival. They are part of the `traffic.rejoin` contract,
 * not a detail of either side: the translator's detector decides the band by
 * them, and the Race Engineer's lines name them ("about N seconds", a number
 * only under ten) and accept only the `near` seconds they allow, so a
 * publisher and a subscriber that disagreed would leave a `near` call silent.
 * Both import them from here. Fixed, never settings, because the words name
 * them.
 */

/** Under this arrival (s) the nearest car is `rightBehind`, and from it `near`: no number below 2, when a count is no use. */
export const TRAFFIC_REJOIN_RIGHT_BEHIND_S = 2;

/**
 * Under this arrival (s) the nearest car is `near`, and from it nothing is
 * published (amended 2026-11-20): a warning, and a number, only for a car
 * under ten seconds away.
 */
export const TRAFFIC_REJOIN_OVER_TEN_S = 10;

/** The smallest `seconds` a `near` verdict carries: the band's lower edge, {@link TRAFFIC_REJOIN_RIGHT_BEHIND_S}. */
export const TRAFFIC_REJOIN_NEAR_MIN_SECONDS = TRAFFIC_REJOIN_RIGHT_BEHIND_S;

/**
 * The largest `seconds` a `near` verdict carries: the whole second below
 * {@link TRAFFIC_REJOIN_OVER_TEN_S}, since the arrival is rounded down.
 */
export const TRAFFIC_REJOIN_NEAR_MAX_SECONDS = TRAFFIC_REJOIN_OVER_TEN_S - 1;

/** `traffic.rejoin` with the nearest car under 2 s away (issue #1113). Carries no number. */
export type TrafficRejoinRightBehind = { verdict: "rightBehind" };

/** `traffic.rejoin` with the nearest car from 2 s to under 10 s away (issue #1113). */
export type TrafficRejoinNear = {
  verdict: "near";
  /**
   * The nearest timed car's arrival at the player's position, in whole
   * seconds rounded down (the cautious direction):
   * {@link TRAFFIC_REJOIN_NEAR_MIN_SECONDS} to
   * {@link TRAFFIC_REJOIN_NEAR_MAX_SECONDS}, 2 to 9.
   */
  seconds: number;
  /**
   * `true` on the call that brings a car into the band ("Car coming, about N
   * seconds"), `false` on a later count of the same approach ("Now N
   * seconds").
   */
  first: boolean;
};

/**
 * `traffic.rejoin` with a group of cars coming (issue #1113, amended
 * 2026-11-18): the nearest car under 10 s away and at least one more close
 * behind it. Said once for the whole group, which then goes by without another
 * line. Carries no number.
 */
export type TrafficRejoinPack = { verdict: "pack" };

/** Payload of `traffic.rejoin` (issue #1113): one member per verdict; only `near` carries a number. */
export type TrafficRejoin = TrafficRejoinRightBehind | TrafficRejoinNear | TrafficRejoinPack;

/**
 * The Race Engineer's verdict on the pit exit (issue #1113): `traffic` when a
 * car reaches the end of the exit blend close to the player's own arrival
 * there (or a car's arrival cannot be timed), `clear` otherwise.
 */
export type TrafficPitExitVerdict = "clear" | "traffic";

/** Payload of `traffic.pitExit` (issue #1113). */
export type TrafficPitExit = {
  verdict: TrafficPitExitVerdict;
  /**
   * The nearest timed car's arrival at the end of the exit blend relative to
   * the player's own, in seconds (negative: before the player). For logs and
   * the scenario harness; the lines speak no number. Absent when no car on
   * track could be timed.
   */
  seconds?: number;
};

/** An incident the player reaches in less than this (s) is not worth a call: the line would end beside it (issue #1979). */
export const INCIDENT_AHEAD_MIN_SECONDS = 3;

/** Payload of `incidentAhead.raised` (issue #1978). */
export type IncidentAhead = {
  /** The car the player reaches first, of those not published before. */
  carIdx: number;
  /** How many cars are stopped or nearly stopped there, those further on in the same corner included. */
  carCount: number;
  /** From the player to that car along the track, in whole meters. */
  distanceMeters: number;
  /** How many corners start between the player and that car; `null` when the track's corners are not known. */
  cornersAhead: number | null;
  /** The corner that car is in or past, and where on the lap it starts (0 to 1); `null` when the track's corners are not known. */
  corner: { name: string; slug: string; startPct: number } | null;
  /** `crash`: seen to happen within the player's range. `entered-range`: it was already there when the player came up to it. */
  trigger: "crash" | "entered-range";
};

/**
 * What a faster-class call says (issue #1119): the car is coming (`first`),
 * fewer cars are in between (`update`), or it is about to be there (`last`).
 */
export type TrafficFasterClassCall = "first" | "update" | "last";

/** Payload of `traffic.fasterClassClosing` (issue #1119). */
export type TrafficFasterClassClosing = {
  carIdx: number;
  call: TrafficFasterClassCall;
  /** Estimated seconds from the event until the car is with the player, to a tenth: a rough guide, not a figure to name. */
  arrivalSeconds: number;
  /** The cars on the road between the player and this one, of any class. */
  carsBetween: number;
  /** The other faster-class cars arriving with this one, nearest first; empty when the car comes alone. */
  followers: number[];
  /**
   * The first call about this car: the event's own on a `first`, null when none
   * was made. Never reused while the translator lives, so a consumer can tell
   * whether it spoke the call a later one refers to.
   */
  firstCallId: number | null;
};

/** A driver's license class; the translator's reading, sim-neutral here. */
export type LicenseClass = "rookie" | "d" | "c" | "b" | "a";

/** What a driver's license says about them (issue #1199). */
export type DriverRating = {
  /** Null when the license is not one of the known classes: the rating still stands. */
  licenseClass: LicenseClass | null;
  /** The safety rating in hundredths: 291 is 2.91. Always positive. */
  safetyRatingHundredths: number;
  /** Null when unknown. */
  irating: number | null;
};

/** Payload of `classNeighbor.offered` (issue #1117). */
export type ClassNeighborOffered = {
  side: GapSide;
  carIdx: number;
  /** The car's approach on the road, as `closingCar.entered` numbers it; null when it is not followed. */
  approachId: number | null;
  /** `"new"` until the player has completed a lap with the car there. */
  reason: "new" | "lap";
  /** The laps the player has completed in the race; a lap counts a few seconds after its end. */
  lapsCompleted: number;
  /** Null for an AI car and for a rating that cannot be read. */
  driver: DriverRating | null;
  /** The driver's first name as the session spells it; null when unknown. */
  driverFirstName: string | null;
  /** The gap (s) at emission; null when it can't be measured or is a lap or more. */
  gapSeconds: number | null;
  /** Which way the gap moves from one lap to the next; null until there are two to compare. */
  trend: "closing" | "opening" | "steady" | null;
};

/** Payload of `closingCar.entered` (issue #1199). */
export type ClosingCarEntered = {
  side: GapSide;
  carIdx: number;
  /**
   * The car's approach: the same number for as long as it stays around, a new
   * one when it has gone away and comes back or another driver takes it over.
   * Never reused while the translator lives, so a consumer may remember it.
   */
  approachId: number;
  /** Whether the car is of the player's class; also true when either class is unknown. */
  isOwnClass: boolean;
  /**
   * Whether the car's class is slower or faster than the player's, by their
   * reference laps (issue #2064); "same" when those are nearly equal, null when
   * that is unknown.
   */
  classPace: "slower" | "same" | "faster" | null;
  /** Whether the gap has been shrinking; false until that has been measured. */
  isClosing: boolean;
  /** Null for an AI car and for a rating that cannot be read. */
  driver: DriverRating | null;
  /** The gap on the road (s) at emission. */
  gapSeconds: number;
};

/**
 * Payload of `traffic.pitExitMerge` (issue #1113, amended 2026-11-20): the
 * merge warning in the pit exit lane.
 */
export type TrafficPitExitMerge = {
  /**
   * The nearest timed car's arrival at the end of the exit blend relative to
   * the player's own, in seconds to a tenth (negative: before the player). The
   * warning is decided on the unrounded arrival, which is within the
   * `trafficPitExitMergeWarnSeconds` threshold read at the evaluation that
   * published it, so this magnitude is at most that threshold rounded to a
   * tenth: the threshold itself at a whole tenth (the slider's step), and up
   * to 0.05 s past one that is not (−1.56 s under 1.57 s publishes −1.6). For
   * logs and the scenario harness; the line speaks no number. Always present:
   * the warning is only ever for a car that could be timed.
   */
  seconds: number;
};

/**
 * Discriminated union of every event the bus knows about, keyed by event
 * name. Each entry binds an event name to its payload type — adding an
 * event means adding an entry here.
 */
export type SimEventMap = {
  // ── Transition events (§6.1) — fire once on change ────────────────────────
  /**
   * The player is driving into the pits (issues #476, #1728), ahead of or at
   * the pit-road line and once per entry. Published at the edge of the sim's
   * approach zone, except where cars were seen clipping that zone on the racing
   * line, as they do at some tracks: there it waits until the driver slows for
   * the pits where they usually speed up (#2066), or until the entry is
   * confirmed. In a race every track waits for that confirmation until the
   * first racing lap is done. The first clip may therefore publish one that no
   * entry follows.
   * Never for a car placed in the pits (a tow, a reset, the garage) or on its
   * way out. `pitLane.entered` is the pit-road line itself, and may be
   * published before it on the same tick.
   */
  "pitLane.approaching": SimEvent<"pitLane.approaching", EmptySimEventPayload>;
  /**
   * A pit entry that `pitLane.approaching` announced will not happen (issue
   * #2034): the car is back on the circuit without having reached pit road,
   * and speeding up or there for a while. At most once per announced entry,
   * and never for one that was not announced. Not published when the car
   * reaches the pits, or is taken off the circuit (a tow, a reset).
   */
  "pitLane.entryAbandoned": SimEvent<"pitLane.entryAbandoned", EmptySimEventPayload>;
  "pitLane.entered": SimEvent<"pitLane.entered", EmptySimEventPayload>;
  "pitLane.exited": SimEvent<"pitLane.exited", EmptySimEventPayload>;
  /**
   * The translator accepted a pit-lane landmark edge from a car (issue
   * #1112): any car but the pace car, the player's included, driving one of
   * the four {@link PitLaneLandmarkName} edges from a road state over a
   * plausible distance. Published from live, in-car telemetry only — never
   * while a replay is on screen, which includes spectating from the garage.
   *
   * `sample` is the edge itself, and is what the landmark store folds into its
   * own record and persists; the store never takes `summary` as the record,
   * since another process may have learned more. `summary` is the translator's
   * view of the landmark after the fold, for consumers and the scenario
   * harness. Nothing speaks on this event.
   */
  "pitLane.landmarkLearned": SimEvent<"pitLane.landmarkLearned", PitLaneLandmarkLearned>;
  /**
   * A car drove through the pit approach zone, back onto the track, and stayed
   * out of the pits (issue #2067): a sign that the racing line runs through the
   * zone here. Published 5 s after it left the zone, only for a clip the
   * track's stored ones do not hold yet; one by the player only at their usual
   * speed, and nobody's before the player has completed the first racing lap.
   * From live, in-car telemetry only. The track store keeps it for the next
   * visit. Nothing speaks on this event.
   */
  "pitLane.zoneClipped": SimEvent<"pitLane.zoneClipped", PitLaneZoneClipped>;
  "pitStall.entered": SimEvent<"pitStall.entered", EmptySimEventPayload>;
  "pitStall.departed": SimEvent<"pitStall.departed", EmptySimEventPayload>;
  /**
   * The player is stopped or crawling on the racing surface (or beside it),
   * out of the pits, past the green (issue #1113): which band the nearest
   * coming car is in, published only while a car is under 10 s away (amended
   * 2026-11-20: never a reassuring verdict). Published on the stop's first
   * band, whenever the nearest car moves into a closer band, and on a `near`
   * count each time its whole seconds have dropped by 3 or more; once a close
   * car or a group has gone by, the next car under 10 s gets a new first
   * call. Never on every evaluation. From live, in-car telemetry only.
   */
  "traffic.rejoin": SimEvent<"traffic.rejoin", TrafficRejoin>;
  /**
   * The player's car was taken off the track during a stop that
   * `traffic.rejoin` speaks about (issue #1113, amended 2026-11-20): a tow or
   * a reset to the pits, or the player leaving the car or going to the garage,
   * rather than driving off. The stop ends here, and the Race Engineer's
   * rejoin lines end on it (`endsOn`): one playing stops at once and one
   * waiting is dropped. Published once, on the tick the stop ends, and only
   * for a stop that was running; a stop that ends by driving off publishes
   * nothing. The rejoin detector publishes it from live, in-car telemetry
   * only. The translator's teardown also publishes it, for a running stop
   * that one of three things ends before its state is wiped: the entry into a
   * replay view (the garage, where the driver goes on leaving the car,
   * included), a session change or a disconnect. Never on the same tick as a
   * `traffic.rejoin`.
   */
  "traffic.rejoinTowed": SimEvent<"traffic.rejoinTowed", EmptySimEventPayload>;
  /**
   * A car has stopped or crashed on the road ahead (issue #1978). iRacing does
   * not report it: it is worked out from a car on the circuit going slower than
   * about 30 km/h for two seconds. Cars close together, and those in one corner
   * at the same time, are one incident, published once, when it is within range
   * ahead of the player and at least three seconds away. Not while the
   * player is slow too, before the green, under a full-course caution, after
   * the race or in a lone session. A local yellow uses it up unpublished. From
   * live, in-car telemetry only.
   */
  "incidentAhead.raised": SimEvent<"incidentAhead.raised", IncidentAhead>;
  /**
   * The player is driving out of the pits (issue #1113): whether a car on
   * track will reach the end of the exit blend about when they do. Published
   * once when the player is 3 s, at the pit speed limit, short of the end of
   * pit road (at once on leaving a stall closer than that), with the verdict
   * settled since the stall, and again only if the verdict flips before they
   * reach the end of the blend. Nothing when the track's pit-lane landmarks
   * are not learned. From live, in-car telemetry only.
   */
  "traffic.pitExit": SimEvent<"traffic.pitExit", TrafficPitExit>;
  /**
   * A car of a faster class is coming up behind the player on the road (issue
   * #1119): once before it arrives, by the driver's notice or three seconds
   * behind, for it and the cars arriving with it; again when fewer cars are in
   * between; and once as it gets there, whether or not it was called before. Not again for the same car until it has passed, or has stayed out
   * of reach for a full lap. Never while the player is on pit road or barely
   * moving, before the green or under a full-course caution and in the lap
   * after either, or once the player has finished. From live, in-car telemetry
   * only.
   */
  "traffic.fasterClassClosing": SimEvent<"traffic.fasterClassClosing", TrafficFasterClassClosing>;
  /**
   * There may be something to say about the car one place ahead of or behind
   * the player in class (issue #1117): in a race it has just settled there
   * (`new`), or the player completed another lap with it (`lap`). How often to
   * speak is the consumer's. Never before the green, under a full-course
   * caution or in the lap after either, with the player off the racing surface
   * or finished, nor about a car in the pits, off the track or crawling. The
   * car ahead is published first when both are due.
   */
  "classNeighbor.offered": SimEvent<"classNeighbor.offered", ClassNeighborOffered>;
  /**
   * The nearest car ahead of or behind the player on the road is within four
   * seconds in a race, whatever its class and lap (issue #1199). Published
   * once that has held for a moment, and again every five seconds while it
   * holds: only the consumer knows whether it did anything with the car, so it
   * remembers the `approachId` itself. Never before the green, under a
   * full-course caution or in the lap after either, off the racing surface,
   * once the player has finished, or while the car in front of the two crawls.
   * The car ahead is published first when both are due. From live, in-car
   * telemetry only.
   */
  "closingCar.entered": SimEvent<"closingCar.entered", ClosingCarEntered>;
  /**
   * The merge warning (issue #1113, amended 2026-11-20): the player is past
   * the end of pit road, in the exit lane short of the end of the blend, and a
   * timed car on track is predicted to reach the end of the blend within the
   * `trafficPitExitMergeWarnSeconds` threshold of the player, either side.
   * Published at most once per pit exit, whatever `traffic.pitExit` said.
   * Never for a car whose arrival cannot be timed, and never on a track
   * without learned pit-lane landmarks. From live, in-car telemetry only.
   */
  "traffic.pitExitMerge": SimEvent<"traffic.pitExitMerge", TrafficPitExitMerge>;
  /**
   * The player is about to leave pit road (issue #1999): seven seconds, at the
   * pit speed limit, short of its end, or past that point already when first
   * seen. Published once per pit exit, before any `traffic.pitExit` about it
   * on the same tick, and always followed by a `traffic.pitExitEnded`. It
   * tells the Race Engineer that the pit-exit call is near, so that no routine
   * line starts just to be cut by it. Nothing while the player's arrival
   * at the merge cannot be timed, above all on a track whose pit-lane landmarks
   * are not learned: no such call comes there either. From live,
   * in-car telemetry only. Carries nothing.
   */
  "traffic.pitExitApproaching": SimEvent<"traffic.pitExitApproaching", EmptySimEventPayload>;
  /**
   * The pit exit that `traffic.pitExit` and `traffic.pitExitMerge` speak
   * about is over (issue #1113): the player is past the end of the exit blend
   * or back on the racing surface, back in the stall (a reset or a tow to the
   * pits), out of the world or out of the car, or their lap position has been
   * unavailable for a second. Published once, on the tick the exit ends, and
   * only for one that was running: from the player driving out of the stall
   * until one of those. Never after a `traffic.pitExit` or
   * `traffic.pitExitMerge` about the same exit on the same tick; a call about
   * the next exit may follow it on the same tick. The Race Engineer drops a
   * pit-exit line still waiting for the radio when its exit ends, and lets one
   * already playing finish. The pit-exit detector publishes it from live,
   * in-car telemetry; the translator's teardown also publishes it for a
   * running exit that the entry into a replay view, a session change or a
   * disconnect wipes. Carries nothing.
   */
  "traffic.pitExitEnded": SimEvent<"traffic.pitExitEnded", EmptySimEventPayload>;
  /**
   * Pit-box count-in (issue #600). Fired once per distance mark as the player
   * drives down pit road toward their own pit box: "five" (120 m remaining),
   * "four" (100 m), "three" (80 m), "two" (60 m), "one" (40 m), and "pit-now"
   * (20 m). The translator derives the box position from
   * `SessionInfo.DriverInfo.DriverPitTrkPct` and the remaining distance from
   * `LapDistPct` × track length, emitting each mark exactly once per pit-road
   * visit (the spoken-marks set resets when the car leaves pit road). The audio
   * scenario plays one clip per {@link PitBoxMark}; all six share `family:
   * "pit-box"` so a faster approach that crosses two marks in quick succession
   * preempts the in-flight clip cleanly.
   */
  "pitBox.countdown": SimEvent<"pitBox.countdown", { mark: PitBoxMark }>;
  /**
   * Another driver is entering the pits (issue #622), published once the entry
   * is confirmed (issue #1728): at the pit-road line, or 100 m into a
   * longer approach zone the racing line isn't known to run through (#2227), never for a car whose racing line only clips that zone.
   * Announced for the leader plus same-lap cars within ±2 effective positions
   * of the player (class space in multi-class, #588), but never for a car the
   * player passed in the seconds before, as it slowed for the pits, nor for one
   * up to 3 s in front on the road, whatever its place (#1994). `position`
   * is the car's effective position at emit time — consumers prefer a live
   * speak-time read and use this as the fallback. `isMultiClass` records the projection the
   * classification ran in; speak-time live reads take their number in the
   * SAME projection (a transient session-info dropout at read time must not
   * flip a class-space number to overall space). `carIdx`/`position` are
   * absent for `"others"`. The cars that go in together are gathered for a few
   * seconds and then published at once (issue #1995), at most two events for
   * them: one or two cars each by itself, three or more as the most important
   * one and `"others"`.
   */
  "opponentPit.entered": SimEvent<
    "opponentPit.entered",
    {
      relation: OpponentPitRelation;
      carIdx?: number;
      position?: number;
      isMultiClass?: boolean;
    }
  >;
  /**
   * A penalty flag on another car matters to the player (issue #936):
   * either the flag rose on a car already in the qualification window
   * (`trigger: "raised"`), or a car with an active flag entered the window
   * (`trigger: "entered-range"`). `position` is the car's effective position
   * at emit time (class position in multi-class) — consumers prefer a live
   * speak-time read and use this as the fallback; `isMultiClass` records the
   * projection the classification ran in. `carNumber` is the car's number as
   * the session info spells it (a string, so `09` and `9` stay distinct),
   * absent when the session info has no row for the car. `gapSeconds` is the
   * race gap to the car (#933's crossing-time gap, issue #1274), present on
   * every individual event. `carIdx`/`flag`/`trigger`/`carNumber`/`gapSeconds`
   * are absent for the `"others"` aggregate.
   */
  "opponentFlag.flagged": SimEvent<
    "opponentFlag.flagged",
    {
      relation: OpponentFlagRelation;
      carIdx?: number;
      flag?: OpponentPenaltyFlag;
      trigger?: "raised" | "entered-range";
      position?: number;
      carNumber?: string;
      gapSeconds?: number;
      isMultiClass?: boolean;
    }
  >;
  /**
   * Approaching a named corner in a practice/test session (issue #888).
   * Emitted by the sim translator when the speed-scaled lead point (current
   * position + lead-seconds × speed) crosses a corner's start marker from the
   * bundled `@iracedeck/track-data` snapshot. Open-vocabulary payload: `name`
   * is the normalized display name ("Eau Rouge", "Turn 5") and `slug` the
   * clip base (`corner-names/<slug>-01.mp3`) — the slug rides in the payload
   * so audio consumers never import the dataset package. Once per corner per
   * lap; the audio scenario's `family: "corner-name"` lets consecutive
   * corners preempt an in-flight name cleanly. A corner marker and a sector
   * start swept in one tick are published in the order the car reaches them,
   * a sector start and corner marker at the same point the sector start
   * first (issue #1676).
   */
  "cornerName.approaching": SimEvent<"cornerName.approaching", { name: string; slug: string }>;
  /**
   * The car's lead point (the configured lead ahead of it, the same point the
   * corner-name calls use) crossed the start of a sector, in a practice or test
   * session (issue #1573). Every sector start, sector 1 at the start/finish
   * line included; once per sector per lap. The translator reports every
   * crossing; the audio contract decides which to speak. When a sector start
   * and a corner marker fall in one tick, they are published in the order the
   * car reaches them, a sector start and corner marker at the same point the
   * sector start first (issue #1676).
   */
  "sectorStart.approaching": SimEvent<
    "sectorStart.approaching",
    {
      /** The sector being entered, as a driver counts them: 1 is the sector that starts at the line. */
      sector: number;
      /** How many sectors the track has. */
      sectorCount: number;
    }
  >;
  /**
   * Pit-service readback request (issue #476). Fired by the sim translator
   * at three moments during a pit stop:
   *   - "entry"        — first onPitRoad off→on transition
   *   - "entry-refire" — any pit-service / tire-service / compound toggle
   *                      while still on pit road, so the running readback
   *                      is preempted and replaced with the new snapshot
   *   - "exit"         — pitLane.exited + a settle delay (default 4500 ms)
   *
   * The payload carries only the trigger reason. The queued-services
   * snapshot the readback speaks to is read at fire time via a resolver
   * closure passed into the audio-scenarios catalog, NOT pulled from the
   * event payload (issue #481). Reading at fire time keeps the recap
   * fresh under deferred replay (busy-bus low-priority deferral or a
   * higher-priority preempt that stashes the readback for later).
   */
  "pitService.readbackRequested": SimEvent<
    "pitService.readbackRequested",
    { reason: "entry" | "entry-refire" | "exit" }
  >;
  /**
   * The player drove out of the pit lane after a pit stop, and this is what the
   * stop did (issue #1883). Published once per trip through the pit lane, right
   * after the `pitLane.exited` that ends it, for a car that drove in from the
   * circuit and stood still in its box: never for a garage start, a tow, a
   * reset, a drive through the box without stopping, or a stop the driver did
   * not drive out of (a driver change included). Leaving the box and coming
   * back on the same trip is one stop.
   *
   * `refuelled` is whether fuel went in, `tiresChanged` whether tire service
   * began on at least one tire. `null` means the sim did not give the readings,
   * and is never a "no". Nothing speaks on this event.
   */
  "pitStop.completed": SimEvent<"pitStop.completed", { refuelled: boolean | null; tiresChanged: boolean | null }>;
  /**
   * The tire wear of the stop just made (issue #1108). iRacing refreshes its
   * twelve tread readings only as the car arrives in its pit box, and they
   * describe the tires ON the car at that moment — after a tire change, the set
   * that came off, so the report is a summary of the stint just driven. The
   * translator reads them as the car leaves the box of a stop it drove into (a
   * garage start or a tow into the stall reports nothing) and publishes this
   * right after the exit `pitService.readbackRequested`, from the same settle
   * timer, so the report always queues behind the readback. Never published
   * when the readings are missing or all zero.
   */
  "tireWear.reported": SimEvent<"tireWear.reported", TireWearReport>;

  /**
   * The driver pressed a Session Info key with Speak value on press (issue
   * #466). The first event the DECK layer publishes rather than the sim
   * translator: the action reads the figure the key shows at the moment of
   * the press, converts it to the driver's display unit and publishes it
   * here, and the Race Engineer speaks it. The value is captured at press
   * time on purpose — a readout answers "what is it now" as the driver
   * asked, and a few seconds in the queue do not make it stale. Never
   * published without telemetry.
   */
  "telemetryReadout.requested": SimEvent<"telemetryReadout.requested", TelemetryReadoutRequest>;

  "flag.yellow.raised": SimEvent<"flag.yellow.raised", { scope: FlagScope }>;
  "flag.yellow.cleared": SimEvent<"flag.yellow.cleared", EmptySimEventPayload>;
  "flag.blue.raised": SimEvent<"flag.blue.raised", EmptySimEventPayload>;
  "flag.green.raised": SimEvent<"flag.green.raised", EmptySimEventPayload>;
  "flag.checkered.raised": SimEvent<"flag.checkered.raised", EmptySimEventPayload>;
  "flag.black.raised": SimEvent<"flag.black.raised", EmptySimEventPayload>;
  "flag.white.raised": SimEvent<"flag.white.raised", EmptySimEventPayload>;
  /**
   * The player crosses the start/finish line while the white flag is flying
   * — the start of THEIR last lap (issue #772). The raise above is the
   * heads-up ("about to start the final lap"); this is the definitive
   * "this is the last lap" moment. Fired once per white episode.
   */
  "flag.white-last-lap.raised": SimEvent<"flag.white-last-lap.raised", EmptySimEventPayload>;
  /**
   * The OVERALL race leader is starting their final lap (issue #936) —
   * detected from lap counting (leader-relative `SessionLapsRemainEx`, or the
   * leader's first scored crossing after clock expiry in timed races), never
   * from the unconfirmed per-car White bit. Once per race, re-armed by a
   * green rising edge. Suppressed when the player IS the leader or already
   * has their own White up (the #772 heads-up owns that moment).
   */
  "flag.white-leader.raised": SimEvent<"flag.white-leader.raised", EmptySimEventPayload>;
  "flag.red.raised": SimEvent<"flag.red.raised", EmptySimEventPayload>;
  /**
   * Track-debris flag (`Flags.Debris`). Persistent until the flag drops;
   * we only fire on the raised transition since downstream consumers
   * today (engineer voice callouts) don't need a paired clear event.
   */
  "flag.debris.raised": SimEvent<"flag.debris.raised", EmptySimEventPayload>;
  /**
   * Meatball flag — orange-and-black ("come to pits, your car has a
   * problem"). Maps to iRacing's `Flags.Repair` bit. Same single-edge
   * shape as the other driver-targeted flags.
   */
  "flag.meatball.raised": SimEvent<"flag.meatball.raised", EmptySimEventPayload>;
  // ── Missing session flags (issue #480) — race-progression, driver-black, caution ─
  "flag.crossed.raised": SimEvent<"flag.crossed.raised", EmptySimEventPayload>;
  // `one-pace-lap-to-go` is the rolling-start "one pace lap to go" cue. It is
  // NOT driven by iRacing's `OneLapToGreen` bit (that bit is "formation in
  // progress", set for the whole parade and re-set in cool-down — issue #657);
  // the translator emits it from a start/finish-crossing heuristic instead.
  "flag.one-pace-lap-to-go.raised": SimEvent<"flag.one-pace-lap-to-go.raised", EmptySimEventPayload>;
  "flag.green-held.raised": SimEvent<"flag.green-held.raised", EmptySimEventPayload>;
  "flag.disqualify.raised": SimEvent<"flag.disqualify.raised", EmptySimEventPayload>;
  "flag.furled.raised": SimEvent<"flag.furled.raised", EmptySimEventPayload>;
  /**
   * Fired when an ANNOUNCED furled black-flag warning is withdrawn — the
   * falling edge of the `Furled` bit, gated on `flag.furled.raised` having
   * actually fired for the current episode (issue #669). A transient flicker
   * (e.g. running briefly off track) that never survived the raise debounce
   * fires neither event.
   */
  "flag.furled.cleared": SimEvent<"flag.furled.cleared", EmptySimEventPayload>;
  "flag.dq-scoring-invalid.raised": SimEvent<"flag.dq-scoring-invalid.raised", EmptySimEventPayload>;
  "flag.yellow-waving.raised": SimEvent<"flag.yellow-waving.raised", EmptySimEventPayload>;
  "flag.caution-waving.raised": SimEvent<"flag.caution-waving.raised", EmptySimEventPayload>;

  // ── Full-course caution (issue #1127) ──────────────────────────────────
  /**
   * The pace car's track surface became on-track (`CarIdxTrackSurface` →
   * OnTrack / OffTrack). Not caution-specific, and not always a deployment:
   * it fires at a rolling start; on an oval about 20 s after the caution is
   * thrown; and on a road course also when a pace car PARKS again under
   * green, since iRacing reports a pace car waiting in its spot as OnTrack
   * (494.18 s in the 2026-09-18 road capture). Whether an occurrence is news
   * is the consumer's decision — the caution callouts speak only while the
   * translator's caution phase is live.
   */
  "paceCar.deployed": SimEvent<"paceCar.deployed", EmptySimEventPayload>;
  /**
   * The pace car's track surface left on-track (`CarIdxTrackSurface` →
   * AproachingPits / InPitStall). On an oval that is the pace car peeling off
   * about 5 s before every green. On a road course it ALSO fires when a
   * parked pace car rolls out through pit exit to deploy — its surface reads
   * AproachingPits for about three seconds on the way (152.23 s and 562.07 s
   * in the 2026-09-18 capture) before OnTrack again — so the event alone does
   * not mean "leaving": the caution callouts wait for the phase to be one to
   * go, which the real exit always follows.
   */
  "paceCar.off": SimEvent<"paceCar.off", EmptySimEventPayload>;
  /** The pace car has picked up the field: `Caution` rising as `CautionWaving` falls. On an oval this is one leader crossing before `caution.oneLapToGreen` — "two to green". */
  "caution.fieldCaught": SimEvent<"caution.fieldCaught", EmptySimEventPayload>;
  /** A leader start/finish crossing after the pickup that did not bring `OneLapToGreen` — the caution ran longer than the default two laps. */
  "caution.extraLap": SimEvent<"caution.extraLap", EmptySimEventPayload>;
  /** `OneLapToGreen` rose while racing under caution. Single or double file is not carried: the callout reads the lineup live (`getPaceLineup().doubleFile`). */
  "caution.oneLapToGreen": SimEvent<"caution.oneLapToGreen", EmptySimEventPayload>;
  /** The player's `LapDistPct` rose through 35% for the first time after `caution.oneLapToGreen`, with the caution still out — the moment the position call is made. At most once per one-to-green lap; nothing if the green comes first. Carries nothing: the callout reads the race position live (`getLivePosition()`), and a payload nothing reads is a contract maintained for no one. */
  "caution.lastLapCheckpoint": SimEvent<"caution.lastLapCheckpoint", EmptySimEventPayload>;
  /**
   * The race leader has closed up to the pace car, by distance along the track, after the pace car came out in a full-course caution and before it picked up the field: where the cars behind start to slow. At most once a caution.
   * `playerAtFront`: the player leads, or is between the leader and the pace car, so nobody ahead will slow; false when the player's place is unknown. `leaderCarNumber` as the sim spells it, null when unknown.
   */
  "caution.leaderCaughtPaceCar": SimEvent<
    "caution.leaderCaughtPaceCar",
    { leaderCarNumber: string | null; playerAtFront: boolean }
  >;
  /** The car to follow changed, derived from `CarIdxPaceRow` / `CarIdxPaceLine`. Payload is a fallback; consumers read the lineup live. */
  "caution.lineup.changed": SimEvent<
    "caution.lineup.changed",
    { followCarIdx: number | null; followCarNumber: string | null; line: CautionLine | null; isLeader: boolean }
  >;
  /** The gap to the car you line up behind has stayed open, against the pack's own spacing, for the dwell (issue #1168) — the first "close it up" of a catch-up episode. Carries nothing: the callout reads the lineup live. */
  "caution.gapOpened": SimEvent<"caution.gapOpened", EmptySimEventPayload>;
  /** A reminder that the gap `caution.gapOpened` reported is still open and the driver is not closing it (issue #1168). A repeat, not a transition — at most twice an episode. */
  "caution.gapStillOpen": SimEvent<"caution.gapStillOpen", EmptySimEventPayload>;
  /**
   * The green that ends a full-course caution: `Green` rising with neither
   * caution bit set on that tick (both captures drop every caution bit on the
   * restart tick). A green rising with `Caution` still set — a yellow-checkered
   * tick — is not this event. `flag.green.raised` stays silent for it because
   * the flag diff reads the live caution phase on that edge, start bit or not;
   * the measured restarts also carry `StartGo`, which the start-light diff
   * likewise stands down for while the phase is live and for a grace window
   * after it.
   */
  "caution.restarted": SimEvent<"caution.restarted", EmptySimEventPayload>;

  /**
   * Start-light family (issue #480). The race-start gantry lights and the
   * numeric pre-start countdown. The two gantry states fire on the rising
   * edge of iRacing's `StartReady` / `StartGo` bits — the start procedure is
   * Ready → Set → Go, and the heads-up line belongs on Ready (issue #673 moved
   * it off `StartSet`, which lights too late to be useful; nothing is spoken
   * at Set anymore). The countdown fires once per crossed threshold during the
   * standing-start pre-start window (one event per number, see
   * {@link StartCountdownSeconds}). All carry `family: "start-light"` so the
   * audio scenarios preempt cleanly.
   */
  "startLight.start-ready.raised": SimEvent<"startLight.start-ready.raised", EmptySimEventPayload>;
  "startLight.start-go.raised": SimEvent<"startLight.start-go.raised", EmptySimEventPayload>;
  "startLight.countdown.raised": SimEvent<"startLight.countdown.raised", { seconds: StartCountdownSeconds }>;

  // Rolling-start: pace car begins moving the field into the formation/parade lap (issue #660).
  "rollingStart.pace-car-moving.raised": SimEvent<"rollingStart.pace-car-moving.raised", EmptySimEventPayload>;
  /** The car to form up behind changed during a rolling-start formation (issue #1167), from `CarIdxPaceRow` / `CarIdxPaceLine`. Carries nothing: the callout reads the lineup live (`getPaceLineup()`). */
  "rollingStart.lineup.changed": SimEvent<"rollingStart.lineup.changed", EmptySimEventPayload>;

  "tireService.changed": SimEvent<"tireService.changed", { added: string[]; removed: string[]; current: string[] }>;
  /**
   * Tire compound selection changed in pit service. `from`/`to` are
   * sim-defined numeric ids — the bus stays sim-agnostic and lets each
   * translator define its own number space. iRacing uses `0=dry, 1=wet`
   * (per `iracing-sdk/README.md` / `pit.tireCompound(compound)`); future
   * adapters may expose richer compound rosters.
   */
  "tireService.compoundChanged": SimEvent<"tireService.compoundChanged", { from: number; to: number }>;
  /**
   * A pit-service request the driver toggled settled into a new state
   * (debounced). For `service: "fuel"` this is only a flip made while the
   * sim's auto-fuel is NOT armed: while it is armed the translator publishes
   * nothing for the fuel bit (issue #474), because iRacing's auto-fuel writes
   * that bit itself and telemetry carries no source for a flip — announcing
   * one as the driver's request is the phantom confirmation #474 was filed
   * about. What auto-fuel does IS announced, when it is switched on or off:
   * see `pitService.autoFuelSwitched`.
   */
  "pitService.toggled": SimEvent<"pitService.toggled", { service: PitServiceKind; on: boolean }>;
  /**
   * The sim's auto-fuel was switched on or off for the next stop (issue
   * #474). `refuel` is what the fuel request is LEFT at once the change has
   * settled — auto-fuel having fueling switched on leaves the ordinary fuel
   * request set when it goes off, and switching it on can clear one — so a
   * consumer can say both facts in one line. A fuel-bit flip settling in the
   * same window is folded into this event rather than published on its own.
   *
   * The translator stays silent for a change made from pit road onward: the
   * stop itself consumes auto-fuel (the flag drops as the stop begins), and
   * that is bookkeeping rather than a decision anyone made.
   */
  "pitService.autoFuelSwitched": SimEvent<"pitService.autoFuelSwitched", { on: boolean; refuel: boolean }>;
  /**
   * Pit-service status transition (issue #479). Fired by the sim translator
   * on every change to the player's pit-service status (idle / in-progress /
   * complete / positioning errors / can't-fix-that). `from`/`to` are
   * sim-defined numeric ids — the bus stays sim-agnostic. iRacing uses the
   * `irsdk_PitSvStatus` enum (`@iracedeck/iracing-sdk` re-exports it as
   * `PitSvStatus`). Closing transitions (`* → None`) are suppressed by the
   * translator so the silent idle state never fires. A stop that ends with
   * nothing done surfaces as `pitService.stopEmpty` (issue #1180).
   */
  "pitService.statusChanged": SimEvent<"pitService.statusChanged", { from: number; to: number }>;
  /**
   * A pit-box positioning error is STILL uncorrected (issue #951). Fired by
   * the sim translator on a repeating cadence while the player's pit-service
   * status stays latched on one of the positioning errors and the car is at
   * rest — iRacing reports the error once and never repeats it, so a driver
   * who backs up but stops short of the box would otherwise sit unserved in
   * silence.
   *
   * Deliberately a SEPARATE event rather than a flag on
   * `pitService.statusChanged`: a repeat is not a
   * transition, and transition consumers must not have to filter repeats out
   * of a shared payload. `status` is the same sim-defined numeric id
   * `statusChanged` carries (iRacing's `irsdk_PitSvStatus`), and is always one
   * of the five positioning errors — `InProgress` / `Complete` /
   * `CantFixThat` stay one-shot.
   */
  "pitService.positioningRepeat": SimEvent<"pitService.positioningRepeat", { status: number }>;
  /**
   * A pit stop ended with nothing done while the car sat in its box (issue
   * #1180) — the crew had no service queued, so the driver is free to go.
   * Sim-agnostic: the name says what happened, not how a sim reports it.
   * iRacing never reaches Complete on such a stop, and its status may show a
   * single tick of InProgress or none at all; what it does report is a
   * `PitstopActive` pulse of a few frames, where a real stop holds the flag
   * for the whole service. The translator emits this on the pulse's fall when
   * the pulse lasted under a quarter-second and the car is on the pit-stall
   * surface.
   *
   * Deliberately its own event rather than a synthetic
   * `pitService.statusChanged { to: Complete }`, so `statusChanged` keeps
   * mirroring the sim's status.
   */
  "pitService.stopEmpty": SimEvent<"pitService.stopEmpty", EmptySimEventPayload>;
  "carControl.drsToggled": SimEvent<"carControl.drsToggled", { on: boolean }>;
  "carControl.p2pToggled": SimEvent<"carControl.p2pToggled", { on: boolean }>;
  /**
   * The player's pit limiter was switched on (`on: true`) or off — by the
   * driver or by the sim's own pit-limiter aid (issue #1272). Fires once per
   * change, with no debounce, wherever the car is: on the circuit, on pit road
   * and stopped in its pit stall. On → off → on is two `on: true`.
   *
   * Never fired for a state the player did not switch in front of the
   * translator: not on the first live tick after it starts listening (connect,
   * a session change, the end of a replay glance) whatever the limiter reads,
   * not while the driver is out of the car, not during pit service and for a
   * short settle after it ends, and not while the car is out of the world (a
   * tow or a reset) and for a short settle after it is back. A change made in
   * one of those windows is absorbed, never announced later. The settle's
   * length belongs to the emitting translator, since it absorbs that sim's
   * own noise (iRacing's: `LIMITER_SERVICE_SETTLE_MS` in
   * `sim-events-iracing/src/diff/limiter-toggle.ts`).
   */
  "carControl.limiterToggled": SimEvent<"carControl.limiterToggled", { on: boolean }>;
  "limiter.dropped": SimEvent<"limiter.dropped", EmptySimEventPayload>;
  "limiter.missing": SimEvent<"limiter.missing", EmptySimEventPayload>;
  "limiter.speeding": SimEvent<"limiter.speeding", EmptySimEventPayload>;

  /**
   * Episode edges for "the player is over the pit-lane speed limit on pit
   * road" (issue #912) — the Race Engineer's repeating speeding cue holds a
   * tick loop for exactly as long as the condition is true.
   *
   * Distinct from the one-shot `limiter.speeding` above, which is a cooldowned
   * notification carrying a +1 m/s margin. This pair brackets the condition
   * instead, and fires strictly over the posted limit: the pit limiter holds
   * cars slightly under it, so riding the limiter stays silent.
   *
   * `ended` is emitted on EVERY exit — slowed down, left pit road, entered the
   * stall, left the car, pit speed limit became unknown — and additionally by
   * the translator's disconnect / session-change / replay teardowns, which
   * would otherwise wipe the state that carries the edge. A consumer holding a
   * timer must be able to rely on `ended` arriving: a missed one leaves audio
   * looping with no way to stop it.
   */
  "pitSpeeding.started": SimEvent<"pitSpeeding.started", EmptySimEventPayload>;
  "pitSpeeding.ended": SimEvent<"pitSpeeding.ended", EmptySimEventPayload>;

  /**
   * Damage requiring repair was just observed on the player's car after the
   * debounce window settled (issue #489). Triggered on the rising edge of
   * `EngineWarnings & (MandRepNeeded | OptRepNeeded)`; clear → damage
   * cycles re-fire as fresh `raised` events. No paired `cleared` event —
   * audio scenarios only need the rising edge.
   */
  "damage.repairNeeded.raised": SimEvent<"damage.repairNeeded.raised", EmptySimEventPayload>;

  /**
   * The player's incident count moved (issue #1122). Fires once per
   * coalesced burst at flush, whether or not the burst resolved a type —
   * the type-blind "an incident was scored" signal for consumers that never
   * read the type: the qualifying lap-invalidation callout and the overtake
   * gate's recent-incident window. `delta` is the burst's raw accumulated
   * count movement, always positive. A burst that also resolved a type is
   * followed on the same flush by `incident.occurred`, published AFTER this
   * event — that publication order is what lets a type-blind consumer take
   * the Voice bus ahead of the incident callouts. Consumers that need the
   * type subscribe to `incident.occurred` instead; nothing here says what
   * kind of incident it was.
   */
  "incident.scored": SimEvent<"incident.scored", { delta: number }>;

  /**
   * Player incident announcement (issue #530; value model #938). `points` is
   * the incident's value as the sim scores it — for iRacing, the Sporting
   * Code §3.5.1 table value of the classified type, discipline-resolved
   * (heavy car contact: 4x pavement / 2x dirt). An incident sequence
   * escalates to its worst outcome (§3.5.2), so this IS the sequence's
   * total, and it is the number audio speaks; `0` (contact types) means no
   * count is spoken. `delta` carries the raw count movement the emission
   * coalesced (informational — it under-reports an escalation that spans
   * announcement windows, which is why it is never spoken). `type` carries
   * the highest-scored classified {@link IncidentType} of the coalesced
   * burst (ties → latest) so audio scenarios can branch one callout per
   * category. Translators must omit emission when the incident type is
   * unknown — every fire MUST set `type`. A consumer that only needs to
   * know an incident was scored, typed or not, subscribes to
   * `incident.scored` (#1122), which every counted burst emits first.
   *
   * `replaces` (#1883) is for whoever counts incidents rather than speaks them.
   * One incident that grows worse is announced again: an off-track that ends in
   * a car contact is published as `1` and then as `4`. On the second, `replaces`
   * holds the points last announced for that same incident (`1`), which a count
   * takes back; `null` means a new incident. Never work it out from `delta`.
   * An incident the player left before it settled is `incident.unannounced`.
   * One that lands in the burst of another as bad or worse is not published.
   */
  "incident.occurred": SimEvent<
    "incident.occurred",
    { delta: number; points: number; type: IncidentType; replaces: number | null }
  >;
  /**
   * An incident of the player's that will not be announced, because they left
   * the track, the car or the live view before it had settled (issue #1883): a
   * crash and a quick Escape. For whoever counts incidents, beside
   * `incident.occurred`, whose `points` and `replaces` these are. Nothing speaks
   * on it.
   */
  "incident.unannounced": SimEvent<"incident.unannounced", { points: number; replaces: number | null }>;
  "offTrack.started": SimEvent<"offTrack.started", EmptySimEventPayload>;
  "offTrack.ended": SimEvent<"offTrack.ended", EmptySimEventPayload>;

  /**
   * Player gained a race position and held the new spot for the sustainment
   * window (issue #574). All positions come from the sim's one live running
   * order, the order its position readers serve. `position` / `previousPosition`
   * are the overall ranks after and before the pass; `classPosition` /
   * `previousClassPosition` are the player's rank among cars of their own class
   * in that same order, never a separately kept class counter. The gain is
   * detected in class position when `isMultiClass` is true, overall otherwise
   * (including when it is omitted), so in a multi-class race a car of another
   * class moving past never produces it (#588, #1758). `gapBehindMeters` is the
   * shorter distance round the lap between the player and the car now one place
   * behind in that position, whatever lap each is on, at the emission tick;
   * omitted when the track length or either car's lap position is unknown, or
   * no car holds that place. `isLeader` is `position === 1`: the overall lead,
   * in a multi-class race too. From the
   * first car that changes places with the player in the pit lane or its pit
   * stall until the player is past the pits, this event is not published
   * (issue #1990): the position before is then compared with the position
   * after, and a net gain with a car racing on the circuit among those passed
   * publishes this event once, whatever the size of the change. A net gain on
   * pitted cars is `position.pittedCarsPassed` instead (issue #943).
   */
  "overtake.completed": SimEvent<
    "overtake.completed",
    {
      /** Player's own car index (for correlation only). */
      carIdx: number;
      /** Hold duration in milliseconds (≥ OVERTAKE_HOLD_MS). */
      sustained: number;
      /** Overall race position after the pass settled (1-based). */
      position: number;
      /** Overall race position before the pass started (1-based). */
      previousPosition: number;
      /** Distance in meters to the car now one place behind, at the emission tick, when computable. */
      gapBehindMeters?: number;
      /** True iff `position === 1` after the pass. */
      isLeader: boolean;
      /** Class position (1-indexed) after the pass, in the same order; omitted when it cannot be resolved. */
      classPosition?: number;
      /** Class position (1-indexed) before the pass, in the same order; omitted when it cannot be resolved. */
      previousClassPosition?: number;
      /** True iff the current session has more than one car class on track. */
      isMultiClass?: boolean;
      /**
       * True iff at least one of the places gained came from a car of the
       * player's class ahead that stopped racing — it left the session, retired,
       * or was towed or otherwise removed from the track — rather than from a
       * pass (issues #603, #697). Omitted (treated as `false`) for a normal pass.
       */
      fromRetirement?: boolean;
    }
  >;
  /**
   * Player lost a race position and the new (worse) spot has held for the
   * sustainment window (issue #574). Counterpart to `overtake.completed`;
   * shares the gating rules (race-only, on-track, not under caution, not a
   * jump of more than three places in one tick, which is read as a teleport,
   * plus a 10 m physical-gap gate). All
   * positions come from the sim's one live running order, the order its
   * position readers serve. `position` / `previousPosition` are the overall
   * ranks after and before the loss; `classPosition` / `previousClassPosition`
   * are the player's rank among cars of their own class in that same order,
   * never a separately kept class counter. The loss is detected in class
   * position when `isMultiClass` is true, overall otherwise (including when it
   * is omitted), so in a multi-class race a car of another class moving past
   * never produces it (#588, #1758). `gapAheadMeters` is the shorter distance
   * round the lap between the player and the car now one place ahead in that
   * position, whatever lap each is on, at the emission tick; omitted when the
   * track length or either car's lap position is unknown, or no car holds that
   * place. From the first car that changes places with the player in the pit
   * lane or its pit stall until the player is past the pits, this event is not
   * published (issue #1990): the position before is then compared with the
   * position after, and a net loss publishes this event once, whatever the size
   * of the change, unless every car that ended up ahead had changed places with
   * the player in the pits, which publishes nothing. A place gained and lost
   * again in between is no change, so it is never published.
   */
  "overtake.lost": SimEvent<
    "overtake.lost",
    {
      /** Player's own car index (for correlation only). */
      carIdx: number;
      /** Hold duration in milliseconds (≥ OVERTAKE_HOLD_MS). */
      sustained: number;
      /**
       * Overall race position after the loss settled (1-based). Worse than
       * `previousPosition` when the loss is detected overall; in a multi-class
       * race it is detected in class position, so the overall rank may not have
       * moved.
       */
      position: number;
      /** Overall race position before the loss started (1-based). */
      previousPosition: number;
      /** Distance in meters to the car now one place ahead, at the emission tick, when computable. */
      gapAheadMeters?: number;
      /** Class position (1-indexed) after the loss, in the same order; omitted when it cannot be resolved. */
      classPosition?: number;
      /** Class position (1-indexed) before the loss, in the same order; omitted when it cannot be resolved. */
      previousClassPosition?: number;
      /** True iff the current session has more than one car class on track. */
      isMultiClass?: boolean;
    }
  >;

  "driver.firstOnTrack": SimEvent<"driver.firstOnTrack", EmptySimEventPayload>;
  /**
   * The driver is in a different session. `from` and `to` are session numbers
   * within the event; `from` is `-1` when the translator connected straight
   * into a session (no previous session to measure against). A new event that
   * starts at the same session number — an official race's registration
   * practice handing over to the race event's own practice, both session 0 —
   * is a change too, and carries `from === to` (issue #1509).
   */
  "session.changed": SimEvent<"session.changed", { from: number; to: number }>;
  "engine.startup": SimEvent<"engine.startup", EmptySimEventPayload>;
  "lap.started": SimEvent<"lap.started", { lap: number }>;
  /**
   * The player completed a lap (issues #555, #1582): one event per lap the
   * player completes, counted or refused, never two for the same lap. A
   * counted lap fires once the sim has published its time; a lap the sim did
   * not count fires with `lapIsValid: false` (see {@link RefusedLapCompleted}).
   * Carries a rich payload so lap-related callouts can subscribe without
   * further bus changes. Not emitted for a pace or formation lap.
   *
   * Every verdict on the lap is the sim's own (Niklas, 2026-11-02): `isBest`
   * is the sim's session best moving to this lap, `isFirstValid` marks the
   * first lap of the session to set one — used by the engineer voice to
   * switch the intro line ("That was your best lap yet" vs "That lap was") —
   * and `lapIsValid` is whether the sim counted the lap. Both flags are true
   * on the session's first best.
   */
  "lap.completed": SimEvent<"lap.completed", LapCompletedData>;
  /**
   * A new fastest lap of the race in the player's class (issue #1571): a car,
   * the player's included, completed a lap faster than any lap run in that
   * class so far in this race. Race sessions only, never pre-green, never in a
   * replay. Emitted for every new record, the first laps of the race included:
   * which records are worth saying is the audio layer's decision. A
   * single-class race is one class. `position` and `playerPosition` are the
   * effective positions (class positions in a multi-class race) at emit time;
   * consumers prefer a live speak-time read and use these as the fallback, in
   * the projection `isMultiClass` records. `playerLapsCompleted` is how many
   * laps the player had completed when the record fell.
   *
   * Pairing rule, kept by every translator: every `lap.completed` carrying
   * `isClassFastestLapOfRace` is paired with exactly one `fastestLap.set` with
   * `isPlayer: true` and the same `lap`, and no `fastestLap.set` with
   * `isPlayer: true` is published without that `lap.completed`. The order of
   * the two on the bus is not guaranteed.
   */
  "fastestLap.set": SimEvent<
    "fastestLap.set",
    {
      carIdx: number;
      isPlayer: boolean;
      /** The car's completed-lap count after the lap that set the record. */
      lap: number;
      /** Seconds. */
      lapTime: number;
      /** The record this one beat; absent for the first timed lap of the class. */
      previous?: { carIdx: number; lapTime: number; isPlayer: boolean; carNumber?: string };
      /** The car's number as the session info spells it; absent when it has no row. */
      carNumber?: string;
      position?: number;
      playerPosition?: number;
      playerLapsCompleted: number;
      isMultiClass?: boolean;
    }
  >;
  /**
   * Effective position changed (issue #569). Fires once per lap when the
   * driver's effective position differs from the previous emission. Plumbing
   * for future per-change race-position callouts — no audio consumer ships
   * with this issue. `previousPosition` is the value the change moved away
   * from; both overall and class are carried so consumers can pick per
   * {@link isMultiClass}.
   *
   * Sentinel: not emitted on the driver's first valid lap of the session
   * (no baseline to compare against).
   */
  "position.changed": SimEvent<
    "position.changed",
    {
      /** Lap that completed when the change was detected. */
      lap: number;
      /** New overall position. */
      position: number;
      /** Overall position before this lap. */
      previousPosition: number;
      /** New class position (1-indexed). */
      classPosition?: number;
      /** Class position before this lap (1-indexed). */
      previousClassPosition?: number;
      /** True iff the current session has more than one car class. */
      isMultiClass?: boolean;
    }
  >;
  /**
   * The laps to go in a race came down to a mark (issue #939). Published only
   * in a race the lap limit ends, for the marks the race still had ahead when
   * the player joined it or it went green. The count is the race's, the lap the leader is on included,
   * so it is the same for a lapped car. Each mark comes once, unless the race
   * is extended.
   */
  "race.lapsRemaining.crossed": SimEvent<
    "race.lapsRemaining.crossed",
    {
      /** Laps to go, the lap in progress included. */
      count: RaceLapsRemainingMark;
      /**
       * True when the race is half done at this mark, so `race.halfway.crossed`
       * says the same number. A consumer speaking both leaves this one out.
       */
      atHalfway: boolean;
    }
  >;
  /**
   * The time left in a race came down to a mark (issue #939): the timed
   * counterpart of `race.lapsRemaining.crossed`, published only in a race the
   * clock ends, by the same rules, and at most half a minute late.
   */
  "race.timeRemaining.crossed": SimEvent<
    "race.timeRemaining.crossed",
    {
      /** Minutes to go; a full hour is a multiple of 60. */
      minutes: RaceTimeRemainingMark;
      /**
       * True when `race.halfway.crossed` has just said the same number: at the
       * same moment, or up to half a minute before this mark.
       */
      atHalfway: boolean;
    }
  >;
  /**
   * The race is half done (issue #939), by the limit that ends it. Published
   * once per race, and again only if the race is extended; never when the
   * race's length is unknown, when the player joined past the midpoint, or in
   * a race so short that under two laps or a minute are left there. In a timed
   * race it comes with a mark up to half a minute ahead of the midpoint that
   * says the same minutes. Published ahead of a mark crossed at the same moment.
   */
  "race.halfway.crossed": SimEvent<
    "race.halfway.crossed",
    {
      /** The unit of the limit that ends the race. */
      unit: "laps" | "minutes";
      /** What is left, a whole number: laps with the one in progress included, or the nearest minute. */
      remaining: number;
    }
  >;
  /**
   * The race start has settled (issue #623): the player has driven a set
   * fraction of a lap since the green, in the car and off pit road the whole
   * way, whatever flag is out. Published at most once per start. `places` is the
   * net number of places gained since the grid, counted only against cars of the
   * player's class that took the start from the grid (in the world, on the
   * racing surface, on the last tick before the green); negative for places
   * lost. Published only for a start whose starting grid the emitting
   * translator knows (iRacing's: a `Race` session with a qualifying grid, so
   * heat and consolation races are silent).
   *
   * For this event `previousPosition` / `previousClassPosition` are the
   * player's starting slots counted among the starters, never a previous live
   * position.
   * The fraction belongs to the emitting translator, since where a start has
   * settled depends on that sim's grid and formation (iRacing's:
   * `START_SETTLED_LAP_FRACTION` in
   * `sim-events-iracing/src/diff/start-settled.ts`).
   */
  "position.startSettled": SimEvent<
    "position.startSettled",
    {
      /** Net places gained since the grid, in class in a multi-class race; negative when places were lost. */
      places: number;
      /** Overall starting slot among the cars that took the start (1-based). */
      previousPosition: number;
      /** Class starting slot among the cars that took the start, when class info is available. */
      previousClassPosition?: number;
      /** Overall race position now (1-based). */
      position: number;
      /** Class position now, when class info is available. */
      classPosition?: number;
      /** True iff the current session has more than one car class on track. */
      isMultiClass?: boolean;
      /**
       * Full laps after the current one. Null when the race has no lap cap, or
       * when the clock's lap estimate is unknown or ends the race first.
       */
      lapsAfterThis: number | null;
    }
  >;
  /**
   * The player's position has settled after a visit to pit road in a race
   * (issue #1756): a stop, or a drive-through with no stop. Published once per
   * visit, a settle time after the car rejoined the circuit at the end of the
   * pit exit lane; a second entry before that continues the visit.
   * `previousPosition` is the position on the last tick on the circuit before
   * the pit lane, `position` the position now; the class fields carry class
   * position in a multi-class race. `placesLost` is the net count of cars
   * that passed the player during the visit, car by car (cars that went from
   * behind to ahead, minus cars that went from ahead to behind), in the
   * player's class in a multi-class race. It leaves out a car whose slot
   * changed hands, one ranked on only one of the two ticks, and one whose
   * place a replay wipe made unknowable, so the positions are not guaranteed
   * to differ by exactly `placesLost`. A `placesLost` of 0 is therefore known
   * to be right only when `carsBehindUncounted` is 0 too (issue #2027).
   * Published for a loss, a gain or no change alike: the event carries facts, and whether to speak is the
   * consumer's. Never for an entry aborted before pit road or a tow to the
   * pits from the circuit, never when a full-course caution was out on a live
   * tick of the visit (the ticks of a replay stretch are not read, so one that
   * comes and goes inside it is not seen), never pre-green. Positions are the
   * canonical live order; class positions come from that same order.
   *
   * The settle time belongs to the emitting translator (iRacing's:
   * `PIT_STOP_POSITION_SETTLE_MS` in
   * `sim-events-iracing/src/diff/pit-stop-position.ts`).
   */
  "position.pitVisitSettled": SimEvent<
    "position.pitVisitSettled",
    {
      /** Net places lost in the visit, counted car by car: negative for a net gain, 0 for none. */
      placesLost: number;
      /**
       * Cars behind the player before the visit whose outcome is certain, in
       * class in a multi-class race. This asks more than `placesLost` does (the
       * class must be known on both sides of the visit), so a car can count as
       * a place lost and still be in `carsBehindUncounted`.
       */
      carsBehindCounted: number;
      /**
       * Cars behind the player before the visit that may have cost a place,
       * without certainty. One that is surely still behind, as a car that left the
       * race is, is in neither number.
       */
      carsBehindUncounted: number;
      /** Overall race position on the last tick on the circuit before the pit lane (1-based). */
      previousPosition: number;
      /** Overall race position once the order has settled after rejoining (1-based). */
      position: number;
      /** Class position before the pit lane, when class info is available. */
      previousClassPosition?: number;
      /** Class position once the order has settled after rejoining, when class info is available. */
      classPosition?: number;
      /** True iff the current session has more than one car class on track. */
      isMultiClass?: boolean;
    }
  >;
  /**
   * The player gained places on cars that were in the pits, and is now past the
   * pit lane (issues #943, #1990). One event for each stretch that is compared,
   * so one per pass of the pits, unless the player stays beside them for a
   * minute: the places that held are then published at that limit, and a later
   * change is compared on its own. From the first car that changes places with the player in its box or the pit
   * lane, nothing is published about places until the player is past the pit
   * lane (or, where it is not known, such changes have been quiet) and the
   * order has held; the position before is then compared with the position
   * after. `places` is that difference, at least 1, in class position in a
   * multi-class race and in overall position otherwise, so it always equals
   * the previous position less the position. Published only when at least one of
   * the cars passed was in the pits and none was racing on the circuit: a net
   * gain with a racing car in it, or with a car that left the order from ahead,
   * is an `overtake.completed`, a net loss an
   * `overtake.lost` or nothing, and no net change nothing. Race sessions only,
   * never pre-green, never under a caution, never while the player is on pit
   * road or in their own pit stop.
   */
  "position.pittedCarsPassed": SimEvent<
    "position.pittedCarsPassed",
    {
      /** Net places gained on pitted cars, in class in a multi-class race; at least 1. */
      places: number;
      /** Overall race position before the first of these changes (1-based). */
      previousPosition: number;
      /** Overall race position when published, a change still in its hold left out (1-based). */
      position: number;
      /** Class position before the first of these changes, when class info is available. */
      previousClassPosition?: number;
      /** Class position when published, as `position`, when class info is available. */
      classPosition?: number;
      /** True iff the current session has more than one car class on track. */
      isMultiClass?: boolean;
    }
  >;
  /**
   * A RELEVANT gap development against a class-standings neighbor
   * (issue #933). Evaluated continuously — not at lap boundaries — from the
   * lap-scale gap rate: the gap against the gap at the same spot one lap
   * earlier (issue #1285), so no trend fires until the pair has a lap of
   * history. Lap 1, a full-course caution and the lap of running after one
   * are never recorded, so the earliest call is on lap 3, and on the third
   * lap under green after a restart (issue #1171). "closing" fires when the
   * projected contact (`gapSeconds ÷ rate`) drops inside the announcement
   * horizon (capped by the laps actually remaining — a catch that completes
   * after the race is never announced), and re-fires as the projection
   * roughly halves.
   * "opening" fires once per episode when a small gap is being opened hard —
   * a breakaway from a battle; a big gap opening further never fires. Race
   * sessions only, never for a neighbor a lap or more apart, suppressed
   * while either car is on pit road / off track, and not emitted while a
   * full-course caution is out (issue #1171): the field packing up behind
   * the pace car is not a development, and nothing measured under the
   * caution carries into a call after the green. Spoken numbers should read
   * the LIVE gap at speak time (#574 pattern).
   */
  "gap.trendChanged": SimEvent<
    "gap.trendChanged",
    {
      /** Which neighbor the development refers to. */
      side: GapSide;
      /** "closing" = the gap is shrinking toward contact; "opening" = a breakaway. */
      direction: "closing" | "opening";
      /** Gap in seconds at emission. */
      gapSeconds: number;
      /** Lap-over-lap gap rate in seconds per lap (negative = shrinking). */
      ratePerLap: number;
      /** Projected laps until contact (closing only). */
      lapsToContact?: number;
      /** The neighbor's car index. */
      carIdx: number;
    }
  >;
  /**
   * The live gap to a class-standings neighbor first dropped below the
   * user's alert threshold (issue #933). Once per episode: re-arms only
   * after the gap has grown back beyond threshold + hysteresis. Same
   * suppression rules as `gap.trendChanged`, so it too is not emitted while
   * a full-course caution is out (issue #1171), and an episode armed before
   * the caution does not survive it. On the race's opening lap and on the
   * lap of running after a caution the crossing must also be real movement:
   * the gap down by the user's minimum change from its peak since the start
   * or the green, so the field sorting itself out is not called a catch.
   */
  "gap.thresholdCrossed": SimEvent<
    "gap.thresholdCrossed",
    {
      /** Which neighbor crossed inside the threshold. */
      side: GapSide;
      /** Live gap in seconds at the crossing. */
      gapSeconds: number;
      /** The configured alert threshold in seconds. */
      thresholdSeconds: number;
      /** The neighbor's car index. */
      carIdx: number;
    }
  >;
  /**
   * Race session has ended for the driver (issue #569). Fires once per race
   * session, on the first `lap.completed` after iRacing raised the checkered
   * flag in a race session. Carries the final positions so the race-end
   * callout can speak the result. Reset on session change / disconnect, so a
   * later race session re-arms the latch.
   */
  "race.finished": SimEvent<
    "race.finished",
    {
      /** Final overall position. */
      position: number;
      /** Final class position (1-indexed). */
      classPosition?: number;
      /** True iff the current session has more than one car class. */
      isMultiClass?: boolean;
    }
  >;

  // ── Replay record (issues #1203, #1354, #1426) — the session's lap starts, lap times, greens, session starts and incidents ──
  // Two events rather than one delayed one: the frame is the value that must
  // not be lost, so it goes out at the crossing, while the time arrives when
  // the sim publishes it or never. A replay frame is not an iRacing-only idea
  // — any sim with a replay has a position in it — so both fit the sim-agnostic
  // catalog; @iracedeck/replay-store merges them into one file write.
  /**
   * A car crossed the start/finish line and started `lap` at replay `frame`
   * (issue #1203). Emitted only from live, observable telemetry: never while a
   * replay is on screen, never from a replay-only session, and never for a
   * counter change the replay cannot show (a tow, a reset, a late join with
   * laps already scored). The pace car is skipped.
   */
  "replay.lapStarted": SimEvent<
    "replay.lapStarted",
    {
      /** `WeekendInfo.SubSessionID`; 0 for an offline session. */
      subSessionId: number;
      sessionNum: number;
      /** `SessionUniqueID` — a restart within one sim run is the same `sessionNum` under a new one. */
      sessionUniqueId: number;
      carIdx: number;
      /** `DriverInfo.Drivers[].CarNumberRaw` — what the record is verified by at lookup. */
      carNumberRaw: number;
      /** `DriverInfo.Drivers[].UserID` — stored for a reader of the file, not matched. */
      userId: number;
      /** The lap the car just started (`CarIdxLapCompleted + 1`, what `CarIdxLap` reads). */
      lap: number;
      /** The live replay frame on the crossing tick, recorded raw. */
      frame: number;
    }
  >;
  /**
   * The sim published the time of a lap a car completed (issue #1203). Follows
   * that car's `replay.lapStarted` for `lap + 1` by a tick or two — or never,
   * when the sim did not refresh the time within the translator's wait.
   */
  "replay.lapTimed": SimEvent<
    "replay.lapTimed",
    {
      /** `WeekendInfo.SubSessionID`; 0 for an offline session. */
      subSessionId: number;
      sessionNum: number;
      sessionUniqueId: number;
      carIdx: number;
      /** The lap the time belongs to — the one completed at the crossing that started `lap + 1`. */
      lap: number;
      /** Whole milliseconds. */
      timeMs: number;
    }
  >;
  /**
   * A race went green at replay `frame` (issue #1354): the race start, or the
   * green that ends a full-course caution. Emitted under the lap record's
   * gate — live, observable telemetry only — and for race sessions only. One
   * event with a `kind` rather than two: the store keeps both the same way,
   * and a consumer that wants only starts filters on one field. A green flag
   * is a racing idea, not an iRacing one, so it fits the sim-agnostic catalog
   * as the lap events do. Not the Race Engineer's green: `flag.green.raised`,
   * `startLight.start-go.raised` and `caution.restarted` are shaped for audio
   * (suppressed, in-car-only, post-guard) and carry no frame.
   */
  "replay.greenFlag": SimEvent<
    "replay.greenFlag",
    {
      /** `WeekendInfo.SubSessionID`; 0 for an offline session. */
      subSessionId: number;
      sessionNum: number;
      /** `SessionUniqueID` — a restart within one sim run is the same `sessionNum` under a new one. */
      sessionUniqueId: number;
      /** The race start, or the green that ends a full-course caution. */
      kind: "start" | "restart";
      /** The live replay frame on the green tick, recorded raw. */
      frame: number;
      /** `SessionTime` on the same tick, whole milliseconds. */
      sessionTimeMs: number;
    }
  >;
  /**
   * A session began at replay `frame` (issue #1426), published once per
   * `(sessionNum, sessionUniqueId)` the first time the session is seen live:
   * in the car, or out of it at the live edge of the in-session replay, never
   * from a replay scrubbed back or a replay-only session. The frame is derived
   * as the live frame less `SessionTime` in frames, so a session first seen
   * minutes in is stamped where it began, and two consecutive live ticks must
   * agree on it before it goes out. A restarted offline event repeats a
   * `sessionNum` under a new `sessionUniqueId`: a second start, further along
   * the tape. A session is a span of any sim's replay, so it fits the
   * sim-agnostic catalog as the lap events do.
   */
  "replay.sessionStarted": SimEvent<
    "replay.sessionStarted",
    {
      /** `WeekendInfo.SubSessionID`; 0 for an offline session. */
      subSessionId: number;
      sessionNum: number;
      sessionUniqueId: number;
      /** The live replay frame the session began at; 0 when it began before the recording. */
      frame: number;
    }
  >;
  /**
   * A car's incident count rose at replay `frame` (issue #1426). Emitted under
   * the lap record's gate (live, in-car telemetry only), for the driver's own
   * car from its telemetry counter and for other cars from the session info
   * where the sim shows them: an official session hides them until it is
   * over. One event per rise and no burst logic here; the replay store folds a
   * rise close behind the same car's last one into that entry. Not the Race
   * Engineer's `incident.scored` / `incident.occurred`, which are the
   * driver's own, shaped for audio and carry no frame.
   */
  "replay.incident": SimEvent<
    "replay.incident",
    {
      subSessionId: number;
      sessionNum: number;
      sessionUniqueId: number;
      carIdx: number;
      carNumberRaw: number;
      /** The live replay frame on the tick the count rose, recorded raw. */
      frame: number;
      sessionTimeMs: number;
      /** How far the count rose on that tick. */
      delta: number;
      /** The driver's own counter, or another car's count in the session YAML. */
      source: "telemetry" | "sessionInfo";
    }
  >;

  // ── Value-change events (§6.2) — emit new state when derived value changes
  "radar.changed": SimEvent<"radar.changed", { from: RadarState; to: RadarState }>;
  /**
   * Pit road opened or closed for the player (issue #655). Emitted on a real
   * `PitsOpen` boolean transition: `to === true` → pit road is now open,
   * `to === false` → pit road is now closed. The translator gates emission to
   * race sessions (the field-bunching caution phase is the meaningful case) and
   * suppresses it while watching a replay (`isReplayOnlySession`, #604). Two
   * audio scenarios branch on `to` rather than two separate events — the same
   * value-change shape as {@link radar.changed} / `pitService.statusChanged`.
   */
  "pitsOpen.changed": SimEvent<"pitsOpen.changed", { from: boolean; to: boolean }>;
  /**
   * The estimated whole laps of fuel left crossed down to a new count
   * (issue #838). Emitted at most once per mid-lap sample (the `LapDistPct`
   * 0.5 crossing) in every live session — race, practice, qualifying and
   * testing alike (issue #1702) — and only on a DESCENDING crossing —
   * `count` is the number of full laps the driver can complete AFTER
   * finishing the current lap, margin-adjusted
   * (`floor(rawLapsLeft − margin − remaining lap fraction)`, clamped at 0).
   * `count === 0` means "box this lap for fuel". Each count fires once per
   * stint; a refuel re-arms every count. `lapsLeft` carries the
   * margin-adjusted (fractional) estimate at sample time for logging. Whether
   * a session kind is SPOKEN is the consumer's choice; the translator emits
   * in all of them. In every session no emission at all — including the
   * count-0 box call — after the chequered flag (checkered / cool-down) or on
   * the player's own final lap. The rest differs by session:
   * - In a main race (issues #866, #880, #1405): the final lap is the
   *   player's crossing under the white, and nothing is emitted while the
   *   TANK covers what is left of the race (judged without the margin, with a
   *   small allowance for estimate error; the distance by the lap counter or,
   *   in a timed race, up to the player's first crossing after the leader's
   *   predicted chequered flag); an unknown race length keeps emitting.
   * - In any other session, a heat race or a warmup included: the final lap
   *   is the white flag on the tick, which practice and qualifying show on
   *   the player's own last lap (how a heat race or a warmup shows it is
   *   unmeasured, #1767; a field-wide white would silence the countdown up to a lap
   *   early), and nothing is emitted while the tank covers a lap-limited
   *   session's remaining laps by its own lap counter; with no lap limit the
   *   tank alone decides.
   * Replaces the never-consumed `fuel.lapsRemaining.crossed` event.
   */
  "fuel.lapsLeft.crossed": SimEvent<"fuel.lapsLeft.crossed", { count: number; lapsLeft: number }>;
  /**
   * The tank covers what's left of the race (issue #880). A main-race event:
   * never emitted in any other session, a heat race or a warmup included.
   * Emitted at most once per stint, in the race ENDGAME — 10 or fewer laps to go by the
   * binding limit — when the tank covers the race (the `fuel.lapsLeft.crossed`
   * suppression) and the margin-adjusted count still covers it WITH A FULL
   * LAP IN HAND, against the lap counter (issue #866) or the timed-race
   * estimate (the player's laps up to the leader's predicted chequered flag,
   * issue #1405). Fires even when the tank holds far more
   * than the spoken warning band, so a surplus race still gets its
   * confirmation at 10-to-go; exact coverage stays silent (hysteresis).
   * Re-armed by a refuel and by any later real warning, so a burn-rate
   * spike arc speaks warning → reassurance again. Consumed by the "We have
   * enough fuel to finish the race. No need to box for fuel." Race Engineer
   * callout.
   */
  "fuel.lapsLeft.raceCovered": SimEvent<"fuel.lapsLeft.raceCovered", EmptySimEventPayload>;
  /**
   * The player completed a lap whose fuel use counts (issue #1081): a full
   * lap at racing pace, so no out-lap, in-lap, tow, full-course caution,
   * parade or cool-down lap, and never one in qualifying. From live, in-car telemetry
   * only. The track store keeps it for the next session in this car at this
   * track. Nothing speaks on this event.
   */
  "fuel.lapRecorded": SimEvent<"fuel.lapRecorded", FuelLapRecorded>;
  /**
   * Track-wetness state changed (issue #526). Emitted on every step change in
   * the sim's track-wetness state. `from`/`to` carry the canonical
   * {@link TrackWetness} enum values. The translator suppresses transitions
   * involving `Unknown` (Unknown ↔ x) so subscribers only see real changes.
   */
  "track.wetness.changed": SimEvent<"track.wetness.changed", { from: TrackWetness; to: TrackWetness }>;

  // ── Sim state (issue #1759) — what the sim and its screen are doing, on change ──
  /**
   * The sim's clock stopped or started again (issue #1759), with the sim still
   * connected and the live view of the driver's car on screen. `to === true`
   * once the clock has stood still long enough for the sim's translator to
   * call it a pause (iRacing: no `SessionTick` advance for 500 ms in the live
   * view); `to === false` on the first advance after it, before anything that
   * advance publishes, when the live view leaves the screen, before the
   * `sim.liveViewChanged` that reports it, and when the sim disconnects while
   * paused. It is owed whenever the sim's clock has stopped advancing in the
   * live view, whatever the cause, a hung sim included: an SDK pause flag alone
   * does not meet this, since the imperative audio cues rely on this event as
   * their only guard against sounding over a frozen game. A pause is decided
   * only while the live car view is on screen: out of it (a replay, the
   * garage, the session screen) a stalled clock is never a pause, since a
   * view's own load can stall it with nothing frozen for the driver, and a
   * stall that runs on past the return is counted from the return. Published
   * on change only, never repeated. A sim whose clock cannot be observed never
   * publishes it; consumers start out running.
   */
  "sim.pauseChanged": SimEvent<"sim.pauseChanged", { from: boolean; to: boolean }>;
  /**
   * The live view of the driver's own car left the screen or came back
   * (issue #1759). `to === true` when the screen stops showing the car the
   * driver is driving, live: a replay opened mid-session, a saved replay
   * loaded, or the driver out of the car (the garage, the session screen,
   * spectating). A sim publishes `to: true` for each of those, however it
   * learns of it. Published on the first tick that reads it, first in that
   * tick, before every other event of it (its teardown events included), so a
   * line another event of that tick fires is one fired outside the live view;
   * `to === false` on the first tick that shows the live car again, before
   * that tick's live events. Published on change only.
   * A connection lost while the live view was off does not count as a return:
   * `to === false` comes on the first live tick after reconnecting, and a
   * reconnect straight back to a view without the live car publishes nothing.
   * A sim without the notion never publishes it; consumers start out
   * with the live view on screen.
   */
  "sim.liveViewChanged": SimEvent<"sim.liveViewChanged", { from: boolean; to: boolean }>;
};

/** All event names the catalog supports. */
export type SimEventName = keyof SimEventMap;

/** The full envelope type for a given event name. */
export type SimEventOf<T extends SimEventName> = SimEventMap[T];
