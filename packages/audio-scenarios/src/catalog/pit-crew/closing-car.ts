/**
 * The driver of a car closing on you (issue #1199, epic #1973): their license
 * and safety rating, said once as the car comes within two seconds on the
 * road in a race, with a warning below 2.5 and the iRating at the end. The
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
 * never reused, so nothing is cleared.
 *
 * **It waits for everybody.** Both lines are queueable, cut nothing, and weigh
 * less than the spotter's focus floor, so neither talks over a car alongside.
 * The warning weighs less than an ordinary line too, so a faster-class call,
 * which cannot wait it out, cuts it. A line that was cut is said again from
 * the start, unless the car is the nearest on neither side by then; the wait is long enough to outlast a car
 * alongside. No `family`: two lines are about two cars, and the second
 * must not cut the first.
 *
 * **One car, one introduction.** A car announced as a faster class
 * (`faster-class.ts`) and still behind gets no readout; the warning is still
 * said, since it is news.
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
import type {
  ClosingCarEntered,
  DriverRating,
  GapSide,
  LicenseClass,
  SessionClass,
  SimEventOf,
} from "@iracedeck/event-bus";
import { isLiveOnTrack } from "@iracedeck/iracing-sdk";
import type { TelemetryData } from "@iracedeck/sim-events-iracing";

import type { ScenarioContext, ScenarioContract } from "../../dsl.js";
import { poolRef, WEIGHT } from "../../dsl.js";
import type { IScenarioEngine, VarDraw } from "../../interpreter.js";
import type { UnderCautionResolver } from "./caution.js";
import { wasFasterClassCalled } from "./faster-class.js";
import { type OvertakeGateResolver, racingMomentAllows } from "./overtake-gate.js";
import { isRaceSession } from "./race-start.js";

const RATING_GROUP = "driver-rating";
const SAFETY_RATING_GROUP = "safety-rating";
const IRATING_GROUP = "irating";

/** Below this many hundredths the driver is warned about; below {@link LOW_RATING}, more strongly. Niklas's values. */
const CAREFUL_RATING = 250;
const LOW_RATING = 200;

/** Just below an ordinary line; see the module header. */
const WARNING_WEIGHT = WEIGHT.NORMAL - 1;

/** How long a line may wait, or come back after a cut. The car being still there is what keeps it true. */
export const CLOSING_CAR_MAX_QUEUE_WAIT_MS = 30_000;

/** The highest safety rating there is a figure for, in tenths: iRacing's own ceiling is 4.99. */
const SAFETY_RATING_MAX_TENTHS = 49;

/** The highest iRating said as a figure, in hundreds; above it is "over ten K". */
const IRATING_MAX_HUNDREDS = 100;

/** How a driver's safety rating is judged. */
export type ClosingCarBand = "plain" | "careful" | "low";

/** The nearest car on each side on the road, as far as this family asks. */
export type RoadNeighbors = Readonly<Record<GapSide, { readonly approachId: number } | null>>;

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
  /** Whether the driver wants the iRating at the end of a line. */
  getIratingEnabled: () => boolean;
};

/** The approach each car was last introduced in, by car index. */
const introducedApproach = new Map<number, number>();

/** @internal Exported for test isolation only. */
export function _resetClosingCarIntroductions(): void {
  introducedApproach.clear();
}

/** This file's module state, for the Telemetry Snapshot (issue #1387). A pure read. */
export function readClosingCarDebugState(): { introducedApproach: [carIdx: number, approachId: number][] } {
  return { introducedApproach: [...introducedApproach] };
}

/** The offer behind a fire; null for any other event, and for an imperative fire. */
function offerOf(ctx: Pick<ScenarioContext, "event">): ClosingCarEntered | null {
  return ctx.event?.event === "closingCar.entered" ? (ctx.event as SimEventOf<"closingCar.entered">).data : null;
}

/** The band a safety rating falls in, by its exact value: 2.49 is a warning. */
export function closingCarBand({ safetyRatingHundredths }: DriverRating): ClosingCarBand {
  if (safetyRatingHundredths < LOW_RATING) return "low";

  return safetyRatingHundredths < CAREFUL_RATING ? "careful" : "plain";
}

/** The clip name of a safety rating: the rating in tenths, cut and not rounded; null above the scale. */
export function safetyRatingClip({ safetyRatingHundredths }: DriverRating): string | null {
  const tenths = Math.floor(safetyRatingHundredths / 10);

  return tenths <= SAFETY_RATING_MAX_TENTHS ? String(tenths) : null;
}

/**
 * The clip name of an iRating: the figure rounded to the nearest hundred, in
 * hundreds, or null when it rounds to nothing.
 */
export function iratingClip(irating: number): string | null {
  const hundreds = Math.floor((irating + 50) / 100);

  if (hundreds < 1) return null;

  return hundreds > IRATING_MAX_HUNDREDS ? `over-${IRATING_MAX_HUNDREDS}` : String(hundreds);
}

