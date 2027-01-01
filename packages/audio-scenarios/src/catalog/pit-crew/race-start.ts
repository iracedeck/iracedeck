/**
 * Race-start greeting + qualifying-position readout — issue #568; scripted
 * since #1065.
 *
 * Fires once per race session on `session.changed` after a short delay
 * ({@link RACE_START_DELAY_MS}). The bundled script greets the driver by
 * name, reports the qualifying-finish (grid) position, and reads the same
 * track + air temperature + wetness brief as the session-start callout —
 * minus the pit speed limit, which the driver heard during practice /
 * qualifying and which isn't useful at the green flag. Race start is the only
 * moment the driver wants the position context.
 *
 * The code below decides WHETHER the brief is due and how it is scheduled;
 * WHAT is said lives in the active voice's `callouts.json` under the same id
 * (`scenarios["pit-crew.race-start"]`), paired at `setScripts` time. The
 * bundled script's shape (fires {@link RACE_START_DELAY_MS} after
 * `session.changed`):
 *   [radio open]
 *   "Time to race."                                required
 *   "<Name>,"                                      {{driver.name}} — optional
 *   ── position clause, optional, `raceStart.gridPosition` case ──
 *     pole                 "we're starting from pole, well done."
 *     composed             "qualifying put us to" + {{raceStart.position}}
 *     none                 (clause skipped entirely)
 *   ──
 *   "Track temperature is" <N degrees>             optional clause (session-start intros)
 *   "air temperature is"   <N degrees>             optional clause (session-start intros)
 *   "and the track is" {{raceStart.wetness}}        required
 *   (if setupWarning.raceMismatch) the setup nudge  optional clause
 *   [radio close]
 *
 * Every optional clause is a whole clause (the #1064 spec's second rule): the
 * brief without the name, without the grid position, or without a
 * temperature reading is shorter and still true, so a voice lacking a name
 * clip, a position clip or a temperature clip skips that clause and speaks the
 * rest. The grid position is a `case` inside the optional clause rather than
 * two nested `if`s: it is a lookup over a closed set (pole / composed / none),
 * and a pack can phrase the composed branch differently — or drop the pole
 * compliment — without touching code.
 *
 * Coexistence with session-start (issue #542): the session-start contract's
 * `where:` returns false in race sessions, so race entries are spoken
 * exclusively by this contract. Practice and qualifying are unchanged.
 *
 * The name is a clip of its own that starts the sentence after the opener
 * ("Time to race. Niklas, qualifying put us to…", #2178). A name composed INTO
 * a sentence ("Time to race, Niklas.") sounded wrong however it was recorded,
 * so the wording moves around the name. A pack that records whole greetings
 * per name still speaks them through `raceStart.greeting`.
 *
 * Snapshot-at-fire-time (session-start pattern, issue #542): every dynamic clip
 * is a `{{var}}` backed by a resolver that reads the snapshot closure at fire
 * time; the grid-position case and the setup-warning condition read it (or
 * the setup-warning resolver) the same way. The clip ranges (temperature
 * -20 to 176 in display units, position 1-64) are the same as the families
 * they borrow from — both come from the same voice-group source of truth and
 * don't need to be tracked separately here. That is why the vocabulary takes both
 * resolvers; the contract builder keeps the snapshot resolver for its `where:`.
 *
 * Family `race-start`: reserves the namespace for future race-start scenarios
 * (wet-race opener, formation-lap brief, weather forecast). Distinct from
 * `session-start` so preemption between the two families is clean — a future
 * race-only opener can preempt this one without affecting practice / qualifying
 * sessions still using session-start.
 *
 * `where:` is `isRaceSession(getSessionClass()) &&
 * getRaceStartSnapshot() !== null`, plus the issue #871 fresh-connect gate: a synthetic
 * `session.changed { from: -1 }` (plugin connect mid-session) is rejected when
 * the race is already underway (`SessionState === Racing` or post-race) — a
 * pre-green grid restart still briefs. The first arm gates the contract open
 * only for race transitions (practice/qualifying are owned by session-start);
 * the snapshot arm short-circuits only when there is no telemetry or session
 * info at all. A condition iRacing has not reported yet (wetness, a
 * temperature) is waited for by the contract's `settle` — at most
 * {@link START_BRIEF_SETTLE_MAX_MS} after the event — and if it is still
 * unknown then, its own clause drops (an unknown wetness says so) and the rest
 * of the brief plays (issue #1284).
 *
 * **The start review** (epic #623, issue #1925) is the family's second
 * callout: part way round the first lap, once the translator says the start
 * has settled (`position.startSettled`), one graded line on how the start
 * went and where the driver is now ({@link buildRaceStartReviewContract}).
 * The translator publishes facts only — the net places among the starters,
 * the starting and current slots, the laps after this one — and the verdict
 * is this file's: the grade bands ({@link START_REVIEW_BANDS}), the longest
 * race the laps tail counts ({@link START_REVIEW_COUNTED_LAPS_MAX}), the
 * caution policy and the position-window stamp. The grade is read when the
 * line is spoken, re-graded against the live position, so a review that
 * waited for the bus agrees with the number it says. Design record:
 * `docs/superpowers/specs/2026-11-29-issue-623-race-start-review.md`,
 * decisions 7, 8 and 10.
 */
import { AudioBus, AudioChannel } from "@iracedeck/audio-service";
import type { DriverNameGroup } from "@iracedeck/callout-script";
import { type CalloutIdOf, RACE_START_CALLOUTS } from "@iracedeck/callout-settings";
import {
  type RaceStartSnapshot,
  type SessionCategory,
  type SessionClass,
  type SimEventOf,
  TrackWetness,
} from "@iracedeck/event-bus";
import { isPostRace, isPreGreen, SessionState } from "@iracedeck/iracing-sdk";
import type { ILogger } from "@iracedeck/logger";
import type { TelemetryData } from "@iracedeck/sim-events-iracing";

