/**
 * Preconditions a scenario shortcut can declare (issue #1127).
 *
 * A shortcut that drives the translator depends on harness state it does not
 * set up itself, and the failure mode when that state is missing is the worst
 * kind: PART of the run goes silent. Pressing a caution button with no session
 * preset applied plays every flag-driven line and drops every lineup-driven one
 * — `resolvePaceLineup` reads `DriverInfo.DriverCarIdx` to know who the
 * player is and returns `null` outright without it, while the caution's own
 * speak gate is flag-only — leaving nothing in the UI and one
 * `optional clause skipped — var {{caution.followCarNumber}} resolved to
 * nothing` in a debug log. A tester who hears that learns to distrust the
 * callouts rather than the setup.
 *
 * So a shortcut names what it needs, and the harness REFUSES to start it with
 * a message saying what is missing and how to fix it. It deliberately does not
 * fix it: the tester arranged whatever session state they have on purpose, and
 * a button that silently applies a preset over it is a worse surprise than a
 * refusal.
 *
 * The reason text lives on the rule rather than on each shortcut, so the three
 * caution buttons cannot drift from each other's wording.
 */
import { POSITION_READOUT_COOLDOWN_MS } from "@iracedeck/audio-scenarios/pit-crew";
import type { SessionClass } from "@iracedeck/event-bus";
import { isYellowFlagActive, readSubSessionId, readTrackId, type TelemetryData } from "@iracedeck/iracing-sdk";
import {
  classifySession,
  isOvalTrack,
  type PaceLineup,
  parseTrackLengthMeters,
  resolveIsMultiClass,
  resolvePaceCarIdx,
  resolvePaceCars,
  resolvePaceLineup,
  resolvePlayerCarIdx,
  resolveSessionType,
} from "@iracedeck/sim-events-iracing";

import { CLIPPED_TRACK_ID } from "./clipped-track.js";
import {
  FORMATION_LAP_DIST_PCT,
  FORMATION_PACE_CAR_IDX,
  FORMATION_PACE_LINE,
  FORMATION_PACE_ROW,
  FORMATION_SESSION_STATE,
  FORMATION_TRACK_SURFACE,
  MULTI_CLASS_OWN_PACE_CAR_IDX,
} from "./rolling-start-grid.js";
import { isLeaderCatchLap, RACE_PRESET_PLAYER_CAR_IDX } from "./scenario-shortcuts.js";
import { TRAFFIC_PLAYER_CAR_IDX } from "./traffic-telemetry.js";

