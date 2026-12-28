/**
 * A car closing on you (issues #1199, #2064, epic #1973): its driver's license
 * and safety rating, said once as the car comes within four seconds on the
 * road in a race, with a warning below 1.95 and the iRating at the end. The
 * translator offers the car (`diff/closing-car.ts`) and goes on offering it
 * while it is near; this family decides whether to say it.
 *
 * **Once per approach.** Which approach a car was introduced in is remembered
 * here, and only by the `speakGate`, when a line takes the radio. A line that
 * never got that far leaves the car for the next offer, and so does one that
 * was cut and never came back, because the car on the other side took its
 * place or a caution came out: the gate's `release` forgets the introduction.
 * Only a car that was no longer the nearest on
 * either side by then stays introduced. The remembered number is
 * never reused, so nothing is cleared. The ratings said go into the shared
 * record as well (`said-about-car.ts`), for the families that would repeat them.
 *
 * **The class of a car you are catching** (#2064): "Slower car ahead" or
 * "Faster car ahead" in place of "Car ahead". It is a part of the introduction,
 * and a line by itself ({@link lineDue}) only when no introduction will say it:
 * the driver has no rating, the introduction for that rating is switched off
 * or left out by the voice, or the car was introduced without it. That last happens after a cut, when the
 * line came back on a gap that had stopped shrinking. It is said once per
 * approach too, remembered apart from the introduction, and only while the gap
 * is shrinking, so a faster car that has just gone by is not called.
 *
 * **It waits for everybody.** The lines are queueable, cut nothing, and weigh
 * less than the spotter's focus floor, so none talks over a car alongside.
 * The warning weighs less than an ordinary line too, so a faster-class call,
 * which cannot wait it out, cuts it. A line that was cut is said again from
 * the start, unless the car is the nearest on neither side by then; the wait is long enough to outlast a car
 * alongside. No `family`: two lines are about two cars, and the second
 * must not cut the first.
 *
 * **Who is worth a rating** (Niklas, 2026-12-27). A car of the player's own
 * class, on either side. A car of another class only ahead, and only while the
 * player is catching it: about one behind, that it is coming is what matters,
 * which the faster-class calls say.
 *
 * **The side is read as it is spoken**, because the car may have passed while
 * the line waited; a car that is no longer the nearest on either side is not
 * introduced at all. The gate asks for that and for the racing moment
 * ({@link momentAllows}), and asks both again of a line that comes back after a
 * cut (`readmit`), which may be under a caution, after the finish or after a
 * spin.
 */
import { AudioBus, AudioChannel } from "@iracedeck/audio-service";
import { type CalloutIdOf, CLOSING_CAR_CALLOUTS } from "@iracedeck/callout-settings";
import type { ClosingCarEntered, DriverRating, GapSide, SessionClass, SimEventOf } from "@iracedeck/event-bus";
import { isLiveOnTrack } from "@iracedeck/iracing-sdk";
import { type GapTrendDirection } from "@iracedeck/race-model";
import type { TelemetryData } from "@iracedeck/sim-events-iracing";

import type { ScenarioContext, ScenarioContract } from "../../dsl.js";
import { poolRef, WEIGHT } from "../../dsl.js";
import type { IScenarioEngine, VarDraw } from "../../interpreter.js";
import type { UnderCautionResolver } from "./caution.js";
import {
  drawsOf,
  DRIVER_RATING_GROUP,
  IRATING_DRAWS,
  iratingRef,
  LICENSE_DRAWS,
  licenseRef,
  SAFETY_RATING_DRAWS,
  safetyRatingRef,
} from "./driver-rating-readout.js";
import { type OvertakeGateResolver, racingMomentAllows } from "./overtake-gate.js";
import { isRaceSession } from "./race-start.js";
import { type CarFacts, keepSaid, recordSaid, takeBackSaid } from "./said-about-car.js";

/** Below this many hundredths the driver is warned about. Niklas's value (2026-12-27). */
const WARNING_RATING = 195;

/** Just below an ordinary line; see the module header. */
const WARNING_WEIGHT = WEIGHT.NORMAL - 1;

/** How long a line may wait, or come back after a cut. The car being still there is what keeps it true. */
export const CLOSING_CAR_MAX_QUEUE_WAIT_MS = 30_000;

