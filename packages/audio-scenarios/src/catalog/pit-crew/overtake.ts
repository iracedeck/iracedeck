/**
 * Race Engineer overtake callouts — issue #574 (split design, #574
 * follow-up); scripted since #1065.
 *
 * Each overtake produces TWO announcements, deliberately separated so the
 * position is spoken from LIVE telemetry at the moment it's said:
 *
 *   1. **Reaction** (this file) — fires immediately on the bus event:
 *      - gained, non-leader: "Nice pass."
 *      - gained, leader: "Nice pass! We're now leading the race. Let's keep it
 *        that way!" (self-contained — states the position, so it gets NO
 *        follow-up readout). In a multi-class race the leader line is keyed on
 *        CLASS position and reads "…leading our class…" (issue #599); leader is
 *        the EFFECTIVE leader (class P1 in multi-class, overall P1 otherwise),
 *        not the overall-only `isLeader` payload flag.
 *      - lost: "Come on, <name>. Don't give up positions like that." (the
 *        "Come on, <name>." part is a per-name full clip from the
 *        `position-overtake-come-on` group; #591)
 *
 *   2. **Position readout** (position-readout.ts) — a separate `WEIGHT.CHATTER`
 *      + `queueable: true` contract that defers behind the reaction and then says
 *      "We're currently P[n]" reading the position from live telemetry at
 *      speak-time. Shares a cooldown with every other position readout so we
 *      don't double-announce.
 *
 * The code decides WHETHER and WHEN a reaction fires; WHAT it says is the
 * active voice's `callouts.json` under the same ids
 * (`scenarios["pit-crew.overtake-gained"]`, `…-lost`), paired at `setScripts`
 * time. The gained reaction is ONE `case` on `overtake.gainedReaction`: the
 * six nested closure `if`s it replaces were a lookup over a closed set —
 * which podium place, in class or overall — and a case with a declared key
 * set is what lets a pack phrase each independently or collapse the class
 * variants onto the overall lines. The lost reaction is the optional
 * `overtake.lost.comeOn` clause (a complete sentence on its own) followed by
 * `pool:position-overtake/dont-give-up-positions`. The vocabulary is
 * registered by {@link registerOvertakeVocabulary}.
 *
 * Both reaction contracts share `family: "overtake"` (a fresh swap preempts an
 * in-flight family-mate) and are suppressed once the race is over
 * (`getRaceFinishedFired`) — no overtake commentary after the checkered.
 *
 * **Places gained on pitted cars (issue #943)** are not overtakes: the
 * translator withholds `overtake.completed` for a gain made only on cars in
 * their box or the pit lane, and publishes one `position.pittedCarsPassed` per
 * pass of the pits once the player is past the pit lane. Its contract,
 * `pit-crew.overtake-pitted-cars`, says "We gained a position by passing a
 * pitted car." (singular or plural by the `overtake.pittedCarsCount` case)
 * and then the live position. It is one-shot news, so it is queueable, waits
 * up to 20 s and STAMPS the shared position window rather than claiming it:
 * never refused on the window, and the readouts in the next twenty seconds
 * defer to it. It has no family — in `overtake` the next "Nice pass." would
 * replace it in flight — and keeps its default supersede group, since joining
 * the readouts' `position` group would let a newer ordinary readout replace
 * it while it waits.
 */
import { AudioBus, AudioChannel } from "@iracedeck/audio-service";
import type { DriverNameGroup } from "@iracedeck/callout-script";
import { type CalloutIdOf, OVERTAKE_CALLOUTS } from "@iracedeck/callout-settings";
import type { SimEventOf } from "@iracedeck/event-bus";

import { type ScenarioContext, type ScenarioContract, WEIGHT } from "../../dsl.js";
import type { IScenarioEngine } from "../../interpreter.js";
import type { UnderCautionResolver } from "./caution.js";
import { driverNameRef } from "./driver-name-ref.js";
import { overtakeContextAllows, type OvertakeGateResolver } from "./overtake-gate.js";
import {
  buildPositionReadoutSpeakGate,
  type LatestTelemetryResolver,
  type PlayerInPitLaneResolver,
  playerOnPitRoadOrOutOfCar,
  POSITION_READOUT_ENDS_ON,
  POSITION_READOUT_PIT_ROAD_CLAUSE,
  shouldReactToOvertake,
} from "./position-readout.js";

