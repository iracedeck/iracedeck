/**
 * Shared "current position" readout — issue #574 follow-up; scripted since
 * #1065.
 *
 * The Race Engineer's "We're currently P[n]" line is spoken by several
 * triggers: an overtake gain, an overtake loss, a race lap-completion
 * (position-change, #566), and the every-3-laps race-status cadence (#569).
 * Two cross-cutting requirements unify them and live here:
 *
 *   1. **Live telemetry at speak-time.** The position number is read from a
 *      {@link LivePositionResolver} (the plugin wires it to `getLivePosition()`
 *      from `@iracedeck/sim-events-iracing`) INSIDE the `{ var }` resolver,
 *      which the engine runs at sequence-expansion time — the moment the clip
 *      is about to play, after any deferral behind another callout. So the
 *      spoken position is accurate to the moment it's said, not frozen at the
 *      triggering event (a `<break>` in the clip or a `{ pause }` step can't
 *      achieve this — both resolve the number before the wait).
 *
 *   2. **Shared cooldown.** Once a position has been announced (by ANY
 *      trigger), {@link POSITION_READOUT_COOLDOWN_MS} suppresses the next
 *      position announcement from a DIFFERENT trigger — so an overtake readout
 *      immediately followed by a lap-completion readout doesn't double up. Each
 *      contract's `where:` reads the window with the pure
 *      {@link canAnnouncePosition} and its `speakGate` claims it with
 *      {@link tryClaimPositionAnnouncement} (issue #1137) — after the script
 *      expanded and immediately before the ops take the bus, so a claim is
 *      always made for a readout that will actually be said. It used to be
 *      claimed in `where:` on the strength of `queueable: true` meaning the
 *      fire could only be deferred, never dropped; #835 then made a null
 *      REQUIRED var abort the expansion, and the claim outlived the callout.
 *
 *      The window records the position the line that started it stated, as
 *      well as the time (spec 2026-11-30, issue #1861): the ordinary readouts
 *      CLAIM it (ask, and record only when admitted), and a one-shot news line
 *      that must be heard whatever the window says — the caution sequence's
 *      last-lap position call, and the pitted-cars, pit-stop and start-review
 *      lines — STAMPS it ({@link stampPositionAnnouncement}: records without
 *      asking, so the readouts in the next twenty seconds defer to it). The
 *      number comes from the fire's own stash, written by the resolver that
 *      decided the line states the position ({@link stashSpokenPosition}). It
 *      is a record, never a rule: nothing reads it to skip a line.
 *
 *   3. **Silent on pit road** (spec 2026-11-18, issue #1722). On pit road the
 *      race order is in flux — places lost to a stop are mostly won back after
 *      it — and the driver is busy with the limiter, the box and the exit. So
 *      no position call is heard between pit entry and the end of the exit
 *      lane. No position readout STARTS while the player is on pit road or
 *      out of the car ({@link playerOnPitRoadOrOutOfCar}, whose pit-lane half
 *      is the translator's own rule, `PitCrewDeps.getPlayerInPitLane`, issue
 *      #1926). Every readout asks
 *      it twice, the #1171 caution pattern: in its `where:`, so a fire on pit
 *      road never enters the bus's queue, and first in its `speakGate`
 *      ({@link buildPositionReadoutSpeakGate}), so a readout queued on track
 *      and still waiting when the car reaches pit road is DROPPED there —
 *      never held for the exit, where it would announce a position that is
 *      still settling. And every readout is ENDED at pit entry
 *      ({@link POSITION_READOUT_ENDS_ON}, `pitLane.entered`): one an
 *      interrupt cut and stashed after its gate admitted it is dropped, and
 *      one still being
 *      spoken is cut with the frame's tail. Nothing catches up after the
 *      stop: the next ordinary readout states the position as it then is. A
 *      refusal is asked before the cooldown claim, so it never burns the
 *      shared window.
 *
 *      The end fires on `OnPitRoad`'s edge, and the pit-lane read turns true
 *      on the approach lane a little before it. A readout cut on track whose
 *      replay lands in that gap is refused by the gate's `readmit` (issue
 *      #2157: a limiter line cuts one at just that moment).
 *
 * The two overtake readout contracts live here (the reaction lines stay in
 * overtake.ts); the race position-change and race-status contracts import the
 * cooldown, pit-road + live helpers and build their gates on the shared one.
 *
 * The code decides WHETHER and WHEN a readout fires; WHAT it says is the
 * active voice's `callouts.json` under the same ids
 * (`scenarios["pit-crew.overtake-gained-position"]`, `…-lost-position`),
 * paired at `setScripts` time. The bundled script is
 * `[{ optional: ["{{positionReadout.intro}}"] }, "{{positionReadout.number}}"]`
 * — the vars registered by {@link registerPositionReadoutVocabulary}.
 *
 * **Why the intro is an optional clause (the #603 / #835 boundary).** #603
 * designed `positionReadout.intro` to resolve to NOTHING inside the 30 s
 * intro window for a ≤1-position move, leaving the bare "P[n]" — under the
 * engine of that day a null var was a no-op step. #835 later made a null
 * REQUIRED var abort the whole callout, and did not touch this file, so
 * from that release on the bare-number path produced silence instead: the
 * readout claimed the shared cooldown in `where:` and then played nothing
 * (the claim moved to the speak-time gate in #1137, so an abort now costs
 * only its own silence).
 * The script restores what #603 documented — "We're currently" is a lead-in
 * to a number that is a true, complete statement without it ("P four" is
 * the designed terse form), so it may be optional under the #1064 rule —
 * and a pack that wants the intro every time simply drops the `optional`.
 *
 * **The intro's own trackers commit at speak time too** (issue #1138). The
 * `positionReadout.intro` var DECIDES during expansion — that is what keeps
 * the choice measured against the readout the driver last actually heard —
 * but it only stashes that decision ({@link IntroDecision}); the contract's
 * `speakGate` commits it with {@link commitIntroDecision} once the readout is
 * admitted. Recording it at expansion had the same shape of bug the cooldown
 * claim did before #1137: a readout deferred behind a busier line, then
 * refused at its gate because another trigger took the shared window, still
 * stamped `lastIntroAt` / `lastSpokenPosition` — so the next accepted readout,
 * inside the 30 s window and one place away, dropped its lead-in and spoke a
 * bare "P4" that no "We're currently" had introduced.
 */
