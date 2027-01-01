/**
 * Gap callouts (issue #933; scripted since #1065): the Race Engineer's read
 * on the time gaps to the class-standings neighbors.
 *
 * Two contracts, both `family: "gap"`:
 *   - `pit-crew.gap-trend` — fires on `gap.trendChanged` (the translator's
 *     relevance model: a neighbor's closing projection entering the
 *     time-to-contact horizon, or a breakaway opening up):
 *     "We're gaining on the car ahead. Gap is one point five seconds."
 *   - `pit-crew.gap-threshold` — fires on `gap.thresholdCrossed` (the live
 *     gap first dropped under the user's alert threshold): "We've caught the
 *     car ahead."
 *
 * The code below decides WHETHER and WHEN each line fires and how it is
 * scheduled; WHAT is said lives in the active voice's `callouts.json` under
 * the same ids, paired at `setScripts` time. The bundled script opens with the
 * driver's first name where the user wants names and the voice records it
 * (`gap.hasDriverName`, issue #2230), and picks the words after it by
 * `gap.change`: "Chris," + "is pulling away.". Else it names the car
 * where the session can spell its number (issue #1172): a lead-in that stops
 * where the number begins (`gap.lineIntro` / `gap.thresholdIntro`), then
 * `gap.carNumber` — "We're gaining on" + "car forty-two". Where it cannot,
 * `gap.hasCarNumber` sends it to the numberless line (`gap.line` /
 * `gap.thresholdLine`). All four are selected by the firing event's side and
 * direction. After a trend line the `gap-readout` fragment follows, an
 * `optional` clause of `gap.readoutIntro`, `gap.second`, `gap.decimal`; the
 * threshold line says no gap, since it is always about the alert threshold
 * (issue #2240). The readout is a WHOLE clause ("Gap is one
 * point five seconds.") after a line that is complete on its own, which is
 * why it may be optional — and why all three vars resolve from ONE
 * speakable-gap check, so the clause plays whole or not at all.
 *
 * The car named is the EVENT'S car, never the live neighbour at speak time: the
 * line is about the car the gap was measured against. Only its driver's name
 * and its number are read at speak time, from the session info. A queued fire
 * whose car has left that side meanwhile is not said at all (issue #2230): the
 * lines say where the car is ("Chris is right in front of us."), and the
 * `speakGate` refuses one that is no longer true.
 *
 * Every var reads the FIRE'S OWN event (`ctx.data`, the `gap.trendChanged`
 * or `gap.thresholdCrossed` payload), never a module-scope stash written by
 * `where:`. Both contracts are queueable, so a stash could be repointed by a
 * later fire: a threshold call waiting in the bus's queue, a trend fire for
 * the other side arriving meanwhile — its `where:` runs and overwrites the
 * stash, or the fire is dropped (expired, superseded) after it did — and the
 * replay would have announced the other fire's side and car. A queued fire
 * keeps its event, so the payload cannot be moved from under it.
 *
 * Numbers are read LIVE at speak time (the #574 pattern) via the injected
 * live-gaps resolver, reusing the `lap-time-second` / `lap-time-decimal`
 * clip groups — a gap ≥ 60 s (or unavailable) skips the whole readout
 * clause, never half of it.
 *
 * A single SHARED cooldown gates both contracts (configurable 1–360 s,
 * default 30 s). `where:` reads it with the pure {@link canClaimGapCallout}
 * as its LAST gate and each contract's `speakGate` claims it with
 * {@link tryClaimGapCallout} (issue #1137) — after the script expanded and
 * before the ops take the bus, so a callout the active voice cannot expand
 * never burns the window for the next gap event. Both contracts are
 * `queueable`, and a deferred replay re-expands and meets the gate again
 * (it never re-runs `where:`), so the claim still happens exactly once per
 * callout that is actually said. Player-side clean-moment suppression reuses
 * the overtake gate (cars alongside / off-track / crawling / pit road /
 * recent incident); the translator already gated the neighbor's side at
 * emission.
 *
 * **Both contracts are silent while a full-course caution is out, and each
 * asks twice** (issue #1171). A gap behind the pace car is the pickup's, not
 * the racing's: the field closes up nose to tail by construction, so "We've
 * caught the car ahead." there is noise. The translator holds its gap model
 * at rest for the caution and emits neither event, so the two checks here
 * cover what the callout layer alone can see:
 *   - `where:` refuses a fire that ARRIVES under a caution, which keeps it
 *     out of the bus's queue. A fire waiting there is not re-judged by its
 *     `where:`, and the queue holds four: one that will never be said would
 *     still take a place, and can push a lighter waiting call out of it.
 *   - `speakGate` refuses a fire queued BEFORE the caution was thrown that
 *     comes to speak during it — a queued fire re-expands and meets its
 *     gate, never its `where:`. The gate asks the caution BEFORE it claims
 *     the cooldown, never after: a claim followed by a refusal would burn
 *     the shared window for a call nobody heard.
 * Either alone leaves one of those two open. The reader is the translator's
 * own caution phase (`UnderCautionResolver`), the question the lap-time and
 * position-change contracts already ask.
 *
 * A gap call that is cut while PLAYING comes back once, after a quiet moment
 * (`cutReplay`, issue #1995), and is asked both again first (`readmit`): the
 * caution, whether the car is still on its side, and whether the gap still is
 * what the line says.
 * The caution announcement itself does not interrupt, so a gap call playing
 * as the flag comes out simply finishes: it began under green.
 */