import type { ScenarioContext, ScenarioContract, SpeakGate } from "../../dsl.js";
import { poolRef, WEIGHT } from "../../dsl.js";
import type { IScenarioEngine, VarDraw } from "../../interpreter.js";
import type { UnderCautionResolver } from "./caution.js";
import { driverNameRef } from "./driver-name-ref.js";
import {
  buildPositionReadoutSpeakGate,
  type LatestTelemetryResolver,
  type LivePosition,
  type LivePositionResolver,
  type PlayerInPitLaneResolver,
  playerOnPitRoadOrOutOfCar,
  POSITION_READOUT_ENDS_ON,
  POSITION_READOUT_PIT_ROAD_CLAUSE,
  selectLivePosition,
  stashSpokenPosition,
} from "./position-readout.js";
import {
  TEMPERATURE_UNIT_DESCRIPTION,
  temperatureNumberDescription,
  temperatureNumberRef,
  temperatureUnitRef,
} from "./temperature-number.js";

/**
 * Resolver for the race-start snapshot, invoked at fire time. Returns `null`
 * only when there is nothing to build from (no telemetry or session info) —
 * the contract then skips the callout (its `where:` predicate short-circuits).
 * A single condition iRacing has not reported yet is a `null` field instead.
 */
export type RaceStartSnapshotResolver = () => RaceStartSnapshot | null;

/**
 * Resolver for the setup-name mismatch nudge (issue #625): whether the loaded
 * setup's name looks wrong for the session kind. Read live at fire time.
 */
export type SetupWarningResolver = (kind: "qualifying" | "race") => boolean;

/**
 * What {@link buildRaceStartContract} is built against (#1378): the snapshot
 * its `where:` and `settle` read, and the two sim reads it makes — the
 * classified session, for the race-only gate, and the latest telemetry tick, for
 * the live half of the fresh-connect gate and the speak-time session check.
 * Injected rather than imported from the translator.
 */
export type RaceStartContractDeps = {
  getRaceStartSnapshot: RaceStartSnapshotResolver;
  getLatestTelemetry: () => TelemetryData | null;
  getSessionClass: () => SessionClass | null;
};

/**
 * Delay before the where: predicate and sequence-expansion run, once
 * `session.changed` lands in a race session. Implemented as the contract's
 * `triggerDelay` (NOT a leading `{ pause }` step) so iRacing's telemetry has
 * a chance to settle before we read it.
 *
 * iRacing publishes `SessionNum`-changed ticks immediately on session
 * transition, but `TrackWetness` (and a few other fields) can briefly read
 * `Unknown` for a beat right at the transition. A leading `{ pause }` step
 * inside the sequence does NOT help — vars are resolved at expansion time,
 * synchronously when the where: returns true. By the time the pause's audio-
 * gap actually plays, the var paths are already frozen. `triggerDelay`
 * defers the entire fire decision so where: and var resolvers see fresh,
 * settled telemetry.
 *
 * Settling is not always done in 3 s (issue #1284: a qualifying → race
 * transition still read the track wetness as Unknown at +3 s, and the brief
 * was lost), so the delay is only the first look — the contract's `settle`
 * then keeps the fire pending until every condition is known or
 * {@link START_BRIEF_SETTLE_MAX_MS} have passed.
 */
export const RACE_START_DELAY_MS = 3000;

/**
 * Upper bound on how long the session-start and race-start briefs wait for
 * iRacing to report the conditions they read, measured from
 * `session.changed` (issue #1284). A condition still unknown at this point
 * drops its own clause and the brief plays. Provisional: the
 * `pnpm telemetry-watch` capture of `TrackWetness` / `TrackTempCrew` /
 * `AirTemp` across a practice → qualifying → race weekend sets it — the
 * maintainer ruled the wait stays within 3 to 10 s.
 */
export const START_BRIEF_SETTLE_MAX_MS = 10_000;

/** How often the briefs re-check the conditions while settling (issue #1284). */
export const START_BRIEF_SETTLE_POLL_MS = 500;

/** The conditions both briefs read, as far as settling is concerned. */
type StartConditionFields = {
  trackTemp: number | null;
  airTemp: number | null;
  wetness: TrackWetness | null;
};

/**
 * What a start brief is still waiting for, for its `settle.pending` and the
 * log line the engine writes when it goes ahead without it (issue #1284):
 * `null` once every condition is known, otherwise the missing ones by name.
 * The pit speed limit and the grid position are deliberately not here — a
 * track with no limit in its YAML or an event with no qualifying results
 * would otherwise hold every brief for the full window for a value that is
 * never coming.
 *
 * @internal Exported for session-start and the tests
 */
/** @internal Exported for the tests: whether the session a start brief was raised for is still the live one. */
export function startBriefSessionStillCurrent(
  ctx: ScenarioContext,
  getLatestTelemetry: () => TelemetryData | null,
): boolean {
  const raisedFor = (ctx.telemetry as TelemetryData | null)?.SessionNum;
  const now = getLatestTelemetry()?.SessionNum;

  return typeof raisedFor !== "number" || typeof now !== "number" || raisedFor === now;
}

/**
 * The speak-time gate both start briefs carry (#1284, after the PR review):
 * since they became `queueable`, a brief can wait behind another line (only
 * wait: a brief an interrupt cuts is dropped, never replayed, #1681), and a
 * session that changes again in that time makes it the brief of a session
 * that is over. It compares the session number on the event's own telemetry
 * — the tick that raised `session.changed` — with the live one, rather than
 * the payload's `to`, so a harness event published against a mock that never
 * moves its session number still plays. A pure read; missing data admits
 * (the #574 precedent). Shared so the two briefs ask the same question: each
 * builds it over the telemetry read it was handed (#1378).
 */
