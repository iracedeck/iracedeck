/**
 * Flag alert contracts — one contract per flag transition the translator
 * publishes. This is the first family migrated to pack-owned scripts (issue
 * #1064): the code below decides WHETHER and WHEN the engineer speaks and
 * how the fire is scheduled; WHAT he says lives in the active voice's
 * `callouts.json` under the same ids (`scenarios["pit-crew.flag-red"]`,
 * …), paired at `setScripts` time. A voice whose script has no entry for a
 * flag is silent for it — absent means skipped, never an error.
 *
 * **Pool-driven clips.** Every flag line is a pool — all the takes sharing
 * one `(group, base)` in the voice's manifest — and the script addresses
 * each one directly as `pool:flags/<base>` (`pool:flags/yellow-local`,
 * `pool:flags/blue`), even the single-clip flags. The interpreter picks
 * from multi-element pools at random (no immediate repeat) and resolves
 * single-element pools deterministically, so adding a variant is a
 * clip-file change, not a code change. No flag pool carries a NAME: a
 * script's `pools` key is an alias facility, worth using only where the
 * name decides something the path does not (an alias onto another group,
 * or a second line that must not share a no-repeat tracker with the first),
 * and every flag name would merely have restated its path. The twenty-nine
 * sources are pinned here in {@link FLAG_CLIP_SOURCES} for the completeness
 * tests; the clips themselves are authored in
 * `packages/audio-assets/configs/default.voice.json`.
 *
 * **Family preemption.** All non-meatball flag contracts share
 * `family: "flag"` so a newer flag callout supersedes the in-flight one
 * (a flag replaced by another moments later no longer plays both
 * back-to-back; whichever flag fires last wins). Meatball is intentionally excluded from the
 * family — we want it to preempt anything in flight (handled by
 * `weight: WEIGHT.CRITICAL` + `interrupt: true`), but we do NOT want a routine
 * yellow to cancel a still-playing meatball.
 *
 * **Yellow scope.** `flag.yellow.raised` carries `data.scope` (`"local"` or
 * `"full"` — set by the translator from the iRacing SessionFlags bits).
 * Two contracts filter on the scope so we get a meaningfully different
 * line for full-course yellows ("pace car deployed") vs local sector
 * yellows ("mind the slow cars").
 *
 * **Session-aware flags.** Green, white and checkered all have three
 * recorded variants — practice, qualifying, race — because the engineer's
 * wording differs per session ("that's it for the race, well done" only
 * fits after a race; a green-flag "push now!" only fits a race start).
 * The script branches on the `session.type` case var registered by
 * {@link registerFlagVocabulary}; the key comes from code, the mapping from
 * the pack.
 *
 * **Yellow-cleared delivery + waving debounce (issue #671).**
 * `flag.yellow.cleared` is a one-shot event, so the cleared contract is
 * `queueable` — a fire deferred behind an equal-weight non-flag line
 * (spotter call, pit chatter) replays when the bus idles instead of being
 * silently dropped. Its `speakGate` re-reads the live yellow bits when the
 * line comes to speak, so a clear that waited is refused when a yellow is out
 * again at that moment (issue #1871). The waving contracts carry a
 * 30 s `cooldown` ({@link WAVING_FLAG_COOLDOWN_MS}) because iRacing re-raises
 * the waving bits on every re-approach of a persistent incident zone.
 *
 * **Penalty-flag delivery (issue #923).** The penalty raises — `BLACK`,
 * `DISQUALIFY`, `DQ_SCORING_INVALID` — are `queueable`: each is a one-shot
 * edge that never re-fires, and a raise landing while an equal- or
 * higher-weight line held the Voice bus (another flag, a spotter call, a
 * CRITICAL line) was silently dropped — a penalty the driver was never told
 * about. The penalty is a sustained state (serving requires a pit visit), so
 * a replay a few seconds late is always still correct and no speak-time gate
 * is needed (the #867 meatball reasoning) — and for the same reason each waits
 * up to 30 s for the bus rather than the engine's default (issue #1185). A
 * black→DQ escalation while queued resolves structurally: the three share the
 * `penalty` supersede group, so the DQ fire replaces the waiting black one.
 *
 * **Flags that waited (issue #1996).** A flag that is not `queueable` can
 * still wait: behind a lighter line, or out the silence during a Damage
 * Report. So a flag that can come down asks at speak time whether it has
 * ({@link stillShownGate}), the track-state flags share a supersede group
 * ({@link TRACK_STATE_GROUP}), and a red flag and a full-course yellow wait
 * longer than the default.
 */
import { AudioBus, AudioChannel } from "@iracedeck/audio-service";
import type { SessionCategory, SessionClass, SimEventName, SimEventOf } from "@iracedeck/event-bus";
import {
  Flags,
  hasFlag,
  isLiveOnTrack,
  isPenaltyFlagActive,
  isPostRace,
  isPreGreen,
  isYellowFlagActive,
} from "@iracedeck/iracing-sdk";
import type { TelemetryData } from "@iracedeck/sim-events-iracing";

import type { ScenarioContext, ScenarioContract, SpeakGate } from "../../dsl.js";
import { WEIGHT } from "../../dsl.js";
import type { IScenarioEngine } from "../../interpreter.js";
import { isRaceSession, sessionCategoryOf } from "./race-start.js";

/**
 * The sim reads the flag family makes (#1378), injected rather than imported
 * from the translator: the classified session for the race-only gates and the
 * `session.*` vocabulary, the standing-start grid for the rolling-only
 * formation cue, and the latest telemetry tick for the speak-time gates of
 * the yellow all-clear and the furled pair. {@link buildFlagAlerts} closes
 * over one of these, so the gate a contract asks and the condition a pack may
 * write are one definition.
 */
export type FlagAlertsDeps = {
  getLatestTelemetry: () => TelemetryData | null;
  getSessionClass: () => SessionClass | null;
  getStandingStart: () => boolean;
};

