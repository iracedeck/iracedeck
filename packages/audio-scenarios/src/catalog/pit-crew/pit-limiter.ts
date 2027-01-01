/**
 * Pit limiter reminders and warnings — five contracts on the pit entry and the
 * limiter anomaly states emitted by `@iracedeck/sim-events-iracing` (issue
 * #1051; scripted since #1065):
 *
 *   - `pitLane.approaching`: heading into the pits with the limiter off (issue
 *     #2157; until then the opening of the pit-entry readback).
 *   - `pitLane.exited` (delayed): limiter still engaged a beat after leaving
 *     pit road. Suppressed while on pit road because that's the expected
 *     behavior.
 *   - `limiter.missing` (delayed): entered pit road without the limiter on,
 *     or got going after the box with it off (issue #1993).
 *   - `limiter.dropped`: limiter disengaged while still between pit cones.
 *   - `limiter.speeding`: above the pit speed limit.
 *
 * `limiter.missing` and `limiter.dropped` are ended by `pitLane.exited`
 * (`endsOn`, issues #1993 and #1407), because they ask for a limiter that is
 * only wanted on pit road: a fire still waiting is dropped, one still in its
 * open click stops silently, and one already speaking is cut and abandoned
 * through the voice's `cut` tail.
 *
 * The code below decides WHETHER and WHEN each warning fires and how it is
 * scheduled; WHAT is said lives in the active voice's `callouts.json` under
 * the same ids (`scenarios["pit-crew.limiter-on-track"]`, …), where the
 * bundled script addresses each line as `pool:pit-limiter/<base>` (the entry
 * reminder keeps its clip in the readback's group). Every line that can wait
 * carries its speak-time re-check as the contract's `speakGate` (issue
 * #1138); the two DELAYED warnings publish the same read as a condition too
 * (the family's `registerVocabulary`) — see the note on the two delayed
 * conditions below. All of it comes from one {@link buildPitLimiter} over the
 * family's sim reads (#1378).
 *
 * The lines that ask for the limiter are urgent (issue #2157): a second or two
 * lies between the pit entry and the pit-road line, so they go ahead of other
 * cars' pit calls, mid-sentence too ({@link URGENT_LIMITER_LINE}). Only
 * `limiter-on-track`, whose moment is long past, keeps the default weight.
 */
import { AudioBus, AudioChannel } from "@iracedeck/audio-service";
import { type CalloutIdOf, PIT_LIMITER_CALLOUTS } from "@iracedeck/callout-settings";
import type { PitReadbackSnapshot } from "@iracedeck/event-bus";
import { hasPitLimiter, isPitLimiterEngaged } from "@iracedeck/iracing-sdk";
import type { TelemetryData } from "@iracedeck/sim-events-iracing";

import { type HoldKind, HOLDS_FOR_A_COMING_CALL } from "../../bus-holds.js";
import type { ScenarioContract, SpeakGate } from "../../dsl.js";
import { WEIGHT } from "../../dsl.js";
import type { IScenarioEngine } from "../../interpreter.js";
import { PIT_ENTRY_ENDS_ON } from "./pit-entry-end.js";

/**
 * Delay before re-checking that the limiter is STILL engaged after leaving pit
 * road, and before re-checking that it is STILL not engaged after arriving
 * (issue #1051). Both are deliberately short: long enough for a driver who is
 * already reaching for the button to beat the callout, short enough that the
 * line still arrives while it is worth acting on.
 */
export const LIMITER_ON_TRACK_DELAY_MS = 1500;
export const LIMITER_MISSING_DELAY_MS = 2500;

/**
 * How an urgent pit-entry or pit-road speed line is scheduled (issue #2157),
 * in this family and in `no-limiter.ts`.
 *
 * One below the flags, and it cuts in: above another car's pit call and every
 * routine line, which it stops mid-sentence. Never the flags' own weight: most
 * flags aren't `queueable`, so one that came during an equal line would be
 * dropped, where a heavier one waits for the line to end.
 *
 * `passes` lets it through every hold: the pit-exit call's (issue #1999), and
 * the spotter's while a car is alongside, which is common at a pit entry. A
 * flag passes that one by its weight. The spotter's "Still there" leaves
 * these lines alone ({@link isUrgentLimiterLine}).
 */
