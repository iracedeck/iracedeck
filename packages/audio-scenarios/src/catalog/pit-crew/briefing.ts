/**
 * The briefing on the cars around you (issue #1117, which took over #944): the
 * car one place ahead and the one behind in your class, one line each. The gap
 * and which way it is moving, and the first time a car is briefed its driver's
 * license, safety rating and iRating.
 *
 * **When.** A neighbor that has settled is offered every few seconds for as long
 * as it stays (`classNeighbor.offered`), so a line held back by an incident, a
 * slow corner or another line is made up for soon after. This family speaks
 * about a car it has not briefed on that side, or whose driver has changed, and
 * about the same one every N laps, N being the driver's setting. A side gets at
 * most one line in {@link BRIEFING_COOLDOWN_MS}. What was briefed is claimed by
 * the `speakGate`, when a line takes the radio, and given back when the driver
 * did not hear it.
 *
 * **What is left out.** What the driver has been told is asked of the shared
 * record (`said-about-car.ts`): ratings any line has given are not repeated,
 * nor a gap told within {@link GAP_JUST_SAID_MS}. The gap to a car that just
 * became the neighbor is said only above the driver's gap alert threshold,
 * since closer than that they can see it. A line left with nothing but "Car
 * ahead" is not spoken.
 *
 * **Who it is about.** The driver's choice (#2248): the first name where the
 * voice records it, "Chris is catching us", or the car number, "Car eighty-five
 * is catching us" (`briefing.who`). With neither it is the car ahead or behind.
 * Who comes first, where a name's recording sounds right (Niklas, 2026-12-29).
 *
 * **It is background talk.** Queueable, cuts nothing, and lighter than the other
 * background lines ({@link BRIEFING_WEIGHT}), since a line can take ten seconds
 * and a call that can't wait has to get past it. No `family`: that would let a gap call throw a briefing away, and
 * one briefing the other.
 *
 * The moment is asked in `where:` and again as the line is spoken, also after a
 * cut (`readmit`): the player racing cleanly, no caution, and the car still the
 * neighbor on that side and racing itself.
 */
import { AudioBus, AudioChannel } from "@iracedeck/audio-service";
import { resolveOtherDriverNameSlug } from "@iracedeck/callout-script";
import { BRIEFING_CALLOUTS, type CalloutIdOf } from "@iracedeck/callout-settings";
import type { ClassNeighborOffered, DriverRating, GapSide, SessionClass, SimEventOf } from "@iracedeck/event-bus";
import type { RacingClassNeighbor, RacingClassNeighbors } from "@iracedeck/race-model";

import type { ScenarioContext, ScenarioContract } from "../../dsl.js";
import { poolRef, WEIGHT } from "../../dsl.js";
import type { IScenarioEngine, VarDraw } from "../../interpreter.js";
import { carNumberRef } from "./car-number-clip.js";
import { driverNameRef } from "./driver-name-ref.js";
import {
  drawsOf,
  IRATING_DRAWS,
  iratingRef,
  LICENSE_DRAWS,
  licenseRef,
  SAFETY_RATING_DRAWS,
  safetyRatingRef,
} from "./driver-rating-readout.js";
import { type CarNumberResolver, type LiveGapsResolver, type SpeakableGap, speakableGap } from "./gaps.js";
import { cleanRacingAllows, type CleanRacingDeps } from "./overtake-gate.js";
import { isRaceSession } from "./race-start.js";
import { driverFactSaidAt, keepSaid, lastSaid, recordSaid, takeBackSaid } from "./said-about-car.js";

const BRIEFING_GROUP = "briefing";

/** How long a line may wait, or come back after a cut. The car still being the neighbor is what keeps it true. */
export const BRIEFING_MAX_QUEUE_WAIT_MS = 30_000;

/**
 * Just under the other background lines: the lap time and the position wait only
 * eight seconds, so a briefing in the queue must not play before them.
 */
export const BRIEFING_WEIGHT: number = WEIGHT.CHATTER - 1;

/** Quiet time on one side before another car is briefed there. */
export const BRIEFING_COOLDOWN_MS = 30_000;