export function buildStartBriefSpeakGate(getLatestTelemetry: () => TelemetryData | null): SpeakGate {
  return {
    description: "The session the brief was raised for is still the one running, or telemetry is unavailable.",
    admit: (ctx) => startBriefSessionStillCurrent(ctx, getLatestTelemetry),
  };
}

export function describeMissingStartConditions(snapshot: StartConditionFields | null): string | null {
  if (snapshot === null) return "telemetry or session info";

  const missing: string[] = [];

  if (snapshot.wetness === null) missing.push("track wetness");

  if (snapshot.trackTemp === null) missing.push("track temperature");

  if (snapshot.airTemp === null) missing.push("air temperature");

  return missing.length > 0 ? missing.join(", ") : null;
}

/** Wetness enum → `session-start/wetness-<suffix>.mp3` clip suffix. */
const WETNESS_CLIP_SUFFIX: Readonly<Partial<Record<TrackWetness, string>>> = {
  [TrackWetness.Dry]: "dry",
  [TrackWetness.MostlyDry]: "mostly-dry",
  [TrackWetness.VeryLightlyWet]: "very-lightly-wet",
  [TrackWetness.LightlyWet]: "lightly-wet",
  [TrackWetness.ModeratelyWet]: "moderately-wet",
  [TrackWetness.VeryWet]: "very-wet",
  [TrackWetness.ExtremelyWet]: "extremely-wet",
};

const RACE_START_GREETING_GROUP: DriverNameGroup = "race-start-greeting";
const SESSION_START_GROUP = "session-start";
const POSITION_NUMBER_GROUP = "position-number";

/**
 * The bucket of a classified session, `null` when the sim could not name it.
 * The catalog classifies no session strings itself (#1587): the session
 * arrives classified by the translator's one classifier
 * (`SimRuntime.getSessionClass`), so every session gate in this package and
 * the `session.*` vocabulary a voice script names read the same buckets the
 * translator does, and a pack can never see a session called a race that a
 * `where:` here calls something else.
 */
export function sessionCategoryOf(session: SessionClass | null): SessionCategory | null {
  return session?.category ?? null;
}

/**
 * Whether the session is a race for the catalog's `where:` gates, read
 * permissively: an UNKNOWN session (`null`) also passes, because a gate must
 * never suppress on missing data (the #574 precedent). The `session.type`
 * vocabulary reads the same buckets honestly (`null`) and leaves the unknown
 * case to the pack's `default` branch — that asymmetry is deliberate, not two
 * rules. Public so the predicates can be unit-tested without mocking the
 * entire scenario harness.
 */
export function isRaceSession(session: SessionClass | null): boolean {
  const category = sessionCategoryOf(session);

  return category !== "practice" && category !== "qualifying";
}

/** The keys of the `raceStart.gridPosition` case — the closed set the position clause is a lookup over. */
export type RaceStartGridPositionKey = "pole" | "composed" | "none";

/**
 * The declared key set of `raceStart.gridPosition`, each with the description
 * the generated reference (#1066) shows a pack author.
 *
 * @internal Exported for testing — the test enumerates the positions and
 * checks the resolver returns nothing outside this set.
 */
export const RACE_START_GRID_POSITION_KEYS: Readonly<Record<RaceStartGridPositionKey, string>> = {
  pole: "Starting from pole — the driver qualified first.",
  composed:
    "A known grid position of second or worse, to read out with raceStart.position — a position the voice has no number clip for aborts the clause.",
  none: "No usable grid position — say nothing about the grid.",
};

/**
 * The grid-position key for a snapshot, mirroring the closures' precedence:
 * `pole` at P1, `composed` from P2 up (whether the voice can speak the number
 * is the var's business — a missing clip aborts the optional clause), and
 * `none` when the position is missing or not a positive number.
 *
 * @internal Exported for testing.
 */
export function resolveRaceStartGridPosition(snapshot: RaceStartSnapshot | null): RaceStartGridPositionKey {
  const position = snapshot?.playerCarPosition;

  if (typeof position !== "number") return "none";

  if (position === 1) return "pole";

  if (position >= 2) return "composed";

  return "none";
}

// ─── The start review (epic #623, issue #1925) ──────────────────────────────

/** The scenario id of the start review. */
export const RACE_START_REVIEW_SCENARIO_ID = "pit-crew.race-start-review";

/** The clip group every start-review line is recorded in. */
const START_REVIEW_GROUP = "start-review";

/** The payload of the event the start review fires on. */
export type StartSettledData = SimEventOf<"position.startSettled">["data"];

/** The grades of `startReview.grade` — the closed set the opening line is a lookup over. */
export type StartReviewGrade =
  "gainedMany" | "gainedSeveral" | "gainedSome" | "held" | "heldLead" | "lostSome" | "lostMany";

/**
 * Where the grade bands start (spec decision 7, the issue's table), in net
 * places gained since the grid — negative for places lost. A gain grade
 * applies from its number up to the next one (`gainedMany` from five,
 * `gainedSeveral` three and four, `gainedSome` one and two), a loss grade
 * from its number down (`lostSome` one and two lost, `lostMany` three or
 * more); no net change is `held`, or `heldLead` when the driver leads. Policy,
 * not a translator fact: a later tuning changes this and nothing else.
 */
export const START_REVIEW_BANDS = {
  gainedMany: 5,
  gainedSeveral: 3,
  gainedSome: 1,
  lostSome: -1,
  lostMany: -3,
} as const;