export const URGENT_LIMITER_LINE = {
  weight: WEIGHT.SAFETY - 1,
  interrupt: true,
  // A second more without the limiter can be a speeding penalty (#1998).
  cutsAtOnce: true,
  passes: ["focus", ...HOLDS_FOR_A_COMING_CALL] satisfies readonly HoldKind[],
} as const satisfies Partial<ScenarioContract>;

const URGENT_LIMITER_IDS: ReadonlySet<string> = new Set([
  "pit-crew.limiter-entry",
  "pit-crew.limiter-missing",
  "pit-crew.limiter-dropped",
  "pit-crew.limiter-speeding",
  "pit-crew.no-limiter-entry",
  "pit-crew.no-limiter-speeding",
]);

/** Whether a contract is one of the {@link URGENT_LIMITER_LINE} lines; `null` is no contract. */
export function isUrgentLimiterLine(id: string | null): boolean {
  return id !== null && URGENT_LIMITER_IDS.has(id);
}

/**
 * A gate that asks the same again of a line that was cut and comes back
 * (issue #2157), so a limiter switched on meanwhile keeps it silent, and that
 * never repeats a line the driver heard to its end.
 */
export function stillTrueGate(description: string, isStillTrue: SpeakGate["admit"]): SpeakGate {
  return {
    description,
    admit: isStillTrue,
    readmit: (ctx, wasHeard) => !wasHeard && isStillTrue(ctx),
  };
}

/**
 * The family's sim reads (#1378), injected rather than imported from the
 * translator: live telemetry for the warnings on pit road, and the pit
 * readback's snapshot for the entry reminder.
 *
 * Read live, NOT from `e.telemetry`, and that distinction is the whole point of
 * the delay. `triggerDelay` re-runs `where:` after N ms, but the interpreter
 * calls it with the ORIGINAL event envelope, whose telemetry was captured when
 * the event was published. Testing `e.telemetry` would therefore re-examine a
 * snapshot from before the window we are waiting through — the delay would be
 * decorative, the callout would fire at a driver who has already fixed it, and
 * every test that only checks "does it fire" would still pass.
 *
 * Same reasoning and same source as `flag-alerts.ts`'s `furledBitUp` /
 * `penaltyBitUp` (#846). Do not "simplify" these back to `e.telemetry`.
 */
export type PitLimiterDeps = {
  getLatestTelemetry: () => TelemetryData | null;
  /** Whether the player's car is in its pit stall (#1742), the translator's reading; `null` when unknown, which is not in the stall. */
  getPlayerInPitStall: () => boolean | null;
  /** The queued-services snapshot, whose limiter fields the entry reminder reads (#2157); `null` before the first tick. */
  getReadbackSnapshot: () => PitReadbackSnapshot | null;
};

/**
 * One build of the pit-limiter family (#1378): the two delayed re-checks as
 * conditions, and the five contracts whose gates are those same reads.
 * Register the vocabulary before the contracts, as every family does.
 */
export type PitLimiterFamily = {
  registerVocabulary(engine: Pick<IScenarioEngine, "defineCond">): void;
  contracts: readonly ScenarioContract[];
};

/**
 * The two delayed re-checks, each written ONCE and used three times: as the
 * `where:` fire decision, as the contract's `speakGate` (issue #1138) when
 * the line comes to speak, and — through the vocabulary — as a condition a
 * pack may write its own `if` on. Sharing the definition is deliberate: the
 * flag-alerts precedent (#846) notes that two layers with their own copy of
 * "is this still true" can drift apart, and here a drift would mean
 * announcing a limiter state the driver already fixed. Both are pure reads,
 * which is what lets the same function be a published condition.
 *
 * "Engaged" is the `EngineWarnings.PitSpeedLimiter` bit ({@link isPitLimiterEngaged}),
 * the signal the translator reads when it emits `limiter.missing`, never the
 * `dcPitSpeedLimiterToggle` value (issue #1548). A gate must read what its
 * trigger's emitter reads, or the two disagree: reading the toggle, a car whose
 * control said on while the limiter was not limiting heard "turn it off" after a
 * pit exit it took with the limiter never engaged, and the `limiter.missing` the
 * translator had just emitted was gated out. The toggle's PRESENCE is still the
 * capability check ({@link hasPitLimiter}).
 */
function limiterStillEngagedOffPitRoad(deps: PitLimiterDeps): boolean {
  const telemetry = deps.getLatestTelemetry();

  // Suppress on cars without a pit limiter (issue #639).
  if (!hasPitLimiter(telemetry)) return false;

  return isPitLimiterEngaged(telemetry) && telemetry?.OnPitRoad !== true;
}