/**
 * Resolver for the active driver name. Plugins wire this to
 * `resolveActiveDriverName(driverNames, "driver")` — returns the user-picked
 * name when valid, the pre-recorded `"driver"` fallback otherwise, or `null`
 * only when no driver-name clips exist at all.
 */
export type OvertakeDriverNameResolver = () => string | null;

const COME_ON_GROUP: DriverNameGroup = "position-overtake-come-on";

/**
 * Pick the effective overall vs class position from an overtake payload.
 * Multi-class series → class fields; single-class (or unknown) → overall.
 * Returns `null` when the chosen current position is missing.
 */
function selectEffectiveOvertakePosition(data: {
  position: number;
  classPosition?: number;
  isMultiClass?: boolean;
}): number | null {
  const useClass = data.isMultiClass === true;
  const current = useClass ? data.classPosition : data.position;

  return typeof current === "number" && current > 0 ? current : null;
}

/**
 * Whether an `overtake.completed` payload should produce an audible reaction.
 * The effective position must be known; whether it is *speakable* derives
 * from the clips that exist for the active voice (issues #835/#836). The
 * translator has already enforced race-only / hold / gap / sim-glitch
 * suppression.
 */
export function overtakeGainIsAnnounceable(data: SimEventOf<"overtake.completed">["data"]): boolean {
  return selectEffectiveOvertakePosition(data) !== null;
}

/** Symmetric with {@link overtakeGainIsAnnounceable} for the loss side. */
export function overtakeLossIsAnnounceable(data: SimEventOf<"overtake.lost">["data"]): boolean {
  return selectEffectiveOvertakePosition(data) !== null;
}

/**
 * The keys of the `overtake.gainedReaction` case — the closed set of
 * reactions a gained overtake takes. Published with the case, so the type is
 * the declared key set and nothing else.
 */
export type OvertakeGainedReaction = "leader" | "leader-class" | "p2" | "p2-class" | "p3" | "p3-class" | "other";

/**
 * The declared key set of `overtake.gainedReaction`, each with the
 * description the generated reference (#1066) shows a pack author.
 *
 * @internal Exported for testing — the test enumerates the reachable
 * payloads and checks the resolver returns nothing outside this set.
 */
export const OVERTAKE_GAINED_REACTION_KEYS: Readonly<Record<OvertakeGainedReaction, string>> = {
  leader: "The pass took the overall lead of a single-class race.",
  "leader-class": "The pass took the class lead in a multi-class race.",
  p2: "The pass put the driver second overall in a single-class race.",
  "p2-class": "The pass put the driver second in class in a multi-class race.",
  p3: "The pass put the driver third overall in a single-class race — onto the podium.",
  "p3-class": "The pass put the driver third in class in a multi-class race.",
  other: "Any other position — the plain nice-pass line; the position itself follows in the separate readout.",
};

/**
 * The reaction key for a gained overtake, read from the fire's event payload
 * (the reaction fires immediately, so the payload is current): the effective
 * position — class P1/2/3 in multi-class, overall otherwise (#588/#599) —
 * picks the podium line, and `isMultiClass` picks the "…in class" variant.
 *
 * Answers only for an `overtake.completed` fire. A pack may name the case
 * from any entry, and the lost line's `overtake.lost` payload carries the
 * same position fields — an unguarded read would call a drop to P2 a podium
 * pass. For any other fire, an imperative one included, the resolver returns
 * `null`: the case then takes the script's `default` branch if the entry
 * declares one, else contributes nothing. The bundled gained entry declares
 * no `default`, because its contract's `where:` guarantees the payload.
 *
 * @internal Exported for testing.
 */
export function resolveOvertakeGainedReaction(ctx: ScenarioContext): OvertakeGainedReaction | null {
  if (ctx.event?.event !== "overtake.completed") return null;

  const data = ctx.data as SimEventOf<"overtake.completed">["data"] | null | undefined;

  if (data == null) return null;

  const effective = selectEffectiveOvertakePosition(data);
  const inClass = data.isMultiClass === true;

  if (effective === 1) return inClass ? "leader-class" : "leader";

  if (effective === 2) return inClass ? "p2-class" : "p2";

  if (effective === 3) return inClass ? "p3-class" : "p3";

  return "other";
}