/** The nearest car on each side on the road, as far as this family asks. */
export type RoadNeighbors = Readonly<
  Record<GapSide, { readonly approachId: number; readonly trend: GapTrendDirection | null } | null>
>;

/**
 * The cars next to the player now; `null` = the player is not on the road.
 * `undefined` = nobody can say (the scenario harness, a test), and the event is
 * taken at its word.
 */
export type RoadNeighborsResolver = () => RoadNeighbors | null | undefined;

/** The live reads of the family. */
export type ClosingCarDeps = {
  getRoadNeighbors: RoadNeighborsResolver;
  getSessionClass: () => SessionClass | null;
  getRaceFinishedFired: () => boolean;
  getUnderFullCourseCaution: UnderCautionResolver;
  getOvertakeGate: OvertakeGateResolver;
  /** Whether the driver wants one of the family's lines, or the iRating at the end of one. */
  getCalloutEnabled: (id: ClosingCarCalloutId) => boolean;
  /** Whether the active voice has words for a contract. */
  isScripted: (scenarioId: string) => boolean;
};

/** The offer each car was last introduced for, by car index. */
const introducedFor = new Map<number, ClosingCarEntered>();

/** The offer whose line last said each car's class, by car index. */
const classSaidFor = new Map<number, ClosingCarEntered>();

/** @internal Exported for test isolation only. */
export function _resetClosingCarIntroductions(): void {
  introducedFor.clear();
  classSaidFor.clear();
}

/** This file's module state, for the Telemetry Snapshot (issue #1387). A pure read. */
export function readClosingCarDebugState(): Record<
  "introducedApproach" | "classSaidApproach",
  [carIdx: number, approachId: number][]
> {
  const approaches = (offers: ReadonlyMap<number, ClosingCarEntered>): [number, number][] =>
    [...offers].map(([carIdx, { approachId }]) => [carIdx, approachId]);

  return { introducedApproach: approaches(introducedFor), classSaidApproach: approaches(classSaidFor) };
}

/** The offer behind a fire; null for any other event, and for an imperative fire. */
function offerOf(ctx: Pick<ScenarioContext, "event">): ClosingCarEntered | null {
  return ctx.event?.event === "closingCar.entered" ? (ctx.event as SimEventOf<"closingCar.entered">).data : null;
}

/** Whether a driver is warned about, by the exact safety rating and not the figure spoken. */
export function isWarnedAbout({ safetyRatingHundredths }: DriverRating): boolean {
  return safetyRatingHundredths < WARNING_RATING;
}

/** The side the offered car is on among `neighbors`; null when it is the nearest on neither. */
function sideOf(offer: ClosingCarEntered, neighbors: RoadNeighbors | null | undefined): GapSide | null {
  if (neighbors === undefined) return offer.side;

  return (["ahead", "behind"] as const).find((side) => neighbors?.[side]?.approachId === offer.approachId) ?? null;
}

/** Where the offered car is, and whether the gap to it is shrinking. */
type LivePlace = { side: GapSide; isClosing: boolean };

/** The offered car's place now; null when it is the nearest on neither side. */
function placeOf(offer: ClosingCarEntered, neighbors: RoadNeighbors | null | undefined): LivePlace | null {
  const side = sideOf(offer, neighbors);

  if (side === null) return null;

  return { side, isClosing: neighbors ? neighbors[side]?.trend === "closing" : offer.isClosing };
}

/** The reads that say whether now is a moment to introduce anybody. */
type MomentDeps = Pick<ClosingCarDeps, "getRaceFinishedFired" | "getUnderFullCourseCaution" | "getOvertakeGate">;

/**
 * Whether the player is racing cleanly: at speed, no recent incident, no
 * full-course caution, and not past their own finish. Not the leader's finish,
 * since the last lap is raced too.
 */
function momentAllows(deps: MomentDeps): boolean {
  return (
    racingMomentAllows(deps.getOvertakeGate()) && !deps.getRaceFinishedFired() && !deps.getUnderFullCourseCaution()
  );
}

const SIDE_DRAWS = drawsOf(DRIVER_RATING_GROUP, ["car-ahead", "car-behind"]);