function limiterStillMissingOnPitRoad(deps: PitLimiterDeps): boolean {
  const telemetry = deps.getLatestTelemetry();

  // Cars without a pit limiter can't be "missing" one (issue #639).
  if (!hasPitLimiter(telemetry)) return false;

  // Never in the pit stall (issue #1548): the translator's limiter diff says
  // nothing there, and a line queued before the car stopped could drain while
  // it sits in its box, where the bit is no reason to tell a stationary car to
  // engage the limiter. The translator emits `limiter.missing` again
  // once the car has got going after the stall with the limiter off (#1993).
  return !isPitLimiterEngaged(telemetry) && telemetry?.OnPitRoad === true && deps.getPlayerInPitStall() !== true;
}

/**
 * Whether the entry reminder is due (issue #2157): the car has a limiter and
 * it is off. Read from the neutral readback snapshot rather than telemetry, so
 * another sim only has to fill the snapshot. Never in the pit stall: behind a
 * flag the line can wait until the car stands in its box.
 */
function limiterOffAtEntry(deps: PitLimiterDeps): boolean {
  const snapshot = deps.getReadbackSnapshot();

  return snapshot !== null && snapshot.hasPitLimiter && !snapshot.limiterEngaged && deps.getPlayerInPitStall() !== true;
}

/**
 * Define the vocabulary the pit-limiter family publishes (issue #1065) — what
 * a build's `registerVocabulary` does, over that build's reads (#1378):
 * the two delayed warnings' re-checks, as conditions. Queueing (below)
 * reintroduces the staleness the delay removed — a fire that waited behind a
 * busier line can speak after the driver fixed the problem — and since #1138
 * the engine asks the question itself through each contract's `speakGate`, so
 * the bundled entries are the clip alone and reference neither name. They
 * stay published for a pack that wants its own `if`: harmless where it says
 * the same thing, and the pack's own choice where it says less.
 * Descriptions feed the generated reference (#1066).
 */
function definePitLimiterVocabulary(
  engine: Pick<IScenarioEngine, "defineCond">,
  stillEngagedOffPitRoad: () => boolean,
  stillMissingOnPitRoad: () => boolean,
): void {
  engine.defineCond(
    "limiter.stillEngagedOffPitRoad",
    stillEngagedOffPitRoad,
    "The car has a pit limiter and it is still engaged out on the track, according to live telemetry when the line comes to speak — about a second and a half after leaving pit road. The engine already asks this at speak time (it is the warning's own gate), so wrapping the body in it changes nothing; it is here for a pack that wants the warning silent on its own terms. False on a car without a limiter or when telemetry is unavailable.",
  );
  engine.defineCond(
    "limiter.stillMissingOnPitRoad",
    stillMissingOnPitRoad,
    "The car has a pit limiter and it is still NOT engaged on pit road outside the pit stall, according to live telemetry when the line comes to speak — a couple of seconds after the pit-entry reminder. The engine already asks this at speak time (it is the warning's own gate), so wrapping the body in it changes nothing; it is here for a pack that wants the warning silent on its own terms. False on a car without a limiter or when telemetry is unavailable.",
  );
}

/** The group the three limiter-is-off lines replace each other in while they wait: one is enough. */
const LIMITER_OFF_GROUP = "limiter-off";

const limiterEntry = (offAtEntry: () => boolean): ScenarioContract => ({
  id: "pit-crew.limiter-entry",
  when: {
    // Published before the readback is asked for on the same tick, so the
    // reminder always goes first.
    event: "pitLane.approaching",
    where: offAtEntry,
  },
  description: "You head into the pit lane with the pit limiter off, in a car that has one.",
  channel: AudioChannel.Voice,
  bus: AudioBus.Voice,
  base: "pit-crew",
  family: "limiter",
  ...URGENT_LIMITER_LINE,
  queueable: true,
  // Once the later warning is due, only that one is worth saying.
  supersedeGroup: LIMITER_OFF_GROUP,
  speakGate: stillTrueGate(
    "The pit limiter is still off when the reminder comes to speak, in a car that has one and is not in its pit stall.",
    offAtEntry,
  ),
  // The driver stays out after all (issue #2034).
  endsOn: PIT_ENTRY_ENDS_ON,
});