import { AudioBus, AudioChannel } from "@iracedeck/audio-service";
import type { SimEventOf } from "@iracedeck/event-bus";
import { TrkLoc } from "@iracedeck/iracing-sdk";
import type { TelemetryData } from "@iracedeck/sim-events-iracing";

import { CUT_REPLAY, poolRef, WEIGHT } from "../../dsl.js";
import type { EndsOn, ScenarioContext, ScenarioContract, SpeakGate } from "../../dsl.js";
import type { IScenarioEngine } from "../../interpreter.js";
import { overtakeContextAllows, type OvertakeGateResolver } from "./overtake-gate.js";

export { type OvertakeGate, type OvertakeGateResolver, overtakeContextAllows } from "./overtake-gate.js";

/**
 * The driver's place in the live order, resolved at speak-time: the neutral
 * state's `race.positionOverall` / `positionClass` (#2142), 0 where one isn't
 * known.
 */
export type LivePosition = { position: number; classPosition: number; isMultiClass: boolean };

/** Resolver the wiring answers from the neutral state. `null` = position not readable right now. */
export type LivePositionResolver = () => LivePosition | null;

/**
 * The car a {@link LiveCarPositionResolver} is asked about: its index, the
 * emit-time payload position the read falls back from, and the projection the
 * event was classified in (class space in a multi-class race).
 */
export type LiveCarPositionQuery = { carIdx: number; position: number; isMultiClass: boolean };

/**
 * One car's live race position at speak time, in the query's projection;
 * `null` when it is unknown, and the caller then speaks the emit-time
 * `position` (issue #1577). It is the one per-car live read the catalog takes,
 * `PitCrewDeps.getLiveCarPosition`, shared by every family that names another
 * car's position: opponent pit (#622), opponent flags (#936) and the fastest
 * lap of the race (#1571). The wiring answers it from the canonical order
 * (`race-positions.md`) and ignores `position`.
 */
export type LiveCarPositionResolver = (car: LiveCarPositionQuery) => number | null;

/** Cooldown (ms) between successive position announcements across ALL triggers. */
export const POSITION_READOUT_COOLDOWN_MS = 20_000;

/**
 * Probability that an ORDINARY (non-podium) overtake gain/loss adds the spoken
 * reaction catchphrase ("Nice pass" / "Come on, don't give up positions")
 * (issue #603). Replaces the old fixed 20 s reaction cooldown: most passes now
 * get just the position readout, and roughly one in three also gets the
 * catchphrase, so a busy mid-pack battle doesn't repeat "Nice pass" on every
 * swap. Podium positions (P1/P2/P3) bypass this gate entirely — see
 * {@link shouldReactToOvertake}.
 */
export const REACTION_CHANCE = 1 / 3;

/** Highest position that always reacts, exempt from the random gate (podium). */
export const REACTION_ALWAYS_MAX_POSITION = 3;

/**
 * Cooldown (ms) for the "We're currently" intro on the position readout (issue
 * #603). If the intro was spoken within this window, the readout drops it and
 * says just the bare position ("P[n]"); otherwise it says the full "We're
 * currently P[n]". A change of more than one position always restores the full
 * intro even inside the window — see the `positionReadout.intro` var.
 */
export const INTRO_COOLDOWN_MS = 30_000;

const POSITION_GROUP_INTRO_WORSE = "position-intro-worse";
const POSITION_GROUP_NUMBER = "position-number";

/** When the shared position window was last started; `0` = never. */
let lastPositionAnnouncedAt = 0;
/**
 * The position the line that last started the window stated (issue #1861), in
 * the spoken projection — class position in a multi-class race, overall
 * otherwise, as {@link selectLivePosition} gives it. `null` with a zero time:
 * nothing has started the window yet. `null` with a non-zero time: a claim
 * admitted a line that stated no position the code could see (a third-party
 * script that leaves the number out). A record, not a rule: nothing reads it
 * to skip a line, and {@link canAnnouncePosition} asks only the time.
 */
let lastPositionAnnouncedPosition: number | null = null;
/** Last time the "We're currently" intro was spoken (issue #603 bare/full logic). */
let lastIntroAt = 0;
/** Last position number actually spoken by a readout (issue #603 bare/full delta). */
let lastSpokenPosition = 0;
/** Injectable RNG for the reaction gate — overridable in tests. */
let reactionRandom: () => number = Math.random;

/**
 * What one expansion decided about the intro, and the readout it decided it
 * for: the lead-in it would say, the position it resolved, and the moment it
 * resolved it. Committed to the trackers by that fire's speak-time gate, and
 * by nothing else (issue #1138).
 */
export type IntroDecision = { spokeIntro: boolean; position: number; at: number };

/**
 * What the CURRENT expansion stashed for that fire's speak-time gate: the
 * intro decision (issue #1138) and the position the line states (issue
 * #1861). Both halves are what {@link takeReadoutStash} hands the gate.
 */
export type ReadoutStash = { intro: IntroDecision | null; position: number | null };