/** A gap another line told this recently is not told again. */
export const GAP_JUST_SAID_MS = 30_000;

export const BRIEFING_DEFAULT_LAPS = 3;

/** The `raceEngineerBriefingLaps` setting as a whole number of laps from 1 to 20; anything unreadable is the default. */
export function resolveBriefingLaps(raw: unknown): number {
  const laps = typeof raw === "string" && raw.trim() !== "" ? Number(raw) : raw;

  if (typeof laps !== "number" || !Number.isFinite(laps)) return BRIEFING_DEFAULT_LAPS;

  return Math.min(20, Math.max(1, Math.round(laps)));
}

/**
 * Resolver the plugin wires to `getRacingClassNeighbors()`: `null` when the
 * player is not racing, `undefined` when nobody can say (the scenario harness),
 * where the event is taken at its word.
 */
export type RacingClassNeighborsResolver = () => RacingClassNeighbors | null | undefined;

/** How the engineer refers to another driver (issue #2248). */
export type CallDriversBy = "name" | "number";

/** The live reads of the family. */
export type BriefingDeps = CleanRacingDeps & {
  getRacingClassNeighbors: RacingClassNeighborsResolver;
  getLiveGaps: LiveGapsResolver;
  getSessionClass: () => SessionClass | null;
  /** How many laps pass between two briefings on the same car. */
  getBriefingLaps: () => number;
  /** Whether another driver is called by first name or by car number. */
  getCallDriversBy: () => CallDriversBy;
  getCarNumber: CarNumberResolver;
  /** The gap (s) under which a car that just became the neighbor needs no number. */
  getGapAlertThresholdSeconds: () => number;
};

/** The last briefing about a car on one side. */
type Briefing = { carIdx: number; lapsCompleted: number; at: number };

/** A briefing with the offer it came from and the car's one before, in force again if this one goes unheard. */
type Claim = Briefing & { offer: ClassNeighborOffered; previous: Claim | null };

/** By car, so that two cars trading a place don't start each other's laps over. */
const briefings: Record<GapSide, Map<number, Claim>> = { ahead: new Map(), behind: new Map() };

/** What a line on the radio tells, by its offer: it stays the same line when it is said again after a cut. */
type Told = { license: boolean; irating: boolean; gap: boolean };

let toldBy = new WeakMap<ClassNeighborOffered, Told>();

/** Forgets the last briefings: the cars are others from here on, or the race begins anew. */
export function forgetBriefings(): void {
  briefings.ahead.clear();
  briefings.behind.clear();
}

/** @internal Exported for test isolation only. */
export function _resetBriefings(): void {
  forgetBriefings();
  toldBy = new WeakMap();
}

/** The last briefing on a side, whichever car it was about. */
function lastBriefing(side: GapSide): Claim | null {
  let last: Claim | null = null;

  for (const claim of briefings[side].values()) if (last === null || claim.at >= last.at) last = claim;

  return last;
}

/** This file's module state, for the Telemetry Snapshot (issue #1387): the last briefing per side. A pure read. */
export function readBriefingDebugState(): Record<GapSide, Briefing | null> {
  const read = (last: Briefing | null): Briefing | null =>
    last && { carIdx: last.carIdx, lapsCompleted: last.lapsCompleted, at: last.at };

  return { ahead: read(lastBriefing("ahead")), behind: read(lastBriefing("behind")) };
}

/** The offer behind a fire; null for any other event, and for an imperative fire. */
function offerOf(ctx: Pick<ScenarioContext, "event">): ClassNeighborOffered | null {
  return ctx.event?.event === "classNeighbor.offered" ? (ctx.event as SimEventOf<"classNeighbor.offered">).data : null;
}

/** Whether it is time for a line about the offered car (module header). */
function isDue(offer: ClassNeighborOffered, now: number, everyLaps: number): boolean {
  const last = lastBriefing(offer.side);

  if (last !== null && now - last.at < BRIEFING_COOLDOWN_MS) return false;

  const own = briefings[offer.side].get(offer.carIdx);

  // A lap count that went back belongs to another race.
  if (!own || offer.lapsCompleted < own.lapsCompleted || isOtherDriver(offer.driver, own.offer.driver)) return true;

  return offer.lapsCompleted - own.lapsCompleted >= everyLaps;
}