/**
 * One build of the flag family (#1378): the vocabulary its scripts may name
 * and the contracts, built over the same {@link FlagAlertsDeps}. Register the
 * vocabulary before the contracts, as every family does, so the first
 * `setScripts` compile sees it.
 */
export type FlagAlertsFamily = {
  registerVocabulary(engine: Pick<IScenarioEngine, "defineCond" | "defineCase">): void;
  contracts: readonly ScenarioContract[];
};

// These callouts only make sense to a driver IN the car and live, so also gate
// on `isLiveOnTrack` — silent while out of the car at the grid / in a replay
// (issue #480 follow-up). And gate OFF after the race finishes (`isPostRace` —
// Checkered / CoolDown): iRacing re-asserts the grid bits during cool-down /
// next-session grid formation, which would otherwise re-fire the bit-driven
// progression callouts (crossed / green-held) after the checkered — the #657
// post-race misfire.
// Read from the event's telemetry at fire time.
// Exported since #1127: the caution family's contracts carry the same gate,
// and it is the same question there — a caution sequence is race-only, means
// nothing out of the car, and must not re-fire on the grid bits iRacing
// re-asserts after the checkered. The rolling-start formation's three calls
// take it too (issue #1167). One definition, so the families cannot drift
// apart on what "live in a race" means. A factory over the session read
// since #1378 (the classified session since #1587), so each family builds it
// over the read it was handed rather than over the translator module.
export type LiveRaceCarGate = (e: SimEventOf<SimEventName>) => boolean;

export function createLiveRaceCar(getSessionClass: () => SessionClass | null): LiveRaceCarGate {
  return (e) =>
    isRaceSession(getSessionClass()) &&
    isLiveOnTrack(e.telemetry as TelemetryData | null) &&
    !isPostRace(e.telemetry as TelemetryData | null);
}

/**
 * Every gate and read one build of the family shares, each closed over the
 * build's {@link FlagAlertsDeps} once — so a predicate that is both a contract's
 * gate and a published condition (#1138) stays one definition (#1378).
 */
type FlagGates = {
  raceOnly: () => boolean;
  liveRaceCar: LiveRaceCarGate;
  rollingFormationOnly: LiveRaceCarGate;
  sessionCategory: () => SessionCategory | null;
  yellowStillClear: () => boolean;
  whiteStillAhead: (ctx: ScenarioContext) => boolean;
  furledStillUp: () => boolean;
  furledWithdrawnUnspoken: () => boolean;
  furledStillShown: () => boolean;
  furledWithdrawn: () => boolean;
};

function createFlagGates(deps: FlagAlertsDeps): FlagGates {
  const liveRaceCar = createLiveRaceCar(deps.getSessionClass);

  return {
    // Race-progression / formation flags (green-held, crossed) are race-only
    // concepts. iRacing raises the grid bits while forming the race grid at the
    // END of a qualifying session, so without this gate they fired at the
    // qualifying checkered (issue #480 follow-up).
    // Live-read at fire time, mirroring the session branching the
    // green/white/checkered scripts do through `session.type`.
    raceOnly: () => isRaceSession(deps.getSessionClass()),
    liveRaceCar,
    // Rolling-only formation cue (green-held). A standing start has no pace lap, yet
    // iRacing sets the grid bits throughout the standing grid — so suppress during a
    // standing-start pre-green phase (the start-light family owns that lead-in).
    // Restarts (Racing state) and rolling starts still fire (issue #480 follow-up).
    // (The sibling "one pace lap to go" cue is gated rolling-only in its diff
    // instead — `diff/pace-laps.ts`, issue #657 — and is built by the
    // rolling-start family since #1167.)
    rollingFormationOnly: (e) =>
      liveRaceCar(e) && !(deps.getStandingStart() && isPreGreen(e.telemetry as TelemetryData | null)),
    sessionCategory: () => sessionCategory(deps),
    // The all-clear's speak-time question (issue #1871). The same predicate the
    // translator's validated clear is built on, so the two layers cannot
    // disagree on what counts as a yellow. Missing telemetry reads as clear, so
    // the gate never suppresses on missing data (the #574 precedent).
    yellowStillClear: () => !isYellowFlagActive(deps.getLatestTelemetry()),
    // Missing telemetry reads as not crossed (the #574 precedent).
    whiteStillAhead: (ctx) => {
      const raisedOn = (ctx.telemetry as TelemetryData | null)?.Lap;
      const lap = deps.getLatestTelemetry()?.Lap;

      return !isRaceSession(deps.getSessionClass()) || raisedOn === undefined || lap === undefined || lap <= raisedOn;
    },
    furledStillUp: () => furledStillUp(deps),
    furledWithdrawnUnspoken: () => furledWithdrawnUnspoken(deps),
    furledStillShown: () => furledStillShown(deps),
    furledWithdrawn: () => furledWithdrawn(deps),
  };
}

/**
 * The penalty raises' supersede group (issue #1185): a newer penalty replaces
 * one still waiting, so a disqualification raised while the black line waits
 * is the line the driver hears (#923), never both.
 */
const PENALTY_GROUP = "penalty";

/**
 * How long a penalty line may wait for the bus (issue #1185). A penalty lasts
 * until served — a pit visit, far longer than this — so a busy minute must
 * not cost the driver the line, and a line heard late is still true. The
 * meatball takes the same wait for the same reason.
 */
const PENALTY_MAX_QUEUE_WAIT_MS = 30_000;

/**
 * The furled pair's supersede group (issue #1185): a clear replaces a waiting
 * warning and a fresh warning a waiting clear — only the newest state of the
 * furled flag is worth saying.
 */
const FURLED_GROUP = "furled";

/**
 * The fields every flag contract shares. Exported for the one flag contract
 * built elsewhere: `pit-crew.flag-one-pace-lap-to-go` is a formation call,
 * built with the rolling-start family's readers (`rolling-start.ts`, issue
 * #1167), and keeps this family's id, weight and preemption family.
 */
