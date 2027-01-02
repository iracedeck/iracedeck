/**
 * Position-change callout — issue #566; scripted since #1065.
 *
 * Fires on `lap.completed` when the driver's position changed compared to
 * the previous completed lap. Plays AFTER the lap-time best-lap callout
 * (#555) on laps that produce both, via the engine's **deferred-low**
 * mechanism — NOT via registration order.
 *
 * Why `weight: WEIGHT.CHATTER` + `queueable: true`: when two cross-family
 * default-weight contracts fire on the same event, the scenario engine
 * (`interpreter.ts` `attemptFire`) starts the first one and **silently drops**
 * the second (`bus busy`, no preemption rule matches). A `queueable` contract
 * is *deferred* and replayed once the bus goes idle (see `finishFire` →
 * `drainPending`). Lap-time stays default `WEIGHT.NORMAL`; position is
 * `WEIGHT.CHATTER` + `queueable: true` so it queues behind. The deferred replay
 * carries the original event payload, and the vocabulary reads THAT payload
 * (`ctx.data`, see `snapshotOf`), so the replay speaks the lap that fired it.
 *
 * Both contracts share the `lap.completed` trigger but sit on different
 * families (`lap-time` vs `position`), so neither preempts the other.
 *
 * The code decides WHETHER and WHEN the callout fires; WHAT it says is the
 * active voice's `callouts.json` under the same id
 * (`scenarios["pit-crew.position-change"]`), paired at `setScripts` time.
 * The bundled script is one `case` on `position.readoutShape` — the three
 * mutually exclusive shapes the closures used to pick with nested `if`s:
 *
 *   invalid-lap  <didn't count>  "That lap didn't count."  (pool:position-invalid-lap/that-lap-didnt-count)
 *                <currently>     "We're currently"        (pool:position-intro-worse/currently-after; invalid laps
 *                                                          never get the "better" framing or pole)
 *                <number>        pee one / pee two / … / pee sixty four  ({{position.number}})
 *   pole         <pole>          "That puts us on pole."  ({{position.pole}}, self-contained)
 *   standard     <intro>         that-puts-us-to  OR  currently  ({{position.intro}})
 *                <number>        pee one / … / pee sixty four   ({{position.number}})
 *
 * The engine wraps the body in the voice's radio frame. The shape is a case
 * rather than two conditions because exactly one applies per lap and a pack
 * may phrase each independently; the vocabulary is registered by
 * {@link registerPositionVocabulary}:
 *   - **Qualifying**: driver gained positions OR `previousPosition` is unset
 *     (first valid lap — `isFirstValid: true` aligns with #555) →
 *     "That puts us to <break /> pee N." ("better" intro). Driver lost
 *     positions OR position unchanged on a non-PB lap → "We're currently
 *     <break /> pee N." ("worse" intro). Position unchanged on a PB lap →
 *     `where:` short-circuits, contract silent (lap-time-best already
 *     narrates the lap). Improvement to effective P1 in qualifying →
 *     "That puts us on pole." (one clip, no number — the pole shape).
 *     A qualifying lap the sim did not count (`lapIsValid === false`, issue
 *     #572; since #1582 that is the sim's own verdict — for iRacing a lap it
 *     wrote no time for — carried as the refused `lap.completed`) →
 *     "That lap didn't count. We're currently <break /> pee N." — the
 *     invalid-lap shape beats the pole / "better" shapes unconditionally,
 *     and fires on every such lap, a held place included. With no position
 *     to read (a refused first lap) the first sentence plays alone. Nothing
 *     here reads the lap time.
 *   - **Race** (issue #569): every direction uses the "currently" intro —
 *     race standings don't follow from lap times, so "That puts us to P3"
 *     reads wrong; "We're currently P3" works whether you gained or lost
 *     the place. The pole shape is never taken (qualifying-only).
 *     Hold-position status is owned by the every-3-laps race-status
 *     callout; the position-change callout in race fires only on real
 *     changes.
 *
 * The "effective" position picks between class and overall based on the
 * payload's `isMultiClass` flag (translator-resolved from session info):
 *   - Multi-class series → `classPosition` (drivers in multi-class care
 *     about their class standing, not the overall mixed-field order).
 *   - Single-class → `position` (overall).
 *
 * The var and case resolvers read the `lap.completed` payload of the fire
 * itself (`ctx.data`) — the same payload the `where:` decided on — and fall
 * back to the plugin's most recent `lap.completed` snapshot (the closure
 * shared with the lap-time contract) only for a fire with no such event
 * behind it, an imperative `fire(id)`. A deferred replay therefore speaks
 * the frozen lap's position rather than whatever position the driver holds
 * when the engineer finally gets bus time — and rather than whatever lap
 * the plugin's snapshot has moved on to.
 *
 * `where:` filters:
 *   - **Qualifying or race** — qualifying fires on every lap update
 *     (improvement, worsening, or hold-status on a non-PB lap). Race only
 *     fires on real changes (improvement / worsening / first-fix); the
 *     hold-position status is owned by the every-3-laps race-status callout
 *     (issue #569) so we don't double-narrate. Practice / test stay silent.
 *     See `isAnnounceableSessionType` for the rationale.
 *   - A position with no `position-number` clip for the active voice aborts
 *     the whole callout at expansion (issues #835/#836) — the clips that
 *     exist define the speakable range; never a partial readout.
 *   - Position change detected OR (qualifying only) position unchanged on a
 *     non-PB lap (the status-update path; see `positionChangeIsAnnounceable`).
 *   - Not on pit road, and in the car (spec 2026-11-18, issue #1722), in
 *     every session — and again, first, at speak time, so a readout queued
 *     on track and still waiting when the car reaches pit road is dropped,
 *     never held — and not an in lap, which may be published after the car
 *     has merged (`lapEnteredPitRoad`). See `buildPositionContract`.
 *
 * Sentinel: when neither overall nor class position is populated (e.g.
 * `PlayerCarPosition === 0` on a session reset), the contract does NOT
 * fire — with one exception: a qualifying lap the sim did not count fires
 * without a position (issue #1582, a refused first lap has none), so the
 * driver still hears "That lap didn't count." The bundled script wraps
 * that shape's intro and number in an `optional` group, and
 * `position.number` resolving to `null` drops the group rather than the
 * line, so the first sentence plays alone.
 *
 * The family's second contract, `pit-crew.position-pit-visit` (issue
 * #1756), says what the player's own visit to pit road cost or gained once the
 * order has settled after it: see {@link buildPositionPitVisitContract}.
 */