/**
 * The longest race, in full laps after the one being driven, whose laps the
 * poor-start tail counts out ("We've still got nineteen laps to fix it");
 * longer or timed races hear the generic tail (spec decision 7, Niklas's
 * answer to open question 5). A product decision rather than a clip range:
 * a count encourages in a sprint and is noise in a long race. The first-party
 * voices record a clip for every count up to it, and `startReview.lapsToFix`
 * declares exactly those clips as its `draws`.
 */
export const START_REVIEW_COUNTED_LAPS_MAX = 20;

/**
 * How long a start review may wait for the bus (spec decision 7): the
 * verdict stays true while it waits, because the grade is re-read against
 * the live position at speak time and the gate re-asks pit road, the
 * caution and the race end — the #1171 caution-call precedent.
 */
export const START_REVIEW_MAX_QUEUE_WAIT_MS = 20_000;

/**
 * The declared key set of `startReview.grade`, each with the description the
 * generated reference (#1066) shows a pack author.
 *
 * @internal Exported for testing.
 */
export const START_REVIEW_GRADE_KEYS: Readonly<Record<StartReviewGrade, string>> = {
  gainedMany: "Five or more places gained since the grid.",
  gainedSeveral: "Three or four places gained since the grid.",
  gainedSome: "One or two places gained since the grid.",
  held: "No net change since the grid, and not leading.",
  heldLead:
    "No net change since the grid while leading the race, or the class in a multi-class race — a clean getaway from pole.",
  lostSome: "One or two places lost since the grid.",
  lostMany: "Three or more places lost since the grid.",
};

/** The keys of `startReview.raceLeft`: how much race is left to make up a poor start in. */
export type StartReviewRaceLeftKey = "counted" | "long" | "open";

/**
 * The declared key set of `startReview.raceLeft`, each with the description
 * the generated reference (#1066) shows a pack author.
 *
 * @internal Exported for testing.
 */
export const START_REVIEW_RACE_LEFT_KEYS: Readonly<Record<StartReviewRaceLeftKey, string>> = {
  counted: `A lap race with at most ${START_REVIEW_COUNTED_LAPS_MAX} full laps after this one, to count out with startReview.lapsToFix.`,
  long: `A lap race with more than ${START_REVIEW_COUNTED_LAPS_MAX} full laps after this one.`,
  open: "A timed race, or one whose clock will end it before its lap count does — the laps left are not known.",
};

/** The base of the whole-sentence laps tail for `n` full laps after this one ("We've still got n laps to fix it."). */
export function startReviewLapsToFixBase(n: number): string {
  return `laps-to-fix-${n}`;
}

/**
 * The `draws` `startReview.lapsToFix` declares (#1718): one whole-sentence
 * clip per count from one to {@link START_REVIEW_COUNTED_LAPS_MAX}, derived
 * from the constant so the two cannot drift.
 */
export const START_REVIEW_LAPS_TO_FIX_DRAWS: readonly VarDraw[] = Array.from(
  { length: START_REVIEW_COUNTED_LAPS_MAX },
  (_, i) => ({ group: START_REVIEW_GROUP, base: startReviewLapsToFixBase(i + 1) }),
);

/** The start-settled payload of the fire, or `null` for an imperative fire or any other event. */
function startSettledData(ctx: ScenarioContext): StartSettledData | null {
  return ctx.event?.event === "position.startSettled" ? (ctx.data as StartSettledData) : null;
}

/** A position that counts: a whole number from 1 up, else `null`. */
function knownPosition(n: number | undefined): number | null {
  return typeof n === "number" && Number.isInteger(n) && n >= 1 ? n : null;
}

/**
 * The net places gained since the grid, re-read at speak time (spec decision
 * 7): the payload's net, less however many places the driver has moved since
 * the event, `places − (now − emitted)`. "Now" is `selectLivePosition(live)`,
 * the very number `positionReadout.number` speaks right after the grade, and
 * "emitted" is the position at the event in the SAME projection as that live
 * read (class when the live read is multi-class, overall otherwise), so a
 * review that waited while the driver lost two more places is graded on the
 * position the readout then says, and the two never contradict each other.
 * The payload's own net when the live read, or the emitted position in its
 * projection, is unknown.
 *
 * @internal Exported for testing.
 */
export function startReviewNet(data: StartSettledData, live: LivePosition | null): number {
  const now = selectLivePosition(live);

  if (live === null || now === null) return data.places;

  const emitted = knownPosition(live.isMultiClass ? data.classPosition : data.position);

  return emitted === null ? data.places : data.places - (now - emitted);
}

/**
 * The grade for a net and whether the driver leads, by
 * {@link START_REVIEW_BANDS}.
 *
 * @internal Exported for testing.
 */
export function gradeStartReview(net: number, leading: boolean): StartReviewGrade {
  if (net >= START_REVIEW_BANDS.gainedMany) return "gainedMany";

  if (net >= START_REVIEW_BANDS.gainedSeveral) return "gainedSeveral";

  if (net >= START_REVIEW_BANDS.gainedSome) return "gainedSome";

  if (net <= START_REVIEW_BANDS.lostMany) return "lostMany";

  if (net <= START_REVIEW_BANDS.lostSome) return "lostSome";

  return leading ? "heldLead" : "held";
}

/**
 * The grade of a settled start at speak time: the re-read net
 * ({@link startReviewNet}), and the lead read from the same number the
 * readout speaks, `selectLivePosition(live)` (class in a multi-class race,
 * overall otherwise), so a class leader is never graded as "held" and then
 * told they are P1. The lead is read from the live position ONLY: when it is
 * unknown the grade is never `heldLead`, so the line aborts like every other
 * grade (its required `positionReadout.number` resolves to nothing) rather than
 * speaking "still out front" on emit-time data.
 *
 * @internal Exported for testing.
 */