/** Whether a team car has changed driver, by what is known of the two. */
function isOtherDriver(now: DriverRating | null, then: DriverRating | null): boolean {
  return (
    now !== null &&
    then !== null &&
    (now.licenseClass !== then.licenseClass ||
      now.safetyRatingHundredths !== then.safetyRatingHundredths ||
      now.irating !== then.irating)
  );
}

/** Whether the car is still the neighbor on its side and racing: it may have pitted while the line waited. */
function isStillNeighbor(offer: ClassNeighborOffered, { getRacingClassNeighbors }: BriefingDeps): boolean {
  const now = getRacingClassNeighbors();

  return now === undefined || now?.[offer.side]?.carIdx === offer.carIdx;
}

/** Which way the gap moves as the line is spoken: it may have turned while the line waited. */
function trendNow(
  offer: ClassNeighborOffered,
  { getRacingClassNeighbors }: BriefingDeps,
): RacingClassNeighbor["trend"] {
  const now = getRacingClassNeighbors();

  if (now === undefined) return offer.trend;

  const neighbor = now?.[offer.side] ?? null;

  return neighbor?.carIdx === offer.carIdx ? neighbor.trend : null;
}

/** The gap the line tells, or null when it can't be read or isn't worth telling. */
function gapToTell(offer: ClassNeighborOffered, now: number, deps: BriefingDeps): SpeakableGap | null {
  const { side, carIdx, reason, gapSeconds, trend } = offer;
  const live = deps.getLiveGaps() ?? {
    ahead: null,
    behind: null,
    [side]: { carIdx, gapSeconds, lapDelta: 0, trend },
  };
  const gap = speakableGap(live, side, carIdx);

  if (gap === null || toldBy.has(offer)) return toldBy.get(offer)?.gap ? gap : null;

  if (reason === "new" && toSeconds(gap) <= deps.getGapAlertThresholdSeconds()) return null;

  const said = lastSaid(carIdx, "gap");

  return said !== null && now - said.at < GAP_JUST_SAID_MS ? null : gap;
}

function toSeconds({ seconds, tenths }: SpeakableGap): number {
  return seconds + tenths / 10;
}

/** Whether the line gives this rating: the driver has not been told it by any line but this one. */
function isRatingToTell(offer: ClassNeighborOffered, fact: "license" | "irating"): boolean {
  const told = toldBy.get(offer);

  if (told) return told[fact];

  return offer.driver !== null && driverFactSaidAt(offer.carIdx, fact, offer.driver) === null;
}

/** Whether there is anything to say about the car, before its clips are known. */
function hasNews(offer: ClassNeighborOffered, now: number, deps: BriefingDeps): boolean {
  return isRatingToTell(offer, "license") || isRatingToTell(offer, "irating") || gapToTell(offer, now, deps) !== null;
}

/** Letters that are letters of their own rather than an accented one, so they have to be spelled out. */
const LETTER_FOLDS: Readonly<Record<string, string>> = { ø: "o", ł: "l", đ: "d", ß: "ss", æ: "ae" };

/** A first name as the name clips are filed: lower case, no accents. Null when it can't be one. */
export function firstNameSlug(firstName: string | null): string | null {
  const slug = (firstName ?? "")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[øłđßæ]/g, (letter) => LETTER_FOLDS[letter]);

  return /^[a-z]+$/.test(slug) ? slug : null;
}

const GAP_SECOND_VAR = "briefing.gapSecond";
const LICENSE_VAR = "briefing.license";
const SAFETY_RATING_VAR = "briefing.safetyRating";
const IRATING_VAR = "briefing.irating";