export function flagContract(id: string): ScenarioContract {
  return {
    id: `pit-crew.flag-${id}`,
    channel: AudioChannel.Voice,
    bus: AudioBus.Voice,
    base: "voice/{voice}",
    weight: WEIGHT.SAFETY,
    family: "flag",
  };
}

/**
 * The supersede group of the flags that say what state the track is in
 * (issue #1996): of those that wait, only the newest is worth saying. The
 * same rule as `family: "flag"`, which reaches only the line that is playing.
 * A blue, white or debris flag is beside it: each can be true at once. So is
 * the red, which no later yellow may cost the driver.
 */
const TRACK_STATE_GROUP = "track-state";

/** The supersede group of the white flag's two calls to the player (issue #1996): their last lap replaces the heads-up for it. */
const WHITE_GROUP = "white";

/** A build's {@link stillShownGate}, over its telemetry read. */
type ShownGate = (flag: string, isUp: (telemetry: TelemetryData | null) => boolean) => SpeakGate;

const flagUp =
  (flag: number) =>
  (telemetry: TelemetryData | null): boolean =>
    hasFlag(telemetry?.SessionFlags ?? 0, flag);

/** A full-course caution, standing or waving. A local yellow left behind by one that ended does not count. */
const cautionUp = (telemetry: TelemetryData | null): boolean =>
  flagUp(Flags.Caution)(telemetry) || flagUp(Flags.CautionWaving)(telemetry);

/**
 * A local yellow with no full-course caution out: one a caution has overtaken
 * is no longer worth saying, and the caution's own call waits beside it.
 */
const localYellowUp = (telemetry: TelemetryData | null): boolean =>
  (flagUp(Flags.Yellow)(telemetry) || flagUp(Flags.YellowWaving)(telemetry)) && !cautionUp(telemetry);

/**
 * The speak-time gate of a flag that can come down while its call waits
 * (issue #1996): refused once the flag that was up when it was raised is no
 * longer shown, a call cut and brought back included. Where either reading is
 * missing, or the event's own does not show the flag (the scenario harness),
 * nothing says it came down, and it speaks.
 */
function stillShownGate(deps: FlagAlertsDeps): ShownGate {
  return (flag, isUp) => {
    const stillShown = (ctx: ScenarioContext): boolean => {
      const latest = deps.getLatestTelemetry();

      return !isUp(ctx.telemetry as TelemetryData | null) || latest?.SessionFlags === undefined || isUp(latest);
    };

    return {
      description: `${flag} is still being shown when a call that had to wait comes to speak.`,
      admit: stillShown,
      readmit: stillShown,
    };
  };
}

/** How long a blue-flag line is remembered: longer than anyone asks back ({@link wasBlueFlagSpokenWithin}). */
const BLUE_FLAG_MEMORY_MS = 60_000;

/**
 * When the latest blue-flag lines took the radio, on the engine's clock
 * (#1119). More than the last one, as a line cut before it was heard takes
 * only its own time back, and the next is admitted before that.
 */
let blueFlagLines: readonly { at: number; event: ScenarioContext["event"] }[] = [];

/** The remembered lines but `event`'s. Only the latest: two fires without an event look the same, and the first was heard. */
function withoutLatest(event: ScenarioContext["event"]): typeof blueFlagLines {
  const latest = blueFlagLines.findLastIndex((line) => line.event === event);

  return blueFlagLines.filter((_, i) => i !== latest);
}

/** When the blue-flag line last took the radio, or null. */
function blueFlagSpokenAt(): number | null {
  return blueFlagLines.at(-1)?.at ?? null;
}

const yellowLocal = (shown: ShownGate): ScenarioContract => ({
  ...flagContract("yellow-local"),
  supersedeGroup: TRACK_STATE_GROUP,
  description:
    "iRacing shows you a standing (not waving) local yellow for an incident in the sector ahead, in any session.",
  when: {
    event: "flag.yellow.raised",
    where: (e) => (e as SimEventOf<"flag.yellow.raised">).data.scope === "local",
  },
  speakGate: shown("A local yellow, with no full-course caution in its place,", localYellowUp),
});

const yellowFull = (shown: ShownGate): ScenarioContract => ({
  ...flagContract("yellow-full"),
  supersedeGroup: TRACK_STATE_GROUP,
  maxQueueWaitMs: CAUTION_MAX_QUEUE_WAIT_MS,
  description:
    "iRacing shows you a standing (not waving) full-course caution, putting the whole field under yellow, in any session.",
  when: {
    event: "flag.yellow.raised",
    where: (e) => (e as SimEventOf<"flag.yellow.raised">).data.scope === "full",
  },
  speakGate: shown("The full-course caution", cautionUp),
});

// `queueable: true` (issue #671) mirrors the FURLED precedent below: the
// cleared event is one-shot and the all-clear is a sustained state, so a fire
// deferred behind an equal-weight line (spotter call, pit chatter) must replay
// when the bus idles instead of being dropped — the "no Yellow cleared heard"
// bug. The `speakGate` (issue #1871) covers the case where the all-clear is NOT
// sustained: a yellow or caution out again when the call comes to speak drops
// it, instead of telling the driver the opposite of what is on track. Nothing else
// drops it: the fresh raise shares no supersede group with the clear, and may
// itself be silent (a waving re-raise inside its cooldown, an opt-out).
const yellowCleared = (g: FlagGates): ScenarioContract => ({
  ...flagContract("yellow-cleared"),
  queueable: true,
  description:
    "A LOCAL yellow has been withdrawn and every yellow and caution flag has stayed down for three seconds straight; a full-course episode stays silent, since its restart is already announced.",
  when: { event: "flag.yellow.cleared" },
  speakGate: {
    description: "No yellow or caution flag is being shown when the call comes to speak.",
    admit: g.yellowStillClear,
  },
});