const LICENSE_VAR = "closingCar.license";
const SAFETY_RATING_VAR = "closingCar.safetyRating";
const IRATING_VAR = "closingCar.irating";
const CLASS_AHEAD_CASE = "closingCar.classAhead";

type ClassAhead = CarFacts["class"];

/** The class to say of the offered car at `place`; null when it is no part of any line. */
function classAheadOf(
  offer: ClosingCarEntered,
  { side, isClosing }: LivePlace,
  deps: Pick<ClosingCarDeps, "getCalloutEnabled">,
): ClassAhead | null {
  const { carIdx, approachId, classPace } = offer;

  if (side !== "ahead" || !isClosing || (classPace !== "slower" && classPace !== "faster")) return null;

  const said = classSaidFor.get(carIdx);

  // The line that said it may be back after a cut, and says it again.
  if (said !== undefined && said !== offer && said.approachId === approachId) return null;

  return deps.getCalloutEnabled("classAhead") ? classPace : null;
}

/**
 * Remembers what the line is about to say: the class for this family, and all
 * of it for the shared record (issue #2110). The script and the settings decide
 * what that is, so it is read off `ctx.vars`.
 */
function recordLine(ctx: ScenarioContext, line: ClosingCarLine, offer: ClosingCarEntered): void {
  const { carIdx, driver, classPace } = offer;
  // The line about the class is that whatever words a voice has for it.
  const classAhead = (line === "class" ? classPace : ctx.vars[CLASS_AHEAD_CASE]) as ClassAhead | null | undefined;

  if (classAhead) classSaidFor.set(carIdx, offer);

  const { licenseClass = null, safetyRatingHundredths = 0, irating = null } = driver ?? {};
  // A license nobody knows is no part of the line; one the voice has no clip for was left out.
  const isLicenseSaid = Boolean(ctx.vars[SAFETY_RATING_VAR] && (licenseClass === null || ctx.vars[LICENSE_VAR]));

  recordSaid(
    ctx.event,
    carIdx,
    {
      license: isLicenseSaid ? { licenseClass, safetyRatingHundredths } : undefined,
      irating: ctx.vars[IRATING_VAR] ? (irating ?? undefined) : undefined,
      class: classAhead ?? undefined,
    },
    ctx.now,
  );
}

/** Forgets that the line about this offer said the class. */
function takeBackClass(offer: ClosingCarEntered): void {
  if (classSaidFor.get(offer.carIdx) === offer) classSaidFor.delete(offer.carIdx);
}

/** Registers what the closing-car script may name. Runs before the contracts are defined. */
export function registerClosingCarVocabulary(
  engine: Pick<IScenarioEngine, "defineVar" | "defineCase">,
  deps: Pick<ClosingCarDeps, "getRoadNeighbors" | "getCalloutEnabled">,
): void {
  const driverOf = (ctx: ScenarioContext): DriverRating | null => offerOf(ctx)?.driver ?? null;

  engine.defineVar(
    "closingCar.side",
    (ctx) => {
      const offer = offerOf(ctx);
      const side = offer && sideOf(offer, deps.getRoadNeighbors());

      return side && poolRef(DRIVER_RATING_GROUP, `car-${side}`);
    },
    'Which car the line is about, drawn from the driver-rating group: driver-rating/car-ahead ("Car ahead,") or driver-rating/car-behind. Read live at speak time, so a car that has passed you meanwhile is on the right side. Nothing once the car is no longer the nearest on either side, which skips the whole line.',
    { draws: SIDE_DRAWS },
  );

  engine.defineVar(
    LICENSE_VAR,
    (ctx) => licenseRef(driverOf(ctx)),
    'The driver\'s license, drawn from the driver-rating group: driver-rating/license-r ("Rookie license,"), license-d, license-c, license-b or license-a. Nothing for a license that is none of those, so keep it in an optional clause: the rating is still known.',
    { draws: LICENSE_DRAWS },
  );

  engine.defineVar(
    SAFETY_RATING_VAR,
    (ctx) => safetyRatingRef(driverOf(ctx)),
    'The driver\'s safety rating as one whole phrase, drawn from the safety-rating group and named in tenths: safety-rating/31 is "safety rating three point one.", safety-rating/6 is "safety rating zero point six." Cut, never rounded, so 2.49 is two point four.',
    { draws: SAFETY_RATING_DRAWS },
  );

  engine.defineVar(
    IRATING_VAR,
    (ctx) => (deps.getCalloutEnabled("irating") ? iratingRef(driverOf(ctx)) : null),
    'The driver\'s iRating to the nearest hundred as one whole phrase, drawn from the irating group and named in hundreds: irating/6 is "iRating six hundred.", irating/44 is "iRating four point four K.", irating/100 is "iRating ten K." and irating/over-100 anything above. Nothing when the driver list has none or you have switched the iRating off, so keep it in an optional clause.',
    { draws: IRATING_DRAWS },
  );

  engine.defineCase(
    CLASS_AHEAD_CASE,
    (ctx) => {
      const offer = offerOf(ctx);
      const place = offer && placeOf(offer, deps.getRoadNeighbors());
      const classAhead = offer && place && classAheadOf(offer, place, deps);

      // For `recordLine`: what this fire says, dropped with an optional clause that is.
      ctx.vars[CLASS_AHEAD_CASE] = classAhead;

      return classAhead ?? "none";
    },
    {
      slower: "You are catching a car of a slower class.",
      faster: "You are catching a car of a faster class.",
      none: "Anything else: a car behind you, one of your own class, one you are not catching, or one whose class was already said. Say which car it is with closingCar.side.",
    },
    "Whether the car ahead is of a slower or a faster class than yours, by the reference lap times of the two classes. Read live at speak time, and once until the car has been away. With Slower or faster class ahead switched off it is always none. A line that uses this counts the class as said, so give slower and faster words of their own.",
  );
}