export function resolveStartReviewGrade(data: StartSettledData, live: LivePosition | null): StartReviewGrade {
  return gradeStartReview(startReviewNet(data, live), selectLivePosition(live) === 1);
}

/**
 * How much race is left to make up a poor start in, from the payload's
 * `lapsAfterThis`: `open` when it is `null` (no lap cap, or the clock ends
 * the race first), `counted` up to {@link START_REVIEW_COUNTED_LAPS_MAX},
 * `long` above it. `null` — nothing to say — when no full lap follows this
 * one (a one-lap race), since neither a count nor "plenty left" is true then.
 *
 * @internal Exported for testing.
 */
export function resolveStartReviewRaceLeft(lapsAfterThis: number | null): StartReviewRaceLeftKey | null {
  if (lapsAfterThis === null) return "open";

  if (!Number.isInteger(lapsAfterThis) || lapsAfterThis < 1) return null;

  return lapsAfterThis <= START_REVIEW_COUNTED_LAPS_MAX ? "counted" : "long";
}

/**
 * Register the start review's vocabulary (spec decision 7): the grade case,
 * the race-left case, the laps-to-fix var and the three direction
 * conditions. Every name reads the fire's own payload, so each resolves to
 * nothing (or false) for an imperative fire; the grade and the two
 * directions also read the live position, so a review that waited is graded
 * on the position the readout then says.
 */
function registerStartReviewVocabulary(
  engine: Pick<IScenarioEngine, "defineVar" | "defineCond" | "defineCase">,
  getLivePosition: LivePositionResolver,
): void {
  engine.defineCase(
    "startReview.grade",
    (ctx) => {
      const data = startSettledData(ctx);

      if (data === null) return null;

      const grade = resolveStartReviewGrade(data, getLivePosition());

      // `heldLead` states the position in words ("still out front") and
      // speaks no number, so it is this fire's stash writer: the gate stamps
      // the shared window with P1, and no readout repeats the lead in the
      // twenty seconds after it (issue #1861). The other grades are followed
      // by `positionReadout.number`, which stashes the number it speaks.
      if (grade === "heldLead") stashSpokenPosition(ctx, 1);

      return grade;
    },
    START_REVIEW_GRADE_KEYS,
    "How the race start went, from the places gained or lost since the grid against the cars of your class that took the start, read again at the moment it is spoken. Exactly one key applies per start review.",
  );

  engine.defineCase(
    "startReview.raceLeft",
    (ctx) => {
      const data = startSettledData(ctx);

      return data === null ? null : resolveStartReviewRaceLeft(data.lapsAfterThis);
    },
    START_REVIEW_RACE_LEFT_KEYS,
    "How much race is left after the first lap to make up a poor start in: a count of laps, a long race, or a timed one. No key applies in a one-lap race, so a case with no default says nothing there.",
  );

  engine.defineVar(
    "startReview.lapsToFix",
    (ctx) => {
      const data = startSettledData(ctx);

      if (data === null || resolveStartReviewRaceLeft(data.lapsAfterThis) !== "counted") return null;

      return poolRef(START_REVIEW_GROUP, startReviewLapsToFixBase(data.lapsAfterThis as number));
    },
    'The full laps left after the first one as a whole sentence, "We\'ve still got nineteen laps to fix it", from the laps-to-fix-<n> lines of the start-review clip group; resolves only when startReview.raceLeft is counted, so keep it inside that branch.',
    { draws: START_REVIEW_LAPS_TO_FIX_DRAWS },
  );

  engine.defineCond(
    "startReview.gained",
    (ctx) => {
      const data = startSettledData(ctx);

      return data !== null && startReviewNet(data, getLivePosition()) > 0;
    },
    "The start won places: more gained than lost since the grid, read again at the moment it is spoken.",
  );

  engine.defineCond(
    "startReview.lost",
    (ctx) => {
      const data = startSettledData(ctx);

      return data !== null && startReviewNet(data, getLivePosition()) < 0;
    },
    "The start lost places: more lost than gained since the grid, read again at the moment it is spoken.",
  );

  engine.defineCond(
    "startReview.fromPole",
    (ctx) => {
      const data = startSettledData(ctx);

      if (data === null) return false;

      return (data.isMultiClass === true ? data.previousClassPosition : data.previousPosition) === 1;
    },
    "The driver started from pole: first on the grid among the cars that took the start, or first in class in a multi-class race.",
  );
}

/**
 * Register the vocabulary the race-start script references (issue #1065):
 * the six vars the brief is built from, the grid-position case and the
 * setup-warning condition. The vars and the case read the snapshot through
 * `getSnapshot` at expansion time and return `null` (nothing to say) when it
 * is unavailable; the condition reads `getSetupWarningMismatch` live, so a
 * mid-session opt-in toggle or pattern edit takes effect immediately —
 * race-start only ever fires in a race session, so no session-type re-check
 * is needed. Names and descriptions are the public API of the format; the
 * descriptions feed the generated reference (#1066).
 *
 * It also registers the start review's names (`startReview.*`, issue #1925),
 * which read the fire's own `position.startSettled` payload and the live
 * position through `getLivePosition` (the plugin's `getLivePosition`, the
 * same read `positionReadout.number` speaks), so the grade agrees with the
 * number said after it.
 */