import { AudioBus, AudioChannel } from "@iracedeck/audio-service";
import { type CalloutIdOf, POSITION_CALLOUTS } from "@iracedeck/callout-settings";
import type { SimEventOf } from "@iracedeck/event-bus";

import { poolRef, WEIGHT } from "../../dsl.js";
import type { ScenarioContext, ScenarioContract } from "../../dsl.js";
import type { IScenarioEngine } from "../../interpreter.js";
import type { UnderCautionResolver } from "./caution.js";
import {
  buildPositionReadoutSpeakGate,
  canAnnouncePosition,
  getPositionWindow,
  lapEnteredPitRoad,
  type LatestTelemetryResolver,
  liveCurrentlyAnnounceable,
  type LivePositionResolver,
  lowerFirst,
  type PlayerInPitLaneResolver,
  playerOnPitRoadOrOutOfCar,
  POSITION_READOUT_ENDS_ON,
  POSITION_READOUT_PIT_ROAD_CLAUSE,
  POSITION_READOUT_SPEAK_GATE_DESCRIPTION,
  POSITION_READOUT_SUPERSEDE_GROUP,
  type PositionWindow,
  restorePositionWindow,
  selectLivePosition,
  stashSpokenPosition,
} from "./position-readout.js";

/**
 * Resolver for the most recent `lap.completed` payload — shared with the
 * lap-time contract (same data, same cache, different consumers). The
 * plugin owns the cache; the contracts just read.
 */
export type LapCompletedSnapshotResolver = () => SimEventOf<"lap.completed">["data"] | null;

const POSITION_GROUP_INTRO_BETTER = "position-intro-better";
const POSITION_GROUP_INTRO_WORSE = "position-intro-worse";
const POSITION_GROUP_INTRO_POLE = "position-intro-pole";
const POSITION_GROUP_NUMBER = "position-number";

/**
 * Pick the position pair the engineer should announce. Multi-class series
 * read class-position; single-class (or unknown) read overall. Returns
 * `null` when neither side is available — the contract stays silent.
 */
export function selectEffectivePosition(
  snapshot: SimEventOf<"lap.completed">["data"],
): { current: number; previous: number | undefined } | null {
  const useClass = snapshot.isMultiClass === true;
  const current = useClass ? snapshot.classPosition : snapshot.position;
  const previous = useClass ? snapshot.previousClassPosition : snapshot.previousPosition;

  if (typeof current !== "number" || current <= 0) return null;

  return { current, previous: typeof previous === "number" && previous > 0 ? previous : undefined };
}

/**
 * Whether a position callout should fire for this snapshot. Four trigger
 * cases (always require an in-range position):
 *   - **First fix** — no `previousPosition` baseline (e.g. driver's first
 *     valid lap of the session): speak as "better" — "That puts us to P[N]".
 *   - **Improved** — `current < previous`: speak as "better".
 *   - **Worsened** — `current > previous`: speak as "worse" — "We're currently P[N]".
 *   - **Unchanged on a non-PB lap** — `current === previous && !isBest`:
 *     speak as "worse" — "We're currently P[N]". This is the "status update"
 *     case (every lap gets some feedback; a slow lap that holds position
 *     still confirms standings to the driver).
 *
 * **Unchanged on a PB lap** stays silent — `lap-time-best` already speaks for
 * that lap ("That was your best lap yet. 1:23.4."). Stacking a "P5"
 * status on top would be redundant noise.
 */
export function positionChangeIsAnnounceable(snapshot: SimEventOf<"lap.completed">["data"]): boolean {
  const effective = selectEffectivePosition(snapshot);

  if (!effective) return false;

  if (effective.previous === undefined) {
    // No baseline — first fix, speak as better.
    return true;
  }

  if (effective.current !== effective.previous) {
    // Position changed (improved or worsened).
    return true;
  }

  // Position unchanged. In race, the every-3-laps race-status callout
  // (issue #569) owns the hold-position status updates, so we stay silent
  // here to avoid stacking two callouts on the same lap. In qualifying the
  // status update fires unless lap-time-best is already handling this lap
  // (PB or first-valid): `isBest === true` is the condition lap-time-best
  // fires on; `isFirstValid` always coincides with `isBest`, so checking
  // `isBest` alone is sufficient to avoid double-narrating.
  if (snapshot.sessionType === "race") return false;

  return snapshot.isBest !== true;
}

/**
 * Whether the snapshot represents a position improvement (or first fix).
 * Drives intro selection: `true` → "better" intro, `false` → "worse".
 */