import { AudioBus, AudioChannel } from "@iracedeck/audio-service";
import { type CalloutIdOf, GAP_CALLOUTS } from "@iracedeck/callout-settings";
import type { GapSide, SimEventOf } from "@iracedeck/event-bus";
import type { LiveGaps } from "@iracedeck/sim-events-iracing";

import { CUT_REPLAY, poolRef, WEIGHT } from "../../dsl.js";
import type { ScenarioContext, ScenarioContract, SpeakGate } from "../../dsl.js";
import type { IScenarioEngine, VarDraw } from "../../interpreter.js";
import { carNumberRef } from "./car-number-clip.js";
import type { UnderCautionResolver } from "./caution.js";
import { defineDriverName, type OtherDriverDeps } from "./other-driver.js";
import { overtakeContextAllows, type OvertakeGateResolver } from "./overtake-gate.js";
import { recordSaid, takeBackSaid } from "./said-about-car.js";

const GAP_GROUP = "gap";
const LAP_TIME_GROUP_SECOND = "lap-time-second";
const LAP_TIME_GROUP_DECIMAL = "lap-time-decimal";

/** Resolver the plugin wires to `getLiveGaps()`; `null` = no live gap data. */
export type LiveGapsResolver = () => LiveGaps | null;

/**
 * One car's number exactly as the session spells it ("09" stays "09"), or
 * `null` when the session cannot name the car (issue #1172). The wiring
 * answers it from the translator's `getCarNumber`, which never names the pace
 * car.
 */
export type CarNumberResolver = (carIdx: number) => string | null;

/** Default shared cooldown between gap callouts (ms). */
export const GAP_CALLOUT_DEFAULT_COOLDOWN_MS = 30_000;

/**
 * Sanitize the `gapCalloutCooldownSeconds` global setting into milliseconds.
 * Clamps to 1–360 s; a missing / NaN value falls back to the 30 s default.
 *
 * Empty string and `null` are MISSING, not zero: `Number("")` and
 * `Number(null)` are both `0`, which is finite, so a bare numeric conversion
 * would clamp a cleared Property Inspector field to the 1 s minimum and
 * produce a callout every second. Same guard shape as
 * `sanitizeCornerCalloutLeadSeconds`.
 */