/** The keys of the `overtake.pittedCarsCount` case (issue #943). */
export type OvertakePittedCarsCount = "one" | "several";

/**
 * The declared key set of `overtake.pittedCarsCount`, each with the
 * description the generated reference (#1066) shows a pack author.
 */
export const OVERTAKE_PITTED_CARS_COUNT_KEYS: Readonly<Record<OvertakePittedCarsCount, string>> = {
  one: "One net place was gained on cars in the pits.",
  several: "Two or more net places were gained on cars in the pits.",
};

/**
 * The `overtake.pittedCarsCount` key for a fire, read from its own
 * `position.pittedCarsPassed` payload (issue #943): `one` for a single net
 * place, `several` for more. A lookup over a closed set, so a case with
 * declared keys rather than a ladder of conditions. Answers only for that
 * event — a pack may name the case from any entry, and another event's
 * payload carries no `places` — and only for a payload with at least one
 * place; otherwise `null`, which takes the script's `default` branch if the
 * entry declares one and says nothing if not.
 *
 * @internal Exported for testing.
 */
export function resolveOvertakePittedCarsCount(ctx: ScenarioContext): OvertakePittedCarsCount | null {
  if (ctx.event?.event !== "position.pittedCarsPassed") return null;

  const data = ctx.data as SimEventOf<"position.pittedCarsPassed">["data"] | null | undefined;

  if (data == null || typeof data.places !== "number" || data.places < 1) return null;

  return data.places === 1 ? "one" : "several";
}

/**
 * Register the vocabulary the overtake scripts reference (issue #1065): the
 * gained-reaction case, the loss line's per-name opener and, since #943, the
 * pitted-cars count. Must run before the contracts are defined so the first
 * `setScripts` compile sees them.
 */
export function registerOvertakeVocabulary(
  engine: Pick<IScenarioEngine, "defineVar" | "defineCase" | "recordedBases">,
  getDriverName: OvertakeDriverNameResolver,
): void {
  engine.defineCase(
    "overtake.gainedReaction",
    resolveOvertakeGainedReaction,
    OVERTAKE_GAINED_REACTION_KEYS,
    "Which reaction a gained overtake earns: a podium place (first, second or third) taken overall or in class, or any other position. Exactly one key applies per pass.",
  );

  engine.defineVar(
    "overtake.lost.comeOn",
    () => {
      const name = getDriverName();

      return name ? driverNameRef(engine, COME_ON_GROUP, name) : null;
    },
    'The "Come on, <name>." opener of the lost-position line, a full clip per driver name from the position-overtake-come-on group (position-overtake-come-on/driver is the generic fallback). A complete sentence on its own, so the bundled script makes it optional: a voice without the chosen name\'s clip skips it and the line still plays.',
  );

  engine.defineCase(
    "overtake.pittedCarsCount",
    resolveOvertakePittedCarsCount,
    OVERTAKE_PITTED_CARS_COUNT_KEYS,
    "How many net places the driver gained on cars in their pit box or the pit lane during one pass of the pits, for choosing a singular or plural line. Answers only for the pitted-cars callout.",
  );
}

/**
 * Build the gained-overtake REACTION contract. The position follow-up is a
 * separate contract (see {@link buildOvertakeGainedPositionContract} in
 * position-readout.ts). Suppressed after the race ends.
 */
export function buildOvertakeGainedContract(
  getRaceFinishedFired: () => boolean = () => false,
  getGate: OvertakeGateResolver = () => null,
): ScenarioContract {
  return {
    id: "pit-crew.overtake-gained",
    description:
      "You gain a place in a race and hold it a few seconds in a clean moment — always for a podium place, about one in three otherwise, and in a single-class race never when the car ahead simply retired.",
    when: {
      event: "overtake.completed",
      where: (ev) => {
        if (ev.event !== "overtake.completed") return false;

        const data = ev.data as SimEventOf<"overtake.completed">["data"];

        if (getRaceFinishedFired()) return false;

        if (!overtakeGainIsAnnounceable(data)) return false;

        // Clean-racing-moment gate (cars alongside / off-track / slow / pit /
        // recent incident), both directions.
        if (!overtakeContextAllows(getGate())) return false;

        // Retirement-driven gain (a non-finished car ahead left the world): the
        // position readout still fires, but never the celebratory "Nice pass"
        // for a pass that didn't happen (issue #603).
        if (data.fromRetirement === true) return false;

        // Podium (P1/P2/P3) always reacts; every other gain ~1 in 3 (issue
        // #603). Effective position = class P1/2/3 in multi-class, overall
        // otherwise (#588/#599). The position readout fires regardless.
        const effective = selectEffectiveOvertakePosition(data);

        return effective !== null && shouldReactToOvertake(effective);
      },
    },
    channel: AudioChannel.Voice,
    bus: AudioBus.Voice,
    base: "voice/{voice}",
    family: "overtake",
  };
}