/** The side the offered car is on among `neighbors`; null when it is the nearest on neither. */
function sideOf(offer: ClosingCarEntered, neighbors: RoadNeighbors | null | undefined): GapSide | null {
  if (neighbors === undefined) return offer.side;

  return (["ahead", "behind"] as const).find((side) => neighbors?.[side]?.approachId === offer.approachId) ?? null;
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

const LICENSE_CLIPS: Record<LicenseClass, string> = {
  rookie: "license-r",
  d: "license-d",
  c: "license-c",
  b: "license-b",
  a: "license-a",
};

const drawsOf = (group: string, bases: readonly string[]): readonly VarDraw[] => bases.map((base) => ({ group, base }));

const SIDE_DRAWS = drawsOf(RATING_GROUP, ["car-ahead", "car-behind"]);
const LICENSE_DRAWS = drawsOf(RATING_GROUP, Object.values(LICENSE_CLIPS));
const SAFETY_RATING_DRAWS = drawsOf(
  SAFETY_RATING_GROUP,
  Array.from({ length: SAFETY_RATING_MAX_TENTHS + 1 }, (_, i) => String(i)),
);
const IRATING_DRAWS = drawsOf(IRATING_GROUP, [
  ...Array.from({ length: IRATING_MAX_HUNDREDS }, (_, i) => String(i + 1)),
  `over-${IRATING_MAX_HUNDREDS}`,
]);

/** Registers what the closing-car script may name. Runs before the contracts are defined. */
export function registerClosingCarVocabulary(
  engine: Pick<IScenarioEngine, "defineVar" | "defineCase">,
  deps: Pick<ClosingCarDeps, "getRoadNeighbors" | "getIratingEnabled">,
): void {
  const driverOf = (ctx: ScenarioContext): DriverRating | null => offerOf(ctx)?.driver ?? null;

  engine.defineVar(
    "closingCar.side",
    (ctx) => {
      const offer = offerOf(ctx);
      const side = offer && sideOf(offer, deps.getRoadNeighbors());

      return side && poolRef(RATING_GROUP, `car-${side}`);
    },
    'Which car the line is about, drawn from the driver-rating group: driver-rating/car-ahead ("Car ahead,") or driver-rating/car-behind. Read live at speak time, so a car that has passed you meanwhile is on the right side. Nothing once the car is no longer the nearest on either side, which skips the whole line.',
    { draws: SIDE_DRAWS },
  );

  engine.defineVar(
    "closingCar.license",
    (ctx) => {
      const licenseClass = driverOf(ctx)?.licenseClass;

      return licenseClass ? poolRef(RATING_GROUP, LICENSE_CLIPS[licenseClass]) : null;
    },
    'The driver\'s license, drawn from the driver-rating group: driver-rating/license-r ("Rookie license,"), license-d, license-c, license-b or license-a. Nothing for a license that is none of those, so keep it in an optional clause: the rating is still known.',
    { draws: LICENSE_DRAWS },
  );

  engine.defineVar(
    "closingCar.safetyRating",
    (ctx) => {
      const driver = driverOf(ctx);
      const clip = driver && safetyRatingClip(driver);

      return clip && poolRef(SAFETY_RATING_GROUP, clip);
    },
    'The driver\'s safety rating as one whole phrase, drawn from the safety-rating group and named in tenths: safety-rating/31 is "safety rating three point one.", safety-rating/6 is "safety rating zero point six." Cut, never rounded, so 2.49 is two point four and always sounds as low as closingCar.band judges it.',
    { draws: SAFETY_RATING_DRAWS },
  );

  engine.defineVar(
    "closingCar.irating",
    (ctx) => {
      const irating = deps.getIratingEnabled() ? driverOf(ctx)?.irating : null;
      const clip = irating ? iratingClip(irating) : null;

      return clip && poolRef(IRATING_GROUP, clip);
    },
    'The driver\'s iRating to the nearest hundred as one whole figure, drawn from the irating group and named in hundreds: irating/6 is "six hundred.", irating/44 is "four point four K.", irating/100 is "ten K." and irating/over-100 anything above. Nothing when the driver list has none or you have switched the iRating off, so keep it in an optional clause with the word that introduces it.',
    { draws: IRATING_DRAWS },
  );

  engine.defineCase(
    "closingCar.band",
    (ctx) => {
      const driver = driverOf(ctx);

      return driver && closingCarBand(driver);
    },
    {
      plain: "The safety rating is 2.50 or more.",
      careful: "The safety rating is from 2.00 to 2.49.",
      low: "The safety rating is below 2.00.",
    },
    "How the driver's safety rating is judged, by its exact value.",
  );
}

/** Whether the car was already announced as a faster class and has not passed yet. */
function isAnnouncedAsFasterClass(offer: ClosingCarEntered, side: GapSide | null): boolean {
  return side === "behind" && wasFasterClassCalled(offer.carIdx, offer.approachId);
}

type ClosingCarLine = "readout" | "warning";

function closingCarContract(line: ClosingCarLine, deps: ClosingCarDeps): ScenarioContract {
  const isReadout = line === "readout";

  /** Whether the line is this car's: not yet introduced, and in this line's band. */
  const isDue = (offer: ClosingCarEntered): boolean =>
    introducedApproach.get(offer.carIdx) !== offer.approachId &&
    offer.driver !== null &&
    (closingCarBand(offer.driver) === "plain") === isReadout;

  return {
    id: `pit-crew.closing-car-${line}`,
    channel: AudioChannel.Voice,
    bus: AudioBus.Voice,
    base: "voice/{voice}",
    weight: isReadout ? WEIGHT.CHATTER : WARNING_WEIGHT,
    interrupt: false,
    queueable: true,
    maxQueueWaitMs: CLOSING_CAR_MAX_QUEUE_WAIT_MS,
    description: isReadout
      ? "In a race, the nearest car ahead or behind on the road, unless announced as a faster class, comes within two seconds and its driver's safety rating is 2.50 or more; once until it has been away."
      : "In a race, the nearest car ahead or behind on the road comes within two seconds and its driver's safety rating is below 2.50; once until it has been away.",
    when: {
      event: "closingCar.entered",
      where: (e) => {
        const offer = (e as SimEventOf<"closingCar.entered">).data;

        return (
          isDue(offer) &&
          !(isReadout && isAnnouncedAsFasterClass(offer, offer.side)) &&
          momentAllows(deps) &&
          isRaceSession(deps.getSessionClass()) &&
          isLiveOnTrack(e.telemetry as TelemetryData | null)
        );
      },
    },
    speakGate: {
      description:
        "The car is still the nearest ahead of or behind you, in the same approach, with no caution, finish or incident since; speaking it marks the car as introduced for this approach.",
      admit: (ctx) => {
        const offer = offerOf(ctx);

        // An imperative fire has no car to check or to remember.
        if (offer === null) return true;

        const side = sideOf(offer, deps.getRoadNeighbors());

        if (side === null || !isDue(offer) || !momentAllows(deps)) return false;

        if (isReadout && isAnnouncedAsFasterClass(offer, side)) return false;

        introducedApproach.set(offer.carIdx, offer.approachId);

        return true;
      },
      readmit: (ctx) => {
        const offer = offerOf(ctx);

        if (offer === null) return true;

        const side = sideOf(offer, deps.getRoadNeighbors());

        return side !== null && momentAllows(deps) && !(isReadout && isAnnouncedAsFasterClass(offer, side));
      },
      release: (event) => {
        const offer = offerOf({ event });

        if (offer === null || introducedApproach.get(offer.carIdx) !== offer.approachId) return;

        const neighbors = deps.getRoadNeighbors();

        // The driver heard the line begin, and the car is no longer the nearest
        // on either side: that was its introduction. With nobody measured (`null`) it may still be there.
        if (neighbors && sideOf(offer, neighbors) === null) return;

        introducedApproach.delete(offer.carIdx);
      },
    },
  };
}

/** The two contracts, one per opt-in, over the live reads. */
export function buildClosingCarContracts(deps: ClosingCarDeps): readonly ScenarioContract[] {
  return [closingCarContract("readout", deps), closingCarContract("warning", deps)];
}

/** The family's opt-in ids (`@iracedeck/callout-settings`); `irating` is a clause of both lines, not a line. */
export type ClosingCarCalloutId = CalloutIdOf<typeof CLOSING_CAR_CALLOUTS>;

export const CLOSING_CAR_SCENARIO_IDS = ["pit-crew.closing-car-readout", "pit-crew.closing-car-warning"] as const;

export const SCENARIO_ID_TO_CLOSING_CAR_ID: Record<(typeof CLOSING_CAR_SCENARIO_IDS)[number], ClosingCarCalloutId> = {
  "pit-crew.closing-car-readout": "readout",
  "pit-crew.closing-car-warning": "warning",
};

/** The pools the bundled script addresses by name; the rest are {@link CLOSING_CAR_DRAWS}. */
export const CLOSING_CAR_CLIP_SOURCES: readonly VarDraw[] = [
  ...drawsOf(RATING_GROUP, ["irating"]),
  ...drawsOf("closing-car", ["careful", "low"]),
];

/** Every pool the family's vars draw from. */
export const CLOSING_CAR_DRAWS: readonly VarDraw[] = [
  ...SIDE_DRAWS,
  ...LICENSE_DRAWS,
  ...SAFETY_RATING_DRAWS,
  ...IRATING_DRAWS,
];