export function resolveGapCooldownMs(rawSeconds: unknown): number {
  const raw = typeof rawSeconds === "string" && rawSeconds !== "" ? Number(rawSeconds) : rawSeconds;

  if (typeof raw !== "number" || !Number.isFinite(raw)) return GAP_CALLOUT_DEFAULT_COOLDOWN_MS;

  return Math.min(360, Math.max(1, raw)) * 1000;
}

/** Shared-cooldown state across BOTH gap contracts. */
let lastGapCalloutAt: number | null = null;

/**
 * Read-only check of the shared gap-callout cooldown: whether a claim would
 * succeed now. The half both gap contracts' `where:` run, so a fire outside
 * the cadence is dropped cheaply at event arrival without touching the window.
 */
export function canClaimGapCallout(now: number, cooldownMs: number): boolean {
  return lastGapCalloutAt === null || now - lastGapCalloutAt >= cooldownMs;
}

/**
 * Claim the shared gap-callout cooldown: {@link canClaimGapCallout}, then the
 * write. Returns false (and claims nothing) while a previous claim is inside
 * `cooldownMs`. Claimed by both gap contracts as their `speakGate` (issue
 * #1137), after the script expanded, so a claim always results in an actual
 * announcement.
 */
export function tryClaimGapCallout(now: number, cooldownMs: number): boolean {
  if (!canClaimGapCallout(now, cooldownMs)) return false;

  lastGapCalloutAt = now;

  return true;
}

/** @internal Test-only reset for the shared cooldown. */
export function _resetGapCalloutCooldown(): void {
  lastGapCalloutAt = null;
}

/**
 * This file's module state, for the Telemetry Snapshot (issue #1387): when
 * the shared gap-callout cooldown was last claimed (`Date.now()`), `null`
 * before the first gap call. A pure read.
 */
export function readGapsDebugState(): { lastGapCalloutAt: number | null } {
  return { lastGapCalloutAt };
}

/** The identity of the gap event a fire is about: which neighbor, which way, which car. */
type GapFire = { side: GapSide; direction: "closing" | "opening"; carIdx: number };

/**
 * The gap event that fired the callout, read off the fire's own context —
 * `null` for a fire with no gap event behind it (an imperative `fire(id)`,
 * or a var named from some other family's entry), which resolves every gap
 * var to nothing. A threshold crossing is always a closing gap.
 */
function gapFireOf(ctx: ScenarioContext): GapFire | null {
  if (ctx.event?.event === "gap.trendChanged") {
    const data = ctx.data as SimEventOf<"gap.trendChanged">["data"];

    return { side: data.side, direction: data.direction, carIdx: data.carIdx };
  }

  if (ctx.event?.event === "gap.thresholdCrossed") {
    const data = ctx.data as SimEventOf<"gap.thresholdCrossed">["data"];

    return { side: data.side, direction: "closing", carIdx: data.carIdx };
  }

  return null;
}

/** A gap the readout can speak: whole seconds (0–59) and tenths (0–9). */
export type SpeakableGap = { seconds: number; tenths: number };

/**
 * The speakable-gap rule, one pure function for every family that reads a
 * live gap aloud (the gap family, and the fastest-lap call's gap clause,
 * #1571): the live gap on `side` split into whole seconds + tenths, or
 * `null` when it is unavailable, negative, or ≥ 60 s (the reused
 * lap-time-second clips cover 0–59), or a lap or more away.
 *
 * The live neighbor's `carIdx` must still match the announced one: a queued
 * fire can drain after the player has passed (or been passed by) the car the
 * line is about, and reading the NEW neighbor's gap would voice a number for
 * a different car than the line names. A mismatch drops the readout clause
 * and leaves the line itself intact.
 */
export function speakableGap(live: LiveGaps | null, side: GapSide, carIdx: number): SpeakableGap | null {
  const neighbor = side === "ahead" ? live?.ahead : live?.behind;

  if (!neighbor || neighbor.carIdx !== carIdx) return null;

  if (neighbor.gapSeconds === null || neighbor.lapDelta !== 0) return null;

  const totalTenths = Math.round(neighbor.gapSeconds * 10);

  if (totalTenths < 0 || totalTenths >= 600) return null;

  return { seconds: Math.floor(totalTenths / 10), tenths: totalTenths % 10 };
}