/**
 * The stash of the CURRENT expansion, waiting for that fire's speak-time gate
 * (issues #1138, #1861). The `where:`-may-stash rule's shape, one step later:
 * a resolver may stash what the gate will read, because the gate follows the
 * very expansion that wrote it — and only a fire that goes on to play commits
 * or records anything.
 *
 * One record per fire, keyed by the fire's own {@link ScenarioContext}, which
 * the engine creates once per expansion and hands to both the resolvers and
 * the gate. Its two halves have their own writers — the intro var and the
 * resolvers that state the position — which may run in either order: a write
 * for the context already here fills its half and keeps the other, and a write
 * for any other context replaces the record. So an expansion that aborts (a
 * missing number clip, issue #835) leaves its record here unclaimed, and the
 * next fire — a different context — either replaces it or, at its gate,
 * refuses to take it. One slot is enough because the engine expands a fire and
 * asks its gate synchronously, with no other expansion in between.
 */
let pendingReadout: (ReadoutStash & { ctx: ScenarioContext }) | null = null;

/** What the readouts go by: the shared window and the trackers behind the intro. */
type ReadoutRecord = {
  announcedAt: number;
  announcedPosition: number | null;
  introAt: number;
  spokenPosition: number;
};

const readRecord = (): ReadoutRecord => ({
  announcedAt: lastPositionAnnouncedAt,
  announcedPosition: lastPositionAnnouncedPosition,
  introAt: lastIntroAt,
  spokenPosition: lastSpokenPosition,
});

/**
 * The last line a gate admitted, and the record as it was before: what is put
 * back when the driver does not hear the line (issue #1995).
 */
let lastAdmitted: { gate: SpeakGate; line: unknown; before: ReadoutRecord } | null = null;

/**
 * Read-only check of whether the position cooldown window has elapsed — the
 * half every position readout's `where:` runs, so a fire outside the cadence
 * is dropped cheaply at event arrival without touching the window.
 */
export function canAnnouncePosition(now: number = Date.now()): boolean {
  return lastPositionAnnouncedAt === 0 || now - lastPositionAnnouncedAt >= POSITION_READOUT_COOLDOWN_MS;
}

/**
 * Atomic check-and-set for the shared position cooldown: returns `true` and
 * starts a fresh window iff the previous announcement is older than
 * {@link POSITION_READOUT_COOLDOWN_MS}, recording `now` and the `position` the
 * line states (issue #1861; `null` when the line states none the code could
 * see). A refused claim records nothing, so the window keeps the line that
 * holds it, with that line's number. Claimed by EVERY ordinary position
 * readout — the two overtake readouts, the lap-completed readout, and the
 * race-status readout — in its `speakGate` (issue #1137), after the script
 * expanded, so a claim always results in an announcement. Whichever readout
 * speaks first claims the window; the rest are dropped by
 * {@link canAnnouncePosition} in their `where:` at event arrival, or — for one
 * already deferred behind a busier line when the claim was made — refused here
 * at their own gate, so the position is never spoken twice (issue #651) even
 * when the spotter focus floor delays a readout's playback by seconds. The
 * position NUMBER is read live at speak-time, so the single surviving readout
 * still states the current position.
 *
 * Both parameters are required, so a call site that forgets what it covers
 * fails the typecheck rather than recording a silent `null`. The shared gate
 * passes `Date.now()`, the clock `where:`'s {@link canAnnouncePosition} reads.
 */
export function tryClaimPositionAnnouncement(now: number, position: number | null): boolean {
  if (!canAnnouncePosition(now)) return false;

  lastPositionAnnouncedAt = now;
  lastPositionAnnouncedPosition = position;

  return true;
}

/**
 * Record `now` and `position` as the window's start WITHOUT asking (issue
 * #1861): it restarts the window even while another line holds it, so the
 * readouts in the twenty seconds after the stamped line defer to it. For the
 * one-shot news lines that must be heard whatever the window says — the
 * caution sequence's last-lap position call, and the pitted-cars, pit-stop and
 * start-review lines — through the shared gate's `window: () => "stamp"`. The
 * position is required: a line that stated none must not hold back the
 * readout that would, so the gate stamps only when its fire stashed a number.
 */
export function stampPositionAnnouncement(now: number, position: number): void {
  lastPositionAnnouncedAt = now;
  lastPositionAnnouncedPosition = position;
}

/**
 * The sentence the pack reference publishes for the shared-cooldown gate.
 * One string for every readout that claims the window, so the four contracts
 * cannot drift into describing the same rule four ways. It carries no "when
 * this one comes to speak", unlike its neighbours: the reference already
 * renders every gate as re-checked at speak time, and the clause would push
 * the position call's gate past the 200-character cap once the pit-road rule
 * opens it (issue #1722).
 */
export const POSITION_READOUT_SPEAK_GATE_DESCRIPTION =
  "No other position readout has spoken in the last twenty seconds; speaking this one starts that window.";

/**
 * The pit-road rule's clause (issue #1722), the opening of every position
 * readout's gate sentence — a clause, not a sentence, because every gate
 * goes on to the cooldown: "…, and no other position readout…" for the
 * overtake readouts, "…, no full-course caution is out and …" for the race
 * status, "…; in a race, …" for the position call. One string, so the four
 * gates cannot describe the rule four ways.
 */
export const POSITION_READOUT_PIT_ROAD_CLAUSE = "The driver is in the car and off pit road";

/**
 * "No other…" → "no other…": how a contract that qualifies the shared gate
 * sentence composes it onto its own opening — the position call's "In a
 * race, …", the race status's "No full-course caution is out and …" — so the
 * window is still described in one string.
 */
export function lowerFirst(sentence: string): string {
  return sentence.charAt(0).toLowerCase() + sentence.slice(1);
}

/**
 * The end every position readout carries (issue #1722): pit entry. A readout
 * waiting for the bus — one an interrupt cut and stashed after its gate
 * admitted it included — is dropped, and one
 * still being spoken is cut with the frame's tail, so no position call is
 * heard on pit road. `pitLane.entered` fires on `OnPitRoad`'s off→on edge.
 * One object, so the five contracts that say the position (the four here and
 * the caution sequence's position call) cannot describe it five ways.
 */