const GREEN: ScenarioContract = {
  ...flagContract("green"),
  supersedeGroup: TRACK_STATE_GROUP,
  description:
    "The green flag comes out with no start signal from iRacing, as when a practice or qualifying session goes green; a race start and an oval caution restart carry that signal and stay silent here.",
  when: { event: "flag.green.raised" },
};

const blue = (shown: ShownGate): ScenarioContract => {
  const stillShown = shown("The blue flag", flagUp(Flags.Blue));
  // The claim: only the moment it is asked knows that the line was heard. A
  // line that was cut and comes back is heard then, not when it first started.
  const claim = (ctx: ScenarioContext, earlier: typeof blueFlagLines): true => {
    blueFlagLines = [
      ...earlier.filter(({ at }) => ctx.now - at < BLUE_FLAG_MEMORY_MS),
      { at: ctx.now, event: ctx.event },
    ];

    return true;
  };

  return {
    ...flagContract("blue"),
    description:
      "A faster car is closing to lap you and iRacing shows you the blue flag, in any session; a blue shown together with the green at a start is ignored.",
    when: { event: "flag.blue.raised" },
    speakGate: {
      description: `${stillShown.description} Speaking it silences a faster class call due just after it.`,
      admit: (ctx) => stillShown.admit(ctx) && claim(ctx, blueFlagLines),
      readmit: (ctx) => stillShown.admit(ctx) && claim(ctx, withoutLatest(ctx.event)),
      release: (event) => {
        blueFlagLines = withoutLatest(event);
      },
    },
  };
};

const white = (g: FlagGates): ScenarioContract => ({
  ...flagContract("white"),
  supersedeGroup: WHITE_GROUP,
  description:
    "iRacing raises the white flag: in a race while the leader is still approaching the line for the final lap, in practice or qualifying as you begin your own last lap.",
  when: { event: "flag.white.raised" },
  // In a race the line says the last lap is about to start, so a call that had
  // to wait past the driver's own crossing (issue #1996) is no longer true.
  speakGate: {
    description: "In a race, you have not crossed the line to start that lap since the flag came out.",
    admit: g.whiteStillAhead,
    readmit: g.whiteStillAhead,
  },
});

// Stage 2 of the two-stage white (issue #772): the player crosses S/F while
// the white flag flies — the start of THEIR last lap. Race-only BOTH in the
// translator's diff (in practice/qualifying the white is shown exactly when
// the player starts their own final lap, so a split would swallow the only
// callout those sessions get) and on the contract `where:` here (belt and
// suspenders — it also keeps a harness-fired event honest about the session
// the catalog designed it for). Shares `family: "flag"`, so
// when the player IS the leader the diff skips the heads-up entirely rather
// than letting this fire preempt it mid-sentence. Rides the same
// `calloutEnabledFlagWhite` opt-in as the raise (a stage of the same callout,
// the #572 modifier precedent).
// `queueable: true` (the YELLOW_CLEARED / FURLED precedent): the crossing is
// a one-shot event and the last lap is a sustained state, so a fire deferred
// behind an equal-weight line (a spotter call while battling into the last
// lap — exactly when this fires) must replay when the bus idles instead of
// being silently dropped; the translator's per-episode latch means it would
// never re-fire.
const whiteLastLap = (g: FlagGates): ScenarioContract => ({
  ...flagContract("white-last-lap"),
  queueable: true,
  supersedeGroup: WHITE_GROUP,
  description:
    "You cross the start/finish line with the white flag flying in a race and begin your own final lap, once per white flag; a crossing that lands while the heads-up is still playing is skipped.",
  when: { event: "flag.white-last-lap.raised", where: () => g.raceOnly() },
});

// The leader's final lap (issue #936, stage 3 of the white family): fired by
// the translator's lap-count detection — most valuable when we're far behind
// the leader and our own white is still minutes away. The diff latches once
// per race (green re-arms) and suppresses when the player IS the leader or
// already has their own white up, so this can never double up with the
// #772 heads-up. Rides `calloutEnabledFlagWhite` (one subject, the #772
// precedent); `queueable: true` for the same one-shot-latch reason as
// WHITE_LAST_LAP.
const whiteLeader = (g: FlagGates): ScenarioContract => ({
  ...flagContract("white-leader"),
  queueable: true,
  description:
    "The overall race leader starts the final lap, judged from lap counting, while you are not the leader and have no white flag of your own yet; once per race.",
  when: { event: "flag.white-leader.raised", where: () => g.raceOnly() },
});

const red = (shown: ShownGate): ScenarioContract => ({
  ...flagContract("red"),
  maxQueueWaitMs: PENALTY_MAX_QUEUE_WAIT_MS,
  description: "A red flag is thrown and the session is halted, in any session type.",
  when: { event: "flag.red.raised" },
  speakGate: shown("The red flag", flagUp(Flags.Red)),
});

// `queueable: true` (issue #923): a directly-issued black flag — pit-lane
// speeding, a race-admin `!black`, escalation after an ignored meatball —
// arrives with no furled warning phase, and the raise is a one-shot edge that
// never re-fires. Without queueable, a raise landing while an equal-weight
// line (another flag, the spotter info line) or a higher-weight
// line (meatball, a proximity call) held the Voice bus was dropped and the
// driver never told about the penalty. Serving takes a pit visit (≥ 30 s),
// far beyond the seconds a queued fire waits, so a replay at idle is always
// still correct — no speak-time gate (the #867 meatball precedent); a
// black→DQ escalation while queued is covered structurally (the DISQUALIFY
// fire shares the `penalty` supersede group and replaces the waiting black).
const BLACK: ScenarioContract = {
  ...flagContract("black"),
  queueable: true,
  supersedeGroup: PENALTY_GROUP,
  maxQueueWaitMs: PENALTY_MAX_QUEUE_WAIT_MS,
  description:
    "iRacing shows you the black flag on its own, in any session; when it comes together with a disqualification the disqualify line speaks instead.",
  when: { event: "flag.black.raised" },
};