export function registerRaceStartVocabulary(
  engine: Pick<IScenarioEngine, "defineVar" | "defineCond" | "defineCase" | "recordedBases">,
  getSnapshot: RaceStartSnapshotResolver,
  getSetupWarningMismatch: SetupWarningResolver = () => false,
  getLivePosition: LivePositionResolver = () => null,
): void {
  // For packs that record one whole greeting per name; the first-party voices
  // say `driver.name` since #2178.
  engine.defineVar(
    "raceStart.greeting",
    () => {
      const s = getSnapshot();

      if (!s) return null;

      const name = s.driverName && s.driverName.length > 0 ? s.driverName : "driver";

      return driverNameRef(engine, RACE_START_GREETING_GROUP, name);
    },
    'The race-start greeting with the driver\'s name — "time to race, <name>" as one clip per name the voice recorded (the generic driver clip when no name is picked). Draws from the race-start-greeting clip group; a name the voice lacks resolves to nothing, so keep it optional. The older way, one whole greeting per name: a new script says driver.name instead.',
  );

  engine.defineVar(
    "raceStart.position",
    () => {
      const s = getSnapshot();

      if (!s || typeof s.playerCarPosition !== "number" || s.playerCarPosition < 1) return null;

      return poolRef(POSITION_NUMBER_GROUP, String(s.playerCarPosition));
    },
    "The grid position as a spoken number. Draws from the position-number clip group; a position the voice has no clip for resolves to nothing and aborts the clause it sits in.",
  );

  engine.defineVar(
    "raceStart.trackTempNumber",
    () => {
      const s = getSnapshot();

      if (!s || s.trackTemp === null) return null;

      return temperatureNumberRef(s.trackTemp);
    },
    temperatureNumberDescription("track"),
  );

  engine.defineVar(
    "raceStart.airTempNumber",
    () => {
      const s = getSnapshot();

      if (!s || s.airTemp === null) return null;

      return temperatureNumberRef(s.airTemp);
    },
    temperatureNumberDescription("air"),
  );

  engine.defineVar(
    "raceStart.degreesUnit",
    () => {
      const s = getSnapshot();

      if (!s) return null;

      return temperatureUnitRef(s.tempUnit);
    },
    TEMPERATURE_UNIT_DESCRIPTION,
  );

  engine.defineVar(
    "raceStart.wetness",
    () => {
      const s = getSnapshot();
      const suffix = s && s.wetness !== null ? WETNESS_CLIP_SUFFIX[s.wetness] : undefined;

      return suffix ? poolRef(SESSION_START_GROUP, `wetness-${suffix}`) : null;
    },
    "The track wetness state as a word — dry, mostly dry, very lightly wet, lightly wet, moderately wet, very wet or extremely wet. Draws the wetness-<state> lines from the session-start clip group.",
  );

  engine.defineCond(
    "raceStart.wetnessKnown",
    () => {
      const s = getSnapshot();

      return s !== null && s.wetness !== null;
    },
    "iRacing has reported the track wetness. The brief waits up to ten seconds after a session change for it; false when it still has not, so say the conditions are unknown. Put only the wetness clause under it.",
  );

  engine.defineCase(
    "raceStart.gridPosition",
    () => resolveRaceStartGridPosition(getSnapshot()),
    RACE_START_GRID_POSITION_KEYS,
    "Where the driver starts the race: from pole, from a known position to read out, or unknown. Exactly one key applies per start.",
  );

  // Issue #625: the setup-name nudge. Read live at fire time; race-start
  // only ever fires in a race session, so no session-type re-check is needed.
  engine.defineCond(
    "setupWarning.raceMismatch",
    () => getSetupWarningMismatch("race"),
    "The loaded setup's name looks like a qualifying setup at the start of a race, per the driver's setup-name patterns — worth a double-check-your-setup nudge. False when the warning is switched off or no pattern matches.",
  );

  registerStartReviewVocabulary(engine, getLivePosition);
}

/**
 * Build the race-start contract bound to a snapshot resolver and its sim
 * reads (#1378). Stays a builder because the `where:` reads the resolver (to
 * gate firing), the reads and the logger; the brief itself is the
 * vocabulary's ({@link registerRaceStartVocabulary}).
 */