function isBetterChange(snapshot: SimEventOf<"lap.completed">["data"]): boolean {
  const effective = selectEffectivePosition(snapshot);

  if (!effective) return false;

  if (effective.previous === undefined) return true;

  return effective.current < effective.previous;
}

/**
 * Whether the snapshot represents the driver achieving pole position in
 * qualifying — i.e. an improvement to the effective P1. Triggers a
 * dedicated "That puts us on pole." line instead of the generic
 * "That puts us to P1.".
 *
 * Conditions:
 *   - Session type is qualifying (the only session the contract fires in
 *     at all; this check is technically redundant after
 *     `isAnnounceableSessionType` but kept as a self-documenting guard).
 *   - Effective current position is 1.
 *   - It's an improvement: no prior baseline OR previous > current. Holding
 *     P1 on a slow lap stays on the standard status line ("We're currently
 *     P1") because the user has already heard the pole call.
 */
function isPoleAchievement(snapshot: SimEventOf<"lap.completed">["data"]): boolean {
  if (snapshot.sessionType !== "qualifying") return false;

  const effective = selectEffectivePosition(snapshot);

  if (!effective) return false;

  if (effective.current !== 1) return false;

  // Improvement to P1 (or first fix at P1) — "on pole". Holding P1 falls
  // through to the standard status line.
  return effective.previous === undefined || effective.current < effective.previous;
}

/**
 * Whether the snapshot is in a session type that should produce a position
 * callout. **Qualifying and race** — in qualifying every lap update fires
 * (improvement, worsening, or status hold on a non-PB lap); in race only
 * the real change cases fire (issue #569) because the every-3-laps
 * race-status callout owns the hold-position status updates. Practice and
 * test sessions stay silent. `undefined` (unresolved session info) defaults
 * to silent so a misconfigured tick never produces an unintended fire.
 */
function isAnnounceableSessionType(snapshot: SimEventOf<"lap.completed">["data"]): boolean {
  return snapshot.sessionType === "qualifying" || snapshot.sessionType === "race";
}

/**
 * A qualifying lap the sim did not count (issue #572; since #1582 the sim's
 * own verdict, for iRacing a lap it wrote no time for): the invalid-lap
 * shape, said whether or not the lap left a position to read.
 */
function isRefusedQualifyingLap(snapshot: SimEventOf<"lap.completed">["data"]): boolean {
  return snapshot.sessionType === "qualifying" && snapshot.lapIsValid === false;
}

/**
 * The keys of the `position.readoutShape` case — the closed set of shapes a
 * position readout takes. Published with the case, so the type is the
 * declared key set and nothing else.
 */
export type PositionReadoutShape = "invalid-lap" | "pole" | "standard";

/**
 * The declared key set of `position.readoutShape`, each with the description
 * the generated reference (#1066) shows a pack author.
 *
 * @internal Exported for testing — the test enumerates the reachable
 * snapshots and checks the resolver returns nothing outside this set.
 */
export const POSITION_READOUT_SHAPE_KEYS: Readonly<Record<PositionReadoutShape, string>> = {
  "invalid-lap":
    "A qualifying lap iRacing did not count (track limits, a pit-lane violation) — the didn't-count line, then the current position with the plain intro when the lap left one (a refused first lap has none); never the pole line or the better framing.",
  pole: "An improvement to first place in qualifying — the lap put the driver on pole, said as one self-contained line with no number.",
  standard:
    "Any other readout — the intro (that-puts-us-to for a gain in qualifying, we're-currently otherwise) and the position number.",
};

/**
 * The readout shape for a snapshot, in the closures' precedence: the
 * invalid-lap shape beats everything (issue #572 — an invalid lap can't earn
 * a "better" framing even if standings shifted from others' laps), then the
 * qualifying pole shape, then the standard intro + number. `null` with no
 * snapshot — the case then takes the script's `default` branch, which the
 * bundled script leaves absent, so nothing plays: the same silence the
 * closures produced when their var resolvers found no snapshot.
 *
 * @internal Exported for testing.
 */
export function resolvePositionReadoutShape(
  snapshot: SimEventOf<"lap.completed">["data"] | null,
): PositionReadoutShape | null {
  if (!snapshot) return null;

  if (isRefusedQualifyingLap(snapshot)) return "invalid-lap";

  if (isPoleAchievement(snapshot)) return "pole";

  return "standard";
}

/**
 * The lap snapshot a fire is about: the fire's own `lap.completed` payload
 * when it has one — a deferred replay keeps its event, so this is the lap
 * that fired it however many laps the plugin's snapshot has moved on by —
 * else the plugin's latest snapshot, for an imperative fire.
 */
function snapshotOf(ctx: ScenarioContext, getSnapshot: LapCompletedSnapshotResolver) {
  return ctx.event?.event === "lap.completed" ? (ctx.data as SimEventOf<"lap.completed">["data"]) : getSnapshot();
}

/**
 * Register the vocabulary the position scripts reference (issue #1065): the
 * readout-shape case and the three vars of the position change, and the
 * `position.pitVisitChange` case of the pit-stop line (issue #1756). Must run
 * before {@link buildPositionContract} and
 * {@link buildPositionPitVisitContract} are registered so the first
 * `setScripts` compile sees them. Every resolver reads the fire's own payload
 * at expansion time (`snapshotOf`, {@link resolvePitVisitChange}); the race
 * number reads the live position (issue #574). The pit-stop line's number is
 * `positionReadout.number` (`registerPositionReadoutVocabulary`).
 */