const CHECKERED: ScenarioContract = {
  ...flagContract("checkered"),
  description:
    "You take the checkered flag: at your own crossing of the line in qualifying and a race (the flag flies for the field before that), or the moment the session ends in practice.",
  when: { event: "flag.checkered.raised" },
};

const debris = (shown: ShownGate): ScenarioContract => ({
  ...flagContract("debris"),
  description:
    "iRacing shows the debris flag for something lying on the track ahead, in any session; only the raise speaks, never the clear.",
  when: { event: "flag.debris.raised" },
  speakGate: shown("The debris flag", flagUp(Flags.Debris)),
});

// Meatball is the one flag the driver may genuinely miss — failing to
// pit on a meatball is a black-flag penalty. Give it `weight: WEIGHT.CRITICAL`
// with `interrupt: true` so it cuts in-flight engineer chatter mid-message.
// Intentionally NOT in `family: "flag"`: a routine yellow must not cancel
// a still-playing meatball. `queueable: true` (issue #867): a spotter
// proximity call at `WEIGHT.PROXIMITY` outranks the meatball, so a collision
// (either the spotter cutting a playing meatball line, or the meatball raise
// arriving during a spotter clip) defers it for replay the moment the clip
// ends instead of losing the box-for-repairs instruction forever — the raise
// is a one-shot edge that never re-fires, and the instruction stays valid
// until obeyed, so a ~1 s-late replay is always correct.
const MEATBALL: ScenarioContract = {
  id: "pit-crew.flag-meatball",
  description:
    "Your car takes enough damage that iRacing orders it to the pits and shows you the meatball flag, in any session.",
  when: { event: "flag.meatball.raised" },
  channel: AudioChannel.Voice,
  bus: AudioBus.Voice,
  base: "voice/{voice}",
  weight: WEIGHT.CRITICAL,
  interrupt: true,
  queueable: true,
  // The instruction stays valid until obeyed (issue #1185): a busy minute
  // must not cost it, so it waits as long as the penalty lines do.
  maxQueueWaitMs: PENALTY_MAX_QUEUE_WAIT_MS,
};

// Driver-black splits (issue #480). `Disqualify` is split out of the generic
// `black` callout — "Disqualified. Pull off." carries different urgency than a
// routine black flag. `Furled` and `DqScoringInvalid` are new bits the engineer
// previously ignored. All share `family: "flag"` + `WEIGHT.SAFETY` like the
// other flags. `queueable: true` (issue #923): the same one-shot loss paths as
// BLACK above — and a DQ is even more must-hear.
const DISQUALIFY: ScenarioContract = {
  ...flagContract("disqualify"),
  queueable: true,
  supersedeGroup: PENALTY_GROUP,
  maxQueueWaitMs: PENALTY_MAX_QUEUE_WAIT_MS,
  description:
    "iRacing disqualifies you and shows the disqualify flag — the incident limit, or a race admin — in any session; a black flag shown alongside it stays silent.",
  when: { event: "flag.disqualify.raised" },
};

// ── Furled raised/cleared pairing state (issue #669) ──
// The queueable FURLED fire can sit behind a longer call (incident points,
// readbacks) and replay only when the bus idles — by which time the warning
// may already be withdrawn. A deferred fire's `where:` is NOT re-run, so the
// re-check is the contract's `speakGate` (issue #1138): the engine asks it
// after the active voice's script has expanded and before the ops take the
// bus, on the first fire and on every replay, and a `false` drops the fire
// whole (no line, and no frame around a body that never plays).
// `furledRaisedSpoken` records that the raised line actually reached the
// speaker; the cleared line's gate consumes it so "Black flag cleared." never
// plays for a warning the driver was never told about. The translator's own
// `furledAnnounced` gate can't cover this — it tracks event emission, not
// audio playback.
//
// Both markings live in the GATES, which is what makes the pairing hold for
// every voice pack rather than only for one that keeps a script `if` — it was
// the script's `flag.furledStillShown` / `flag.furledWithdrawn` until #1138,
// and a pack that dropped those announced a stale flag and then never got the
// cleared line. The two conditions stay published as PURE reads (below), so a
// pack that writes the belt-and-braces `if` cannot mark or consume anything.
let furledRaisedSpoken = false;

/** @internal Test seam — seed/reset the raised-spoken pairing state. */
export function _setFurledRaisedSpoken(value: boolean): void {
  furledRaisedSpoken = value;
}

/**
 * @internal Test seam — read the raised-spoken marker without moving it. What
 * the purity tests (#1138) assert against: a registered condition a pack
 * wrapped its body in must leave the marker exactly where it was, and only
 * the contract's gate may move it.
 */
export function _getFurledRaisedSpoken(): boolean {
  return furledRaisedSpoken;
}

/**
 * This file's module state, for the Telemetry Snapshot (issue #1387): whether
 * the furled-flag line reached the speaker and its cleared line is still
 * owed, and when the blue-flag line last did. A pure read.
 */
export function readFlagAlertsDebugState(): { furledRaisedSpoken: boolean; blueFlagSpokenAt: number | null } {
  return { furledRaisedSpoken, blueFlagSpokenAt: blueFlagSpokenAt() };
}

/** Whether the blue-flag line took the radio in the last `ms` (#1119): the faster-class last call would repeat it. */
export function wasBlueFlagSpokenWithin(ms: number, now: number): boolean {
  const at = blueFlagSpokenAt();

  return at !== null && now >= at && now - at < ms;
}

/** @internal Exported for test isolation only. */
export function _resetBlueFlagSpoken(): void {
  blueFlagLines = [];
}

// Live `Furled`-bit read for the speak-time gates. `fallbackWhenUnknown`
// decides the missing-telemetry answer (scenario harness, disconnect): each
// gate passes the value that keeps it from suppressing on missing data (the
// #574 precedent) — the raised gate treats unknown as still-up (`true`), the
// cleared gate treats unknown as not-re-raised (`false`). With iRacing
// connected the translator's latest tick is always available, which is the
// only case the gates exist for.
function furledBitUp(deps: FlagAlertsDeps, fallbackWhenUnknown: boolean): boolean {
  const telemetry = deps.getLatestTelemetry();

  if (telemetry === null) return fallbackWhenUnknown;

  return hasFlag(telemetry.SessionFlags ?? 0, Flags.Furled);
}