const limiterOnTrack = (stillEngagedOffPitRoad: () => boolean): ScenarioContract => ({
  id: "pit-crew.limiter-on-track",
  when: {
    // Fires a beat AFTER leaving pit road, not on the limiter toggle (#1051).
    // The toggle is a pure bit-change edge, so a limiter left engaged through
    // the pit exit changes nothing and emits nothing — which made the case
    // everyone actually means ("I forgot to switch it off") permanently silent,
    // while the only reachable case was pressing the button out on track, which
    // a driver already knows they did.
    event: "pitLane.exited",
    where: stillEngagedOffPitRoad,
  },
  description:
    "About a second and a half after you leave pit road, the pit limiter is still switched on, in a car that has one.",
  channel: AudioChannel.Voice,
  bus: AudioBus.Voice,
  base: "pit-crew",
  family: "limiter",
  // It comes due in the exit lane, where the hold for the pit-exit call may
  // still be on for longer than it can wait (issue #1999).
  passes: HOLDS_FOR_A_COMING_CALL,
  triggerDelay: LIMITER_ON_TRACK_DELAY_MS,
  // `queueable` because at 1.5s after leaving pit road the Voice bus is often
  // still busy with an equal-or-higher-weight line (a flag call, a toggle
  // confirmation, the spotter), and a non-queueable fire arriving then is dropped.
  // Without this the callout would be dropped nearly every time in real
  // driving while passing every test that lets the bus idle first.
  queueable: true,
  // ...and the re-check below, because `queueable` reintroduces the staleness
  // the delay existed to remove: the gate is what removes it again, for every
  // voice (issue #1138).
  speakGate: {
    description:
      "The pit limiter is still engaged out on the track when the warning comes to speak, in a car that has one.",
    admit: stillEngagedOffPitRoad,
  },
});

const limiterMissing = (stillMissingOnPitRoad: () => boolean): ScenarioContract => ({
  id: "pit-crew.limiter-missing",
  when: {
    event: "limiter.missing",
    // Delayed so this is an ESCALATION rather than a duplicate (#1051):
    // `limiter-entry` has already said "Remember the pit limiter." on the way
    // in, and this only speaks if that went unheeded. Re-checked live, so
    // engaging the limiter in the meantime is silence rather than a scolding.
    where: stillMissingOnPitRoad,
  },
  description:
    "You drive onto pit road, or pull away from your stall, with the pit limiter off, and it is still off two and a half seconds later, in a car that has one.",
  channel: AudioChannel.Voice,
  bus: AudioBus.Voice,
  base: "pit-crew",
  family: "limiter",
  ...URGENT_LIMITER_LINE,
  supersedeGroup: LIMITER_OFF_GROUP,
  triggerDelay: LIMITER_MISSING_DELAY_MS,
  // Same pair as LIMITER_ON_TRACK: queue rather than be dropped behind the
  // pit-entry traffic this deliberately follows, and re-check at speak time
  // so a driver who engaged the limiter while this waited hears nothing
  // (issue #1138 — the gate is the contract's, so it holds for every voice).
  queueable: true,
  speakGate: stillTrueGate(
    "The pit limiter is still off on pit road outside the pit stall when the warning comes to speak, in a car that has one.",
    stillMissingOnPitRoad,
  ),
  // The gate is asked before the line starts, and out of a box near the end of
  // pit road that is within a second of the exit (issue #1993): without an end
  // the driver is told to switch the limiter on while accelerating away.
  endsOn: {
    event: "pitLane.exited",
    description: "You leave pit road while the reminder is waiting or still being spoken.",
  },
});

const limiterDropped = (stillMissingOnPitRoad: () => boolean): ScenarioContract => ({
  id: "pit-crew.limiter-dropped",
  when: {
    event: "limiter.dropped",
    // Cars without a pit limiter can't drop one (issue #639).
    where: (e) => hasPitLimiter(e.telemetry as TelemetryData | null),
  },
  description:
    "You switch the pit limiter off while still between the pit cones and moving at more than a crawl, in a car that has one.",
  channel: AudioChannel.Voice,
  bus: AudioBus.Voice,
  base: "pit-crew",
  family: "limiter",
  ...URGENT_LIMITER_LINE,
  supersedeGroup: LIMITER_OFF_GROUP,
  // Raised once per drop, so behind a flag it waits rather than being lost.
  queueable: true,
  speakGate: stillTrueGate(
    "The pit limiter is still off on pit road outside the pit stall when the warning comes to speak, in a car that has one.",
    stillMissingOnPitRoad,
  ),
  // The warning is only true on pit road, and on a busy bus it can wait up to
  // `maxQueueWaitMs` and then speak out on the track (issue #1407). The end
  // is this contract's, never the family's: `limiter-on-track` is TRIGGERED
  // by the same event and must still play after it.
  endsOn: {
    event: "pitLane.exited",
    description: "You leave pit road while the warning is waiting or still being spoken.",
  },
});