export function registerPositionVocabulary(
  engine: Pick<IScenarioEngine, "defineVar" | "defineCase">,
  getSnapshot: LapCompletedSnapshotResolver,
  getLivePosition: LivePositionResolver = () => null,
): void {
  engine.defineCase(
    "position.readoutShape",
    (ctx) => resolvePositionReadoutShape(snapshotOf(ctx, getSnapshot)),
    POSITION_READOUT_SHAPE_KEYS,
    "Which shape the position readout takes for the lap just completed: an invalidated qualifying lap, a lap that put the driver on pole, or the standard intro and number. Exactly one applies per lap; the invalid-lap shape takes precedence.",
  );

  engine.defineVar(
    "position.intro",
    (ctx) => {
      const s = snapshotOf(ctx, getSnapshot);

      if (!s) return null;

      // In race, force the "currently" intro for every direction (issue #569).
      // "That puts us to P3" implies lap-times-drive-standings — true in
      // qualifying, semantically wrong in race where position changes from
      // overtakes and pit stops rather than from the lap just completed.
      // "We're currently P3" reads correctly as a standings status regardless
      // of whether you gained or lost the place.
      if (s.sessionType === "race") {
        return poolRef(POSITION_GROUP_INTRO_WORSE, "currently");
      }

      return isBetterChange(s)
        ? poolRef(POSITION_GROUP_INTRO_BETTER, "that-puts-us-to")
        : poolRef(POSITION_GROUP_INTRO_WORSE, "currently");
    },
    "The lead-in of a position readout, chosen by what the lap did: position-intro-better/that-puts-us-to for a gain (or a first fix) in qualifying, position-intro-worse/currently for a loss, a held place, or any lap in a race, where standings do not follow from lap times. A fragment of the sentence — keep it required before position.number.",
  );

  engine.defineVar(
    "position.number",
    (ctx) => {
      const s = snapshotOf(ctx, getSnapshot);

      if (!s) return null;

      // Race: read the position LIVE at speak-time (issue #574) so a deferred
      // readout reflects the position NOW, not the value frozen at S/F. The
      // change-detection in `where:` still uses the snapshot — live drives only
      // the spoken number.
      if (s.sessionType === "race") {
        const n = selectLivePosition(getLivePosition());

        if (n === null) return null;

        // The race position this line states, for the fire's gate to record
        // in the shared window (issue #1861).
        stashSpokenPosition(ctx, n);

        return poolRef(POSITION_GROUP_NUMBER, String(n));
      }

      // Qualifying: the "that puts us to / on pole" flow needs the before/after
      // comparison, so it stays on the frozen lap snapshot. It stashes no
      // position: it speaks the lap's frozen result, which the shared window
      // never covers, and the gate consults no window here (issue #1861).
      const effective = selectEffectivePosition(s);

      return effective ? poolRef(POSITION_GROUP_NUMBER, String(effective.current)) : null;
    },
    'The driver\'s position as a spoken number, drawn from the position-number group (position-number/4 is "P4"): the position the lap just completed left the driver in during qualifying, and the live position at the moment it is spoken during a race — class position in a multi-class session either way. The point of the readout, so a script keeps it required.',
  );

  // Self-contained "That puts us on pole." clip — replaces both the intro
  // and the number when the qualifying-pole shape applies. See
  // `isPoleAchievement` for the trigger conditions.
  engine.defineVar(
    "position.pole",
    (ctx) => {
      const s = snapshotOf(ctx, getSnapshot);

      if (!s) return null;

      return poolRef(POSITION_GROUP_INTRO_POLE, "that-puts-us-on-pole");
    },
    'The self-contained pole line, position-intro-pole/that-puts-us-on-pole ("That puts us on pole.") — a complete sentence that replaces the intro and the number when the lap put the driver on pole in qualifying.',
  );

  // How many places the player's own pit visit cost or gained (issue #1756),
  // from the fire's own `position.pitVisitSettled` payload; `null` for any
  // other fire.
  engine.defineCase(
    "position.pitVisitChange",
    resolvePitVisitChange,
    PIT_VISIT_CHANGE_KEYS,
    "How many places the driver's own visit to pit road cost or gained, a pit stop or a drive-through, counted car by car from just before the pit lane to when the order settled after the car is back on the track, in class in a multi-class race. Resolves only for this callout; the case says nothing when it cannot be sure that no place was lost.",
  );
}

/**
 * Whether a fire is a race readout, read from its own `lap.completed` payload
 * — the same field the `where:` reads. An imperative `fire(id)` carries no
 * event, so it is not one.
 */
function isRaceFire(ctx: ScenarioContext): boolean {
  return (ctx.data as SimEventOf<"lap.completed">["data"] | null)?.sessionType === "race";
}