/**
 * What a shortcut can require of the harness before it will run.
 *
 * `player-car-index` — session info names the player's car. Every `caution.*`
 * script variable reads the lineup, which needs it.
 *
 * `sdk-connected` — the mock SDK is connected (#1349). The overtake gate reads
 * the translator's latest telemetry, which a disconnected translator never
 * receives, so an overtake or gap line would be refused by its own gate while
 * the button looked as if it had worked. The rolling-start buttons need it for
 * the same reason one step removed (#1167): their callouts ask the translator
 * whether a formation is running, and a translator that sees no ticks never
 * opens one. So does the caution catch-up button (#1168): its two calls ask
 * whether the gap to the car ahead is open, which a translator that sees no
 * ticks never judges — the button would run for a minute and play nothing.
 * And the Fuel buttons (#1702): the fuel lines ask the translator which kind
 * of session it is, and it answers `null` until it has a tick to read the
 * session number from. And the Radar buttons (#1890): the spotter is silent
 * while there is no telemetry, since the sim is gone.
 *
 * `rolling-start-grid` — the translator would read the rolling-start buttons'
 * grid as a GRID in the session the harness holds (#1167): a race session,
 * naming the player's car and the pace car. Without it the formation calls
 * are refused by their own race-only gate, or lose the car to form up behind.
 *
 * `rolling-start-oval-grid` — that, and the translator would name the LANE:
 * the track is an oval. What "Formation (oval, two laps)" auditions is the
 * lane wording, so unlike the caution buttons, which treat the lane as an
 * enrichment and run on a road course too, that button is refused without it.
 *
 * `track-length` — session info carries a track length the translator can
 * read (#1168). The catch-up button's gap is a lap fraction times it; without
 * one the translator measures no gap on any tick, so the caution plays and
 * neither catch-up call ever does.
 *
 * `pace-car-gap` — session info names car {@link FORMATION_PACE_CAR_IDX} as the
 * pace car and carries a track length close to the race presets' (#1170). The leader's catch is a distance
 * between the leader and that car; without either the translator measures none.
 *
 * `clipped-track` — the session is at the track the harness's pit-zone loader
 * knows (#2067), so the first pass through the zone is a known clip.
 *
 * `traffic-player-car` — session info names car {@link TRAFFIC_PLAYER_CAR_IDX}
 * as the player's (#1113): the slot the rejoin train writes the player into
 * (`traffic-telemetry.ts`). On a session naming another car the translator
 * reads that car's slot, which the train leaves out of the world, so the
 * detector never sees the player stop and the whole run is silent.
 *
 * `race-preset-roster` — session info names car {@link RACE_PRESET_PLAYER_CAR_IDX}
 * as the player's, as the "race" and "race-oval" presets do (#1925). The start
 * review buttons seed a race order indexed for that roster, and the review
 * speaks the player's live position from it: on a session naming another car,
 * or none, the live position is unknown and the review is silent. So does
 * every other button that seeds such an order: the pit-stop, pitted-cars and
 * race-lap position buttons (#1952). It refuses a multi-class session, which
 * names car 7 too (#1874): there these lines say the place in class, which
 * the seeded order does not carry.
 *
 * `multi-class-roster` — the same roster with car classes, as the
 * "race-multi-class" preset has it (#1874). The class retirement button seeds
 * each car's class for it, and its line says the place in class only when the
 * driver list has more than one.
 *
 * `multi-class-start-roster` — that roster with a pace car for each class, as
 * the "race-multi-class-start" preset has it (#2074): with one pace car the
 * translator goes by the first class's moments, the opposite of what the
 * multi-class start button auditions, and outside a race it makes no call.
 *
 * `session-classified` — the Race Engineer can tell what kind of session the
 * mock is in (#1702): practice, test, qualifying or race, as
 * `classifySession` names it. The fuel countdown is heard per session kind,
 * through the "Speak in" toggles, and a session it cannot classify (the mock
 * boots with no session info) speaks no fuel line at all.
 *
 * `not-qualifying` — the mock is not in a qualifying session (#1081). A
 * qualifying lap never counts toward the fuel average, so a run that drives
 * laps to build one would end with none and play nothing.
 *
 * `race-session` — classified, and the session is a race (#1702). The enough-fuel
 * confirmation is the race countdown's closing line and is heard only there, and
 * so are the closing-car lines (#2064).
 *
 * `oval-track` — the track is an oval (#934), by the translator's own test. The
 * fuel lines say "pit" on an oval and "box" on a road course, so a button that
 * auditions the oval wording would play the other one on any other session.
 *
 * `translator-session-current` — the translator's latest tick is in the
 * session the mock is in (#1702). The two rules above classify the mock's
 * telemetry, but the fuel gate classifies the translator's (`getSessionClass()`
 * reads the session number off its latest tick), and a telemetry write does
 * not reach the translator until the next tick. With the tick loop paused or
 * slowed, a session number changed by hand is one the precondition would see
 * and the gate would not: the button would be accepted and every fuel line
 * judged against the session before, its kind and its final-lap marker. So
 * the rule compares the session identity the translator keeps, `SessionNum`
 * and a named `SubSessionID` (whose change it takes, and resets the session
 * for, on a tick too), not the session type, which two entries of one kind
 * share. Connecting opens no such window (the mock delivers a tick on
 * connect).
 *
 * `before-final-lap` — the player is not on their final lap and the
 * session's chequered flag is not out (#1702), as the translator's
 * `isPlayerFinalLapStarted()` answers it: the fuel contracts' speak gate
 * asks the same reader and refuses a line there, so a fuel button would be
 * accepted and play nothing. Every Fuel button declares it, the countdown run
 * too: it puts the car on a racing lap but shows no green flag, and in a race
 * the translator keeps the last lap marked until one.
 *
 * `no-yellow-shown` — the translator's latest tick shows no yellow or caution
 * (#1871). The "Yellow cleared" speak gate asks the same predicate of the same
 * telemetry and refuses the line while one is up, so the button would be
 * accepted and play nothing.
 *
 * `position-readout-free` — no position has been read out in the last
 * {@link POSITION_READOUT_COOLDOWN_MS} (#1952). The race status and the race
 * position change share that window with every other position line and are
 * dropped inside it, so a button for one, pressed right after another
 * position button, would be accepted and play nothing. Declared by the
 * buttons whose line ASKS the window; a line that only stamps it (a pit stop,
 * a pass of the pits) is heard whatever it holds.
 */
