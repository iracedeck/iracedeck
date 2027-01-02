/**
 * Curated one-click triggers for the active Pit Crew scenarios + a few
 * handy state changes that don't naturally fall out of telemetry mutation.
 *
 * Each shortcut maps to a `bus.publish` call with a fully-formed payload.
 * Authoring scenarios this way is faster than hand-editing JSON in the
 * raw event injector — the user can focus on hearing/seeing the response,
 * not on writing event payloads.
 *
 * Adding a shortcut: append an entry below. Adding a category: pick a
 * stable `category` string and add at least one entry under it. Order in
 * the array drives display order in the UI.
 */
import { DEFAULT_MAX_QUEUE_WAIT_MS } from "@iracedeck/audio-scenarios";
import {
  buildOvertakeGainedPositionContract,
  buildOvertakePittedCarsContract,
  buildPositionContract,
  buildPositionPitVisitContract,
  buildRaceStatusContract,
  CAUTION_LINEUP_CHANGE_DELAY_MS,
  LIMITER_MISSING_DELAY_MS,
  type QualifyingInvalidationSnapshot,
  ROLLING_START_LINEUP_CHANGE_DELAY_MS,
  type SectorComparisonInput,
  START_REVIEW_MAX_QUEUE_WAIT_MS,
  TRAFFIC_CONTRACTS,
} from "@iracedeck/audio-scenarios/pit-crew";
import {
  type IncidentAhead,
  OpponentPenaltyFlag,
  RACE_LAPS_REMAINING_MARKS,
  RACE_TIME_REMAINING_MARKS,
  type RaceStartSnapshot,
  type SimEventName,
  type StartCountdownSeconds,
  type TelemetryReadoutRequest,
  TrackWetness,
} from "@iracedeck/event-bus";
import {
  CarLeftRight,
  EngineWarnings,
  Flags,
  IncidentFlags,
  PaceMode,
  PitSvFlags,
  PitSvStatus,
  REPLAY_EXIT_GRACE_MS,
  SessionState,
  TrkLoc,
} from "@iracedeck/iracing-sdk";
import { LEADER_CATCH_DISTANCE_M } from "@iracedeck/race-model";
import {
  CATCH_UP_DWELL_MS,
  CATCH_UP_REMINDER_MS,
  CATCH_UP_SETTLE_MS,
  DAMAGE_DEBOUNCE_MS,
  DAMAGE_INCIDENT_GRACE_MS,
  DAMAGE_REPAIR_MASK,
  FUEL_CALLOUT_DEFAULT_MARGIN_LAPS,
  FUEL_LAPS_LEFT_MAX_COUNT,
  PIT_READBACK_EXIT_DELAY_MS,
  YELLOW_CLEARED_HOLD_MS,
} from "@iracedeck/sim-events-iracing";

import type { CarAheadReading } from "./car-ahead-reading.js";
import { TIRE_WEAR_REPORT_EXAMPLE } from "./event-names.js";
import type { BitsPatch, TelemetryPatch } from "./mock-sdk-controller.js";
import {
  FORMATION_FOLLOW_CAR_IDX,
  FORMATION_GRID_PATCH,
  FORMATION_LAP_DIST_PCT,
  FORMATION_PACE_CAR_IDX,
  FORMATION_PACE_LINE,
  FORMATION_PACE_ROW,
  FORMATION_POLE_CAR_IDX,
  FORMATION_SESSION_STATE,
  FORMATION_TRACK_SURFACE,
  MULTI_CLASS_GRID_PATCH,
  MULTI_CLASS_OWN_STAGED_PCT,
  multiClassLapDist,
  multiClassSurfaces,
} from "./rolling-start-grid.js";
import { type ComposedTarget, composeSectorComparison } from "./sector-comparison-snapshot.js";
import type { ShortcutPrecondition } from "./shortcut-preconditions.js";
import { TRAFFIC_REJOIN_SEQUENCE, TRAFFIC_REJOIN_TEARDOWN } from "./traffic-telemetry.js";

/** Fields every shortcut carries, whatever it drives. */
type ScenarioShortcutBase = {
  id: string;
  category: string;
  label: string;
  description?: string;
  /**
   * Harness state this shortcut needs before it will run (issue #1127).
   * Checked by `POST /api/shortcut/start`, which REFUSES the run and hands the
   * UI the rule's reason rather than letting the button proceed into a
   * half-silent sequence. Optional — a shortcut that sets up everything it
   * needs declares none, which is all of them but the caution four (a
   * session preset, and for the catch-up one a track length in it and a
   * connected mock SDK too), the
   * overtake and gap ones (a connected mock SDK), the rolling-start four
   * (both: a race session the formation grid reads in, on an oval for the
   * whole-formation run, and a connected mock SDK), the rejoin train (a
   * session naming the player's car at the index its field writes it into,
   * and a connected mock SDK) and the Fuel buttons (a session the Race
   * Engineer can classify, a race for "Enough fuel to finish", and a
   * connected mock SDK, issue #1702; an oval too for the three oval ones,
   * issue #934).
   */
  requires?: readonly ShortcutPrecondition[];
};

/**
 * The pit limiter's engaged bit, set or cleared over whatever else
 * `EngineWarnings` holds (issue #1548) — the panel's warning checkboxes, or the
 * repair bits a damage button left lit. Engaged is this bit to every limiter
 * reader, the two delayed limiter warnings' gates included; the
 * `dcPitSpeedLimiterToggle` a patch carries beside it is the capability.
 */
const LIMITER_BIT_ON: BitsPatch = { setBits: EngineWarnings.PitSpeedLimiter };
const LIMITER_BIT_OFF: BitsPatch = { clearBits: EngineWarnings.PitSpeedLimiter };

/** A 1x rise of the driver's own incident count at a replay frame (issue #1854), as `replay.incident` carries it. */
function ownIncidentRise(frame: number, sessionTimeMs: number): Record<string, unknown> {
  return {
    subSessionId: 86697546,
    sessionNum: 2,
    sessionUniqueId: 4,
    carIdx: 7,
    carNumberRaw: 2,
    frame,
    sessionTimeMs,
    delta: 1,
    source: "telemetry",
  };
}

/**
 * One step of a `telemetrySequence` (issue #1127): a telemetry patch, then a
 * wait before the next step.
 *
 * `patch` is wire-level, not `TelemetryData` — `null` DELETES a key, the
 * sentinel `mutateTelemetry` reads. `holdMs` is the pause AFTER the patch has
 * been applied; omit it on the last step, which has nothing to wait for.
 *
 * `tick` asks `/api/telemetry` to tick the translator once, synchronously,
 * right after the patch lands (#1349). Without it the translator sees the patch
 * on the mock's next timer tick, and that timer is the tester's to slow (up to
 * 5 s) or pause, so a step whose ONLY job is to put state in front of the
 * publish that follows cannot rely on a hold. A step that sets up for the
 * translator to announce something over time still holds instead.
 *
 * Every step that turns `IsReplayPlaying` on asks for a tick (issue #1768),
 * so the translator is in the replay before anything after it lands. A
 * bracket whose opening step the translator never saw is no bracket: with the
 * tick loop paused, a run that failed right after it has its teardown close a
 * replay the translator never entered, and the tick there reads what the
 * bracket arranged as live edges and announces them.
 */
export type TelemetryStep = {
  patch: Record<string, unknown>;
  holdMs?: number;
  tick?: boolean;
};

/** One bus publication as the harness wires it: the event name and its payload. */
export type PublishedEvent = {
  event: SimEventName;
  data: Record<string, unknown>;
};

/**
 * A shortcut that publishes ONE bus event — the original and still the common
 * shape. It injects past the translator, which is what makes it a one-click
 * audition of a scenario: no telemetry has to be arranged to reach the event.
 */
export type BusEventShortcut = ScenarioShortcutBase & {
  event: SimEventName;
  data: Record<string, unknown>;
  /**
   * Optional telemetry steps applied BEFORE publishing `event` (issue #1211),
   * in order and holding between them exactly as a
   * {@link TelemetrySequenceShortcut} runs them — the UI plays any sequence
   * first and publishes after it. Where `telemetryPatch` is one patch, this is
   * for a setup the translator must SEED rather than announce: a replay-mode
   * bracket (`IsReplayPlaying` true with the patch, then false, held for
   * {@link REPLAY_EXIT_SETTLE_MS}), which the translator suppresses every
   * event through and re-seeds each diff from once the exit grace has run.
   * Exists for "Damage Detected": the damage line's `speakGate` asks the
   * translator whether a repair is needed (its settled damage state), so the
   * button has to set the repair bits, and setting them live would be a
   * rising edge the translator then announces a second time, five seconds
   * later.
   */
  telemetrySequence?: readonly TelemetryStep[];
  /**
   * Events published BEFORE `event`, in order, in the SAME `/api/bus/publish`
   * call — back to back and synchronously, exactly as the translator publishes
   * one tick's emits (issue #1122). Exists for the incident pair: the
   * translator emits `incident.scored` and then `incident.occurred` on one
   * flush, and the qualifying lap-invalidation callout wins the Voice bus
   * over the incident line only because the first is dispatched, and its
   * fire has taken the bus, before the second is published. A shortcut that
   * stands for "an incident" therefore leads with `incident.scored`, so the
   * audition hears what the driver would. Publishing the two as separate
   * requests would still play the same clip today (the bus stays busy for
   * the whole line), but would not be the mechanism under test.
   */
  precedingEvents?: readonly PublishedEvent[];
  /**
   * Optional snapshot for the qualifying lap-invalidation scenario (issue #567).
   * When present, the UI POSTs `/api/qualifying-invalidation/snapshot` with this
   * payload BEFORE publishing `event`, so the scenario's resolver returns the
   * intended snapshot at fire time. A single click therefore drives both the
   * snapshot setup and the trigger event.
   */
  qualifyingInvalidationSnapshot?: QualifyingInvalidationSnapshot;
  /**
   * Optional snapshot for the race-start scenario (issue #568). Same mechanism
   * as `qualifyingInvalidationSnapshot`: the UI POSTs `/api/race-start/snapshot`
   * BEFORE publishing `event` (always `session.changed`), so the scenario's
   * resolver returns the intended snapshot — including the grid position, which
   * the production translator reads from `QualifyResultsInfo` rather than the
   * event payload. Lets QA exercise each position clause deterministically.
   */
  raceStartSnapshot?: RaceStartSnapshot;
  /**
   * Optional sector comparison for the sector-comparison callouts (issue
   * #1572): the lap timer's composed input (the track's sectors, and the
   * player's, the leader's and the neighbours' recent laps), which the
   * harness cannot build from the mock's telemetry. Same mechanism as the
   * snapshots above: the UI POSTs `/api/sector-comparison/snapshot` BEFORE
   * publishing `event`, and `getSectorComparison` answers it at fire time.
   */
  sectorComparisonSnapshot?: SectorComparisonInput;
  /**
   * Optional car ahead and its gap (issue #2239), for a line that reads them as
   * it is spoken. Unlike the snapshots above the server sets it at the
   * shortcut's start, and clears it at the start of any without one.
   */
  carAhead?: CarAheadReading;
  /**
   * Optional telemetry patch applied BEFORE publishing `event` (issue #1051),
   * same push-before-fire ordering as the two snapshots above: the UI POSTs
   * `/api/telemetry` with `{ patch }` and awaits it.
   *
   * Exists because the two pit-limiter families are gated on whether
   * `dcPitSpeedLimiterToggle` EXISTS, and both families subscribe to the same
   * events. Without the patch, clicking a "no limiter" shortcut on default
   * telemetry plays the LIMITER family's line instead — audible, plausible,
   * and the wrong family, so a tester would score it a pass. Each shortcut
   * therefore sets up its own equipment rather than relying on harness state.
   *
   * Values are wire-level, not `TelemetryData`: `null` DELETES a key (the
   * sentinel `mutateTelemetry` reads), which is the only way to make a field
   * absent over JSON, and a `{ setBits, clearBits }` object patches bits of a
   * bitfield rather than replacing it (`BitsPatch`, issue #1548).
   */
  telemetryPatch?: Record<string, unknown>;
  /**
   * Optional telemetry steps applied AFTER publishing `event` (issue #1167),
   * in order and holding between them as `telemetrySequence` does. The first
   * is usually an empty patch whose hold is the listening time.
   *
   * Exists for "One Lap to Green": its callout speaks only while the
   * translator holds a rolling-start formation, so the button's setup
   * sequence puts one in front of the translator — and a formation left
   * running is a session left in `ParadeLaps` with the grid still lined up
   * and per-car lap progress still in the telemetry, which the next
   * translator-driven button inherits. Measured against the caution buttons:
   * each then also publishes formation lineup changes — a formation call in
   * the middle of a caution — and "Caution → extra lap" loses the extra lap
   * it exists to audition, since it counts on telemetry with no per-car lap
   * progress. (The bus-event buttons are not what suffers: an overtake button
   * publishes past the translator's own before-the-green guards and speaks
   * either way.) So it stands the formation down again once its line has had
   * time to play; `rolling-start-shortcuts.test.ts` pins both halves.
   *
   * The UI runs it whenever the run wrote any telemetry, not only after a
   * publish that went through: a refused publish, or a setup step that failed
   * part-way, leaves the setup's state behind just the same. After a failure
   * it applies {@link failedRunTeardown}'s copy: the patches without their
   * listening holds, but with the hold of any step that turns `IsReplayPlaying`
   * off, which waits out the translator's replay-exit grace so the next
   * button's first live edge is not swallowed. So a teardown has to put the
   * harness right from ANY prefix of its setup, a bracket left open included.
   *
   * Every shortcut whose setup opens a replay-mode bracket carries one, ending
   * with replay mode closed and {@link SEEDED_TICK} (issue #1768): a setup cut
   * off inside its bracket otherwise leaves the mock in replay, where the
   * translator publishes nothing for any button. "Damage Detected", whose
   * setup closes its own bracket, carries {@link CLOSE_REPLAY_TEARDOWN}.
   */
  teardownSequence?: readonly TelemetryStep[];
};

/**
 * A shortcut that drives the TRANSLATOR instead of the bus (issue #1127): a
 * sequence of telemetry patches with waits between them, and NO `bus.publish`
 * at all. The UI applies each step in order and holds for `holdMs` before the
 * next.
 *
 * Exists because a bus-event shortcut cannot audition a translator DECISION.
 * `flag.yellow.cleared` is now emitted only for a yellow episode that stayed
 * LOCAL — a full-course caution ends with a restart, which is announced
 * already (on the oval measured, by the start lights' go line) — and the thing
 * to hear is the SILENCE where the all-clear used to land. Publishing `flag.yellow.cleared` proves the opposite of the question:
 * it speaks the line unconditionally, because the translator that decides
 * whether to emit it has been stepped over. Only telemetry can ask.
 *
 * The two shapes are a union rather than one type with both fields optional so
 * a shortcut driving NOTHING cannot be written: an event-less, sequence-less
 * button renders and does nothing when pressed, which reads as a broken
 * scenario rather than as a broken shortcut.
 */
export type TelemetrySequenceShortcut = ScenarioShortcutBase & {
  telemetrySequence: readonly TelemetryStep[];
  event?: never;
  data?: never;
  precedingEvents?: never;
  telemetryPatch?: never;
  /**
   * Optional steps applied AFTER the sequence (issue #1113), as a bus-event
   * shortcut's {@link BusEventShortcut.teardownSequence} is applied after its
   * publish, and on the same terms: the UI runs it whenever the run wrote any
   * telemetry, its failed-run copy ({@link failedRunTeardown}) after a step
   * failed. A sequence that opens a replay-mode bracket or leaves state behind
   * puts the harness right here rather than in its own last steps, which a
   * POST failing part-way never reaches: the rejoin train, whose first step
   * opens replay mode and whose run leaves the player stopped among a field.
   *
   * Every sequence that opens a replay-mode bracket carries one, ending with
   * replay mode closed and {@link SEEDED_TICK} (issue #1768), since a POST
   * failing inside the bracket otherwise leaves the mock in replay. A run
   * whose closing bracket hands the car back carries that bracket as its
   * teardown (the autofuel takeover, the empty stop, the limiter cuts, the
   * fuel countdown); one that closes its bracket at the start and hands
   * nothing back carries {@link CLOSE_REPLAY_TEARDOWN}.
   */
  teardownSequence?: readonly TelemetryStep[];
  /**
   * Optional qualifying lap-invalidation snapshot, posted BEFORE the first
   * step (issue #1211) — the push the bus-event shortcuts make, which the UI
   * does for any shortcut carrying one. The incident events a sequence drives
   * come from the translator, but the qualifying callout decides whether the
   * lap was a flying one from this snapshot, so an incident sequence posts one
   * to choose the line its burst gets: a qualifying flying lap, or a race
   * snapshot that makes the qualifying callout stand down whatever an earlier
   * button left posted.
   */
  qualifyingInvalidationSnapshot?: QualifyingInvalidationSnapshot;
  raceStartSnapshot?: never;
  sectorComparisonSnapshot?: never;
  carAhead?: never;
};

/**
 * A shortcut that opens the quiet window on the Voice bus, as a Damage Report
 * key does (issue #1996). No bus event carries it, since the key is a deck
 * action, so the UI posts `/api/quiet-window` and the tester presses other
 * buttons into the silence.
 */
export type QuietWindowShortcut = ScenarioShortcutBase & {
  quietWindow: true;
  carAhead?: never;
  event?: never;
  data?: never;
  precedingEvents?: never;
  telemetryPatch?: never;
  telemetrySequence?: never;
  teardownSequence?: never;
  qualifyingInvalidationSnapshot?: never;
  raceStartSnapshot?: never;
  sectorComparisonSnapshot?: never;
};

export type ScenarioShortcut = BusEventShortcut | TelemetrySequenceShortcut | QuietWindowShortcut;

/**
 * The teardown the UI applies after a FAILED run (issues #1167, #1113): the
 * same steps, with only the holds that still matter. A listening hold is time
 * for a line to play, and after a failure nothing is playing, so it goes. A
 * step that turns `IsReplayPlaying` off keeps its hold: it waits out the
 * translator's replay-exit grace (`REPLAY_EXIT_GRACE_MS`), inside which every
 * edge is absorbed, so without it a button pressed within the second after
 * the failure alert loses its first live edge.
 */
export function failedRunTeardown(steps: readonly TelemetryStep[]): TelemetryStep[] {
  return steps.map(({ holdMs, ...step }) =>
    holdMs !== undefined && step.patch.IsReplayPlaying === false ? { ...step, holdMs } : step,
  );
}

/**
 * A shortcut as `/api/state` serves it to the UI: a bus-event shortcut with a
 * teardown also carries {@link failedRunTeardown}'s copy, which the UI applies
 * in place of `teardownSequence` after a failed run, so the decision of which
 * holds survive is made here rather than in the untested page script.
 */
export type ServedShortcut = ScenarioShortcut & { failedRunTeardownSequence?: readonly TelemetryStep[] };

/** `shortcut` as `/api/state` serves it (see {@link ServedShortcut}). */
export function servedShortcut(shortcut: ScenarioShortcut): ServedShortcut {
  if (shortcut.teardownSequence === undefined) return shortcut;

  return { ...shortcut, failedRunTeardownSequence: failedRunTeardown(shortcut.teardownSequence) };
}

/** An `incidentAhead.raised` payload: one car, just stopped, unless `overrides` says otherwise. */
function incidentAhead(overrides: Partial<IncidentAhead>): IncidentAhead {
  return {
    carIdx: 63,
    carCount: 1,
    distanceMeters: 640,
    cornersAhead: 1,
    corner: null,
    trigger: "crash",
    ...overrides,
  };
}

/**
 * The player before the corners the incident buttons name, which start at 0.15
 * to 0.3 of the lap: a corner already reached is not named, and the hot-lap
 * preset has the player past them all. A tick, since the line reads the
 * translator's latest one.
 */
const BEFORE_THE_INCIDENT_CORNERS: TelemetryStep = { patch: { LapDistPct: 0.05 }, tick: true };

const ALL_FOUR_TIRES = ["LF", "RF", "LR", "RR"] as const;

function tireSet(name: string, label: string, tires: readonly string[]): BusEventShortcut {
  return {
    id: `tire-${name}`,
    category: "Tire Service",
    label,
    event: "tireService.changed",
    data: {
      added: [...tires],
      removed: ALL_FOUR_TIRES.filter((t) => !tires.includes(t)),
      current: [...tires],
    },
  };
}

function flag(label: string, event: SimEventName, data: Record<string, unknown> = {}): BusEventShortcut {
  return { id: `flag-${label.toLowerCase().replace(/\s+/g, "-")}`, category: "Flags", label, event, data };
}

/**
 * A Session Info key press (issue #466), published straight to the bus —
 * the action's own conversion is bypassed, so any figure and unit can be
 * auditioned. Each label is named by a script entry's `test` line.
 */
function readout(id: string, label: string, description: string, data: TelemetryReadoutRequest): BusEventShortcut {
  return { id, category: "Telemetry Readout", label, description, event: "telemetryReadout.requested", data };
}

function startLight(id: string, label: string, event: SimEventName, description?: string): BusEventShortcut {
  return { id: `start-${id}`, category: "Start", label, description, event, data: {} };
}

function startCountdown(seconds: StartCountdownSeconds): BusEventShortcut {
  return {
    id: `start-countdown-${seconds}`,
    category: "Start",
    label: `Countdown ${seconds}`,
    description: `Start countdown number — ${seconds} seconds to go`,
    event: "startLight.countdown.raised",
    data: { seconds },
  };
}

/** The spotter reads a sim with no telemetry as gone and says nothing (#1890), so its buttons need a connected mock. */
function radar(label: string, from: string, to: string): BusEventShortcut {
  return {
    id: `radar-${to.replace(/\s+/g, "-")}`,
    category: "Radar",
    label,
    event: "radar.changed",
    data: { from, to },
    requires: ["sdk-connected"],
  };
}

/**
 * The car on track at racing speed (#1349 slice 2): what the overtake gate
 * reads, which the overtake and gap callouts both check in `where:`. Since the
 * harness runs the plugins' own wiring, that gate reads live telemetry — on
 * track, at least 50 km/h, off pit road, nobody alongside — where it used to
 * be a permissive default, so on the mock's garage telemetry these buttons
 * would be silent for the wrong reason. A step rather than a `telemetryPatch`
 * because the translator sees a patch on a tick, not when it lands, and the
 * step's `tick` makes that tick happen before the publish whatever the tick
 * rate or pause state. Pit road and the radar are left alone, so a tester who
 * parked the car there hears the real suppression.
 *
 * @internal Exported for testing
 */
export const AT_RACING_SPEED: TelemetryStep = {
  patch: { IsOnTrack: true, PlayerTrackSurface: TrkLoc.OnTrack, Speed: 40 },
  tick: true,
};

/**
 * Which car a Gaps button names, by session preset (issues #1172, #2230). The
 * driver and the number are read from the session info when the line is spoken,
 * for the `carIdx` the button publishes: 3 ahead, 5 behind. `race.json` gives
 * the first a name the voices record and the second one they don't.
 * `race-car-numbers.json` renumbers those two cars, for the spellings
 * `race.json` lacks, and names neither.
 */
const GAP_AHEAD_NOTE =
  "Names Chris with the race session preset (car nineteen when Call Other Drivers By is Car number) and car oh nine with race-car-numbers; with practice, whose driver list is empty, the numberless line plays.";
const GAP_BEHIND_NOTE =
  "Names car eight with the race session preset, because no voice records Elena, and car one oh five with race-car-numbers; with practice, whose driver list is empty, the numberless line plays.";

/**
 * An overtake or gap shortcut, put on track at racing speed before it
 * publishes (see {@link AT_RACING_SPEED}). The step goes ahead of any sequence
 * the shortcut already carries, and the shortcut refuses to start while the
 * mock SDK is disconnected, since a disconnected translator sees no telemetry
 * and the gate stays shut.
 *
 * @internal Exported for testing
 */
export function atRacingSpeed(shortcut: BusEventShortcut): BusEventShortcut {
  const note = "Puts the car on track at racing speed first, which the overtake gate reads.";

  return {
    ...shortcut,
    description: shortcut.description === undefined ? note : `${shortcut.description} ${note}`,
    requires: [...(shortcut.requires ?? []), "sdk-connected"],
    telemetrySequence: [AT_RACING_SPEED, ...(shortcut.telemetrySequence ?? [])],
  };
}

/** How long the red flag's line takes from its publish: the radio's opening tick, then the default voice's one take. */
const RED_FLAG_LINE_MS = 220 + 6400;

/** A car alongside for long enough to hear the call, then gone. */
const CAR_LEFT_THEN_CLEAR: readonly TelemetryStep[] = [
  { patch: { CarLeftRight: CarLeftRight.CarLeft }, holdMs: 2500, tick: true },
  { patch: { CarLeftRight: CarLeftRight.Clear }, tick: true },
];

/**
 * A long line with a car coming alongside `leftMs` before its end (issue
 * #1998): what a more important call does to it. The car is a teardown, since
 * that is what runs after the publish.
 */
function carDuringLine(id: string, label: string, leftMs: number, expectation: string): BusEventShortcut {
  return {
    id,
    category: "Radar",
    label,
    description: `The red flag's line, with a car on the left ${leftMs / 1000} s before its end (default voice). ${expectation} The Race Engineer settings "Let a Line Finish" and "Spotter calls always cut in" change it. Needs the mock SDK CONNECTED, and no Lone Qualify preset, where the spotter is silent.`,
    requires: ["sdk-connected"],
    telemetrySequence: [
      {
        patch: {
          ...AT_RACING_SPEED.patch,
          IsReplayPlaying: true,
          OnPitRoad: false,
          CarLeftRight: CarLeftRight.Clear,
        },
        tick: true,
      },
      { patch: { IsReplayPlaying: false }, holdMs: REPLAY_EXIT_SETTLE_MS, tick: true },
      SEEDED_TICK,
    ],
    event: "flag.red.raised",
    data: {},
    teardownSequence: [
      { patch: {}, holdMs: RED_FLAG_LINE_MS - leftMs },
      ...CAR_LEFT_THEN_CLEAR,
      ...CLOSE_REPLAY_TEARDOWN,
    ],
  };
}

/** A closing-car (#2064) or briefing (#1117) shortcut: heard in a race only, on track at racing speed. */
function raceOnlyAtRacingSpeed(shortcut: BusEventShortcut): BusEventShortcut {
  return atRacingSpeed({
    ...shortcut,
    description: `${shortcut.description} Apply the "race", "race-oval" or "race-multi-class" session preset first, with the mock SDK CONNECTED.`,
    requires: ["race-session"],
  });
}

/** The eight penalty flag calls about a driver whose name the voices record (issue #2231): Chris, car 19. */
function namedOpponentFlags(): BusEventShortcut[] {
  const flags = [
    ["black", OpponentPenaltyFlag.Black, "black flag"],
    ["furled", OpponentPenaltyFlag.Furled, "slowdown"],
    ["meatball", OpponentPenaltyFlag.Repair, "meatball"],
    ["disqualify", OpponentPenaltyFlag.Disqualify, "DQ"],
  ] as const;

  return (["ahead", "behind"] as const).flatMap((relation) =>
    flags.map(([id, flag, label]) => ({
      id: `opponent-flag-${relation}-${id}-named`,
      category: "Opponent Flags",
      label: `Chris ${relation}: ${label}`,
      description: `The same call as "Car 42 ${relation}: ${label}", about Chris in car 19. Apply the "race" session preset first, which names Chris; without it, and on Car number, it says "Car nineteen ${relation} …".`,
      event: "opponentFlag.flagged" as const,
      data: { relation, carIdx: 3, flag, trigger: "raised", position: 5, carNumber: "19", gapSeconds: 1.8 },
    })),
  );
}

/** A place gained with this car next ahead (issue #2239), on track at racing speed. */
function gainedWithCarAhead(
  carAhead: CarAheadReading,
  shortcut: Pick<BusEventShortcut, "id" | "label" | "description">,
): BusEventShortcut {
  return atRacingSpeed({
    ...shortcut,
    description: `${shortcut.description} Apply the "race" session preset first, with the mock SDK CONNECTED.`,
    category: "Overtakes",
    carAhead,
    event: "overtake.completed",
    data: { carIdx: 0, sustained: 3000, position: 6, previousPosition: 7, gapBehindMeters: 15, isLeader: false },
  });
}

/** A `classNeighbor.offered` for a car that has just become the one ahead. */
function neighborAhead(carIdx: number, driverFirstName: string): Record<string, unknown> {
  return {
    side: "ahead",
    carIdx,
    reason: "new",
    lapsCompleted: 5,
    driver: { licenseClass: "b", safetyRatingHundredths: 320, irating: 1500 },
    driverFirstName,
    approachId: null,
    gapSeconds: 1.8,
    trend: null,
  };
}

/**
 * The driver in the car on the racing surface (#1722): what every position
 * readout asks, in `where:` and again at speak time, before it says the
 * position — no position call starts on pit road or out of the car. The mock
 * boots out of the car (`IsOnTrack: false`), so on its boot telemetry a
 * position or race-status button would be silent for the wrong reason. A
 * step with `tick: true` for the reason {@link AT_RACING_SPEED} gives: the
 * check reads the translator's latest tick, so the tick must land before the
 * publish whatever the tick rate or pause state. `OnPitRoad` is left alone,
 * so a tester who parked the car on pit road hears the real suppression, and
 * so is `Speed`, which no position readout reads. No BUTTON parks it there
 * for the next one: a shortcut that puts the car on pit road takes it off
 * again in its own teardown (#1952), which `position-pit-road-shortcuts.test.ts`
 * holds over the catalog.
 *
 * A separate step from {@link AT_RACING_SPEED}, not a reuse of it: the overtake
 * gate's tests derive their set from that step, and these buttons do not
 * read that gate.
 *
 * @internal Exported for testing
 */
export const IN_CAR_ON_TRACK: TelemetryStep = {
  patch: { IsOnTrack: true, PlayerTrackSurface: TrkLoc.OnTrack },
  tick: true,
};

/**
 * A shortcut whose publish reaches a position readout (the position change or
 * the race status), put in the car on track before it publishes (see
 * {@link IN_CAR_ON_TRACK}). The step goes ahead of any sequence the shortcut
 * already carries. Unlike {@link atRacingSpeed} it declares no `sdk-connected`
 * precondition: a disconnected translator holds no tick, and with no tick the
 * check admits, so the button is heard disconnected too — refusing it there
 * would refuse a button that works.
 *
 * @internal Exported for testing
 */
export function inCarOnTrack(shortcut: BusEventShortcut): BusEventShortcut {
  const note = "Puts the car on track first: no position call is made on pit road or out of the car.";

  return {
    ...shortcut,
    description: shortcut.description === undefined ? note : `${shortcut.description} ${note}`,
    telemetrySequence: [IN_CAR_ON_TRACK, ...(shortcut.telemetrySequence ?? [])],
  };
}

/**
 * The roster of the "race" and "race-oval" session presets, which the pit-stop
 * buttons rank (issue #1756): 18 cars, the pace car at index 0 and the player
 * at index 7 — the indexing {@link CAUTION_RACE_LAP_COMPLETED} shares.
 *
 * @internal Exported for testing
 */
export const RACE_PRESET_FIELD_SIZE = 18;
/** @internal Exported for testing — see {@link RACE_PRESET_FIELD_SIZE}. */
export const RACE_PRESET_PLAYER_CAR_IDX = 7;
const RACE_PRESET_PACE_CAR_IDX = 0;

/**
 * Per-car lap progress that puts the player of the race presets' roster at
 * `playerPosition` in the canonical race order (issue #1756), the patch a
 * pit-stop button seeds before it publishes. The pit-stop line says the LIVE
 * position (`positionReadout.number`, read through `getLivePosition()`), and
 * the canonical order ranks nobody without `CarIdxLapCompleted` +
 * `CarIdxLapDistPct`, which no preset carries — so without this the line
 * resolves no number and is never heard.
 *
 * Every car is on the same lap and ranked by its lap distance: the rest of the
 * field in index order, with the player slotted in at `playerPosition`.
 * Nobody is lapped, and the pace car has no completed lap, which is how the
 * calculator leaves it out — the shape {@link CAUTION_RACE_ORDER_PATCH} uses.
 *
 * @internal Exported for testing
 */
export function pitStopRaceOrder(playerPosition: number): Record<string, number[]> {
  const field = Array.from({ length: RACE_PRESET_FIELD_SIZE }, (_, idx) => idx).filter(
    (idx) => idx !== RACE_PRESET_PACE_CAR_IDX && idx !== RACE_PRESET_PLAYER_CAR_IDX,
  );

  if (!Number.isInteger(playerPosition) || playerPosition < 1 || playerPosition > field.length + 1) {
    throw new Error(`No position ${playerPosition} in a field of ${field.length + 1}`);
  }

  const order = [...field.slice(0, playerPosition - 1), RACE_PRESET_PLAYER_CAR_IDX, ...field.slice(playerPosition - 1)];
  const lapCompleted = new Array<number>(RACE_PRESET_FIELD_SIZE).fill(4);
  const lapDistPct = new Array<number>(RACE_PRESET_FIELD_SIZE).fill(0.95);

  lapCompleted[RACE_PRESET_PACE_CAR_IDX] = -1;
  order.forEach((idx, rank) => {
    lapDistPct[idx] = Math.round((0.9 - rank * 0.02) * 100) / 100;
  });

  return { CarIdxLapCompleted: lapCompleted, CarIdxLapDistPct: lapDistPct };
}

/**
 * Each car's class in the "race-multi-class" session preset (issue #1874), by
 * car index: `CarIdxClass` as the sim writes it, agreeing with the preset's
 * own `DriverInfo.Drivers[].CarClassID`. Nine cars of the faster class, then
 * the player's class of eight (the player at index 7, and 11 to 17), so a
 * place in class and a place overall are different numbers; the pace car
 * reads -1, as in the sim.
 *
 * @internal Exported for testing
 */
export const MULTI_CLASS_CAR_CLASSES: readonly number[] = [
  -1,
  101,
  101,
  101,
  101,
  101,
  101,
  102,
  101,
  101,
  101,
  102,
  102,
  102,
  102,
  102,
  102,
  102,
];

/**
 * Undoes a seeded race order, {@link pitStopRaceOrder}'s (with the car classes
 * a multi-class button adds) or {@link CAUTION_RACE_ORDER_PATCH}'s — `null`
 * deletes a key from the mock's telemetry. Applied inside a replay-mode
 * bracket, never live: see {@link raceOrderTeardown}.
 */
const RACE_ORDER_CLEAR = { CarIdxLapCompleted: null, CarIdxLapDistPct: null, CarIdxClass: null };

/**
 * A seeded-order button's setup step after the in-car one: the race order
 * seeded with the player at `playerPosition`, ticked so the translator's
 * latest tick — what `getLivePosition()` reads — holds it before the publish,
 * whatever the tick rate or pause state. The pit-stop buttons (issue #1756),
 * the pitted-cars buttons (issue #943) and the race-lap position buttons
 * (issue #1952) carry it. The race is set racing with it: before the green the
 * canonical order is the qualifying grid when the session names one, and the
 * seeded order would never be read.
 */
function pitStopRaceOrderStep(playerPosition: number): TelemetryStep {
  return { patch: { SessionState: SessionState.Racing, ...pitStopRaceOrder(playerPosition) }, tick: true };
}

/**
 * A `position.pitVisitSettled` payload of a single-class race (issue #1756):
 * the field behind the player on the race presets followed and compared, unless
 * `behind` says otherwise (issue #2027).
 */
function pitVisit(
  placesLost: number,
  previousPosition: number,
  position: number,
  behind: { carsBehindCounted?: number; carsBehindUncounted?: number } = {},
): Record<string, unknown> {
  return {
    placesLost,
    carsBehindCounted: RACE_PRESET_FIELD_SIZE - 1 - previousPosition,
    carsBehindUncounted: 0,
    previousPosition,
    position,
    isMultiClass: false,
    ...behind,
  };
}

/** How far past a seeded-order line's queue wait its buttons listen: a few of the speak gate's checks. */
const RACE_ORDER_LISTEN_MARGIN_MS = 1000;

/**
 * How long a button keeps its seeded race order after the publish: past the
 * queue wait of the line it auditions, read from that line's contract
 * (`maxQueueWaitMs`, the engine's default when it sets none), plus
 * {@link RACE_ORDER_LISTEN_MARGIN_MS}. The line reads the number when it is
 * EXPANDED — at the publish on an idle Voice bus, but only once it leaves the
 * queue when a tester presses while another line plays — so the order has to
 * stand until the line has played, been dropped or expired, or the button
 * that exists to be heard speaks without its number.
 */
function listenPastQueueWait(contract: { readonly maxQueueWaitMs?: number }): number {
  return (contract.maxQueueWaitMs ?? DEFAULT_MAX_QUEUE_WAIT_MS) + RACE_ORDER_LISTEN_MARGIN_MS;
}

/**
 * How long a pit-stop button keeps its race order after the publish (issue
 * #1756): {@link listenPastQueueWait} for the pit-stop line, whose contract
 * waits 20 s.
 *
 * @internal Exported for testing
 */
export function pitStopListenMs(): number {
  // Only the scheduling is read here, so the live reads are stand-ins.
  return listenPastQueueWait(
    buildPositionPitVisitContract({
      getRaceFinishedFired: () => false,
      getUnderFullCourseCaution: () => false,
      getLatestTelemetry: () => null,
      getPlayerInPitLane: () => null,
      getLivePosition: () => null,
    }),
  );
}

/**
 * How long a pitted-cars button keeps its race order after the publish (issue
 * #943): {@link listenPastQueueWait} for the pitted-cars line, whose contract
 * waits `OVERTAKE_PITTED_CARS_MAX_QUEUE_WAIT_MS`. Read from that contract and
 * not borrowed from {@link pitStopListenMs}, so a change to either line's wait
 * moves its own buttons' hold.
 *
 * @internal Exported for testing
 */
export function pittedCarsListenMs(): number {
  // Only the scheduling is read here; the builder's resolvers default to stand-ins that never refuse.
  return listenPastQueueWait(buildOvertakePittedCarsContract());
}

/**
 * How long a "readout only" overtake button keeps its race order after the
 * publish (issue #1874): {@link listenPastQueueWait} for the gained position
 * readout, the one line it plays.
 *
 * @internal Exported for testing
 */
export function gainedReadoutListenMs(): number {
  // Only the scheduling is read here, so the live read is a stand-in.
  return listenPastQueueWait(buildOvertakeGainedPositionContract(() => null));
}

/**
 * How long a race-status button keeps its race order after the publish (issue
 * #1952): {@link listenPastQueueWait} for the status line, which waits behind
 * its own lap's time.
 *
 * @internal Exported for testing
 */
export function raceStatusListenMs(): number {
  // Only the scheduling is read here, so the live read is a stand-in.
  return listenPastQueueWait(buildRaceStatusContract(() => false));
}

/**
 * How long "Improved in Race" keeps its race order after the publish (issue
 * #1952): {@link listenPastQueueWait} for the position-change line, whose race
 * branch reads the live position too.
 *
 * @internal Exported for testing
 */
export function racePositionListenMs(): number {
  // Only the scheduling is read here, so the live read is a stand-in.
  return listenPastQueueWait(buildPositionContract(() => false));
}

/**
 * How long a start-review button listens before the race order is taken away
 * and replay mode opened (issues #1925, #1759): past the review's own queue
 * wait ({@link START_REVIEW_MAX_QUEUE_WAIT_MS}, 20 s), the same shape as
 * {@link LIVE_VIEW_LISTEN_MS}'s margin over the engine's wait. The review can
 * queue behind the spotter or another line for that long, and the replay that
 * follows empties the Voice queue and the cleared order would leave it
 * nothing to read, so a review still waiting then would be dropped unheard.
 * Past the wait the speak gate has admitted or dropped it; a line it admitted
 * plays on to its end whatever the surface does after (a replay opening
 * leaves the playing line to finish). The margin covers the gate's checks and
 * the frame's open tick before the first word.
 *
 * @internal Exported for testing
 */
export const START_REVIEW_LISTEN_MS = START_REVIEW_MAX_QUEUE_WAIT_MS + 2000;

/**
 * Start-review buttons (issue #1925): the race order for the payload's
 * position ({@link pitStopRaceOrder}), ticked in, and taken out after the
 * publish. The review speaks the player's LIVE position and re-grades the
 * start against it, so a button publishing the event alone would play silence.
 * Refused while the mock SDK is disconnected (`sdk-connected`): a disconnected
 * translator takes no tick, so the seeded order would never reach the line;
 * and without the race presets' roster (`race-preset-roster`), which the
 * order is indexed for.
 *
 * The setup also puts the car back into a green race inside a replay-mode
 * bracket, the {@link backFromThePits} pattern: off pit road, racing, no
 * caution flag. Each is a refusal of the review's gate that a button can leave
 * behind (a tester's own patch or the pit-road preset leaves `OnPitRoad` set;
 * a formation run that fails part-way leaves its flags or session state), and
 * clearing it live would publish `pitLane.exited` and play the pit-exit
 * readback over the review, or announce a green. The race order is seeded in
 * the same bracket: set live over an order an earlier run left behind, the
 * translator would read it as a move from that one, past its teleport
 * threshold, and keep the old place, so the review would say the wrong number. The bracket
 * opens a replay, so a line already playing when the button is pressed is cut.
 */
function startReview(shortcut: BusEventShortcut): BusEventShortcut {
  const position = (shortcut.data as { position: number }).position;

  return inCarOnTrack({
    ...shortcut,
    description: `${shortcut.description ?? ""} Needs the "race" or "race-oval" session preset.`.trim(),
    requires: ["race-preset-roster", "sdk-connected"],
    telemetrySequence: [
      {
        patch: {
          IsReplayPlaying: true,
          OnPitRoad: false,
          PlayerTrackSurface: TrkLoc.OnTrack,
          SessionState: SessionState.Racing,
          SessionFlags: RACING_NO_FLAG,
          ...pitStopRaceOrder(position),
        },
        holdMs: AUTO_FUEL_SEED_MS,
        tick: true,
      },
      { patch: { IsReplayPlaying: false }, holdMs: REPLAY_EXIT_SETTLE_MS, tick: true },
      SEEDED_TICK,
    ],
    teardownSequence: raceOrderTeardown(START_REVIEW_LISTEN_MS),
  });
}

function pitStatus(
  id: string,
  label: string,
  target: PitSvStatus,
  description?: string,
  telemetryPatch?: Record<string, unknown>,
): BusEventShortcut {
  return {
    id: `pit-status-${id}`,
    category: "Pit Status",
    label,
    description,
    event: "pitService.statusChanged",
    // `from` is presented as `None` so each shortcut reads as a fresh
    // transition into the target state. Same-family preempt still works
    // when two shortcuts fire in quick succession because the scenario
    // engine sees identical `family: "pit-status"` metadata regardless
    // of the `from` value.
    data: { from: PitSvStatus.None, to: target },
    ...(telemetryPatch ? { telemetryPatch } : {}),
  };
}

/**
 * The terse "you're STILL parked wrong" nag (issue #951). The translator
 * emits these on a ~2 s cadence while the error stays latched and the car is
 * at rest; firing one here plays a single nag so the wording can be
 * auditioned without driving `PlayerCarPitSvStatus` through `/api/telemetry`.
 * Fire the matching `pitStatus` shortcut first to hear the full sequence.
 */
function pitStatusRepeat(id: string, label: string, target: PitSvStatus): BusEventShortcut {
  return {
    id: `pit-status-repeat-${id}`,
    category: "Pit Status",
    label,
    description: "Repeat nag — the positioning error is still uncorrected",
    event: "pitService.positioningRepeat",
    data: { status: target },
  };
}

/**
 * Sporting Code §3.5.1 pavement values by incident type — the same table the
 * translator's `incidentTypeValue` speaks from (#938). The harness mirrors
 * the translator's vocabulary, so a shortcut's `points` defaults from the
 * TYPE (never from `delta`, which is the raw count movement and can differ
 * on an escalation); pass `options.points` explicitly for dirt values.
 */
const INCIDENT_TYPE_POINTS: Record<string, number> = {
  "off-track": 1,
  "out-of-control": 2,
  "contact-world": 0,
  "collision-world": 2,
  "contact-car": 0,
  "collision-car": 4,
};

/**
 * The two events one counted, typed incident burst publishes, in the
 * translator's order (issue #1122): `incident.scored { delta }` first — the
 * type-blind signal the qualifying lap-invalidation callout and the overtake
 * gate read — then `incident.occurred`, which the incident callouts read.
 * `delta` must be positive: the translator emits `incident.scored` only when
 * the count moved, and it never types a burst the count did not support.
 */
function typedIncident(
  delta: number,
  points: number,
  type: string,
): Pick<BusEventShortcut, "precedingEvents" | "event" | "data"> {
  if (!(delta > 0)) throw new Error(`a counted incident moves the count: delta=${delta}`);

  return {
    precedingEvents: [{ event: "incident.scored", data: { delta } }],
    event: "incident.occurred",
    data: { delta, points, type, replaces: null },
  };
}

/**
 * An incident shortcut with no `incident.scored` ahead of it — a 0x contact
 * report the count never moved for. Since #1122 the translator cannot publish
 * this pair at all (a 0x type is never consistent with a moved count, and a
 * burst that moved nothing flushes nothing; #1210 decides the contact
 * callouts' future), so the shortcut auditions the CLIP, not a production path.
 */
function uncountedIncident(type: string): Pick<BusEventShortcut, "event" | "data"> {
  return { event: "incident.occurred", data: { delta: 0, points: 0, type, replaces: null } };
}

function qualifyingInvalidation(
  id: string,
  label: string,
  snapshot: Omit<QualifyingInvalidationSnapshot, "lapStartedFromPits" | "lapCounted"> & {
    lapStartedFromPits?: boolean;
    lapCounted?: boolean;
  },
  options: { description?: string; incidentType?: string; delta?: number; points?: number; untyped?: boolean } = {},
): BusEventShortcut {
  const incidentType = options.incidentType ?? "off-track";
  const delta = options.delta ?? 1;

  return {
    id: `qualifying-invalidation-${id}`,
    category: "Qualifying Invalidation",
    label,
    description: options.description,
    // Both events, in the translator's order: the qualifying line fires on
    // `incident.scored` and must hold the bus before the incident contracts
    // hear `incident.occurred`, so a flying-lap shortcut plays the
    // lap-invalidated line and an out-lap one plays the generic coaching.
    // An `untyped` burst — the count moved on a report the count refused —
    // is `incident.scored` alone, which is the whole point of the event.
    ...(options.untyped
      ? { event: "incident.scored" as const, data: { delta } }
      : typedIncident(delta, options.points ?? INCIDENT_TYPE_POINTS[incidentType] ?? 0, incidentType)),
    qualifyingInvalidationSnapshot: { lapStartedFromPits: false, lapCounted: true, ...snapshot },
  };
}

/**
 * Race-start shortcut (issue #568). Each carries a fully-formed
 * `raceStartSnapshot` so the UI sets it via `/api/race-start/snapshot` before
 * publishing `session.changed` — letting QA exercise each position clause
 * deterministically. `playerCarPosition` is the **1-indexed** value the
 * scenario speaks (P1 → pole, P2..P64 → composed, > P64 / undefined → clause
 * skipped); the production translator derives it from `QualifyResultsInfo`,
 * but the harness supplies it directly. Other snapshot fields use fixed
 * sample values — they drive the temp/wetness brief, not the position clause.
 */
function raceStart(
  id: string,
  label: string,
  playerCarPosition: number | undefined,
  description: string,
  from = 0,
  conditions: { trackTemp: number | null; airTemp: number | null; wetness: TrackWetness | null } = {
    trackTemp: 28,
    airTemp: 20,
    wetness: TrackWetness.Dry,
  },
): BusEventShortcut {
  return {
    id: `race-start-${id}`,
    category: "Race Start",
    label,
    description,
    event: "session.changed",
    data: { from, to: 1 },
    raceStartSnapshot: {
      driverName: "niklas",
      tempUnit: "celsius",
      ...conditions,
      playerCarPosition,
    },
  };
}

/**
 * The sector comparison callouts (issue #1572). One button composes the
 * comparison a lap timer would have built, posts it, and publishes a counted
 * race `lap.completed` for the player's newest lap, so the family's own
 * selection picks the target the picture is built for. The family keeps
 * memory between presses (the picture last spoken per target and the lap of
 * the last call, with no call within two laps of it), and the harness has no
 * per-press lap, so each button owns its lap (3 apart, ascending in the
 * list) and its cars: each button speaks on its first press, a button pressed
 * again straight after itself is silent (its picture is unchanged and its lap
 * is the one just called), and a `session.changed` (any Race Start button)
 * clears the memory so it speaks again. Going back to an earlier button after
 * a later one can speak it again: its lap is below the last call's, which the
 * spacing does not cover, and its target's memory may hold the later picture.
 */
const SECTOR_CALL_FIRST_LAP = 10;
const SECTOR_CALL_LAP_STEP = 3;
const SECTOR_PLAYER = { carIdx: 5, carNumber: "5" };

/** A neighbour's live gap to the player, inside the family's 3 s battle range. */
const NEIGHBOUR_GAP_S = 1.8;

/** A neighbour's live gap well outside it, where only the pace over a lap is compared (issue #2251). */
const FAR_NEIGHBOUR_GAP_S = 20;

/** The player's lap time in a composed picture, by its sector count (the sector times' sum). */
const PLAYER_LAP_TIME: Readonly<Record<number, number>> = { 3: 95, 4: 115 };

function sectorCall(
  index: number,
  id: string,
  label: string,
  description: string,
  targets: {
    sectorCount?: number;
    leader?: readonly number[];
    ahead?: readonly number[];
    behind?: readonly number[];
    /** The car compared with, when it must be one the race session preset names (issue #2230). */
    car?: { carIdx: number; carNumber: string };
    /** The neighbour's gap in seconds, inside the battle range when left out. */
    gapSeconds?: number;
    /** The player's position in class; third when left out. */
    classPosition?: number;
  },
): BusEventShortcut {
  const lap = SECTOR_CALL_FIRST_LAP + index * SECTOR_CALL_LAP_STEP;
  const car = targets.car ?? { carIdx: 20 + index, carNumber: String(20 + index) };
  const target = (deltas: readonly number[] | undefined, gapSeconds: number | null): ComposedTarget | undefined =>
    deltas === undefined ? undefined : { ...car, gapSeconds, deltas };
  const gapSeconds = targets.gapSeconds ?? NEIGHBOUR_GAP_S;
  const sectorCount = targets.sectorCount ?? 3;
  const lapTime = PLAYER_LAP_TIME[sectorCount];

  return {
    id: `sector-comparison-${id}`,
    category: "Sectors",
    label,
    description: `${description} Apply the race session preset first, with the mock SDK CONNECTED: the sector calls speak in a race only.`,
    event: "lap.completed",
    data: {
      lap,
      lapTime,
      isBest: false,
      isFirstValid: false,
      lapIsValid: true,
      bestLapTime: lapTime - 0.8,
      previousBestLapTime: lapTime - 0.5,
      sessionType: "race",
    },
    sectorComparisonSnapshot: composeSectorComparison({
      lap,
      sectorCount,
      player: SECTOR_PLAYER,
      classPosition: targets.classPosition,
      leader: target(targets.leader, null),
      ahead: target(targets.ahead, -gapSeconds),
      behind: target(targets.behind, gapSeconds),
    }),
  };
}

function trackConditions(
  direction: "worsening" | "drying",
  id: string,
  label: string,
  target: TrackWetness,
): BusEventShortcut {
  // Pick a `from` one step away from `to` in the chosen direction so the
  // scenario predicate (`to > from` for worsening, `to < from` for drying)
  // resolves naturally without having to compute exhaustively.
  const from = direction === "worsening" ? target - 1 : target + 1;

  return {
    id: `track-${direction}-${id}`,
    category: `Track Conditions — ${direction === "worsening" ? "Worsening" : "Drying"}`,
    label,
    description: `${direction === "worsening" ? "Track is getting wetter" : "Track is drying"} — now ${label}`,
    event: "track.wetness.changed",
    data: { from, to: target },
  };
}

/**
 * What `SessionFlags` held on the measured oval while racing with no flag
 * shown: pit service open, start lights hidden. Every step of
 * `CAUTION_RESTART_SHORTCUT` except the restart itself carries it.
 */
const RACING_NO_FLAG = Flags.Servicible | Flags.StartHidden;

/**
 * Step holds for `CAUTION_RESTART_SHORTCUT`. The capture it is modelled on
 * spent minutes in each caution phase; the button compresses them to keep the
 * whole run under half a minute, while leaving each phase long enough for its
 * line and radio frame to finish — every flag callout shares one family, so a
 * newer one would otherwise cut the older one off and the tester would hear
 * neither cleanly.
 */
const CAUTION_WAVING_MS = 4000;
const CAUTION_HOLD_MS = 6000;
const ONE_TO_GO_MS = 2000;
const GREEN_HELD_MS = 4000;

/**
 * How long the last lap's checkpoint step holds — the position line and its
 * radio frame — before the step after it follows.
 */
const CHECKPOINT_MS = 3000;

/**
 * The player's lap distance on the two steps that drive the last lap's
 * checkpoint (`caution.lastLapCheckpoint`: the first upward crossing of
 * `LAST_LAP_CHECKPOINT_PCT` after one to go). The hot-lap preset parks the
 * car at 0.42, PAST the checkpoint, so a sequence that never moved it would
 * leave the position line with no moment to ride: the one-to-go step first
 * takes the car back to early in its lap, the next step carries it through.
 */
const CHECKPOINT_BEFORE_PCT = 0.1;
const CHECKPOINT_AFTER_PCT = 0.4;

/**
 * How long the restart tick's `StartGo` stays up — the measured value: it gave
 * way to `StartHidden` 5.0 s after the restart.
 */
const START_GO_MS = 5000;

/**
 * How long the green is held once `StartGo` has gone. Derived from the
 * translator's own validated-clear window, so the time listened through after
 * the restart (`START_GO_MS` plus this) is provably PAST the moment a cleared
 * line would have landed, whatever that constant becomes — the whole point of
 * the button is what is not heard in this gap.
 */
const RESTART_LISTEN_MS = YELLOW_CLEARED_HOLD_MS + 3000;

/**
 * The double-file caution lineup the three shortcuts below drive
 * `resolvePaceLineup()` with (issue #1127): the pace car anchored at line
 * 0, row 0 — the ONE thing `resolvePaceLineup` needs to answer a restart
 * position at all — and the rest of an 18-car field interleaved two-wide
 * behind it. Indexed against the race session preset's own roster (pace car
 * at index 0, the player at index 7, car number "42"), so a shortcut that
 * applies that preset first gets a lineup where the follow-car lines have a
 * real car number to name rather than resolving to nothing. `race-oval` is
 * that same roster on an oval and is indexed identically — it changes
 * `WeekendInfo` and nothing else, so these arrays serve both.
 *
 * Not measured — the capture this file is otherwise modelled on ran a
 * 21-car field, and its own pace arrays live in
 * `packages/sim-events-iracing/src/diff/__fixtures__/caution-restart-20260917.json`
 * against a roster this harness does not share. The interleave itself
 * follows the documented formula in `diff/pace-lineup.ts` (line 0 row R →
 * position `2R − 1`, line 1 row R → position `2R + 2`), so the player
 * (index 7, line 0, row 4) restarts 7th, one row behind car number 8 (index
 * 5, line 0, row 3).
 */
const CAUTION_RESTART_PACE_LINE = [0, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0];
const CAUTION_RESTART_PACE_ROW = [0, 1, 0, 2, 1, 3, 2, 4, 3, 5, 4, 6, 5, 7, 6, 8, 7, 9];

/**
 * Per-car lap progress for the same 18-car roster, patched in at every caution
 * shortcut's one-to-go step and removed again at its end (issue #1127, the
 * 2026-09-19 correction). The position line on the last caution lap speaks
 * the RACE position (`caution.racePosition`, read through `getLivePosition()`),
 * not the lineup's, and the canonical order that answers it ranks nobody
 * without `CarIdxLapCompleted` + `CarIdxLapDistPct` — the hot-lap preset
 * carries neither, so without these the position line would play silence for
 * the wrong reason. Nobody is lapped here and the running order matches the
 * lineup (index = position, so the player at 7 is P7 in both), which keeps
 * the three shortcuts' "We're currently seven" true. The pace car at index 0
 * has no completed lap, which is how the calculator leaves it out.
 *
 * Patched at ONE TO GO and not at the throw, and deleted in the teardown
 * ({@link CAUTION_TEARDOWN}): before
 * one to go `diff/caution.ts` counts leader crossings, and "Caution → extra
 * lap" rests on the canonical order ranking NOBODY there (see
 * {@link CAUTION_EXTRA_LAP_BASELINE}). After one to go a crossing changes
 * nothing, and the delete restores the preset's premise for the next press of
 * any caution button.
 */
const CAUTION_RACE_LAP_COMPLETED = [-1, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4];
const CAUTION_RACE_LAP_DIST_PCT = [
  0.95,
  0.9,
  0.88,
  0.86,
  0.84,
  0.82,
  0.8,
  0.78,
  0.76,
  0.74,
  0.72,
  0.7,
  0.68,
  0.66,
  0.64,
  0.62,
  0.6,
  0.58,
];

/**
 * What the three caution buttons that carry the position call need: the lineup's
 * own rule first, whose reason speaks of the caution, then the single-class
 * roster their race order is indexed for (issue #1874). In a multi-class race
 * the call says the place in class, which this order does not carry, so the
 * caution would play with the position missing.
 */
const CAUTION_POSITION_REQUIRES: readonly ShortcutPrecondition[] = ["player-car-index", "race-preset-roster"];

/** The one-to-go step's patch beyond its flags: the race order the position line reads. */
const CAUTION_RACE_ORDER_PATCH = {
  CarIdxLapCompleted: CAUTION_RACE_LAP_COMPLETED,
  CarIdxLapDistPct: CAUTION_RACE_LAP_DIST_PCT,
};

/**
 * How long a replay-mode bracket's closing step (`IsReplayPlaying: false`) is
 * held before the run is live, and before a shortcut's own first live step.
 * The translator's guard reads the controller's debounced replay state
 * (#1324), which stays "in a replay" for `REPLAY_EXIT_GRACE_MS` after the
 * last replay tick — so a seek's ~300 ms blip of the flag is not a trip to
 * live — and the mock controller steps the same rule. A step inside that
 * grace is the replay's still: an edge there is absorbed, never announced.
 * The margin on top is a few of the mock's 14 ms ticks for the re-seed.
 */
const REPLAY_EXIT_SETTLE_MS = REPLAY_EXIT_GRACE_MS + 200;

/**
 * The step that makes the translator RE-SEED after a replay-mode bracket,
 * whatever the mock's tick loop is doing (issues #1167, #1168): an empty patch
 * that asks for a tick, placed right after the bracket's close has been held.
 *
 * The margin in {@link REPLAY_EXIT_SETTLE_MS} is enough for a loop ticking
 * every 14 ms. A loop the tester has slowed past that margin may not tick
 * again until AFTER the next step's patch has landed, and then the re-seed
 * tick takes that patch for its baseline: the edge the button exists to drive
 * — the flag thrown, the `ParadeLaps` entry — is seeded instead of announced,
 * and the button plays less than it promises for no reason the tester can
 * see. One tick here pins the baseline to what the bracket arranged.
 */
const SEEDED_TICK: TelemetryStep = { patch: {}, tick: true };

/**
 * The teardown of a run that opens a replay-mode bracket and closes it again
 * in its own steps (issue #1768): replay mode off, held for the exit grace
 * ({@link REPLAY_EXIT_SETTLE_MS}), then {@link SEEDED_TICK}.
 *
 * The UI applies a teardown after a FAILED run too, and a POST failing inside
 * the run's opening bracket otherwise leaves the mock in replay, where the
 * translator publishes nothing, so every translator-driven button pressed
 * after it is silent with nothing on the page saying why. The close keeps its
 * hold in the failed-run copy ({@link failedRunTeardown}), so the next button
 * is not pressed inside the exit grace, and the seeding tick re-seeds the
 * translator on what the run left rather than on the next button's first
 * patch, with the tick loop paused or slowed. After a run that went through
 * replay mode is already off, so the patch changes nothing.
 *
 * It closes replay mode and nothing else: what the run arranged stays, as it
 * would had the run gone through. That it stays SILENT rests on the run's
 * opening step asking for a tick (see {@link TelemetryStep}): the translator
 * has then entered the replay, so the seeding tick takes the arrangement for
 * its baseline instead of the close announcing it. A run whose closing
 * bracket also hands back a car (the autofuel takeover, the empty stop, the
 * two limiter cuts) carries that bracket as its teardown instead.
 */
const CLOSE_REPLAY_TEARDOWN: readonly TelemetryStep[] = [
  { patch: { IsReplayPlaying: false }, holdMs: REPLAY_EXIT_SETTLE_MS, tick: true },
  SEEDED_TICK,
];

/**
 * A seeded-order button's teardown (issue #1756): listen for `listenMs`, the
 * hold its line's queue wait asks for ({@link listenPastQueueWait}), then
 * delete the race order inside a replay-mode bracket, so the next button
 * starts from the presets' premise: no per-car lap progress, which the caution
 * buttons count on, and none remembered.
 *
 * Deleting the order alone is not enough. The translator keeps its last order
 * through ticks that rank nobody, so the next button's order would be read as
 * a move from this one's: past the teleport threshold the player's place
 * freezes, and "gained one" after "lost three" says P7 for P5; under it the
 * overtake diff can publish a pass nobody made. The replay wipe drops both.
 *
 * The bracket is here and not in the setup because entering a replay cuts the
 * line on the air, and a tester may press one of these behind another line to
 * hear it queue. After a failed run the listening hold is dropped
 * ({@link failedRunTeardown}); the bracket and its settle stay.
 */
function raceOrderTeardown(listenMs: number): readonly TelemetryStep[] {
  return [
    // The order must outlive a wait in the queue: a line that waited behind
    // another reads its number only as it leaves the queue, and with the order
    // already gone it resolves no number and drops whole.
    { patch: {}, holdMs: listenMs },
    { patch: { IsReplayPlaying: true, ...RACE_ORDER_CLEAR }, tick: true },
    ...CLOSE_REPLAY_TEARDOWN,
  ];
}

/**
 * The teardown of the three caution buttons that seed a race order (issue
 * #1952): the order deleted inside a replay-mode bracket, for the reason
 * {@link raceOrderTeardown} gives. Deleted live, it stayed the translator's
 * last known order, and the next button to seed one (a pit-stop button, say)
 * was read as a move from it: P7 to P5 at racing speed published an overtake
 * nobody made. No listening hold: each run's own last steps listen past the
 * restart. The flags go down here too, so a run that failed part-way does not
 * leave the harness under a caution.
 */
const CAUTION_TEARDOWN: readonly TelemetryStep[] = [
  { patch: { IsReplayPlaying: true, SessionFlags: RACING_NO_FLAG, ...RACE_ORDER_CLEAR }, tick: true },
  ...CLOSE_REPLAY_TEARDOWN,
];

/**
 * A full-course caution and its restart, driven through the TRANSLATOR
 * (issue #1127) and modelled on one captured at an oval
 * (`local/telemetry-watch-20260917-191825-092.jsonl`: Homestead-Miami, an AI
 * race, the caution thrown with `!yellow`, a double-file restart).
 *
 * The `SessionFlags` values are the captured ones, in order: caution waving,
 * static caution, one lap to green (with the player's lap distance driven
 * through the last lap's 35% checkpoint, so the position line has its
 * moment — see {@link CHECKPOINT_BEFORE_PCT}), green held; then the restart —
 * `Green | Servicible | StartGo`, every caution bit dropping on that same tick;
 * then `StartGo` giving way to `StartHidden`; then no flag shown, which also
 * leaves the harness where the button can be pressed again. Only the hold
 * times are compressed.
 *
 * Alongside the captured flags, the first step also patches
 * `CarIdxPaceLine` / `CarIdxPaceRow` ({@link CAUTION_RESTART_PACE_LINE} /
 * {@link CAUTION_RESTART_PACE_ROW}) and `PaceMode` — nothing the capture
 * measured, but nothing the follow-car lines can speak without: every
 * `caution.*` script variable (`caution.followCarNumber`,
 * `caution.restartPosition`, `caution.isDoubleFile`, …) reads the pace
 * arrays through `getPaceLineup()`, which returns `null` outright without
 * them — a shortcut driving only `SessionFlags` leaves those lines with
 * nothing to say. The patch persists across the later steps (each one only
 * touches `SessionFlags`), so it needs setting once.
 *
 * The lane a double-file field forms up in is named only on an OVAL
 * (`resolvePaceLineup` answers `line` behind `isOvalTrack`), which is why
 * `presets/session/race-oval.json` exists: the same roster and the same pace
 * arrays, with `WeekendInfo.Category: "Oval"`. On `race` the run is identical
 * bar that one clause, so the preset is the difference between hearing "take
 * the inside line, behind..." and hearing the follow line without it.
 *
 * What should be heard, with a session and the hot-lap telemetry preset
 * applied: the caution-waving line, the follow line naming car number 8, the
 * two-to-green line with the car to follow, the one-lap-to-green line, the position
 * line at the checkpoint, the green-held heads-up — then SILENCE through the
 * restart: no green-flag line
 * (the start signal suppresses it, same as a race start), no "Go, go, go!"
 * (the restart's own `caution.restarted` line owns this moment now — the
 * start-light family stands down for the whole episode so a caution restart
 * is never told apart from a race start by ear), and no "Yellow cleared."
 * (hearing one is issue #1127 back). No bus-event shortcut can show any of
 * that: publishing an event by hand speaks whatever line it names regardless
 * of what the translator actually decided.
 */
const CAUTION_RESTART_SHORTCUT: TelemetrySequenceShortcut = {
  id: "flag-caution-restart",
  category: "Flags",
  label: "Caution → restart",
  requires: CAUTION_POSITION_REQUIRES,
  description:
    'Drives the TRANSLATOR through a full-course caution and its restart, replaying the flag states of one captured at an oval, about 30 s end to end, plus a double-file pace lineup (car "42" restarting 7th, behind car number 8) so the follow-car lines have something to say. Apply a session preset and the hot-lap telemetry preset first — the run is refused without a session preset, since the caution lines read the driver list to know which car is yours. The LANE wording is oval-only: on "race-oval" the follow line names the line you form up in ("take the inside line, behind... car eight"), and on "race" — the same 18-car roster, on a road course — that clause is silent while everything else is identical. Expect the caution-waving line, the follow line, the two-to-green line with the car to follow, the one-lap-to-green line, the position line ("We\'re currently seven" — the player\'s lap distance is driven through 35% of the last lap), the green-held line — then SILENCE: no green-flag line (the start signal suppresses it), no "Go, go, go!" (the restart\'s own line owns this moment — issue #1127), and no "Yellow cleared." (hearing one is issue #1127 back). Needs the mock SDK CONNECTED; with it disconnected the translator sees no ticks and the button is silent for the wrong reason.',
  telemetrySequence: [
    {
      patch: {
        SessionFlags: RACING_NO_FLAG | Flags.CautionWaving,
        CarIdxPaceLine: CAUTION_RESTART_PACE_LINE,
        CarIdxPaceRow: CAUTION_RESTART_PACE_ROW,
        PaceMode: PaceMode.DoubleFileRestart,
      },
      holdMs: CAUTION_WAVING_MS,
    },
    { patch: { SessionFlags: RACING_NO_FLAG | Flags.Caution }, holdMs: CAUTION_HOLD_MS },
    {
      patch: {
        SessionFlags: RACING_NO_FLAG | Flags.Caution | Flags.OneLapToGreen,
        LapDistPct: CHECKPOINT_BEFORE_PCT,
        ...CAUTION_RACE_ORDER_PATCH,
      },
      holdMs: ONE_TO_GO_MS,
    },
    { patch: { LapDistPct: CHECKPOINT_AFTER_PCT }, holdMs: CHECKPOINT_MS },
    {
      patch: { SessionFlags: RACING_NO_FLAG | Flags.Caution | Flags.OneLapToGreen | Flags.GreenHeld },
      holdMs: GREEN_HELD_MS,
    },
    { patch: { SessionFlags: Flags.Green | Flags.Servicible | Flags.StartGo }, holdMs: START_GO_MS },
    { patch: { SessionFlags: RACING_NO_FLAG | Flags.Green }, holdMs: RESTART_LISTEN_MS },
    { patch: { SessionFlags: RACING_NO_FLAG } },
  ],
  teardownSequence: CAUTION_TEARDOWN,
};

/**
 * Single-file pace lineup shared by the two shortcuts below — the pace car
 * at row 0, everyone else in arrival order (row = `CarIdx`, so the player at
 * index 7 restarts 7th, one row behind car number 11 at index 6). Simpler
 * than {@link CAUTION_RESTART_PACE_LINE} / {@link CAUTION_RESTART_PACE_ROW}
 * on purpose: single file needs no line-0/line-1 interleave to reason about,
 * and neither shortcut below is auditioning the double-file restart — that's
 * what `CAUTION_RESTART_SHORTCUT` is for.
 */
const CAUTION_SINGLE_FILE_LINE = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
const CAUTION_SINGLE_FILE_ROW = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17];

/**
 * The lineup after car 11 (index 6) and car 7 (index 9) swap rows — a car
 * pitted and the field re-formed. Only the player's line of sight changes:
 * nobody's OWN row moves, but the car directly ahead of the player (index 7,
 * row 7) is now whoever holds row 6, which used to be car 11 and is now car
 * 7.
 */
const CAUTION_LINEUP_CHANGED_ROW = [0, 1, 2, 3, 4, 5, 9, 7, 8, 6, 10, 11, 12, 13, 14, 15, 16, 17];

/**
 * How long "Caution → lineup change" holds after swapping the pace rows,
 * before moving the caution on — long enough for the engine's own
 * {@link CAUTION_LINEUP_CHANGE_DELAY_MS} decision delay plus the changed-car
 * line and its radio frame.
 */
const LINEUP_CHANGE_LISTEN_MS = CAUTION_LINEUP_CHANGE_DELAY_MS + 3500;

/**
 * The car ahead changing mid-caution (issue #1127) — a case the 2026-09-17
 * oval capture never produced as a standalone change (its own field re-form
 * landed on the tick before one-to-go, and the one-to-go call names the
 * re-formed car itself), so this shortcut drives it directly: the pace rows
 * change while the flags stay static, well before one-to-go ever shows.
 *
 * The order of the steps is load-bearing since issue #1286, which judges a
 * change against the car the engineer last NAMED in this caution rather than
 * the previous pace-row reading — and, while the follow callout is switched
 * on, keeps a change silent until something has named a car. So the rows
 * swap only after two calls have named car 11: the follow call, which rides
 * the caution-waving flag and holds `CAUTION_FOLLOW_DELAY_MS` behind the
 * caution announcement, and the two-to-green call on the static caution.
 * `scenario-shortcuts.test.ts` pins that timing. A swap before either had
 * played would be silent by design, and the button would demonstrate
 * nothing.
 *
 * Single file throughout ({@link CAUTION_SINGLE_FILE_LINE} /
 * {@link CAUTION_SINGLE_FILE_ROW}), because the double-file interleave is
 * `CAUTION_RESTART_SHORTCUT`'s job, not this one's. Ends with the same
 * one-to-go → restart tail as that shortcut, so a caution driven off this
 * button doesn't leave the harness stuck under a flag.
 */
const CAUTION_LINEUP_CHANGE_SHORTCUT: TelemetrySequenceShortcut = {
  id: "flag-caution-lineup-change",
  category: "Flags",
  label: "Caution → lineup change",
  requires: CAUTION_POSITION_REQUIRES,
  description:
    'Drives the TRANSLATOR through a full-course caution where the car ahead changes mid-caution — a car pitted and the field re-formed, single file. Apply the race session preset (its 18-car roster supplies the pace car and every car number) and the hot-lap telemetry preset first; the run is refused without a session preset, since the caution lines read the driver list to know which car is yours. Single file throughout, so NO lane is named here on any preset — the oval preset changes nothing about this button. Expect, in order: the caution-waving line, the follow line ("...behind car eleven"), the two-to-green line ("...follow car eleven") — then, about two seconds after the pace rows swap, the lineup-changed line ("Change — you\'re behind car seven"), followed by the one-lap-to-green line, the position line ("We\'re currently seven") and the restart (silent, same as "Caution → restart"). The change is spoken only because car eleven was named first: since issue #1286 a change must differ from the car last named in this caution, and with the follow callout on it stays silent until a call has named one. Needs the mock SDK CONNECTED; with it disconnected the translator sees no ticks and the button is silent for the wrong reason.',
  telemetrySequence: [
    {
      patch: {
        SessionFlags: RACING_NO_FLAG | Flags.CautionWaving,
        CarIdxPaceLine: CAUTION_SINGLE_FILE_LINE,
        CarIdxPaceRow: CAUTION_SINGLE_FILE_ROW,
      },
      holdMs: CAUTION_WAVING_MS,
    },
    { patch: { SessionFlags: RACING_NO_FLAG | Flags.Caution }, holdMs: CAUTION_HOLD_MS },
    { patch: { CarIdxPaceRow: CAUTION_LINEUP_CHANGED_ROW }, holdMs: LINEUP_CHANGE_LISTEN_MS },
    {
      patch: {
        SessionFlags: RACING_NO_FLAG | Flags.Caution | Flags.OneLapToGreen,
        LapDistPct: CHECKPOINT_BEFORE_PCT,
        ...CAUTION_RACE_ORDER_PATCH,
      },
      holdMs: ONE_TO_GO_MS,
    },
    { patch: { LapDistPct: CHECKPOINT_AFTER_PCT }, holdMs: CHECKPOINT_MS },
    { patch: { SessionFlags: Flags.Green | Flags.Servicible | Flags.StartGo }, holdMs: START_GO_MS },
    { patch: { SessionFlags: RACING_NO_FLAG | Flags.Green }, holdMs: RESTART_LISTEN_MS },
    { patch: { SessionFlags: RACING_NO_FLAG } },
  ],
  teardownSequence: CAUTION_TEARDOWN,
};

/**
 * Leader (index 1 — single file, row 1, so the pace-lineup fallback in
 * `diff/caution.ts` reads it as the car whose crossings the caution's laps
 * are counted in) `CarIdxLapCompleted` readings for "Caution → extra lap":
 * picked up at lap 5, then advanced to 7 with no one-to-go flag raised in
 * between. `diff/caution.ts` reads that absence — a second crossing past the
 * pickup with the flag still down — as the caution running past the two laps
 * it defaults to, and reports `caution.extraLap`.
 *
 * The fallback is reached only because the canonical race order ranks
 * NOBODY here: the hot-lap preset carries no `CarIdxLapDistPct`, and every
 * car in these arrays shares the same lap, so the lap-progress ranking has
 * nothing to score. That is a property of the presets, not of the diff — with
 * per-car progress in the telemetry the canonical order would name the
 * leader itself, and this fixture would have to advance whichever car it
 * ranked first. `scenario-shortcuts.test.ts` drives the button through the
 * real translator and pins the extra lap, so the assumption cannot rot
 * silently.
 *
 * The values are FIXED, and the button still works on a second press: the
 * translator's crossing baseline follows the leader's count between caution
 * episodes rather than holding a high-water mark across them (the second
 * review's R8 — the first build's high-water baseline sat above these values
 * on the second press and swallowed the extra lap). The same rule is what
 * keeps an admin `!restart`, which zeroes every lap counter under the same
 * SessionNum, from muting the next caution's extra laps in the sim.
 */
const CAUTION_EXTRA_LAP_BASELINE = [5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5];
const CAUTION_EXTRA_LAP_ADVANCED = [5, 7, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5];

/**
 * A caution extended past its default two laps (issue #1127) — the other
 * case the oval capture never produced (both its cautions took the flag at
 * their first opportunity). Single file throughout, and shares
 * {@link CAUTION_SINGLE_FILE_LINE} / {@link CAUTION_SINGLE_FILE_ROW} with
 * `CAUTION_LINEUP_CHANGE_SHORTCUT` above, plus the leader's lap-completed
 * count so the pickup and the extra crossing have something to count from.
 * Ends with the same one-to-go → restart tail as the other two caution
 * shortcuts.
 */
const CAUTION_EXTRA_LAP_SHORTCUT: TelemetrySequenceShortcut = {
  id: "flag-caution-extra-lap",
  category: "Flags",
  label: "Caution → extra lap",
  requires: CAUTION_POSITION_REQUIRES,
  description:
    'Drives the TRANSLATOR through a full-course caution that runs past its default two laps — the leader crosses the line under caution a second time with the one-to-go flag still down. Apply the race session preset (its 18-car roster supplies the pace car and every car number) and the hot-lap telemetry preset first. Expect the caution-waving line, the follow line, the two-to-green line, then — after the leader\'s extra crossing — the extra-lap line, followed by the one-lap-to-green line, the position line ("We\'re currently seven") and the restart (silent, same as "Caution → restart"). Needs the mock SDK CONNECTED; with it disconnected the translator sees no ticks and the button is silent for the wrong reason.',
  telemetrySequence: [
    {
      patch: {
        SessionFlags: RACING_NO_FLAG | Flags.CautionWaving,
        CarIdxPaceLine: CAUTION_SINGLE_FILE_LINE,
        CarIdxPaceRow: CAUTION_SINGLE_FILE_ROW,
        CarIdxLapCompleted: CAUTION_EXTRA_LAP_BASELINE,
      },
      holdMs: CAUTION_WAVING_MS,
    },
    { patch: { SessionFlags: RACING_NO_FLAG | Flags.Caution }, holdMs: CAUTION_HOLD_MS },
    { patch: { CarIdxLapCompleted: CAUTION_EXTRA_LAP_ADVANCED }, holdMs: CAUTION_WAVING_MS },
    {
      patch: {
        SessionFlags: RACING_NO_FLAG | Flags.Caution | Flags.OneLapToGreen,
        LapDistPct: CHECKPOINT_BEFORE_PCT,
        ...CAUTION_RACE_ORDER_PATCH,
      },
      holdMs: ONE_TO_GO_MS,
    },
    { patch: { LapDistPct: CHECKPOINT_AFTER_PCT }, holdMs: CHECKPOINT_MS },
    { patch: { SessionFlags: Flags.Green | Flags.Servicible | Flags.StartGo }, holdMs: START_GO_MS },
    { patch: { SessionFlags: RACING_NO_FLAG | Flags.Green }, holdMs: RESTART_LISTEN_MS },
    { patch: { SessionFlags: RACING_NO_FLAG } },
  ],
  teardownSequence: CAUTION_TEARDOWN,
};

/** The pit-stop buttons' teardown (issue #1756): {@link raceOrderTeardown} past the pit-stop line's wait. */
const PIT_STOP_TEARDOWN = raceOrderTeardown(pitStopListenMs());

/** The pitted-cars buttons' teardown (issue #943): {@link raceOrderTeardown} past the pitted-cars line's wait. */
const PITTED_CARS_TEARDOWN = raceOrderTeardown(pittedCarsListenMs());

/** What a race-lap position button needs before it runs (issue #1952): see {@link inRaceOrder}. */
const RACE_LAP_READOUT_REQUIRES: readonly ShortcutPrecondition[] = [
  "race-preset-roster",
  "sdk-connected",
  "position-readout-free",
];

/**
 * A race-lap position button (issue #1952): the race status and the
 * position change in a race. Both say the LIVE position, which the harness's
 * own telemetry has none of, so the button seeds a race order with the player
 * at the payload's position ({@link pitStopRaceOrder}), as the pit-stop
 * buttons do, and takes it away again past the line's queue wait
 * (`listenMs`). Refused without the race presets' roster, which the order is
 * indexed for, while disconnected, since the order reaches the line through a
 * tick, and within the shared position window (`position-readout-free`), where
 * the line would be silent by its own rule.
 */
function inRaceOrder(listenMs: number, shortcut: BusEventShortcut): BusEventShortcut {
  const position = (shortcut.data as { position: number }).position;

  return inCarOnTrack({
    ...shortcut,
    description: `${shortcut.description ?? ""} Needs the "race" or "race-oval" session preset.`.trim(),
    requires: RACE_LAP_READOUT_REQUIRES,
    telemetrySequence: [pitStopRaceOrderStep(position)],
    teardownSequence: raceOrderTeardown(listenMs),
  });
}

/**
 * A place gained on a retirement (issue #1874): no reaction, only the position
 * readout, which says the LIVE position. So the button puts the car on track
 * at racing speed, as every overtake button does, and seeds a race order with
 * the player at the payload's overall position ({@link pitStopRaceOrder}),
 * taken away again past the readout's queue wait. A multi-class payload seeds
 * every car's class too ({@link MULTI_CLASS_CAR_CLASSES}), from which the live
 * class position is counted, and asks for the multi-class preset, since the
 * translator reads whether the race has classes from the driver list. Refused
 * within the shared position window, where its only line would be dropped.
 */
function gainedOnRetirement(shortcut: BusEventShortcut): BusEventShortcut {
  const { position, isMultiClass } = shortcut.data as { position: number; isMultiClass?: boolean };
  const { patch, ...step } = pitStopRaceOrderStep(position);

  return atRacingSpeed({
    ...shortcut,
    requires: [isMultiClass === true ? "multi-class-roster" : "race-preset-roster", "position-readout-free"],
    telemetrySequence: [
      { ...step, patch: isMultiClass === true ? { ...patch, CarIdxClass: [...MULTI_CLASS_CAR_CLASSES] } : patch },
    ],
    teardownSequence: raceOrderTeardown(gainedReadoutListenMs()),
  });
}

/**
 * How long "Limiter off on pit road" leaves the car there (issue #1952): the
 * warning's own delay, then the engine's queue wait, so the line, which asks
 * for pit road again as it speaks, has been admitted or dropped by then. The
 * margin covers a few of the speak gate's checks.
 *
 * @internal Exported for testing
 */
export const LIMITER_MISSING_LISTEN_MS = LIMITER_MISSING_DELAY_MS + DEFAULT_MAX_QUEUE_WAIT_MS + 1000;

/**
 * "Limiter off on pit road"'s teardown (issue #1952): the car off pit road
 * once its line has been heard, so the next button does not find it parked
 * there and stay silent. Every position readout and the overtake gate refuse
 * on pit road, and they leave `OnPitRoad` alone so that a tester who parks the
 * car by hand hears that refusal, so the button that put it there takes it
 * away. Inside a replay-mode bracket: live, it would be a pit exit, and its
 * readback would play over the next button's line. The rest of the car stays
 * as the button's own patch pinned it.
 */
const LIMITER_MISSING_TEARDOWN = offPitRoadAfter(LIMITER_MISSING_LISTEN_MS);

/** The same for "Limiter dropped" (issue #2157), whose line plays at once but may wait behind a flag. */
const LIMITER_DROPPED_TEARDOWN = offPitRoadAfter(DEFAULT_MAX_QUEUE_WAIT_MS + 1000);

function offPitRoadAfter(listenMs: number): readonly TelemetryStep[] {
  return [
    { patch: {}, holdMs: listenMs },
    { patch: { IsReplayPlaying: true, OnPitRoad: false }, tick: true },
    ...CLOSE_REPLAY_TEARDOWN,
  ];
}

/**
 * The car "Limiter off on pit road" and "Limiter dropped" speak about. It must
 * satisfy the warnings' speak gate (#1051, #2157): not engaged and on pit road
 * when the line is spoken. Unengaged is the `EngineWarnings` bit clear (issue
 * #1548), cleared alone so any other warning bit stays as it was; the toggle
 * stays present, as the capability, and agrees.
 *
 * The car's on-track state is pinned too (#1349), at the garage values the
 * harness boots with, because the translator's own limiter and pit-speeding
 * diffs run only for a car on track: an overtake or gap button leaves the car
 * on track at 144 km/h, where this patch's pit-road entry would make the
 * translator announce its own `limiter.missing` and a speeding episode on top
 * of the line the button auditions. Out of the stall too, since the gate
 * refuses there (#1548): the "in-pit-stall" preset would otherwise leave the
 * buttons silent.
 */
const LIMITER_OFF_ON_PIT_ROAD: Readonly<Record<string, unknown>> = {
  EngineWarnings: LIMITER_BIT_OFF,
  dcPitSpeedLimiterToggle: false,
  OnPitRoad: true,
  PlayerCarInPitStall: false,
  IsOnTrack: false,
  PlayerTrackSurface: TrkLoc.OffTrack,
  Speed: 0,
};

/**
 * How long the two "Live View" buttons (issue #1759) listen after leaving the
 * live view: past the engine's default queue wait, so by the time the live
 * view comes back every line the publish fired has played, been dropped or
 * expired. A queued line that the exit failed to drop plays inside it, right
 * after the line ahead of it, which is what the heard test's control hears.
 *
 * @internal Exported for testing
 */
export const LIVE_VIEW_LISTEN_MS = DEFAULT_MAX_QUEUE_WAIT_MS + 2000;

/**
 * The line that is playing when the live view is left (issue #1759): a new
 * best lap, `pit-crew.lap-time-best`, the heavier line a same-tick chatter
 * line waits behind. Published first in the button's batch, so it takes the
 * Voice bus and the button's own event queues behind it.
 */
const LIVE_VIEW_LAP_TIME: PublishedEvent = {
  event: "lap.completed",
  data: {
    lap: 5,
    lapTime: 83.456,
    isBest: true,
    isFirstValid: false,
    bestLapTime: 83.456,
    previousBestLapTime: 85.012,
    sessionType: "race",
  },
};

/**
 * The "Live View" buttons' setup (issue #1759): the live view on screen before
 * the publish, whatever the tester left (#1349, a shortcut sets every field it
 * depends on). With the mock in a replay already, the exit the button makes
 * would be no edge, and the line it exists to drop would play. Replay mode
 * off, held past the exit grace, then a seeding tick; on a live mock it
 * publishes nothing.
 */
const LIVE_VIEW_ON: readonly TelemetryStep[] = CLOSE_REPLAY_TEARDOWN;

/**
 * The "Live View" buttons' teardown, which is also the moment under audition
 * (issue #1759): the live view left right after the publish, while the first
 * line plays and the second waits (`IsReplayPlaying`, as opening a replay or
 * climbing out of the car reads to the translator, which publishes
 * `sim.liveViewChanged` on that tick), held for {@link LIVE_VIEW_LISTEN_MS},
 * then back to the live view as {@link CLOSE_REPLAY_TEARDOWN} closes any
 * bracket. It is a teardown because the exit has to come after the publish,
 * and a teardown is the only place a bus-event shortcut's steps run then.
 */
const LEAVE_LIVE_VIEW_TEARDOWN: readonly TelemetryStep[] = [
  { patch: { IsReplayPlaying: true }, holdMs: LIVE_VIEW_LISTEN_MS, tick: true },
  ...CLOSE_REPLAY_TEARDOWN,
];

/**
 * Step holds for `AUTO_FUEL_TAKEOVER_SHORTCUT` (issue #474). The opening
 * bracket's close is held for the exit grace, so the press that follows is
 * live. The capture spent 9 s between the driver's fuel press and the pit
 * approach; the button compresses that to the time the press confirmation
 * needs to finish, so the autofuel line fires on an idle bus.
 */
const AUTO_FUEL_SETUP_MS = REPLAY_EXIT_SETTLE_MS;
const AUTO_FUEL_PRESS_LISTEN_MS = 5000;

/**
 * How long each replay-mode bracket's OPENING step is held — long enough for
 * a few of the mock controller's 14 ms ticks, which is all the translator
 * needs to wipe its state on the way in. The way out is
 * {@link REPLAY_EXIT_SETTLE_MS}: the re-seed waits for the exit grace.
 */
const AUTO_FUEL_SEED_MS = 200;

/**
 * A player who has completed the first racing lap, which no preset says: in a
 * race before that every pit entry waits for its confirmation (#2066).
 */
const PAST_THE_FIRST_LAP = { LapCompleted: 5 };

/**
 * The car leaving the pits (issue #1113): on the pit lane (`AproachingPits`)
 * and on pit road, which the pit-exit lines' speak-time gate reads. Both lines
 * are dropped once the live telemetry has the player back on the racing
 * surface, so a pit-exit button pressed after one that left the car on track
 * (an overtake or gap button, a translator run's teardown) published its event
 * and played nothing. Put in place inside a replay-mode bracket, so the
 * translator seeds the pit entry rather than announcing it (a limiter warning
 * or an entry readback over the line under audition), then a seeding tick, so
 * the translator's latest telemetry, which the gate reads, is the bracket's.
 *
 * @internal Exported for testing
 */
export const LEAVING_THE_PITS: readonly TelemetryStep[] = [
  {
    patch: {
      IsReplayPlaying: true,
      IsOnTrack: true,
      OnPitRoad: true,
      PlayerCarInPitStall: false,
      PlayerTrackSurface: TrkLoc.AproachingPits,
      // Pulling out of the box, under every preset's pit speed limit: a car
      // left at an on-track button's racing speed would be speeding.
      Speed: 5,
    },
    holdMs: AUTO_FUEL_SEED_MS,
    tick: true,
  },
  { patch: { IsReplayPlaying: false }, holdMs: REPLAY_EXIT_SETTLE_MS, tick: true },
  SEEDED_TICK,
];

/** The pit-exit lines and the merge warning, by the name their contract ids end in (`pit-crew.traffic-<line>`). */
type PitExitLine = "pit-exit-traffic" | "pit-exit-clear" | "pit-exit-merge";

/** How far past its line's queue wait a pit-exit button listens: a few of the speak gate's checks. */
const PIT_EXIT_LISTEN_MARGIN_MS = 1000;

/**
 * How long a pit-exit button listens before handing the car back to the
 * circuit: past its own line's queue wait, read from the line's contract
 * (`maxQueueWaitMs`, 3 s for the traffic warning and the merge warning, and
 * the engine default, 8 s, for the clear line), so the speak gate has admitted or dropped the line by
 * then, and a line it admitted plays on to its end whatever the surface does
 * after. A clear line waiting behind a long critical call would otherwise be
 * dropped by its gate while still inside its queue window.
 *
 * @internal Exported for testing
 */
export function pitExitListenMs(line: PitExitLine): number {
  const id = `pit-crew.traffic-${line}`;
  const contract = TRAFFIC_CONTRACTS.find((c) => c.id === id);

  if (contract === undefined) throw new Error(`No traffic contract ${id} in the catalog`);

  return (contract.maxQueueWaitMs ?? DEFAULT_MAX_QUEUE_WAIT_MS) + PIT_EXIT_LISTEN_MARGIN_MS;
}

/**
 * A pit-exit button's teardown (issue #1113): once its line has been
 * admitted ({@link pitExitListenMs}), the car back on the circuit and off pit
 * road inside a replay-mode bracket, so the pit exit is seeded rather than
 * announced and the next button starts from the presets' premise rather than
 * on pit road, where the overtake gate would refuse it. It ends on
 * {@link SEEDED_TICK}, so the translator re-seeds on the car the bracket
 * handed back now rather than on the next button's first live tick: with the
 * tick loop paused or slowed past the bracket's margin, that tick would take
 * the next button's first patch for its baseline and swallow its edge.
 */
function backFromThePits(line: PitExitLine): readonly TelemetryStep[] {
  return [
    { patch: {}, holdMs: pitExitListenMs(line) },
    {
      patch: { IsReplayPlaying: true, OnPitRoad: false, PlayerTrackSurface: TrkLoc.OnTrack },
      holdMs: AUTO_FUEL_SEED_MS,
      tick: true,
    },
    { patch: { IsReplayPlaying: false }, holdMs: REPLAY_EXIT_SETTLE_MS, tick: true },
    SEEDED_TICK,
  ];
}

/** The limiter engaged, and no other warning light. */
const LIMITER_ON = { EngineWarnings: EngineWarnings.PitSpeedLimiter, dcPitSpeedLimiterToggle: true };

/**
 * The player's car over the pit-road line, the limiter on and under every
 * preset's pit speed limit, so no limiter or speeding warning joins the run
 * under audition. The line confirms the approach as a pit entry (#1728).
 */
const OVER_THE_PIT_ROAD_LINE = {
  OnPitRoad: true,
  Speed: 16,
  ...LIMITER_ON,
};

/**
 * How long the approach is held on its own before the takeover lands. The
 * capture had them one sim tick apart (30 ms); this is a little longer so a
 * couple of the mock controller's 14 ms ticks see the approach alone.
 */
const AUTO_FUEL_APPROACH_MS = 50;

/**
 * How long the takeover is held before the pit-road line. It has to outlast
 * the translator's fuel debounce (`PIT_SERVICE_DEBOUNCE_MS`, 300 ms, not
 * exported) with `dpFuelAutoFillActive` still set, or the flip settles as a
 * driver's press.
 */
const AUTO_FUEL_TAKEOVER_MS = 1000;

/**
 * How long the car is held on pit road before the teardown restores it:
 * listening time for the entry readback and the autofuel line, whichever comes
 * first. Both must be heard whole before the teardown's replay cuts them: about
 * 10 s in the `default` voice, the slower one (clips measured on 2026-12-25).
 */
const AUTO_FUEL_PIT_ROAD_LISTEN_MS = 11_000;

/**
 * "Autofuel takeover, short approach" (issue #1869): the takeover is held for
 * less than the fuel debounce, so the car is on pit road when the switch
 * settles, and the readback starts over.
 */
const AUTO_FUEL_SHORT_APPROACH_MS = 100;

/**
 * The listening time of the two every-service takeovers (issue #1869): up to
 * about 12 s of readback in the `default` voice, then the autofuel line.
 */
const AUTO_FUEL_EVERY_SERVICE_LISTEN_MS = 18_000;

/**
 * What the two every-service takeovers (issue #1869) queue beside the fuel,
 * for the longest readback: three tires (the longest tire lines keep one
 * corner), fast repair and the windshield. The takeover clears the fuel alone.
 */
const AUTO_FUEL_OTHER_SERVICES =
  PitSvFlags.LFTireChange |
  PitSvFlags.RFTireChange |
  PitSvFlags.LRTireChange |
  PitSvFlags.FastRepair |
  PitSvFlags.WindshieldTearoff;

/**
 * The autofuel takeover's teardown (`TelemetrySequenceShortcut.teardownSequence`):
 * the run's closing bracket, which disarms autofuel and clears the fuel
 * request inside replay mode, so putting them back is seeded rather than
 * spoken, and hands back a car on track with nothing queued, then
 * {@link SEEDED_TICK}. A teardown rather than the run's own last steps (issue
 * #1768), so the UI applies it (its failed-run copy, the exit hold kept) after
 * a POST that failed part-way too: the run's first step opens replay mode, so
 * a failure before its second would otherwise leave the mock in replay, where
 * the translator publishes nothing for any button, and one later in the run
 * would leave autofuel armed or the fuel request queued. Each bracket step
 * asks for a tick, so the translator sees the bracket open and close whatever
 * the mock's tick rate.
 */
const AUTO_FUEL_TAKEOVER_TEARDOWN: readonly TelemetryStep[] = [
  {
    patch: {
      IsReplayPlaying: true,
      PlayerTrackSurface: TrkLoc.OnTrack,
      OnPitRoad: false,
      EngineWarnings: 0,
      dcPitSpeedLimiterToggle: false,
      Speed: 60,
      dpFuelAutoFillActive: 0,
      PitSvFlags: 0,
      dpFuelFill: 0,
      dpFuelAddKg: 0,
      PitSvFuel: 0,
      LapCompleted: null,
    },
    holdMs: AUTO_FUEL_SEED_MS,
    tick: true,
  },
  { patch: { IsReplayPlaying: false }, holdMs: REPLAY_EXIT_SETTLE_MS, tick: true },
  SEEDED_TICK,
];

/**
 * The autofuel takeover, driven through the TRANSLATOR (issue #474) and
 * modelled on `local/telemetry-watch-20260919-193233-855.jsonl`, in a car with
 * autofuel that had been armed once earlier in the session:
 *
 *   - 557.97 — the driver queues fuel by hand: `PitSvFlags` gains `FuelFill`
 *     and `dpFuelFill` goes to 1, with `dpFuelAutoFillActive` still 0; then
 *     `dpFuelAddKg` / `PitSvFuel` follow (1, then 6 at 558.63);
 *   - 567.70 — `PlayerTrackSurface` goes to 2, the pit approach;
 *   - 567.73 — in ONE tick: `PitSvFlags` 0, `dpFuelAutoFillActive` 1,
 *     `dpFuelFill` 0, `dpFuelAddKg` 0, `PitSvFuel` 0 — the sim arming autofuel
 *     and wiping the manual request.
 *
 * `dpFuelAutoFillEnabled` was 1 throughout (the sim set it; it says the car
 * HAS autofuel, not that the driver switched it on), so the first step sets it
 * and nothing changes it. The values are the captured ones; the hold before
 * the approach is compressed, and the run then goes on over the pit-road line
 * with the limiter on, which is what confirms the approach as a pit entry
 * (#1728). The entry readback is asked for on the approach step, before the
 * takeover, unless the zone was seen clipped since the connect.
 *
 * That last tick is ONE `pitService.autoFuelSwitched { on: true, refuel: false }`
 * — autofuel switched on, the fuel request left clear — with the fuel flip in
 * the same window folded into it rather than published as a toggle of its own.
 * What a bus-event shortcut cannot show, this can: that the translator reads
 * the press as the driver's (acknowledged confirmation) and the arming as
 * autofuel's (the bare line, and no "We're skipping fuel").
 *
 * The run opens with a replay-mode bracket that sets up the world it needs
 * without announcing any of it (see the first step's comment), so the button
 * plays the same from every preset rather than assuming the tester applied
 * the on-track one, and its teardown ({@link AUTO_FUEL_TAKEOVER_TEARDOWN}) is
 * a second bracket that hands back a car on track with nothing queued. The
 * holds between one run's approach and the next run's add up past the
 * translator's 10 s approach cooldown, so a second press replays it whole.
 */
const AUTO_FUEL_TAKEOVER_SHORTCUT = {
  id: "auto-fuel-takeover",
  category: "Pit Service",
  label: "Autofuel takeover (replay)",
  description:
    'Drives the TRANSLATOR through the autofuel takeover captured on 2026-09-19, about 18 s end to end: you queue fuel by hand on track, then on the pit approach the sim arms autofuel and wipes your request in the same tick, as it did in the capture (a car with autofuel, armed once earlier in the session). Expect your press confirmed ("Got it." / "Roger that." / "Copy that." then "We\'re refueling at the next pit stop."), then on the approach the entry readback, still naming the fuel because it is asked for one step before the takeover, and behind it "Auto fuel is on. We\'re not refueling at the next pit stop." with no acknowledgment. Once "Racing line clips the pit entry (silent)" has been played since the mock connected, the readback is asked for at the pit-road line instead: it then follows the autofuel line, without the fuel. Hearing "We\'re skipping fuel" there instead means the translator took the arming for a press of yours. No telemetry preset needed: the run opens and closes inside a replay-mode bracket, which the translator suppresses events through and re-seeds every diff from, so it sets up the car it needs from any preset — in the garage, on pit road, in the stall — and hands back a car on track with nothing queued. Any session preset works. Needs the mock SDK CONNECTED; with it disconnected the translator sees no ticks and the button is silent for the wrong reason.',
  telemetrySequence: [
    // The button's own bookkeeping, done inside a REPLAY-MODE bracket. Every
    // run has to put the car on track off pit road with autofuel off and
    // nothing queued — or the arming below is no change at all — and each of
    // those resets is an edge some diff would announce: `OnPitRoad` going
    // false from a pit-road preset is `pitLane.exited` (the 4.5 s pit-action
    // cooldown that would swallow the press, plus a delayed "to confirm"
    // recap landing mid-run), and disarming autofuel is itself an autofuel
    // switch. The translator suppresses every event while `IsReplayPlaying`
    // is true and re-seeds each diff from the current snapshot once it has
    // read false for the exit grace (#1324), so the whole setup is seeded
    // rather than spoken — from ANY preset, the stall and pit road included
    // — and the state wipe clears a pit-action cooldown the tester's last
    // button left running. It asks for a tick, so the translator is in the
    // replay before anything else lands, whatever the mock's tick rate
    // (#1768). The teardown closes the run with a second bracket, held for
    // the grace so the car it hands back is live when the button releases.
    {
      patch: {
        IsReplayPlaying: true,
        IsOnTrack: true,
        OnPitRoad: false,
        PlayerCarInPitStall: false,
        PitstopActive: false,
        PlayerTrackSurface: TrkLoc.OnTrack,
        // Off, or a limiter the last button left on makes the run's own press no press.
        EngineWarnings: 0,
        dcPitSpeedLimiterToggle: false,
        PitSvFlags: 0,
        dpFuelAutoFillEnabled: 1,
        dpFuelAutoFillActive: 0,
        dpFuelFill: 0,
        dpFuelAddKg: 0,
        PitSvFuel: 0,
        ...PAST_THE_FIRST_LAP,
      },
      holdMs: AUTO_FUEL_SEED_MS,
      tick: true,
    },
    { patch: { IsReplayPlaying: false }, holdMs: AUTO_FUEL_SETUP_MS },
    { patch: { PitSvFlags: PitSvFlags.FuelFill, dpFuelFill: 1 }, holdMs: 30 },
    { patch: { dpFuelAddKg: 1, PitSvFuel: 1 }, holdMs: 630 },
    { patch: { dpFuelAddKg: 6, PitSvFuel: 6 }, holdMs: AUTO_FUEL_PRESS_LISTEN_MS },
    // The limiter on in time, so the readback comes first: off, its reminder
    // would hold the radio when the switch settles, and the autofuel line would
    // go ahead of the readback (#2157).
    { patch: LIMITER_ON, holdMs: 30 },
    { patch: { PlayerTrackSurface: TrkLoc.AproachingPits }, holdMs: AUTO_FUEL_APPROACH_MS },
    {
      patch: { PitSvFlags: 0, dpFuelAutoFillActive: 1, dpFuelFill: 0, dpFuelAddKg: 0, PitSvFuel: 0 },
      holdMs: AUTO_FUEL_TAKEOVER_MS,
    },
    { patch: OVER_THE_PIT_ROAD_LINE, holdMs: AUTO_FUEL_PIT_ROAD_LISTEN_MS },
  ],
  teardownSequence: AUTO_FUEL_TAKEOVER_TEARDOWN,
} satisfies TelemetrySequenceShortcut;

/**
 * The takeover with every other service queued (issue #1869), so the entry
 * readback outlasts the engine's 8 s default wait in the `default` voice and
 * the autofuel line behind it used to be dropped. `takeoverMs` is how long the
 * car is still on the approach after the takeover: past the fuel debounce the
 * switch settles there and the readback plays on, naming the old fuel; short of
 * it the switch settles on pit road and the readback starts over. The other
 * services, and the damage that makes the readback mention a fast repair, are
 * seeded in the opening bracket and cleared by the teardown's, so neither is
 * announced.
 */
function everyServiceTakeover(
  id: string,
  label: string,
  description: string,
  takeoverMs: number,
): TelemetrySequenceShortcut {
  return {
    ...AUTO_FUEL_TAKEOVER_SHORTCUT,
    id,
    label,
    description,
    requires: ["sdk-connected"],
    telemetrySequence: AUTO_FUEL_TAKEOVER_SHORTCUT.telemetrySequence.map((step: TelemetryStep, i, steps) => {
      const patch = { ...step.patch };

      if (typeof patch.PitSvFlags === "number") patch.PitSvFlags |= AUTO_FUEL_OTHER_SERVICES;

      if (i === 0) {
        patch.EngineWarnings = DAMAGE_REPAIR_MASK;
        patch.FastRepairAvailable = 1;
      }

      if (patch.dpFuelAutoFillActive === 1) return { ...step, patch, holdMs: takeoverMs };

      if (patch.EngineWarnings === LIMITER_ON.EngineWarnings) patch.EngineWarnings |= DAMAGE_REPAIR_MASK;

      if (i === steps.length - 1) return { ...step, patch, holdMs: AUTO_FUEL_EVERY_SERVICE_LISTEN_MS };

      return { ...step, patch };
    }),
  };
}

const AUTO_FUEL_EVERY_SERVICE_SHORTCUT = everyServiceTakeover(
  "auto-fuel-takeover-every-service",
  "Autofuel takeover, every service (replay)",
  'The autofuel takeover with three tires, a fast repair on a damaged car and the windshield queued too, about 25 s end to end. Expect your fuel press confirmed, then the whole readback, which still names the fuel (about 12 s in the default voice), then "Auto fuel is on. We\'re not refueling at the next pit stop." Silence after the readback means the line was dropped while it waited. After "Racing line clips the pit entry (silent)" the autofuel line comes first, then the readback without the fuel; reconnect the mock SDK to undo that. No preset needed; needs the mock SDK CONNECTED.',
  AUTO_FUEL_TAKEOVER_MS,
);

const AUTO_FUEL_SHORT_APPROACH_SHORTCUT = everyServiceTakeover(
  "auto-fuel-takeover-short-approach",
  "Autofuel takeover, short approach (replay)",
  'The every-service autofuel takeover on a pit road that starts right after the approach, about 25 s end to end. Expect your fuel press confirmed, then the opening words of the readback, cut short as it starts over and names every service but the fuel (about 10 s in the default voice), then "Auto fuel is on. We\'re not refueling at the next pit stop." Silence after the readback means the line was dropped while it waited. No preset needed; needs the mock SDK CONNECTED.',
  AUTO_FUEL_SHORT_APPROACH_MS,
);

/**
 * One of the four autofuel event buttons (issues #474, #1869). The line checks
 * the live fuel plan as it comes to play, so the button first puts in place the
 * plan its event states, out of the stall. Inside a replay-mode bracket: set
 * live, the arming is a switch the translator then announces itself, 300 ms
 * after the button's own. The plan is left standing, as "Damage Detected"
 * leaves its damage, since a line still waiting for the radio is judged by it.
 */
function autoFuelSwitch(
  id: string,
  label: string,
  description: string,
  data: { on: boolean; refuel: boolean },
): BusEventShortcut {
  return {
    id,
    category: "Pit Service",
    label,
    description: `${description}. Sets that plan in the telemetry first, which the line checks before it speaks, and leaves it set: with autofuel on, a later fuel change is silent until an Autofuel OFF button or a takeover replay clears it.`,
    requires: ["sdk-connected"],
    telemetrySequence: [
      {
        patch: {
          IsReplayPlaying: true,
          PlayerCarInPitStall: false,
          dpFuelAutoFillActive: data.on ? 1 : 0,
          PitSvFlags: (data.refuel
            ? { setBits: PitSvFlags.FuelFill }
            : { clearBits: PitSvFlags.FuelFill }) satisfies BitsPatch,
        },
        holdMs: AUTO_FUEL_SEED_MS,
        tick: true,
      },
      { patch: { IsReplayPlaying: false }, holdMs: REPLAY_EXIT_SETTLE_MS, tick: true },
      SEEDED_TICK,
    ],
    event: "pitService.autoFuelSwitched",
    data,
    teardownSequence: CLOSE_REPLAY_TEARDOWN,
  };
}

/**
 * The twelve tread readings before the stop: iRacing's `<corner>wear<L|M|R>`
 * fractions read 1 until the car first arrives in its box, which is where the
 * capture below starts. Setting them first also lets a second press refresh
 * them again, as a second real stop would.
 */
const TIRE_WEAR_UNREFRESHED = {
  LFwearL: 1,
  LFwearM: 1,
  LFwearR: 1,
  RFwearL: 1,
  RFwearM: 1,
  RFwearR: 1,
  LRwearL: 1,
  LRwearM: 1,
  LRwearR: 1,
  RRwearL: 1,
  RRwearM: 1,
  RRwearR: 1,
};

/**
 * The readings the captured stop refreshed to on arriving in the box
 * (`local/telemetry-watch-20260919-193233-855.jsonl`, stop 1, sessionTime
 * 447.25), in iRacing's own terms: fractions, the sim's L / M / R. The
 * translator maps them to inside / middle / outside, so the report reads
 * 98 / 99 / 99 / 99 with the left front's inside shoulder the most worn.
 */
const TIRE_WEAR_CAPTURED_STOP = {
  LFwearL: 0.991,
  LFwearM: 0.984,
  LFwearR: 0.983,
  RFwearL: 0.986,
  RFwearM: 0.988,
  RFwearR: 0.996,
  LRwearL: 0.99,
  LRwearM: 0.986,
  LRwearR: 0.986,
  RRwearL: 0.989,
  RRwearM: 0.989,
  RRwearR: 0.997,
};

/**
 * How long the stop listens on the circuit after leaving pit road: past the
 * exit readback's settle window, whose end is also when the translator
 * publishes the report. `scenario-shortcuts.test.ts` drives the translator
 * through this very sequence, so a hold that stops short of it turns red.
 */
const TIRE_WEAR_EXIT_SETTLE_MS = PIT_READBACK_EXIT_DELAY_MS;

/** The hold on the pit-exit step, the capture's 4.4 s on the exit lane compressed. */
const TIRE_WEAR_EXIT_LANE_MS = 1500;

/** The hold on the last step: the rest of the settle window plus a second of margin. */
const TIRE_WEAR_LISTEN_MS = TIRE_WEAR_EXIT_SETTLE_MS - TIRE_WEAR_EXIT_LANE_MS + 1000;

/**
 * A tire-wear report straight to the bus whose tires read `treads` percent,
 * left front, right front, left rear, right rear (issue #2026): the lowest
 * zone is the inside one of each tire, and the most-worn tire the first lowest.
 */
function tireWearShortcut(id: string, label: string, treads: readonly number[], heard: string): ScenarioShortcut {
  const [lf, rf, lr, rr] = treads.map((tread) => ({
    inside: tread,
    middle: tread + 0.5,
    outside: tread + 1,
    tread,
    zone: "inside" as const,
  }));
  const corners = { lf, rf, lr, rr };
  const corner = (["lf", "rf", "lr", "rr"] as const)[treads.indexOf(Math.min(...treads))];

  return {
    id: `tire-wear-${id}`,
    category: "Tire Wear",
    label,
    description: `The tire wear of a stop, published straight to the bus, with treads of ${treads.join(", ")} percent (left front, right front, left rear, right rear), which share a figure when they round to the same one — "Remaining tread at the pit stop. ${heard}"`,
    event: "tireWear.reported",
    data: { corners, heaviest: { corner, zone: "inside" } },
  };
}

/**
 * A pit stop replayed through the TRANSLATOR (issue #1108), modelled on stop 1
 * of the capture above: on the circuit → the approach (`PlayerTrackSurface`
 * AproachingPits) → pit road → the stall surface, on the tick the twelve
 * readings refresh → in the stall, service in progress → service complete →
 * out of the stall → down the lane → off pit road → back on the circuit. The
 * order and the values are the capture's; the holds are compressed, from a
 * minute to about nineteen seconds.
 *
 * Beyond what the capture recorded, it also drives what a clean stop looks
 * like to the rest of the translator — the speed, and the pit limiter on
 * between the cones (the `EngineWarnings.PitSpeedLimiter` bit every limiter
 * reader takes as engaged, issue #1548, with the `dcPitSpeedLimiterToggle`
 * control agreeing) — so the limiter warnings stay out of it; and it skips the capture's `TooFarBack` status on
 * the roll into the box, which would add a positioning nag the stop is not
 * about.
 *
 * It exists because the report's DECISION is the translator's: a stop counts
 * only when the car drove into the box, and the report rides out behind the
 * exit readback. Publishing `tireWear.reported` by hand ("Report after a
 * stop") auditions the words; this button auditions the moment.
 *
 * It ends on the circuit, off pit road and out of the box, limiter off and
 * no service status — where any other shortcut can start — with the readings
 * left at the stop's values, as iRacing leaves them. The last step holds
 * rather than ends, so the page-wide shortcut lock covers the settle window:
 * another button rewriting `OnPitRoad` inside it would cancel the report.
 */
const TIRE_WEAR_STOP_SHORTCUT: TelemetrySequenceShortcut = {
  id: "tire-wear-stop",
  category: "Tire Wear",
  label: "Stop replayed from a capture",
  description:
    'Drives the TRANSLATOR through a pit stop modelled on one captured on 2026-09-19, about 19 s end to end: the approach, pit road with the limiter on, the box, service, and back out. It needs no preset — its first step puts the car on the circuit from wherever it is. Expect the pit-entry readback, the service in-progress and complete lines (and, with the Limiter on beep switched on, as the harness boots it, the limiter-on beep as the car enters pit road with the limiter on), and — about four and a half seconds after leaving pit road — the exit readback, followed by the tire wear report: "Remaining tread at the pit stop. Left front. Ninety-eight percent. The other three. Ninety-nine percent. Wear is heaviest on the left front, inside shoulder." The report always follows the exit readback. Needs the mock SDK CONNECTED; with it disconnected the translator sees no ticks and the button is silent for the wrong reason.',
  telemetrySequence: [
    {
      patch: {
        IsOnTrack: true,
        PlayerTrackSurface: TrkLoc.OnTrack,
        OnPitRoad: false,
        PlayerCarInPitStall: false,
        PitstopActive: false,
        PlayerCarPitSvStatus: PitSvStatus.None,
        EngineWarnings: 0,
        dcPitSpeedLimiterToggle: false,
        Speed: 60,
        ...TIRE_WEAR_UNREFRESHED,
      },
      holdMs: 1000,
    },
    { patch: { PlayerTrackSurface: TrkLoc.AproachingPits, Speed: 30 }, holdMs: 1500 },
    {
      patch: {
        OnPitRoad: true,
        Speed: 16,
        EngineWarnings: EngineWarnings.PitSpeedLimiter,
        dcPitSpeedLimiterToggle: true,
      },
      holdMs: 3000,
    },
    { patch: { PlayerTrackSurface: TrkLoc.InPitStall, Speed: 3, ...TIRE_WEAR_CAPTURED_STOP }, holdMs: 300 },
    {
      patch: {
        PlayerCarInPitStall: true,
        PitstopActive: true,
        Speed: 0,
        PlayerCarPitSvStatus: PitSvStatus.InProgress,
      },
      holdMs: 3000,
    },
    { patch: { PlayerCarPitSvStatus: PitSvStatus.Complete, PitstopActive: false }, holdMs: 1500 },
    { patch: { PlayerCarInPitStall: false, Speed: 8 }, holdMs: 600 },
    { patch: { PlayerTrackSurface: TrkLoc.AproachingPits, Speed: 16 }, holdMs: 2500 },
    {
      patch: {
        OnPitRoad: false,
        PlayerCarPitSvStatus: PitSvStatus.None,
        EngineWarnings: 0,
        dcPitSpeedLimiterToggle: false,
        Speed: 30,
      },
      holdMs: TIRE_WEAR_EXIT_LANE_MS,
    },
    { patch: { PlayerTrackSurface: TrkLoc.OnTrack, Speed: 60 }, holdMs: TIRE_WEAR_LISTEN_MS },
  ],
};

/**
 * The settle after `PIT_STATUS_EMPTY_STOP_SHORTCUT`'s opening bracket (issue
 * #1180): the exit grace, so the run starts live and from a quiet bus. The
 * bracket's opening step holds {@link AUTO_FUEL_SEED_MS}, the same bracket.
 */
const EMPTY_STOP_SETTLE_MS = REPLAY_EXIT_SETTLE_MS;

/**
 * How long `PitstopActive` is up. The captures had it for two to four sim
 * frames (33–67 ms); this is a few of the mock controller's 14 ms ticks —
 * under the translator's `PIT_STATUS_EMPTY_STOP_MAX_MS`, so its fall counts
 * as an empty stop.
 */
const EMPTY_STOP_PULSE_MS = 60;

/** Listening time after the pulse falls: the release line. */
const EMPTY_STOP_LISTEN_MS = 3000;

/**
 * The empty stop's teardown (`TelemetrySequenceShortcut.teardownSequence`):
 * the run's closing bracket, back on the circuit off pit road with the stop
 * over, seeded rather than spoken, then {@link SEEDED_TICK}. A teardown
 * rather than the run's own last steps (issue #1768), so the UI applies it
 * (its failed-run copy, the exit hold kept) after a POST that failed part-way
 * too: the run's first step opens replay mode, so a failure before its second
 * would otherwise leave the mock in replay, where the translator publishes
 * nothing for any button. `PitstopActive` is put down here as well, which a
 * run that went through has done already: one cut off inside its pulse would
 * otherwise hand the next button a stop still under way. Each bracket step
 * asks for a tick, so the translator sees the bracket open and close whatever
 * the mock's tick rate.
 */
const PIT_STATUS_EMPTY_STOP_TEARDOWN: readonly TelemetryStep[] = [
  {
    patch: {
      IsReplayPlaying: true,
      OnPitRoad: false,
      PlayerTrackSurface: TrkLoc.OnTrack,
      Speed: 60,
      PitstopActive: false,
    },
    holdMs: AUTO_FUEL_SEED_MS,
    tick: true,
  },
  { patch: { IsReplayPlaying: false }, holdMs: REPLAY_EXIT_SETTLE_MS, tick: true },
  SEEDED_TICK,
];

/**
 * A pit stop with nothing queued, replayed through the TRANSLATOR (issue
 * #1180), modelled on the clean stop at sessionTime 414.90 → 414.97 of
 * `local/telemetry-watch-20261003-144425-354.jsonl`: the car sits in its box
 * on the pit-stall surface, `PlayerCarPitSvStatus` stays None throughout —
 * iRacing never reports Complete when there is nothing to do, and on this
 * stop not even InProgress — and `PitstopActive` pulses for a few frames.
 * `PlayerCarInPitStall` stays false, as it still was at every captured fall;
 * the translator reads the track surface. The earlier empty stop in
 * `local/telemetry-watch-20260919-193233-855.jsonl` (597.75 → 597.80) showed
 * the same pulse after a one-tick InProgress, which the translator does not
 * rely on.
 *
 * What it exists to show is the translator's decision, which a bus-event
 * shortcut steps over: the short pulse falling in the stall publishes
 * `pitService.stopEmpty`, which the bundled voices speak with the Complete
 * line, and nothing else ("Pit stop in progress." has no status to speak
 * from).
 *
 * Putting the car in its box from wherever the tester left it would announce
 * the approach, pit road and the entry readback first, so the setup and the
 * teardown ({@link PIT_STATUS_EMPTY_STOP_TEARDOWN}) are each done inside a
 * replay-mode bracket — the {@link AUTO_FUEL_TAKEOVER_SHORTCUT} idiom: the
 * translator suppresses every event while `IsReplayPlaying` is true and
 * re-seeds each diff from the current snapshot once it has read false for
 * the exit grace (#1324). It hands back a car on the circuit, off pit road,
 * with no service status, so a second press replays it whole.
 */
const PIT_STATUS_EMPTY_STOP_SHORTCUT: TelemetrySequenceShortcut = {
  id: "pit-status-empty-stop",
  category: "Pit Status",
  label: "Nothing To Do (empty stop)",
  description:
    'Drives the TRANSLATOR through a pit stop with no service queued, modelled on one captured on 2026-10-03, about 4 s end to end: the car in its box, the service status None throughout — iRacing never reports Complete when there is nothing to do — and the pit-stop-active flag up for a few frames. Expect the Complete line ("Done. Go.") and NOTHING before it — no in-progress line ("Pit stop in progress."), since the status never leaves None. No preset needed: the run opens and closes inside a replay-mode bracket, which the translator suppresses events through and re-seeds every diff from, so it puts the car in its box from anywhere and hands back a car on the circuit with no service status. Needs the mock SDK CONNECTED; with it disconnected the translator sees no ticks and the button is silent for the wrong reason.',
  telemetrySequence: [
    {
      patch: {
        IsReplayPlaying: true,
        IsOnTrack: true,
        OnPitRoad: true,
        PlayerCarInPitStall: false,
        PlayerTrackSurface: TrkLoc.InPitStall,
        Speed: 0,
        PlayerCarPitSvStatus: PitSvStatus.None,
        // Nothing queued, as in every captured empty stop — a preset's
        // queued service must not ride into a stop that models having none.
        PitSvFlags: 0,
        PitstopActive: false,
      },
      holdMs: AUTO_FUEL_SEED_MS,
      tick: true,
    },
    { patch: { IsReplayPlaying: false }, holdMs: EMPTY_STOP_SETTLE_MS },
    { patch: { PitstopActive: true }, holdMs: EMPTY_STOP_PULSE_MS },
    { patch: { PitstopActive: false }, holdMs: EMPTY_STOP_LISTEN_MS },
  ],
  teardownSequence: PIT_STATUS_EMPTY_STOP_TEARDOWN,
};

/**
 * Pit-road speed for the two limiter-cut runs (issue #1407): 43 km/h, above
 * the limiter diff's 5 m/s crawl threshold — a slower car drops the limiter
 * without a warning — and under every session preset's pit speed limit
 * (60 km/h at the least), so no speeding warning joins the run.
 */
const LIMITER_CUT_SPEED_MPS = 12;

/**
 * How long after the limiter comes off the mid-line run crosses the pit exit
 * line: past the radio's open click (0.29 s), so the warning's words are
 * playing, and well inside its shortest take — the first-party voices' takes
 * run 2.35–2.51 s (`default`) and 1.25 s (`shawn`), measured 2026-10-25 — so
 * the cut lands mid-word in either, with room for the UI's step timing.
 */
const LIMITER_CUT_MID_LINE_MS = 1000;

/**
 * How long the run listens after the exit: the cut tail (a never-mind take of
 * at most 0.91 s and the close click) with room to spare, and short of the
 * translator's exit readback, which is due {@link PIT_READBACK_EXIT_DELAY_MS}
 * after the exit — the teardown's replay bracket ({@link LIMITER_CUT_TEARDOWN})
 * wipes it before it is published.
 */
const LIMITER_CUT_LISTEN_MS = 3000;

/**
 * The two limiter-cut runs' teardown (`TelemetrySequenceShortcut.teardownSequence`):
 * the runs' closing bracket, up to speed on the circuit with the limiter off,
 * seeded rather than spoken, then {@link SEEDED_TICK}. Entering replay mode
 * also wipes the exit readback the translator has pending, so each press is
 * the warning and the exit and nothing else.
 *
 * A teardown rather than the runs' own last steps (issue #1768), so the UI
 * applies it (its failed-run copy, the exit hold kept) after a POST that
 * failed part-way too: a run's first step opens replay mode, so a failure
 * before its second would otherwise leave the mock in replay, where the
 * translator publishes nothing for any button. Off pit road and the limiter
 * off are put down here as well, which a run that went through has done
 * already: one cut off before the exit would otherwise hand the next button a
 * car still on pit road with the limiter on. Each bracket step asks for a
 * tick, so the translator sees the bracket open and close whatever the mock's
 * tick rate.
 */
const LIMITER_CUT_TEARDOWN: readonly TelemetryStep[] = [
  {
    patch: {
      IsReplayPlaying: true,
      OnPitRoad: false,
      PlayerTrackSurface: TrkLoc.OnTrack,
      EngineWarnings: 0,
      dcPitSpeedLimiterToggle: false,
      Speed: 60,
    },
    holdMs: AUTO_FUEL_SEED_MS,
    tick: true,
  },
  { patch: { IsReplayPlaying: false }, holdMs: REPLAY_EXIT_SETTLE_MS, tick: true },
  SEEDED_TICK,
];

/**
 * The car leaving pit road while the limiter-dropped warning is still waiting
 * or speaking (issue #1407), driven through the TRANSLATOR: the warning's
 * contract ends on `pitLane.exited`, an edge a bus-event button cannot place
 * against the line it ends. `dropHoldMs` is the time from the limiter coming
 * off to the exit: {@link LIMITER_CUT_MID_LINE_MS} for the cut mid-word, or 0
 * for the exit on the very next tick, inside the open click.
 *
 * The setup is done inside a replay-mode bracket (the
 * {@link PIT_STATUS_EMPTY_STOP_SHORTCUT} idiom): on pit road, moving, with the
 * limiter on — the `EngineWarnings` bit the translator's limiter diff and the
 * contracts' gates both read (issue #1548), with the `dcPitSpeedLimiterToggle`
 * control agreeing — seeded rather than announced, so no pit-entry readback or `limiter.missing` holds
 * the Voice bus when the warning fires. Live, the limiter comes off (so
 * `limiter.dropped`) and the car crosses the exit line with it OFF (so
 * `pitLane.exited`, and `limiter-on-track`, which that same event triggers,
 * stays silent at its re-check). Its teardown ({@link LIMITER_CUT_TEARDOWN})
 * is a second bracket that closes the run on the circuit and takes the
 * pending exit readback with it, so each press is the two events and nothing
 * else.
 */
function limiterDroppedExitShortcut(
  id: string,
  label: string,
  description: string,
  dropHoldMs: number,
): TelemetrySequenceShortcut {
  return {
    id,
    category: "Pit Limiter",
    label,
    description,
    // A disconnected translator sees no ticks: refuse the run rather than
    // play nothing for the wrong reason.
    requires: ["sdk-connected"],
    telemetrySequence: [
      {
        patch: {
          IsReplayPlaying: true,
          IsOnTrack: true,
          OnPitRoad: true,
          PlayerTrackSurface: TrkLoc.AproachingPits,
          PlayerCarInPitStall: false,
          PitstopActive: false,
          PlayerCarPitSvStatus: PitSvStatus.None,
          EngineWarnings: EngineWarnings.PitSpeedLimiter,
          dcPitSpeedLimiterToggle: true,
          Speed: LIMITER_CUT_SPEED_MPS,
        },
        holdMs: AUTO_FUEL_SEED_MS,
        tick: true,
      },
      { patch: { IsReplayPlaying: false }, holdMs: REPLAY_EXIT_SETTLE_MS },
      SEEDED_TICK,
      // The limiter comes off between the cones: `limiter.dropped`.
      { patch: { EngineWarnings: 0, dcPitSpeedLimiterToggle: false }, holdMs: dropHoldMs, tick: true },
      // Over the exit line: `pitLane.exited`, which ends the warning.
      { patch: { OnPitRoad: false, PlayerTrackSurface: TrkLoc.OnTrack }, holdMs: LIMITER_CUT_LISTEN_MS, tick: true },
    ],
    teardownSequence: LIMITER_CUT_TEARDOWN,
  };
}

/** {@link LIMITER_CUT_TEARDOWN}, which also puts `patch` down in its bracket. */
function limiterCutTeardownWith(patch: TelemetryStep["patch"]): readonly TelemetryStep[] {
  const [bracket, ...rest] = LIMITER_CUT_TEARDOWN;

  return [{ ...bracket, patch: { ...bracket.patch, ...patch } }, ...rest];
}

/** How long the car is in the approach zone of the #1728 buttons: a clip at racing speed, or a short approach. */
const APPROACH_ZONE_MS = 1000;

/** How long the #1728 buttons listen after the zone: the entry readback, or the silence where it would have been. */
const APPROACH_LISTEN_MS = 8000;

/** The car put on the circuit at speed with its limiter off, seeded inside a replay-mode bracket. */
const ON_CIRCUIT_LIMITER_OFF: readonly TelemetryStep[] = [
  {
    patch: {
      IsReplayPlaying: true,
      IsOnTrack: true,
      OnPitRoad: false,
      PlayerCarInPitStall: false,
      PitstopActive: false,
      PlayerTrackSurface: TrkLoc.OnTrack,
      EngineWarnings: 0,
      dcPitSpeedLimiterToggle: false,
      Speed: 60,
      ...PAST_THE_FIRST_LAP,
    },
    holdMs: AUTO_FUEL_SEED_MS,
    tick: true,
  },
  { patch: { IsReplayPlaying: false }, holdMs: REPLAY_EXIT_SETTLE_MS, tick: true },
  SEEDED_TICK,
];

/**
 * The approach zone, driven through the TRANSLATOR (issue #1728). At some
 * tracks (Oran Park) the racing line clips the zone iRacing marks as the
 * approach to the pits, and once cars were seen doing that the translator
 * calls the player's entry only when it is confirmed. The clip button lets two
 * rivals through first to teach it that, then sends the player through and
 * back onto the track, silent. The entry button goes on over the pit-road
 * line; its readback comes at the zone's edge, or at the line once the clip
 * button has taught the clip: that memory lasts until the mock disconnects.
 * The world is set up and handed back inside replay-mode brackets (the
 * {@link PIT_STATUS_EMPTY_STOP_SHORTCUT} idiom), so a press plays the same from
 * any preset and leaves no exit readback behind.
 */
function playerApproachShortcut(
  id: string,
  label: string,
  description: string,
  afterTheZone: TelemetryStep["patch"],
  rivalsFirst: readonly TelemetryStep[] = [],
): TelemetrySequenceShortcut {
  return {
    id,
    category: "Pit Lane",
    label,
    description,
    requires: ["sdk-connected"],
    telemetrySequence: [
      ...ON_CIRCUIT_LIMITER_OFF,
      ...rivalsFirst,
      { patch: { PlayerTrackSurface: TrkLoc.AproachingPits }, holdMs: APPROACH_ZONE_MS, tick: true },
      { patch: afterTheZone, holdMs: APPROACH_LISTEN_MS, tick: true },
    ],
    // The rivals' surfaces are taken out here too, for a run that failed among their steps (#1768).
    teardownSequence: limiterCutTeardownWith({
      LapCompleted: null,
      ...(rivalsFirst.length === 0 ? {} : RIVALS_TAKEN_OUT),
    }),
  };
}

/** Two rivals on `surface`, every other car on the track. */
function rivalsOn(surface: TrkLoc): TelemetryStep["patch"] {
  const surfaces = new Array<TrkLoc>(RACE_PRESET_FIELD_SIZE).fill(TrkLoc.OnTrack);

  surfaces[1] = surface;
  surfaces[2] = surface;

  return { CarIdxTrackSurface: surfaces, CarIdxOnPitRoad: surfaces.map(() => false) };
}

/** The two rivals' arrays and the session clock, as the presets leave them. */
const RIVALS_TAKEN_OUT: TelemetryStep["patch"] = { CarIdxTrackSurface: null, CarIdxOnPitRoad: null, SessionTime: null };

/** Session time the two rivals come back onto the track at, and how much later the run goes on, in seconds. */
const RIVALS_BACK_ON_TRACK_S = 100;
const RIVALS_STAYED_OUT_S = 10;

/**
 * Two rivals through the approach zone and back onto the track, which teaches
 * the translator that the racing line clips it. It counts a clip only once the
 * car has stayed out of the pits for some seconds, on the session clock, which
 * no preset sets.
 */
const RIVALS_CLIP_THE_ZONE: readonly TelemetryStep[] = [
  { patch: rivalsOn(TrkLoc.OnTrack), holdMs: AUTO_FUEL_SEED_MS, tick: true },
  { patch: rivalsOn(TrkLoc.AproachingPits), holdMs: AUTO_FUEL_SEED_MS, tick: true },
  {
    patch: { ...rivalsOn(TrkLoc.OnTrack), SessionTime: RIVALS_BACK_ON_TRACK_S },
    holdMs: AUTO_FUEL_SEED_MS,
    tick: true,
  },
  {
    patch: { SessionTime: RIVALS_BACK_ON_TRACK_S + RIVALS_STAYED_OUT_S },
    holdMs: AUTO_FUEL_SEED_MS,
    tick: true,
  },
  { patch: RIVALS_TAKEN_OUT, holdMs: AUTO_FUEL_SEED_MS, tick: true },
];

const APPROACH_CLIP_SHORTCUT = playerApproachShortcut(
  "pit-approach-clip",
  "Racing line clips the pit entry (silent)",
  "Drives the TRANSLATOR: two rivals clip the approach zone, then your car runs through it at racing speed and back onto the track, as the racing line does at Oran Park. Expect NOTHING, no pit readback and no limit reminder: hearing either means a clip is taken for a pit entry although others had shown the racing line runs there.",
  { PlayerTrackSurface: TrkLoc.OnTrack },
  RIVALS_CLIP_THE_ZONE,
);

const APPROACH_ENTRY_SHORTCUT = playerApproachShortcut(
  "pit-approach-entry",
  "Drive into the pits",
  "Drives the TRANSLATOR: the same run through the approach zone, then over the pit-road line with the limiter on. Expect the pit readback at once, the limiter reminder first, as the limiter is still off (and a second later the limiter-on beep, with that switched on). After 'Racing line clips the pit entry (silent)' the readback comes a second later, as the car crosses the line and without the reminder, until the mock SDK is disconnected.",
  OVER_THE_PIT_ROAD_LINE,
);

/** Session time the #2034 buttons reach the approach zone at, in seconds. */
const STAY_OUT_AT_S = 200;

/** One step of a #2034 button: where the car is, how fast, and for how long, the session clock running with it. */
type StayOutLeg = { surface: TrkLoc; speed: number; seconds: number; also?: TelemetryStep["patch"] };

/**
 * A pit entry that is called at the zone's edge, and what the driver then does
 * (issue #2034), driven through the TRANSLATOR: it takes the call back only
 * once the car speeds up on the track or stays there, so the run moves the
 * speed and the session clock, which no preset sets. Tires and a tearoff are
 * queued, so the readback is long enough to be cut.
 */
function stayOutShortcut(
  id: string,
  label: string,
  description: string,
  legs: readonly StayOutLeg[],
): TelemetrySequenceShortcut {
  const [bracket, ...settled] = ON_CIRCUIT_LIMITER_OFF;
  let at = STAY_OUT_AT_S;
  const driven = legs.map(({ surface, speed, seconds, also = {} }): TelemetryStep => {
    const patch = { PlayerTrackSurface: surface, Speed: speed, SessionTime: at, ...also };

    at += seconds;

    return { patch, holdMs: seconds * 1000, tick: true };
  });

  return {
    id,
    category: "Pit Lane",
    label,
    description,
    requires: ["sdk-connected"],
    telemetrySequence: [
      { ...bracket, patch: { ...bracket.patch, PitSvFlags: AUTO_FUEL_OTHER_SERVICES } },
      ...settled,
      { patch: { SessionTime: STAY_OUT_AT_S - 1 }, holdMs: AUTO_FUEL_SEED_MS, tick: true },
      ...driven,
    ],
    teardownSequence: limiterCutTeardownWith({ LapCompleted: null, SessionTime: null, PitSvFlags: 0 }),
  };
}

const STAY_OUT_SHORTCUT = stayOutShortcut(
  "pit-entry-abandoned",
  "Drive through the pit entry and stay out",
  "Drives the TRANSLATOR: into the approach zone for four seconds, which calls the pit entry, and back onto the track gaining speed. Expect the limiter reminder and the start of the pit readback, then the readback cut off mid-way and a few words that take it back, such as \"Oh, you didn't pit. My bad.\", and nothing more of the plan after them. After 'Racing line clips the pit entry (silent)' nothing is heard, as the entry is no longer called early, until the mock SDK is disconnected. Needs a session preset and the mock SDK CONNECTED.",
  [
    { surface: TrkLoc.AproachingPits, speed: 50, seconds: 4 },
    { surface: TrkLoc.OnTrack, speed: 50, seconds: 0.5 },
    { surface: TrkLoc.OnTrack, speed: 52, seconds: 0.5 },
    { surface: TrkLoc.OnTrack, speed: 54, seconds: 4 },
  ],
);

const WAVER_SHORTCUT = stayOutShortcut(
  "pit-entry-waver",
  "Waver at the pit entry, then pit",
  "Drives the TRANSLATOR: into the approach zone, back onto the track for a third of a second, into the zone again and over the pit-road line. Expect the limiter reminder and the whole pit readback, and nothing taken back: a car wide of the pit entry for a moment is still on its way in. After 'Racing line clips the pit entry (silent)' the readback comes at the line and without the reminder, until the mock SDK is disconnected. Needs a session preset and the mock SDK CONNECTED.",
  [
    { surface: TrkLoc.AproachingPits, speed: 50, seconds: 0.5 },
    { surface: TrkLoc.OnTrack, speed: 50, seconds: 0.35 },
    { surface: TrkLoc.AproachingPits, speed: 45, seconds: 1 },
    { surface: TrkLoc.AproachingPits, speed: 16, seconds: 10, also: OVER_THE_PIT_ROAD_LINE },
  ],
);

/** The track of the pit entry pace buttons: the race presets' length, and where their approach zone starts and ends. */
const PACE_TRACK_M = 2050;
const PACE_ZONE_PCT = 0.6;
const PACE_ZONE_M = 80;
const PACE_LAP_S = 45;

/** From before the stretch the usual speed is measured on, to where a drive past the pit entry has settled. */
const PACE_FROM_M = -175;
const PACE_TO_M = 520;

const pacePct = (metres: number): number => PACE_ZONE_PCT + metres / PACE_TRACK_M;

/** How the player usually takes the pit entry: out of the last corner and gaining speed, in m/s. */
const paceUsual = (metres: number): number => 45 + (metres - PACE_FROM_M) * 0.02;
/** The usual speed, until the driver brakes just before the zone. */
const paceBraking = (metres: number): number =>
  metres < -20 ? paceUsual(metres) : Math.max(16, paceUsual(-20) - (metres + 20) * 0.35);
/** A slow exit from the corner, and speeding up from there. */
const paceSlowExit = (metres: number): number => 25 + (metres - PACE_FROM_M) * 0.02;

/** A clear road under green: every value that could keep him from judging, set. */
const PACE_CLEAR_ROAD = {
  SessionState: SessionState.Racing,
  SessionFlags: 0,
  CarLeftRight: CarLeftRight.Off,
  CarDistAhead: 500_000,
  PlayerCarMyIncidentCount: 0,
};

/** The two rivals of {@link rivalsOn} at `metres` from the start of the zone, everyone else out of the world. */
function paceRivals(surface: TrkLoc, metres: number, sessionTime: number): TelemetryStep {
  const surfaces = new Array<TrkLoc>(RACE_PRESET_FIELD_SIZE).fill(TrkLoc.NotInWorld);
  const pcts = new Array<number>(RACE_PRESET_FIELD_SIZE).fill(-1);

  for (const carIdx of [1, 2]) {
    surfaces[carIdx] = surface;
    pcts[carIdx] = pacePct(metres);
  }

  return {
    patch: {
      SessionTime: sessionTime,
      CarIdxTrackSurface: surfaces,
      CarIdxOnPitRoad: surfaces.map(() => false),
      CarIdxLapDistPct: pcts,
      CarIdxEstTime: pcts.map((pct) => Math.max(0, pct * PACE_LAP_S)),
      CarIdxLap: pcts.map(() => 5),
      CarIdxClass: pcts.map(() => 0),
    },
    holdMs: 20,
    tick: true,
  };
}

const PACE_RIVALS_GONE: TelemetryStep["patch"] = {
  CarIdxTrackSurface: null,
  CarIdxOnPitRoad: null,
  CarIdxLapDistPct: null,
  CarIdxEstTime: null,
  CarIdxLap: null,
  CarIdxClass: null,
};

/** Two rivals clip the zone, which shows where it starts and that the racing line runs through it. */
const PACE_RIVALS_CLIP: readonly TelemetryStep[] = [
  paceRivals(TrkLoc.OnTrack, -2, 99.9),
  paceRivals(TrkLoc.AproachingPits, 2, 100),
  paceRivals(TrkLoc.OnTrack, PACE_ZONE_M, 102),
  paceRivals(TrkLoc.OnTrack, PACE_ZONE_M + 250, 108),
  {
    patch: PACE_RIVALS_GONE,
    holdMs: 20,
    tick: true,
  },
];

/**
 * The player past the pit entry, `everyS` of session time a step, from `atS`
 * on; `untilM` ends it sooner, and it leaves the zone at `zoneM`. Each step is held for `holdMs`.
 */
function pacePass(
  atS: number,
  speed: (metres: number) => number,
  {
    everyS,
    holdMs,
    untilM = PACE_TO_M,
    zoneM = PACE_ZONE_M,
  }: { everyS: number; holdMs: number; untilM?: number; zoneM?: number },
): TelemetryStep[] {
  const steps: TelemetryStep[] = [];
  let sessionTime = atS;

  for (let metres = PACE_FROM_M; metres < untilM;) {
    const mps = speed(metres);
    const inZone = metres >= 0 && metres < zoneM;

    steps.push({
      patch: {
        SessionTime: sessionTime,
        LapDistPct: pacePct(metres),
        Speed: mps,
        PlayerTrackSurface: inZone ? TrkLoc.AproachingPits : TrkLoc.OnTrack,
      },
      holdMs,
      tick: true,
    });
    sessionTime += everyS;
    metres += mps * everyS;
  }

  return steps;
}

/** What the pit entry pace buttons add to the car, taken out again. */
const PACE_TAKEN_OUT: TelemetryStep["patch"] = {
  ...PACE_RIVALS_GONE,
  SessionTime: null,
  LapDistPct: null,
  LapCompleted: null,
  CarDistAhead: null,
};

/** The opening bracket of the pit entry pace buttons: out on track, past the first lap, nothing in the way. */
const PACE_OPENING: TelemetryStep = {
  patch: {
    IsReplayPlaying: true,
    IsOnTrack: true,
    OnPitRoad: false,
    PlayerCarInPitStall: false,
    PitstopActive: false,
    PlayerTrackSurface: TrkLoc.OnTrack,
    EngineWarnings: 0,
    dcPitSpeedLimiterToggle: false,
    Speed: 60,
    ...PAST_THE_FIRST_LAP,
    ...PACE_CLEAR_ROAD,
  },
  holdMs: AUTO_FUEL_SEED_MS,
  tick: true,
};

/**
 * The player past the pit entry of a track whose racing line runs through the
 * approach zone, driven through the TRANSLATOR (issue #2066). Every run teaches
 * it the track again, quickly: two rivals clip the zone, and the player drives
 * past twice at the usual speed. The pass the button is for then plays in real
 * time. Set up and handed back inside replay-mode brackets, as
 * {@link playerApproachShortcut}'s are.
 */
function pitEntryPaceShortcut(
  id: string,
  label: string,
  description: string,
  testedPass: readonly TelemetryStep[],
): TelemetrySequenceShortcut {
  return {
    id,
    category: "Pit Lane",
    label,
    description: `${description} Apply the "race" session preset first (the drive is laid out on its 2.05 km track), with the mock SDK CONNECTED.`,
    requires: ["sdk-connected", "track-length"],
    telemetrySequence: [
      PACE_OPENING,
      { patch: { IsReplayPlaying: false }, holdMs: REPLAY_EXIT_SETTLE_MS, tick: true },
      SEEDED_TICK,
      ...PACE_RIVALS_CLIP,
      ...pacePass(200, paceUsual, { everyS: 0.5, holdMs: 20 }),
      ...pacePass(300, paceUsual, { everyS: 0.5, holdMs: 20 }),
      ...testedPass,
    ],
    teardownSequence: limiterCutTeardownWith(PACE_TAKEN_OUT),
  };
}

const PACE_REAL_TIME = { everyS: 0.1, holdMs: 100 };

const PACE_ENTRY_SHORTCUT = pitEntryPaceShortcut(
  "pit-entry-pace-entry",
  "Clipped pit entry: brake for the pits",
  "Drives the TRANSLATOR at a track whose racing line runs through the approach zone: two rivals and two quick laps of yours teach it that, then you brake for the pits. About ten seconds in, expect the pit readback, the limiter reminder first, as the car brakes in the zone and before it crosses the pit-road line.",
  [
    ...pacePass(400, paceBraking, { ...PACE_REAL_TIME, untilM: PACE_ZONE_M }),
    { patch: OVER_THE_PIT_ROAD_LINE, holdMs: APPROACH_LISTEN_MS, tick: true },
  ],
);

const PACE_NORMAL_SHORTCUT = pitEntryPaceShortcut(
  "pit-entry-pace-normal",
  "Clipped pit entry: a normal lap (silent)",
  "Drives the TRANSLATOR at a track whose racing line runs through the approach zone, for a third lap at your usual speed. Expect NOTHING.",
  pacePass(400, paceUsual, PACE_REAL_TIME),
);

const PACE_LONG_CLIP_SHORTCUT = pitEntryPaceShortcut(
  "pit-entry-pace-long-clip",
  "Clipped pit entry: 140 m in the zone (silent)",
  "Drives the TRANSLATOR at a track whose racing line runs through the approach zone, for a third lap at your usual speed that stays in the zone for 140 m, as at Oran Park South (issue #2227). Expect NOTHING.",
  pacePass(400, paceUsual, { ...PACE_REAL_TIME, zoneM: 140 }),
);

const PACE_TRAFFIC_SHORTCUT = pitEntryPaceShortcut(
  "pit-entry-pace-traffic",
  "Clipped pit entry: brake behind a car (silent)",
  "Drives the TRANSLATOR at a track whose racing line runs through the approach zone: you brake as hard as for the pits, 20 m behind another car, and stay out. Expect NOTHING.",
  [
    { patch: { CarDistAhead: 20 }, holdMs: 20, tick: true },
    ...pacePass(400, (metres) => Math.max(30, paceBraking(metres)), PACE_REAL_TIME),
  ],
);

const PACE_SLOW_EXIT_SHORTCUT = pitEntryPaceShortcut(
  "pit-entry-pace-slow-exit",
  "Clipped pit entry: a slow corner exit (silent)",
  "Drives the TRANSLATOR at a track whose racing line runs through the approach zone: you leave the last corner far below your usual speed, and speed up. Expect NOTHING.",
  pacePass(400, paceSlowExit, PACE_REAL_TIME),
);

/** The first pass of a visit to a track known from an earlier one (issue #2067): nothing teaches it first. */
const KNOWN_CLIPPED_TRACK_SHORTCUT: TelemetrySequenceShortcut = {
  id: "pit-entry-known-track",
  category: "Pit Lane",
  label: "Clipped pit entry: first lap at a known track (silent)",
  description:
    'Drives the TRANSLATOR at a track known from an earlier visit for a racing line that runs through the approach zone: your first pass at racing speed. Expect NOTHING. Hearing the pit readback means the stored clips were not read. Needs the "race-clipped-pit-entry" session preset and the mock SDK CONNECTED.',
  requires: ["sdk-connected", "clipped-track"],
  telemetrySequence: [
    PACE_OPENING,
    { patch: { IsReplayPlaying: false }, holdMs: REPLAY_EXIT_SETTLE_MS, tick: true },
    SEEDED_TICK,
    ...pacePass(200, paceUsual, PACE_REAL_TIME),
  ],
  teardownSequence: limiterCutTeardownWith(PACE_TAKEN_OUT),
};

/** The player's place in the #1728 opponent buttons: far enough back that the leader is only the leader. */
const APPROACH_RACE_POSITION = 5;

/** The leader {@link pitStopRaceOrder} puts first: the first car after the pace car. */
const APPROACH_LEADER_CAR_IDX = 1;

/** Every car on the racing surface but one, which reads `surface`, with its pit-road flag as given. */
function carOn(carIdx: number, surface: TrkLoc, onPitRoad = false): TelemetryStep["patch"] {
  const surfaces = new Array<TrkLoc>(RACE_PRESET_FIELD_SIZE).fill(TrkLoc.OnTrack);
  const flags = new Array<boolean>(RACE_PRESET_FIELD_SIZE).fill(false);

  surfaces[RACE_PRESET_PACE_CAR_IDX] = TrkLoc.NotInWorld;
  surfaces[carIdx] = surface;
  flags[carIdx] = onPitRoad;

  return { CarIdxTrackSurface: surfaces, CarIdxOnPitRoad: flags };
}

/** {@link carOn} for the leader. */
const leaderOn = (surface: TrkLoc, onPitRoad = false): TelemetryStep["patch"] =>
  carOn(APPROACH_LEADER_CAR_IDX, surface, onPitRoad);

/** Takes the race order of an opponent's run out inside a bracket, so it reads as no place gained or lost. */
const APPROACH_ORDER_TEARDOWN: readonly TelemetryStep[] = [
  {
    patch: {
      IsReplayPlaying: true,
      ...RACE_ORDER_CLEAR,
      LapCompleted: null,
      CarIdxTrackSurface: null,
      CarIdxOnPitRoad: null,
      SessionTime: null,
    },
    holdMs: AUTO_FUEL_SEED_MS,
    tick: true,
  },
  ...CLOSE_REPLAY_TEARDOWN,
];

/**
 * `SessionTime` (s) at the start of {@link leaderApproachShortcut}'s run. Every
 * press starts here again, so the clock goes back from the last press's end and
 * the leader's 30 s cooldown with it (#2108).
 */
const LEADER_RUN_START_S = 1000;

/** How often a run's session clock is moved on while it is listened to. */
const SESSION_CLOCK_STEP_MS = 250;

/**
 * Listening for `ms` with the session clock running, from `fromS` seconds on:
 * the mock holds `SessionTime` still, and the cars that go in together are
 * gathered on it (issue #1995), so a pit call comes only once it moves.
 */
function listenOnSessionClock(fromS: number, ms: number): TelemetryStep[] {
  return Array.from({ length: Math.ceil(ms / SESSION_CLOCK_STEP_MS) }, (_, i) => ({
    patch: { SessionTime: fromS + ((i + 1) * SESSION_CLOCK_STEP_MS) / 1000 },
    holdMs: SESSION_CLOCK_STEP_MS,
    tick: true,
  }));
}

/**
 * The setup of an opponent's run: the player on the circuit in a race, the
 * order seeded and every car on the track, inside a replay-mode bracket.
 */
const OPPONENT_RUN_SETUP: readonly TelemetryStep[] = [
  {
    patch: {
      IsReplayPlaying: true,
      IsOnTrack: true,
      OnPitRoad: false,
      PlayerCarInPitStall: false,
      PlayerTrackSurface: TrkLoc.OnTrack,
      SessionState: SessionState.Racing,
      SessionFlags: 0,
      // A car left alongside by another run would hold these calls back.
      CarLeftRight: CarLeftRight.Clear,
      ...pitStopRaceOrder(APPROACH_RACE_POSITION),
      ...leaderOn(TrkLoc.OnTrack),
      SessionTime: LEADER_RUN_START_S,
    },
    holdMs: AUTO_FUEL_SEED_MS,
    tick: true,
  },
  { patch: { IsReplayPlaying: false }, holdMs: REPLAY_EXIT_SETTLE_MS, tick: true },
  SEEDED_TICK,
];

/**
 * {@link playerApproachShortcut}'s pair for a rival (issue #1728): the race
 * leader through the approach zone, then back onto the track or over the
 * pit-road line. The order is seeded inside the opening bracket and taken out
 * inside the closing one, so neither reads as a place gained or lost.
 */
function leaderApproachShortcut(
  id: string,
  label: string,
  description: string,
  afterTheZone: TelemetryStep["patch"],
): TelemetrySequenceShortcut {
  return {
    id,
    category: "Opponent Pit",
    label,
    description: `${description} Needs the Race or Race (oval) session preset, and the mock SDK CONNECTED.`,
    requires: ["race-preset-roster", "race-session", "sdk-connected"],
    telemetrySequence: [
      ...OPPONENT_RUN_SETUP,
      { patch: leaderOn(TrkLoc.AproachingPits), holdMs: APPROACH_ZONE_MS, tick: true },
      { patch: { ...afterTheZone, SessionTime: LEADER_RUN_START_S + APPROACH_ZONE_MS / 1000 }, tick: true },
      ...listenOnSessionClock(LEADER_RUN_START_S + APPROACH_ZONE_MS / 1000, APPROACH_LISTEN_MS),
    ],
    teardownSequence: APPROACH_ORDER_TEARDOWN,
  };
}

const LEADER_CLIP_SHORTCUT = leaderApproachShortcut(
  "opponent-pit-leader-clip",
  "Leader clips the pit entry (silent)",
  "Drives the TRANSLATOR: the race leader runs through the approach zone and back onto the track, as every car does at Oran Park. Expect NOTHING.",
  leaderOn(TrkLoc.OnTrack),
);

const LEADER_ENTRY_SHORTCUT = leaderApproachShortcut(
  "opponent-pit-leader-entry",
  "Leader drives into the pits",
  'Drives the TRANSLATOR: the race leader runs through the approach zone, then over the pit-road line. Expect silence in the zone for a second and about two seconds more, while he waits for other cars, then "The leader is pitting."',
  leaderOn(TrkLoc.AproachingPits, true),
);

/** The car one place ahead of a player in {@link APPROACH_RACE_POSITION}, as {@link pitStopRaceOrder} orders the field. */
const APPROACH_AHEAD_CAR_IDX = 4;

/** How fast the field drives in {@link carAheadPitsShortcut}: an 80 s lap. */
const ROAD_LAPS_PER_S = 1 / 80;

/** How long (s) the field drives first, so that the gap to the car ahead can be measured: past the longer of the two. */
const ROAD_RUN_S = 7;

/** One reading of the run every this many seconds of session time, sent faster than that. */
const ROAD_STEP_S = 0.25;
const ROAD_STEP_HOLD_MS = 40;

/**
 * The car ahead turns into the pits while the driver follows it (issue #1994):
 * the whole field at racing speed, that car `gapS` in front on the road.
 */
function carAheadPitsShortcut(id: string, label: string, expects: string, gapS: number): TelemetrySequenceShortcut {
  /** The order of {@link pitStopRaceOrder}, moved round the lap to where it is `t` seconds into the run. */
  const fieldAt = (t: number): TelemetryStep["patch"] => {
    const order = pitStopRaceOrder(APPROACH_RACE_POSITION);
    const playerAt = order.CarIdxLapDistPct[RACE_PRESET_PLAYER_CAR_IDX];
    const aheadAt = order.CarIdxLapDistPct[APPROACH_AHEAD_CAR_IDX];

    return {
      // On the first lap, when the cars this near are not introduced (#1199).
      LapCompleted: 0,
      CarIdxLapCompleted: order.CarIdxLapCompleted.map((laps) => Math.min(laps, 0)),
      CarIdxLapDistPct: order.CarIdxLapDistPct.map((at) => {
        const fromAhead = at - aheadAt;
        const offset = at >= aheadAt ? gapS * ROAD_LAPS_PER_S + fromAhead : at - playerAt;

        return 0.5 + offset + t * ROAD_LAPS_PER_S;
      }),
      SessionTime: LEADER_RUN_START_S + t,
    };
  };

  return {
    id,
    category: "Opponent Pit",
    label,
    description: `Drives the TRANSLATOR: you follow the car ahead at racing speed, ${gapS} seconds behind it, and it drives into the pits. ${expects} Needs the Race or Race (oval) session preset, and the mock SDK CONNECTED.`,
    requires: ["race-preset-roster", "race-session", "sdk-connected"],
    telemetrySequence: [
      {
        patch: {
          IsReplayPlaying: true,
          IsOnTrack: true,
          OnPitRoad: false,
          PlayerCarInPitStall: false,
          PlayerTrackSurface: TrkLoc.OnTrack,
          SessionState: SessionState.Racing,
          SessionFlags: 0,
          ...carOn(APPROACH_AHEAD_CAR_IDX, TrkLoc.OnTrack),
          ...fieldAt(0),
        },
        holdMs: AUTO_FUEL_SEED_MS,
        tick: true,
      },
      { patch: { IsReplayPlaying: false }, holdMs: REPLAY_EXIT_SETTLE_MS, tick: true },
      SEEDED_TICK,
      ...Array.from({ length: ROAD_RUN_S / ROAD_STEP_S }, (_, i) => ({
        patch: fieldAt((i + 1) * ROAD_STEP_S),
        holdMs: ROAD_STEP_HOLD_MS,
        tick: true,
      })),
      {
        patch: {
          ...carOn(APPROACH_AHEAD_CAR_IDX, TrkLoc.AproachingPits, true),
          ...fieldAt(ROAD_RUN_S + ROAD_STEP_S),
        },
        tick: true,
      },
      ...listenOnSessionClock(LEADER_RUN_START_S + ROAD_RUN_S + ROAD_STEP_S, APPROACH_LISTEN_MS),
    ],
    teardownSequence: APPROACH_ORDER_TEARDOWN,
  };
}

const AHEAD_PITS_IN_SIGHT_SHORTCUT = carAheadPitsShortcut(
  "opponent-pit-ahead-in-sight",
  "Car ahead pits, 2 s in front (silent)",
  "Expect NOTHING: you can see it go in.",
  2,
);

const AHEAD_PITS_UP_THE_ROAD_SHORTCUT = carAheadPitsShortcut(
  "opponent-pit-ahead-up-the-road",
  "Car ahead pits, 6 s in front",
  'Expect "The car ahead is pitting."',
  6,
);

/** The cars around a player in {@link APPROACH_RACE_POSITION}, behind the one ahead. */
const APPROACH_BEHIND_CAR_IDX = 5;
const APPROACH_TWO_BEHIND_CAR_IDX = 6;

/** How long after the one before it each car of a wave crosses the pit-road line. */
const WAVE_STEP_MS = 500;

/**
 * Cars going into the pits one after another (issue #1995), over the pit-road
 * line half a second apart, then `after` with every one of them still there.
 */
function pitWaveShortcut(
  id: string,
  label: string,
  description: string,
  carIdxs: readonly number[],
  after: (fromS: number) => TelemetryStep[] = (fromS) => listenOnSessionClock(fromS, APPROACH_LISTEN_MS),
): TelemetrySequenceShortcut {
  const inPits = (count: number): TelemetryStep["patch"] => {
    const on = carIdxs.slice(0, count);

    return {
      CarIdxTrackSurface: Array.from({ length: RACE_PRESET_FIELD_SIZE }, (_, idx) =>
        idx === RACE_PRESET_PACE_CAR_IDX
          ? TrkLoc.NotInWorld
          : on.includes(idx)
            ? TrkLoc.AproachingPits
            : TrkLoc.OnTrack,
      ),
      CarIdxOnPitRoad: Array.from({ length: RACE_PRESET_FIELD_SIZE }, (_, idx) => on.includes(idx)),
    };
  };

  return {
    id,
    category: "Opponent Pit",
    label,
    description: `Drives the TRANSLATOR: ${description} Needs the Race or Race (oval) session preset, and the mock SDK CONNECTED.`,
    requires: ["race-preset-roster", "race-session", "sdk-connected"],
    telemetrySequence: [
      ...OPPONENT_RUN_SETUP,
      ...carIdxs.map((_, i) => ({
        patch: { ...inPits(i + 1), SessionTime: LEADER_RUN_START_S + (i * WAVE_STEP_MS) / 1000 },
        holdMs: WAVE_STEP_MS,
        tick: true,
      })),
      ...after(LEADER_RUN_START_S + ((carIdxs.length - 1) * WAVE_STEP_MS) / 1000),
    ],
    teardownSequence: APPROACH_ORDER_TEARDOWN,
  };
}

const PIT_WAVE_OF_TWO_SHORTCUT = pitWaveShortcut(
  "opponent-pit-wave-of-two",
  "Two cars go in together",
  'the car ahead of you and the car behind go into the pits half a second apart. Expect about two seconds of silence after the second, then "The car ahead is pitting." and "The car behind is pitting."',
  [APPROACH_BEHIND_CAR_IDX, APPROACH_AHEAD_CAR_IDX],
);

const PIT_WAVE_OF_FOUR_SHORTCUT = pitWaveShortcut(
  "opponent-pit-wave-of-four",
  "Four cars go in together",
  'the leader and three cars around you go into the pits half a second apart. Expect two lines and no more: "The leader is pitting." and "And it seems there are other cars pitting as well."',
  [APPROACH_TWO_BEHIND_CAR_IDX, APPROACH_BEHIND_CAR_IDX, APPROACH_AHEAD_CAR_IDX, APPROACH_LEADER_CAR_IDX],
);

/** How long after the car went in "Car left" cuts its call: the two seconds the wave waits, and about a second of the line. */
const PIT_CALL_CUT_AFTER_MS = 3000;

/** How long the car that cut it stays alongside. */
const PIT_CALL_CUT_BY_MS = 1000;

const PIT_CALL_CUT_BY_CAR_LEFT_SHORTCUT: TelemetrySequenceShortcut = {
  ...pitWaveShortcut(
    "opponent-pit-cut-by-car-left",
    'Pit call cut by "Car left"',
    'the car two places behind you goes into the pits, and a car comes alongside about a second into its call. Expect "The car in…" cut by "Car left.", then "Clear.", two quiet seconds, and the call once more, whole.',
    [APPROACH_TWO_BEHIND_CAR_IDX],
    (fromS) => [
      { patch: { Speed: 40, CarLeftRight: CarLeftRight.Clear }, tick: true },
      ...listenOnSessionClock(fromS, PIT_CALL_CUT_AFTER_MS - WAVE_STEP_MS),
      { patch: { CarLeftRight: CarLeftRight.CarLeft }, tick: true },
      ...listenOnSessionClock(fromS + PIT_CALL_CUT_AFTER_MS / 1000, PIT_CALL_CUT_BY_MS),
      { patch: { CarLeftRight: CarLeftRight.Clear }, tick: true },
      ...listenOnSessionClock(fromS + (PIT_CALL_CUT_AFTER_MS + PIT_CALL_CUT_BY_MS) / 1000, APPROACH_LISTEN_MS),
    ],
  ),
  // A run that stopped halfway must not leave a car alongside.
  teardownSequence: [
    { patch: { IsReplayPlaying: true, Speed: null, CarLeftRight: CarLeftRight.Clear }, tick: true },
    ...APPROACH_ORDER_TEARDOWN,
  ],
};

/** How far into the other car's pit call the reminder comes: past the open click, inside a sentence of over a second. */
const PIT_CALL_MID_LINE_MS = 1000;

/** The pit call both reminder buttons set it against. */
const CAR_AHEAD_PITS = { event: "opponentPit.entered", data: { relation: "ahead", carIdx: 11, position: 4 } } as const;

/**
 * The limiter reminder cutting another car's pit call (issue #2157). The call
 * is published while the car is on the circuit, and the steps after it drive
 * the TRANSLATOR into the approach zone, since a button's own events all go
 * out at once. They stand in the teardown for that reason alone.
 */
const LIMITER_ENTRY_CUTS_PIT_CALL_SHORTCUT: BusEventShortcut = {
  id: "limiter-entry-cuts-pit-call",
  category: "Pit Limiter",
  label: "Pit entry, limiter off, another car's pit call playing",
  description:
    "\"The car ahead is pitting.\" starts, and a second into it you head into the pits with the limiter off. Expect the call cut mid-sentence by the limiter reminder, then the pit readback, and the call not said again. After 'Racing line clips the pit entry (silent)' the entry waits for the pit-road line, which this run never reaches: reconnect the mock SDK first. Needs the mock SDK CONNECTED.",
  requires: ["sdk-connected"],
  telemetrySequence: ON_CIRCUIT_LIMITER_OFF,
  ...CAR_AHEAD_PITS,
  teardownSequence: [
    { patch: {}, holdMs: PIT_CALL_MID_LINE_MS },
    { patch: { PlayerTrackSurface: TrkLoc.AproachingPits }, holdMs: APPROACH_LISTEN_MS, tick: true },
    ...limiterCutTeardownWith({ LapCompleted: null }),
  ],
};

/**
 * The limiter reminder going ahead of a pit call that waits (issue #2157): the
 * logged stop, with a flag in place of the line that held the radio, as no
 * limiter line cuts one. The readback is asked for last, as the translator
 * asks for it.
 */
const LIMITER_ENTRY_PIT_CALL_WAITING_SHORTCUT: BusEventShortcut = {
  id: "limiter-entry-pit-call-waiting",
  category: "Pit Limiter",
  label: "Pit entry, limiter off, another car's pit call waiting",
  description:
    'You head into the pits with the limiter off while a blue flag is being called and "The car ahead is pitting." waits behind it. Expect the blue flag, then the limiter reminder, then the car ahead, then the pit readback. Needs the mock SDK CONNECTED.',
  requires: ["sdk-connected"],
  precedingEvents: [
    { event: "flag.blue.raised", data: {} },
    CAR_AHEAD_PITS,
    { event: "pitLane.approaching", data: {} },
  ],
  event: "pitService.readbackRequested",
  data: { reason: "entry" },
  // Seeded by a tick, so the reminder's gate sees this limiter and not the last
  // button's, and in a replay-mode bracket: live, a car taken off pit road is a
  // pit exit, whose readback would play into the run.
  telemetrySequence: [
    {
      patch: { ...LIMITER_OFF_ON_PIT_ROAD, OnPitRoad: false, IsReplayPlaying: true },
      holdMs: AUTO_FUEL_SEED_MS,
      tick: true,
    },
    ...CLOSE_REPLAY_TEARDOWN,
  ],
  teardownSequence: CLOSE_REPLAY_TEARDOWN,
};

const LIMITER_DROPPED_EXIT_SHORTCUT = limiterDroppedExitShortcut(
  "limiter-dropped-exit",
  "Limiter dropped, then pit exit (cut mid-line)",
  'Drives the TRANSLATOR down pit road with the limiter on, switches it off at 43 km/h, and crosses the pit exit line one second later, while the "limiter dropped" warning is still being spoken. Expect the warning cut mid-word, then a "never mind" and the closing click — and nothing more: the limiter is off at the exit, so "limiter still on" stays silent. No preset needed: the run opens and closes inside a replay-mode bracket, so it starts from anywhere and hands back a car on the circuit. Needs the mock SDK CONNECTED; with it disconnected the translator sees no ticks and the button is silent for the wrong reason.',
  LIMITER_CUT_MID_LINE_MS,
);

const LIMITER_DROPPED_EXIT_EARLY_SHORTCUT = limiterDroppedExitShortcut(
  "limiter-dropped-exit-early",
  "Limiter dropped, then pit exit (cut before words)",
  'The same run as "Limiter dropped, then pit exit (cut mid-line)", but the car crosses the pit exit line one tick after the limiter comes off, during the open click of the radio. Expect silence apart from a clipped open click at most: a warning ended before any word is stopped there, with no "never mind" and no closing click. Needs the mock SDK CONNECTED; with it disconnected the translator sees no ticks and the button is silent for the wrong reason.',
  0,
);

/**
 * How long a replay-mode bracket's opening step is held — a few of the mock
 * controller's 14 ms ticks, all the translator needs to wipe its state on the
 * way in (the same bracket as {@link AUTO_FUEL_SEED_MS}).
 */
const INCIDENT_SEED_MS = 200;

/**
 * A settle after the bracket closes: the exit grace, after which the
 * translator re-seeds every diff, so the run starts live and from a quiet bus.
 */
const INCIDENT_SETTLE_MS = REPLAY_EXIT_SETTLE_MS;

/**
 * How long the `PlayerIncidents` report byte is up before its count
 * increment lands: the byte leads the count by about 200 ms in every capture
 * (`sim-events-iracing` `diff/incidents.ts`), and the translator types the
 * increment from the bytes it latched in that gap.
 */
const INCIDENT_BYTE_LEAD_MS = 200;

/** How long the spotter's "car left" call gets before the crash. */
const SPOTTER_CALL_MS = 1500;

/**
 * How long the car stays alongside after the crash: past the incident
 * burst's quiet window (1.5 s, when the incident lines are published), the
 * damage debounce and the grace (when the damage line is), plus a second of
 * margin — so both are published, and wait, while the spotter still holds
 * its focus floor.
 */
const COLLISION_ALONGSIDE_MS = DAMAGE_DEBOUNCE_MS + DAMAGE_INCIDENT_GRACE_MS + 1000;

/**
 * The gap between the off-track's count increment and the collision-world
 * one in the 14:54 log of issue #1211: two increments of one iRacing
 * incident sequence, about 4 s apart, the second 0.9 s after the damage edge
 * settled — inside the grace, so the translator holds the damage emit to the
 * escalation's flush.
 */
const ESCALATION_GAP_MS = 4000;

/** How long the repair bits wait after the off-track's increment, as they trailed it in the log. */
const ESCALATION_DAMAGE_LAG_MS = 100;

/**
 * The listening time at the end of an incident sequence: the burst's quiet
 * window, then up to three lines ("Clear.", the incident or lap-invalidation
 * line, the damage line) with their radio frames. The last step holds rather
 * than ends so the page-wide shortcut lock covers it — another button
 * clearing the repair bits inside it could, once the clear has settled,
 * refuse the damage line at its `speakGate`.
 */
const INCIDENT_LISTEN_MS = 10_000;

/**
 * The opening replay-mode bracket every incident sequence starts with (issue
 * #1211, the {@link AUTO_FUEL_TAKEOVER_SHORTCUT} idiom): on track, off pit
 * road, no car alongside, no incidents, no damage — set while
 * `IsReplayPlaying` is true, where the translator publishes nothing, and
 * seeded once it has read false for the exit grace. Without it a second press
 * would start from the
 * first press's count and repair bits: a damage baseline already raised
 * swallows the next rising edge, and resetting the bits live is a falling
 * edge that has to settle for 3 s first.
 *
 * Every sequence that opens with it carries {@link CLOSE_REPLAY_TEARDOWN}
 * (issue #1768): a POST failing between the two steps would otherwise leave
 * the mock in replay, where the translator publishes nothing for any button.
 * The opening step asks for a tick, so the translator has entered the replay
 * even with the tick loop paused, and the reset is seeded by that teardown
 * rather than announced.
 */
const INCIDENT_SEQUENCE_OPEN: readonly TelemetryStep[] = [
  {
    patch: {
      IsReplayPlaying: true,
      IsOnTrack: true,
      OnPitRoad: false,
      PlayerCarInPitStall: false,
      PlayerTrackSurface: TrkLoc.OnTrack,
      PlayerCarMyIncidentCount: 0,
      PlayerIncidents: 0,
      EngineWarnings: 0,
      CarLeftRight: CarLeftRight.Clear,
    },
    holdMs: INCIDENT_SEED_MS,
    tick: true,
  },
  { patch: { IsReplayPlaying: false }, holdMs: INCIDENT_SETTLE_MS },
];

/**
 * The race snapshot the non-qualifying incident sequences post: the
 * qualifying lap-invalidation callout refuses anything but a qualifying
 * session, so the incident line is the one the burst gets whatever a
 * Qualifying Invalidation button left posted.
 */
const RACE_INCIDENT_SNAPSHOT: QualifyingInvalidationSnapshot = {
  sessionType: "race",
  sessionNum: 0,
  lapsRemaining: undefined,
  lapLimited: false,
  lapCompleted: 0,
  lapStartedFromPits: false,
  lapCounted: true,
};

/**
 * A car collision while a car is alongside (issue #1211), driven through the
 * TRANSLATOR: a car on the left (`CarLeftRight`, the field `diff/radar.ts`
 * reads — the spotter calls it and holds its `WEIGHT.SAFETY` focus floor on
 * the Voice bus), then the collision-car report byte, then the count +4 on
 * the same tick as the repair bits. The burst flushes 1.5 s later
 * (`incident.scored`, `incident.occurred`) and the damage edge settles 3 s
 * after the bits and waits out the grace (`damage.repairNeeded.raised`),
 * both while the car is still alongside, so both lines wait under the floor
 * — the incident line in the pending slot, the damage line attached behind
 * it. Clearing the car releases the floor.
 *
 * Before #1211 both lines were dropped "below focus floor (spotter)", which
 * is what the issue's log showed; hearing them after "Clear." is the fix.
 */
function collisionDuringSpotterCall(): readonly TelemetryStep[] {
  return [
    ...INCIDENT_SEQUENCE_OPEN,
    { patch: { CarLeftRight: CarLeftRight.CarLeft }, holdMs: SPOTTER_CALL_MS },
    { patch: { PlayerIncidents: IncidentFlags.RepCollisionWithCar }, holdMs: INCIDENT_BYTE_LEAD_MS },
    {
      patch: { PlayerCarMyIncidentCount: 4, PlayerIncidents: 0, EngineWarnings: DAMAGE_REPAIR_MASK },
      holdMs: COLLISION_ALONGSIDE_MS,
    },
    { patch: { CarLeftRight: CarLeftRight.Clear }, holdMs: INCIDENT_LISTEN_MS },
  ];
}

const COLLISION_DURING_SPOTTER_CALL_SHORTCUT: TelemetrySequenceShortcut = {
  id: "incident-collision-during-spotter-call",
  category: "Incidents",
  label: "Collision during a spotter call",
  qualifyingInvalidationSnapshot: RACE_INCIDENT_SNAPSHOT,
  description:
    'Drives the TRANSLATOR through a car collision with a car alongside, about 20 s end to end (issue #1211): a car on the left, a 4x car collision a moment later with the repair indicator lit, and the car clearing after about six seconds. Expect "Car left" (and the still-there reminder while it stays), then "Clear.", then the collision-car line with four points, then the damage line — both waited under the spotter\'s focus floor and play once it is released, the incident line first. Hearing nothing after "Clear." is issue #1211 back. No preset needed: the run opens inside a replay-mode bracket that puts the car on track with no incidents and no damage; any session preset but Lone Qualify works (the spotter is silent there). It leaves the car damaged with 4x, as iRacing would. Needs the mock SDK CONNECTED; with it disconnected the translator sees no ticks and the button is silent for the wrong reason.',
  telemetrySequence: collisionDuringSpotterCall(),
  teardownSequence: CLOSE_REPLAY_TEARDOWN,
};

/**
 * The same collision on a flying qualifying lap (issue #1211 §4): a
 * qualifying snapshot posted first, so the burst's `incident.scored` is
 * approved by the lap-invalidation callout and its `incident.occurred`
 * yields — same flush, same timestamp. Under the floor the lap-invalidation
 * line waits (it is queueable now), and the damage line attaches behind it.
 *
 * `lapCompleted` 8 is used by no Qualifying Invalidation button, so their
 * per-lap latch does not silence this one; its own second press is latched,
 * though, and then the incident line plays instead — the lap was already
 * announced.
 */
const COLLISION_DURING_SPOTTER_CALL_QUALIFYING_SHORTCUT: TelemetrySequenceShortcut = {
  id: "incident-collision-during-spotter-call-qualifying",
  category: "Incidents",
  label: "Collision during a spotter call (qualifying)",
  qualifyingInvalidationSnapshot: {
    sessionType: "qualifying",
    sessionNum: 1,
    lapsRemaining: 2,
    lapLimited: true,
    lapCompleted: 8,
    lapStartedFromPits: false,
    lapCounted: true,
  },
  description:
    'The "Collision during a spotter call" run on a flying qualifying lap with two laps left (issue #1211): a qualifying snapshot is posted first, then the same telemetry. Expect "Car left", "Clear.", then "This lap will be invalidated" with its two-laps-left tail, then the damage line — and NO collision-car line: the incident yields to the lap-invalidation line for the same crash. A second press is latched (the lap was already announced), so it plays the collision-car line instead; press any Qualifying Invalidation button between presses to reset it. Any session preset but Lone Qualify works. Needs the mock SDK CONNECTED.',
  telemetrySequence: collisionDuringSpotterCall(),
  teardownSequence: CLOSE_REPLAY_TEARDOWN,
};

/**
 * The 14:54 log of issue #1211, driven through the TRANSLATOR: an
 * off-track +1, the repair bits 0.1 s later, and a collision-world report and
 * +1 about 4 s after the first increment — one iRacing incident sequence
 * escalating to a 2x wall hit.
 *
 * In the log the damage edge settled first and its line took the Voice bus,
 * so the escalation arriving behind it was dropped. Now the translator holds
 * the damage emit: the edge settles 3 s after the bits with no burst open and
 * waits out the grace, the escalation's increment opens a burst inside it,
 * and the damage event goes out on that burst's flush tick, right after
 * `incident.occurred`. The collision-world line speaks the sequence's total
 * (two points), not the +1 the count moved.
 */
const ESCALATION_WHILE_ANOTHER_LINE_PLAYS_SHORTCUT: TelemetrySequenceShortcut = {
  id: "incident-escalation-while-another-line-plays",
  category: "Incidents",
  label: "Escalation while another line plays",
  qualifyingInvalidationSnapshot: RACE_INCIDENT_SNAPSHOT,
  description:
    "Drives the TRANSLATOR through the crash logged in issue #1211, about 15 s end to end: an off-track (+1), the repair indicator lit a moment later, then about four seconds on the count moves again (+1) for a wall hit — one incident escalating to 2x. Expect the off-track line, then the collision-with-the-wall line with TWO points (the escalation's total, never the +1), then the damage line. In the log the damage line went first and the escalation was dropped behind it; hearing the damage line before the wall line, or no wall line, is the bug back. No preset needed: the run opens inside a replay-mode bracket that puts the car on track with no incidents and no damage, and leaves the car damaged with 2x. Needs the mock SDK CONNECTED; with it disconnected the translator sees no ticks and the button is silent for the wrong reason.",
  telemetrySequence: [
    ...INCIDENT_SEQUENCE_OPEN,
    { patch: { PlayerIncidents: IncidentFlags.RepOffTrack }, holdMs: INCIDENT_BYTE_LEAD_MS },
    { patch: { PlayerCarMyIncidentCount: 1, PlayerIncidents: 0 }, holdMs: ESCALATION_DAMAGE_LAG_MS },
    {
      patch: { EngineWarnings: DAMAGE_REPAIR_MASK },
      holdMs: ESCALATION_GAP_MS - ESCALATION_DAMAGE_LAG_MS - INCIDENT_BYTE_LEAD_MS,
    },
    { patch: { PlayerIncidents: IncidentFlags.RepCollisionWithWorld }, holdMs: INCIDENT_BYTE_LEAD_MS },
    { patch: { PlayerCarMyIncidentCount: 2, PlayerIncidents: 0 }, holdMs: INCIDENT_LISTEN_MS },
  ],
  teardownSequence: CLOSE_REPLAY_TEARDOWN,
};

/**
 * The 18-car roster's `CarIdxTrackSurface` with the pace car (index 0) in the
 * pits and everyone else on track: the baseline `diff/caution.ts` `diffPaceCar`
 * needs to see the pace car's arrival as an edge (`paceCar.deployed`). The
 * hot-lap preset carries no surface array at all, and a seed without one leaves
 * the baseline null, which swallows the first reading.
 */
const CAUTION_CRASH_SURFACES_PACE_IN_PITS = [TrkLoc.InPitStall, ...Array<number>(17).fill(TrkLoc.OnTrack)];

/** The same roster with the pace car (index 0) out on the track. */
const CAUTION_CRASH_SURFACES_PACE_OUT = [TrkLoc.OnTrack, ...Array<number>(17).fill(TrkLoc.OnTrack)];

/**
 * The beats of "Crash into a full-course caution", counted from the crash's
 * count increment: the waving flag with the lineup 0.5 s in, the field
 * re-forming a second later, and the pace car reaching the track a second after
 * that — all three inside about 2.5 s, so the lines they feed pile up behind the
 * crash's incident and damage lines instead of arriving one at a time.
 */
const CAUTION_CRASH_WAVING_AFTER_MS = 500;
const CAUTION_CRASH_LINEUP_AFTER_MS = 1000;
const CAUTION_CRASH_PACE_CAR_AFTER_MS = 1000;

/**
 * The listening time at the end: five lines contend for the bus (the caution
 * pickup and its follow line, the lineup change, the collision line, the damage
 * line), each with its radio frame, so this is longer than a plain incident's.
 */
const CAUTION_CRASH_LISTEN_MS = 20_000;

/**
 * A crash with a full-course caution right behind it (issue #1185), driven
 * through the TRANSLATOR: the collision-car byte and the count +4 with the
 * repair bits, then caution-waving with a single-file pace lineup 0.5 s later,
 * the lineup changing (the car ahead of the player) a second after that, and the
 * pace car reaching the track a second after that. The incident burst flushes
 * 1.5 s after the crash and the damage edge settles 3 s after the bits and
 * waits out the grace, so the caution lines are already contending for the
 * Voice bus when the incident and damage lines are published — the bounded
 * pending queue has to order them by weight rather than let the newest take the
 * bus or the oldest block it.
 *
 * Opens inside the replay-mode bracket, which also puts the pace car in the
 * pits, clears the caution flags and seeds the pace arrays out of the way, so a
 * second press starts clean; its teardown, {@link CLOSE_REPLAY_TEARDOWN}, takes
 * the mock out of replay after a run that failed inside the bracket. The
 * opening step asks for a tick, so that is seeded rather than announced even
 * with the tick loop paused. The pace car's first reading is a baseline: the
 * session preset's roster must name it (index 0), which is why the run needs a
 * session preset.
 */
const CRASH_INTO_FULL_COURSE_CAUTION_SHORTCUT: TelemetrySequenceShortcut = {
  id: "incident-crash-into-full-course-caution",
  category: "Incidents",
  label: "Crash into a full-course caution",
  requires: ["player-car-index"],
  qualifyingInvalidationSnapshot: RACE_INCIDENT_SNAPSHOT,
  description:
    "Drives the TRANSLATOR through a crash that is followed within three seconds by a full-course caution (issue #1185), about 30 s end to end: a 4x car collision with the repair indicator lit, caution waving with a single-file pace lineup half a second later, the field re-forming (the car ahead changes) a second after that, and the pace car reaching the track a second after that. Apply a session preset (the race one; its roster supplies the pace car and every car number) and the hot-lap telemetry preset first; the run is refused without a session preset. Expect the caution lines and the crash lines to contend for the radio: the caution-waving line first, the weightier lines ahead of the lighter ones that were waiting, the collision-car line with four points and the damage line both heard rather than dropped, and a line that waited too long skipped rather than played late. The pace car is placed in the pits and the flags cleared at the start of each run, so it can be pressed again. Needs the mock SDK CONNECTED; with it disconnected the translator sees no ticks and the button is silent for the wrong reason.",
  telemetrySequence: [
    {
      patch: {
        IsReplayPlaying: true,
        IsOnTrack: true,
        OnPitRoad: false,
        PlayerCarInPitStall: false,
        PlayerTrackSurface: TrkLoc.OnTrack,
        PlayerCarMyIncidentCount: 0,
        PlayerIncidents: 0,
        EngineWarnings: 0,
        CarLeftRight: CarLeftRight.Clear,
        SessionFlags: RACING_NO_FLAG,
        CarIdxPaceLine: CAUTION_SINGLE_FILE_LINE,
        CarIdxPaceRow: CAUTION_SINGLE_FILE_ROW,
        CarIdxTrackSurface: CAUTION_CRASH_SURFACES_PACE_IN_PITS,
      },
      holdMs: INCIDENT_SEED_MS,
      tick: true,
    },
    { patch: { IsReplayPlaying: false }, holdMs: INCIDENT_SETTLE_MS },
    { patch: { PlayerIncidents: IncidentFlags.RepCollisionWithCar }, holdMs: INCIDENT_BYTE_LEAD_MS },
    {
      patch: { PlayerCarMyIncidentCount: 4, PlayerIncidents: 0, EngineWarnings: DAMAGE_REPAIR_MASK },
      holdMs: CAUTION_CRASH_WAVING_AFTER_MS,
    },
    { patch: { SessionFlags: RACING_NO_FLAG | Flags.CautionWaving }, holdMs: CAUTION_CRASH_LINEUP_AFTER_MS },
    { patch: { CarIdxPaceRow: CAUTION_LINEUP_CHANGED_ROW }, holdMs: CAUTION_CRASH_PACE_CAR_AFTER_MS },
    {
      patch: { CarIdxTrackSurface: CAUTION_CRASH_SURFACES_PACE_OUT },
      // The rest of the damage announce window, counted from the crash.
      holdMs:
        COLLISION_ALONGSIDE_MS -
        CAUTION_CRASH_WAVING_AFTER_MS -
        CAUTION_CRASH_LINEUP_AFTER_MS -
        CAUTION_CRASH_PACE_CAR_AFTER_MS +
        CAUTION_CRASH_LISTEN_MS,
    },
    { patch: { SessionFlags: RACING_NO_FLAG } },
  ],
  teardownSequence: CLOSE_REPLAY_TEARDOWN,
};

/**
 * `SessionFlags` through the rolling start captured at an oval (issue #1167,
 * `local/telemetry-watch-20260917-191825-092.jsonl`, committed as
 * `sim-events-iracing`'s `rolling-start-formation-20260917.json`), in the
 * order the capture held them:
 *
 *   - `0x10040200` on the grid in `GetInCar` — `OneLapToGreen` is up from the
 *     first record and stays up until after the green, which is why it cannot
 *     be the "one lap to green" trigger at a start;
 *   - `0x20040200` from `Warmup` (116.08 s) through the whole of `ParadeLaps`
 *     (from 126.67 s) — `StartReady` in place of `StartHidden`;
 *   - `0x20040600` once the green is held (186.28 s, 14.9 s before the green);
 *   - `0x80040604` on the green tick (201.18 s): `Green | StartGo`, with
 *     `OneLapToGreen` and `GreenHeld` still set for that one tick;
 *   - `0x80040004` a tick later, then `0x10040004` once the gantry hides
 *     (206.18 s).
 */
const FORMATION_GRID_FLAGS = Flags.StartHidden | Flags.Servicible | Flags.OneLapToGreen;
const FORMATION_FLAGS = Flags.StartReady | Flags.Servicible | Flags.OneLapToGreen;
const FORMATION_GREEN_HELD_FLAGS = FORMATION_FLAGS | Flags.GreenHeld;
const FORMATION_GO_FLAGS = Flags.StartGo | Flags.Servicible | Flags.OneLapToGreen | Flags.GreenHeld | Flags.Green;
const FORMATION_GREEN_FLAGS = Flags.StartGo | Flags.Servicible | Flags.Green;

/**
 * How fast the field rolls behind the pace car, in m/s (about 72 km/h). No
 * formation callout reads it; the run pins `Speed` so that what it plays does
 * not depend on the speed the previous button left the car at.
 */
const FORMATION_PACE_SPEED = 20;

/**
 * How long a formation button's opening replay-mode step is held — a few of
 * the mock controller's 14 ms ticks, all the translator needs to wipe its
 * state on the way in (the {@link AUTO_FUEL_SEED_MS} idiom).
 */
const FORMATION_SEED_MS = 200;

/** How long the field sits in `Warmup` before the pace car moves: 10.6 s in the capture, compressed. */
const FORMATION_WARMUP_MS = 1500;

/**
 * How long the `ParadeLaps` entry is held before the next thing happens: the
 * pace-car call with the lane and a car number, and its radio frame. In the
 * capture the pace car reached the road 5.7 s after the entry, so the
 * whole-formation run keeps close to the measured gap here.
 */
const FORMATION_PACE_CAR_CALL_MS = 6000;

/** A beat between the pace car reaching the road and its release crossing of start/finish. */
const FORMATION_PACE_CAR_OUT_MS = 500;

/** How long each leg of the pace car's first lap is held — an 82 s lap in the snapshots, compressed. */
const FORMATION_PACE_LAP_LEG_MS = 1000;

/** Listening time for "One lap to green", the lane, the car number and the radio frame. */
const FORMATION_ONE_LAP_TO_GREEN_CALL_MS = 6000;

/**
 * How long a car that has left the world keeps its pace row before the rows
 * behind it close up: one sim tick in the 2026-09-18 road capture (548.33 →
 * 548.37 s), the only place it has been measured.
 */
const FORMATION_GHOST_ROW_MS = 40;

/**
 * How long a lineup change is listened through: the engine's own
 * {@link ROLLING_START_LINEUP_CHANGE_DELAY_MS} hold before it decides, then
 * the changed-car line, the car number and the radio frame (3.2 s in the
 * reference voice). It has to finish inside this: the next thing the whole
 * formation does is hold the green, which ends the formation, and a change
 * call still waiting then is refused at its speak gate.
 */
const FORMATION_CHANGE_LISTEN_MS = ROLLING_START_LINEUP_CHANGE_DELAY_MS + 4000;

/**
 * From the green being held to the pace car leaving: 10.3 s in the capture,
 * compressed to the longest green-held line of the reference voice (4.7 s)
 * and its radio frame, so "Pace car's off" lands on a quiet radio.
 */
const FORMATION_GREEN_HELD_MS = 6000;

/** From the pace car leaving to the green: 4.65 s in the capture, compressed to the "Pace car's off" line. */
const FORMATION_PACE_CAR_OFF_MS = 3500;

/** The green tick's own flags held for one sim tick, as captured (201.18 → 201.28 s). */
const FORMATION_GO_TICK_MS = 100;

/** From the green to the lineup starting to unwind: 2.7 s in the capture, less the tick above. */
const FORMATION_UNWIND_AFTER_MS = 2600;

/** How long the unwinding lineup is held: 2.3 s in the capture, from the first row to go to the gantry hiding. */
const FORMATION_UNWIND_MS = 2300;

/** How long the green stays shown once the lineup has gone, before the run ends with no flag. */
const FORMATION_GREEN_SHOWN_MS = 2000;

/** The player live in the car, on the track, off pit road — what the formation callouts' shared gate reads. */
const FORMATION_IN_CAR = {
  IsOnTrack: true,
  OnPitRoad: false,
  PlayerCarInPitStall: false,
  PlayerTrackSurface: TrkLoc.OnTrack,
};

/** `array` with one slot replaced — a patch replaces a whole per-car array, never one slot of it. */
function withSlot(array: readonly number[], carIdx: number, value: number): number[] {
  return array.map((current, idx) => (idx === carIdx ? value : current));
}

/**
 * The gridded field's lap progress with the pace car at `pacePct`, and with
 * the car ahead of the player out of the world (−1) once it has left.
 */
function formationLapDist(pacePct: number, followCarGone = false): number[] {
  const withPaceCar = withSlot(FORMATION_LAP_DIST_PCT, FORMATION_PACE_CAR_IDX, pacePct);

  return followCarGone ? withSlot(withPaceCar, FORMATION_FOLLOW_CAR_IDX, -1) : withPaceCar;
}

/** The field's track surfaces with the pace car on `paceSurface`, and the car ahead of the player gone once it has left. */
function formationSurfaces(paceSurface: TrkLoc, followCarGone = false): number[] {
  const withPaceCar = withSlot(FORMATION_TRACK_SURFACE, FORMATION_PACE_CAR_IDX, paceSurface);

  return followCarGone ? withSlot(withPaceCar, FORMATION_FOLLOW_CAR_IDX, TrkLoc.NotInWorld) : withPaceCar;
}

/**
 * The lineup once the car ahead of the player has gone and line 0 has closed
 * up behind it: that car holds no row, and every car that was behind it on
 * line 0 sits one row further up. The player is now at line 0 row 2, behind
 * car "19" at row 1. Line 1 is untouched, as it was when the rows closed up
 * behind car 8 in the 2026-09-18 road capture.
 */
const FORMATION_CLOSED_UP_LINE = withSlot(FORMATION_PACE_LINE, FORMATION_FOLLOW_CAR_IDX, -1);
const FORMATION_CLOSED_UP_ROW = FORMATION_PACE_ROW.map((row, carIdx) => {
  if (carIdx === FORMATION_FOLLOW_CAR_IDX) return -1;

  const behindItOnLineZero = FORMATION_PACE_LINE[carIdx] === 0 && row > FORMATION_PACE_ROW[FORMATION_FOLLOW_CAR_IDX];

  return behindItOnLineZero ? row - 1 : row;
});

/**
 * The lineup as it starts to unwind under green: the pole has gone and line 0
 * has moved up a row, so the grid's THIRD car heads line 0 beside the outside
 * front car — the measured shape at 203.87 s, and the reason the lineup
 * reader's grid frame needs the session phase as well as the shape. Read by
 * shape alone that third car would be told it leads. Nothing may be said
 * about it here: the formation ended when the green was held.
 */
const FORMATION_UNWIND_LINE = withSlot(FORMATION_CLOSED_UP_LINE, FORMATION_POLE_CAR_IDX, -1);
const FORMATION_UNWIND_ROW = FORMATION_CLOSED_UP_ROW.map((row, carIdx) => {
  if (carIdx === FORMATION_POLE_CAR_IDX) return -1;

  return FORMATION_CLOSED_UP_LINE[carIdx] === 0 ? row - 1 : row;
});

/** Nobody lined up: what every pace line and row reads under green, once a lineup has unwound (206.80 s in the capture). */
const NOBODY_LINED_UP = FORMATION_PACE_ROW.map(() => -1);

/**
 * The opening replay-mode bracket of every formation button (the
 * {@link AUTO_FUEL_TAKEOVER_SHORTCUT} idiom): the player live in the car, the
 * grid formed up, and the session in `phase` — all set while
 * `IsReplayPlaying` is true, where the translator publishes nothing, and
 * seeded once it has read false for the exit grace. So the button plays the
 * same from every preset and after every other button, and nothing it has to
 * ARRANGE is announced: leaving pit road, the pace car's surface, a session
 * state the previous button left.
 *
 * What the translator makes of the seed depends on the phase, and each button
 * picks it for that. Seeded BEFORE `ParadeLaps`, no formation is running and
 * the button drives the entry edge itself. Seeded IN `ParadeLaps`, the
 * rolling-start diff adopts the formation silently — the state without the
 * cue, with the grid's follow car as the formation's first — and the
 * pace-lap diff seeds without arming, so nothing of the button's own making
 * is announced before the thing it auditions.
 *
 * Every step asks for a tick, so the translator sees the bracket open and
 * close whatever the mock's tick rate, and the last is {@link SEEDED_TICK}:
 * the re-seed happens on what the bracket arranged, before the button's first
 * live step. "Pace car moving" and "Car ahead changed" drive their one edge
 * straight after the bracket, and with the loop slowed past the bracket's
 * margin the re-seed tick would otherwise come after it — the `ParadeLaps`
 * entry adopted as a formation already running, the changed lineup taken for
 * the baseline — and neither would publish anything.
 *
 * **The first step is there for one translator decision the bracket does not
 * swallow.** The translator briefs a driver who connects to a race before its
 * green: once per connection, on the first tick that shows a known session
 * state, it publishes a synthetic `session.changed { from: -1 }` — the
 * race-start brief's trigger — and it does so ahead of the replay guard, since
 * a driver in the garage is exactly who the brief is for. The mock's boot
 * telemetry and four of its six telemetry presets carry no `SessionState`, so
 * on those that check is still open, and a grid before its green would be the
 * first known state it sees: the first press of a formation button would
 * publish the brief's trigger, replaying whatever race-start snapshot the
 * tester last posted, and no later press would. A race that is already under
 * way is the state that settles the check silently (too late to brief), so
 * the bracket shows it one first — a tick of `Racing` — and only then the
 * grid. `rolling-start-shortcuts.test.ts` pins that every button publishes
 * the same from every telemetry preset, and that without this step it does
 * not.
 *
 * A run cut off inside the bracket leaves the mock in replay, so every
 * formation button carries a teardown that closes it (issue #1768): the
 * sequence buttons {@link CLOSE_REPLAY_TEARDOWN}, "One Lap to Green" its
 * stand-down ({@link ONE_LAP_TO_GREEN_STAND_DOWN}).
 */
function formationBracket(
  phase: { SessionState: SessionState; SessionFlags: number; Speed: number },
  grid: TelemetryPatch = FORMATION_GRID_PATCH,
): TelemetryStep[] {
  return [
    { patch: { IsReplayPlaying: true, SessionState: SessionState.Racing }, tick: true },
    {
      patch: { IsReplayPlaying: true, ...FORMATION_IN_CAR, ...grid, ...phase },
      holdMs: FORMATION_SEED_MS,
      tick: true,
    },
    { patch: { IsReplayPlaying: false }, holdMs: REPLAY_EXIT_SETTLE_MS, tick: true },
    SEEDED_TICK,
  ];
}

/** The bracket seeded in `ParadeLaps`: a formation the translator adopts without announcing it. */
const FORMATION_ADOPTED = formationBracket({
  SessionState: FORMATION_SESSION_STATE,
  SessionFlags: FORMATION_FLAGS,
  Speed: FORMATION_PACE_SPEED,
});

/**
 * How a single-call formation button ends: the session racing with no flag
 * shown, nobody lined up, and the per-car arrays the run added taken away
 * again (`null` deletes a key) — so the formation it opened is closed, and
 * the next button starts from a race in progress rather than from a grid
 * before its green with a formation still open, which the caution buttons
 * read as formation lineup changes and "Caution → extra lap" loses its extra
 * lap to (see `BusEventShortcut.teardownSequence`).
 * Driven live rather than inside a second bracket: leaving `ParadeLaps` with
 * no green shown is an edge no diff announces, which
 * `rolling-start-shortcuts.test.ts` pins by recording every event in the
 * catalog.
 */
const FORMATION_STAND_DOWN: TelemetryStep = {
  patch: {
    SessionState: SessionState.Racing,
    SessionFlags: RACING_NO_FLAG,
    CarIdxPaceLine: NOBODY_LINED_UP,
    CarIdxPaceRow: NOBODY_LINED_UP,
    CarIdxLapDistPct: null,
    CarIdxTrackSurface: null,
  },
  tick: true,
};

/** What every formation button's description ends with. */
const FORMATION_NEEDS =
  "The button puts you live in the car on the grid itself, so no telemetry preset is needed. It is refused without a race session preset whose roster the grid can be read in, and while the mock SDK is disconnected: a disconnected translator sees no ticks, holds no formation, and every formation call is then silent for the wrong reason.";

/**
 * A whole rolling-start formation on an oval, driven through the TRANSLATOR
 * (issue #1167) and modelled on the one captured at Homestead
 * (`local/telemetry-watch-20260917-191825-092.jsonl`, formation 107.38 →
 * 201.18 s): the lineup already formed up in `GetInCar`, `Warmup`, the
 * `ParadeLaps` entry, the pace car reaching the road, green held, the pace
 * car leaving, the green, the lineup unwinding under it. The `SessionFlags`
 * are the captured ones ({@link FORMATION_GRID_FLAGS} and its siblings) and
 * so is the order; the holds are compressed, and the grid is the capture's
 * shape over this harness's roster (`rolling-start-grid.ts`).
 *
 * Two things in it were NOT in the capture, because that formation was one
 * pace lap long with a lineup that never moved — they are what the issue's
 * two other calls need, and nothing else can audition them:
 *
 *   - **A second pace lap.** The pace car is driven round a full lap: staged
 *     just short of the line, across it on the release (≈0.04 of a lap
 *     accrued, which `diff/pace-laps.ts` must NOT take for the end of a lap),
 *     round to 0.35 and 0.7, and across the line again with 0.71 accrued.
 *     That second crossing is the real #773 decision —
 *     `flag.one-pace-lap-to-go.raised`, published by the translator, not by
 *     this button — and the engineer's "One lap to green".
 *   - **The car ahead dropping out.** Car "8" leaves the world while still
 *     holding its row for a tick (the shape measured at 548.33 s in the
 *     2026-09-18 road capture), then the rows behind it close up. The lineup
 *     walk steps over a car that is not in the world, so the player's follow
 *     car becomes car "19" on the first of those ticks and the close-up is no
 *     second change: ONE `rollingStart.lineup.changed`.
 *
 * The order of the calls is what makes the change audible: the pace-car call
 * and the one-lap-to-green call have both named car "8" by the time it goes,
 * and a change is spoken only when the car ahead is not the one last named.
 *
 * Once the green is held the formation is over for the engineer — the
 * translator closes it there, 15 s before the green in the capture — so the
 * green-held line, "Pace car's off" and the go are the start's own, and a
 * formation call still waiting would be refused at its speak gate.
 *
 * Ends racing with no flag shown, nobody lined up and the per-car arrays it
 * added deleted, so it can be pressed again and leaves the caution buttons
 * the telemetry they expect.
 */
const ROLLING_START_FORMATION_SHORTCUT: TelemetrySequenceShortcut = {
  id: "rolling-start-formation",
  category: "Rolling Start",
  label: "Formation (oval, two laps)",
  requires: ["rolling-start-oval-grid", "sdk-connected"],
  description: `Drives the TRANSLATOR through a whole rolling-start formation on an oval, modelled on one captured at Homestead and about 40 s end to end: the grid formed up double file (car "42" seventh, on the inside, behind car number 8), Warmup, the pace car pulling away, a full pace lap, the car ahead dropping out, green held, the pace car leaving, the green, and the lineup unwinding under it. Apply the "race-oval" session preset first — the lane is named only on an oval, and the run is refused on anything else. Expect, in order: "Pace car's rolling. Inside line, behind car eight." as the session enters ParadeLaps; "One lap to green. Take the inside line behind car eight." when the pace car crosses the line at the end of its first full lap (the translator's own decision — its first crossing, leaving the grid, says nothing); "Change — you're on the inside behind car nineteen." a second and a half after car eight drops out; the green-held line; "Pace car's off"; then "Go, go, go!". Nothing is said as the lineup unwinds after the green. ${FORMATION_NEEDS}`,
  telemetrySequence: [
    // The lineup is there from the first `GetInCar` record, as captured.
    ...formationBracket({ SessionState: SessionState.GetInCar, SessionFlags: FORMATION_GRID_FLAGS, Speed: 0 }),
    { patch: { SessionState: SessionState.Warmup, SessionFlags: FORMATION_FLAGS }, holdMs: FORMATION_WARMUP_MS },
    // The entry edge: the formation opens and the pace-car cue fires.
    {
      patch: { SessionState: SessionState.ParadeLaps, Speed: FORMATION_PACE_SPEED },
      holdMs: FORMATION_PACE_CAR_CALL_MS,
    },
    // The pace car reaches the road (`paceCar.deployed`, silent outside a caution).
    { patch: { CarIdxTrackSurface: formationSurfaces(TrkLoc.OnTrack) }, holdMs: FORMATION_PACE_CAR_OUT_MS },
    // Its release crossing of start/finish, with next to nothing accrued: no call.
    { patch: { CarIdxLapDistPct: formationLapDist(0.03) }, holdMs: FORMATION_PACE_LAP_LEG_MS },
    { patch: { CarIdxLapDistPct: formationLapDist(0.35) }, holdMs: FORMATION_PACE_LAP_LEG_MS },
    { patch: { CarIdxLapDistPct: formationLapDist(0.7) }, holdMs: FORMATION_PACE_LAP_LEG_MS },
    // The crossing that completes its first lap: one pace lap to go.
    { patch: { CarIdxLapDistPct: formationLapDist(0.02) }, holdMs: FORMATION_ONE_LAP_TO_GREEN_CALL_MS },
    // The car ahead leaves the world, still holding its row for a tick...
    {
      patch: {
        CarIdxLapDistPct: formationLapDist(0.02, true),
        CarIdxTrackSurface: formationSurfaces(TrkLoc.OnTrack, true),
      },
      holdMs: FORMATION_GHOST_ROW_MS,
    },
    // ...and the rows behind it close up.
    {
      patch: { CarIdxPaceLine: FORMATION_CLOSED_UP_LINE, CarIdxPaceRow: FORMATION_CLOSED_UP_ROW },
      holdMs: FORMATION_CHANGE_LISTEN_MS,
    },
    // Green held: the formation is over for the engineer.
    {
      patch: { SessionFlags: FORMATION_GREEN_HELD_FLAGS, CarIdxLapDistPct: formationLapDist(0.45, true) },
      holdMs: FORMATION_GREEN_HELD_MS,
    },
    // The pace car heads for pit road (`paceCar.off`).
    {
      patch: {
        CarIdxLapDistPct: formationLapDist(0.9, true),
        CarIdxTrackSurface: formationSurfaces(TrkLoc.AproachingPits, true),
      },
      holdMs: FORMATION_PACE_CAR_OFF_MS,
    },
    // The green: the session goes racing on the tick the go signal rises.
    { patch: { SessionState: SessionState.Racing, SessionFlags: FORMATION_GO_FLAGS }, holdMs: FORMATION_GO_TICK_MS },
    { patch: { SessionFlags: FORMATION_GREEN_FLAGS }, holdMs: FORMATION_UNWIND_AFTER_MS },
    // The unwind, with the formation's own shape under green.
    {
      patch: { CarIdxPaceLine: FORMATION_UNWIND_LINE, CarIdxPaceRow: FORMATION_UNWIND_ROW },
      holdMs: FORMATION_UNWIND_MS,
    },
    {
      patch: {
        SessionFlags: RACING_NO_FLAG | Flags.Green,
        CarIdxPaceLine: NOBODY_LINED_UP,
        CarIdxPaceRow: NOBODY_LINED_UP,
      },
      holdMs: FORMATION_GREEN_SHOWN_MS,
    },
    { patch: { SessionFlags: RACING_NO_FLAG, CarIdxLapDistPct: null, CarIdxTrackSurface: null } },
  ],
  teardownSequence: CLOSE_REPLAY_TEARDOWN,
};

/** How long a moment that belongs to the first class alone is held, in which nothing may be said. */
const MULTI_CLASS_QUIET_MS = 4000;

/** The race as the button leaves it: the formation stood down, and the grid's car classes taken away again. */
const MULTI_CLASS_STAND_DOWN: TelemetryPatch = { ...FORMATION_STAND_DOWN.patch, CarIdxClass: null };

/** The same out of replay mode, for a run that stopped part-way; no change after one that went through. */
const MULTI_CLASS_TEARDOWN: TelemetryStep[] = [
  { patch: { ...MULTI_CLASS_STAND_DOWN, IsReplayPlaying: false }, holdMs: REPLAY_EXIT_SETTLE_MS, tick: true },
  SEEDED_TICK,
];

/**
 * A multi-class rolling start behind one pace car per class (issue #2074),
 * modelled on the 2026-12-27 capture: every moment comes twice, first for the
 * first class and then for the player's, and only his is spoken. The session
 * has one `ParadeLaps` entry, one `GreenHeld` and one `Racing`, all timed by
 * the first class, while `Green` and the go signal are the player's own.
 *
 * The player's pace car reaches 0.86 of the lap, past the 0.84 where the first
 * one was as the green was held: his "green held". It runs one pace lap, so
 * "One lap to green" is not in it.
 */
const ROLLING_START_MULTI_CLASS_SHORTCUT: TelemetrySequenceShortcut = {
  id: "rolling-start-multi-class",
  category: "Rolling Start",
  label: "Multi-class start (two pace cars)",
  requires: ["multi-class-start-roster", "sdk-connected"],
  description: `A multi-class rolling start with one pace car per class, driven through the TRANSLATOR, about 35 s. You are in the second class (car "42", behind car number 16), so every moment comes twice, and only your own class's is spoken. Apply the "race-multi-class-start" session preset first. Expect silence for the first four seconds, while only the first class's pace car leaves; then "Pace car's rolling. Form up behind car sixteen." as yours leaves; silence again while the green is held for the first class, its pace car pulls off and it goes racing; then the green-held line as your pace car reaches the same place, "Pace car's off" as it pulls off, and "Go, go, go!" at your own green. ${FORMATION_NEEDS}`,
  telemetrySequence: [
    ...formationBracket(
      { SessionState: SessionState.Warmup, SessionFlags: FORMATION_FLAGS, Speed: 0 },
      MULTI_CLASS_GRID_PATCH,
    ),
    // The session's parade laps begin: the first pace car leaves, his waits.
    { patch: { SessionState: SessionState.ParadeLaps } },
    { patch: { CarIdxLapDistPct: multiClassLapDist(0.02, MULTI_CLASS_OWN_STAGED_PCT) }, holdMs: MULTI_CLASS_QUIET_MS },
    // His own leaves.
    {
      patch: { Speed: FORMATION_PACE_SPEED, CarIdxLapDistPct: multiClassLapDist(0.06, 0.97) },
      holdMs: FORMATION_PACE_CAR_CALL_MS,
    },
    { patch: { CarIdxLapDistPct: multiClassLapDist(0.3, 0.2) }, holdMs: FORMATION_PACE_LAP_LEG_MS },
    { patch: { CarIdxLapDistPct: multiClassLapDist(0.6, 0.5) }, holdMs: FORMATION_PACE_LAP_LEG_MS },
    // The green is held for the first class, whose pace car then leaves...
    {
      patch: { SessionFlags: FORMATION_GREEN_HELD_FLAGS, CarIdxLapDistPct: multiClassLapDist(0.84, 0.7) },
      holdMs: MULTI_CLASS_QUIET_MS,
    },
    {
      patch: {
        CarIdxLapDistPct: multiClassLapDist(0.9, 0.76),
        CarIdxTrackSurface: multiClassSurfaces(TrkLoc.AproachingPits, TrkLoc.OnTrack),
      },
      holdMs: FORMATION_PACE_LAP_LEG_MS,
    },
    // ...and which goes racing.
    { patch: { SessionState: SessionState.Racing }, holdMs: FORMATION_PACE_LAP_LEG_MS },
    // His pace car reaches the place: the green is held for his class.
    { patch: { CarIdxLapDistPct: multiClassLapDist(0.9, 0.86) }, holdMs: FORMATION_GREEN_HELD_MS },
    {
      patch: {
        CarIdxLapDistPct: multiClassLapDist(0.9, 0.9),
        CarIdxTrackSurface: multiClassSurfaces(TrkLoc.AproachingPits, TrkLoc.AproachingPits),
      },
      holdMs: FORMATION_PACE_CAR_OFF_MS,
    },
    { patch: { SessionFlags: FORMATION_GO_FLAGS }, holdMs: FORMATION_GO_TICK_MS },
    { patch: { SessionFlags: FORMATION_GREEN_FLAGS }, holdMs: FORMATION_GREEN_SHOWN_MS },
    { patch: MULTI_CLASS_STAND_DOWN, tick: true },
  ],
  teardownSequence: MULTI_CLASS_TEARDOWN,
};

/**
 * The pace car pulling away, on its own (issues #660 and #1167): the grid
 * seeded in `Warmup`, then the REAL `ParadeLaps` entry, so the translator
 * opens the formation and publishes `rollingStart.pace-car-moving.raised`
 * itself — that event and no other.
 *
 * It used to publish the event by hand. Since #1167 the pace-car call speaks
 * only while the translator holds a formation, and a hand-published event
 * opens none: the button was silent, and nothing in the harness said so. The
 * gate reads the translator's state, so the honest way to open it is the one
 * the sim uses.
 */
const ROLLING_START_PACE_CAR_SHORTCUT: TelemetrySequenceShortcut = {
  id: "rolling-start-pace-car-moving",
  category: "Rolling Start",
  label: "Pace car moving",
  requires: ["rolling-start-grid", "sdk-connected"],
  description: `The pace car pulls away, on its own: the grid formed up double file in Warmup (car "42" on the inside, behind car number 8), then the session enters ParadeLaps, so the TRANSLATOR opens the formation and fires "rollingStart.pace-car-moving.raised" itself — the call speaks only while a formation is running, which a hand-published event does not start. Expect "Pace car's rolling. Inside line, behind car eight." on the "race-oval" session preset, and "Pace car's rolling. Form up behind car eight." on "race", where no lane is named. Ends racing with no flag shown. ${FORMATION_NEEDS}`,
  telemetrySequence: [
    ...formationBracket({ SessionState: SessionState.Warmup, SessionFlags: FORMATION_FLAGS, Speed: 0 }),
    {
      patch: { SessionState: SessionState.ParadeLaps, Speed: FORMATION_PACE_SPEED },
      holdMs: FORMATION_PACE_CAR_CALL_MS,
    },
    FORMATION_STAND_DOWN,
  ],
  teardownSequence: CLOSE_REPLAY_TEARDOWN,
};

/**
 * The car ahead changing during a formation, on its own (issue #1167): a
 * formation the translator adopts without announcing it, then car "8" leaving
 * the world and the rows closing up behind it, so the translator publishes
 * `rollingStart.lineup.changed` itself — that event and no other.
 *
 * Three things have to hold for the call to SPEAK, and the sequence arranges
 * each: the translator holds a formation (adopted in the bracket); the player
 * holds a pace row (the grid); and the car ahead is not the one the engineer
 * last named in this formation. Nothing has been named in an adopted
 * formation, so the change is judged against the formation's FIRST follow car
 * — car "8", read on the tick the formation was adopted — and car "19" is not
 * it.
 */
const ROLLING_START_LINEUP_CHANGED_SHORTCUT: TelemetrySequenceShortcut = {
  id: "rolling-start-lineup-changed",
  category: "Rolling Start",
  label: "Car ahead changed",
  requires: ["rolling-start-grid", "sdk-connected"],
  description: `The car ahead changes during a formation, on its own: a formation already running, formed up double file (car "42" on the inside, behind car number 8), then car eight drops out and the rows behind it close up, so the TRANSLATOR fires "rollingStart.lineup.changed" itself. The call speaks only while a formation is running, you hold a pace row, and the car ahead is not the one last named — here nothing has been named, so it is judged against the car the formation started behind. Expect, a second and a half after the car goes, "Change — you're on the inside behind car nineteen." on the "race-oval" session preset, and "Change — you're behind car nineteen." on "race", where no lane is named. Ends racing with no flag shown. ${FORMATION_NEEDS}`,
  telemetrySequence: [
    ...FORMATION_ADOPTED,
    {
      patch: {
        CarIdxLapDistPct: formationLapDist(FORMATION_LAP_DIST_PCT[FORMATION_PACE_CAR_IDX], true),
        CarIdxTrackSurface: formationSurfaces(TrkLoc.AproachingPits, true),
      },
      holdMs: FORMATION_GHOST_ROW_MS,
    },
    {
      patch: { CarIdxPaceLine: FORMATION_CLOSED_UP_LINE, CarIdxPaceRow: FORMATION_CLOSED_UP_ROW },
      holdMs: FORMATION_CHANGE_LISTEN_MS,
    },
    FORMATION_STAND_DOWN,
  ],
  teardownSequence: CLOSE_REPLAY_TEARDOWN,
};

/**
 * "One lap to green" at a rolling start, on its own (issues #657, #773 and
 * #1167) — the one formation button that still PUBLISHES its event.
 *
 * The translator's own decision cannot be had alone: it is the pace car's
 * start/finish crossing a full lap after the `ParadeLaps` entry, and that
 * entry is the pace-car cue. So this button steps over the decision, as a
 * bus-event shortcut does, and "Rolling Start → Formation (oval, two laps)"
 * is where the decision itself is auditioned. What it does NOT step over is
 * the gate: the call speaks only while the translator holds a formation, so
 * the setup sequence seeds one in `ParadeLaps`, which the translator adopts
 * without a cue (and with the pace-lap diff unarmed, so no second event can
 * follow the published one). The bracket ends on a bare tick, so the adopted
 * formation is in front of the publish whatever the mock's tick rate.
 * The teardown stands the formation down again once the line has played.
 *
 * **The teardown is also what a FAILED run leaves the harness with.** The UI
 * runs it whenever the setup wrote any telemetry — the publish refused, or a
 * setup step itself failing part-way, included — since the grid and the open
 * formation it would otherwise leave are what the next caution button trips
 * over. A setup that stopped inside its bracket has the mock in replay mode
 * as well, where the translator publishes nothing at all and every
 * translator-driven button after it is silent, so this stand-down turns
 * `IsReplayPlaying` off too. After a run that went through that is no change. It is its own step
 * rather than a key on {@link FORMATION_STAND_DOWN}: the two sequence buttons
 * end on that one live, and a step that leaves replay mode has to be held for
 * the exit grace before anything else is live — which is why it holds
 * {@link REPLAY_EXIT_SETTLE_MS}, the one hold the UI keeps after a failed run
 * ({@link failedRunTeardown}). Its own tick lands inside that grace, so the
 * teardown ends on {@link SEEDED_TICK}, as a pit-exit button's does: with the
 * tick loop paused or slowed, the translator re-seeds on the stood-down race
 * there rather than on the next button's first patch, whose edge it would
 * otherwise take for its baseline.
 */
const ONE_LAP_TO_GREEN_STAND_DOWN: TelemetryStep = {
  patch: { IsReplayPlaying: false, ...FORMATION_STAND_DOWN.patch },
  holdMs: REPLAY_EXIT_SETTLE_MS,
  tick: true,
};

const ONE_LAP_TO_GREEN_SHORTCUT: BusEventShortcut = {
  id: "flag-one-lap-to-green",
  category: "Flags",
  label: "One Lap to Green",
  requires: ["rolling-start-grid", "sdk-connected"],
  description: `Fires "flag.one-pace-lap-to-go.raised" on its own — the rolling start's "One lap to green", which the translator publishes when the pace car completes its first full pace lap of two. The call speaks only while a formation is running, so the button first puts a formation in front of the translator (the grid formed up double file in ParadeLaps, adopted without the pace-car call) and stands it down again afterwards. Expect "One lap to green. Take the inside line behind car eight." on the "race-oval" session preset, and "One lap to green. Line up behind car eight." on "race", where no lane is named. To hear the translator make the decision itself, use Rolling Start → Formation (oval, two laps). ${FORMATION_NEEDS}`,
  telemetrySequence: FORMATION_ADOPTED,
  event: "flag.one-pace-lap-to-go.raised",
  data: {},
  teardownSequence: [
    { patch: {}, holdMs: FORMATION_ONE_LAP_TO_GREEN_CALL_MS },
    ONE_LAP_TO_GREEN_STAND_DOWN,
    SEEDED_TICK,
  ],
};

/** The session presets' player, car "42" — row 7 of the single-file caution lineup, behind car "11". */
const CATCH_UP_PLAYER_CAR_IDX = 7;

/**
 * One pack spacing, as a fraction of a lap (issue #1168). The translator
 * judges the player's gap as a RATIO to the pack's own spacing, so the track
 * length cancels and the same fractions read the same on either race preset:
 * ten metres on a two-kilometre lap, which is the spacing a formed pack held
 * in every snapshot the measurement was built on.
 */
const CATCH_UP_PACK_SPACING_PCT = 0.005;

/** Where the pace car sits on the lap: mid-lap, so nobody in the queue is near start/finish. */
const CATCH_UP_PACE_CAR_PCT = 0.5;

/**
 * The player's gap once he has dropped back, in pack spacings: 4×, past the
 * 2.5× at which the translator counts a gap as open and inside the range the
 * snapshots measured for a car that had really dropped back (3.4× and up).
 */
const CATCH_UP_OPEN_GAP_SPACINGS = 4;

/**
 * Per-car lap progress for the single-file caution lineup
 * ({@link CAUTION_SINGLE_FILE_ROW}: row = car index, the pace car at row 0),
 * as a formed pack: the leader two spacings behind the pace car — the pace car
 * keeps its first car at about twice the pack's spacing, 19.3–20.9 m against
 * 10 m in all nine snapshots — and every other car one spacing behind the car
 * ahead of it.
 *
 * `droppedBack` moves the player AND every car lined up behind him back
 * together, which is what a driver lifting in a single-file queue does to the
 * queue: the cars behind cannot pass under caution, so they hold their spacing
 * to him. Only the player's own gap opens — to {@link CATCH_UP_OPEN_GAP_SPACINGS}
 * spacings — and the pack's median spacing does not move.
 */
function catchUpLapDist(droppedBack: boolean): number[] {
  return CAUTION_SINGLE_FILE_ROW.map((row) => {
    if (row === 0) return CATCH_UP_PACE_CAR_PCT;

    const behindPaceCar =
      row + 1 + (droppedBack && row >= CATCH_UP_PLAYER_CAR_IDX ? CATCH_UP_OPEN_GAP_SPACINGS - 1 : 0);

    return Number((CATCH_UP_PACE_CAR_PCT - behindPaceCar * CATCH_UP_PACK_SPACING_PCT).toFixed(4));
  });
}

/** Every car on the track, the pace car included: a pace car that is not on the road is not one to close up behind. */
const CATCH_UP_TRACK_SURFACE = CAUTION_SINGLE_FILE_ROW.map(() => TrkLoc.OnTrack);

/**
 * How long the reminder is listened through before the gap closes: "Still a
 * gap. Close up on", the car number and the radio frame.
 */
const CATCH_UP_REMINDER_LISTEN_MS = 4500;

/**
 * How long the closed gap is held before the restart. What is listened for
 * here is silence: closing up is not announced, and no reminder may follow it.
 */
const CATCH_UP_CLOSED_LISTEN_MS = 3000;

/** How long the restart's go signal is held: the restart line and its radio frame. */
const CATCH_UP_RESTART_MS = 3000;

/**
 * Dropping back from the car ahead under a full-course caution, driven through
 * the TRANSLATOR (issue #1168): the caution thrown and picked up, then the
 * player's gap to the car he lines up behind opened to four pack spacings,
 * held there, and closed again.
 *
 * No bus-event button can audition this. `caution.gapOpened` is a decision the
 * translator makes over time — the ratio of the gap to the pack's own spacing
 * has to stay past the raise multiple for a dwell, after the pack has had time
 * to settle behind the pace car — and both calls ask the translator at speak
 * time whether the gap is still open (`getCautionGap().warranted`), which a
 * published event does not make true.
 *
 * **The waits are the translator's own windows, imported, and they are why
 * this is a minute long.** Nothing is judged for {@link CATCH_UP_SETTLE_MS}
 * after the pickup, so the pickup step holds exactly that and the gap opens
 * on a field the translator already takes for a pack. The open gap is then
 * held for {@link CATCH_UP_DWELL_MS} (the first call) plus
 * {@link CATCH_UP_REMINDER_MS} (the reminder: the gap is not a pack spacing
 * shorter than it was at the first call, so the driver is not closing) plus
 * the reminder's own listening time. The translator's clocks run on
 * `Date.now()` per tick and the mock SDK has no clock to move, so there is no
 * honest way to make these shorter.
 *
 * What it needs of the harness beyond its siblings' session preset is a
 * TRACK LENGTH (`WeekendInfo.TrackLength`): without one a lap fraction is not
 * a distance and the translator measures no gap at all. Both race presets
 * carry one since #1168, and a session without one is refused
 * (`track-length`, which asks the translator's own parse).
 *
 * And a tick loop at its usual pace. The translator's dwell has to be
 * CONTINUOUS: two readings more than `CATCH_UP_UNJUDGED_TOLERANCE_MS` (a
 * second) apart do not add up to one. With the mock's tick interval slowed
 * past a second, or paused, the gap is never reported however long it is
 * held, and that is the translator being right about what it was shown.
 *
 * Opens inside a replay-mode bracket, unlike the three older caution buttons,
 * because what it drives is fragile to what the last button left: a baseline
 * of `OnPitRoad: true` would make the bracket's own "off pit road" a pit exit
 * under caution, which is a different episode — one call and no reminders —
 * and a pace-car surface left over from a rolling start would add "Pace car's
 * out". Seeded under green with nobody lined up, the pack already spaced out
 * on the track, and the session racing, so it needs no telemetry preset. Its
 * teardown, {@link CLOSE_REPLAY_TEARDOWN}, takes the mock out of replay after
 * a run that failed inside the bracket (issue #1768).
 *
 * Single file ({@link CAUTION_SINGLE_FILE_LINE} / {@link CAUTION_SINGLE_FILE_ROW}),
 * so the player's follow car is car "11" and no lane is involved. Ends with
 * the restart, straight from the caught phase, so the harness is not left
 * under a flag, and deletes the per-car arrays it added.
 *
 * Refused while the mock SDK is disconnected (`sdk-connected`), for the reason
 * the rolling-start buttons are: both its calls are decided by the translator
 * and gated on its state at speak time, and a disconnected translator sees no
 * ticks — so the button would be accepted, run for its whole minute, and play
 * nothing.
 */
const CAUTION_CATCH_UP_SHORTCUT: TelemetrySequenceShortcut = {
  id: "flag-caution-catch-up",
  category: "Flags",
  label: "Caution → catch-up",
  requires: ["player-car-index", "track-length", "sdk-connected"],
  description:
    'Drives the TRANSLATOR through a full-course caution in which you drop back from the car ahead: the caution thrown and picked up, single file, then your gap to car eleven opened to four times the pack\'s spacing, held, and closed again. About a minute end to end, because the waits are the translator\'s own — it judges no gap for ten seconds after the pickup, wants the gap open for three before it reports it, and reminds thirty seconds later. Apply the race session preset first (its roster supplies the pace car and every car number, and its track length is what turns lap distance into a gap); the run is refused without a session preset, and on a session that carries no track length. No telemetry preset is needed: the button puts you on track in the pack itself. Leave the tick interval at its default — the translator wants the gap open for three seconds CONTINUOUSLY, and ticks more than a second apart never add up to that. Expect the caution-waving line, the follow line ("...behind car eleven"), the two-to-green line, then — about thirteen seconds after the pickup — the catch-up line ("Close it up — catch car eleven", or one of its two other lead-ins), thirty seconds later the reminder ("Still a gap. Close up on car eleven"), then SILENCE as the gap closes (closing up is not announced, and no second reminder may follow), and the restart line. Single file, so no lane is named on any preset. Refused while the mock SDK is disconnected: a disconnected translator sees no ticks, so the whole minute would play nothing.',
  telemetrySequence: [
    {
      patch: {
        IsReplayPlaying: true,
        IsOnTrack: true,
        OnPitRoad: false,
        PlayerCarInPitStall: false,
        PlayerTrackSurface: TrkLoc.OnTrack,
        // Rolling with the pack at caution pace (#1113): pinned, so the car is
        // never read as stopped on the circuit, which the rejoin detector would
        // answer with a traffic line of its own whatever speed the previous
        // button left the car at (#1349).
        Speed: FORMATION_PACE_SPEED,
        SessionState: SessionState.Racing,
        SessionFlags: RACING_NO_FLAG,
        CarIdxPaceLine: NOBODY_LINED_UP,
        CarIdxPaceRow: NOBODY_LINED_UP,
        CarIdxPaceFlags: null,
        CarIdxLapDistPct: catchUpLapDist(false),
        CarIdxTrackSurface: CATCH_UP_TRACK_SURFACE,
        CarIdxLapCompleted: null,
      },
      holdMs: FORMATION_SEED_MS,
      tick: true,
    },
    { patch: { IsReplayPlaying: false }, holdMs: REPLAY_EXIT_SETTLE_MS, tick: true },
    SEEDED_TICK,
    // The caution, and the field lined up behind the pace car.
    {
      patch: {
        SessionFlags: RACING_NO_FLAG | Flags.CautionWaving,
        CarIdxPaceLine: CAUTION_SINGLE_FILE_LINE,
        CarIdxPaceRow: CAUTION_SINGLE_FILE_ROW,
      },
      holdMs: CAUTION_WAVING_MS,
    },
    // The pickup. Nothing is judged until the pack has settled.
    { patch: { SessionFlags: RACING_NO_FLAG | Flags.Caution }, holdMs: CATCH_UP_SETTLE_MS },
    // The gap opens, and stays open through the first call and one reminder.
    {
      patch: { CarIdxLapDistPct: catchUpLapDist(true) },
      holdMs: CATCH_UP_DWELL_MS + CATCH_UP_REMINDER_MS + CATCH_UP_REMINDER_LISTEN_MS,
    },
    // Closed up again: silence.
    { patch: { CarIdxLapDistPct: catchUpLapDist(false) }, holdMs: CATCH_UP_CLOSED_LISTEN_MS },
    // The restart, so the harness is not left under a flag.
    { patch: { SessionFlags: Flags.Green | Flags.Servicible | Flags.StartGo }, holdMs: CATCH_UP_RESTART_MS },
    {
      patch: {
        SessionFlags: RACING_NO_FLAG,
        CarIdxPaceLine: NOBODY_LINED_UP,
        CarIdxPaceRow: NOBODY_LINED_UP,
        CarIdxLapDistPct: null,
        CarIdxTrackSurface: null,
      },
    },
  ],
  teardownSequence: CLOSE_REPLAY_TEARDOWN,
};

/**
 * The lap (m) the leader's gaps below are turned into lap fractions with: the
 * "race" preset's. "race-oval" is about 16 % longer, so a gap reads that much
 * longer there, and the two steps around {@link LEADER_CATCH_DISTANCE_M} keep
 * further from it than that. The `pace-car-gap` precondition refuses a lap on
 * which either step would land on the wrong side of the distance.
 */
const LEADER_CATCH_LAP_M = 2050;

/** The step just short of the catch and the one just inside it, as shares of {@link LEADER_CATCH_DISTANCE_M}. */
const LEADER_CATCH_OUTSIDE = 1.3;
const LEADER_CATCH_INSIDE = 0.7;

/** Where the pace car sits on the lap: late in it, so the field behind it is all on one lap. */
const LEADER_CATCH_PACE_CAR_PCT = 0.9;

/** The cars behind the leader, one to the next, as a fraction of a lap. */
const LEADER_CATCH_SPACING_PCT = 0.01;

/** Every car's lap distance with the leader (car index 1) this far (m) behind the pace car and the rest strung out behind him. */
function leaderCatchLapDist(leaderGapMeters: number): number[] {
  return CAUTION_SINGLE_FILE_ROW.map((row) => {
    if (row === 0) return LEADER_CATCH_PACE_CAR_PCT;

    const behind = leaderGapMeters / LEADER_CATCH_LAP_M + (row - 1) * LEADER_CATCH_SPACING_PCT;

    return Number((LEADER_CATCH_PACE_CAR_PCT - behind).toFixed(4));
  });
}

/** Whether the leader's two steps, as rounded above, fall on either side of the catch on a lap this long (m). */
export function isLeaderCatchLap(trackLengthMeters: number): boolean {
  const gapAt = (share: number): number =>
    (LEADER_CATCH_PACE_CAR_PCT - leaderCatchLapDist(LEADER_CATCH_DISTANCE_M * share)[1]) * trackLengthMeters;

  return gapAt(LEADER_CATCH_OUTSIDE) > LEADER_CATCH_DISTANCE_M && gapAt(LEADER_CATCH_INSIDE) < LEADER_CATCH_DISTANCE_M;
}

/** How long the leader is held just short of the catch: the tester hears that nothing is said yet. */
const LEADER_CATCH_SHORT_OF_IT_MS = 2000;

/** How long the call is listened through: its longest take and the radio frame. */
const LEADER_CATCH_LISTEN_MS = 6000;

/**
 * The leader catching the pace car, driven through the TRANSLATOR (issue
 * #1170): the caution thrown, the pace car out with the leader half a lap
 * behind it, then the leader closing to just short of the distance that counts
 * as caught, just inside it, and up behind the pace car. The two steps around
 * the distance come from {@link LEADER_CATCH_DISTANCE_M}, so a new value
 * cannot strand the button.
 *
 * `caution.leaderCaughtPaceCar` can be published by hand, but the decision is
 * what is under test, and the call is refused unless the caution is waving.
 *
 * Opens in the replay-mode bracket "Caution → catch-up" opens in, and for its
 * reasons. The per-car lap counts and distances rank the field, so they leave
 * inside a bracket too, as {@link CAUTION_TEARDOWN} says.
 */
const CAUTION_LEADER_CAUGHT_SHORTCUT: TelemetrySequenceShortcut = {
  id: "flag-caution-leader-caught",
  category: "Flags",
  label: "Caution → leader catches the pace car",
  requires: ["player-car-index", "pace-car-gap", "sdk-connected"],
  description:
    'Drives the TRANSLATOR through a full-course caution in which the leader runs up to the pace car, about 35 seconds end to end. Apply the "race" or "race-oval" session preset first (its roster supplies the pace car, and its track length turns lap distance into a gap); no telemetry preset is needed. Expect the caution-waving line, the follow line ("...behind car eleven"), "Pace car\'s out", then nothing while the leader is just short of the pace car, then the leader-caught line ("Leader\'s caught the pace car. Expect the cars ahead to slow.", or one of its two other wordings), the two-to-green line and the restart line. Refused while the mock SDK is disconnected: a disconnected translator sees no ticks.',
  telemetrySequence: [
    {
      patch: {
        IsReplayPlaying: true,
        IsOnTrack: true,
        OnPitRoad: false,
        PlayerCarInPitStall: false,
        PlayerTrackSurface: TrkLoc.OnTrack,
        Speed: FORMATION_PACE_SPEED,
        SessionState: SessionState.Racing,
        SessionFlags: RACING_NO_FLAG,
        CarIdxPaceLine: NOBODY_LINED_UP,
        CarIdxPaceRow: NOBODY_LINED_UP,
        CarIdxPaceFlags: null,
        CarIdxLapCompleted: CAUTION_RACE_LAP_COMPLETED,
        CarIdxLapDistPct: leaderCatchLapDist(LEADER_CATCH_LAP_M / 2),
        CarIdxTrackSurface: CAUTION_CRASH_SURFACES_PACE_IN_PITS,
      },
      holdMs: FORMATION_SEED_MS,
      tick: true,
    },
    { patch: { IsReplayPlaying: false }, holdMs: REPLAY_EXIT_SETTLE_MS, tick: true },
    SEEDED_TICK,
    {
      patch: {
        SessionFlags: RACING_NO_FLAG | Flags.CautionWaving,
        CarIdxPaceLine: CAUTION_SINGLE_FILE_LINE,
        CarIdxPaceRow: CAUTION_SINGLE_FILE_ROW,
      },
      holdMs: CAUTION_HOLD_MS,
      tick: true,
    },
    { patch: { CarIdxTrackSurface: CAUTION_CRASH_SURFACES_PACE_OUT }, holdMs: CAUTION_WAVING_MS, tick: true },
    {
      patch: { CarIdxLapDistPct: leaderCatchLapDist(LEADER_CATCH_DISTANCE_M * LEADER_CATCH_OUTSIDE) },
      holdMs: LEADER_CATCH_SHORT_OF_IT_MS,
      tick: true,
    },
    {
      patch: { CarIdxLapDistPct: leaderCatchLapDist(LEADER_CATCH_DISTANCE_M * LEADER_CATCH_INSIDE) },
      holdMs: LEADER_CATCH_LISTEN_MS,
      tick: true,
    },
    { patch: { CarIdxLapDistPct: leaderCatchLapDist(20) }, holdMs: LEADER_CATCH_SHORT_OF_IT_MS, tick: true },
    { patch: { SessionFlags: RACING_NO_FLAG | Flags.Caution }, holdMs: CAUTION_HOLD_MS, tick: true },
    {
      patch: { SessionFlags: Flags.Green | Flags.Servicible | Flags.StartGo },
      holdMs: CATCH_UP_RESTART_MS,
      tick: true,
    },
    {
      patch: {
        SessionFlags: RACING_NO_FLAG,
        CarIdxPaceLine: NOBODY_LINED_UP,
        CarIdxPaceRow: NOBODY_LINED_UP,
      },
      tick: true,
    },
  ],
  teardownSequence: [
    {
      patch: {
        IsReplayPlaying: true,
        SessionFlags: RACING_NO_FLAG,
        ...RACE_ORDER_CLEAR,
        CarIdxPaceLine: NOBODY_LINED_UP,
        CarIdxPaceRow: NOBODY_LINED_UP,
        CarIdxTrackSurface: null,
      },
      tick: true,
    },
    ...CLOSE_REPLAY_TEARDOWN,
  ],
};

/** The lap time every Fastest Lap shortcut sets: 1:23.456. */
const FASTEST_LAP_TIME = 83.456;

/**
 * The player's completed-lap count on a remote car's record. The fastest-lap
 * speak gate drops a call once a `lap.completed` past this count has fired,
 * and the harness's other lap buttons publish laps up to 6, so a remote
 * record carries a count no harness lap reaches: pressed after any of them,
 * it still plays. The player's own records carry their own lap instead.
 */
const HARNESS_PLAYER_LAPS_COMPLETED = 99;

/**
 * One Fastest Lap shortcut (issue #1571): a `fastestLap.set` in a race, the
 * positions in the payload selecting the holder key through the speak-time
 * fallback (the harness has no live read to override them).
 */
function fastestLapShortcut(
  id: string,
  label: string,
  description: string,
  data: Record<string, unknown>,
  precedingEvents?: readonly PublishedEvent[],
): ScenarioShortcut {
  return {
    id: `fastest-lap-${id}`,
    category: "Fastest Lap",
    label,
    description,
    event: "fastestLap.set",
    data: {
      lapTime: FASTEST_LAP_TIME,
      playerLapsCompleted: HARNESS_PLAYER_LAPS_COMPLETED,
      isMultiClass: false,
      ...data,
    },
    ...(precedingEvents ? { precedingEvents } : {}),
  };
}

/** The `lap.completed` the translator pairs with the player's own fastest lap of the race. */
function playerFastestLapCompleted(lap: number): PublishedEvent {
  return {
    event: "lap.completed",
    data: {
      lap,
      lapTime: FASTEST_LAP_TIME,
      isBest: true,
      isFirstValid: false,
      bestLapTime: FASTEST_LAP_TIME,
      previousBestLapTime: 85.012,
      sessionType: "race",
      isClassFastestLapOfRace: true,
    },
  };
}

/**
 * What every Fuel button needs before it is heard (issue #1702). The
 * countdown is heard per kind of session, through the Speak in toggles, and
 * the Race Engineer reads the kind from the translator's `getSessionClass()`,
 * which is `null` (no fuel line at all) until a session preset is applied
 * AND the translator has a tick to read the session number from, which a
 * disconnected mock SDK never delivers. The session is asked for first, as
 * the caution catch-up button does, then that the translator's latest tick
 * is in that session (a session number changed by hand reaches it only on its
 * next tick, which a paused or slowed loop delays), and last that the player
 * is not on their final lap, where the fuel contracts' speak gate refuses
 * every line. The countdown run declares that too: in a race the translator
 * keeps the last lap marked until a green flag, which the run does not show
 * (a seeded green would speak a green-flag line nobody pressed for), so it
 * would play nothing there; the refusal says how to get back.
 */
const FUEL_COUNTDOWN_REQUIRES: readonly ShortcutPrecondition[] = [
  "session-classified",
  "sdk-connected",
  "translator-session-current",
  "before-final-lap",
];

/** The same for "Enough fuel to finish", which is heard in a race only (issue #1702). */
const FUEL_RACE_COVERED_REQUIRES: readonly ShortcutPrecondition[] = [
  "race-session",
  "sdk-connected",
  "translator-session-current",
  "before-final-lap",
];

/** The sentences every per-count Fuel button's description ends on (issue #1702). */
const FUEL_SESSION_NOTE =
  'Heard in every session kind the "Speak in" toggles leave on (Race, Practice, Qualifying and Test, all on by default; here they are the "Fuel countdown: speak in …" checkboxes in Global Settings). Apply a session preset first ("practice", "testing", "qualifying", "lone-qualifying", "race" or "race-oval") and connect the mock SDK: with no session info the Race Engineer cannot tell which kind of session it is and speaks no fuel line.';

/** What the three oval Fuel buttons' descriptions end on (issue #934). */
const FUEL_OVAL_NOTE =
  'Apply the "race-oval" session preset first and connect the mock SDK. To hear the road-course wording, apply "race" and press the button without "oval"; the wording follows the preset\'s track, so that button says "pit" too while "race-oval" is applied.';

/**
 * Fuel burned per lap in {@link FUEL_COUNTDOWN_RUN}, in liters. Any positive
 * figure gives the same counts; this one is a plausible GT3 lap.
 */
const FUEL_RUN_LAP_FUEL_L = 2.5;

/**
 * The count the run's first mid-lap sample would announce: one above the
 * largest the translator announces (`FUEL_LAPS_LEFT_MAX_COUNT`), so that
 * sample is silent on every press. It has to be. The fuel tracker's lap
 * history lives on the translator and survives the run's replay-mode bracket,
 * so on a second press the first sample already has an average to estimate
 * from, which on the first press it does not. Starting above the ceiling
 * makes the first press and every later one publish the same counts.
 */
const FUEL_RUN_FIRST_COUNT = FUEL_LAPS_LEFT_MAX_COUNT + 1;

/** Laps the run drives: one per count from {@link FUEL_RUN_FIRST_COUNT} down to 0, "box this lap". */
export const FUEL_RUN_LAPS = FUEL_RUN_FIRST_COUNT + 1;

/**
 * Laps of fuel in the tank as the run's first clean lap starts. The
 * translator samples at half distance and announces
 * `floor(fuel / average - margin - 0.5)`, so on lap `k` (from 1) that is
 * `floor(FUEL_RUN_START_LAPS - margin - k)`. The default margin is added
 * back, and the 0.2 keeps every sample clear of a count boundary.
 */
const FUEL_RUN_START_LAPS = FUEL_RUN_FIRST_COUNT + 1 + FUEL_CALLOUT_DEFAULT_MARGIN_LAPS + 0.2;

/** `SessionTime` the run's first line crossing is near, and the session time one lap takes (the tracker needs 10 s). */
const FUEL_RUN_SESSION_TIME_S = 1000;
const FUEL_RUN_LAP_TIME_S = 90;

/** `Lap` the run's seed sits in; its first clean lap is the next one. */
const FUEL_RUN_SEED_LAP = 1;

/**
 * Hold after each mid-lap sample: the listening time for the count spoken
 * there, longer than any fuel line with its radio frame, so the next count
 * never waits behind it.
 */
const FUEL_RUN_SAMPLE_LISTEN_MS = 3000;

/** Hold after the other steps of a lap, which only move the car round it. */
const FUEL_RUN_STEP_MS = 50;

/**
 * Where the car is `distance` laps after the run's first line crossing: its
 * lap, lap distance, session clock and tank, burning
 * {@link FUEL_RUN_LAP_FUEL_L} a lap. A step that moves `Lap` on with the lap
 * distance back under 0.2 is a line crossing to the fuel tracker (the wrap
 * and the counter on one tick).
 */
function fuelRunAt(distance: number): Record<string, unknown> {
  const lap = Math.floor(distance);

  return {
    Lap: FUEL_RUN_SEED_LAP + 1 + lap,
    LapDistPct: distance - lap,
    SessionTime: FUEL_RUN_SESSION_TIME_S + distance * FUEL_RUN_LAP_TIME_S,
    FuelLevel: (FUEL_RUN_START_LAPS - distance) * FUEL_RUN_LAP_FUEL_L,
  };
}

/**
 * One lap of {@link FUEL_COUNTDOWN_RUN}, lap `k` counted from 0: the mid-lap
 * sample, the approach to the line, and the crossing into the next lap. Every
 * step asks for a tick, so the translator sees each one whatever the mock's
 * tick rate; a loop ticking in between only re-reads the same position.
 */
function fuelRunLap(k: number): TelemetryStep[] {
  return [
    { patch: fuelRunAt(k + 0.5), holdMs: FUEL_RUN_SAMPLE_LISTEN_MS, tick: true },
    { patch: fuelRunAt(k + 0.9), holdMs: FUEL_RUN_STEP_MS, tick: true },
    { patch: fuelRunAt(k + 1.01), holdMs: FUEL_RUN_STEP_MS, tick: true },
  ];
}

/**
 * The countdown run's teardown (`TelemetrySequenceShortcut.teardownSequence`):
 * a replay-mode bracket that leaves the session racing under no flag and the
 * translator live, re-seeded on its own tick ({@link SEEDED_TICK}) so the next
 * button's first step is an edge rather than a baseline. A teardown rather than the run's own last steps, so the UI
 * applies it (its failed-run copy, the exit hold kept) after a POST that
 * failed part-way too: the run's first step opens replay mode and its third
 * closes it, so a failure between them would otherwise leave the mock in
 * replay, where the translator publishes nothing for any button, with the
 * session winding down. Racing is set inside the bracket, where the
 * translator announces no session-state change. After a run that went
 * through it changes nothing but the replay wipe the next press makes anyway.
 */
const FUEL_RUN_TEARDOWN: readonly TelemetryStep[] = [
  {
    patch: { IsReplayPlaying: true, SessionState: SessionState.Racing, SessionFlags: RACING_NO_FLAG },
    tick: true,
  },
  { patch: { IsReplayPlaying: false }, holdMs: REPLAY_EXIT_SETTLE_MS, tick: true },
  SEEDED_TICK,
];

/**
 * "Fuel -> Countdown through the translator" (issue #1702): the laps-of-fuel
 * left countdown as the TRANSLATOR decides it, which the per-count buttons
 * step over by publishing `fuel.lapsLeft.crossed` themselves. It is how the
 * countdown in a practice or test session is auditioned end to end: since
 * #1702 the translator emits it in every live session, and the Race Engineer
 * speaks it in the session kinds the Speak in toggles leave on.
 *
 * The estimate is the validated fuel tracker's average (`diff/fuel-laps.ts`),
 * which counts a lap only from one clean line crossing to the next, at least
 * 10 s of `SessionTime` apart, on track, off pit road, untowed and under no
 * caution. So the run drives laps, not a falling tank. It opens with the
 * autofuel button's replay-mode bracket (the translator suppresses every
 * event through it and re-seeds every diff after it), which puts the car on
 * track just short of the line with a full tank, racing with no flag shown,
 * and with neither a lap limit nor a clock the coverage checks could read
 * (`null` deletes `SessionLapsRemainEx` and `SessionTimeRemain`). No preset
 * or other shortcut sets either key, so this only matters for a limit the
 * tester typed into the telemetry by hand: a limit the tank covers would
 * silence the counts it covers, and the run must publish the same counts
 * whatever was there. The run pins them as it pins every field it reads
 * (#1349) and does not put a hand-typed limit back afterwards; the button's
 * description says so. The tank going UP from wherever the last press left it
 * is a refuel to the countdown, which re-arms every count. Then
 * {@link FUEL_RUN_LAPS} laps, each sampled at half distance: the first is the
 * tracker's first clean lap, and its sample is silent (see
 * {@link FUEL_RUN_FIRST_COUNT}); every later sample announces one count lower,
 * 10 down to 0. The run ends on track with the tank nearly dry, and
 * {@link FUEL_RUN_TEARDOWN} hands the translator back live; the next press
 * re-seeds.
 */
const FUEL_COUNTDOWN_RUN: TelemetrySequenceShortcut = {
  id: "fuel-countdown-run",
  category: "Fuel",
  label: "Countdown through the translator",
  description: `Drives the TRANSLATOR round ${FUEL_RUN_LAPS} laps, about ${Math.round((FUEL_RUN_LAPS * (FUEL_RUN_SAMPLE_LISTEN_MS + 2 * FUEL_RUN_STEP_MS) + 2 * REPLAY_EXIT_SETTLE_MS) / 1000)} s, burning ${FUEL_RUN_LAP_FUEL_L} L a lap, so the fuel tracker records real laps and every count is the translator's own decision: each lap after the first publishes one count lower, ${FUEL_LAPS_LEFT_MAX_COUNT} down to 0. With the default per-count toggles expect "Five laps of fuel left", then three, two and one, then "Box this lap" (10, 9, 8, 7, 6 and 4 ship off). Apply the "practice" or "testing" session preset first (any but the two qualifying presets, whose laps never count toward the fuel average) and connect the mock SDK. Uncheck that session kind's "Fuel countdown: speak in …" box in Global Settings and the same run is silent. A margin other than the default shifts every count. The run clears any lap limit or clock you typed into the telemetry by hand (SessionLapsRemainEx, SessionTimeRemain) and does not put it back, because a limit the tank covers would silence the counts it covers; type it in again afterwards if you need it.`,
  // Its laps have to count, and qualifying laps do not (issue #1081).
  requires: [...FUEL_COUNTDOWN_REQUIRES, "not-qualifying"],
  telemetrySequence: [
    // The bracket's opening tick settles the translator's fresh-connect check
    // silently (`formationBracket`'s first step says why it is open). In a
    // practice, test or qualifying session a tick of `Racing` would FIRE it,
    // the session brief's trigger, on the first press and on no later one; a
    // session winding down is the state every session kind latches on without
    // a word.
    { patch: { IsReplayPlaying: true, SessionState: SessionState.CoolDown }, tick: true },
    {
      patch: {
        IsReplayPlaying: true,
        IsOnTrack: true,
        IsInGarage: false,
        OnPitRoad: false,
        PlayerCarInPitStall: false,
        PlayerTrackSurface: TrkLoc.OnTrack,
        PlayerCarTowTime: 0,
        // Nobody alongside: a car left beside the player by an earlier button
        // would hold the spotter's focus floor and defer every ordinary count.
        CarLeftRight: CarLeftRight.Clear,
        SessionState: SessionState.Racing,
        SessionFlags: RACING_NO_FLAG,
        SessionLapsRemainEx: null,
        SessionTimeRemain: null,
        Speed: 50,
        ...fuelRunAt(-0.1),
      },
      holdMs: AUTO_FUEL_SEED_MS,
      tick: true,
    },
    { patch: { IsReplayPlaying: false }, holdMs: REPLAY_EXIT_SETTLE_MS, tick: true },
    SEEDED_TICK,
    // The line: the tracker discards the seed's partial lap here and opens the
    // first clean one.
    { patch: fuelRunAt(0.01), holdMs: FUEL_RUN_STEP_MS, tick: true },
    ...Array.from({ length: FUEL_RUN_LAPS }, (_, k) => fuelRunLap(k)).flat(),
  ],
  teardownSequence: FUEL_RUN_TEARDOWN,
};

export const SCENARIO_SHORTCUTS: readonly ScenarioShortcut[] = [
  // ── Pit Service ──
  {
    id: "fuel-on",
    category: "Pit Service",
    label: "Fuel ON",
    description: "Driver enables fuel for the next stop",
    event: "pitService.toggled",
    data: { service: "fuel", on: true },
  },
  {
    id: "fuel-off",
    category: "Pit Service",
    label: "Fuel OFF",
    description: "Driver disables fuel for the next stop",
    event: "pitService.toggled",
    data: { service: "fuel", on: false },
  },
  // Issue #474 — autofuel switched on or off, spoken without the
  // acknowledgment a driver's press gets. One button per (switched to, fuel
  // request left at) pair, because the line says both facts: `refuel` is what
  // the request is LEFT at, not what autofuel will put in.
  autoFuelSwitch(
    "auto-fuel-on-refuel",
    "Autofuel ON, refueling",
    "Autofuel switched on for the next stop, fuel request left set",
    { on: true, refuel: true },
  ),
  autoFuelSwitch(
    "auto-fuel-on-no-refuel",
    "Autofuel ON, no fuel",
    "Autofuel switched on for the next stop, fuel request left clear (what the sim did on the pit approach)",
    { on: true, refuel: false },
  ),
  autoFuelSwitch(
    "auto-fuel-off-refuel",
    "Autofuel OFF, still refueling",
    "Autofuel switched off for the next stop, the fuel request it set left standing",
    { on: false, refuel: true },
  ),
  autoFuelSwitch(
    "auto-fuel-off-no-refuel",
    "Autofuel OFF, no fuel",
    "Autofuel switched off for the next stop with no fuel request left standing",
    { on: false, refuel: false },
  ),
  AUTO_FUEL_TAKEOVER_SHORTCUT,
  AUTO_FUEL_EVERY_SERVICE_SHORTCUT,
  AUTO_FUEL_SHORT_APPROACH_SHORTCUT,
  {
    id: "windshield-on",
    category: "Pit Service",
    label: "Windshield ON",
    description: "Driver enables windshield tearoff for the next stop",
    event: "pitService.toggled",
    data: { service: "windshield", on: true },
  },
  {
    id: "windshield-off",
    category: "Pit Service",
    label: "Windshield OFF",
    description: "Driver disables windshield tearoff for the next stop",
    event: "pitService.toggled",
    data: { service: "windshield", on: false },
  },
  {
    id: "fast-repair-on",
    category: "Pit Service",
    label: "Fast Repair ON",
    description: "Driver enables fast repair for the next stop",
    event: "pitService.toggled",
    data: { service: "fastRepair", on: true },
  },
  {
    id: "fast-repair-off",
    category: "Pit Service",
    label: "Fast Repair OFF",
    description: "Driver disables fast repair for the next stop",
    event: "pitService.toggled",
    data: { service: "fastRepair", on: false },
  },

  // ── Tire Service ──
  // The 5 standard patterns the registered scenarios match on (current set).
  tireSet("all", "All", ALL_FOUR_TIRES),
  {
    id: "tire-none",
    category: "Tire Service",
    label: "Skip",
    description: "Clear the tire selection (current = [])",
    event: "tireService.changed",
    data: { added: [], removed: [...ALL_FOUR_TIRES], current: [] },
  },
  tireSet("fronts", "Fronts", ["LF", "RF"]),
  tireSet("rears", "Rears", ["LR", "RR"]),
  tireSet("lefts", "Lefts", ["LF", "LR"]),
  tireSet("rights", "Rights", ["RF", "RR"]),
  // Single corners (intentional puncture-only changes).
  tireSet("lf", "LF only", ["LF"]),
  tireSet("rf", "RF only", ["RF"]),
  tireSet("lr", "LR only", ["LR"]),
  tireSet("rr", "RR only", ["RR"]),
  // Diagonals
  tireSet("lf-rr", "LF + RR", ["LF", "RR"]),
  tireSet("rf-lr", "RF + LR", ["RF", "LR"]),
  // Three-corner combos — labelled by the tire that's *skipped* so the
  // intent reads cleanly ("All except RR"); compare with the patterns
  // above which name what's *included*.
  tireSet("skip-rr", "All except RR", ["LF", "RF", "LR"]),
  tireSet("skip-lr", "All except LR", ["LF", "RF", "RR"]),
  tireSet("skip-rf", "All except RF", ["LF", "LR", "RR"]),
  tireSet("skip-lf", "All except LF", ["RF", "LR", "RR"]),
  // Compound switches (iRacing exposes 0=dry / 1=wet).
  {
    id: "compound-dry",
    category: "Tire Service",
    label: "Compound → DRY",
    description: "Switch the pit-service compound to dry",
    event: "tireService.compoundChanged",
    data: { from: 1, to: 0 },
  },
  {
    id: "compound-wet",
    category: "Tire Service",
    label: "Compound → WET",
    description: "Switch the pit-service compound to wet",
    event: "tireService.compoundChanged",
    data: { from: 0, to: 1 },
  },

  // ── Pit Lane ──
  APPROACH_CLIP_SHORTCUT,
  APPROACH_ENTRY_SHORTCUT,
  PACE_ENTRY_SHORTCUT,
  PACE_NORMAL_SHORTCUT,
  PACE_LONG_CLIP_SHORTCUT,
  PACE_TRAFFIC_SHORTCUT,
  PACE_SLOW_EXIT_SHORTCUT,
  KNOWN_CLIPPED_TRACK_SHORTCUT,
  STAY_OUT_SHORTCUT,
  WAVER_SHORTCUT,
  { id: "pit-approaching", category: "Pit Lane", label: "Approaching", event: "pitLane.approaching", data: {} },
  { id: "pit-entered", category: "Pit Lane", label: "Entered Pit Lane", event: "pitLane.entered", data: {} },

  // ── Pit Limiter (issue #1051) — cars that HAVE a limiter ──
  // All of them gate on whether the car HAS a limiter, which is whether
  // `dcPitSpeedLimiterToggle` EXISTS. Each carries a `telemetryPatch` that
  // makes it present, so a click is self-contained whatever the previous
  // shortcut left behind. To delete the field by hand the body shape is
  // `{"patch": {"dcPitSpeedLimiterToggle": null}}` — /api/telemetry reads
  // `body.patch` and 400s on a bare object.
  LIMITER_ENTRY_CUTS_PIT_CALL_SHORTCUT,
  LIMITER_ENTRY_PIT_CALL_WAITING_SHORTCUT,
  {
    id: "limiter-missing",
    category: "Pit Limiter",
    label: "Limiter off on pit road",
    description:
      "Entered pit road without the limiter. Plays ~2.5s AFTER the click, as an ESCALATION once the " +
      'pit entry\'s "Remember the pit limiter." has gone unheeded — engaging it inside that ' +
      "window is silence. The car is taken off pit road again once the line has had its time.",
    event: "limiter.missing",
    data: {},
    telemetryPatch: LIMITER_OFF_ON_PIT_ROAD,
    teardownSequence: LIMITER_MISSING_TEARDOWN,
  },
  {
    id: "limiter-dropped",
    category: "Pit Limiter",
    label: "Limiter dropped",
    description:
      "The limiter came off while still between the cones. The car is taken off pit road again once the line has had its time.",
    event: "limiter.dropped",
    data: {},
    // A step with a tick, not a patch: the line's gate reads the translator's
    // telemetry as it is published.
    telemetrySequence: [{ patch: LIMITER_OFF_ON_PIT_ROAD, tick: true }],
    teardownSequence: LIMITER_DROPPED_TEARDOWN,
  },
  // The same warning ended by the car leaving pit road (issue #1407).
  LIMITER_DROPPED_EXIT_SHORTCUT,
  LIMITER_DROPPED_EXIT_EARLY_SHORTCUT,
  {
    id: "limiter-speeding",
    category: "Pit Limiter",
    label: "Speeding (limiter car)",
    description: "Over the pit limit on a car that has a limiter. Pairs with the always-on tick from #912.",
    event: "limiter.speeding",
    data: {},
    telemetryPatch: { dcPitSpeedLimiterToggle: false },
  },
  {
    id: "limiter-on-track",
    category: "Pit Limiter",
    label: "Limiter on out on track",
    description:
      "Left pit road with the limiter still engaged. Plays ~1.5s AFTER the click, not instantly " +
      "— the scenario waits and then re-reads live telemetry, so disengaging inside that window is silence.",
    event: "pitLane.exited",
    data: {},
    // Must satisfy the DELAYED re-check, not just the trigger (#1051): engaged
    // and off pit road at fire time, 1.5s after this event. Engaged is the
    // `EngineWarnings` bit (issue #1548), set alone so any other warning bit
    // stays as it was; the toggle stays present, as the capability, and agrees.
    //
    // The car is pinned in the garage, as `limiter-missing` pins it (#1349):
    // the bit coming on for a car left on track by an overtake or gap button
    // would make the translator announce `carControl.limiterToggled` — the
    // limiter-on beep — on top of the line this button auditions.
    telemetryPatch: {
      EngineWarnings: LIMITER_BIT_ON,
      dcPitSpeedLimiterToggle: true,
      OnPitRoad: false,
      IsOnTrack: false,
      PlayerTrackSurface: TrkLoc.OffTrack,
      Speed: 0,
    },
  },
  // The limiter-on beep (issue #1272): one tone on the Cue channel at the
  // limiter's off→on edge. The engine trusts the event and reads no telemetry
  // (the translator owns every silence), so the button needs no patch to be
  // heard on the boot telemetry. It deliberately carries none: a patch setting
  // the `EngineWarnings` bit would be a real off→on edge the translator then
  // announces too, beeping twice. The silent controls are the Race Engineer
  // master and the Limiter on beep checkbox in the Global Settings panel.
  {
    id: "limiter-on-beep",
    category: "Pit Limiter",
    label: "Limiter on beep",
    description:
      "The pit limiter engaging: one short falling tone on the Cue channel, at the Radar volume. Silent with the Race Engineer or the Limiter on beep off.",
    event: "carControl.limiterToggled",
    data: { on: true },
  },

  // ── No Pit Limiter (issue #1051) — cars with NO limiter ──
  // The mirror family. Its gate is `telemetry != null && !hasPitLimiter(t)`,
  // NOT a bare negation — `hasPitLimiter` folds unknown into false, so a bare
  // negation would fire these on unknown telemetry too.
  //
  // Each carries a `telemetryPatch` DELETING `dcPitSpeedLimiterToggle`, which
  // is what makes the button honest: these publish the same events the limiter
  // family subscribes to, so on default telemetry they are not silent — they
  // play the LIMITER wording, which a tester would hear and score as a pass.
  {
    id: "no-limiter-speeding",
    category: "No Pit Limiter",
    label: "Speeding (no limiter)",
    description: 'Over the pit limit with no limiter fitted — "Over the limit. Lift." Never mentions a limiter.',
    event: "limiter.speeding",
    data: {},
    telemetryPatch: { dcPitSpeedLimiterToggle: null },
  },
  {
    id: "no-limiter-entry",
    category: "No Pit Limiter",
    label: "Pit entry reminder",
    description:
      "Pit entry on a car with no limiter, plus the spoken limit when a number clip exists for it. " +
      "The limit clause skips whole if it does not, leaving a complete sentence.",
    event: "pitLane.approaching",
    data: {},
    telemetryPatch: { dcPitSpeedLimiterToggle: null },
  },
  { id: "stall-entered", category: "Pit Lane", label: "Entered Stall", event: "pitStall.entered", data: {} },
  { id: "stall-departed", category: "Pit Lane", label: "Departed Stall", event: "pitStall.departed", data: {} },
  { id: "pit-exited", category: "Pit Lane", label: "Exited Pit Lane", event: "pitLane.exited", data: {} },
  // The pit exit beep (issue #1161): one tone on the Cue channel at the
  // `pitLane.exited` edge. The cue reads the published envelope's telemetry
  // and stays silent on a positive "not in the car" (`IsOnTrack: false`), and
  // the harness boots in the garage (`IsOnTrack: false`), so the patch puts the
  // player in the car first; "Exited Pit Lane" above, pressed on the boot
  // telemetry, is the silent control. The surface and the speed are pinned
  // with it (#1349), so the car is the same one whatever the previous button
  // left: in the car off the track surface the translator would add its own
  // `offTrack.started`, and a car still on pit road from an earlier button
  // must not be over any pit limit, or the speeding tick would start after
  // the beep — so the speed is 0, which the beep does not need. `OnPitRoad`
  // is left alone on purpose:
  // pinning it off after a button that left the car on pit road would be a
  // real exit edge the translator then announces too, beeping twice.
  {
    id: "pit-exit-beep",
    category: "Pit Lane",
    label: "Pit exit beep",
    description:
      "Crossing the pit exit line, where the speed limit ends: one short rising tone on the Cue channel, at the Radar volume. Silent with the Race Engineer or the Pit exit beep off.",
    event: "pitLane.exited",
    data: {},
    telemetryPatch: { IsOnTrack: true, PlayerTrackSurface: TrkLoc.OnTrack, Speed: 0 },
  },

  // ── Pit-road speeding (issue #912) ──
  // Episode edges for the repeating over-the-limit cue. `started` opens the
  // tick loop, `ended` closes it. The loop is bounded by a live telemetry
  // re-check, which is why the start button needs the caveat below.
  {
    id: "pit-speeding-started",
    category: "Pit Lane",
    label: "Speeding — start",
    description:
      "Over the posted pit lane speed limit — starts the repeating cue. NOT A BUG if you hear one beep and silence: the engine re-reads OnPitRoad on every tick and stops on a positive false, and the harness default is OnPitRoad: false, so the cue self-stops within about a second. Set OnPitRoad to true in the telemetry panel first to hear it repeat.",
    event: "pitSpeeding.started",
    data: {},
  },
  {
    id: "pit-speeding-ended",
    category: "Pit Lane",
    label: "Speeding — stop",
    description: "No longer speeding on pit road — stops the repeating cue",
    event: "pitSpeeding.ended",
    data: {},
  },

  // ── Tire Wear (issue #1108) ──
  // The report straight to the bus (the words), and a stop driven through the
  // translator (the moment: after a drive-in stop, behind the exit readback).
  {
    id: "tire-wear-report",
    category: "Tire Wear",
    label: "Report after a stop",
    description:
      'The tire wear of a stop, published straight to the bus — "Remaining tread at the pit stop. Left front. Eighty-nine percent. Right front. Ninety-one percent. Left rear. Eighty-seven percent. Right rear. Eighty-five percent. Wear is heaviest on the right rear, inside shoulder." Skips the translator, so it plays on its own rather than behind the exit readback; "Stop replayed from a capture" drives the real moment.',
    event: "tireWear.reported",
    data: TIRE_WEAR_REPORT_EXAMPLE,
  },
  tireWearShortcut(
    "all-equal",
    "All four the same",
    [94.6, 95.1, 95.4, 95],
    "All around. Ninety-five percent. Wear is heaviest on the left front, inside shoulder.",
  ),
  tireWearShortcut(
    "two-pairs",
    "Fronts the same, rears the same",
    [91.2, 90.8, 94.1, 93.6],
    "Fronts. Ninety-one percent. Rears. Ninety-four percent. Wear is heaviest on the right front, inside shoulder.",
  ),
  tireWearShortcut(
    "three-equal",
    "Three the same",
    [95.3, 94.8, 95, 91.7],
    "Right rear. Ninety-two percent. The other three. Ninety-five percent. Wear is heaviest on the right rear, inside shoulder.",
  ),
  tireWearShortcut(
    "one-pair",
    "Only the left side the same",
    [88.2, 92.4, 87.9, 94.6],
    "Left side. Eighty-eight percent. Right front. Ninety-two percent. Right rear. Ninety-five percent. Wear is heaviest on the left rear, inside shoulder.",
  ),
  TIRE_WEAR_STOP_SHORTCUT,

  // ── Telemetry Readout (issue #466) ──
  // What a Session Info key press publishes, straight to the bus.
  readout("readout-fuel-last-lap-liters", "Fuel last lap (liters)", '"Fuel used last lap, two point four liters."', {
    kind: "fuel-last-lap",
    value: 2.44,
    unit: "liters",
    laps: null,
  }),
  readout("readout-fuel-last-lap-gallons", "Fuel last lap (gallons)", '"Fuel used last lap, zero point six gallons."', {
    kind: "fuel-last-lap",
    value: 0.64,
    unit: "gallons",
    laps: null,
  }),
  readout(
    "readout-fuel-average",
    "Fuel average (5 laps)",
    '"Average fuel over the last five laps, two point five liters."',
    { kind: "fuel-average", value: 2.47, unit: "liters", laps: 5 },
  ),
  readout(
    "readout-fuel-average-partial",
    "Fuel average (3 of 5 laps)",
    'A five-lap key early in a stint, with three clean laps on record — "Average fuel over the last three laps, two point five liters."',
    { kind: "fuel-average", value: 2.51, unit: "liters", laps: 3 },
  ),
  readout(
    "readout-no-data",
    "No clean lap yet",
    '"No clean lap on the books yet." — a fuel readout before any clean lap.',
    {
      kind: "fuel-last-lap",
      value: null,
      unit: "liters",
      laps: null,
    },
  ),
  readout("readout-track-temp", "Track temperature (°C)", '"Track temperature is forty one degrees."', {
    kind: "track-temp",
    value: 41.3,
    unit: "celsius",
    laps: null,
  }),
  readout("readout-air-temp", "Air temperature (°F)", '"Air temperature is seventy three degrees." — imperial units.', {
    kind: "air-temp",
    value: 73.4,
    unit: "fahrenheit",
    laps: null,
  }),
  readout(
    "readout-fuel-edge",
    "Fuel 120.9 liters (top of range)",
    '"Fuel used last lap, one hundred twenty point nine liters." — the highest figure the voice records; anything above is silent.',
    { kind: "fuel-last-lap", value: 120.94, unit: "liters", laps: null },
  ),

  // ── Flags ──
  flag("Yellow (local)", "flag.yellow.raised", { scope: "local" }),
  flag("Yellow (full)", "flag.yellow.raised", { scope: "full" }),
  // Gated at SPEAK time on the live yellow bits (issue #1871), so the button is
  // refused while one is up. It does not clear the bit itself: the translator
  // would read that as the yellow going and publish its own clear as well.
  { ...flag("Yellow Cleared", "flag.yellow.cleared"), requires: ["no-yellow-shown"] },
  flag("Green", "flag.green.raised"),
  CAUTION_RESTART_SHORTCUT,
  CAUTION_LINEUP_CHANGE_SHORTCUT,
  CAUTION_EXTRA_LAP_SHORTCUT,
  CAUTION_CATCH_UP_SHORTCUT,
  CAUTION_LEADER_CAUGHT_SHORTCUT,
  flag("White", "flag.white.raised"),
  flag("White — Last Lap Started", "flag.white-last-lap.raised"),
  flag("Checkered", "flag.checkered.raised"),
  flag("Blue", "flag.blue.raised"),
  flag("Black", "flag.black.raised"),
  flag("Red", "flag.red.raised"),
  flag("Debris", "flag.debris.raised"),
  flag("Meatball", "flag.meatball.raised"),
  flag("Crossed", "flag.crossed.raised"),
  // "One lap to green" at a rolling start (issue #1167), relabelled to match
  // its settings switch. A bus event with a setup and a teardown: the call
  // speaks only while the translator holds a formation.
  ONE_LAP_TO_GREEN_SHORTCUT,
  flag("Green Held", "flag.green-held.raised"),
  flag("Disqualify", "flag.disqualify.raised"),
  // The furled pair is gated at SPEAK time on the live `SessionFlags` Furled
  // bit (issue #669): the raise speaks only while the bit is still up, and the
  // clear only after an announced raise. The event alone leaves the mock's
  // `SessionFlags` at 0, so each button also patches the bit the gate reads.
  {
    ...flag("Furled", "flag.furled.raised"),
    telemetryPatch: { SessionFlags: Flags.Furled },
  },
  {
    ...flag("Furled Cleared", "flag.furled.cleared"),
    telemetryPatch: { SessionFlags: 0 },
  },
  flag("DQ — Scoring Invalid", "flag.dq-scoring-invalid.raised"),
  flag("Yellow Waving", "flag.yellow-waving.raised"),
  flag("Caution Waving", "flag.caution-waving.raised"),
  {
    id: "flag-white-leader",
    category: "Flags",
    label: "Leader's final lap",
    description: 'The overall leader starts their final lap — "The leader is about to start their final lap."',
    event: "flag.white-leader.raised",
    data: {},
  },

  // ── Start (issues #480 / #673) ──
  // Start-gantry lines + the per-number start countdown. The gantry lines carry
  // no payload; the countdown fires `startLight.countdown.raised` once per number
  // with the chosen `seconds` (90/60/30/10 — 90 added in #673). Fire two
  // countdown buttons in quick succession to confirm same-family preempt.
  startLight("start-ready", "Ready", "startLight.start-ready.raised", "Start gantry: Ready"),
  startLight("start-go", "Go", "startLight.start-go.raised", "Start gantry: Go"),
  startCountdown(90),
  startCountdown(60),
  startCountdown(30),
  startCountdown(10),

  // ── Rolling Start (issues #660, #1167) ──
  // The whole formation first, then its two calls on their own. All three
  // drive the TRANSLATOR: every formation call speaks only while it holds a
  // formation, which no hand-published event opens. The third call, "One lap
  // to green", keeps its place under Flags (its scenario id is the flag
  // family's) as `ONE_LAP_TO_GREEN_SHORTCUT`.
  ROLLING_START_FORMATION_SHORTCUT,
  ROLLING_START_PACE_CAR_SHORTCUT,
  ROLLING_START_LINEUP_CHANGED_SHORTCUT,
  ROLLING_START_MULTI_CLASS_SHORTCUT,

  // ── Pit Window (issue #655) ──
  // `pitsOpen.changed` directly — bypasses the race-only / replay-only diff
  // gating so you hear the open / closed line without driving `PitsOpen` through
  // `/api/telemetry`. Same-family preempt: fire both in quick succession to
  // confirm the second cancels the first.
  {
    id: "pit-window-opened",
    category: "Pit Window",
    label: "Pits opened",
    description: 'Pit road just opened for the player — engineer says "Pits are open."',
    event: "pitsOpen.changed",
    data: { from: false, to: true },
  },
  {
    id: "pit-window-closed",
    category: "Pit Window",
    label: "Pits closed",
    description: 'Pit road just closed for the player — engineer says "Pits are closed."',
    event: "pitsOpen.changed",
    data: { from: true, to: false },
  },

  // ── Opponent Pit (issue #622) ──
  // `opponentPit.entered` directly — bypasses the diff's race-only /
  // aggregation gating so each relation line is auditionable on demand. The
  // nearby number speaks the payload position (the harness snapshot resolver
  // reads the cached payload; there's no live telemetry read here). The
  // translator-driven buttons (#1728, #1994, #1995) show when it fires.
  LEADER_CLIP_SHORTCUT,
  LEADER_ENTRY_SHORTCUT,
  AHEAD_PITS_IN_SIGHT_SHORTCUT,
  AHEAD_PITS_UP_THE_ROAD_SHORTCUT,
  PIT_WAVE_OF_TWO_SHORTCUT,
  PIT_WAVE_OF_FOUR_SHORTCUT,
  PIT_CALL_CUT_BY_CAR_LEFT_SHORTCUT,
  {
    id: "opponent-pit-leader",
    category: "Opponent Pit",
    label: "Leader pitting",
    description: 'The race leader dives into the pits — "The leader is pitting."',
    event: "opponentPit.entered",
    data: { relation: "leader", carIdx: 3, position: 1 },
  },
  {
    id: "opponent-pit-ahead",
    category: "Opponent Pit",
    label: "Car ahead pitting",
    description: 'The car directly ahead pits — "The car ahead is pitting."',
    event: "opponentPit.entered",
    data: { relation: "ahead", carIdx: 11, position: 4 },
  },
  {
    id: "opponent-pit-behind",
    category: "Opponent Pit",
    label: "Car behind pitting",
    description: 'The car directly behind pits — "The car behind is pitting."',
    event: "opponentPit.entered",
    data: { relation: "behind", carIdx: 12, position: 6 },
  },
  {
    id: "opponent-pit-nearby",
    category: "Opponent Pit",
    label: "P7 pitting (±2)",
    description: 'A car two positions away pits — "The car in, P7, is pitting."',
    event: "opponentPit.entered",
    data: { relation: "nearby", carIdx: 13, position: 7 },
  },
  {
    id: "opponent-pit-others",
    category: "Opponent Pit",
    label: "Several cars pitting",
    description: 'The line for the rest of a wave — "And it seems there are other cars pitting as well."',
    event: "opponentPit.entered",
    data: { relation: "others" },
  },

  // ── Opponent Flags (issue #936; car numbers since #1274) ──
  // `opponentFlag.flagged` directly — bypasses the diff's qualification and
  // aggregation gating so each relation × flag line is auditionable on
  // demand. The flags are: black, furled (the slowdown), repair (meatball),
  // disqualify. The relations are: ahead (a same-class car one to three
  // places up) / behind (the one directly behind), plus "others" for the
  // aggregate. Each per-car line names the car by `carNumber`, spelled as the
  // session info spells it; the "Car 07a" shortcut carries a number no voice
  // has a clip for, to audition the whole line being skipped. Trigger types
  // occur for any relation and audio ignores the field. Flag strings use the
  // OpponentPenaltyFlag enum for drift-proofing future enum changes.
  {
    id: "opponent-flag-ahead-black",
    category: "Opponent Flags",
    label: "Car 42 ahead: black flag",
    description:
      'A same-class car up to three places ahead — "Car 42 ahead has a black flag. They\'ll be serving a penalty."',
    event: "opponentFlag.flagged",
    data: {
      relation: "ahead",
      carIdx: 7,
      flag: OpponentPenaltyFlag.Black,
      trigger: "raised",
      position: 5,
      carNumber: "42",
      gapSeconds: 1.8,
    },
  },
  {
    id: "opponent-flag-ahead-furled",
    category: "Opponent Flags",
    label: "Car 42 ahead: slowdown",
    description: 'A same-class car up to three places ahead — "Car 42 ahead has a slowdown penalty."',
    event: "opponentFlag.flagged",
    data: {
      relation: "ahead",
      carIdx: 7,
      flag: OpponentPenaltyFlag.Furled,
      trigger: "raised",
      position: 5,
      carNumber: "42",
      gapSeconds: 1.8,
    },
  },
  {
    id: "opponent-flag-ahead-meatball",
    category: "Opponent Flags",
    label: "Car 42 ahead: meatball",
    description:
      'A same-class car up to three places ahead — "Car 42 ahead has the meatball flag. Expect them to be slow."', // "meatball" is OpponentPenaltyFlag.Repair — the sim bit's name.
    event: "opponentFlag.flagged",
    data: {
      relation: "ahead",
      carIdx: 7,
      flag: OpponentPenaltyFlag.Repair,
      trigger: "raised",
      position: 5,
      carNumber: "42",
      gapSeconds: 1.8,
    },
  },
  {
    id: "opponent-flag-ahead-disqualify",
    category: "Opponent Flags",
    label: "Car 42 ahead: DQ",
    description: 'A same-class car up to three places ahead — "Car 42 ahead has been disqualified."',
    event: "opponentFlag.flagged",
    data: {
      relation: "ahead",
      carIdx: 7,
      flag: OpponentPenaltyFlag.Disqualify,
      trigger: "raised",
      position: 5,
      carNumber: "42",
      gapSeconds: 1.8,
    },
  },
  {
    id: "opponent-flag-behind-black",
    category: "Opponent Flags",
    label: "Car 42 behind: black flag",
    description: 'The same-class car directly behind — "Car 42 behind has a black flag."',
    event: "opponentFlag.flagged",
    data: {
      relation: "behind",
      carIdx: 12,
      flag: OpponentPenaltyFlag.Black,
      trigger: "raised",
      position: 7,
      carNumber: "42",
      gapSeconds: 1.2,
    },
  },
  {
    id: "opponent-flag-behind-furled",
    category: "Opponent Flags",
    label: "Car 42 behind: slowdown",
    description: 'The same-class car directly behind — "Car 42 behind has a slowdown penalty."',
    event: "opponentFlag.flagged",
    data: {
      relation: "behind",
      carIdx: 12,
      flag: OpponentPenaltyFlag.Furled,
      trigger: "raised",
      position: 7,
      carNumber: "42",
      gapSeconds: 1.2,
    },
  },
  {
    id: "opponent-flag-behind-meatball",
    category: "Opponent Flags",
    label: "Car 42 behind: meatball",
    description: 'The same-class car directly behind — "Car 42 behind has the meatball flag."', // "meatball" is OpponentPenaltyFlag.Repair — the sim bit's name.
    event: "opponentFlag.flagged",
    data: {
      relation: "behind",
      carIdx: 12,
      flag: OpponentPenaltyFlag.Repair,
      trigger: "raised",
      position: 7,
      carNumber: "42",
      gapSeconds: 1.2,
    },
  },
  {
    id: "opponent-flag-behind-disqualify",
    category: "Opponent Flags",
    label: "Car 42 behind: DQ",
    description: 'The same-class car directly behind — "Car 42 behind has been disqualified."',
    event: "opponentFlag.flagged",
    data: {
      relation: "behind",
      carIdx: 12,
      flag: OpponentPenaltyFlag.Disqualify,
      trigger: "raised",
      position: 7,
      carNumber: "42",
      gapSeconds: 1.2,
    },
  },
  ...namedOpponentFlags(),
  {
    id: "opponent-flag-ahead-black-unsayable-number",
    category: "Opponent Flags",
    label: "Car 07a ahead: black flag (no clip)",
    description:
      "A car number the voice has no clip for — the whole line is skipped, never the tail with a gap where the number was.",
    event: "opponentFlag.flagged",
    data: {
      relation: "ahead",
      carIdx: 7,
      flag: OpponentPenaltyFlag.Black,
      trigger: "raised",
      position: 5,
      carNumber: "07a",
      gapSeconds: 1.8,
    },
  },
  {
    id: "opponent-flag-others",
    category: "Opponent Flags",
    label: "Several cars flagged",
    description: 'The aggregate tail — "Several cars around us have penalty flags."',
    event: "opponentFlag.flagged",
    data: { relation: "others" },
  },

  // ── Damage ──
  {
    id: "damage-report-quiet",
    category: "Damage",
    label: "Damage Report key",
    description:
      'What a Damage Report key does to the engineer: five seconds of quiet for iRacing\'s own spotter, which the harness cannot play. The mock SDK must be CONNECTED for the Radar button. Press it while a line plays, then press "Yellow (local)" under Flags and "Left" under Radar within the five seconds: the line stops, the spotter call plays at once, and the flag and the stopped line come after the five seconds. A "Damage Detected" line it stops does not come back, since the report says it.',
    quietWindow: true,
  },
  // Bypasses the rising-edge + 3000 ms debounce in
  // `sim-events-iracing/diff/damage.ts` — fires the bus event directly
  // so you hear the audio without waiting for the diff to settle. Use
  // the Engine Warnings panel checkboxes (Mandatory / Optional Repair)
  // when you specifically want to exercise the diff.
  //
  // The line's `speakGate` (#1288) refuses it when the translator's settled
  // damage state says no repair is needed, so with the mock connected the
  // button sets the repair bits first — inside a replay-mode bracket, so the
  // translator seeds them as damage it already knows about rather than
  // seeing a rising edge and announcing it again five seconds later. With
  // the mock disconnected the translator knows no damage state, and the gate
  // admits the line on that alone. The bracket's close is held for the exit
  // grace (#1324): the bits are seeded on the re-seed tick after it, and a
  // publish before that would find the translator still in the replay. The
  // teardown closes the bracket again after a run that failed inside it
  // (#1768); after one that went through it changes nothing. The opening
  // step asks for a tick, so even with the tick loop paused the translator
  // has entered the replay, and the bits are seeded there rather than
  // announced as damage when the teardown closes it.
  // The patch replaces the whole `EngineWarnings` value, so any other
  // warning bit set in the panel is cleared.
  {
    id: "damage-repair-needed",
    category: "Damage",
    label: "Damage Detected",
    description:
      "Fire `damage.repairNeeded.raised` directly (skips the diff debounce). Lights the repair indicator first, which the line checks before it speaks, and leaves it lit.",
    telemetrySequence: [
      { patch: { IsReplayPlaying: true, EngineWarnings: DAMAGE_REPAIR_MASK }, holdMs: INCIDENT_SEED_MS, tick: true },
      { patch: { IsReplayPlaying: false }, holdMs: REPLAY_EXIT_SETTLE_MS },
    ],
    event: "damage.repairNeeded.raised",
    data: {},
    teardownSequence: CLOSE_REPLAY_TEARDOWN,
  },

  // ── Incidents ──
  // One shortcut per IncidentType the bus publishes (issue #530), plus
  // value-varied buttons (issues #922 / #938). The diff classifies the
  // iRacing report byte before publishing, so the harness mirrors that
  // vocabulary directly. The spoken count is always composed from `points`
  // — the incident's value as the sim scores it (discipline-resolved:
  // dirt car contact is 2x, not 4x) — never the raw count `delta`, so the
  // varied buttons exercise count selection without iRacing. Every counted
  // one leads with `incident.scored`, as the translator does (#1122), in one
  // batch that shares one timestamp: with a qualifying snapshot posted, the
  // lap-invalidated line plays and the incident line for the same burst
  // yields to it (#1211), exactly as in the sim.
  {
    id: "incident-off-track",
    category: "Incidents",
    label: "Off Track (1x)",
    description: "Track-limits nudge — `Mind the track limits` etc.",
    ...typedIncident(1, 1, "off-track"),
  },
  {
    id: "incident-out-of-control",
    category: "Incidents",
    label: "Out of Control (2x)",
    description: "Spin / loss of control — composure callout (default off in PI).",
    ...typedIncident(2, 2, "out-of-control"),
  },
  {
    id: "incident-contact-world",
    category: "Incidents",
    label: "Contact — Wall (0x)",
    description: "Light wall rub — intro only, no count clause for zero points.",
    ...uncountedIncident("contact-world"),
  },
  {
    id: "incident-collision-world",
    category: "Incidents",
    label: "Collision — Wall (2x)",
    description: "Heavier wall hit — engineer announces the detected 2-point count.",
    ...typedIncident(2, 2, "collision-world"),
  },
  {
    id: "incident-contact-car",
    category: "Incidents",
    label: "Contact — Car (0x)",
    description: "Light car-to-car rub — intro only, no count clause for zero points.",
    ...uncountedIncident("contact-car"),
  },
  {
    id: "incident-collision-car",
    category: "Incidents",
    label: "Collision — Car (4x)",
    description: "Heavier car-to-car hit — engineer announces the detected 4-point count.",
    ...typedIncident(4, 4, "collision-car"),
  },
  {
    id: "incident-collision-car-2x",
    category: "Incidents",
    label: "Collision — Car (2x, dirt)",
    description: "The issue #922 repro: dirt-road car collision scoring 2x — announces two points, not four.",
    ...typedIncident(2, 2, "collision-car"),
  },
  {
    id: "incident-collision-car-escalated",
    category: "Incidents",
    label: "Collision — Car (escalated)",
    description:
      "The issue #938 repro: an off-track upgraded to a car collision — the count moved +3 but the incident is worth 4x, so the engineer announces four points, never three.",
    ...typedIncident(3, 4, "collision-car"),
  },
  {
    id: "incident-scored-untyped",
    category: "Incidents",
    label: "Scored, untyped (silent)",
    description:
      "The issue #1122 shape: the count moved but no report byte the count could support was seen, so the translator publishes `incident.scored` alone. No incident line — but with a qualifying snapshot posted, the lap-invalidated line still plays.",
    event: "incident.scored",
    data: { delta: 1 },
  },
  {
    id: "off-track-started",
    category: "Incidents",
    label: "Off-Track Started",
    event: "offTrack.started",
    data: {},
  },
  // Translator-driven (issue #1211): the incident and damage lines waiting
  // for a held Voice bus instead of being dropped, in the order they are
  // spoken — the thing to hear is the engine's scheduling after the
  // translator's decisions, which a bus-event button steps over.
  COLLISION_DURING_SPOTTER_CALL_SHORTCUT,
  COLLISION_DURING_SPOTTER_CALL_QUALIFYING_SHORTCUT,
  ESCALATION_WHILE_ANOTHER_LINE_PLAYS_SHORTCUT,
  // Issue #1185: the same crash with a full-course caution right behind it.
  CRASH_INTO_FULL_COURSE_CAUTION_SHORTCUT,
  // ── Qualifying Invalidation ──
  // Issue #567. Each shortcut posts its embedded `qualifyingInvalidationSnapshot`
  // to `/api/qualifying-invalidation/snapshot` before publishing the trigger
  // events, so a single click drives both the snapshot setup and the
  // `incident.scored` → `incident.occurred` pair (#1122). Together they cover every code path through the
  // scenario: out-of-laps, counted-singular, counted-plural, plenty fallback,
  // time-limited (core only), session gating, the per-lap latch, the
  // pit-exit-lap suppression, and the beyond-counted-laps suppression (#776).
  qualifyingInvalidation(
    "lap-limited-3-laps-left",
    "Off-Track — 3 laps left",
    { sessionType: "qualifying", sessionNum: 1, lapsRemaining: 3, lapLimited: true, lapCompleted: 1 },
    { description: "Qualifying with 3 laps to go — composed plural tail." },
  ),
  qualifyingInvalidation(
    "lap-limited-1-lap-left",
    "Contact-Car — 1 lap left",
    { sessionType: "qualifying", sessionNum: 1, lapsRemaining: 1, lapLimited: true, lapCompleted: 2 },
    {
      // The #1122 shape this callout moved to `incident.scored` for: a car
      // contact the sim reported 0x, yet the count moved. The translator
      // refuses the 0x type and publishes `incident.scored` alone — no
      // incident line — and the lap is still invalidated aloud. (The label
      // is named by the bundled script's `test` note; keep it.)
      description:
        "Qualifying with 1 lap to go — composed singular tail. An untyped counted burst: `incident.scored` alone, no incident line behind it.",
      untyped: true,
    },
  ),
  qualifyingInvalidation(
    "lap-limited-out-of-laps",
    "Off-Track — out of laps",
    { sessionType: "qualifying", sessionNum: 1, lapsRemaining: 0, lapLimited: true, lapCompleted: 3 },
    { description: "Qualifying with no laps remaining — out-of-laps branch." },
  ),
  qualifyingInvalidation(
    "lap-limited-plenty",
    "Off-Track — plenty of laps",
    { sessionType: "qualifying", sessionNum: 1, lapsRemaining: 8, lapLimited: true, lapCompleted: 4 },
    { description: "Qualifying with 6+ laps to go — fallback to plenty-of-laps clip." },
  ),
  qualifyingInvalidation(
    "time-limited",
    "Off-Track — time-limited",
    { sessionType: "qualifying", sessionNum: 1, lapsRemaining: undefined, lapLimited: false, lapCompleted: 5 },
    { description: "Time-limited qualifying — core line only, tail skipped." },
  ),
  qualifyingInvalidation(
    "race-session-silent",
    "Off-Track in Race (silent)",
    { sessionType: "race", sessionNum: 0, lapsRemaining: 3, lapLimited: true, lapCompleted: 6 },
    { description: "Session-gating check — should produce no audio." },
  ),
  qualifyingInvalidation(
    "practice-session-silent",
    "Off-Track in Practice (silent)",
    { sessionType: "practice", sessionNum: 0, lapsRemaining: 3, lapLimited: true, lapCompleted: 7 },
    { description: "Session-gating check — should produce no audio." },
  ),
  qualifyingInvalidation(
    "latch-repeat",
    "Same Lap Again (latch)",
    { sessionType: "qualifying", sessionNum: 1, lapsRemaining: 3, lapLimited: true, lapCompleted: 1 },
    {
      description:
        "Fires the same (sessionNum=1, lapCompleted=1) as the first qualifying shortcut — should be silent on the second click thanks to the per-lap latch. Reset by clicking any other qualifying-invalidation shortcut (different lapCompleted) or by a server restart.",
    },
  ),
  qualifyingInvalidation(
    "pit-exit-lap-silent",
    "Off-Track on pit-exit lap (silent)",
    {
      sessionType: "qualifying",
      sessionNum: 1,
      lapsRemaining: 2,
      lapLimited: true,
      lapCompleted: 3,
      lapStartedFromPits: true,
    },
    {
      description:
        "Lap began at pit exit (lapStartedFromPits=true) — should produce no audio. Covers both the session out-lap and any mid-session post-pit-exit lap: neither is a timed attempt.",
    },
  ),
  qualifyingInvalidation(
    "beyond-counted-laps-silent",
    "Off-Track beyond counted laps (silent)",
    {
      sessionType: "qualifying",
      sessionNum: 1,
      lapsRemaining: 0,
      lapLimited: true,
      lapCompleted: 4,
      lapCounted: false,
    },
    {
      description:
        "Lap 3+ of a 2-lap qualifying (lapCounted=false, issue #776) — the driver kept circulating after the counted attempts were done, so nothing is invalidated and no audio plays. Contrast with the out-of-laps shortcut, which is the FINAL counted lap (lapCounted=true).",
    },
  ),

  {
    id: "off-track-ended",
    category: "Incidents",
    label: "Off-Track Ended",
    event: "offTrack.ended",
    data: {},
  },

  // ── Pit Status ──
  // `pitService.statusChanged` transitions (issue #479). Bypasses the
  // sim translator so you hear/see the scenario without driving
  // `PlayerCarPitSvStatus` through `/api/telemetry`. Same-family
  // preempt: fire two in a row to confirm the second cancels the first.
  // The in-progress line re-checks the live status after a quarter-second
  // (issue #1180), so the patch DELETES `PlayerCarPitSvStatus` — unknown
  // admits — rather than leave the None a telemetry-driven run (the empty
  // stop) hands back, which would drop the line. Deleting it changes nothing
  // the translator sees: a missing status already reads as None.
  pitStatus("in-progress", "In Progress", PitSvStatus.InProgress, "Crew started working on the car", {
    PlayerCarPitSvStatus: null,
  }),
  pitStatus("complete", "Complete", PitSvStatus.Complete, "Service finished — ready to leave the box"),
  // The empty stop (issue #1180) — telemetry-driven, so it auditions the
  // translator's decision: a short `PitstopActive` pulse, then the Complete
  // line and nothing else.
  PIT_STATUS_EMPTY_STOP_SHORTCUT,
  pitStatus("too-far-left", "Too Far Left", PitSvStatus.TooFarLeft),
  pitStatus("too-far-right", "Too Far Right", PitSvStatus.TooFarRight),
  pitStatus("too-far-forward", "Too Far Forward", PitSvStatus.TooFarForward),
  pitStatus("too-far-back", "Too Far Back", PitSvStatus.TooFarBack),
  pitStatus("bad-angle", "Bad Angle", PitSvStatus.BadAngle),
  pitStatus(
    "cant-fix-that",
    "Can't Fix That",
    PitSvStatus.CantFixThat,
    "Crew won't perform the queued repair this stop",
  ),
  // The repeat nags (issue #951) — terse, no radio frame, own family so they
  // never chop the full transition call above.
  pitStatusRepeat("too-far-left", "Still Too Far Left", PitSvStatus.TooFarLeft),
  pitStatusRepeat("too-far-right", "Still Too Far Right", PitSvStatus.TooFarRight),
  pitStatusRepeat("too-far-forward", "Still Too Far Forward", PitSvStatus.TooFarForward),
  pitStatusRepeat("too-far-back", "Still Too Far Back", PitSvStatus.TooFarBack),
  pitStatusRepeat("bad-angle", "Still Bad Angle", PitSvStatus.BadAngle),

  // ── Radar ──
  // `from` is the previous radar state; `to` is the new one. The radar
  // engine drives its own tick loop off the current state, so any
  // transition the engine would otherwise see via diffing telemetry.
  radar("Clear", "left", "clear"),
  radar("Left", "clear", "left"),
  radar("Right", "clear", "right"),
  radar("Both Sides", "clear", "both"),
  radar("Two Left", "left", "two-left"),
  radar("Two Right", "right", "two-right"),
  carDuringLine(
    "radar-left-long-before-line-end",
    "Left, 3 s before a line ends",
    3000,
    '"Car left" cuts the line off at once.',
  ),
  carDuringLine(
    "radar-left-just-before-line-end",
    "Left, 0.5 s before a line ends",
    500,
    'The line says its last words, and "Car left" follows at once.',
  ),

  // ── Traffic (issue #1113) ──
  // `traffic.rejoin` / `traffic.pitExit` / `traffic.pitExitMerge` directly —
  // bypasses the detectors' stopped-on-track and pit-exit gating, so each line
  // is auditionable on demand. The rejoin lines are warnings only (amended
  // 2026-11-20: nothing reassures), and `traffic.rejoinTowed` cuts one in
  // flight, as a tow or a reset does. Only the close band speaks a number: its two
  // calls are composed from pools (an intro or update intro, the seconds, and
  // on the first call an outro), so a repeated press picks other takes. The
  // pit-exit lines and the merge warning speak no number (the payload's
  // seconds are for logs), and are dropped on the racing surface, so their
  // buttons put the car on the pit lane first (`LEAVING_THE_PITS`) and hand it
  // back after (`backFromThePits`).
  {
    id: "traffic-rejoin-right-behind",
    category: "Traffic",
    label: "Rejoin right behind",
    description:
      'Stopped on track, the nearest car under 2 s away — "Car right behind you. Watch out." or another of its four lines. Cuts any lower-weight line in flight. Unframed.',
    event: "traffic.rejoin",
    data: { verdict: "rightBehind" },
  },
  {
    id: "traffic-rejoin-near-first",
    category: "Traffic",
    label: "Rejoin near, first call",
    description:
      'Stopped on track, a car comes within 10 s: the first call, 5 s — an intro leading into the seconds, then an outro, e.g. "Car coming in about five seconds. Watch out." Cuts any lower-weight line in flight. Unframed.',
    event: "traffic.rejoin",
    data: { verdict: "near", seconds: 5, first: true },
  },
  {
    id: "traffic-rejoin-near-update",
    category: "Traffic",
    label: "Rejoin near, count",
    description:
      'Still stopped, the same car now 2 s away: the count — an update intro leading into the seconds, e.g. "Getting closer, about two seconds." Press it while the first call still plays to hear the newer line replace it. Unframed.',
    event: "traffic.rejoin",
    data: { verdict: "near", seconds: 2, first: false },
  },
  {
    id: "traffic-rejoin-pack",
    category: "Traffic",
    label: "Rejoin pack",
    description:
      'Stopped on track, a group of cars coming, the nearest under 10 s away with more close behind it — "A group of cars coming. Join carefully." Said once for the whole group. Cuts any lower-weight line in flight. Unframed.',
    event: "traffic.rejoin",
    data: { verdict: "pack" },
  },
  {
    id: "traffic-rejoin-towed",
    category: "Traffic",
    label: "Rejoin → towed",
    description:
      "Your car is towed or reset to the pits while you are stopped on track: any rejoin line playing stops at once and a waiting one is dropped. Says nothing itself. Press it while a rejoin line plays to hear it cut. The pit exit lines are left alone.",
    event: "traffic.rejoinTowed",
    data: {},
  },
  {
    id: "traffic-pit-exit-traffic",
    category: "Traffic",
    label: "Pit exit traffic",
    description:
      'About 3 s before the end of pit road, a car is predicted at the end of the exit blend 1.5 s after you — "We\'re estimating traffic at the pit exit. Watch out." or another of its four lines. Cuts any lower-weight line in flight, the exit readback and tire-wear report included. Puts the car on the pit lane first, since the line is dropped once you are back on the racing surface, and hands it back to the circuit about four seconds later, both seeded rather than announced.',
    event: "traffic.pitExit",
    data: { verdict: "traffic", seconds: 1.5 },
    telemetrySequence: LEAVING_THE_PITS,
    teardownSequence: backFromThePits("pit-exit-traffic"),
  },
  {
    id: "traffic-pit-exit-clear",
    category: "Traffic",
    label: "Pit exit clear",
    description:
      'About 3 s before the end of pit road, the nearest car is predicted at the end of the exit blend 7 s after you — "Looks like the pit exit will be clear." or another of its four lines. Cuts any lower-weight line in flight, the exit readback and tire-wear report included. Puts the car on the pit lane first, since the line is dropped once you are back on the racing surface, and hands it back to the circuit about nine seconds later, once its queue wait is over, both seeded rather than announced.',
    event: "traffic.pitExit",
    data: { verdict: "clear", seconds: 7 },
    telemetrySequence: LEAVING_THE_PITS,
    teardownSequence: backFromThePits("pit-exit-clear"),
  },
  {
    id: "traffic-pit-exit-merge",
    category: "Traffic",
    label: "Pit exit merge warning",
    description:
      'In the pit exit lane, past the end of pit road, a car is predicted at the end of the exit blend 0.8 s after you, inside the Pit exit merge warning threshold — "Watch for cars." Said once per pit exit, whatever the pit exit call said. Cuts any lower-weight line in flight, a pit exit call still playing included. Puts the car on the pit lane first, since the line is dropped once you are back on the racing surface, and hands it back to the circuit about four seconds later, both seeded rather than announced.',
    event: "traffic.pitExitMerge",
    data: { seconds: 0.8 },
    telemetrySequence: LEAVING_THE_PITS,
    teardownSequence: backFromThePits("pit-exit-merge"),
  },
  // The hold on the way out of the pits (issue #1999), its two ends apart so
  // any routine line's button can be pressed in between.
  {
    id: "traffic-pit-exit-approaching",
    category: "Traffic",
    label: "Pit exit near (lines wait)",
    description:
      "Seven seconds before the end of pit road: routine lines wait from now on, for the pit exit call. Says nothing itself. Press it, then a routine line such as an opponent pitting: it is not heard until you press Pit exit over, or 20 seconds have gone by. A line that waits past its own limit (8 s for most) is dropped. A flag, a pit speeding warning and a Session Info readout are heard at once.",
    event: "traffic.pitExitApproaching",
    data: {},
  },
  {
    id: "traffic-pit-exit-ended",
    category: "Traffic",
    label: "Pit exit over",
    description:
      "You are back on the circuit: a routine line that waited for the pit exit plays now, if it is still fresh. Says nothing itself.",
    event: "traffic.pitExitEnded",
    data: {},
  },
  // `traffic.fasterClassClosing` directly (issue #1119): which car is called,
  // and when, is the translator's and is tested there on a two-class field.
  {
    id: "traffic-faster-class-first",
    category: "Traffic",
    label: "Faster class, first call",
    description:
      'A car of a faster class is catching you, with two cars in between: "Faster car approaching. Two cars in between." Cuts a background line in flight, a gap call for example, and waits up to 4 s behind any other.',
    event: "traffic.fasterClassClosing",
    data: {
      carIdx: 7,
      call: "first",
      arrivalSeconds: 20,
      carsBetween: 2,
      followers: [],
      firstCallId: 1,
    },
  },
  {
    id: "traffic-faster-class-first-alone",
    category: "Traffic",
    label: "Faster class, nobody in between",
    description: 'The same with nobody in between: "Faster car approaching."',
    event: "traffic.fasterClassClosing",
    data: { carIdx: 7, call: "first", arrivalSeconds: 20, carsBetween: 0, followers: [], firstCallId: 1 },
  },
  {
    id: "traffic-faster-class-first-group",
    category: "Traffic",
    label: "Faster class, a group",
    description:
      'Three cars of a faster class arrive together, with five cars in between: "Faster cars approaching. Several cars in between."',
    event: "traffic.fasterClassClosing",
    data: {
      carIdx: 7,
      call: "first",
      arrivalSeconds: 30,
      carsBetween: 5,
      followers: [8, 9],
      firstCallId: 1,
    },
  },
  {
    id: "traffic-faster-class-update",
    category: "Traffic",
    label: "Faster class, one car in between",
    description:
      'The faster car has passed one of the cars in between: "One car in between." Silent unless the first call was spoken to its end before.',
    event: "traffic.fasterClassClosing",
    data: {
      carIdx: 7,
      call: "update",
      arrivalSeconds: 14,
      carsBetween: 1,
      followers: [],
      firstCallId: 1,
    },
  },
  {
    id: "traffic-faster-class-update-none",
    category: "Traffic",
    label: "Faster class, nobody left in between",
    description:
      'It has passed the last of them: "No cars in between now." Silent unless the first call was spoken to its end before.',
    event: "traffic.fasterClassClosing",
    data: {
      carIdx: 7,
      call: "update",
      arrivalSeconds: 12,
      carsBetween: 0,
      followers: [],
      firstCallId: 1,
    },
  },
  {
    id: "traffic-faster-class-last",
    category: "Traffic",
    label: "Faster class, right behind",
    description:
      'The faster car is about to be with you: "Faster car right behind us." Dropped if the Blue line was spoken in the last five seconds.',
    event: "traffic.fasterClassClosing",
    data: { carIdx: 7, call: "last", arrivalSeconds: 6, carsBetween: 0, followers: [], firstCallId: 1 },
  },
  {
    id: "traffic-faster-class-last-group",
    category: "Traffic",
    label: "Faster class, a group right behind",
    description: 'Two cars of a faster class are about to be with you: "Faster cars right behind us."',
    event: "traffic.fasterClassClosing",
    data: {
      carIdx: 7,
      call: "last",
      arrivalSeconds: 6,
      carsBetween: 0,
      followers: [8],
      firstCallId: 1,
    },
  },
  {
    id: "traffic-faster-class-last-unannounced",
    category: "Traffic",
    label: "Faster class, right behind, not called before",
    description:
      'A car that was close when it was first seen. The Short callouts voice says "Faster car, right with us." here, and "Right with us." after a first call.',
    event: "traffic.fasterClassClosing",
    data: {
      carIdx: 7,
      call: "last",
      arrivalSeconds: 6,
      carsBetween: 0,
      followers: [],
      firstCallId: null,
    },
  },
  // `classNeighbor.offered` directly (issue #1117): when a neighbor has settled
  // is `race-model`'s, tested there. The server raises `lapsCompleted` on each
  // publish, so every press is due.
  raceOnlyAtRacingSpeed({
    id: "briefing-ahead",
    category: "Briefing",
    label: "Car ahead, closing",
    description:
      '"We\'re catching the car ahead. The gap is two point four seconds. B license, safety rating three point two. iRating one point five K." Press again after thirty seconds: only the gap and the trend, since the ratings are said once. Inside thirty seconds a second press is silent, because the gap was just told.',
    event: "classNeighbor.offered",
    data: {
      side: "ahead",
      carIdx: 14,
      reason: "lap",
      lapsCompleted: 5,
      driver: { licenseClass: "b", safetyRatingHundredths: 320, irating: 1500 },
      driverFirstName: null,
      approachId: null,
      gapSeconds: 2.4,
      trend: "closing",
    },
  }),
  raceOnlyAtRacingSpeed({
    id: "briefing-behind",
    category: "Briefing",
    label: "Car behind, pulling away",
    description:
      '"We\'re pulling away from the car behind. The gap is one point one seconds. A license, safety rating four point nine. iRating four point four K." Press again after thirty seconds for the gap and the trend alone.',
    event: "classNeighbor.offered",
    data: {
      side: "behind",
      carIdx: 15,
      reason: "lap",
      lapsCompleted: 5,
      driver: { licenseClass: "a", safetyRatingHundredths: 490, irating: 4400 },
      driverFirstName: null,
      approachId: null,
      gapSeconds: 1.1,
      trend: "opening",
    },
  }),
  raceOnlyAtRacingSpeed({
    id: "briefing-behind-named",
    category: "Briefing",
    label: "Chris behind, closing",
    description:
      '"Chris is catching us. The gap is one point four seconds. C license, safety rating two point nine. iRating two point one K." A driver whose first name the voice has recorded. Silent for thirty seconds after another briefing on the car behind.',
    event: "classNeighbor.offered",
    data: {
      side: "behind",
      carIdx: 17,
      reason: "lap",
      lapsCompleted: 5,
      driver: { licenseClass: "c", safetyRatingHundredths: 290, irating: 2100 },
      driverFirstName: "Chris",
      approachId: null,
      gapSeconds: 1.4,
      trend: "closing",
    },
  }),
  raceOnlyAtRacingSpeed({
    id: "briefing-ahead-numbered",
    category: "Briefing",
    label: "Chris, car 19, ahead",
    description:
      'Apply the race session preset first: it gives the car its number. With Call Other Drivers By on Car number: "Car nineteen is ahead, and we\'re catching. The gap is two point four seconds. B license, safety rating three point two. iRating one point five K." On First name, as the harness boots, it starts "Chris is ahead". Silent for thirty seconds after another briefing on the car ahead.',
    event: "classNeighbor.offered",
    data: {
      side: "ahead",
      carIdx: 3,
      reason: "lap",
      lapsCompleted: 5,
      driver: { licenseClass: "b", safetyRatingHundredths: 320, irating: 1500 },
      driverFirstName: "Chris",
      approachId: null,
      gapSeconds: 2.4,
      trend: "closing",
    },
  }),
  raceOnlyAtRacingSpeed({
    id: "briefing-new-close",
    category: "Briefing",
    label: "New car ahead, close",
    description:
      '"Car ahead, D license, safety rating two point four. iRating nine hundred." A car that has just become your neighbor and is within the gap alert threshold: no gap. Silent for thirty seconds after another briefing on the car ahead, and a second press is silent, since nothing is left to tell.',
    event: "classNeighbor.offered",
    data: {
      side: "ahead",
      carIdx: 16,
      reason: "new",
      lapsCompleted: 5,
      driver: { licenseClass: "d", safetyRatingHundredths: 240, irating: 900 },
      driverFirstName: null,
      approachId: null,
      gapSeconds: 0.6,
      trend: null,
    },
  }),
  // `closingCar.entered` directly (issue #1199): when a car is offered is the
  // translator's, tested there. The server stamps a fresh `approachId` on each
  // publish, so every press is a new approach. The first two are the
  // issue's own examples, one per line; the others are about another class (#2064).
  raceOnlyAtRacingSpeed({
    id: "closing-car-readout",
    category: "Closing Car",
    label: "B license, 3.10, behind",
    description:
      '"Car behind, B license, safety rating three point one. iRating four point four K." The lowest-priority line there is: waits for the radio and cuts nothing. The iRating is left out while Add the driver\'s iRating is off.',
    event: "closingCar.entered",
    data: {
      side: "behind",
      carIdx: 12,
      approachId: 1,
      isOwnClass: true,
      classPace: "same",
      isClosing: true,
      driver: { licenseClass: "b", safetyRatingHundredths: 310, irating: 4400 },
      gapSeconds: 1.8,
    },
  }),
  raceOnlyAtRacingSpeed({
    id: "closing-car-careful",
    category: "Closing Car",
    label: "A license, 1.60, behind",
    description:
      '"Car behind, A license, safety rating one point six. Be careful with that car. iRating two K." The warning for a rating below 1.95. The iRating is left out while Add the driver\'s iRating is off.',
    event: "closingCar.entered",
    data: {
      side: "behind",
      carIdx: 12,
      approachId: 1,
      isOwnClass: true,
      classPace: "same",
      isClosing: true,
      driver: { licenseClass: "a", safetyRatingHundredths: 160, irating: 1960 },
      gapSeconds: 1.8,
    },
  }),
  raceOnlyAtRacingSpeed({
    id: "closing-car-slower-class",
    category: "Closing Car",
    label: "Slower class ahead, being caught",
    description:
      '"Slower car ahead, B license, safety rating three point one. iRating four point four K." A car of another class is only introduced ahead, while you are catching it. "Car ahead" while Slower or faster class ahead is off, and "Slower car ahead." alone while Safety rating readout is off.',
    event: "closingCar.entered",
    data: {
      side: "ahead",
      carIdx: 12,
      approachId: 1,
      isOwnClass: false,
      classPace: "slower",
      isClosing: true,
      driver: { licenseClass: "b", safetyRatingHundredths: 310, irating: 4400 },
      gapSeconds: 1.8,
    },
  }),
  raceOnlyAtRacingSpeed({
    id: "closing-car-faster-class",
    category: "Closing Car",
    label: "Faster class ahead, being caught",
    description: '"Faster car ahead, B license, safety rating three point one. iRating four point four K."',
    event: "closingCar.entered",
    data: {
      side: "ahead",
      carIdx: 12,
      approachId: 1,
      isOwnClass: false,
      classPace: "faster",
      isClosing: true,
      driver: { licenseClass: "b", safetyRatingHundredths: 310, irating: 4400 },
      gapSeconds: 1.8,
    },
  }),
  raceOnlyAtRacingSpeed({
    id: "closing-car-slower-class-unrated",
    category: "Closing Car",
    label: "Slower class ahead, no rating",
    description: '"Slower car ahead." by itself: the driver has no rating, as an AI driver.',
    event: "closingCar.entered",
    data: {
      side: "ahead",
      carIdx: 12,
      approachId: 1,
      isOwnClass: false,
      classPace: "slower",
      isClosing: true,
      driver: null,
      gapSeconds: 1.8,
    },
  }),
  raceOnlyAtRacingSpeed({
    id: "closing-car-faster-class-unrated",
    category: "Closing Car",
    label: "Faster class ahead, no rating",
    description: '"Faster car ahead." by itself.',
    event: "closingCar.entered",
    data: {
      side: "ahead",
      carIdx: 12,
      approachId: 1,
      isOwnClass: false,
      classPace: "faster",
      isClosing: true,
      driver: null,
      gapSeconds: 1.8,
    },
  }),
  // Silent by class: on track at racing speed, so nothing else is what refuses it.
  raceOnlyAtRacingSpeed({
    id: "closing-car-other-class-behind",
    category: "Closing Car",
    label: "Another class, behind: silent",
    description: "Nothing is said: about a car of another class behind you, the faster-class calls say what matters.",
    event: "closingCar.entered",
    data: {
      side: "behind",
      carIdx: 12,
      approachId: 1,
      isOwnClass: false,
      classPace: "slower",
      isClosing: true,
      driver: { licenseClass: "b", safetyRatingHundredths: 310, irating: 4400 },
      gapSeconds: 1.8,
    },
  }),
  // The rejoin detector itself (issue #1113): a field of three cars in two
  // classes driven through the translator, so the verdicts, the numbers and
  // when each is said are the detector's decisions, not a payload. The pit
  // exit has no such button yet: the running harness's translator has no
  // learned landmarks to judge it against (`traffic-telemetry.ts`).
  {
    id: "traffic-rejoin-train",
    category: "Traffic",
    label: "Rejoin → three cars coming",
    requires: ["traffic-player-car", "sdk-connected"],
    description:
      'Drives the TRANSLATOR: you spin to a stop on the circuit while a car closes from 25 to 12, 8, 5 and 1.5 seconds away and goes by, with two more behind it, in two classes. About seventeen seconds. Apply the race session preset first (it names your car); no telemetry preset is needed, the button puts the field on track itself. Expect four lines, only for a car under ten seconds away, each drawn from its pools so the wording varies: nothing on stopping or as the lead car closes to 12 s, the first call at 8 s ("Car coming in about eight seconds. Watch out."), the count at 5 s ("Getting closer, about five seconds."), the right-behind line at 1.5 s ("Car right behind you. Watch out."), nothing once it has gone by while the next car is still 10 s or more away, and that car\'s own first call at 6 s ("Car coming in about six seconds. Watch out."). Nothing as you drive away. Refused while the mock SDK is disconnected: a disconnected translator sees no ticks.',
    telemetrySequence: TRAFFIC_REJOIN_SEQUENCE,
    teardownSequence: TRAFFIC_REJOIN_TEARDOWN,
  },

  // ── Track Conditions — Worsening ──
  // `track.wetness.changed` transitions where `to > from`. Bypasses the sim
  // translator so you hear the engineer line without driving the iRacing
  // `TrackWetness` field through `/api/telemetry`. Six worsening targets:
  // Dry isn't a worsening target (you can only become wetter than Dry, not
  // arrive at Dry by getting wetter). Same-family preempt works between any
  // two track-conditions shortcuts fired in quick succession.
  trackConditions("worsening", "mostly-dry", "Mostly Dry", TrackWetness.MostlyDry),
  trackConditions("worsening", "very-lightly-wet", "Very Lightly Wet", TrackWetness.VeryLightlyWet),
  trackConditions("worsening", "lightly-wet", "Lightly Wet", TrackWetness.LightlyWet),
  trackConditions("worsening", "moderately-wet", "Moderately Wet", TrackWetness.ModeratelyWet),
  trackConditions("worsening", "very-wet", "Very Wet", TrackWetness.VeryWet),
  trackConditions("worsening", "extremely-wet", "Extremely Wet", TrackWetness.ExtremelyWet),

  // ── Track Conditions — Drying ──
  // `track.wetness.changed` transitions where `to < from`. Six drying
  // targets: ExtremelyWet isn't a drying target (you can only dry from
  // ExtremelyWet, not arrive at it by drying).
  trackConditions("drying", "very-wet", "Very Wet", TrackWetness.VeryWet),
  trackConditions("drying", "moderately-wet", "Moderately Wet", TrackWetness.ModeratelyWet),
  trackConditions("drying", "lightly-wet", "Lightly Wet", TrackWetness.LightlyWet),
  trackConditions("drying", "very-lightly-wet", "Very Lightly Wet", TrackWetness.VeryLightlyWet),
  trackConditions("drying", "mostly-dry", "Mostly Dry", TrackWetness.MostlyDry),
  trackConditions("drying", "dry", "Dry", TrackWetness.Dry),

  // ── Lap Time ──
  // `lap.completed` transitions where `isBest` is true (issue #555), read to
  // the thousandth in the compact form since #1688. Clip scope is the clock
  // phrases 1:00–10:59 (seconds 0–59 under a minute) and thousandths 000–999 —
  // a lap of 11 minutes or more has no clock clip, so its whole line aborts
  // at expansion (good for verifying the ceiling). Same-family preempt works
  // between two shortcuts fired in quick succession.
  {
    id: "lap-best-1m-03s",
    category: "Lap Time",
    label: "Best Lap 1:03.450",
    description:
      'New PB with a prior best — engineer says "That was your best lap yet. One oh three point four five." (the trailing zero is left off)',
    event: "lap.completed",
    data: {
      lap: 5,
      lapTime: 63.45,
      isBest: true,
      isFirstValid: false,
      bestLapTime: 63.45,
      previousBestLapTime: 64.1,
      sessionType: "race",
    },
  },
  {
    id: "lap-best-1m-23s",
    category: "Lap Time",
    label: "Best Lap 1:23.456",
    description:
      'Mid-range PB, all three thousandths — "That was your best lap yet. One twenty three point four five six."',
    event: "lap.completed",
    data: {
      lap: 5,
      lapTime: 83.456,
      isBest: true,
      isFirstValid: false,
      bestLapTime: 83.456,
      previousBestLapTime: 85.012,
      sessionType: "race",
    },
  },
  {
    id: "lap-best-sub-minute",
    category: "Lap Time",
    label: "Best Lap 0:34.812",
    description:
      'Sub-1-minute new PB — the time starts with the seconds ("That was your best lap yet. Thirty four point eight one two.")',
    event: "lap.completed",
    data: {
      lap: 5,
      lapTime: 34.812,
      isBest: true,
      isFirstValid: false,
      bestLapTime: 34.812,
      previousBestLapTime: 35.5,
      sessionType: "race",
    },
  },
  {
    id: "lap-best-carry",
    category: "Lap Time",
    label: "Best Lap 59.9996 (carry to 1:00.000)",
    description:
      "Rounds up across the minute — 59.9996 s reads as one minute, zero seconds, zero thousandths, not sixty seconds.",
    event: "lap.completed",
    data: {
      lap: 5,
      lapTime: 59.9996,
      isBest: true,
      isFirstValid: false,
      bestLapTime: 59.9996,
      previousBestLapTime: 60.5,
      sessionType: "race",
    },
  },
  {
    id: "lap-first-valid-2m-07s",
    category: "Lap Time",
    label: "First Valid Lap 2:07.007",
    description:
      'Driver\'s first valid lap of the session — engineer uses the "That lap was" intro instead of "best lap yet".',
    event: "lap.completed",
    data: {
      lap: 1,
      lapTime: 127.007,
      isBest: true,
      isFirstValid: true,
      bestLapTime: 127.007,
      sessionType: "race",
    },
  },
  {
    id: "lap-best-boundary-10m-59s",
    category: "Lap Time",
    label: "Best Lap 10:59.999 (top boundary)",
    description:
      "Top of the current clip range — minutes=10, seconds=59, thousandths=999. Verifies the upper boundary is speakable.",
    event: "lap.completed",
    data: {
      lap: 3,
      lapTime: 659.999,
      isBest: true,
      isFirstValid: false,
      bestLapTime: 659.999,
      previousBestLapTime: 662.4,
      sessionType: "race",
    },
  },
  {
    id: "lap-out-of-scope",
    category: "Lap Time",
    label: "Best Lap 11:05.500 (out of scope)",
    description:
      "An 11-minute lap has no lap-time-clock clip (they stop at 10:59), so the whole line aborts at expansion and no audio plays — not even the intro. Use this to verify the ceiling still silences over-long laps.",
    event: "lap.completed",
    data: {
      lap: 5,
      lapTime: 665.5,
      isBest: true,
      isFirstValid: false,
      bestLapTime: 665.5,
      previousBestLapTime: 670.0,
      sessionType: "race",
    },
  },

  {
    id: "lap-every",
    category: "Lap Time",
    label: "Every lap 1:45.237",
    description:
      'A plain non-best practice lap — the every-lap call reads the time to the thousandth ("One forty five point two three seven") when its opt-in is on.',
    event: "lap.completed",
    data: {
      lap: 6,
      lapTime: 105.237,
      isBest: false,
      isFirstValid: false,
      bestLapTime: 98.5,
      sessionType: "practice",
    },
  },
  {
    id: "lap-every-sub-minute",
    category: "Lap Time",
    label: "Every lap under a minute 58.041",
    description: "A non-best practice lap under a minute — the every-lap call reads it without a minute part.",
    event: "lap.completed",
    data: {
      lap: 6,
      lapTime: 58.041,
      isBest: false,
      isFirstValid: false,
      bestLapTime: 98.5,
      sessionType: "practice",
    },
  },
  {
    id: "lap-out-lap-silent",
    category: "Lap Time",
    label: "Out lap — silent",
    description: "An out lap (isOutLap) — the every-lap call stays SILENT; silence is the pass.",
    event: "lap.completed",
    data: {
      lap: 6,
      lapTime: 112.6,
      isBest: false,
      isFirstValid: false,
      bestLapTime: 98.5,
      sessionType: "practice",
      isOutLap: true,
    },
  },
  {
    id: "lap-refused-silent",
    category: "Lap Time",
    label: "Refused lap — silent",
    description:
      "A race lap the sim did not count (issue #1582: iRacing wrote no time, so the payload has none) — neither the best-lap nor the every-lap call speaks; silence is the pass.",
    event: "lap.completed",
    data: {
      lap: 7,
      isBest: false,
      isFirstValid: false,
      lapIsValid: false,
      bestLapTime: 98.5,
      previousBestLapTime: 98.5,
      sessionType: "race",
    },
  },

  // ── Fastest Lap ──
  // `fastestLap.set` in a race (issue #1571): one button per `fastestLap.holder` key.
  // The positions in the payload select the key (no live read in the harness).
  fastestLapShortcut(
    "yours",
    "Yours",
    'The player sets the fastest lap of the race on lap 5, with its paired lap.completed (best lap AND fastest lap of the race) — only "That\'s the fastest lap of the race" plays, no best-lap line.',
    {
      carIdx: 0,
      isPlayer: true,
      lap: 5,
      previous: { carIdx: 7, lapTime: 85.012, isPlayer: false, carNumber: "7" },
      position: 4,
      playerPosition: 4,
      playerLapsCompleted: 5,
    },
    [playerFastestLapCompleted(5)],
  ),
  fastestLapShortcut(
    "taken",
    "Taken from you",
    "Car 5 beats the player's own record — the engineer says it took the fastest lap from you.",
    {
      carIdx: 5,
      isPlayer: false,
      lap: 5,
      carNumber: "5",
      previous: { carIdx: 0, lapTime: 84.937, isPlayer: true },
      position: 6,
      playerPosition: 4,
    },
  ),
  fastestLapShortcut(
    "taken-named",
    "Taken from you, by name",
    "Chris in car 19 beats the player's own record. Apply the race session preset first: it names the driver of the car.",
    {
      carIdx: 3,
      isPlayer: false,
      lap: 5,
      carNumber: "19",
      previous: { carIdx: 0, lapTime: 84.937, isPlayer: true },
      position: 6,
      playerPosition: 4,
    },
  ),
  fastestLapShortcut(
    "leader",
    "Leader",
    "The race leader (P1, car 5) sets it while the player runs P4 — the leader line.",
    { carIdx: 5, isPlayer: false, lap: 5, carNumber: "5", position: 1, playerPosition: 4 },
  ),
  fastestLapShortcut(
    "ahead",
    "Car ahead",
    "The car in front (P3, car 5) sets it while the player runs P4 — the car-ahead line, with a gap clause when the gap is speakable.",
    { carIdx: 5, isPlayer: false, lap: 5, carNumber: "5", position: 3, playerPosition: 4 },
  ),
  fastestLapShortcut(
    "behind",
    "Car behind",
    "The car behind (P5, car 5) sets it while the player runs P4 — the car-behind line, with a gap clause when the gap is speakable.",
    { carIdx: 5, isPlayer: false, lap: 5, carNumber: "5", position: 5, playerPosition: 4 },
  ),
  fastestLapShortcut(
    "other",
    "Other car",
    "Car 5 in P6 sets it while the player runs P2 — named by car number and position.",
    { carIdx: 5, isPlayer: false, lap: 5, carNumber: "5", position: 6, playerPosition: 2 },
  ),
  fastestLapShortcut(
    "other-named",
    "Other car, by name",
    "Chris in car 19, in P6, sets it while the player runs P2. Apply the race session preset first: it names the driver of the car.",
    { carIdx: 3, isPlayer: false, lap: 5, carNumber: "19", position: 6, playerPosition: 2 },
  ),
  fastestLapShortcut(
    "grace",
    "Yours in the grace",
    'The player sets it on lap 2, inside the grace — the fastest-lap line stays silent and the paired lap.completed hands the lap to the best-lap call: "That was your best lap yet." The positive control for Yours.',
    { carIdx: 0, isPlayer: true, lap: 2, position: 4, playerPosition: 4, playerLapsCompleted: 2 },
    [playerFastestLapCompleted(2)],
  ),

  // ── Position ──
  // `lap.completed` transitions where the position changed (issue #566).
  // Reuses the same bus event as Lap Time — both scenarios subscribe and fire
  // off the same payload. All shortcuts here use `sessionType: "qualifying"`
  // because the position family is qualifying-only — the standings phrasings
  // ("That puts us to P5", "on pole") don't fit race semantics. See the
  // race-silent / practice-silent shortcuts at the end to validate the gate.
  // The lap-time block above sets `isBest: true` so the engineer announces
  // the time first; these set `isBest: false` so ONLY the position scenario
  // fires (clearer for harness QA). Set `isBest: true` in one of these to
  // audit cross-family ordering.
  inCarOnTrack({
    id: "position-improved",
    category: "Position",
    label: "Improved 5 → 3",
    description: 'Driver moved up two spots — engineer says "That puts us to pee three."',
    event: "lap.completed",
    data: {
      lap: 5,
      lapTime: 84.2,
      isBest: false,
      isFirstValid: false,
      sessionType: "qualifying",
      position: 3,
      previousPosition: 5,
      classPosition: 3,
      previousClassPosition: 5,
      isMultiClass: false,
    },
  }),
  inCarOnTrack({
    id: "position-worsened",
    category: "Position",
    label: "Worsened 3 → 5",
    description: 'Driver dropped two spots — engineer says "We\'re currently pee five."',
    event: "lap.completed",
    data: {
      lap: 5,
      lapTime: 84.2,
      isBest: false,
      isFirstValid: false,
      sessionType: "qualifying",
      position: 5,
      previousPosition: 3,
      classPosition: 5,
      previousClassPosition: 3,
      isMultiClass: false,
    },
  }),
  inCarOnTrack({
    id: "position-first-fix",
    category: "Position",
    label: "First Valid Lap P1",
    description:
      'Driver\'s first valid lap of the session with no previous position — engineer uses the "better" intro: "That puts us to pee one."',
    event: "lap.completed",
    data: {
      lap: 1,
      lapTime: 84.2,
      isBest: true,
      isFirstValid: true,
      sessionType: "qualifying",
      position: 1,
      classPosition: 1,
      isMultiClass: false,
    },
  }),
  inCarOnTrack({
    id: "position-pole-qualifying",
    category: "Position",
    label: "Qualifying P1 (pole)",
    description:
      'Improvement to P1 in qualifying — engineer says the self-contained pole line: "That puts us on pole." (no number).',
    event: "lap.completed",
    data: {
      lap: 3,
      lapTime: 49.5,
      isBest: true,
      isFirstValid: false,
      sessionType: "qualifying",
      position: 1,
      previousPosition: 2,
      classPosition: 1,
      previousClassPosition: 2,
      isMultiClass: false,
    },
  }),
  inCarOnTrack({
    id: "position-holding-pole",
    category: "Position",
    label: "Holding P1 (qualifying, slow lap)",
    description:
      'Already on pole on a slow lap — pole line does NOT repeat. Falls through to the status line: "We\'re currently pee one."',
    event: "lap.completed",
    data: {
      lap: 4,
      lapTime: 51.0,
      isBest: false,
      isFirstValid: false,
      sessionType: "qualifying",
      position: 1,
      previousPosition: 1,
      classPosition: 1,
      previousClassPosition: 1,
      isMultiClass: false,
    },
  }),
  inCarOnTrack({
    id: "position-unchanged-non-pb",
    category: "Position",
    label: "Unchanged P5 (non-PB lap)",
    description:
      'Position did not change AND the lap was not a PB — engineer fires the status line "We\'re currently pee five."',
    event: "lap.completed",
    data: {
      lap: 5,
      lapTime: 84.2,
      isBest: false,
      isFirstValid: false,
      sessionType: "qualifying",
      position: 5,
      previousPosition: 5,
      classPosition: 5,
      previousClassPosition: 5,
      isMultiClass: false,
    },
  }),
  {
    id: "position-unchanged-pb",
    category: "Position",
    label: "Unchanged P5 (PB lap)",
    description:
      "Position did not change AND the lap was a PB — scenario stays silent because lap-time-best already narrates the lap.",
    event: "lap.completed",
    data: {
      lap: 5,
      lapTime: 84.2,
      isBest: true,
      isFirstValid: false,
      sessionType: "qualifying",
      position: 5,
      previousPosition: 5,
      classPosition: 5,
      previousClassPosition: 5,
      isMultiClass: false,
    },
  },
  inCarOnTrack({
    id: "position-multi-class",
    category: "Position",
    label: "Multi-class P12 (class P3 → P2)",
    description:
      'Multi-class qualifying — overall P12, but class position improved P3 → P2. Engineer says "That puts us to pee two" (the class number, not the overall).',
    event: "lap.completed",
    data: {
      lap: 5,
      lapTime: 84.2,
      isBest: false,
      isFirstValid: false,
      sessionType: "qualifying",
      position: 12,
      previousPosition: 12,
      classPosition: 2,
      previousClassPosition: 3,
      isMultiClass: true,
    },
  }),
  inCarOnTrack({
    id: "position-out-of-scope",
    category: "Position",
    label: "P65 (out of scope)",
    description:
      "No position-number clip exists for P65 (the default voice ships 1..64), so the callout aborts at expansion (issues #835/#836) — no audio plays.",
    event: "lap.completed",
    data: {
      lap: 5,
      lapTime: 84.2,
      isBest: false,
      isFirstValid: false,
      sessionType: "qualifying",
      position: 65,
      previousPosition: 70,
      classPosition: 65,
      previousClassPosition: 70,
      isMultiClass: false,
    },
  }),
  inRaceOrder(racePositionListenMs(), {
    id: "position-race-improved",
    category: "Position",
    label: "Improved in Race",
    description:
      'Race lap with an improvement P5 → P3. Engineer says "We\'re currently pee three." Issue #569 enabled the family in race for real changes; race always uses the "currently" intro (never "that puts us to") because race standings don\'t follow from lap times.',
    event: "lap.completed",
    data: {
      lap: 5,
      lapTime: 84.2,
      isBest: false,
      isFirstValid: false,
      sessionType: "race",
      position: 3,
      previousPosition: 5,
      classPosition: 3,
      previousClassPosition: 5,
      isMultiClass: false,
      lapsSincePositionChange: 0,
    },
  }),
  {
    id: "position-race-hold-silent",
    category: "Position",
    label: "Hold in Race (silent — race-status owns hold)",
    description:
      "Race lap with no change on a non-PB lap. Position-change stays silent — the every-3-laps race-status callout owns hold-position updates per #569. Verifies the race-specific suppression in positionChangeIsAnnounceable.",
    event: "lap.completed",
    data: {
      lap: 5,
      lapTime: 84.2,
      isBest: false,
      isFirstValid: false,
      sessionType: "race",
      position: 5,
      previousPosition: 5,
      classPosition: 5,
      previousClassPosition: 5,
      isMultiClass: false,
      lapsSincePositionChange: 1,
    },
  },
  {
    id: "position-practice-silent",
    category: "Position",
    label: "Improved in Practice (silent)",
    description: "Practice sessions don't fire position callouts — verifies the session-type gate.",
    event: "lap.completed",
    data: {
      lap: 5,
      lapTime: 84.2,
      isBest: false,
      isFirstValid: false,
      sessionType: "practice",
      position: 3,
      previousPosition: 5,
      classPosition: 3,
      previousClassPosition: 5,
      isMultiClass: false,
    },
  },
  // Invalid-lap prefix (issue #572). When iRacing did not count the lap just
  // completed, the position scenario prepends "That lap didn't count." and
  // forces the worse-framing intro — no pole, no "better" branch. Each
  // shortcut is the refused `lap.completed` iRacing's translator emits
  // (issue #1582): `lapIsValid: false` and no lap time, so the invalid branch
  // fires regardless of position delta.
  inCarOnTrack({
    id: "position-invalid-first-lap",
    category: "Position",
    label: "Invalid first lap, no position",
    description:
      'A refused first qualifying lap, which leaves no position — engineer says "That lap didn\'t count." alone (issue #1582).',
    event: "lap.completed",
    data: {
      lap: 1,
      isBest: false,
      isFirstValid: false,
      sessionType: "qualifying",
      isMultiClass: false,
      lapIsValid: false,
    },
  }),
  inCarOnTrack({
    id: "position-invalid-unchanged",
    category: "Position",
    label: "Invalid lap, unchanged P5",
    description:
      "Invalid lap with unchanged position — engineer says \"That lap didn't count. We're currently pee five.\" Verifies the prefix lands on the status-update path.",
    event: "lap.completed",
    data: {
      lap: 5,
      isBest: false,
      isFirstValid: false,
      sessionType: "qualifying",
      position: 5,
      previousPosition: 5,
      classPosition: 5,
      previousClassPosition: 5,
      isMultiClass: false,
      lapIsValid: false,
    },
  }),
  inCarOnTrack({
    id: "position-invalid-worsened",
    category: "Position",
    label: "Invalid lap, worsened 3 → 5",
    description:
      "Invalid lap with worsened position — engineer says \"That lap didn't count. We're currently pee five.\" Verifies the prefix lands on the worsened path.",
    event: "lap.completed",
    data: {
      lap: 5,
      isBest: false,
      isFirstValid: false,
      sessionType: "qualifying",
      position: 5,
      previousPosition: 3,
      classPosition: 5,
      previousClassPosition: 3,
      isMultiClass: false,
      lapIsValid: false,
    },
  }),
  inCarOnTrack({
    id: "position-invalid-improved-on-paper",
    category: "Position",
    label: "Invalid lap, improved on paper 5 → 3",
    description:
      'Invalid lap with standings shifted from others\' laps — engineer still uses worse framing: "That lap didn\'t count. We\'re currently pee three." Verifies the invalid branch beats the "better" framing.',
    event: "lap.completed",
    data: {
      lap: 5,
      isBest: false,
      isFirstValid: false,
      sessionType: "qualifying",
      position: 3,
      previousPosition: 5,
      classPosition: 3,
      previousClassPosition: 5,
      isMultiClass: false,
      lapIsValid: false,
    },
  }),
  // Places gained or lost in the player's own pit visit (issue #1756). The event
  // is the translator's reading once the order has settled after the rejoin,
  // published here past the translator. Each button puts the car on track
  // first, since the line is silent on pit road and out of the car (#1722),
  // then seeds a race order with the player at the payload's `position`
  // (`pitStopRaceOrder`): the line says the LIVE position, and the harness's
  // own telemetry ranks nobody. The teardown keeps that order through the
  // line's queue wait and then deletes it. The changed-nothing button carries
  // the same setup, so its silence is the no-change rule's and not missing
  // data. All five refuse to start while the mock SDK is disconnected: a
  // disconnected translator takes no tick, so the seeded order would never
  // reach the line; and without the race presets' roster
  // (`race-preset-roster`), which the order is indexed for (#1952).
  inCarOnTrack({
    id: "position-pit-visit-lost-one",
    category: "Position",
    label: "Pit stop lost one (5 → 6)",
    description:
      'The race order settled after a pit stop that cost one place, P5 → P6 — engineer says "We lost a position during the pit. We\'re currently pee six." with the live position, which the button seeds as P6. Needs the "race" or "race-oval" session preset, as the order is indexed for their roster, and the mock SDK CONNECTED.',
    event: "position.pitVisitSettled",
    data: pitVisit(1, 5, 6),
    requires: ["race-preset-roster", "sdk-connected"],
    telemetrySequence: [pitStopRaceOrderStep(6)],
    teardownSequence: PIT_STOP_TEARDOWN,
  }),
  inCarOnTrack({
    id: "position-pit-visit-lost-three",
    category: "Position",
    label: "Pit stop lost three (5 → 8)",
    description:
      'The race order settled after a pit stop that cost three places, P5 → P8 — engineer says "We lost positions during the pit. We\'re currently pee eight." with the live position, which the button seeds as P8. Needs the "race" or "race-oval" session preset, as the order is indexed for their roster, and the mock SDK CONNECTED.',
    event: "position.pitVisitSettled",
    data: pitVisit(3, 5, 8),
    requires: ["race-preset-roster", "sdk-connected"],
    telemetrySequence: [pitStopRaceOrderStep(8)],
    teardownSequence: PIT_STOP_TEARDOWN,
  }),
  inCarOnTrack({
    id: "position-pit-visit-gained-one",
    category: "Position",
    label: "Pit stop gained one (6 → 5)",
    description:
      'The race order settled after a pit stop that gained one place, P6 → P5 — engineer says "We gained a position during the pit. We\'re currently pee five." with the live position, which the button seeds as P5. Needs the "race" or "race-oval" session preset, as the order is indexed for their roster, and the mock SDK CONNECTED.',
    event: "position.pitVisitSettled",
    data: pitVisit(-1, 6, 5),
    requires: ["race-preset-roster", "sdk-connected"],
    telemetrySequence: [pitStopRaceOrderStep(5)],
    teardownSequence: PIT_STOP_TEARDOWN,
  }),
  inCarOnTrack({
    id: "position-pit-visit-gained-two",
    category: "Position",
    label: "Pit stop gained two (7 → 5)",
    description:
      'The race order settled after a pit stop that gained two places, P7 → P5 — engineer says "We gained positions during the pit. We\'re currently pee five." with the live position, which the button seeds as P5. Needs the "race" or "race-oval" session preset, as the order is indexed for their roster, and the mock SDK CONNECTED.',
    event: "position.pitVisitSettled",
    data: pitVisit(-2, 7, 5),
    requires: ["race-preset-roster", "sdk-connected"],
    telemetrySequence: [pitStopRaceOrderStep(5)],
    teardownSequence: PIT_STOP_TEARDOWN,
  }),
  inCarOnTrack({
    id: "position-pit-visit-level",
    category: "Position",
    label: "Pit stop changed nothing (5 → 5)",
    description:
      'The race order settled after a pit stop that changed no places, P5 → P5, with every car behind followed — engineer says "We didn\'t lose any positions during the pit. We\'re currently pee five." with the live position, which the button seeds as P5. Needs the "race" or "race-oval" session preset, as the order is indexed for their roster, and the mock SDK CONNECTED.',
    event: "position.pitVisitSettled",
    data: pitVisit(0, 5, 5),
    requires: ["race-preset-roster", "sdk-connected"],
    telemetrySequence: [pitStopRaceOrderStep(5)],
    teardownSequence: PIT_STOP_TEARDOWN,
  }),
  inCarOnTrack({
    id: "position-pit-visit-uncounted-silent",
    category: "Position",
    label: "Pit stop, one car not followed (silent)",
    description:
      'The race order settled after a pit stop that changed no places, P5 → P5, but one car behind could not be followed, as after a replay watched during the stop — he can\'t be sure, so nothing is said, though the button seeds the live position as P5 so the line would have a number. Needs the "race" or "race-oval" session preset, as the order is indexed for their roster, and the mock SDK CONNECTED.',
    event: "position.pitVisitSettled",
    data: pitVisit(0, 5, 5, { carsBehindUncounted: 1 }),
    requires: ["race-preset-roster", "sdk-connected"],
    telemetrySequence: [pitStopRaceOrderStep(5)],
    teardownSequence: PIT_STOP_TEARDOWN,
  }),
  inCarOnTrack({
    id: "position-pit-visit-nobody-behind-silent",
    category: "Position",
    label: "Pit stop from last place (silent)",
    description:
      'The race order settled after a pit stop from last place, P5 → P5 with nobody behind — there was no place to lose, so nothing is said, though the button seeds the live position as P5 so the line would have a number. Needs the "race" or "race-oval" session preset, as the order is indexed for their roster, and the mock SDK CONNECTED.',
    event: "position.pitVisitSettled",
    data: pitVisit(0, 5, 5, { carsBehindCounted: 0 }),
    requires: ["race-preset-roster", "sdk-connected"],
    telemetrySequence: [pitStopRaceOrderStep(5)],
    teardownSequence: PIT_STOP_TEARDOWN,
  }),
  // Race-status (issue #569). Fires when lapsSincePositionChange > 0 && % 3 === 0
  // in a race session. Each shortcut sets the cadence-hit value directly so the
  // scenario reads as if the diff had anchored or reset position several laps
  // back. Both speaking buttons seed the live position the line says
  // (`inRaceOrder`, #1952): the payload decides only that an update is due.
  inRaceOrder(raceStatusListenMs(), {
    id: "race-status-cadence-hit",
    category: "Race",
    label: "Status update (P5 on lap 7)",
    description:
      'Race session, P5 held for 3 laps since last change. Engineer says "We\'re currently pee five." Fires the every-3-laps cadence.',
    event: "lap.completed",
    data: {
      lap: 7,
      lapTime: 84.2,
      isBest: false,
      isFirstValid: false,
      sessionType: "race",
      position: 5,
      previousPosition: 5,
      classPosition: 5,
      previousClassPosition: 5,
      isMultiClass: false,
      lapsSincePositionChange: 3,
    },
  }),
  inRaceOrder(raceStatusListenMs(), {
    id: "race-status-leader",
    category: "Race",
    label: "Leader status (P1 on lap 6)",
    description:
      'Race leader at the every-3 cadence. Engineer says "We\'re still leading the race. Keep it up." (single self-contained clip — no number).',
    event: "lap.completed",
    data: {
      lap: 6,
      lapTime: 83.5,
      isBest: false,
      isFirstValid: false,
      sessionType: "race",
      position: 1,
      previousPosition: 1,
      classPosition: 1,
      previousClassPosition: 1,
      isMultiClass: false,
      lapsSincePositionChange: 3,
    },
  }),
  {
    id: "race-status-silent-not-cadence",
    category: "Race",
    label: "Not on cadence (silent)",
    description: "Race session, 2 laps since change (not a multiple of 3). where: short-circuits — no audio plays.",
    event: "lap.completed",
    data: {
      lap: 6,
      lapTime: 84.2,
      isBest: false,
      isFirstValid: false,
      sessionType: "race",
      position: 5,
      previousPosition: 5,
      classPosition: 5,
      previousClassPosition: 5,
      isMultiClass: false,
      lapsSincePositionChange: 2,
    },
  },
  inCarOnTrack({
    id: "race-status-silent-qualifying",
    category: "Race",
    label: "Qualifying (silent)",
    description:
      "Qualifying sessions don't fire race-status — the position family from #566 handles qualifying. Verifies the session-type gate.",
    event: "lap.completed",
    data: {
      lap: 6,
      lapTime: 84.2,
      isBest: false,
      isFirstValid: false,
      sessionType: "qualifying",
      position: 5,
      previousPosition: 5,
      classPosition: 5,
      previousClassPosition: 5,
      isMultiClass: false,
      lapsSincePositionChange: 3,
    },
  }),
  // Race-end (issue #569). Fires off race.finished directly — the bus event
  // carries the final positions; the plugin caches it and composes with the
  // PI driver-name pick before the scenario speaks.
  {
    id: "race-end-won",
    category: "Race",
    label: "Race over — P1 (we won!)",
    description:
      'Race finished, P1. Engineer says "<Name>, we won! We won! Well done. Amazing job. You deserved this win."',
    event: "race.finished",
    data: { position: 1, classPosition: 1, isMultiClass: false },
  },
  {
    id: "race-end-second",
    category: "Race",
    label: "Race over — P2 (second place)",
    description: 'Race finished, P2. Engineer says "<Name>, that\'s second place. Very well done."',
    event: "race.finished",
    data: { position: 2, classPosition: 2, isMultiClass: false },
  },
  {
    id: "race-end-third",
    category: "Race",
    label: "Race over — P3 (podium)",
    description: 'Race finished, P3. Engineer says "<Name>, we made it to the podium. We\'re third. Well done."',
    event: "race.finished",
    data: { position: 3, classPosition: 3, isMultiClass: false },
  },
  {
    id: "race-end-mid-pack",
    category: "Race",
    label: "Race over — P9 (mid-pack)",
    description:
      'Race finished, P9. Engineer says "<Name>, the race is over. The final result for us is pee nine." Tests the composed P4+ readout.',
    event: "race.finished",
    data: { position: 9, classPosition: 9, isMultiClass: false },
  },
  {
    id: "race-end-multi-class-class-win",
    category: "Race",
    label: "Race over — multi-class P15 / class P1",
    description:
      'Multi-class race finish — overall P15 but class winner. Engineer says "<Name>, we won!" (class wins narrate as a win, same rule as #566).',
    event: "race.finished",
    data: { position: 15, classPosition: 1, isMultiClass: true },
  },
  // Start review (issue #1925): the settled-start grade bands, one button each.
  startReview({
    id: "start-review-gained-many",
    category: "Race",
    label: "Start review: gained many (+6, P12 → P6)",
    description: "The start settled six places up, P12 to P6. Engineer reviews the start in the top grade.",
    event: "position.startSettled",
    data: { places: 6, previousPosition: 12, position: 6, isMultiClass: false, lapsAfterThis: 14 },
  }),
  startReview({
    id: "start-review-gained-several",
    category: "Race",
    label: "Start review: gained several (+3, P10 → P7)",
    description: "The start settled three places up, P10 to P7.",
    event: "position.startSettled",
    data: { places: 3, previousPosition: 10, position: 7, isMultiClass: false, lapsAfterThis: 14 },
  }),
  startReview({
    id: "start-review-gained-some",
    category: "Race",
    label: "Start review: gained some (+1, P9 → P8)",
    description: "The start settled one place up, P9 to P8.",
    event: "position.startSettled",
    data: { places: 1, previousPosition: 9, position: 8, isMultiClass: false, lapsAfterThis: 14 },
  }),
  startReview({
    id: "start-review-held",
    category: "Race",
    label: "Start review: held (0, P8 → P8)",
    description: "The start settled where the car began, P8.",
    event: "position.startSettled",
    data: { places: 0, previousPosition: 8, position: 8, isMultiClass: false, lapsAfterThis: 14 },
  }),
  startReview({
    id: "start-review-held-pole",
    category: "Race",
    label: "Start review: held from pole (0, P1 → P1)",
    description: "The start settled with the car still on pole, P1.",
    event: "position.startSettled",
    data: { places: 0, previousPosition: 1, position: 1, isMultiClass: false, lapsAfterThis: 14 },
  }),
  startReview({
    id: "start-review-lost-some",
    category: "Race",
    label: "Start review: lost some (−1, P7 → P8)",
    description: "The start settled one place down, P7 to P8.",
    event: "position.startSettled",
    data: { places: -1, previousPosition: 7, position: 8, isMultiClass: false, lapsAfterThis: 14 },
  }),
  startReview({
    id: "start-review-lost-many",
    category: "Race",
    label: "Start review: lost many (−4, P6 → P10, 40 laps left)",
    description: "The start settled four places down, P6 to P10, with 40 laps after this one: the plenty-of-race tail.",
    event: "position.startSettled",
    data: { places: -4, previousPosition: 6, position: 10, isMultiClass: false, lapsAfterThis: 40 },
  }),
  startReview({
    id: "start-review-lost-counted",
    category: "Race",
    label: "Start review: lost, 19 laps left (−2, P5 → P7)",
    description: "The start settled two places down, P5 to P7, with 19 laps after this one: the counted tail.",
    event: "position.startSettled",
    data: { places: -2, previousPosition: 5, position: 7, isMultiClass: false, lapsAfterThis: 19 },
  }),
  startReview({
    id: "start-review-lost-timed",
    category: "Race",
    label: "Start review: lost, timed race (−3, P4 → P7)",
    description: "The start settled three places down, P4 to P7, in a timed race: no laps-after count.",
    event: "position.startSettled",
    data: { places: -3, previousPosition: 4, position: 7, isMultiClass: false, lapsAfterThis: null },
  }),

  // Leaving the live view (issue #1759): a replay opened or the driver out of
  // the car empties the Voice bus of what was waiting, except a finished
  // result. Each button plays a best lap with a second line queued behind it,
  // then leaves the live view while the lap time plays; `live-view-heard.test.ts`
  // pins what is heard.
  {
    id: "live-view-exit-drops-queued",
    category: "Live View",
    label: "Queued line dropped on leaving the car",
    description:
      'A best lap plays — "That was your best lap yet. One twenty three point four five six." — with "The car ahead is pitting." queued behind it, then the live view is left while the lap time plays (replay mode on, as opening a replay or climbing out of the car reads). Expect the lap time to finish and the pit call never to play. Needs the mock SDK CONNECTED: a disconnected translator never sees the exit, and the queued line then plays.',
    requires: ["sdk-connected"],
    telemetrySequence: LIVE_VIEW_ON,
    precedingEvents: [LIVE_VIEW_LAP_TIME],
    event: "opponentPit.entered",
    data: { relation: "ahead", carIdx: 11, position: 4 },
    teardownSequence: LEAVE_LIVE_VIEW_TEARDOWN,
  },
  {
    id: "live-view-exit-keeps-race-result",
    category: "Live View",
    label: "Race result kept on leaving the car",
    description:
      "The last lap's best time plays with the race result queued behind it, then the live view is left while the lap time plays. Expect the lap time, then \"<Name>, that's second place. Very well done.\" — a finished result survives the exit. Needs the mock SDK CONNECTED.",
    requires: ["sdk-connected"],
    telemetrySequence: LIVE_VIEW_ON,
    precedingEvents: [LIVE_VIEW_LAP_TIME],
    event: "race.finished",
    data: { position: 2, classPosition: 2, isMultiClass: false },
    teardownSequence: LEAVE_LIVE_VIEW_TEARDOWN,
  },

  // Race start (issue #568). Each shortcut publishes `session.changed` AND
  // carries a `raceStartSnapshot` the UI pushes to `/api/race-start/snapshot`
  // first — so the scenario's resolver returns the intended grid position at
  // fire time (the production translator reads it from `QualifyResultsInfo`,
  // not from the event payload). The scenario still gates on
  // `isRaceSession(getSessionClass())`, so set the session type to a race session
  // (via the session picker / a race preset) for these to fire. Each variant
  // exercises a distinct position clause; the 3 s `triggerDelay` applies, and
  // the conditions-unknown variant also waits out the 10 s `settle` (#1284).
  raceStart(
    "p1",
    "Race start — P1 (pole)",
    1,
    'Pole start. Engineer says "Time to race. <Name>, we\'re starting from pole, well done. <conditions>."',
  ),
  raceStart(
    "p5",
    "Race start — P5",
    5,
    'Composed position clause. Engineer says "Time to race. <Name>, qualifying put us to P 5. <conditions>."',
  ),
  raceStart(
    "p30",
    "Race start — P30",
    30,
    'Mid-pack composed clause. Engineer says "Time to race. <Name>, qualifying put us to P 30. <conditions>."',
  ),
  raceStart(
    "p65",
    "Race start — P65 (out of range)",
    65,
    "No position-number clip exists for P65, so the optional position clause skips (issue #836); greeting + conditions still play.",
  ),
  raceStart(
    "no-position",
    "Race start — no position",
    undefined,
    "Grid position unavailable (QualifyResultsInfo miss). Position clause skipped; greeting + conditions still play.",
  ),
  raceStart(
    "conditions-unknown",
    "Race start — conditions unknown",
    5,
    'iRacing has not reported the track wetness or the temperatures (issue #1284). The brief waits for them and, after 10 s, speaks without them: "Time to race. <Name>, qualifying put us to P 5. Track conditions are still unknown."',
    0,
    { trackTemp: null, airTemp: null, wetness: null },
  ),

  // Fresh-connect variants (issue #871). The translator's mid-session connect
  // synthesis marks itself with `from: -1`; the race-start `where:` rejects it
  // when the race is already underway (SessionState Racing / post-race) and
  // still briefs on the pre-green grid. The gate reads the event envelope's
  // telemetry, which `/api/bus/publish` fills from the live mock state — so
  // apply the named telemetry preset BEFORE clicking. Like every Race Start
  // shortcut, the scenario also gates on `isRaceSession(getSessionClass())`, so a
  // race session preset must be active or the where: rejects before the #871
  // gate is ever reached.
  raceStart(
    "fresh-connect-grid",
    "Fresh connect — pre-green grid (briefs)",
    3,
    "Synthetic fresh-connect session.changed (from: -1) while the race hasn't gone green. Apply the race session preset AND the on-grid telemetry preset first (SessionState: Warmup) — the grid brief still plays (issue #871).",
    -1,
  ),
  raceStart(
    "fresh-connect-mid-race",
    "Fresh connect — mid-race (suppressed)",
    3,
    "Synthetic fresh-connect session.changed (from: -1) with the race underway. Apply the race session preset AND the hot-lap telemetry preset first (SessionState: Racing) — no brief plays (issue #871).",
    -1,
  ),

  // ── Overtakes (issue #574) ──
  // Fire the bus events directly so you hear/see the scenario without driving
  // `PlayerCarPosition` through `/api/telemetry` and waiting for the 3000 ms
  // hold + 10 m gap gates to settle. Same-family preempt: fire two in a row
  // to confirm the second cancels the first.
  atRacingSpeed({
    id: "overtake-gained-p5",
    category: "Overtakes",
    label: "Gained — now P5",
    description:
      'Player passed someone and held the new P5 for the sustainment window. Engineer says "Nice pass. That puts us to pee five."',
    event: "overtake.completed",
    data: {
      carIdx: 0,
      sustained: 3000,
      position: 5,
      previousPosition: 6,
      gapBehindMeters: 15,
      isLeader: false,
    },
  }),
  atRacingSpeed({
    id: "overtake-gained-leader",
    category: "Overtakes",
    label: "Gained the lead (P2 → P1)",
    description:
      "Player took P1. Engineer fires the dedicated leader line: \"Nice pass! We're now leading race. Let's keep it that way!\"",
    event: "overtake.completed",
    data: {
      carIdx: 0,
      sustained: 3000,
      position: 1,
      previousPosition: 2,
      gapBehindMeters: 15,
      isLeader: true,
    },
  }),
  atRacingSpeed({
    id: "overtake-lost-p5",
    category: "Overtakes",
    label: "Lost — now P5",
    description:
      "Player was passed and dropped from P4 to P5. Engineer says \"Come on... <name>, don't give up positions like that. We're now in pee five.\"",
    event: "overtake.lost",
    data: {
      carIdx: 0,
      sustained: 3000,
      position: 5,
      previousPosition: 4,
      gapAheadMeters: 15,
    },
  }),
  atRacingSpeed({
    id: "overtake-gained-multi-class",
    category: "Overtakes",
    label: "Gained — multi-class (class P3 → P2)",
    description:
      'Multi-class gain — overall P12 (unchanged) but class position improved P3 → P2. Engineer fires the dedicated P2 line on the CLASS position: "Nice pass! Up to second in class. The class lead is in our sights."',
    event: "overtake.completed",
    data: {
      carIdx: 0,
      sustained: 3000,
      position: 12,
      previousPosition: 12,
      classPosition: 2,
      previousClassPosition: 3,
      isMultiClass: true,
      gapBehindMeters: 15,
      isLeader: false,
    },
  }),
  atRacingSpeed({
    id: "overtake-gained-p2",
    category: "Overtakes",
    label: "Gained — P3 → P2 (podium line)",
    description:
      'Player took P2 (podium, always reacts). Engineer fires the dedicated P2 line: "Nice pass! We\'re up to second. The lead is in our sights." No follow-up readout (the line states the position).',
    event: "overtake.completed",
    data: {
      carIdx: 0,
      sustained: 3000,
      position: 2,
      previousPosition: 3,
      gapBehindMeters: 15,
      isLeader: false,
    },
  }),
  atRacingSpeed({
    id: "overtake-gained-p3",
    category: "Overtakes",
    label: "Gained — P4 → P3 (podium line)",
    description:
      "Player took P3 (podium, always reacts). Engineer fires the dedicated P3 line: \"Nice pass! That's the podium — we're third.\" No follow-up readout.",
    event: "overtake.completed",
    data: {
      carIdx: 0,
      sustained: 3000,
      position: 3,
      previousPosition: 4,
      gapBehindMeters: 15,
      isLeader: false,
    },
  }),
  // The next car ahead after a pass (issue #2239). Each button has a car of its
  // own, which no other button names, so none of them silences another.
  gainedWithCarAhead(
    { carIdx: 1, gapSeconds: 1.6 },
    {
      id: "overtake-next-ahead-close",
      label: "Gained, Adrian close ahead",
      description:
        '"Adrian ahead.", after "Nice pass." when that is said. On Car number: "Car ninety-nine ahead." Silent for two minutes after it.',
    },
  ),
  gainedWithCarAhead(
    { carIdx: 8, gapSeconds: 1.6 },
    {
      id: "overtake-next-ahead-numbered",
      label: "Gained, Greta close ahead",
      description:
        '"Car twenty-three ahead.", since no voice records Greta. After "Nice pass." when that is said. Silent for two minutes after it.',
    },
  ),
  gainedWithCarAhead(
    { carIdx: 6, gapSeconds: 4.2 },
    {
      id: "overtake-next-ahead-distant",
      label: "Gained, next car far ahead",
      description: 'Felix is 4.2 seconds ahead, too far to be called. At most "Nice pass." is heard.',
    },
  ),
  raceOnlyAtRacingSpeed({
    id: "briefing-cars-ahead-swap",
    category: "Overtakes",
    label: "Two cars ahead swap places",
    description:
      'Jonas is one place ahead, then Felix passes Jonas. You passed nobody, so no call after a pass. The briefing speaks once, "Jonas is ahead of us. …", and not about Felix, who comes within its thirty seconds.',
    precedingEvents: [{ event: "classNeighbor.offered", data: neighborAhead(11, "Jonas") }],
    event: "classNeighbor.offered",
    data: neighborAhead(6, "Felix"),
  }),
  gainedOnRetirement({
    id: "overtake-gained-retirement",
    category: "Overtakes",
    label: "Gained — retirement (readout only)",
    description:
      'A non-finished car ahead left the world (DNF / disconnect), promoting the player P14 → P13. `fromRetirement: true` suppresses the "Nice pass" reaction — only the position readout plays: "We\'re currently pee thirteen.", the live position, which the button seeds. Needs the "race" or "race-oval" session preset.',
    event: "overtake.completed",
    data: {
      carIdx: 0,
      sustained: 3000,
      position: 13,
      previousPosition: 14,
      isLeader: false,
      fromRetirement: true,
    },
  }),
  gainedOnRetirement({
    id: "overtake-gained-class-retirement",
    category: "Overtakes",
    label: "Gained in class — retirement (readout only)",
    description:
      'Multi-class: a same-class car ahead left the world or was towed, promoting the player class P6 → P5 (overall P15 → P14). `fromRetirement: true` suppresses the "Nice pass" reaction — only the position readout plays, and in a multi-class race it says the place in CLASS: "We\'re currently pee five." Needs the "race-multi-class" session preset.',
    event: "overtake.completed",
    data: {
      carIdx: 0,
      sustained: 3000,
      position: 14,
      previousPosition: 15,
      classPosition: 5,
      previousClassPosition: 6,
      isMultiClass: true,
      isLeader: false,
      fromRetirement: true,
    },
  }),
  // Places gained on pitted cars (issue #943): the translator publishes one
  // `position.pittedCarsPassed` per pass of the pits once the player is past
  // the pit lane, published here past the translator. The line reads no
  // overtake gate, only pit road and the car, so each button puts the car on
  // track first (`inCarOnTrack`), then seeds a race order with the player at
  // the payload's `position` (`pitStopRaceOrder`), as the pit-stop buttons do:
  // the line ends on the LIVE position, and the harness's own telemetry ranks
  // nobody. The teardown keeps that order through the pitted-cars line's own
  // queue wait (`pittedCarsListenMs`) and then deletes it. Both refuse to
  // start while the mock SDK is disconnected: a disconnected translator takes
  // no tick, so the seeded order would never reach the line; and without the
  // race presets' roster (`race-preset-roster`), which the order is indexed
  // for, as the start-review buttons do.
  inCarOnTrack({
    id: "overtake-pitted-car",
    category: "Overtakes",
    label: "Gained on a pitted car (P6 → P5)",
    description:
      'One place gained on a car in its pit box, P6 → P5, announced once past the pit lane — engineer says "We gained a position by passing a pitted car. We\'re currently pee five." with the live position, which the button seeds as P5. Needs the "race" or "race-oval" session preset: the order is indexed for their roster.',
    event: "position.pittedCarsPassed",
    data: { places: 1, previousPosition: 6, position: 5, isMultiClass: false },
    requires: ["race-preset-roster", "sdk-connected"],
    telemetrySequence: [pitStopRaceOrderStep(5)],
    teardownSequence: PITTED_CARS_TEARDOWN,
  }),
  inCarOnTrack({
    id: "overtake-pitted-cars",
    category: "Overtakes",
    label: "Gained on pitted cars (P8 → P5)",
    description:
      'Three places gained on cars in their pit boxes or the pit lane on one pass of the pits, P8 → P5 — engineer says "We gained positions by passing pitted cars. We\'re currently pee five." with the live position, which the button seeds as P5. Needs the "race" or "race-oval" session preset: the order is indexed for their roster.',
    event: "position.pittedCarsPassed",
    data: { places: 3, previousPosition: 8, position: 5, isMultiClass: false },
    requires: ["race-preset-roster", "sdk-connected"],
    telemetrySequence: [pitStopRaceOrderStep(5)],
    teardownSequence: PITTED_CARS_TEARDOWN,
  }),

  // ── Pit Box (issue #600) ──
  // Fire each count-in mark directly so you hear the clip without driving
  // LapDistPct toward DriverPitTrkPct through `/api/telemetry`. Same-family
  // preempt: fire two in a row to confirm the second cancels the first.
  {
    id: "pit-box-five",
    category: "Pit Box",
    label: "Five (120 m)",
    description: "Count-in mark fired at 120 m remaining to the pit box.",
    event: "pitBox.countdown",
    data: { mark: "five" },
  },
  {
    id: "pit-box-four",
    category: "Pit Box",
    label: "Four (100 m)",
    description: "Count-in mark fired at 100 m remaining to the pit box.",
    event: "pitBox.countdown",
    data: { mark: "four" },
  },
  {
    id: "pit-box-three",
    category: "Pit Box",
    label: "Three (80 m)",
    description: "Count-in mark fired at 80 m remaining to the pit box.",
    event: "pitBox.countdown",
    data: { mark: "three" },
  },
  {
    id: "pit-box-two",
    category: "Pit Box",
    label: "Two (60 m)",
    description: "Count-in mark fired at 60 m remaining to the pit box.",
    event: "pitBox.countdown",
    data: { mark: "two" },
  },
  {
    id: "pit-box-one",
    category: "Pit Box",
    label: "One (40 m)",
    description: "Count-in mark fired at 40 m remaining to the pit box.",
    event: "pitBox.countdown",
    data: { mark: "one" },
  },
  {
    id: "pit-box-pit-now",
    category: "Pit Box",
    label: "Pit now (20 m)",
    description: "Final count-in cue fired at 20 m remaining to the pit box.",
    event: "pitBox.countdown",
    data: { mark: "pit-now" },
  },

  // ── Corner names (issue #888) ──
  // Fire the event directly so you audition name clips without driving a
  // practice lap. Fire two in a row to confirm same-family preemption.
  {
    id: "corner-name-eau-rouge",
    category: "Corner Names",
    label: "Eau Rouge",
    description: "Corner-name callout for a named corner (practice/test).",
    event: "cornerName.approaching",
    data: { name: "Eau Rouge", slug: "eau-rouge", startPct: 0.15 },
  },
  {
    id: "corner-name-turn-5",
    category: "Corner Names",
    label: "Turn 5",
    description: 'Corner-name callout for a numbered corner — spoken as "Turn five".',
    event: "cornerName.approaching",
    data: { name: "Turn 5", slug: "turn-5", startPct: 0.3 },
  },

  // ── Incident ahead (issue #1979) ──
  // Fire the event directly, past the translator's detection. The line speaks
  // only while no yellow is shown and the car is not behind the player, so
  // the carIdx is one the mock's telemetry has no position for.
  {
    id: "incident-ahead-corner",
    category: "Incident Ahead",
    label: "Named corner",
    description: 'One car stopped in a corner with a recorded name: "Seems there\'s an incident in Eau Rouge."',
    requires: ["no-yellow-shown"],
    telemetrySequence: [BEFORE_THE_INCIDENT_CORNERS],
    event: "incidentAhead.raised",
    data: incidentAhead({ corner: { name: "Eau Rouge", slug: "eau-rouge", startPct: 0.15 } }),
  },
  {
    id: "incident-ahead-corner-multiple",
    category: "Incident Ahead",
    label: "Named corner, several cars",
    description: 'Three cars in a corner: "Seems there\'s an incident in Turn five. Involving multiple cars."',
    requires: ["no-yellow-shown"],
    telemetrySequence: [BEFORE_THE_INCIDENT_CORNERS],
    event: "incidentAhead.raised",
    data: incidentAhead({ carCount: 3, corner: { name: "Turn 5", slug: "turn-5", startPct: 0.3 } }),
  },
  {
    id: "incident-ahead-no-corner",
    category: "Incident Ahead",
    label: "No corner name",
    description: 'A track without corner data: "Seems there\'s an incident ahead."',
    requires: ["no-yellow-shown"],
    event: "incidentAhead.raised",
    data: incidentAhead({ cornersAhead: null, corner: null }),
  },
  {
    id: "incident-ahead-no-corner-multiple",
    category: "Incident Ahead",
    label: "No corner name, several cars",
    description: 'Several cars, no corner data: "Seems there\'s an incident ahead. Involving multiple cars."',
    requires: ["no-yellow-shown"],
    event: "incidentAhead.raised",
    data: incidentAhead({ carCount: 3, cornersAhead: null, corner: null }),
  },
  {
    id: "incident-ahead-unrecorded-corner",
    category: "Incident Ahead",
    label: "Corner without a clip",
    description: 'A corner the voice has no name clip for still warns: "Seems there\'s an incident ahead."',
    requires: ["no-yellow-shown"],
    telemetrySequence: [BEFORE_THE_INCIDENT_CORNERS],
    event: "incidentAhead.raised",
    data: incidentAhead({ corner: { name: "Unrecorded", slug: "unrecorded-corner", startPct: 0.2 } }),
  },

  {
    id: "incident-ahead-last-corner",
    category: "Incident Ahead",
    label: "Before the next corner",
    description:
      'A car stopped on the straight after the corner you just left, so naming that corner would point behind you: "Seems there\'s an incident ahead."',
    requires: ["no-yellow-shown"],
    event: "incidentAhead.raised",
    data: incidentAhead({ cornersAhead: 0, corner: { name: "Eau Rouge", slug: "eau-rouge", startPct: 0.15 } }),
  },

  // ── Sector starts (issue #1573) ──
  // Fire the event directly, bypassing the practice/test gate and the lead
  // point sweep of the translator diff. The contract decides what is said:
  // sector one at the line is silent, and a sector with no clip is skipped
  // whole. A corner name due at the same moment is heard too (#1676): the
  // two corner-and-sector shortcuts publish both in one call, in the order
  // the translator would, and the second plays straight after the first.
  {
    id: "sector-start-three",
    category: "Corner Names",
    label: "Sector three",
    description:
      'Sector-start callout on a four-sector track, no corner due — spoken as "Sector three." (practice/test).',
    event: "sectorStart.approaching",
    data: { sector: 3, sectorCount: 4 },
  },
  {
    id: "sector-start-one-at-line",
    category: "Corner Names",
    label: "Sector one at the line",
    description: "Sector one starts at the start/finish line: silent by design, the line is never called.",
    event: "sectorStart.approaching",
    data: { sector: 1, sectorCount: 4 },
  },
  {
    id: "sector-start-corner-due",
    category: "Corner Names",
    label: "Sector start with a corner due",
    description:
      'Sector three with Eau Rouge at its start, published in that order: "Sector three." then "Eau Rouge" straight after, nothing cut; with Corner names off, "Sector three." alone (practice/test).',
    precedingEvents: [{ event: "sectorStart.approaching", data: { sector: 3, sectorCount: 4 } }],
    event: "cornerName.approaching",
    data: { name: "Eau Rouge", slug: "eau-rouge", startPct: 0.15 },
  },
  {
    id: "corner-then-sector-start",
    category: "Corner Names",
    label: "Corner then sector start",
    description:
      'Eau Rouge just before the start of sector three, published in that order: "Eau Rouge" then "Sector three." straight after, nothing cut (practice/test).',
    precedingEvents: [
      { event: "cornerName.approaching", data: { name: "Eau Rouge", slug: "eau-rouge", startPct: 0.15 } },
    ],
    event: "sectorStart.approaching",
    data: { sector: 3, sectorCount: 4 },
  },
  {
    id: "sector-start-eleven",
    category: "Corner Names",
    label: "Sector eleven",
    description:
      "Sector eleven of eleven: silent, since the voice records sector-comparison-sector clips one to ten only.",
    event: "sectorStart.approaching",
    data: { sector: 11, sectorCount: 11 },
  },

  // ── Gaps (issue #933) ──
  // Fire each gap callout path directly. The spoken gap number reads LIVE
  // gaps at speak time from the REAL translator the harness boots, so the
  // readout clause is heard once the mock telemetry actually produces a gap
  // for that side (green-flag race, neighbor on the lead lap, traces warm)
  // AND the shortcut's `carIdx` still matches that live neighbor. Otherwise
  // the clause skips and you hear the line alone — the real cold-start
  // behavior (issue #835: an unresolvable optional clause skips, never
  // aborts the callout).
  atRacingSpeed({
    id: "gap-trend-ahead-closing",
    category: "Gaps",
    label: "Trend: closing on car ahead",
    description: `Contact projection entered the horizon — we're catching the car ahead. ${GAP_AHEAD_NOTE}`,
    event: "gap.trendChanged",
    data: { side: "ahead", direction: "closing", gapSeconds: 1.8, ratePerLap: -0.8, lapsToContact: 2.3, carIdx: 3 },
  }),
  atRacingSpeed({
    id: "gap-trend-ahead-opening",
    category: "Gaps",
    label: "Trend: car ahead pulling away",
    description: `Breakaway — we're losing touch with the car ahead. ${GAP_AHEAD_NOTE}`,
    event: "gap.trendChanged",
    data: { side: "ahead", direction: "opening", gapSeconds: 3.1, ratePerLap: 0.9, carIdx: 3 },
  }),
  atRacingSpeed({
    id: "gap-trend-behind-closing",
    category: "Gaps",
    label: "Trend: car behind gaining",
    description: `Contact projection entered the horizon — the car behind is closing in. ${GAP_BEHIND_NOTE}`,
    event: "gap.trendChanged",
    data: { side: "behind", direction: "closing", gapSeconds: 1.4, ratePerLap: -0.6, lapsToContact: 2.3, carIdx: 5 },
  }),
  atRacingSpeed({
    id: "gap-trend-behind-opening",
    category: "Gaps",
    label: "Trend: dropping the car behind",
    description: `Breakaway — we're pulling away from the car behind. ${GAP_BEHIND_NOTE}`,
    event: "gap.trendChanged",
    data: { side: "behind", direction: "opening", gapSeconds: 2.8, ratePerLap: 0.8, carIdx: 5 },
  }),
  atRacingSpeed({
    id: "gap-threshold-ahead",
    category: "Gaps",
    label: "Caught the car ahead (threshold)",
    description: `Live gap ahead first dropped under the alert threshold. ${GAP_AHEAD_NOTE}`,
    event: "gap.thresholdCrossed",
    data: { side: "ahead", gapSeconds: 0.9, thresholdSeconds: 1.0, carIdx: 3 },
  }),
  atRacingSpeed({
    id: "gap-threshold-behind",
    category: "Gaps",
    label: "Car behind within threshold",
    description: `Live gap behind first dropped under the alert threshold. ${GAP_BEHIND_NOTE}`,
    event: "gap.thresholdCrossed",
    data: { side: "behind", gapSeconds: 0.8, thresholdSeconds: 1.0, carIdx: 5 },
  }),

  // ── Race Distance (epic #939) ──
  // One button per laps-to-go mark (issue #1975), published past the
  // translator. Like the race flags, each line needs a race and a live car, so
  // apply the race session preset and the hot-lap telemetry preset first. Fire
  // two in a row to hear the newer mark replace the older one.
  // A mark is dropped when the lap count has moved off it, so each button takes a
  // count typed into the mock away first.
  ...RACE_LAPS_REMAINING_MARKS.map((count): BusEventShortcut => ({
    id: `race-laps-left-${count}`,
    category: "Race Distance",
    label: `${count} laps to go`,
    description: `The leader starts a lap with ${count} laps to go. Heard in a race session with the car live on track, so apply the "race" session preset and the "hot-lap" telemetry preset first${count === 10 || count === 5 ? "" : `, and switch "${count} laps to go" on (it ships off)`}. Clears the lap count (SessionLapsRemainEx).`,
    event: "race.lapsRemaining.crossed",
    data: { count, atHalfway: false },
    telemetrySequence: [{ patch: { SessionLapsRemainEx: null }, tick: true }],
  })),
  // The time marks (issue #1976), every full hour with a button of its own so
  // each hour's line can be heard. The call is dropped when the clock is past
  // its mark, so each button takes the mock's own clock away first.
  ...RACE_TIME_REMAINING_MARKS.map((minutes): BusEventShortcut => {
    const hours = minutes / 60;
    const hourly = Number.isInteger(hours);
    const left = hourly ? `${hours} hour${hours === 1 ? "" : "s"}` : `${minutes} minutes`;
    const shipsOn = hourly || [30, 10, 5].includes(minutes);

    return {
      id: `race-time-left-${minutes}`,
      category: "Race Distance",
      label: `${left} to go`,
      description: `The race clock reaches ${left}. Heard in a race session with the car live on track, so apply the "race" session preset and the "hot-lap" telemetry preset first${shipsOn ? "" : `, and switch "${left} to go" on (it ships off)`}. Clears the session clock (SessionTimeRemain).`,
      event: "race.timeRemaining.crossed",
      data: { minutes, atHalfway: false },
      telemetrySequence: [{ patch: { SessionTimeRemain: null }, tick: true }],
    };
  }),
  // Halfway (issue #1977): one button per kind of amount, one with no amount
  // to say, and one with a mark on the midpoint, of which only one is heard.
  ...(
    [
      ["laps-15", "Halfway, 15 laps left", "laps", 15, "Both sentences play"],
      ["laps-37", "Halfway, 37 laps left", "laps", 37, "The nearest amount is said, about thirty five"],
      ["minutes-15", "Halfway, 15 minutes left", "minutes", 15, "Both sentences play"],
      ["minutes-90", "Halfway, an hour and a half left", "minutes", 90, "Both sentences play"],
      [
        "minutes-3",
        "Halfway, 3 minutes left",
        "minutes",
        3,
        "Too little for an amount, so only the opening line plays",
      ],
    ] as const
  ).map(([id, label, unit, remaining, heard]): BusEventShortcut => ({
    id: `race-halfway-${id}`,
    category: "Race Distance",
    label,
    description: `The race is half done with ${remaining} ${unit} left. ${heard}. Heard in a race session with the car live on track, so apply the "race" session preset and the "hot-lap" telemetry preset first. Clears the lap count and the session clock (SessionLapsRemainEx, SessionTimeRemain).`,
    event: "race.halfway.crossed",
    data: { unit, remaining },
    telemetrySequence: [{ patch: { SessionLapsRemainEx: null, SessionTimeRemain: null }, tick: true }],
  })),
  {
    id: "race-time-left-30-at-halfway",
    category: "Race Distance",
    label: "30 minutes to go, at halfway",
    description:
      'The middle of an hour\'s race: the halfway event, then the 30-minute mark on the same number. Only the halfway call plays while "Halfway through the race" is on, and only the mark when it is off. Apply the "race" session preset and the "hot-lap" telemetry preset first. Clears the session clock (SessionTimeRemain).',
    precedingEvents: [{ event: "race.halfway.crossed", data: { unit: "minutes", remaining: 30 } }],
    event: "race.timeRemaining.crossed",
    data: { minutes: 30, atHalfway: true },
    telemetrySequence: [{ patch: { SessionTimeRemain: null }, tick: true }],
  },

  // ── Fuel (issue #838) ──
  // Fire each laps-of-fuel-left count directly so you hear the clip without
  // burning down a real tank through `/api/telemetry`. Count 0 is the
  // dedicated box-this-lap call. Same-family preempt: fire two in a row to
  // confirm the second cancels the first. Since #1702 every fuel line is
  // gated on the kind of session (the Speak in toggles), which the Race
  // Engineer reads from the translator, so each button requires a classified
  // session and a connected mock SDK, and "Enough fuel to finish" a race.
  ...[10, 9, 8, 7, 6, 5, 4, 3, 2, 1].map((count): BusEventShortcut => ({
    id: `fuel-laps-left-${count}`,
    category: "Fuel",
    label: `${count} lap${count === 1 ? "" : "s"} of fuel left`,
    description: `Estimated ${count} full lap${count === 1 ? "" : "s"} of fuel after completing the current lap. ${FUEL_SESSION_NOTE}`,
    event: "fuel.lapsLeft.crossed",
    data: { count, lapsLeft: count + 0.4 },
    requires: FUEL_COUNTDOWN_REQUIRES,
  })),
  {
    id: "fuel-laps-left-box",
    category: "Fuel",
    label: "Box this lap",
    description: `The tank won't cover another full lap — box this lap for fuel (count 0). ${FUEL_SESSION_NOTE}`,
    event: "fuel.lapsLeft.crossed",
    data: { count: 0, lapsLeft: 0.4 },
    requires: FUEL_COUNTDOWN_REQUIRES,
  },
  {
    id: "fuel-race-covered",
    category: "Fuel",
    label: "Enough fuel to finish",
    description:
      'The tank covers what\'s left of the race (issue #880) — the one-time confirmation spoken inside the last 10 laps. A race line: heard in a race session only, and only with "Fuel countdown: speak in Race" checked in Global Settings. Apply the "race" or "race-oval" session preset first and connect the mock SDK; in any other session the line is silent, so the button is refused there.',
    event: "fuel.lapsLeft.raceCovered",
    data: {},
    requires: FUEL_RACE_COVERED_REQUIRES,
  },
  // The oval wording of the three lines above that say "box" on a road course
  // (issue #934). The same events: the track in the session preset is what the
  // script branches on, so these differ only in requiring an oval.
  {
    id: "fuel-laps-left-1-oval",
    category: "Fuel",
    label: "1 lap of fuel left, oval",
    description: `The one-lap warning on an oval: "Plan to pit." in place of "Plan to box." (Short callouts says the same line on both). ${FUEL_OVAL_NOTE}`,
    event: "fuel.lapsLeft.crossed",
    data: { count: 1, lapsLeft: 1.4 },
    requires: [...FUEL_COUNTDOWN_REQUIRES, "oval-track"],
  },
  {
    id: "fuel-laps-left-box-oval",
    category: "Fuel",
    label: "Pit this lap, oval",
    description: `The count-0 call on an oval: "Pit this lap for fuel. Pit this lap." in place of "Box this lap for fuel. Box this lap." ${FUEL_OVAL_NOTE}`,
    event: "fuel.lapsLeft.crossed",
    data: { count: 0, lapsLeft: 0.4 },
    requires: [...FUEL_COUNTDOWN_REQUIRES, "oval-track"],
  },
  {
    id: "fuel-race-covered-oval",
    category: "Fuel",
    label: "Enough fuel to finish, oval",
    description: `The enough-fuel confirmation on an oval: "No need to pit for fuel." in place of "No need to box for fuel." (Short callouts says the same line on both). A race line, like its road version. ${FUEL_OVAL_NOTE}`,
    event: "fuel.lapsLeft.raceCovered",
    data: {},
    requires: [...FUEL_RACE_COVERED_REQUIRES, "oval-track"],
  },
  FUEL_COUNTDOWN_RUN,

  // ── Sectors (issues #1572, #2251) ──
  // Deltas are the player's sector time minus the target's: a positive delta
  // is a sector the target is quicker in.
  sectorCall(
    0,
    "leader-gain",
    "Leader pace, most of it with a gain",
    "A three-sector race where the class leader is 0.3 s a lap quicker (sector 1 is 0.6 s slower for you, sector 2 level, sector 3 0.3 s quicker for you), no neighbours: the leader's pace gap, most of it in sector 1, and a sector where you gain.",
    { leader: [0.6, 0, -0.3] },
  ),
  sectorCall(
    1,
    "leader-largest",
    "Leader pace, the most",
    "A four-sector race where the leader is 1.0 s a lap quicker with the loss spread (sectors 1 to 3 slower for you by 0.4, 0.3 and 0.3 s, sector 4 level), no neighbours: the leader's pace gap, the largest loss in sector 1 but under half of the time lost. ",
    { sectorCount: 4, leader: [0.4, 0.3, 0.3, 0] },
  ),
  sectorCall(
    2,
    "leader-every",
    "Leader pace, every sector",
    "A three-sector race where the leader is quicker in all three sectors (by 0.2, 0.3 and 0.25 s), no neighbours: the leader's pace gap, and the sector the most is lost in, sector 2.",
    { leader: [0.2, 0.3, 0.25] },
  ),
  sectorCall(
    3,
    "leader-quicker",
    "Quicker than the leader",
    "A three-sector race where you are 0.6 s a lap quicker than the leader (sectors 1 and 2 by 0.5 and 0.3 s quicker for you, sector 3 0.2 s slower), no neighbours: the leader's pace gap the other way round, naming the sector where the leader is quicker.",
    { leader: [-0.5, -0.3, 0.2] },
  ),
  sectorCall(
    4,
    "ahead-chance",
    "Chance on the car ahead",
    "A three-sector race with a car 1.8 s ahead that is 0.4 s slower than you through sector 1 and level elsewhere, no leader: the attack call naming sector 1 and what it is worth.",
    { ahead: [-0.4, 0, 0] },
  ),
  sectorCall(
    5,
    "behind-quicker",
    "Car behind quicker",
    "A three-sector race with a car 1.8 s behind that is 0.35 s quicker than you through sector 2 and level elsewhere, no leader: the defence call naming sector 2 and what it is worth.",
    { behind: [0, 0.35, 0] },
  ),
  sectorCall(
    6,
    "same-picture-twice",
    "Same picture twice",
    "A three-sector race with a car 1.8 s ahead that is 0.5 s slower than you through sector 3 and as quick over a lap, no leader: the attack call naming sector 3. Press it twice in a row: the second press is silent, its picture unchanged and its lap inside the two-lap spacing after the call. Any Race Start button clears that and lets it speak again.",
    { ahead: [0.3, 0.15, -0.5] },
  ),
  sectorCall(
    7,
    "ahead-named",
    "Chance on the car ahead, by name",
    "A three-sector race with Chris in car 19, 1.8 s ahead and 0.4 s slower than you through sector 2, no leader: the attack call with the driver's name.",
    { ahead: [0, -0.4, 0], car: { carIdx: 3, carNumber: "19" } },
  ),
  sectorCall(
    8,
    "behind-named",
    "Car behind quicker, by name",
    "A three-sector race with Felix in car 11, 1.8 s behind and 0.35 s quicker than you through sector 1, no leader: the defence call with the driver's name.",
    { behind: [0.35, 0, 0], car: { carIdx: 6, carNumber: "11" } },
  ),
  sectorCall(
    9,
    "pace-ahead-slower",
    "Pace, car ahead slower",
    "Eighth in class with a car 20 s ahead that is 0.3 s a lap slower than you, all of it in sector 2: the pace line about the car ahead, most of it in sector 2. No sector call, since the car is far away.",
    { ahead: [0, -0.3, 0], gapSeconds: FAR_NEIGHBOUR_GAP_S, classPosition: 8 },
  ),
  sectorCall(
    10,
    "pace-ahead-quicker",
    "Pace, car ahead quicker",
    "Second in class, four sectors, with the class leader 20 s ahead and 0.7 s a lap quicker (by 0.3, 0.2, 0.1 and 0.1 s): the pace line about the car ahead with the sector you lose the most in, sector 1, and no leader line, because the leader is the car ahead.",
    {
      sectorCount: 4,
      leader: [0.3, 0.2, 0.1, 0.1],
      ahead: [0.3, 0.2, 0.1, 0.1],
      gapSeconds: FAR_NEIGHBOUR_GAP_S,
      classPosition: 2,
    },
  ),
  sectorCall(
    11,
    "pace-behind-quicker",
    "Pace, car behind quicker",
    "Third in class with a car 20 s behind that is 0.4 s a lap quicker than you, all of it in sector 3: the pace line about the car behind, most of it in sector 3.",
    { behind: [0, 0, 0.4], gapSeconds: FAR_NEIGHBOUR_GAP_S },
  ),
  sectorCall(
    12,
    "pace-behind-slower",
    "Pace, car behind slower",
    "Eighth in class, four sectors, with a car 20 s behind that is 1.1 s a lap slower than you (by 0.2, 0.4, 0.3 and 0.2 s): the pace line about the car behind with the sector you gain the most in, sector 2.",
    { sectorCount: 4, behind: [-0.2, -0.4, -0.3, -0.2], gapSeconds: FAR_NEIGHBOUR_GAP_S, classPosition: 8 },
  ),
  sectorCall(
    13,
    "leader-short",
    "Leader pace, the short line",
    "Eighth in class with the leader 0.8 s a lap quicker (by 0.5, 0.2 and 0.1 s), no neighbours: the leader's pace gap alone, no sector named. Silent within 15 minutes of any other leader line; any Race Start button clears that.",
    { leader: [0.5, 0.2, 0.1], classPosition: 8 },
  ),

  // ── Replay (issue #1854) ──
  // The rise of the driver's own count as the replay recorder publishes it.
  // The harness has no replay store, so the marker itself is not seen here:
  // the two events are, as the plugin folds them.
  {
    id: "replay-own-incident-1x-then-1x",
    category: "Replay",
    label: "Own incident, 1x then 1x more",
    description:
      "Your own incident count rises by 1, and by 1 again four seconds later in the recording: one 2x incident to the replay record. With Incident markers at 2x the plugin adds its marker on the second event; at 1x on the first. No callout, and no marker in the harness itself, which keeps no replay record: look for two replay.incident events.",
    precedingEvents: [{ event: "replay.incident", data: ownIncidentRise(41_210, 786_533) }],
    event: "replay.incident",
    data: ownIncidentRise(41_450, 790_533),
  },
];