/** Registers what the briefing scripts may name. Runs before the contracts are defined. */
export function registerBriefingVocabulary(
  engine: Pick<IScenarioEngine, "defineVar" | "defineCond" | "recordedBases">,
  deps: BriefingDeps,
): void {
  const gapOf = (ctx: ScenarioContext): SpeakableGap | null => {
    const offer = offerOf(ctx);

    return offer && gapToTell(offer, ctx.now, deps);
  };
  /** The driver whose `fact` the line gives; null when it gives none. */
  const driverToTell = (ctx: ScenarioContext, fact: "license" | "irating") => {
    const offer = offerOf(ctx);

    return offer !== null && isRatingToTell(offer, fact) ? offer.driver : null;
  };

  /** The clips of the driver's first name; null when the voice records none. */
  const nameRef = (offer: ClassNeighborOffered): string | null => {
    const slug = firstNameSlug(offer.driverFirstName);
    const recorded = slug && resolveOtherDriverNameSlug(slug, engine.recordedBases("names"));

    return recorded ? driverNameRef(engine, "names", recorded) : null;
  };
  /** The clips of the car's number; null when it can't be read or the voice does not record it. */
  const numberRef = (offer: ClassNeighborOffered): string | null => {
    const carNumber = deps.getCarNumber(offer.carIdx);

    return carNumber !== null && engine.recordedBases("car-number").has(carNumber) ? carNumberRef(carNumber) : null;
  };
  /** One function behind both `briefing.who` and `briefing.hasWho`, so the branch and the clip can't disagree. */
  const whoRef = (ctx: ScenarioContext): string | null => {
    const offer = offerOf(ctx);

    if (offer === null) return null;

    return deps.getCallDriversBy() === "number" ? numberRef(offer) : nameRef(offer);
  };
  /** Whether the line tells a gap that moves this way. */
  const isGapMoving = (ctx: ScenarioContext, trend: RacingClassNeighbor["trend"]): boolean => {
    const offer = offerOf(ctx);

    return offer !== null && gapOf(ctx) !== null && trendNow(offer, deps) === trend;
  };

  engine.defineVar(
    "briefing.who",
    whoRef,
    'Who the line is about, as the user chose under Call other drivers by. Their first name, drawn from the names group (names/adam): the clips of the name itself, else of a name it sounds the same as, else of a close one. Or their car number, drawn from the car-number group (car-number/42), which already says "car". Many drivers have a name the voice does not record, and there is nothing to say for them, so ask briefing.hasWho first.',
  );

  engine.defineCond(
    "briefing.hasWho",
    (ctx) => whoRef(ctx) !== null,
    'The voice records the first name or the car number, whichever the user chose, so briefing.who resolves. Branch on it to say who the line is about: the name or the number ("Chris is catching us.", "Car forty-two is catching us.") or, in the other branch, the car ("Car behind is catching us.").',
  );

  engine.defineCond(
    "briefing.hasGap",
    (ctx) => gapOf(ctx) !== null,
    "The line tells a gap, so briefing.gapSecond, briefing.gapDecimal and briefing.gapTenths all resolve. Not so when the gap can't be read, is a minute or a lap and more, was just told by another line, or is to a car that has only now become your neighbor and is within the gap alert threshold.",
  );

  engine.defineCond(
    "briefing.isClosing",
    (ctx) => isGapMoving(ctx, "closing"),
    "The gap shrinks from lap to lap: you are catching the car ahead, or the car behind is catching you. Never while briefing.hasGap doesn't hold, nor before there are two laps to compare.",
  );

  engine.defineCond(
    "briefing.isOpening",
    (ctx) => isGapMoving(ctx, "opening"),
    "The gap grows from lap to lap: the car ahead is pulling away, or you are pulling away from the car behind. Never while briefing.hasGap doesn't hold, nor before there are two laps to compare.",
  );

  engine.defineVar(
    GAP_SECOND_VAR,
    (ctx) => {
      const gap = gapOf(ctx);

      return gap && poolRef("lap-time-second", String(gap.seconds));
    },
    'The whole seconds of the live gap, 0–59, drawn from the lap-time-second group (lap-time-second/2 is "two"). Nothing unless briefing.hasGap holds. The briefing counts as having told the gap when this is in the line.',
  );

  engine.defineVar(
    "briefing.gapDecimal",
    (ctx) => {
      const gap = gapOf(ctx);

      return gap && poolRef("lap-time-decimal", String(gap.tenths));
    },
    'The tenths of the live gap, 0–9, with the unit, drawn from the lap-time-decimal group (lap-time-decimal/4 is "point four seconds."). Nothing unless briefing.hasGap holds.',
  );

  engine.defineVar(
    "briefing.gapTenths",
    (ctx) => {
      const gap = gapOf(ctx);

      return gap && poolRef("lap-time-thousandths", `${gap.tenths}00`);
    },
    'The tenths of the live gap without the unit, for a line that goes on after the figure ("one point four behind."), drawn from the lap-time-thousandths group (lap-time-thousandths/400 is "point four"). Nothing unless briefing.hasGap holds.',
  );

  engine.defineVar(
    LICENSE_VAR,
    (ctx) => licenseRef(driverToTell(ctx, "license")),
    "The driver's license, drawn from the driver-rating group: driver-rating/license-r (\"Rookie license,\"), license-d, license-c, license-b or license-a. Nothing when any line has told you this driver's license before, or for a license that is none of those, so keep it in an optional clause.",
    { draws: LICENSE_DRAWS },
  );

  engine.defineVar(
    SAFETY_RATING_VAR,
    (ctx) => safetyRatingRef(driverToTell(ctx, "license")),
    'The driver\'s safety rating as one whole phrase, drawn from the safety-rating group and named in tenths: safety-rating/31 is "safety rating three point one." Nothing when any line has told you it before, or for an AI driver, so keep it in an optional clause.',
    { draws: SAFETY_RATING_DRAWS },
  );

  engine.defineVar(
    IRATING_VAR,
    (ctx) => iratingRef(driverToTell(ctx, "irating")),
    'The driver\'s iRating to the nearest hundred as one whole phrase, drawn from the irating group and named in hundreds: irating/15 is "iRating one point five K.", irating/over-100 is "iRating over ten K." Nothing when any line has told you it before, or when it is unknown, so keep it in an optional clause.',
    { draws: IRATING_DRAWS },
  );
}