export type ShortcutPrecondition =
  | "player-car-index"
  | "sdk-connected"
  | "rolling-start-grid"
  | "rolling-start-oval-grid"
  | "track-length"
  | "pace-car-gap"
  | "clipped-track"
  | "traffic-player-car"
  | "race-preset-roster"
  | "multi-class-roster"
  | "multi-class-start-roster"
  | "session-classified"
  | "not-qualifying"
  | "race-session"
  | "oval-track"
  | "translator-session-current"
  | "before-final-lap"
  | "no-yellow-shown"
  | "position-readout-free";

/** The live harness state a precondition is checked against, read by the route on every start. */
export type HarnessPreconditionState = {
  sessionInfo: Record<string, unknown> | null;
  isConnected: boolean;
  /**
   * The mock's current telemetry. Read for the session it is in
   * (`SessionNum`): whether a session is a race is a question about one entry
   * of the session list, and the translator answers it against this.
   */
  telemetry: TelemetryData;
  /**
   * The translator's latest telemetry (`getLatestTelemetry()`), `null` before
   * its first tick or once disconnected: what `getSessionClass()` reads the
   * session number from. It lags {@link telemetry} by a write until the next
   * tick.
   */
  translatorTelemetry: TelemetryData | null;
  /**
   * The `WeekendInfo.SubSessionID` the translator last took into its session
   * identity (`readSimState()`'s `lastObservedSubSessionId`), `null` while it
   * has none. Session info is read live by both sides, but the translator
   * takes a new subsession, and resets the session's state for it, only on
   * its next tick.
   */
  translatorSubSessionId: number | null;
  /**
   * The translator's `isPlayerFinalLapStarted()`: true from the player's own
   * last lap or with the chequered flag out, `null` when it cannot tell (no
   * tick, a session type never read). Not derivable from the telemetry alone:
   * in a race it is a marker the translator keeps until a green flag says the
   * race went on.
   */
  playerFinalLapStarted: boolean | null;
  /**
   * The catalog's own `canAnnouncePosition()`: whether the window the race's
   * position readouts share is open.
   */
  positionReadoutFree: boolean;
};

type PreconditionRule = {
  /** True when the harness satisfies the requirement. */
  satisfied: (state: HarnessPreconditionState) => boolean;
  /** What is missing and how to fix it. Shown to the tester verbatim. */
  reason: string;
};

/**
 * Whether session info names the player's car — asked of the translator's own
 * `resolvePlayerCarIdx`, the read this precondition exists to get ahead of,
 * rather than of a restatement of it. A restated rule drifts the moment the
 * resolver tightens, and a check that admits a value the resolver rejects lets
 * the half-silent run through anyway, which is the whole failure it is here to
 * prevent.
 */