/**
 * Build the position-change contract. Takes an optional `getRaceFinishedFired`
 * so the `where:` short-circuits on the final lap of a race (issue #569) and
 * the live-position resolver the race path gates on (issue #574). Without the
 * race-finished gate, a position change on the final lap would queue "We're
 * currently P[n]" behind race-end and play after the result speech — same
 * `weight: WEIGHT.CHATTER` + `queueable: true` as race-end with no shared
 * family, so the engine defers but does not drop it. Default `() => false`
 * (race never ends) preserves legacy behavior for tests / qualifying. The
 * snapshot resolver is NOT a contract dep any more: the `where:` decides from
 * the event payload, and every shape decision the closures made from the
 * snapshot is the vocabulary's ({@link registerPositionVocabulary}).
 *
 * `getUnderFullCourseCaution` silences the ordinary status readout while a
 * full-course caution is out (issue #1127). Under caution the running order
 * freezes and the OFFICIAL positions merely catch up to it as the pace car
 * picks up the field — the driver lost no places, but this callout has no way
 * to say that, only "We're currently P14" as if fourteen positions had just
 * changed hands. The race position is instead read out deliberately by the
 * caution sequence's own position call, a third of the way into the last
 * caution lap (the restart call itself says only "Green, green, green!").
 *
 * The caution is asked twice (issue #1171), as the race status and the gap
 * calls ask it. The `where:` refuses a lap that completes while a caution is
 * out, which keeps the fire out of the bus's queue. That alone is not enough,
 * because the contract is queueable: a readout accepted under green waits
 * behind the lap-time readout of its own lap, and a queued fire re-expands
 * and meets its `speakGate` when the bus idles, never its `where:`. With the
 * caution thrown in between it would say "We're currently P14" behind the
 * pace car, so the gate asks again — in the race branch, BEFORE the cooldown
 * claim, since a claim followed by a refusal would burn twenty seconds of
 * every position readout for one nobody heard. `wasCaution` stays a
 * `where:`-only check: it is a fact about the completed lap, settled when the
 * event was emitted. The residual `race-status.ts` states applies here too:
 * a readout already admitted and then cut by an interrupting call replays
 * whole without being asked again, whenever the caution came out. Pit road
 * has no such residual for the most part: the contract is ended at pit entry
 * (`POSITION_READOUT_ENDS_ON`, issue #1722), which drops such a stash. What
 * is left is a replay landing while the surface already reads the pit lane
 * and `OnPitRoad`, whose edge the end fires on, has not yet turned true.
 *
 * Default `() => false` preserves legacy behavior for tests / the harness
 * that don't supply a closure.
 *
 * `getLatestTelemetry` and `getPlayerInPitLane` keep the readout silent on
 * pit road and out of the car (spec 2026-11-18, issue #1722; the pit-lane
 * read since #1926) — in qualifying too, and for an
 * imperative fire. On pit road the order is in flux: places lost to a stop
 * are mostly won back after it, and the driver is busy with the limiter, the
 * box and the exit. It is asked in the `where:`, so a fire on pit road
 * never enters the queue, and first in the speak-time gate, so a readout
 * queued on track and still waiting when the car reaches pit road is dropped
 * — never held for the exit, where it would read out a position still
 * settling. The `where:` also refuses an in lap (`lapEnteredPitRoad`), since
 * a lap that crossed the line on pit road can be published after the car has
 * merged. Nothing catches up after the stop: the next lap completed on track
 * with a change, the out lap included, states the position as it then is.
 * Each defaults to `() => null`, which never refuses; `registerPitCrew`
 * passes `PitCrewDeps.getLatestTelemetry` and `PitCrewDeps.getPlayerInPitLane`.
 */
export function buildPositionContract(
  getRaceFinishedFired: () => boolean = () => false,
  getLivePosition: LivePositionResolver = () => null,
  getUnderFullCourseCaution: UnderCautionResolver = () => false,
  getLatestTelemetry: LatestTelemetryResolver = () => null,
  getPlayerInPitLane: PlayerInPitLaneResolver = () => null,
): ScenarioContract {
  return {
    id: "pit-crew.position-change",
    description:
      "You finish a qualifying or race lap in a new position, a non-best qualifying lap, your first timed lap or an uncounted qualifying lap — off pit road, no in lap or caution, once per 20 s in a race.",
    when: {
      event: "lap.completed",
      where: (ev) => {
        if (ev.event !== "lap.completed") return false;

        // Full-course caution — the frozen running order catching up to the
        // official positions is not a position change (issue #1127); the
        // caution sequence's own position call reads the race position out on
        // the last caution lap.
        if (getUnderFullCourseCaution()) return false;

        // On pit road or out of the car (issue #1722), in every session: the
        // order is in flux there. Refused here so the fire never enters the
        // queue; the gate asks again for a readout queued on track.
        if (playerOnPitRoadOrOutOfCar(getLatestTelemetry(), getPlayerInPitLane())) return false;

        const data = ev.data as SimEventOf<"lap.completed">["data"];

        // …and an in lap says nothing either, even one published after the
        // car merged (issue #1722, `lapEnteredPitRoad`): a lap that ends in
        // the pit lane, a refused qualifying lap included, is silent.
        if (lapEnteredPitRoad(data)) return false;

        // …nor is the lap that ENDS one, completed seconds after the green
        // with the gate above already open (second review, R16): the order is
        // still settling out of the restart, and the number read here would
        // land as the driver heads into turn one.
        if (data.wasCaution === true) return false;

        if (!isAnnounceableSessionType(data)) return false;

        // A qualifying lap the sim did not count is always said (issue #572),
        // with no position too (issue #1582): "That lap didn't count." alone.
        if (isRefusedQualifyingLap(data)) return true;

        // Change-detection (improved / worsened / first-fix / qualifying hold)
        // is decided from the frozen lap snapshot.
        if (!positionChangeIsAnnounceable(data)) return false;

        // Qualifying path: snapshot drives both the decision and the readout.
        if (data.sessionType !== "race") return true;

        // Race path (issue #574): the spoken number is read LIVE at speak-time,
        // so gate on the live position being readable + share the cooldown.
        //
        // Race finished — defer to race-end (issue #569). The diff sets the
        // latch synchronously before publishing `lap.completed`, so by the
        // time this where: runs the latch reads true on the final lap.
        if (getRaceFinishedFired()) return false;

        if (!liveCurrentlyAnnounceable(getLivePosition())) return false;

        // LAST gate, and a pure cadence check only — the claim is the gate's
        // (issue #1137), so a fire the script cannot expand never burns the
        // window.
        return canAnnouncePosition();
      },
    },
    // The shared position-readout gate (every readout's since issue #1722),
    // in this contract's shape:
    //
    //   - Pit road and the car are asked FIRST, in every session and for an
    //     imperative fire too (issue #1722): a readout queued on track and
    //     still waiting when the car reaches pit road is dropped, not held.
    //   - The caution is asked in the race branch only, and before the claim
    //     (issue #1171): a readout queued under green that comes to speak
    //     behind the pace car is refused without burning the window, so the
    //     first readout after the green still speaks.
    //   - The race branch alone claims the shared cooldown, with the number
    //     `position.number` stashed (issue #1861) — the qualifying path
    //     never consulted it (`"none"`), because the snapshot drives both the
    //     decision and the readout there. Read from the fire's own event, the
    //     same field (and the same type) the `where:` reads; an imperative
    //     `fire(id)` carries no event and so records nothing, as it never did.
    //
    // Whichever branch it takes, the gate takes the fire's stash first; an
    // admitted readout commits the intro decision its expansion stashed, and
    // a refused one leaves nothing behind (issue #1138). The bundled script
    // speaks through `position.intro`, which decides from the frozen lap
    // payload and records nothing — but a
    // pack may name `positionReadout.intro` here instead, and its decision
    // must then be committed by whichever branch admits, the qualifying one
    // that consults no window included. The shared gate takes it before
    // anything can refuse.
    speakGate: buildPositionReadoutSpeakGate(getLatestTelemetry, getPlayerInPitLane, {
      // The shared clauses, qualified: this contract alone also fires in
      // qualifying, where neither the caution nor the window is consulted.
      description: `${POSITION_READOUT_PIT_ROAD_CLAUSE}; in a race, no full-course caution is out and ${lowerFirst(POSITION_READOUT_SPEAK_GATE_DESCRIPTION)}`,
      refuses: (ctx) => isRaceFire(ctx) && getUnderFullCourseCaution(),
      window: (ctx) => (isRaceFire(ctx) ? "claim" : "none"),
    }),
    // Ended at pit entry (issue #1722): see `POSITION_READOUT_ENDS_ON`.
    endsOn: POSITION_READOUT_ENDS_ON,
    channel: AudioChannel.Voice,
    bus: AudioBus.Voice,
    base: "voice/{voice}",
    // `weight: WEIGHT.CHATTER` + `queueable: true` so the engine *defers* this
    // contract when the bus is busy (typically because the lap-time-best callout
    // fires on the same `lap.completed` event and grabs the Voice bus first).
    // Without `queueable`, a default-weight contract would hit the
    // dropped-on-busy-bus path in `interpreter.ts` `attemptFire` and the user
    // would never hear the position update on a PB lap. See the file header for
    // the full rationale.
    weight: WEIGHT.CHATTER,
    queueable: true,
    family: "position",
    supersedeGroup: POSITION_READOUT_SUPERSEDE_GROUP,
  };
}