export function buildRaceStartContract(
  { getRaceStartSnapshot: getSnapshot, getLatestTelemetry, getSessionClass }: RaceStartContractDeps,
  logger?: ILogger,
): ScenarioContract {
  return {
    id: "pit-crew.race-start",
    when: {
      event: "session.changed",
      where: (e) => {
        const session = getSessionClass();
        const inRace = isRaceSession(session);
        const snapshot = getSnapshot();

        if (!inRace) {
          logger?.info(`race-start where: rejected — session="${sessionCategoryOf(session)}" is not race`);

          return false;
        }

        if (snapshot === null) {
          logger?.info("race-start where: rejected — snapshot is null (no telemetry or session info)");

          return false;
        }

        // Issue #871: the translator's fresh-connect synthesis marks itself
        // with `from: -1`. A fresh connect into a race already underway —
        // post-green (Racing) or post-race (Checkered/CoolDown) — must not
        // replay the grid brief; a restart on the pre-green grid still briefs
        // (starting position + conditions are still actionable). Explicit
        // positive state set (the #647 house style), so a missing/Invalid
        // SessionState briefs rather than suppresses. Defense-in-depth: the
        // translator already latches silently on race + Racing, but the
        // contract owns its firing conditions for harness-fired events.
        const from = (e.data as { from?: number }).from;
        const telemetry = e.telemetry as TelemetryData | null;

        //
        // The connect tick alone is not enough since #1284: the settle wait can
        // hold the fire for up to ten seconds, and a connect during the parade
        // laps can see the green fly inside that window. So the LIVE state is
        // asked too — a brief that would land after the green is refused.
        const live = getLatestTelemetry();
        const underway = (t: TelemetryData | null): boolean => t?.SessionState === SessionState.Racing || isPostRace(t);

        if (from === -1 && (underway(telemetry) || underway(live))) {
          logger?.info("race-start where: rejected — fresh connect into a race already underway");
          logger?.debug(
            `Fresh-connect rejection detail: SessionState=${telemetry?.SessionState} (connect), ${live?.SessionState} (now)`,
          );

          return false;
        }

        logger?.info(
          `race-start where: passed — session="${sessionCategoryOf(session) ?? "unknown"}", position=${snapshot.playerCarPosition ?? "?"}`,
        );

        return true;
      },
    },
    channel: AudioChannel.Voice,
    bus: AudioBus.Voice,
    base: "voice/{voice}",
    family: "race-start",
    // Defer where: + var resolution so telemetry has settled by the time we
    // read TrackWetness / TrackTempCrew / AirTemp / PlayerCarPosition, then
    // keep waiting (issue #1284) until every condition is known or the
    // window closes. See `RACE_START_DELAY_MS` / `START_BRIEF_SETTLE_MAX_MS`.
    triggerDelay: RACE_START_DELAY_MS,
    // Practice and qualifying are session-start's: answer ready at once so a
    // session this brief will refuse neither waits nor logs a settle line.
    settle: {
      pending: () => (isRaceSession(getSessionClass()) ? describeMissingStartConditions(getSnapshot()) : null),
      maxWaitMs: START_BRIEF_SETTLE_MAX_MS,
      pollMs: START_BRIEF_SETTLE_POLL_MS,
    },
    // Queueable (#1284): the brief now fires anywhere from 3 to 10 s after the
    // transition, when other callouts are as likely to hold the bus, and a
    // grid brief a few seconds late is still the grid brief. That is a brief
    // waiting its turn, never one already begun: `dropWhenCut` (#1681) ends a
    // brief the start lights or a spotter call cut, since a long one-off
    // summary is never replayed after the driver has half heard it (Niklas
    // once heard this brief play four times at a start, cut by the lights,
    // then by traffic).
    speakGate: buildStartBriefSpeakGate(getLatestTelemetry),
    queueable: true,
    dropWhenCut: true,
    description:
      "A race session begins and iRacing reports the track conditions, or ten seconds pass — a restart on the pre-green grid included, but not when iRaceDeck connects to a race already under way.",
  };
}

/**
 * What {@link buildRaceStartReviewContract} is built against: the five
 * sim-side reads its fire and speak-time checks ask. Injected rather than
 * imported from the translator (#1378); `registerPitCrew` hands it its
 * resolved deps.
 */
export type RaceStartReviewContractDeps = {
  getLatestTelemetry: LatestTelemetryResolver;
  getPlayerInPitLane: PlayerInPitLaneResolver;
  getRaceFinishedFired: () => boolean;
  getUnderFullCourseCaution: UnderCautionResolver;
  /** The live position, read when the line is due, for the projection check. */
  getLivePosition: LivePositionResolver;
};

/**
 * Why a start-settled event is refused, or `null` when the review may fire —
 * the one list the `where:` asks and logs (spec decision 7). Pure.
 */
function startReviewRefusal({
  getLatestTelemetry,
  getPlayerInPitLane,
  getRaceFinishedFired,
  getUnderFullCourseCaution,
}: RaceStartReviewContractDeps): string | null {
  if (getRaceFinishedFired()) return "the race is over";

  if (playerOnPitRoadOrOutOfCar(getLatestTelemetry(), getPlayerInPitLane())) return "on pit road or out of the car";

  // The translator never publishes this pre-green; the check keeps the
  // fire-time list the same as the speak-time one.
  if (isPreGreen(getLatestTelemetry())) return "the session is back on the grid";

  if (getUnderFullCourseCaution()) return "a full-course caution is out";

  return null;
}

/**
 * Why a review that is due to speak is refused, beyond the pit road the
 * shared gate asks first, or `null` when it may speak. Pure.
 *
 * The last check refuses a review whose live read is in the other projection
 * from the payload's: the multi-class reading changed while it waited. The
 * places were counted in the payload's projection and the number spoken would
 * be in the other, so no grade fits both, and the review says nothing.
 */
function startReviewSpeakRefusal(deps: RaceStartReviewContractDeps, data: StartSettledData | null): string | null {
  if (deps.getUnderFullCourseCaution()) return "a full-course caution is out";

  if (deps.getRaceFinishedFired()) return "the race is over";

  if (isPreGreen(deps.getLatestTelemetry())) return "the session is back on the grid";

  const live = deps.getLivePosition();

  if (data !== null && live !== null && live.isMultiClass !== (data.isMultiClass === true)) {
    return "the multi-class reading changed while it waited";
  }

  return null;
}

/**
 * Build the start review (spec decision 7, issue #1925): one graded line on
 * how the start went and the position now, part way round the first lap.
 *
 * - **Fires** on `position.startSettled`, which the translator publishes at
 *   most once per start, whatever flag is out. The `where:` refuses it once
 *   the race is over for the player, on pit road or out of the car (the
 *   latest tick, #1722, and the translator's pit-lane answer, #1926), back
 *   before the green, and under a full-course caution: the one place the
 *   caution policy lives. A refused fire is dropped, never queued — a verdict
 *   on the start is the wrong line over a crash.
 * - **Speak-time gate**: the shared position gate, asking pit road again and
 *   then the caution, the race end, a session back before the green (an
 *   admin restart while it waited) and a multi-class reading that changed
 *   while it waited ({@link startReviewSpeakRefusal}), each refusal logged
 *   like the `where:`'s and recording nothing, and STAMPING the shared position
 *   window (`window: "stamp"`, #1861) with the number the fire stashed —
 *   `positionReadout.number`'s, or 1 from the grade case on `heldLead` — so
 *   it is never refused on the window, and the overtake and lap readouts in
 *   the next twenty seconds defer to it.
 * - **Scheduling**: `WEIGHT.NORMAL`, above the CHATTER readouts, so a review
 *   waiting beside a lap-one overtake readout plays first and its stamp then
 *   refuses the readout; `queueable`, because the event is a one-shot edge
 *   (#923) and lap one is when the spotter's floor is most likely held; a
 *   twenty-second wait ({@link START_REVIEW_MAX_QUEUE_WAIT_MS}), true for as
 *   long as it waits since the grade is re-read when spoken; `dropWhenCut`,
 *   the briefs' rule (#1681) for a one-off summary; the `race-start` family
 *   #568 reserved for race-only openers; and ended at pit entry like every
 *   position line ({@link POSITION_READOUT_ENDS_ON}). No cooldown: the
 *   translator's latch makes it once per start.
 */