function namesPlayerCar(sessionInfo: Record<string, unknown> | null): boolean {
  return resolvePlayerCarIdx(sessionInfo) !== null;
}

/**
 * What the translator's lineup reader makes of the rolling-start buttons' grid
 * in the session the harness holds (issue #1167) — the read their callouts
 * will make at speak time, made here before the run.
 *
 * Asked of `resolvePaceLineup` and `isOvalTrack` themselves, for the reason
 * {@link namesPlayerCar} asks `resolvePlayerCarIdx`: the grid frame is several
 * rules at once — a race session, in a known pre-green state, naming the
 * player's car and the pace car, the pace car holding no row and one car on
 * pole — and a copy of any of them here would drift the day the reader
 * tightened, admitting the very run this check exists to refuse. The
 * telemetry is the grid the buttons patch in (`rolling-start-grid.ts`) over
 * the session number the mock is in, so the answer is about THIS grid in THIS
 * session and nothing has to be assumed about either.
 */
function readFormationGrid(state: HarnessPreconditionState): PaceLineup | null {
  const telemetry = {
    SessionNum: state.telemetry.SessionNum,
    SessionState: FORMATION_SESSION_STATE,
    CarIdxPaceLine: FORMATION_PACE_LINE,
    CarIdxPaceRow: FORMATION_PACE_ROW,
    CarIdxLapDistPct: FORMATION_LAP_DIST_PCT,
    CarIdxTrackSurface: FORMATION_TRACK_SURFACE,
  } as TelemetryData;

  return resolvePaceLineup(telemetry, state.sessionInfo, isOvalTrack(state.sessionInfo));
}

/**
 * The session the mock is in, classified as the Race Engineer classifies it
 * (issue #1702): the translator's own `resolveSessionType` and
 * `classifySession`, which is what `getSessionClass()` answers once the
 * translator has a tick. Both are asked, not restated, so "a race" means here
 * what it means to the fuel countdown's session gate;
 * `fuel-countdown-shortcuts.test.ts` checks the two agree on every session
 * preset.
 */
function classifyMockSession(state: HarnessPreconditionState): SessionClass | null {
  return classifySession(resolveSessionType(state.sessionInfo, state.telemetry));
}

/**
 * Whether the translator has processed the session the mock is in (issue
 * #1702), by the translator's own session identity, `(SubSessionID,
 * SessionNum)` (`session-identity.ts`, #1509): its latest tick carries the
 * mock's `SessionNum`, and, when the mock's session info names a
 * subsession, the translator has taken that one. Comparing the session TYPE
 * alone let a switch between two entries of one type through, with the old
 * session's state (its final-lap marker) still on the translator; the
 * identity is also what makes the translator reset that state, on the tick
 * that sees it change. A session info without a `SubSessionID` leaves that half out, as the translator does.
 */
function translatorSeesMockSession(state: HarnessPreconditionState): boolean {
  if (state.translatorTelemetry === null) return false;

  if (state.translatorTelemetry.SessionNum !== state.telemetry.SessionNum) return false;

  const subSessionId = readSubSessionId(state.sessionInfo);

  return subSessionId === null || subSessionId === state.translatorSubSessionId;
}