// ─── Places gained or lost in the player's own pit visit (issue #1756) ────
//
// The translator publishes `position.pitVisitSettled` once per visit to pit
// road, a stop or a drive-through, about ten seconds after the car rejoined the
// circuit at the blend line, with the positions before the pit lane and now and
// the places lost, counted car by car and negative for a gain, for every
// outcome alike (spec 2026-11-22, decisions 5a and 7). This line speaks a loss
// and a gain, "We lost positions during the pit. We're currently P8.", and a
// visit that changed nothing when that is certain (issue #2027): "We didn't
// lose any positions during the pit." The translator holds the overtake diff for the whole
// window, so no other line describes a place that changed hands in it
// (decision 6), and that hold is the translator's — switching this line off
// leaves it in force.

/** A `position.pitVisitSettled` payload. */
type PitVisitSettled = SimEventOf<"position.pitVisitSettled">["data"];

/**
 * The places the visit cost, a stop or a drive-through: the payload's
 * `placesLost`, the translator's
 * car-by-car count (decision 5a), already in the player's class in a
 * multi-class race. Never the difference of the two positions, which a car
 * that joined, left or was left out moves without counting. Positive for a
 * loss, zero for no change, negative for a gain. `null` when the count is not
 * a whole number, or when the settled position in the projection the
 * readout's number speaks in (`selectLivePosition`: class when
 * `isMultiClass`, overall otherwise) is missing or not a real position, so
 * the line stays silent rather than guess.
 */
export function placesLostInPitVisit(data: PitVisitSettled): number | null {
  const settled = data.isMultiClass === true ? data.classPosition : data.position;

  if (typeof settled !== "number" || settled <= 0) return null;

  return typeof data.placesLost === "number" && Number.isInteger(data.placesLost) ? data.placesLost : null;
}

/**
 * Whether a visit that changed no places may be called one (issue #2027): a
 * flat "we didn't lose any" is false with one car missed, so some car was
 * behind to lose a place to and none of them may have cost one without
 * certainty. Nor may
 * `position` be a worse place than the one before the visit, or unknown to be:
 * "We didn't lose any positions. We're currently P6." after P5 contradicts
 * itself.
 *
 * @param position - The place the line would state: the settled one at the trigger, the live one as it is spoken
 */
function isSureOfNoPlacesLost(data: PitVisitSettled, position: number | null): boolean {
  const before = data.isMultiClass === true ? data.previousClassPosition : data.previousPosition;

  if (!(data.carsBehindCounted >= 1) || data.carsBehindUncounted !== 0) return false;

  return position !== null && typeof before === "number" && before > 0 && position <= before;
}