// Live Black/Disqualify read for the cleared gate's escalation check (issue
// #846). iRacing raises the actual black flag by CLEARING `Furled` and setting
// `Black` in one transition, so a furled-cleared meeting either penalty bit at
// speak time is the ESCALATION, not a withdrawal — the black/DQ callout owns
// that moment, and "Black flag cleared." would announce the opposite. The
// translator suppresses the same-tick case; this covers a legitimately-emitted
// clear that queued behind a longer line and was overtaken by the escalation
// before the bus idled. Delegates to the SAME `isPenaltyFlagActive` predicate
// the translator's suppression uses, so the two layers' definitions of
// "escalated" can't diverge. Missing telemetry reads as not-escalated so the
// gate never suppresses on missing data (the #574 precedent — keeps the
// scenario harness firable without iRacing).
function penaltyBitUp(deps: FlagAlertsDeps): boolean {
  return isPenaltyFlagActive(deps.getLatestTelemetry());
}

// The two published conditions (issue #1138) — the questions the gates below
// ask, as PURE reads, and the very predicates those gates call before they
// commit anything. A pack may wrap either line's body in its condition
// belt-and-braces, and evaluating one must then move nothing: the marking
// and the consuming belong to the gate, which runs once, only for a fire
// that goes on to play. An `if` is also expanded on the resume path (#758),
// where a marker moved a second time would be a bug of its own.
function furledStillUp(deps: FlagAlertsDeps): boolean {
  return furledBitUp(deps, true);
}

// The sub-predicate the cleared pair shares: the warning is down and the
// raise was actually told to the driver. The escalation check (#846) is kept
// OUT of it on purpose — the gate consumes the marker on an escalation, the
// pure read merely reports one.
function furledClearedAfterSpoken(deps: FlagAlertsDeps): boolean {
  return !furledBitUp(deps, false) && furledRaisedSpoken;
}

function furledWithdrawnUnspoken(deps: FlagAlertsDeps): boolean {
  return furledClearedAfterSpoken(deps) && !penaltyBitUp(deps);
}

// The raised line's speak-time gate (issue #1138): the pure read, and then —
// admitting the call is what marks the raise as announced, so the side effect
// lives in the gate on purpose. `admit` is the one place a fire may commit
// something, because it runs only for a fire that then plays.
function furledStillShown(deps: FlagAlertsDeps): boolean {
  if (!furledStillUp(deps)) return false;

  furledRaisedSpoken = true;

  return true;
}

// The cleared line's speak-time gate, the mirror of the raised one: a queued
// clear is stale when the warning is already BACK UP by the time the bus idles
// (the re-raise is debounced upstream, so a fresh raised fire may not have
// superseded this one in the queue yet), or when a fresh raised fire
// reset the spoken marker while this clear sat in the queue. A clear meeting
// Black/Disqualify is the escalation (issue #846) — the episode is over for
// good (no further cleared event is coming: the diff consumed its announce),
// so the marker is consumed WITHOUT playing — which is why this is NOT
// `furledWithdrawnUnspoken()` followed by the write: that read folds the
// escalation in, and a refusal on it must still consume. Otherwise only a
// clear that actually plays consumes the marker.
function furledWithdrawn(deps: FlagAlertsDeps): boolean {
  if (!furledClearedAfterSpoken(deps)) return false;

  furledRaisedSpoken = false;

  return !penaltyBitUp(deps);
}

// `queueable: true` so a furled-black-flag call deferred behind another
// safety-level line (another flag / spotter focus) replays when the bus next
// idles instead of being dropped — it carries a give-the-time-back instruction
// the driver needs to hear, and the furled state is sustained so a slightly
// late call is still correct. The `speakGate` covers the case where the state
// ISN'T sustained: a warning withdrawn while the call sat in the queue is
// dropped instead of announcing a flag that's already gone — and admitting it
// is what marks the raise as announced, so the cleared line below can only
// follow a raised line the driver actually heard.
const furled = (g: FlagGates): ScenarioContract => ({
  ...flagContract("furled"),
  queueable: true,
  supersedeGroup: FURLED_GROUP,
  description:
    "The furled black flag has stayed up on your car for a full second — a warning for time gained off track, not the half-second flicker of a brief excursion — in any session.",
  when: {
    event: "flag.furled.raised",
    // A fresh raised episode invalidates any stale spoken marker a previous
    // episode left behind (e.g. a session change wiped the translator's state
    // before the falling edge, so no cleared event ever consumed it).
    where: () => {
      furledRaisedSpoken = false;

      return true;
    },
  },
  speakGate: {
    description:
      "The furled black flag is still being shown when the call comes to speak; speaking it marks the warning as announced.",
    admit: g.furledStillShown,
  },
});

// Fires when an announced furled warning is withdrawn (issue #669) — the
// translator gates `flag.furled.cleared` on the raised EVENT having fired, and
// the `where:` below narrows that to the raised LINE having actually been
// spoken: a raised fire that was queued behind a longer call and then dropped
// at speak time (flag already down) must not be followed by a stray "Black
// flag cleared.". `queueable: true` like YELLOW_CLEARED: the all-clear is a
// sustained state, so a fire deferred behind an equal-weight line replays when
// the bus next idles instead of being dropped. The `speakGate` is what
// consumes the marker.
const furledCleared = (g: FlagGates): ScenarioContract => ({
  ...flagContract("furled-cleared"),
  queueable: true,
  supersedeGroup: FURLED_GROUP,
  description:
    "The furled black flag comes down off your car after it was called, in any session, with no black flag or disqualification taking its place at that moment.",
  when: {
    event: "flag.furled.cleared",
    // Passive read — consumption happens at speak time in the gate, so the
    // marker pairs with the line actually reaching the speaker on both sides.
    where: () => furledRaisedSpoken,
  },
  speakGate: {
    description:
      "The announced furled flag is still down when the call comes to speak, with no black flag or disqualification in its place; speaking it consumes the announcement.",
    admit: g.furledWithdrawn,
  },
});