/** Records what the line is about to tell (issue #2110), which its script decides. False when that is nothing. */
function recordTold(ctx: ScenarioContext, offer: ClassNeighborOffered, deps: BriefingDeps): boolean {
  const { carIdx, approachId, driver } = offer;
  const gap = ctx.vars[GAP_SECOND_VAR] ? gapToTell(offer, ctx.now, deps) : null;
  const told: Told = {
    // The record holds the two as one, so a voice that says only one of them has told what it tells.
    license: Boolean(ctx.vars[SAFETY_RATING_VAR] || ctx.vars[LICENSE_VAR]),
    irating: Boolean(ctx.vars[IRATING_VAR]),
    gap: gap !== null,
  };

  if (!told.license && !told.irating && !told.gap) return false;

  toldBy.set(offer, told);
  recordSaid(
    ctx.event,
    carIdx,
    {
      license:
        driver && told.license
          ? { licenseClass: driver.licenseClass, safetyRatingHundredths: driver.safetyRatingHundredths, approachId }
          : undefined,
      irating: told.irating ? (driver?.irating ?? undefined) : undefined,
      gap: gap ? toSeconds(gap) : undefined,
    },
    ctx.now,
  );

  return true;
}

function briefingContract(side: GapSide, deps: BriefingDeps): ScenarioContract {
  return {
    id: `pit-crew.briefing-${side}`,
    channel: AudioChannel.Voice,
    bus: AudioBus.Voice,
    base: "voice/{voice}",
    weight: BRIEFING_WEIGHT,
    interrupt: false,
    queueable: true,
    maxQueueWaitMs: BRIEFING_MAX_QUEUE_WAIT_MS,
    description: `In a race, another car has settled one place ${side === "ahead" ? "ahead of" : "behind"} you in your class, or it has been there for the number of laps set since the last briefing about it.`,
    when: {
      event: "classNeighbor.offered",
      where: (e) => {
        const offer = (e as SimEventOf<"classNeighbor.offered">).data;

        return (
          offer.side === side &&
          isDue(offer, Date.now(), deps.getBriefingLaps()) &&
          cleanRacingAllows(deps) &&
          isRaceSession(deps.getSessionClass()) &&
          hasNews(offer, Date.now(), deps)
        );
      },
    },
    speakGate: {
      description:
        "The car is still your neighbor on that side, there is something about it to tell, and no caution, finish or incident has come since; speaking it starts the count of laps to the next briefing about it.",
      admit: (ctx) => {
        const offer = offerOf(ctx);

        // An imperative fire has no car to check or to remember.
        if (offer === null) return true;

        if (!cleanRacingAllows(deps) || !isStillNeighbor(offer, deps)) return false;

        if (!isDue(offer, ctx.now, deps.getBriefingLaps()) || !recordTold(ctx, offer, deps)) return false;

        const previous = briefings[side].get(offer.carIdx);

        briefings[side].set(offer.carIdx, {
          carIdx: offer.carIdx,
          lapsCompleted: offer.lapsCompleted,
          at: ctx.now,
          offer,
          // One step back is enough: the one before was heard.
          previous: previous ? { ...previous, previous: null } : null,
        });

        return true;
      },
      readmit: (ctx, wasHeard) => {
        const offer = offerOf(ctx);

        if (offer === null) return true;

        if (wasHeard) keepSaid(ctx.event);

        // Said again from the start, so this is when it is heard.
        return cleanRacingAllows(deps) && isStillNeighbor(offer, deps) && recordTold(ctx, offer, deps);
      },
      release: (event) => {
        const offer = offerOf({ event });

        if (offer === null) return;

        // How much of it the driver heard is unknown, so none counts as told.
        takeBackSaid(event);
        toldBy.delete(offer);

        const claim = briefings[side].get(offer.carIdx);

        // The claim may be a newer line's by now.
        if (claim?.offer !== offer) return;

        if (claim.previous) briefings[side].set(offer.carIdx, claim.previous);
        else briefings[side].delete(offer.carIdx);
      },
    },
  };
}