export const POSITION_READOUT_ENDS_ON: EndsOn = {
  event: "pitLane.entered",
  description: "You enter pit road while the position call is waiting or still being spoken.",
};

/** The plugin's latest telemetry tick (`PitCrewDeps.getLatestTelemetry`); `null` with none. */
export type LatestTelemetryResolver = () => TelemetryData | null;

/**
 * Whether the player's car is in the pit lane on the latest tick
 * (`PitCrewDeps.getPlayerInPitLane`, issue #1926): the translator's one rule
 * for it, read through the sim seam. `null` with no translator or no tick.
 */
export type PlayerInPitLaneResolver = () => boolean | null;

/**
 * Whether the player is on pit road or out of the car — the state in which
 * no position readout starts (spec 2026-11-18, issue #1722). Two halves:
 *
 * - **The pit lane** is `inPitLane`, the translator's answer
 *   (`PitCrewDeps.getPlayerInPitLane`, issue #1926), `true` meaning in it.
 *   The catalog states no pit-lane rule of its own: the one the translator
 *   applies for the player is the one every reader of the sim uses.
 * - **Out of the car** is read here: the player is not in the car
 *   (`IsOnTrack: false` — the garage, the menus), or the car is out of the
 *   world (`PlayerTrackSurface` `NotInWorld`). `NotInWorld` is asked on its
 *   own because `IsOnTrack` does not cover a tow or a reset: both keep it
 *   true and pass a tick out of the world, with `OnPitRoad` false, before the
 *   car lands in its stall (the captures cited in `sim-events-iracing`'s
 *   `diff/limiter-toggle.ts`).
 *
 * Neither missing telemetry, a missing field nor a `null` pit-lane answer
 * ever refuses: a read the sim did not give is no evidence the car is in the
 * pits, and refusing on it would silence every readout wherever the sim is
 * not wired (the scenario harness before a tick, a test). PURE — no logging,
 * no state — so the `where:` and the speak-time gate can both ask it.
 */
export function playerOnPitRoadOrOutOfCar(telemetry: TelemetryData | null, inPitLane: boolean | null): boolean {
  if (inPitLane === true) return true;

  if (telemetry === null || telemetry === undefined) return false;

  if (telemetry.IsOnTrack === false) return true;

  return telemetry.PlayerTrackSurface === TrkLoc.NotInWorld;
}

/**
 * Whether a completed lap is an in lap — the car entered pit road during it
 * (`isInLap`, the translator's pit-lap latch, which counts the crossing tick
 * itself) — so the two readouts that fire on `lap.completed` stay silent for
 * it (issue #1722). The live check above is not enough on its own:
 * `lap.completed` is published up to a few seconds after the line, once the
 * lap's time has settled, and a lap that crossed on pit road (a stall just
 * before the line, a drive-through) can be published after the car has
 * merged, where the latest tick reads on track. A fact about the completed
 * lap, settled when the event was emitted, so it is a `where:` check only,
 * like `wasCaution`; the every-lap time call already stays silent on an in
 * lap for its own reason.
 *
 * Accepted consequence: on a track whose pit lane ends before the line, a lap
 * with the whole stop inside it is an in lap too, and stays silent; the next
 * lap or the next status states the position. An out lap (`isOutLap`) that
 * ends on track still announces — the spec's first lap after the stop.
 */
export function lapEnteredPitRoad(lap: SimEventOf<"lap.completed">["data"]): boolean {
  return lap.isInLap === true;
}

/**
 * The supersede group every position readout shares (issue #1185): the
 * lap-completed position call, the race status and the two overtake
 * readouts. They share one cooldown, so only one of them can be said in a
 * window anyway; one waiting at a time keeps the newest reading of the
 * position rather than a backlog of older ones.
 */
export const POSITION_READOUT_SUPERSEDE_GROUP = "position";

/**
 * How one fire takes part in the shared position window (issue #1861):
 *
 * - `"claim"` — an ordinary readout asking for its turn: refused while the
 *   window is held, and on admission records the time and the number its
 *   fire stashed ({@link tryClaimPositionAnnouncement}).
 * - `"stamp"` — a one-shot news line imposing its turn: never refused on the
 *   window, and records the time and its stashed number
 *   ({@link stampPositionAnnouncement}) — only when it stashed one, so a line
 *   whose expansion resolved no position never holds back the readout that
 *   would (see {@link stashSpokenPosition} for the one way a stashed number
 *   can go unheard).
 * - `"none"` — neither asks nor records (the position call's qualifying
 *   readout, which never consulted the window).
 */
export type PositionWindowMode = "claim" | "stamp" | "none";

/** The options every position gate may pass, whatever its window mode. */
type PositionReadoutSpeakGateBaseOptions = {
  /**
   * A further refusal, asked after the pit-road check and before the window
   * is consulted — the full-course caution of the race status and the race
   * position call (issue #1171). A pure read of the fire. Default: refuses
   * nothing.
   */
  refuses?: (ctx: ScenarioContext) => boolean;
  /**
   * Whether a line that is lost unheard gives its turn back (issue #1995). Only
   * for a `cutReplay` contract: of no other does the scheduler know whether the
   * driver heard the position before the cut. Default: it keeps it.
   */
  givesTurnBack?: boolean;
};

/**
 * What a position readout's gate adds to the shared one — see
 * {@link buildPositionReadoutSpeakGate}. A union (issue #1861): a contract
 * that leaves `window` out claims the window on every fire and may take the
 * default sentence, which describes a claim; one that names a mode must state
 * its own `description`, because a stamping or window-less gate is never
 * refused on the window and its published sentence must not say it is.
 */