/**
 * The fire's speakable gap through {@link speakableGap}, or `null` for a fire
 * with no gap event behind it. All three readout vars resolve through this
 * one check so the clause always speaks whole or not at all.
 */
function resolveSpeakableGap(ctx: ScenarioContext, getLiveGaps: LiveGapsResolver): SpeakableGap | null {
  const fire = gapFireOf(ctx);

  if (!fire) return null;

  return speakableGap(getLiveGaps(), fire.side, fire.carIdx);
}

const GAP_SECOND_VAR = "gap.second";
const DRIVER_NAME_VAR = "gap.driverName";
const CAR_NUMBER_VAR = "gap.carNumber";

/**
 * Records what the line is about to tell of its car: that it is the car ahead,
 * when the line says who that is (issue #2239), and the gap (issue #2110). A threshold line tells it without its readout too (issue #2240): the
 * sentence itself says the gap is about the alert threshold. A trend line tells
 * it only with the readout.
 */
function recordTold(ctx: ScenarioContext, getLiveGaps: LiveGapsResolver): void {
  const fire = gapFireOf(ctx);

  if (fire === null) return;

  const isTold = ctx.event?.event === "gap.thresholdCrossed" || Boolean(ctx.vars[GAP_SECOND_VAR]);
  const gap = isTold ? speakableGap(getLiveGaps(), fire.side, fire.carIdx) : null;

  const isNamed = Boolean(ctx.vars[DRIVER_NAME_VAR] || ctx.vars[CAR_NUMBER_VAR]);

  recordSaid(
    ctx.event,
    fire.carIdx,
    {
      gap: gap ? gap.seconds + gap.tenths / 10 : undefined,
      isAhead: (fire.side === "ahead" && isNamed) || undefined,
    },
    ctx.now,
  );
}

/** The keys of the `gap.change` case, each with what it means for a pack author. */
export const GAP_CHANGE_KEYS: Readonly<Record<`${GapSide}-${"closing" | "opening"}`, string>> = {
  "ahead-closing": "You are catching the car ahead.",
  "ahead-opening": "The car ahead is pulling away.",
  "behind-closing": "The car behind is catching you.",
  "behind-opening": "You are pulling away from the car behind.",
};

/** The lead-ins `gap.lineIntro` selects by side and direction (issue #1172). */
const LINE_INTRO_BASES = [
  "ahead-closing-intro",
  "ahead-opening-intro",
  "behind-closing-intro",
  "behind-opening-intro",
] as const;

/** The lead-ins `gap.thresholdIntro` selects by side (issue #1172). */
const THRESHOLD_INTRO_BASES = ["threshold-ahead-intro", "threshold-behind-intro"] as const;

function gapDraws(bases: readonly string[]): readonly VarDraw[] {
  return bases.map((base) => ({ group: GAP_GROUP, base }));
}

/**
 * Register the vocabulary the gap scripts reference (issue #1065): the two
 * numberless lines, the two lead-ins with the car number and the condition
 * that chooses between them (issue #1172), and the three readout vars. Must
 * run before the contracts are defined so the first `setScripts` compile sees
 * them.
 */