/** Build the lost-position REACTION contract. Self-contained — position follow-up is separate. */
export function buildOvertakeLostContract(
  getRaceFinishedFired: () => boolean = () => false,
  getGate: OvertakeGateResolver = () => null,
): ScenarioContract {
  return {
    id: "pit-crew.overtake-lost",
    description:
      "You lose a place in a race and the drop holds for a few seconds in a clean moment — always when it costs you a podium place, about one time in three otherwise.",
    when: {
      event: "overtake.lost",
      where: (ev) => {
        if (ev.event !== "overtake.lost") return false;

        if (getRaceFinishedFired()) return false;

        const data = ev.data as SimEventOf<"overtake.lost">["data"];

        if (!overtakeLossIsAnnounceable(data)) return false;

        if (!overtakeContextAllows(getGate())) return false;

        // Podium (P1/P2/P3) always reacts — losing or defending a podium spot is
        // always worth a word; every other loss ~1 in 3 (issue #603).
        const effective = selectEffectiveOvertakePosition(data);

        return effective !== null && shouldReactToOvertake(effective);
      },
    },
    channel: AudioChannel.Voice,
    bus: AudioBus.Voice,
    base: "voice/{voice}",
    family: "overtake",
  };
}

/**
 * How long a waiting pitted-cars line may wait for the bus (issue #943): the
 * news stays true while it waits, and its gate re-checks pit road and the
 * caution when it speaks — the caution calls' 20 s precedent.
 */
export const OVERTAKE_PITTED_CARS_MAX_QUEUE_WAIT_MS = 20_000;

/**
 * Build the pitted-cars line (issue #943, spec decision 6): "We gained a
 * position by passing a pitted car." or its plural, then "We're currently
 * P[n]." from the live order at speak time, once per pass of the pits.
 *
 * - **`where:`** admits a `position.pittedCarsPassed` with at least one place
 *   and a known effective position (class in a multi-class race, overall
 *   otherwise), in a race not yet finished for the player, with the player in
 *   the car and off pit road on the latest tick, and no full-course caution
 *   out. The clean-moment gate ({@link overtakeContextAllows}) is
 *   deliberately not asked: the gain is not a racing move, so a car alongside
 *   or a recent incident does not make the news less true.
 * - **`speakGate`** is the shared position gate with `window: () => "stamp"`:
 *   pit road and out of the car, then the race finish and the caution, asked
 *   again at speak time;
 *   never refused on the shared window, which it stamps with the number its
 *   fire stashed, so the readouts within twenty seconds defer to it.
 * - **Scheduling:** `WEIGHT.CHATTER`, `queueable` (a one-shot edge, #923),
 *   {@link OVERTAKE_PITTED_CARS_MAX_QUEUE_WAIT_MS}, `dropWhenCut` (a cut line
 *   is never replayed past a speak gate it is not asked again); no `family` and the
 *   default supersede group (module header); ended at pit entry by
 *   {@link POSITION_READOUT_ENDS_ON}, like every line that says the position.
 *
 * Each resolver defaults to a value that never refuses, for a caller that
 * wires no sim; `registerPitCrew` passes the real ones.
 */