export type PositionReadoutSpeakGateOptions =
  | (PositionReadoutSpeakGateBaseOptions & {
      /**
       * The gate's published sentence. Defaults to the overtake readouts' —
       * the pit-road clause, then the shared window — and a contract that
       * asks more composes its own from the same two strings.
       */
      description?: string;
      window?: undefined;
    })
  | (PositionReadoutSpeakGateBaseOptions & {
      /** The gate's published sentence — required whenever `window` is named. */
      description: string;
      /**
       * How this fire takes part in the shared window ({@link PositionWindowMode}).
       * A pure read of the fire, like `refuses`. Omitted: every fire claims.
       */
      window: (ctx: ScenarioContext) => PositionWindowMode;
    });

/**
 * The one speak-time gate every position line is built on — the two overtake
 * readouts, the race status, the position call, and the news lines that stamp
 * the window. In order:
 *
 *   1. **Take the fire's stash** ({@link takeReadoutStash}; issues #1138,
 *      #1861), whatever happens next: a refused fire must leave nothing
 *      behind for the next one to inherit, and its intro decision is
 *      committed only once the fire is admitted.
 *   2. **Refuse on pit road or out of the car** (issue #1722,
 *      {@link playerOnPitRoadOrOutOfCar} on the live tick and the live
 *      pit-lane read, issue #1926), so a readout
 *      queued on track and still waiting when the car reaches pit road is
 *      dropped, never held for the exit. In every session and for an
 *      imperative fire too.
 *   3. **The contract's own refusal**, if any — the caution (issue #1171).
 *   4. **The window**, by the fire's {@link PositionWindowMode} (issue #1861;
 *      default `"claim"`): a claim refuses while the window is held and
 *      records the stashed number on admission; a stamp never refuses and
 *      records the stashed number when there is one; `"none"` does neither.
 *      Both record `Date.now()`, the clock `where:`'s
 *      {@link canAnnouncePosition} reads.
 *   5. **Commit the intro half** ({@link commitIntroDecision}) and admit.
 *
 * Every refusal comes before anything is recorded, in every mode, so a
 * refused line never burns the twenty seconds of every other position line.
 *
 * A line that was cut and comes back is asked steps 2 and 3 again (issue
 * #2157), never the window it already holds, and one heard to its end is
 * dropped. One that is lost unheard gives its turn back where
 * `givesTurnBack` says so (issue #1995), unless another line has been admitted since: the next readout need not stay silent
 * for it.
 */
export function buildPositionReadoutSpeakGate(
  getLatestTelemetry: LatestTelemetryResolver,
  getPlayerInPitLane: PlayerInPitLaneResolver,
  options: PositionReadoutSpeakGateOptions = {},
): SpeakGate {
  const {
    description = `${POSITION_READOUT_PIT_ROAD_CLAUSE}, and ${lowerFirst(POSITION_READOUT_SPEAK_GATE_DESCRIPTION)}`,
    refuses = () => false,
    window = () => "claim",
    givesTurnBack = false,
  } = options;

  const isRefused = (ctx: ScenarioContext): boolean =>
    playerOnPitRoadOrOutOfCar(getLatestTelemetry(), getPlayerInPitLane()) || refuses(ctx);

  const gate: SpeakGate = {
    description,
    admit: (ctx) => {
      // Taken first, dropped on any refusal: nothing was said, so nothing is
      // committed or recorded — and nothing is left pending for the next fire.
      const stash = takeReadoutStash(ctx);

      if (isRefused(ctx)) return false;

      const before = readRecord();

      if (!takeWindowTurn(window(ctx), stash.position)) return false;

      commitIntroDecision(stash.intro);
      lastAdmitted = ctx.event ? { gate, line: ctx.event.data, before } : null;

      return true;
    },
    readmit: (ctx, wasHeard) => {
      takeReadoutStash(ctx); // left behind by the new expansion

      return !wasHeard && !isRefused(ctx);
    },
    release: (event) => {
      if (!givesTurnBack || event === null || lastAdmitted?.gate !== gate || lastAdmitted.line !== event.data) return;

      const { announcedAt, announcedPosition, introAt, spokenPosition } = lastAdmitted.before;

      lastPositionAnnouncedAt = announcedAt;
      lastPositionAnnouncedPosition = announcedPosition;
      lastIntroAt = introAt;
      lastSpokenPosition = spokenPosition;
      lastAdmitted = null;
    },
  };

  return gate;
}

/**
 * Step 4 of {@link buildPositionReadoutSpeakGate}: consult and record the
 * shared window as `mode` says. `false` only for a claim refused because the
 * window is held, which then records nothing.
 */
function takeWindowTurn(mode: PositionWindowMode, position: number | null): boolean {
  switch (mode) {
    case "claim":
      return tryClaimPositionAnnouncement(Date.now(), position);
    case "stamp":
      if (position !== null) stampPositionAnnouncement(Date.now(), position);

      return true;
    case "none":
      return true;
    default: {
      const unknown: never = mode;

      throw new Error(`Unknown position window mode: ${String(unknown)}`);
    }
  }
}

/**
 * Whether an overtake gain/loss should speak the reaction catchphrase (issue
 * #603). Podium positions (P1/P2/P3, by EFFECTIVE position) always react —
 * gaining or defending a podium spot is always worth a word. Every other
 * position rolls {@link REACTION_CHANCE} (~1 in 3); when it loses, only the
 * position readout fires. The position readout itself is a separate contract
 * and is unaffected by this gate.
 */
export function shouldReactToOvertake(effectivePosition: number): boolean {
  if (effectivePosition >= 1 && effectivePosition <= REACTION_ALWAYS_MAX_POSITION) return true;

  return reactionRandom() < REACTION_CHANCE;
}