export function registerGapVocabulary(
  engine: Pick<IScenarioEngine, "defineVar" | "defineCond" | "defineCase" | "recordedBases">,
  getLiveGaps: LiveGapsResolver,
  getCarNumber: CarNumberResolver,
  otherDriver: OtherDriverDeps,
): void {
  defineDriverName(engine, "gap", (ctx) => gapFireOf(ctx)?.carIdx ?? null, otherDriver);

  engine.defineCase(
    "gap.change",
    (ctx) => {
      const fire = gapFireOf(ctx);

      return fire ? `${fire.side}-${fire.direction}` : null;
    },
    GAP_CHANGE_KEYS,
    "Which car the gap line is about and which way the gap moves, for the words after gap.driverName. A threshold line is always one of the two closing ones.",
  );

  engine.defineCond(
    "gap.hasGap",
    (ctx) => resolveSpeakableGap(ctx, getLiveGaps) !== null,
    "The gap can be read as the line is spoken, so gap.readoutIntro, gap.second and gap.decimal all resolve. Ask it for a line that needs the gap in its middle.",
  );

  /**
   * The number of the car the fire is about. One function behind both
   * `gap.carNumber` and `gap.hasCarNumber`, so the branch and the number can
   * never disagree about a fire.
   */
  const gapCarNumberRef = (ctx: ScenarioContext): string | null => {
    const fire = gapFireOf(ctx);

    return fire ? carNumberRef(getCarNumber(fire.carIdx)) : null;
  };

  // Trend-flip line, selected by the firing event's side + direction.
  engine.defineVar(
    "gap.line",
    (ctx) => {
      const fire = gapFireOf(ctx);

      return fire ? poolRef(GAP_GROUP, `${fire.side}-${fire.direction}`) : null;
    },
    "The trend line for the gap that just changed, drawn from the gap group by side and direction: gap/ahead-closing, gap/ahead-opening, gap/behind-closing, gap/behind-opening. A complete sentence on its own that names no car number: the wording for a car gap.hasCarNumber cannot name.",
  );

  // The same line as a lead-in, for the car number to finish (issue #1172).
  engine.defineVar(
    "gap.lineIntro",
    (ctx) => {
      const fire = gapFireOf(ctx);

      return fire ? poolRef(GAP_GROUP, `${fire.side}-${fire.direction}-intro`) : null;
    },
    'The lead-in of the trend line that names the car, which stops where the car number begins ("We\'re gaining on"), drawn from the gap group by side and direction: gap/ahead-closing-intro, gap/ahead-opening-intro, gap/behind-closing-intro, gap/behind-opening-intro. Never a sentence on its own: speak gap.carNumber straight after it, and only where gap.hasCarNumber holds. Otherwise gap.line is the whole sentence.',
    { draws: gapDraws(LINE_INTRO_BASES) },
  );

  // Threshold line, selected by the firing event's side.
  engine.defineVar(
    "gap.thresholdLine",
    (ctx) => {
      const fire = gapFireOf(ctx);

      return fire ? poolRef(GAP_GROUP, `threshold-${fire.side}`) : null;
    },
    "The line for a gap that just dropped under the driver's alert threshold, drawn from the gap group by side: gap/threshold-ahead (we have caught the car ahead) or gap/threshold-behind (the car behind is right with us). A complete sentence on its own that names no car number: the wording for a car gap.hasCarNumber cannot name.",
  );

  engine.defineVar(
    "gap.thresholdIntro",
    (ctx) => {
      const fire = gapFireOf(ctx);

      return fire ? poolRef(GAP_GROUP, `threshold-${fire.side}-intro`) : null;
    },
    'The lead-in of the alert-threshold line that names the car, which stops where the car number begins ("We\'ve caught up to"), drawn from the gap group by side: gap/threshold-ahead-intro or gap/threshold-behind-intro. Never a sentence on its own: speak gap.carNumber straight after it, and only where gap.hasCarNumber holds. Otherwise gap.thresholdLine is the whole sentence.',
    { draws: gapDraws(THRESHOLD_INTRO_BASES) },
  );

  engine.defineVar(
    CAR_NUMBER_VAR,
    gapCarNumberRef,
    'The number of the car the gap line is about: the neighbour in the class standings the gap was measured against, as the firing event names it. Spoken from the car-number group exactly as the sim spells it, so "09" and "9" are different clips, and each clip already says "car". Nothing when the session cannot spell that car\'s number, so branch on gap.hasCarNumber and give the other branch the numberless line. A voice that names it needs the whole car-number group, every spelling from 0 to 999, because a number with no clip skips the callout.',
  );

  engine.defineCond(
    "gap.hasCarNumber",
    (ctx) => gapCarNumberRef(ctx) !== null,
    "The car the gap line is about can be named: gap.carNumber would resolve. False when the session cannot spell the car's number. Put the lead-in and the number in one branch and the numberless gap.line or gap.thresholdLine in the other, so a car without a readable number still gets its sentence. It asks the session, not the voice: a number the voice has no clip for skips the callout.",
  );

  // "Gap is" + number + "point N seconds." — all three gate on the same
  // speakable-gap check so a partial readout can never play.
  engine.defineVar(
    "gap.readoutIntro",
    (ctx) => {
      return resolveSpeakableGap(ctx, getLiveGaps) === null ? null : poolRef(GAP_GROUP, "readout-intro");
    },
    'The lead-in of the live gap readout ("Gap is"), from gap/readout-intro. Resolves only when the gap can be read at speak time — under a minute, on the same lap, and still to the car the line named — and gap.second and gap.decimal resolve on exactly the same test, so the three are spoken together or not at all.',
  );

  engine.defineVar(
    GAP_SECOND_VAR,
    (ctx) => {
      const gap = resolveSpeakableGap(ctx, getLiveGaps);

      return gap === null ? null : poolRef(LAP_TIME_GROUP_SECOND, String(gap.seconds));
    },
    'The whole seconds of the live gap, 0–59, drawn from the lap-time-second group (lap-time-second/1 is "one"). Read live at speak time; nothing when gap.readoutIntro has nothing.',
  );

  engine.defineVar(
    "gap.decimal",
    (ctx) => {
      const gap = resolveSpeakableGap(ctx, getLiveGaps);

      return gap === null ? null : poolRef(LAP_TIME_GROUP_DECIMAL, String(gap.tenths));
    },
    'The tenths of the live gap, 0–9, drawn from the lap-time-decimal group (lap-time-decimal/6 is "point six seconds"). Read live at speak time; nothing when gap.readoutIntro has nothing.',
  );
}