/** The two contracts, one per opt-in, over the live reads. */
export function buildBriefingContracts(deps: BriefingDeps): readonly ScenarioContract[] {
  return [briefingContract("ahead", deps), briefingContract("behind", deps)];
}

/** The family's opt-in ids (`@iracedeck/callout-settings`). */
export type BriefingCalloutId = CalloutIdOf<typeof BRIEFING_CALLOUTS>;

export const BRIEFING_SCENARIO_IDS = ["pit-crew.briefing-ahead", "pit-crew.briefing-behind"] as const;

export const SCENARIO_ID_TO_BRIEFING_ID: Record<(typeof BRIEFING_SCENARIO_IDS)[number], BriefingCalloutId> = {
  "pit-crew.briefing-ahead": "ahead",
  "pit-crew.briefing-behind": "behind",
};

/** The pools the bundled scripts address by name; the rest are {@link BRIEFING_DRAWS} and the shared figures. */
export const BRIEFING_CLIP_SOURCES: readonly VarDraw[] = [
  ...drawsOf("driver-rating", ["car-ahead", "car-behind"]),
  ...drawsOf(BRIEFING_GROUP, [
    "is-ahead-catching",
    "is-pulling-away",
    "is-ahead",
    "is-catching",
    "is-behind-pulling-away",
    "is-behind",
    "gap-is",
    "the-gap-is",
    "catching-car-ahead",
    "car-ahead-pulling-away",
    "car-behind-catching",
    "pulling-away-from-car-behind",
    // The terse voice's own: the figure comes first there.
    "number-ahead",
    "number-behind",
    "ahead-closing",
    "ahead-opening",
    "behind-closing",
    "behind-opening",
  ]),
];

/** Every pool the family's own vars declare. */
export const BRIEFING_DRAWS: readonly VarDraw[] = [...LICENSE_DRAWS, ...SAFETY_RATING_DRAWS, ...IRATING_DRAWS];