/**
 * Decide whether a position readout should speak the full "We're currently"
 * intro or just the bare "P[n]" (issue #603). The intro plays when: nothing
 * has been spoken yet, the last intro was more than {@link INTRO_COOLDOWN_MS}
 * ago, or the position changed by more than one since the last readout (a
 * multi-position jump always gets the full intro, even inside the window).
 * Otherwise the intro is dropped for the bare number.
 *
 * PURE (issue #1138), like {@link canAnnouncePosition} and the qualifying
 * latch's read half before it: this runs during expansion, and a
 * readout can still be REFUSED afterwards — by its own speak-time gate, when
 * another trigger claimed the shared window while this one waited behind a
 * busier line, or by an abort further down the sequence. Advancing the
 * trackers here recorded a readout nobody heard, and the next accepted one
 * then dropped its lead-in and spoke a bare number. {@link commitIntroDecision}
 * is the write half, committed by the contract's gate.
 */
export function shouldSpeakIntro(currentPosition: number, now: number = Date.now()): boolean {
  return (
    lastSpokenPosition <= 0 ||
    now - lastIntroAt >= INTRO_COOLDOWN_MS ||
    Math.abs(currentPosition - lastSpokenPosition) > 1
  );
}

/**
 * The stash record for `ctx`: the one already in the slot when it is this
 * fire's, otherwise a fresh empty one (which drops whatever another fire's
 * expansion left behind).
 */
function readoutStashFor(ctx: ScenarioContext): ReadoutStash & { ctx: ScenarioContext } {
  return pendingReadout !== null && pendingReadout.ctx === ctx ? pendingReadout : { ctx, intro: null, position: null };
}

/**
 * Stash the intro decision this expansion made, for the fire's own speak-time
 * gate to commit. Fills the intro half of this fire's record and keeps its
 * position half. Private: the `positionReadout.intro` var is the one writer,
 * and it writes exactly once per expansion.
 */
function stashIntroDecision(ctx: ScenarioContext, decision: IntroDecision): void {
  pendingReadout = { ...readoutStashFor(ctx), intro: decision };
}

/**
 * Stash the race position this fire's line states, for the fire's own
 * speak-time gate to record in the shared window (issue #1861). Fills the
 * position half of this fire's record and keeps its intro half; a write for
 * another fire's context replaces the record whole.
 *
 * Called ONLY by a resolver that decides the line states the player's race
 * position — a number var with the number it speaks (`positionReadout.number`,
 * `position.number`'s race branch, `raceStatus.number`, `caution.racePosition`),
 * or a var or case resolver whose words state it (`raceStatus.stillLeading`
 * writes 1) — exactly when it resolves to something to say, never when it
 * returns `null`; and by tests. Vocabulary is otherwise a pure read; this is
 * the #1138 exception, safe because the record belongs to the one fire whose
 * context keys it and is recorded only by that fire's own gate, so an
 * expansion that aborts leaves an orphan the next gate refuses. One residual
 * (spec decision 3): a script that wraps the writer in an `optional` clause,
 * in a voice with no clip for that number, resolves and stashes it, drops the
 * clause and still reaches its own gate with other words to say, so the
 * window records — and a stamp holds — a position the driver did not hear.
 * No first-party script reaches it: each names the writer as a required step,
 * or as the clause that is the whole body, which then expands to nothing and
 * never reaches a gate. The one optional `position.number` beside other words,
 * the position call's invalid-lap clause, is reached only in qualifying, where
 * that var stashes nothing.
 */
export function stashSpokenPosition(ctx: ScenarioContext, position: number): void {
  pendingReadout = { ...readoutStashFor(ctx), position };
}

/**
 * Take what THIS fire's expansion stashed, and clear the slot whatever the
 * caller then does with it — a stash serves one gate, and a refused fire must
 * leave nothing for the next one. Returns both halves `null` for a fire whose
 * expansion stashed nothing: an imperative `fire(id)` whose script names no
 * stashing resolver, a voice whose script names none, or a fire whose own
 * stash was orphaned (the slot belongs to another context by then).
 *
 * @internal Taken only by {@link buildPositionReadoutSpeakGate}, in this
 * module; exported for tests.
 */
export function takeReadoutStash(ctx: ScenarioContext): ReadoutStash {
  const pending = pendingReadout;
  pendingReadout = null;

  return pending !== null && pending.ctx === ctx
    ? { intro: pending.intro, position: pending.position }
    : { intro: null, position: null };
}

/**
 * Record a readout the driver is about to hear as the latest one, so the next
 * readout's bare/full decision measures from it (issue #603). The write half
 * of {@link shouldSpeakIntro}, committed by a contract's `speakGate` once the
 * fire is admitted — never during expansion (issue #1138). A `null` decision
 * is a no-op, so a gate can hand its take straight through. Only a stashed
 * decision is ever committed, by the gate, on admission in every window mode;
 * {@link stampPositionAnnouncement} never touches these trackers, and a line
 * that says the "We're currently" clip directly stashes no decision, so it
 * commits none (issue #1861, decision 5).
 *
 * @internal Committed by {@link buildPositionReadoutSpeakGate}; exported for
 * tests.
 */
export function commitIntroDecision(decision: IntroDecision | null): void {
  if (decision === null) return;

  if (decision.spokeIntro) lastIntroAt = decision.at;

  lastSpokenPosition = decision.position;
}

/**
 * Override the reaction-gate RNG. @internal test isolation only — pass a stub
 * returning a fixed value to make {@link shouldReactToOvertake} deterministic.
 */
export function _setReactionRandom(rng: () => number): void {
  reactionRandom = rng;
}

/**
 * Reset all position-readout cooldowns — the window's time and number
 * included — the uncommitted stash and the reaction RNG. @internal test
 * isolation only.
 */
export function _resetPositionReadoutCooldown(): void {
  lastPositionAnnouncedAt = 0;
  lastPositionAnnouncedPosition = null;
  lastIntroAt = 0;
  lastSpokenPosition = 0;
  pendingReadout = null;
  lastAdmitted = null;
  reactionRandom = Math.random;
}