/** Shared `where:` gating for both gap contracts (minus the event narrowing). */
function gapWhereGates(
  getRaceFinishedFired: () => boolean,
  getGate: OvertakeGateResolver,
  getGapCooldownMs: () => number,
  getUnderFullCourseCaution: UnderCautionResolver,
): boolean {
  if (getRaceFinishedFired()) return false;

  // Full-course caution — a gap behind the pace car is not a racing gap
  // (issue #1171). Refused here so the fire never enters the bus's queue;
  // the `speakGate` covers the fire that was already waiting there.
  if (getUnderFullCourseCaution()) return false;

  if (!overtakeContextAllows(getGate())) return false;

  // LAST gate, and a pure cadence read — the claim is the contract's
  // `speakGate` (issue #1137), so a fire the script cannot expand never burns
  // the shared window.
  return canClaimGapCallout(Date.now(), getGapCooldownMs());
}

/**
 * Whether the car the call is about has left its side while the line waited
 * (issue #2230): another car is there now, or it is on the other side. Gaps
 * that can't be read say nothing about the order, so they refuse nothing.
 */
function hasLeftItsSide(ctx: ScenarioContext, getLiveGaps: LiveGapsResolver): boolean {
  const fire = gapFireOf(ctx);
  const live = getLiveGaps();

  if (!fire || !live) return false;

  const [here, there] = fire.side === "ahead" ? [live.ahead, live.behind] : [live.behind, live.ahead];

  return here ? here.carIdx !== fire.carIdx : there?.carIdx === fire.carIdx;
}

/** How far the gap may have moved against what a cut line says before it is no longer true, in seconds. */
const GAP_MOVED_MARGIN_S = 0.5;

/**
 * Whether the gap no longer is what the line says (issue #1995), asked of one
 * that was cut and comes back seconds later: wider than the alert threshold
 * again, or moved against the trend it tells. A gap that can't be read refuses
 * nothing.
 */