// `queueable: true` (issue #923) — the same one-shot penalty edge as BLACK /
// DISQUALIFY above, with the same loss paths and sustained-state reasoning.
const DQ_SCORING_INVALID: ScenarioContract = {
  ...flagContract("dq-scoring-invalid"),
  queueable: true,
  supersedeGroup: PENALTY_GROUP,
  maxQueueWaitMs: PENALTY_MAX_QUEUE_WAIT_MS,
  // A finished result, unlike the black flag (a penalty still to serve) and
  // the plain disqualification (whose line tells the driver to pull off the
  // track): disqualified with scoring invalidated stays true out of the car,
  // so a call still waiting when the driver leaves it is kept (issue #1759).
  keepOnLiveViewExit: true,
  description:
    "iRacing shows the flag that disqualifies you and invalidates your scoring at the same time, in any session.",
  when: { event: "flag.dq-scoring-invalid.raised" },
};

// Race-progression flags (issue #480) — crossed and green-held. iRacing's own
// ten- and five-to-go bits speak nothing since #1975: the laps to go are
// counted by the translator and called by `race-marks.ts`.
const crossed = (g: FlagGates): ScenarioContract => ({
  ...flagContract("crossed"),
  description:
    "The crossed flags come out at the halfway point of a race while you are live in the car; never in practice or qualifying, and never after the checkered.",
  when: { event: "flag.crossed.raised", where: g.liveRaceCar },
});

// "One pace lap to go" on a rolling start (issue #657) is not in this list
// since #1167: `pit-crew.flag-one-pace-lap-to-go` keeps its id and this
// family's preemption, but it is a formation call — gated on the formation
// still running and naming the car to form up behind — so the rolling-start
// family builds it (`buildRollingStartContracts` in `rolling-start.ts`).

const greenHeld = (g: FlagGates, shown: ShownGate): ScenarioContract => ({
  ...flagContract("green-held"),
  supersedeGroup: TRACK_STATE_GROUP,
  description:
    "iRacing holds the green seconds before a rolling start or restart goes green, often while the pace car is still on track, with you live in the car; never on a standing-start grid.",
  when: { event: "flag.green-held.raised", where: g.rollingFormationOnly },
  speakGate: shown("The held green", flagUp(Flags.GreenHeld)),
});

/**
 * Issue #671 — iRacing re-raises the waving bits on every zone re-approach
 * while an incident persists; the cooldown collapses the repeats to one
 * callout per 30 s window, mirroring CrewChief's
 * `timeBetweenYellowFlagMessages`.
 */
export const WAVING_FLAG_COOLDOWN_MS = 30_000;

/**
 * How long a caution call may wait for the bus (issue #1185) — the caution
 * flag's own line here and every gated `caution-*` contract in `caution.ts`.
 * A crash brings the caution out while the incident line holds the bus, and
 * the calls then queue behind it and each other: in the #1288 log's own
 * timeline the pace-car call waits about 8.5 s, past the engine's default.
 * A caution lasts minutes, and each gated call re-checks at speak time that
 * it is still out, so a call heard late is still true.
 */
export const CAUTION_MAX_QUEUE_WAIT_MS = 20_000;

// Caution-waving variants (issue #480) — separate, more-urgent callouts than the
// base static yellows. The translator's reworked yellow detection guarantees a
// base yellow and its waving variant never double-fire. Both carry the 30 s
// cooldown (issue #671): the iRacing YellowWaving bit re-raises each time the
// player re-approaches a persistent incident, which replayed the callout on
// every pass.
const yellowWaving = (shown: ShownGate): ScenarioContract => ({
  ...flagContract("yellow-waving"),
  supersedeGroup: TRACK_STATE_GROUP,
  cooldown: WAVING_FLAG_COOLDOWN_MS,
  description:
    "You enter the zone of a fresh incident and iRacing shows you the waving local yellow, in any session; a later pass through the same zone re-raises it, at most once per thirty seconds.",
  when: { event: "flag.yellow-waving.raised" },
  speakGate: shown("A local yellow, with no full-course caution in its place,", localYellowUp),
});

// `queueable: true` (issue #1127) — measured, not inferred. In the first
// session of the 2026-09-17 capture this call fired 0.8 s after the `!yellow`
// and was DROPPED because the spotter held the Voice bus with "car outside";
// without the flag an equal-weight fire that cannot take the bus is discarded
// rather than deferred, so the driver got no audio at all for the caution
// coming out — the report #1127 was filed with. The caution is a sustained
// state that lasts minutes, so a replay a second or two late is always still
// correct (the YELLOW_CLEARED / FURLED reasoning), and the 30 s cooldown below
// still collapses the bit's re-raises.
const CAUTION_WAVING: ScenarioContract = {
  ...flagContract("caution-waving"),
  queueable: true,
  // Waits as long as the caution family's calls (issue #1185).
  maxQueueWaitMs: CAUTION_MAX_QUEUE_WAIT_MS,
  cooldown: WAVING_FLAG_COOLDOWN_MS,
  description:
    "The full-course caution is shown waving to the field, in any session; a repeat inside thirty seconds stays silent.",
  when: { event: "flag.caution-waving.raised" },
};

/**
 * Build the flag family over one set of sim reads (#1378): the twenty-three
 * contracts, in their registration order, and the vocabulary their scripts
 * may name. Both halves close over the same gates, so the furled pair's
 * speak-time gate and the condition a pack may write are one definition
 * (#1138), as are the session rule the `where:` gates read and the one the
 * `session.*` vocabulary publishes. The furled pairing marker is module
 * state, shared by every build — the plugin builds once, in `registerPitCrew`.
 */