/** Whether the car's driver is worth introducing on `side` (module header). */
function isWorthRating({ isOwnClass }: ClosingCarEntered, side: GapSide, isClosing: boolean): boolean {
  return isOwnClass || (side === "ahead" && isClosing);
}

type ClosingCarLine = "readout" | "warning" | "class";

const scenarioIdOf = (line: ClosingCarLine) => `pit-crew.closing-car-${line}` as const;

/**
 * The one line to say about the offered car at `place`, null for none. Every
 * contract asks this, so two of them never speak for one offer.
 */
function lineDue(
  offer: ClosingCarEntered,
  place: LivePlace,
  deps: Pick<ClosingCarDeps, "getCalloutEnabled" | "isScripted">,
): ClosingCarLine | null {
  const { carIdx, approachId, driver } = offer;
  const introduction = driver && (isWarnedAbout(driver) ? "warning" : "readout");
  const introducedBy = introducedFor.get(carIdx);

  // The bus asks the contracts one after another, and an introduction may take
  // the radio in between: the offer is still that line's.
  if (introducedBy === offer) return introduction;

  const isIntroduced = introducedBy?.approachId === approachId;

  // One the voice leaves out is as good as switched off, so the class is still said.
  const willIntroduce =
    introduction &&
    !isIntroduced &&
    deps.getCalloutEnabled(introduction) &&
    deps.isScripted(scenarioIdOf(introduction));

  if (willIntroduce) {
    return isWorthRating(offer, place.side, place.isClosing) ? introduction : null;
  }

  return classAheadOf(offer, place, deps) ? "class" : null;
}

const DESCRIPTIONS: Record<ClosingCarLine, string> = {
  readout:
    "In a race, the nearest car on the road is within four seconds, its driver rated 1.95 or more: your own class on either side, another class only ahead while you catch it; once until it has been away.",
  warning:
    "In a race, the nearest car on the road is within four seconds, its driver rated below 1.95: your own class on either side, another class only ahead while you catch it; once until it has been away.",
  class:
    "In a race, you are catching a car of another class, now within four seconds ahead, and neither closing-car line has said or will say its class; once until it has been away.",
};