function hasGapTurned(ctx: ScenarioContext, getLiveGaps: LiveGapsResolver): boolean {
  const fire = gapFireOf(ctx);
  const gapS = fire && getLiveGaps()?.[fire.side]?.gapSeconds;

  if (gapS === null || gapS === undefined) return false;

  if (ctx.event?.event === "gap.thresholdCrossed") {
    const { thresholdSeconds } = ctx.data as SimEventOf<"gap.thresholdCrossed">["data"];

    return gapS > thresholdSeconds + GAP_MOVED_MARGIN_S;
  }

  const { direction, gapSeconds } = ctx.data as SimEventOf<"gap.trendChanged">["data"];

  return direction === "closing" ? gapS > gapSeconds + GAP_MOVED_MARGIN_S : gapS < gapSeconds - GAP_MOVED_MARGIN_S;
}

/**
 * The shared gap cooldown as a speak-time gate (issue #1137), built per
 * contract because the cooldown resolver is a builder dep. One sentence, one
 * claim: whichever gap callout reaches the speaker first starts the window.
 *
 * It asks the caution first (issue #1171), for the fire that was queued
 * under green and comes to speak behind the pace car. The order is the
 * point: the claim is the last thing that can refuse, so a fire the caution
 * turns away leaves the window free for the first call after the green. A car
 * that left its side while the line waited (issue #2230) is asked about before
 * the claim for the same reason: "Chris is right in front of us." is false once
 * Chris has been passed, and the next call needs the window.
 *
 * It also records what was said about the car, and takes that back from a line
 * the driver did not hear; the window stays claimed. A line said again after a
 * cut is asked whether its gap still is what it says, and reads the gap afresh,
 * so it is recorded afresh.
 */
function gapSpeakGate(
  getGapCooldownMs: () => number,
  getUnderFullCourseCaution: UnderCautionResolver,
  getLiveGaps: LiveGapsResolver,
): SpeakGate {
  return {
    description:
      "No full-course caution is out, the car is still on that side and no other gap callout has spoken inside the gap cooldown when this one comes to speak; speaking it starts that window.",
    admit: (ctx) => {
      if (getUnderFullCourseCaution() || hasLeftItsSide(ctx, getLiveGaps)) return false;

      if (!tryClaimGapCallout(ctx.now, getGapCooldownMs())) return false;

      recordTold(ctx, getLiveGaps);

      return true;
    },
    readmit: (ctx) => {
      if (getUnderFullCourseCaution() || hasLeftItsSide(ctx, getLiveGaps) || hasGapTurned(ctx, getLiveGaps)) {
        return false;
      }

      recordTold(ctx, getLiveGaps);

      return true;
    },
    release: takeBackSaid,
  };
}

/**
 * Build the trend-flip contract ("we're gaining / they're pulling away").
 * `getUnderFullCourseCaution` silences it while a full-course caution is out
 * (issue #1171), in the `where:` and again in the `speakGate` — see the
 * header. Default `() => false` for the tests that supply no closure.
 */
export function buildGapTrendContract(
  getRaceFinishedFired: () => boolean = () => false,
  getGate: OvertakeGateResolver = () => null,
  getGapCooldownMs: () => number = () => GAP_CALLOUT_DEFAULT_COOLDOWN_MS,
  getUnderFullCourseCaution: UnderCautionResolver = () => false,
  getLiveGaps: LiveGapsResolver = () => null,
): ScenarioContract {
  return {
    id: "pit-crew.gap-trend",
    description:
      "The gap to the car ahead or behind you in your class turns — closing fast enough to reach it within eight laps, or opening into a breakaway — in a race, in a clean moment with no caution out.",
    when: {
      event: "gap.trendChanged",
      // Nothing is stashed here: the vars read the fire's own payload (see
      // the header), so a fire this gate accepts carries what it will say.
      where: (ev) =>
        ev.event === "gap.trendChanged" &&
        gapWhereGates(getRaceFinishedFired, getGate, getGapCooldownMs, getUnderFullCourseCaution),
    },
    speakGate: gapSpeakGate(getGapCooldownMs, getUnderFullCourseCaution, getLiveGaps),
    channel: AudioChannel.Voice,
    bus: AudioBus.Voice,
    base: "voice/{voice}",
    weight: WEIGHT.CHATTER,
    queueable: true,
    cutReplay: CUT_REPLAY,
    family: "gap",
  };
}