export function buildRaceStartReviewContract(deps: RaceStartReviewContractDeps, logger?: ILogger): ScenarioContract {
  const { getLatestTelemetry, getPlayerInPitLane } = deps;

  return {
    id: RACE_START_REVIEW_SCENARIO_ID,
    description:
      "Part way round the first lap of a race, once the start has settled, with you in the car, off pit road and no full-course caution out; never after a lap-one stop or a pit-lane start.",
    when: {
      event: "position.startSettled",
      where: (e) => {
        const refusal = startReviewRefusal(deps);

        if (refusal !== null) {
          // Once per start, and only the production log can explain a
          // review that was never heard (the #1284 lesson): info, with the
          // reason at debug.
          logger?.info("Start review refused");
          logger?.debug(`Refused because ${refusal}`);

          return false;
        }

        const data = e.data as StartSettledData;

        logger?.info("Start review due");
        logger?.debug(
          `places=${data.places}, from P${data.previousPosition} to P${data.position}, lapsAfterThis=${data.lapsAfterThis ?? "unknown"}`,
        );

        return true;
      },
    },
    speakGate: buildPositionReadoutSpeakGate(getLatestTelemetry, getPlayerInPitLane, {
      description: `${POSITION_READOUT_PIT_ROAD_CLAUSE}, the race is not over or restarted and no full-course caution is out; speaking it holds position readouts off for twenty seconds.`,
      refuses: (ctx) => {
        const refusal = startReviewSpeakRefusal(deps, startSettledData(ctx));

        if (refusal === null) return false;

        logger?.info("Start review refused when due");
        logger?.debug(`Refused because ${refusal}`);

        return true;
      },
      window: () => "stamp",
    }),
    endsOn: POSITION_READOUT_ENDS_ON,
    channel: AudioChannel.Voice,
    bus: AudioBus.Voice,
    base: "voice/{voice}",
    family: "race-start",
    weight: WEIGHT.NORMAL,
    queueable: true,
    maxQueueWaitMs: START_REVIEW_MAX_QUEUE_WAIT_MS,
    dropWhenCut: true,
  };
}

/**
 * Stable identifier for a race-start callout: the grid brief (issue #568) and
 * the start review (issue #1925), each its own opt-in.
 */
export type RaceStartCalloutId = CalloutIdOf<typeof RACE_START_CALLOUTS>;

// `as const` for the compile-time completeness check on `SCENARIO_ID_TO_RACE_START_ID`.
export const RACE_START_SCENARIO_IDS = ["pit-crew.race-start", RACE_START_REVIEW_SCENARIO_ID] as const;

export const SCENARIO_ID_TO_RACE_START_ID: Record<(typeof RACE_START_SCENARIO_IDS)[number], RaceStartCalloutId> = {
  "pit-crew.race-start": "race-start",
  [RACE_START_REVIEW_SCENARIO_ID]: "start-review",
};

/**
 * The clip sources the race-start script draws from directly — the pools it
 * addresses as `pool:<group>/<base>` rather than through a var: the opener and
 * the two position-clause lines under `race-start`, the three conditions intros and
 * the conditions-still-unknown line it borrows from `session-start` (issue
 * #568 reuses the session-start clips; #1284 added the unknown line), and the
 * setup nudge under `setup-warning`. The value-driven clips (the
 * name, the numbers, the wetness) are the vars', whose
 * descriptions name their groups. The completeness tests read this list:
 * the bundled voice must ship at least one clip for each, and the bundled
 * script must reference exactly this set. A `(group, base)` a script
 * addresses is published — renaming a base is a rename in every pack's
 * script and every pack's clip folder.
 *
 * The start review (issue #1925) adds its seven grade lines and the generic
 * poor-start tail under `start-review`, and the "We're currently" lead-in it
 * borrows from `position-intro-worse`; its laps-to-fix lines are
 * `startReview.lapsToFix`'s declared `draws`, and the number is
 * `positionReadout.number`'s.
 */
export const RACE_START_CLIP_SOURCES: readonly { group: string; base: string }[] = [
  { group: "race-start", base: "time-to-race" },
  { group: "race-start", base: "starting-from-pole" },
  { group: "race-start", base: "qualifying-put-us-to" },
  { group: "session-start", base: "track-temp-intro" },
  { group: "session-start", base: "air-temp-intro" },
  { group: "session-start", base: "wetness-intro" },
  { group: "session-start", base: "wetness-unknown" },
  { group: "setup-warning", base: "race" },
  { group: START_REVIEW_GROUP, base: "gained-many" },
  { group: START_REVIEW_GROUP, base: "gained-several" },
  { group: START_REVIEW_GROUP, base: "gained-some" },
  { group: START_REVIEW_GROUP, base: "held" },
  { group: START_REVIEW_GROUP, base: "held-lead" },
  { group: START_REVIEW_GROUP, base: "lost-some" },
  { group: START_REVIEW_GROUP, base: "lost-many" },
  { group: START_REVIEW_GROUP, base: "plenty-left" },
  { group: "position-intro-worse", base: "currently-after" },
];