/** The keys of the `position.pitVisitChange` case. */
export type PitVisitChangeKey = "lost-one" | "lost-several" | "gained-one" | "gained-several" | "level";

/**
 * The declared key set of `position.pitVisitChange`, each with the description
 * the generated reference (#1066) shows a pack author.
 *
 * @internal Exported for testing — the test checks the resolver returns
 * nothing outside this set.
 */
export const PIT_VISIT_CHANGE_KEYS: Readonly<Record<PitVisitChangeKey, string>> = {
  "lost-one": "The visit cost one place.",
  "lost-several": "The visit cost two or more places.",
  "gained-one": "The visit gained one place.",
  "gained-several": "The visit gained two or more places.",
  level: "The visit cost no places and gained none.",
};

/**
 * What a visit did to the player's place, or `null` when there is nothing to
 * say: the settled position is unknown, or a count of zero is not certain
 * ({@link isSureOfNoPlacesLost}). The contract's `where:` and the words both
 * ask this, so they cannot disagree.
 */
function pitVisitChangeOf(data: PitVisitSettled): PitVisitChangeKey | null {
  const lost = placesLostInPitVisit(data);

  if (lost === null) return null;

  if (lost === 0) {
    const settled = data.isMultiClass === true ? data.classPosition : data.position;

    return isSureOfNoPlacesLost(data, settled ?? null) ? "level" : null;
  }

  if (lost > 0) return lost === 1 ? "lost-one" : "lost-several";

  return lost === -1 ? "gained-one" : "gained-several";
}

/**
 * What the fire's own visit did to the player's place, as a
 * `position.pitVisitChange` key: which way, and one place or more, or level,
 * for a `position.pitVisitSettled` fire; `null` for every other fire — another
 * event, an imperative `fire(id)`, a visit that changed nothing as far as the
 * count can tell, or one whose settled position is unknown. Read from the fire's own
 * payload, the one the `where:` decided on, so a fire that waited in the queue
 * says what its visit did.
 *
 * @internal Exported for testing.
 */
export function resolvePitVisitChange(ctx: Pick<ScenarioContext, "event" | "data">): PitVisitChangeKey | null {
  if (ctx.event?.event !== "position.pitVisitSettled") return null;

  return pitVisitChangeOf(ctx.data as PitVisitSettled);
}

/**
 * Whether the fire says "no places lost" and a place has gone since: the
 * number is read live and the line can wait, so the position is asked again
 * as it is spoken (issue #2027). Only that line: a loss or a gain stays true
 * whatever happened after it.
 */
function isOvertakenByAPlaceLost(
  ctx: Pick<ScenarioContext, "event" | "data">,
  getLivePosition: LivePositionResolver,
): boolean {
  if (resolvePitVisitChange(ctx) !== "level") return false;

  return !isSureOfNoPlacesLost(ctx.data as PitVisitSettled, selectLivePosition(getLivePosition()));
}

/** The live reads the pit-stop line asks, every one required: a caller that leaves one out would lose a refusal. */
export type PositionPitVisitDeps = {
  /** The player's race is over (`race.finished` latched) — no position line starts after it, a cut line's replay aside. */
  getRaceFinishedFired: () => boolean;
  /** A full-course caution is out (`PitCrewDeps.getUnderFullCourseCaution`). */
  getUnderFullCourseCaution: UnderCautionResolver;
  /** The latest tick, for the out-of-car half of the pit-road check (issue #1722). */
  getLatestTelemetry: LatestTelemetryResolver;
  /** The translator's pit-lane answer (issue #1926). */
  getPlayerInPitLane: PlayerInPitLaneResolver;
  /** The live position, for the "no places lost" line's second look (issue #2027). */
  getLivePosition: LivePositionResolver;
};

/** The pit-stop line's id. */
export const POSITION_PIT_VISIT_ID = "pit-crew.position-pit-visit";

/**
 * Build the places-gained-or-lost-in-the-pits line (issue #1756, spec
 * decision 8).
 *
 * **Trigger.** `position.pitVisitSettled`, a stop or a drive-through alike
 * (Niklas, 2026-12-21), admitted when it lost or gained at least one place by
 * the payload's car-by-car count ({@link placesLostInPitVisit}) or is known to
 * have changed none ({@link pitVisitChangeOf}, issue #2027), the race is
 * not finished for the player, the player is in the car and off pit road
 * (#1722), and no full-course caution is out. The event carries facts, this
 * line is the one policy on them.
 *
 * **Speak-time gate.** The shared position gate: pit road and the car first,
 * then the caution, then for a level visit whether a place has gone since
 * ({@link isOvertakenByAPlaceLost}), then a STAMP of the shared window with the number
 * `positionReadout.number` stashed (#1861) — never refused on the window,
 * since this is one-shot news a refusal would lose for good, yet the
 * readouts in the twenty seconds after it defer to it. The script says the
 * "We're currently" clip directly, so no intro decision is stashed or
 * committed.
 *
 * **Scheduling.** `WEIGHT.CHATTER`, queueable because the event is a one-shot
 * edge (#923), waiting up to 20 s because the news stays true while it waits
 * (the number is read live and the gate re-checks pit road and the caution),
 * and behind a still-waiting exit readback or tire-wear report, the stop's own
 * lines. No family and the default supersede group: a heavier line arriving
 * while this one plays waits rather than replacing it, and a newer ordinary
 * readout can never replace it while it waits. Ended at pit entry like every
 * position line (`POSITION_READOUT_ENDS_ON`).
 *
 * **Cut and not coming back.** The window its stamp started is put back
 * (`release`), so the readout of a place just lost is not held back by a line
 * whose number nobody heard (issue #2027).
 *
 * **Accepted residual.** A line cut before its end replays asking only for a
 * level visit's lost place, so it can land under a caution that came out after
 * the cut, or after the player's chequered flag, ahead of the race result,
 * inside the same 20 s. No `dropWhenCut`, as on its siblings: it would lose
 * this one-shot news to every spotter or traffic call that cuts it.
 */