/**
 * Build the threshold-crossing contract ("we've caught the car ahead").
 * `getUnderFullCourseCaution` silences it while a full-course caution is out
 * (issue #1171), exactly as it does the trend contract.
 */
export function buildGapThresholdContract(
  getRaceFinishedFired: () => boolean = () => false,
  getGate: OvertakeGateResolver = () => null,
  getGapCooldownMs: () => number = () => GAP_CALLOUT_DEFAULT_COOLDOWN_MS,
  getUnderFullCourseCaution: UnderCautionResolver = () => false,
  getLiveGaps: LiveGapsResolver = () => null,
): ScenarioContract {
  return {
    id: "pit-crew.gap-threshold",
    description:
      "The live gap to the car ahead or behind you in your class first drops under your alert threshold in a race, in a clean moment with no car alongside, no recent incident and no caution out.",
    when: {
      event: "gap.thresholdCrossed",
      where: (ev) =>
        ev.event === "gap.thresholdCrossed" &&
        gapWhereGates(getRaceFinishedFired, getGate, getGapCooldownMs, getUnderFullCourseCaution),
    },
    speakGate: gapSpeakGate(getGapCooldownMs, getUnderFullCourseCaution, getLiveGaps),
    channel: AudioChannel.Voice,
    bus: AudioBus.Voice,
    base: "voice/{voice}",
    weight: WEIGHT.NORMAL,
    queueable: true,
    cutReplay: CUT_REPLAY,
    family: "gap",
  };
}

/**
 * Stable identifier for each user-toggleable gap callout (issue #933). One
 * id per callout type; each covers both sides (ahead + behind).
 */
export type GapCalloutId = CalloutIdOf<typeof GAP_CALLOUTS>;

// `as const` for the compile-time completeness check on `SCENARIO_ID_TO_GAP_ID`.
export const GAP_SCENARIO_IDS = ["pit-crew.gap-trend", "pit-crew.gap-threshold"] as const;

export const SCENARIO_ID_TO_GAP_ID: Record<(typeof GAP_SCENARIO_IDS)[number], GapCalloutId> = {
  "pit-crew.gap-trend": "trend",
  "pit-crew.gap-threshold": "threshold",
};

/**
 * The clip sources the gap vars draw from within the `gap` group — every
 * `(group, base)` `gap.line`, `gap.thresholdLine`, their two lead-ins and
 * `gap.readoutIntro` can resolve to, as a literal list. The bundled script addresses no `gap/…`
 * pool directly (every clip reaches it through a var), so the completeness
 * test pins this list against the bundled voice's manifest rather than
 * against the script's pool references. The car number, the seconds and the
 * tenths are not sources: `gap.carNumber` draws from the `car-number` group
 * and `gap.second` / `gap.decimal` from the lap-time value groups at speak
 * time.
 */
export const GAP_CLIP_SOURCES: readonly { group: "gap"; base: string }[] = [
  { group: "gap", base: "ahead-closing" },
  { group: "gap", base: "ahead-opening" },
  { group: "gap", base: "behind-closing" },
  { group: "gap", base: "behind-opening" },
  { group: "gap", base: "threshold-ahead" },
  { group: "gap", base: "threshold-behind" },
  { group: "gap", base: "ahead-closing-intro" },
  { group: "gap", base: "ahead-opening-intro" },
  { group: "gap", base: "behind-closing-intro" },
  { group: "gap", base: "behind-opening-intro" },
  { group: "gap", base: "threshold-ahead-intro" },
  { group: "gap", base: "threshold-behind-intro" },
  { group: "gap", base: "readout-intro" },
];