export const LIMITER_SPEEDING: ScenarioContract = {
  id: "pit-crew.limiter-speeding",
  when: {
    event: "limiter.speeding",
    // A pit-limiter speeding warning is meaningless without a limiter (issue #639).
    where: (e) => hasPitLimiter(e.telemetry as TelemetryData | null),
  },
  description:
    "You go over the pit speed limit on pit road in a car that has a pit limiter, no more than once every five seconds.",
  channel: AudioChannel.Voice,
  bus: AudioBus.Voice,
  base: "pit-crew",
  family: "limiter",
  // Not queueable: it is said again five seconds later while you speed.
  ...URGENT_LIMITER_LINE,
};

/**
 * Build the pit-limiter family over its sim reads (#1378). Each re-check is
 * written ONCE per build and shared by every `where:`, `speakGate` and
 * published condition that asks it, so they can never drift apart (the #846 /
 * #1138 rule above).
 */
export function buildPitLimiter(deps: PitLimiterDeps): PitLimiterFamily {
  const stillEngagedOffPitRoad = (): boolean => limiterStillEngagedOffPitRoad(deps);
  const stillMissingOnPitRoad = (): boolean => limiterStillMissingOnPitRoad(deps);
  const offAtEntry = (): boolean => limiterOffAtEntry(deps);

  return {
    registerVocabulary: (engine) => definePitLimiterVocabulary(engine, stillEngagedOffPitRoad, stillMissingOnPitRoad),
    contracts: [
      limiterOnTrack(stillEngagedOffPitRoad),
      limiterEntry(offAtEntry),
      limiterMissing(stillMissingOnPitRoad),
      limiterDropped(stillMissingOnPitRoad),
      LIMITER_SPEEDING,
    ],
  };
}

/** The family's scenario ids, derived from a build with no sim wired — a read cannot change an id. */
export const PIT_LIMITER_SCENARIO_IDS: readonly string[] = buildPitLimiter({
  getLatestTelemetry: () => null,
  getPlayerInPitStall: () => null,
  getReadbackSnapshot: () => null,
}).contracts.map((c) => c.id);

/** Stable identifier for each user-toggleable pit-limiter callout (issue #1051). */
export type PitLimiterCalloutId = CalloutIdOf<typeof PIT_LIMITER_CALLOUTS>;

/** Scenario id -> callout id, consumed by `wrapCalloutScenario` in `index.ts`. */
export const SCENARIO_ID_TO_PIT_LIMITER_ID: Record<string, PitLimiterCalloutId> = {
  "pit-crew.limiter-on-track": "on-track",
  "pit-crew.limiter-entry": "entry",
  "pit-crew.limiter-missing": "missing",
  "pit-crew.limiter-dropped": "dropped",
  "pit-crew.limiter-speeding": "speeding",
};

/**
 * The clip sources the pit-limiter scripts draw from. The entry reminder's
 * clip was recorded for the readback (issue #2157) and keeps its group and
 * name, because a rename would break the packs that use it. The clip group is
 * shared with the no-limiter family (the split between the two is by remedy,
 * not by clip location), so this list names only THIS family's bases. The
 * completeness tests read it: the bundled voice must ship at least one clip
 * for each, and the bundled script must reference exactly this set. A
 * `(group, base)` a script addresses is published — renaming a base is a
 * rename in every pack's script and every pack's clip folder. Every base is
 * two-digit-suffixed on disk per the manifest matcher (`<base>(?:-\d{2})?.mp3`);
 * the three-digit names these clips first shipped with matched nothing.
 */
export const PIT_LIMITER_CLIP_SOURCES: readonly { group: "pit-limiter" | "pit-readback"; base: string }[] = [
  { group: "pit-readback", base: "opener-entry-limiter" },
  { group: "pit-limiter", base: "on-track" },
  { group: "pit-limiter", base: "missing" },
  { group: "pit-limiter", base: "dropped" },
  { group: "pit-limiter", base: "speeding" },
];