export function buildFlagAlerts(deps: FlagAlertsDeps): FlagAlertsFamily {
  const g = createFlagGates(deps);
  const shown = stillShownGate(deps);

  return {
    registerVocabulary: (engine) => defineFlagVocabulary(engine, g),
    contracts: [
      yellowLocal(shown),
      yellowFull(shown),
      yellowCleared(g),
      GREEN,
      blue(shown),
      white(g),
      whiteLastLap(g),
      whiteLeader(g),
      red(shown),
      BLACK,
      CHECKERED,
      debris(shown),
      MEATBALL,
      DISQUALIFY,
      furled(g),
      furledCleared(g),
      DQ_SCORING_INVALID,
      crossed(g),
      greenHeld(g, shown),
      yellowWaving(shown),
      CAUTION_WAVING,
    ],
  };
}

/**
 * The family's scenario ids, in registration order. Derived from a build with
 * no sim wired — the reads a build is given cannot change an id — so the two
 * can never drift.
 */
export const FLAG_SCENARIO_IDS: readonly string[] = buildFlagAlerts({
  getLatestTelemetry: () => null,
  getSessionClass: () => null,
  getStandingStart: () => false,
}).contracts.map((s) => s.id);

/**
 * The clip sources the flag scripts draw from — every `pool:flags/<base>`
 * the bundled script may write, as a literal list, since nothing derives it
 * (no registry pool exists for this family). The completeness tests read
 * it: the bundled voice must ship at least one clip for each, and the
 * bundled script must reference exactly this set. A `(group, base)` a
 * script addresses is published — renaming a base is a rename in every
 * pack's script and every pack's clip folder.
 */
export const FLAG_CLIP_SOURCES: readonly { group: "flags"; base: string }[] = [
  { group: "flags", base: "yellow-local" },
  { group: "flags", base: "yellow-full" },
  { group: "flags", base: "yellow-cleared" },
  { group: "flags", base: "blue" },
  { group: "flags", base: "red" },
  { group: "flags", base: "black" },
  { group: "flags", base: "debris" },
  { group: "flags", base: "meatball" },
  { group: "flags", base: "green-practice" },
  { group: "flags", base: "green-qualifying" },
  { group: "flags", base: "green-race" },
  { group: "flags", base: "white-practice" },
  { group: "flags", base: "white-qualifying" },
  { group: "flags", base: "white-race" },
  { group: "flags", base: "white-last-lap" },
  { group: "flags", base: "white-leader" },
  { group: "flags", base: "checkered-practice" },
  { group: "flags", base: "checkered-qualifying" },
  { group: "flags", base: "checkered-race" },
  { group: "flags", base: "disqualify" },
  { group: "flags", base: "furled" },
  { group: "flags", base: "furled-cleared" },
  { group: "flags", base: "dq-scoring-invalid" },
  { group: "flags", base: "crossed" },
  { group: "flags", base: "green-held" },
  { group: "flags", base: "yellow-waving" },
  { group: "flags", base: "caution-waving" },
];

// The one read behind the whole `session.*` vocabulary — the session bucket
// the translator's classifier names (#1587; the same one `raceOnly` in
// `createFlagGates` reads through `isRaceSession`), so the case var, the three conditions and
// every `where:` gate in this family agree on what a session is. Before
// #1064 the green/white/checkered branching tested `=== "Practice"` exactly,
// which called "Lone Practice" and "Offline Testing" a race while the gates
// beside it did not; now that `session.type` is public vocabulary the rule
// is the shared one. `null` — no session known yet — is reported
// honestly and left to the script's `default` branch.
function sessionCategory(deps: FlagAlertsDeps): SessionCategory | null {
  return sessionCategoryOf(deps.getSessionClass());
}

/**
 * Define the vocabulary the flag family publishes (issue #1064) — what a
 * build's `registerVocabulary` does, over that build's gates (#1378): the
 * `session.type` case var the green/white/checkered scripts branch on, the
 * two furled reads, and — published generously, the spec's own smallest
 * illustration — the three `session.is*` conditions so a pack can write a
 * binary `if` on the session instead of a three-way `case`. Names and
 * descriptions are the public API of the format; the descriptions feed the
 * generated reference (#1066).
 *
 * The two furled conditions are PURE reads of the same questions the furled
 * contracts' `speakGate`s ask (issue #1138), and are referenced by no bundled
 * entry: the engine asks them itself now, so a pack that writes the `if` is
 * belt and braces, and one that does not is held to the same pacing anyway.
 * Purity is what makes that safe — the marking and the consuming happen in
 * the gate, once, only for a call that goes on to play.
 */
function defineFlagVocabulary(engine: Pick<IScenarioEngine, "defineCond" | "defineCase">, g: FlagGates): void {
  engine.defineCase(
    "session.type",
    g.sessionCategory,
    {
      practice: "A practice session.",
      qualifying: "Any qualifying session (open or lone).",
      race: "A race session.",
    },
    "The type of the current session.",
  );

  engine.defineCond(
    "flag.furledStillShown",
    g.furledStillUp,
    "The furled black flag is still being shown (a pure read — the engine already asks this at speak time and marks the raise as announced when the call plays).",
  );
  engine.defineCond(
    "flag.furledWithdrawn",
    g.furledWithdrawnUnspoken,
    "An announced furled flag has been withdrawn and nothing worse took its place (a pure read — the engine already asks this at speak time and consumes the announcement when the call plays).",
  );

  engine.defineCond(
    "session.isPractice",
    () => g.sessionCategory() === "practice",
    "The current session is a practice session.",
  );
  engine.defineCond(
    "session.isQualifying",
    () => g.sessionCategory() === "qualifying",
    "The current session is a qualifying session (open or lone).",
  );
  engine.defineCond(
    "session.isRace",
    () => g.sessionCategory() === "race",
    "The current session is a race session (anything that is not practice or qualifying).",
  );
}