/**
 * This file's module state, for the Telemetry Snapshot (issue #1387): the
 * shared position window's start and the number it covers (issue #1861), the
 * two trackers behind the bare/full intro decision, and the two halves of the
 * stash an expansion left that no gate has taken yet. A pure read. The stash
 * is reported without its `ctx` — the fire's context carries the event
 * envelope and its telemetry — and the reaction RNG, a function, is left out.
 * The keys before #1861 keep their names, so Snapshots taken on either side
 * of it read alike.
 */
export function readPositionReadoutDebugState(): {
  lastPositionAnnouncedAt: number;
  lastPositionAnnouncedPosition: number | null;
  lastIntroAt: number;
  lastSpokenPosition: number;
  pendingIntro: IntroDecision | null;
  pendingPosition: number | null;
} {
  const intro = pendingReadout?.intro ?? null;

  return {
    lastPositionAnnouncedAt,
    lastPositionAnnouncedPosition,
    lastIntroAt,
    lastSpokenPosition,
    pendingIntro: intro === null ? null : { spokeIntro: intro.spokeIntro, position: intro.position, at: intro.at },
    pendingPosition: pendingReadout?.position ?? null,
  };
}

/**
 * Effective position number from a live snapshot: class in multi-class series,
 * overall otherwise. `null` when the chosen field is missing.
 */
export function selectLivePosition(live: LivePosition | null): number | null {
  if (!live) return null;

  const n = live.isMultiClass ? live.classPosition : live.position;

  return n > 0 ? n : null;
}

/**
 * Whether the live position is currently known. Whether it is *speakable*
 * derives from the clips that exist for the active voice (issues #835/#836):
 * a position with no clip aborts the readout at expansion time.
 */
export function liveCurrentlyAnnounceable(live: LivePosition | null): boolean {
  return selectLivePosition(live) !== null;
}

/**
 * Register the vocabulary the position-readout scripts reference (issue
 * #1065): the intro and the live-position number. Both read the live resolver
 * at expansion time; a `null` number is a defensive guard — the contract's
 * `where:` already gates on the live position being readable. NOTHING is
 * recorded here (issue #1138): the intro's decision and the number spoken
 * (issue #1861) are only STASHED, for the contract's `speakGate` to commit
 * with {@link commitIntroDecision} and record in the shared window with
 * {@link tryClaimPositionAnnouncement} or {@link stampPositionAnnouncement} —
 * all after this expansion, and only for a fire that goes on to play. Must
 * run before the contracts are defined so the first `setScripts` compile sees
 * the vars.
 */
export function registerPositionReadoutVocabulary(
  engine: Pick<IScenarioEngine, "defineVar">,
  getLivePosition: LivePositionResolver,
): void {
  // "We're currently" intro — resolves to the intro clip when due, or to
  // nothing (leaving a bare "P[n]" under the script's optional clause) inside
  // the 30 s window for a ≤1-position move (issue #603). It reads the last
  // readout the driver actually heard for the delta, and proposes this one —
  // the gate records it (issue #1138).
  engine.defineVar(
    "positionReadout.intro",
    (ctx) => {
      const n = selectLivePosition(getLivePosition());

      if (n === null) return null;

      // Decide, and stash the decision for this fire's speak-time gate to
      // commit (issue #1138). Deciding here is what keeps the words fresh;
      // recording here recorded readouts that were then refused or aborted,
      // and the next accepted one lost its lead-in to them.
      const spokeIntro = shouldSpeakIntro(n, ctx.now);

      stashIntroDecision(ctx, { spokeIntro, position: n, at: ctx.now });

      return spokeIntro ? poolRef(POSITION_GROUP_INTRO_WORSE, "currently") : null;
    },
    "The \"We're currently\" lead-in of a position readout, from position-intro-worse/currently. Resolves to nothing for a second readout within 30 seconds of the last one that moved at most one place — the number is then spoken bare — so the bundled script wraps it in an optional clause; a script that wants the lead-in every time drops the optional. Resolving it also records this readout for the next one's decision, so name it at most once per entry.",
  );

  engine.defineVar(
    "positionReadout.number",
    (ctx) => {
      const n = selectLivePosition(getLivePosition());

      if (n === null) return null;

      // The number this line states, for the fire's gate to record in the
      // shared window (issue #1861) — stashed exactly when it is spoken.
      stashSpokenPosition(ctx, n);

      return poolRef(POSITION_GROUP_NUMBER, String(n));
    },
    'The driver\'s current race position as a spoken number, drawn from the position-number group (position-number/4 is "P4"), read live at the moment it is spoken — class position in a multi-class race. The whole point of the readout, so a script keeps it required.',
  );
}

/**
 * Build the position readout that follows a GAINED-overtake reaction (issue
 * #574). Fires on `overtake.completed` but reads LIVE position at speak-time.
 * `weight: WEIGHT.CHATTER` + `queueable: true` + `family: "position-readout"` so
 * it defers behind the reaction (default `WEIGHT.NORMAL`, `family: "overtake"`)
 * and plays once the bus is idle — the "two announcements" the user asked for.
 * Skips podium gains (P1/P2/P3): their
 * dedicated reaction lines already state the position (issue #603).
 *
 * Reads the shared position cooldown with {@link canAnnouncePosition} as the
 * last `where:` gate and claims it in its `speakGate` (issue #1137), so a
 * position already announced by any trigger (another overtake, a
 * lap-completed, or a race-status readout — possibly delayed by the spotter
 * focus floor) suppresses this readout instead of doubling it up (issue #651).
 * The reaction catchphrase is a separate contract and still plays.
 * Suppressed after the race ends and whenever {@link overtakeContextAllows}
 * fails (cars alongside, off-track, crawling, pit road, recent incident).
 *
 * `getLatestTelemetry` and `getPlayerInPitLane` keep it silent on pit road
 * and out of the car (spec 2026-11-18, issue #1722; the pit-lane read since
 * #1926) — in the `where:` and again, first, in the speak-time gate, so a
 * readout queued on track and still waiting when the car reaches pit road is
 * dropped rather than held (module header, point 3). Each defaults to
 * `() => null`, which never refuses, for a caller that wires no sim;
 * `registerPitCrew` passes `PitCrewDeps.getLatestTelemetry` and
 * `PitCrewDeps.getPlayerInPitLane`.
 */