export function buildPositionPitVisitContract(deps: PositionPitVisitDeps): ScenarioContract {
  const { getRaceFinishedFired, getUnderFullCourseCaution, getLatestTelemetry, getPlayerInPitLane, getLivePosition } =
    deps;
  const gate = buildPositionReadoutSpeakGate(getLatestTelemetry, getPlayerInPitLane, {
    description: `${POSITION_READOUT_PIT_ROAD_CLAUSE}, no full-course caution is out, the race is not over for the driver, and a visit that cost no places has cost none since; starts the twenty-second window.`,
    // A line that waited behind the stop's own lines can outlast the race.
    refuses: (ctx) =>
      getUnderFullCourseCaution() || getRaceFinishedFired() || isOvertakenByAPlaceLost(ctx, getLivePosition),
    window: () => "stamp",
  });
  /** The window as the last admitted visit started it, and as it stood before. */
  let stamp: { event: ScenarioContext["event"]; started: PositionWindow; before: PositionWindow } | null = null;

  return {
    id: POSITION_PIT_VISIT_ID,
    description:
      "About ten seconds after you are back on track in a race, stop or drive-through: the places gained or lost, or none when that is sure; never after a tow or a full-course caution.",
    when: {
      event: "position.pitVisitSettled",
      where: (ev) => {
        if (ev.event !== "position.pitVisitSettled") return false;

        // A change by the car-by-car count, or none for certain, with the
        // settled position known.
        if (pitVisitChangeOf(ev.data as PitVisitSettled) === null) return false;

        // No position line once the race is over for the player.
        if (getRaceFinishedFired()) return false;

        // On pit road or out of the car (issue #1722): the gate asks again.
        if (playerOnPitRoadOrOutOfCar(getLatestTelemetry(), getPlayerInPitLane())) return false;

        // The translator suppresses a visit under caution; this is the live
        // check for a caution thrown after the reading.
        return !getUnderFullCourseCaution();
      },
    },
    speakGate: {
      ...gate,
      admit: (ctx) => {
        const before = getPositionWindow();

        if (!gate.admit(ctx)) return false;

        stamp = { event: ctx.event, started: getPositionWindow(), before };

        return true;
      },
      // A cut line comes back whole with the number read afresh (issue #2027),
      // unless it was already heard to its end.
      readmit: (ctx, wasHeard) => !wasHeard && !isOvertakenByAPlaceLost(ctx, getLivePosition),
      release: (event) => {
        if (stamp === null || stamp.event !== event) return;

        restorePositionWindow(stamp.started, stamp.before);
        stamp = null;
      },
    },
    endsOn: POSITION_READOUT_ENDS_ON,
    channel: AudioChannel.Voice,
    bus: AudioBus.Voice,
    base: "voice/{voice}",
    weight: WEIGHT.CHATTER,
    queueable: true,
    maxQueueWaitMs: 20_000,
    queueBehind: ["pit-crew.pit-readback-exit", "pit-crew.tire-wear-report"],
  };
}

/**
 * Stable identifier for a position callout: `change` (issue #566) covers
 * improvement, worsening, and first-fix (intro selection happens inside the
 * script's case); `pit-visit` (issue #1756) the places gained or lost in the
 * pits.
 */
export type PositionCalloutId = CalloutIdOf<typeof POSITION_CALLOUTS>;

// `as const` so the element type is a literal union the `SCENARIO_ID_TO_POSITION_ID`
// map below can be typed against — TS errors out at build time if a contract id
// is renamed, missing, or extra. Cheaper than a runtime completeness assertion.
export const POSITION_SCENARIO_IDS = ["pit-crew.position-change", POSITION_PIT_VISIT_ID] as const;

export const SCENARIO_ID_TO_POSITION_ID: Record<(typeof POSITION_SCENARIO_IDS)[number], PositionCalloutId> = {
  "pit-crew.position-change": "change",
  [POSITION_PIT_VISIT_ID]: "pit-visit",
};

/**
 * The clip sources the bundled position scripts address DIRECTLY — the two
 * fixed lines of the invalid-lap shape, which never vary with the lap
 * (issue #572), the "We're currently" made to follow a finished sentence,
 * which the pit-stop line says too (issue #1950), and the pit-stop line's five
 * openers (issues #1756, #2027). Everything else
 * the readouts say reaches the script through the `position.*` and
 * `positionReadout.*` vars, which draw from `position-intro-better`,
 * `position-intro-worse`, `position-intro-pole` and `position-number` at
 * speak time. The completeness tests pin the scripts' pool references to
 * exactly this list and each entry to a clip in the bundled voice.
 */
export const POSITION_CLIP_SOURCES: readonly {
  group: "position-invalid-lap" | "position-intro-worse" | "position-pit-visit";
  base: string;
}[] = [
  { group: "position-invalid-lap", base: "that-lap-didnt-count" },
  { group: "position-intro-worse", base: "currently-after" },
  { group: "position-pit-visit", base: "no-positions-lost" },
  { group: "position-pit-visit", base: "lost-a-position" },
  { group: "position-pit-visit", base: "lost-positions" },
  { group: "position-pit-visit", base: "gained-a-position" },
  { group: "position-pit-visit", base: "gained-positions" },
];