export function buildOvertakePittedCarsContract(
  getRaceFinishedFired: () => boolean = () => false,
  getUnderFullCourseCaution: UnderCautionResolver = () => false,
  getLatestTelemetry: LatestTelemetryResolver = () => null,
  getPlayerInPitLane: PlayerInPitLaneResolver = () => null,
): ScenarioContract {
  return {
    id: "pit-crew.overtake-pitted-cars",
    description:
      "In a race under green, you gain places on cars stopped in their pit box or driving the pit lane; said once you are past the pit lane, never for a pass of a car racing on track.",
    when: {
      event: "position.pittedCarsPassed",
      where: (ev) => {
        if (ev.event !== "position.pittedCarsPassed") return false;

        const data = ev.data as SimEventOf<"position.pittedCarsPassed">["data"];

        if (typeof data.places !== "number" || data.places < 1) return false;

        if (selectEffectiveOvertakePosition(data) === null) return false;

        if (getRaceFinishedFired()) return false;

        if (playerOnPitRoadOrOutOfCar(getLatestTelemetry(), getPlayerInPitLane())) return false;

        return !getUnderFullCourseCaution();
      },
    },
    speakGate: buildPositionReadoutSpeakGate(getLatestTelemetry, getPlayerInPitLane, {
      description: `${POSITION_READOUT_PIT_ROAD_CLAUSE}, the race is not over and no full-course caution is out; it never waits on another position readout, and readouts in the next twenty seconds defer to it.`,
      refuses: () => getRaceFinishedFired() || getUnderFullCourseCaution(),
      window: () => "stamp",
    }),
    endsOn: POSITION_READOUT_ENDS_ON,
    channel: AudioChannel.Voice,
    bus: AudioBus.Voice,
    base: "voice/{voice}",
    weight: WEIGHT.CHATTER,
    queueable: true,
    // A cut line is dropped, never replayed (#1681): the speak gate is not
    // asked again of a fire it admitted, so a replay could say it under a
    // caution that came out meanwhile, and the driver has already heard the
    // news. The next position call says where they are.
    dropWhenCut: true,
    maxQueueWaitMs: OVERTAKE_PITTED_CARS_MAX_QUEUE_WAIT_MS,
  };
}

/**
 * Stable identifier for each user-toggleable overtake callout (issue #574).
 * One id per direction — the opt-in covers both the reaction and the position
 * readout for that direction.
 */
export type OvertakeCalloutId = CalloutIdOf<typeof OVERTAKE_CALLOUTS>;

// Both the reaction AND the position-readout contract id for each direction map
// to the same opt-in, so one toggle silences both; the pitted-cars line (#943)
// has its own. `as const` powers the compile-time completeness check on
// `SCENARIO_ID_TO_OVERTAKE_ID`.
export const OVERTAKE_SCENARIO_IDS = [
  "pit-crew.overtake-gained",
  "pit-crew.overtake-lost",
  "pit-crew.overtake-gained-position",
  "pit-crew.overtake-lost-position",
  "pit-crew.overtake-pitted-cars",
] as const;

export const SCENARIO_ID_TO_OVERTAKE_ID: Record<(typeof OVERTAKE_SCENARIO_IDS)[number], OvertakeCalloutId> = {
  "pit-crew.overtake-gained": "gained",
  "pit-crew.overtake-lost": "lost",
  "pit-crew.overtake-gained-position": "gained",
  "pit-crew.overtake-lost-position": "lost",
  "pit-crew.overtake-pitted-cars": "pitted-cars",
};

/**
 * The clip sources the overtake scripts draw from — every
 * `pool:<group>/<base>` the bundled reaction and pitted-cars entries may
 * write, as a literal list: the `position-overtake` lines, and the readouts'
 * "We're currently" lead-in, which the pitted-cars line (#943) addresses
 * directly because its wording always says it. The completeness tests read it: the bundled voice must ship at least
 * one clip for each, and the bundled script must reference exactly this set.
 * The per-name "Come on" opener is not a source: it is the
 * `overtake.lost.comeOn` var, drawn from `position-overtake-come-on` by the
 * chosen driver name.
 */
export const OVERTAKE_CLIP_SOURCES: readonly { group: "position-overtake" | "position-intro-worse"; base: string }[] = [
  { group: "position-overtake", base: "nice-pass" },
  { group: "position-overtake", base: "nice-pass-leader" },
  { group: "position-overtake", base: "nice-pass-leader-class" },
  { group: "position-overtake", base: "nice-pass-p2" },
  { group: "position-overtake", base: "nice-pass-p2-class" },
  { group: "position-overtake", base: "nice-pass-p3" },
  { group: "position-overtake", base: "nice-pass-p3-class" },
  { group: "position-overtake", base: "dont-give-up-positions" },
  { group: "position-overtake", base: "passed-pitted-car" },
  { group: "position-overtake", base: "passed-pitted-cars" },
  { group: "position-intro-worse", base: "currently" },
];