const PRECONDITION_RULES: Record<ShortcutPrecondition, PreconditionRule> = {
  "player-car-index": {
    satisfied: (state) => namesPlayerCar(state.sessionInfo),
    reason:
      "Apply a session preset first. This sequence's caution lines read the driver list to work out which car is yours " +
      "(DriverInfo.DriverCarIdx), so without one the follow-car, restart-position and lane lines are all silent while the " +
      'flag lines still play — a half-silent run that reads as broken callouts. The "race" preset is the one the ' +
      'description asks for; "race-oval" is the same 18-car field on an oval, which additionally names the lane a ' +
      "double-file restart forms up in.",
  },
  "sdk-connected": {
    satisfied: (state) => state.isConnected,
    reason:
      'Connect the mock SDK first (the "Connected" toggle in the header). This callout checks a gate that reads what ' +
      "the translator has seen: the overtake gate reads live telemetry (on track, at racing speed, off pit road, " +
      "nobody alongside), a rolling-start call asks whether a formation is running, a catch-up call asks whether " +
      "your gap under caution is open, a fuel line asks which kind of session you are in, which the translator " +
      "reads off its latest tick, and the spotter is silent for a sim that has gone away. The button arranges what it can itself, but a disconnected translator receives no " +
      "telemetry, so the gate stays shut and the line is silent for the wrong reason.",
  },
  "rolling-start-grid": {
    satisfied: (state) => readFormationGrid(state)?.anchor === "grid",
    reason:
      'Apply the "race" or "race-oval" session preset first. The rolling-start buttons form the field up on a grid ' +
      "indexed for that roster (the pace car at index 0, your car at index 7), and the translator reads it as a grid " +
      "only in a race session whose driver list names both (DriverInfo.DriverCarIdx, DriverInfo.PaceCarIdx). Without " +
      "one the formation calls are refused by their own race-only gate, or lose the car you form up behind, and the " +
      "button reads as broken callouts rather than as a session that was never set up.",
  },
  "rolling-start-oval-grid": {
    satisfied: (state) => {
      const grid = readFormationGrid(state);

      return grid?.anchor === "grid" && grid.line !== null;
    },
    reason:
      'Apply the "race-oval" session preset first. This run auditions the lane wording ("Inside line, behind car…"), ' +
      "which the translator names only on an oval running double file, in a race session whose driver list names your " +
      "car and the pace car (DriverInfo.DriverCarIdx, DriverInfo.PaceCarIdx). On any other session the formation " +
      "calls would speak without the lane or not at all, and the run would not be the one its description promises. " +
      'The "race" preset is the same field on a road course: Rolling Start → Pace car moving and → Car ahead ' +
      "changed run there, with no lane named.",
  },
  "track-length": {
    // The translator's own parse, the pure half of its cached track-length
    // read: asked, not restated, so "a usable track length" means here exactly
    // what it means to the diff that divides by it.
    satisfied: (state) => parseTrackLengthMeters(state.sessionInfo) !== null,
    reason:
      'Apply the "race" or "race-oval" session preset first, or give the session a WeekendInfo.TrackLength the sim ' +
      'would write (for example "2.38 km"). This run opens your gap to the car ahead by moving lap distances, and the ' +
      "translator turns a lap fraction into a gap by multiplying it by the track length: without one it measures no " +
      "gap at all, so the caution would play for a minute with neither catch-up call in it.",
  },
  "pace-car-gap": {
    // The translator's own two reads, as for `track-length`.
    satisfied: (state) => {
      const trackLength = parseTrackLengthMeters(state.sessionInfo);

      return (
        resolvePaceCarIdx(state.sessionInfo) === FORMATION_PACE_CAR_IDX &&
        trackLength !== null &&
        isLeaderCatchLap(trackLength)
      );
    },
    reason:
      'Apply the "race" or "race-oval" session preset first. This run closes the leader up to the pace car, and the ' +
      `translator measures that from the pace car's own slot (DriverInfo.PaceCarIdx, index ${FORMATION_PACE_CAR_IDX} here) and ` +
      "the track length (WeekendInfo.TrackLength): without either it never sees the leader catch it, and the call is " +
      "missing from the run. On a lap much shorter or longer than those presets' the leader's steps land on the wrong " +
      "side of the distance that counts as caught.",
  },
  "clipped-track": {
    satisfied: (state) => readTrackId(state.sessionInfo) === CLIPPED_TRACK_ID,
    reason:
      'Apply the "race-clipped-pit-entry" session preset first. It is the one track the harness knows from an ' +
      "earlier visit for a racing line that runs through the pit entry. At any other the first pass is called as a " +
      "pit entry, which is what this button shows not to happen.",
  },
  "traffic-player-car": {
    // The translator's own resolver, as for `player-car-index`: asked, not
    // restated, so "your car" means here exactly what it means to the detector.
    satisfied: (state) => resolvePlayerCarIdx(state.sessionInfo) === TRAFFIC_PLAYER_CAR_IDX,
    reason:
      'Apply the "race" or "race-oval" session preset first. This run puts a field of cars on track indexed for that ' +
      `roster, your car at index ${TRAFFIC_PLAYER_CAR_IDX}, and the translator reads which car is yours from the driver ` +
      "list (DriverInfo.DriverCarIdx). On a session naming another car, or none, the detector would read an empty " +
      "slot as yours and the whole run would be silent.",
  },
  "race-preset-roster": {
    // The translator's own resolvers, as for `traffic-player-car`.
    satisfied: (state) =>
      resolvePlayerCarIdx(state.sessionInfo) === RACE_PRESET_PLAYER_CAR_IDX &&
      resolveIsMultiClass(state.sessionInfo) !== true,
    reason:
      'Apply the "race" or "race-oval" session preset first. This button ranks a field of cars indexed for that ' +
      `roster, your car at index ${RACE_PRESET_PLAYER_CAR_IDX}, and its line speaks your live position from it. On a ` +
      "session naming another car as yours, or none, your position is unknown and the line is silent; in a multi-class " +
      "session it would say your place in class, which this button does not set up.",
  },
  "multi-class-roster": {
    satisfied: (state) =>
      resolvePlayerCarIdx(state.sessionInfo) === RACE_PRESET_PLAYER_CAR_IDX &&
      resolveIsMultiClass(state.sessionInfo) === true,
    reason:
      'Apply the "race-multi-class" session preset first. This button ranks a field of two classes indexed for that ' +
      `roster, your car at index ${RACE_PRESET_PLAYER_CAR_IDX}, and its line speaks your place in class. The Race ` +
      "Engineer reads whether the race has classes from the driver list (DriverInfo.Drivers[].CarClassID), and in a " +
      "single-class session it would say your overall position instead.",
  },
  "multi-class-start-roster": {
    satisfied: (state) =>
      // As the lineup reader asks it: a Heat Race is no grid to it.
      resolveSessionType(state.sessionInfo, state.telemetry) === "Race" &&
      resolvePlayerCarIdx(state.sessionInfo) === RACE_PRESET_PLAYER_CAR_IDX &&
      resolvePaceCars(state.sessionInfo).has(FORMATION_PACE_CAR_IDX) &&
      resolvePaceCars(state.sessionInfo).has(MULTI_CLASS_OWN_PACE_CAR_IDX) &&
      resolvePaceCars(state.sessionInfo).size === 2,
    reason:
      'Apply the "race-multi-class-start" session preset first. This button forms up two classes behind a pace car each, ' +
      "indexed for that roster, and the Race Engineer finds the pace cars in the driver list " +
      "(DriverInfo.Drivers[].CarIsPaceCar). With only one listed he would speak at the first class's moments, and " +
      "outside a race he makes no formation call.",
  },
  "session-classified": {
    satisfied: (state) => classifyMockSession(state) !== null,
    reason:
      'Apply a session preset first ("practice", "testing", "qualifying", "lone-qualifying", "race" or "race-oval"). ' +
      "The fuel countdown is heard per kind of session, through the Speak in toggles (Race, Practice, Qualifying, " +
      'Test; here the "Fuel countdown: speak in …" checkboxes in Global Settings), so the Race Engineer reads which ' +
      "kind of session you are in (SessionInfo.Sessions[SessionNum].SessionType). The harness boots with no " +
      "session info, and in a session it cannot classify no fuel line is spoken at all.",
  },
  "not-qualifying": {
    satisfied: (state) => classifyMockSession(state)?.category !== "qualifying",
    reason:
      'Apply the "practice", "testing" or "race" session preset first. This run drives laps so the translator can work ' +
      "out your fuel use, and laps driven in qualifying never count toward it: the car runs light there. In a " +
      "qualifying session there would be no estimate, and the whole run would be silent.",
  },
  "race-session": {
    satisfied: (state) => classifyMockSession(state)?.category === "race",
    reason:
      'Apply the "race" or "race-oval" session preset first. The Race Engineer speaks this line in a race only, and ' +
      'in any other session it is silent. "Enough fuel to finish" also needs "Fuel countdown: speak in Race" checked.',
  },
  "oval-track": {
    satisfied: (state) => isOvalTrack(state.sessionInfo),
    reason:
      'Apply the "race-oval" session preset first. This button auditions the oval wording ("pit" instead of "box"), ' +
      "which the Race Engineer picks from the track (WeekendInfo.Category, then WeekendInfo.TrackType). On any other " +
      "session the line would play its road-course wording.",
  },
  "before-final-lap": {
    // The fuel speak gate's own test, `!== true`: an unknown answer speaks.
    satisfied: (state) => state.playerFinalLapStarted !== true,
    reason:
      "You are on your final lap, or the session's chequered flag is out, and the Race Engineer speaks no fuel count " +
      "there: the line would be refused as it reached the radio. To get back before the final lap, apply the " +
      '"hot-lap" telemetry preset (racing, no flag shown); in a race also show a green flag for one tick ' +
      "(SessionFlags with the Green bit, 4), since a race keeps its last lap marked until a green says it went on. " +
      "Tick once and press again.",
  },
  "no-yellow-shown": {
    satisfied: (state) => !isYellowFlagActive(state.translatorTelemetry),
    reason:
      "A yellow or caution flag is out in the telemetry, and the Race Engineer never says it has cleared while one is: " +
      "the line would be refused as it reached the radio. Patch SessionFlags to 0 and tick once, then press again. " +
      'Clearing a local yellow this way also makes the translator announce "Yellow cleared" itself, three seconds later.',
  },
  "position-readout-free": {
    satisfied: (state) => state.positionReadoutFree,
    reason:
      "Your position was read out a moment ago, and in a race the Race Engineer does not say it again within " +
      `${POSITION_READOUT_COOLDOWN_MS / 1000} seconds: the line would be dropped. Wait that long after the last ` +
      "position call and press again.",
  },
  "translator-session-current": {
    satisfied: translatorSeesMockSession,
    reason:
      "The translator has not read the session you are in yet. The Race Engineer reads which session it is from the " +
      "translator's latest tick (SessionInfo.Sessions[SessionNum], and WeekendInfo.SubSessionID when the session " +
      "info names one), and the session has changed since that tick, because the tick loop is paused or slowed. Tick " +
      "once (or resume the loop) and press again: run now, every fuel line would be judged against the session before, " +
      "its kind and whether its final lap had started.",
  },
};

/**
 * The first unmet precondition's reason, or `null` when the shortcut may run.
 *
 * Necessary rather than sufficient, and deliberately so: a preset that names a
 * player car whose roster does not hold the rest of the field (`practice`, with
 * its empty driver list) still passes here and still resolves fewer lines than
 * the description promises. The bar is the one state whose absence silences the
 * lineup family WHOLESALE, not every state that could thin it out — a stricter
 * gate would start refusing runs the sequence supports.
 */
export function checkShortcutPreconditions(
  preconditions: readonly ShortcutPrecondition[] | undefined,
  state: HarnessPreconditionState,
): string | null {
  for (const name of preconditions ?? []) {
    const rule = PRECONDITION_RULES[name];

    if (!rule.satisfied(state)) return rule.reason;
  }

  return null;
}