export function buildOvertakeGainedPositionContract(
  getLivePosition: LivePositionResolver,
  getRaceFinishedFired: () => boolean = () => false,
  getGate: OvertakeGateResolver = () => null,
  getLatestTelemetry: LatestTelemetryResolver = () => null,
  getPlayerInPitLane: PlayerInPitLaneResolver = () => null,
): ScenarioContract {
  return {
    id: "pit-crew.overtake-gained-position",
    description:
      "You gain a place below the podium (a podium gain has its own reaction line) in a running race and hold it a few seconds in a clean moment, with no other position readout in the last twenty seconds.",
    when: {
      event: "overtake.completed",
      where: (ev) => {
        if (ev.event !== "overtake.completed") return false;

        const data = ev.data as SimEventOf<"overtake.completed">["data"];

        // Podium gains (P1/P2/P3) get a dedicated reaction line that already
        // states the position ("leading", "up to second/third"), so skip the
        // follow-up readout for them (issue #603). Effective position = class
        // P1/2/3 in multi-class, overall otherwise (#588/#599).
        const effective = data.isMultiClass === true ? data.classPosition : data.position;

        if (typeof effective === "number" && effective >= 1 && effective <= REACTION_ALWAYS_MAX_POSITION) return false;

        // No position calling once the race is over.
        if (getRaceFinishedFired()) return false;

        // Clean-racing-moment gate (cars alongside / off-track / slow / pit /
        // recent incident) — applies to both directions.
        if (!overtakeContextAllows(getGate())) return false;

        // On pit road or out of the car, read live (issue #1722) — the
        // overtake gate's own pit-road read is the swap's, this one the
        // readout's, and the speak-time gate asks it again for a readout
        // still queued when the car reaches pit road.
        if (playerOnPitRoadOrOutOfCar(getLatestTelemetry(), getPlayerInPitLane())) return false;

        if (!liveCurrentlyAnnounceable(getLivePosition())) return false;

        // Pure cadence check only — the claim is the gate's (issue #1137), so
        // a fire the script cannot expand never burns the window. If a
        // position was just announced (another overtake, a lap-completed, or a
        // race-status readout, possibly deferred by the spotter focus floor),
        // defer to it so the position is never spoken twice (issue #651). The
        // reaction catchphrase is a separate contract and still plays.
        return canAnnouncePosition();
      },
    },
    speakGate: buildPositionReadoutSpeakGate(getLatestTelemetry, getPlayerInPitLane, { givesTurnBack: true }),
    endsOn: POSITION_READOUT_ENDS_ON,
    channel: AudioChannel.Voice,
    bus: AudioBus.Voice,
    base: "voice/{voice}",
    weight: WEIGHT.CHATTER,
    queueable: true,
    cutReplay: CUT_REPLAY,
    family: "position-readout",
    supersedeGroup: POSITION_READOUT_SUPERSEDE_GROUP,
  };
}

/**
 * Build the position readout that follows a LOST-overtake reaction (issue
 * #574). The same gates as the gained readout, pit road and the car (issue
 * #1722) included.
 */
export function buildOvertakeLostPositionContract(
  getLivePosition: LivePositionResolver,
  getRaceFinishedFired: () => boolean = () => false,
  getGate: OvertakeGateResolver = () => null,
  getLatestTelemetry: LatestTelemetryResolver = () => null,
  getPlayerInPitLane: PlayerInPitLaneResolver = () => null,
): ScenarioContract {
  return {
    id: "pit-crew.overtake-lost-position",
    description:
      "You lose a place in a running race and the drop holds a few seconds, with no car alongside, not on pit road, no incident in the last ten seconds and no other position readout in the last twenty.",
    when: {
      event: "overtake.lost",
      where: (ev) => {
        if (ev.event !== "overtake.lost") return false;

        if (getRaceFinishedFired()) return false;

        if (!overtakeContextAllows(getGate())) return false;

        // On pit road or out of the car, read live (issue #1722) — the
        // overtake gate's own pit-road read is the swap's, this one the
        // readout's, and the speak-time gate asks it again for a readout
        // still queued when the car reaches pit road.
        if (playerOnPitRoadOrOutOfCar(getLatestTelemetry(), getPlayerInPitLane())) return false;

        if (!liveCurrentlyAnnounceable(getLivePosition())) return false;

        // Pure cadence check only — the claim is the gate's (issue #1137), so
        // a fire the script cannot expand never burns the window. Same shared
        // window as the gained readout: never double up the position (issue
        // #651). The loss reaction catchphrase still plays.
        return canAnnouncePosition();
      },
    },
    speakGate: buildPositionReadoutSpeakGate(getLatestTelemetry, getPlayerInPitLane, { givesTurnBack: true }),
    endsOn: POSITION_READOUT_ENDS_ON,
    channel: AudioChannel.Voice,
    bus: AudioBus.Voice,
    base: "voice/{voice}",
    weight: WEIGHT.CHATTER,
    queueable: true,
    cutReplay: CUT_REPLAY,
    family: "position-readout",
    supersedeGroup: POSITION_READOUT_SUPERSEDE_GROUP,
  };
}

export const OVERTAKE_POSITION_SCENARIO_IDS = [
  "pit-crew.overtake-gained-position",
  "pit-crew.overtake-lost-position",
] as const;