function closingCarContract(line: ClosingCarLine, deps: ClosingCarDeps): ScenarioContract {
  return {
    id: scenarioIdOf(line),
    channel: AudioChannel.Voice,
    bus: AudioBus.Voice,
    base: "voice/{voice}",
    weight: line === "warning" ? WARNING_WEIGHT : WEIGHT.CHATTER,
    interrupt: false,
    queueable: true,
    maxQueueWaitMs: CLOSING_CAR_MAX_QUEUE_WAIT_MS,
    description: DESCRIPTIONS[line],
    when: {
      event: "closingCar.entered",
      where: (e) => {
        const offer = (e as SimEventOf<"closingCar.entered">).data;

        return (
          momentAllows(deps) &&
          lineDue(offer, offer, deps) === line &&
          isRaceSession(deps.getSessionClass()) &&
          isLiveOnTrack(e.telemetry as TelemetryData | null)
        );
      },
    },
    speakGate: {
      description:
        "The line is still the one to say about the car where it is now, in the same approach, with no caution, finish or incident since; speaking it marks what it says as said for this approach.",
      admit: (ctx) => {
        const offer = offerOf(ctx);

        // An imperative fire has no car to check or to remember.
        if (offer === null) return true;

        const place = placeOf(offer, deps.getRoadNeighbors());

        if (place === null || !momentAllows(deps) || lineDue(offer, place, deps) !== line) return false;

        if (line !== "class") introducedFor.set(offer.carIdx, offer);

        recordLine(ctx, line, offer);

        return true;
      },
      readmit: (ctx, wasHeard) => {
        const offer = offerOf(ctx);

        if (offer === null) return true;

        if (wasHeard) keepSaid(ctx.event);

        const neighbors = deps.getRoadNeighbors();
        const place = placeOf(offer, neighbors);

        if (place === null || !momentAllows(deps)) return false;

        // The driver heard an introduction begin, so a gap that only holds
        // meanwhile does not end it. The class is nothing but the catching.
        const isStillTrue =
          line === "class"
            ? classAheadOf(offer, place, deps) !== null
            : isWorthRating(offer, place.side, neighbors?.[place.side]?.trend !== "opening");

        if (!isStillTrue) return false;

        // It is said again from the start, so this is when its facts are heard,
        // and the class may be none of them any more.
        if (!wasHeard) takeBackClass(offer);

        recordLine(ctx, line, offer);

        return true;
      },
      release: (event) => {
        const offer = offerOf({ event });

        if (offer === null) return;

        // Which of the facts the driver heard is unknown, so none counts as told.
        takeBackSaid(event);

        const neighbors = deps.getRoadNeighbors();

        // The driver heard the line begin, and the car is no longer the nearest
        // on either side: that was its introduction. With nobody measured (`null`) it may still be there.
        if (neighbors && sideOf(offer, neighbors) === null) return;

        takeBackClass(offer);

        // The claim may be a newer approach's by now.
        if (introducedFor.get(offer.carIdx) === offer) introducedFor.delete(offer.carIdx);
      },
    },
  };
}

/** The three contracts, one per opt-in, over the live reads. */
export function buildClosingCarContracts(deps: ClosingCarDeps): readonly ScenarioContract[] {
  return (["readout", "warning", "class"] as const).map((line) => closingCarContract(line, deps));
}

/** The family's opt-in ids (`@iracedeck/callout-settings`); `irating` is a clause of the introductions, not a line. */
export type ClosingCarCalloutId = CalloutIdOf<typeof CLOSING_CAR_CALLOUTS>;

export const CLOSING_CAR_SCENARIO_IDS = [
  "pit-crew.closing-car-readout",
  "pit-crew.closing-car-warning",
  "pit-crew.closing-car-class",
] as const;

export const SCENARIO_ID_TO_CLOSING_CAR_ID: Record<(typeof CLOSING_CAR_SCENARIO_IDS)[number], ClosingCarCalloutId> = {
  "pit-crew.closing-car-readout": "readout",
  "pit-crew.closing-car-warning": "warning",
  "pit-crew.closing-car-class": "classAhead",
};

/** The pools the bundled script addresses by name; the rest are {@link CLOSING_CAR_DRAWS}. */
export const CLOSING_CAR_CLIP_SOURCES: readonly VarDraw[] = [
  ...drawsOf("closing-car", ["careful"]),
  ...drawsOf(DRIVER_RATING_GROUP, [
    "slower-car-ahead",
    "faster-car-ahead",
    "slower-car-ahead-alone",
    "faster-car-ahead-alone",
  ]),
];

/** Every pool the family's vars draw from. */
export const CLOSING_CAR_DRAWS: readonly VarDraw[] = [
  ...SIDE_DRAWS,
  ...LICENSE_DRAWS,
  ...SAFETY_RATING_DRAWS,
  ...IRATING_DRAWS,
];
