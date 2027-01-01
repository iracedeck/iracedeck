/**
 * Opponent pit-entry family (issue #622; scripted since #1065) — "The leader
 * is pitting.", "The car ahead/behind is pitting.", "The car in, P4, is
 * pitting.", and "other cars pitting as well" for the rest of a group. Fired off
 * `opponentPit.entered`, branched on `relation` (one event, five contracts —
 * the flag-family shape, keeping every variant firable from the scenario
 * harness).
 *
 * The code below decides WHETHER and WHEN each line fires and how it is
 * scheduled; WHAT is said lives in the active voice's `callouts.json` under
 * the same ids (`scenarios["pit-crew.opponent-pit-leader"]`, …), paired at
 * `setScripts` time. The bundled script addresses the lines directly as
 * `pool:opponent-pit/<base>`; the numbered line splices the
 * `opponentPit.number` var (registered by {@link registerOpponentPitVocabulary})
 * between `car-in` and `is-pitting`, so a pack keeps the number and rephrases
 * around it.
 *
 * **No `family` — queue, don't cut.** Same-family preemption replaces an
 * in-flight family-mate regardless of `interrupt: false`, and these five
 * contracts describe DIFFERENT cars: a pit train would truncate "The car
 * ahead is pitting." mid-sentence with the next car's line. Leaving `family`
 * undefined disables preemption entirely, so with `interrupt: false` +
 * `queueable: true` each line either plays to completion or waits in the bus's
 * queue for its turn — never chopped audio. Nearby lines stack
 * (`supersedeGroup: null`): a wave of two may be the cars two places ahead and
 * two behind, one line each (#1995). Repeat-protection comes from the
 * translator's per-car cooldown and from the model, which gathers the cars that
 * go in together into one wave and says at most two lines about it (#1995).
 *
 * **Cut, a line comes back once (#1995)**, after a quiet moment (`cutReplay`),
 * while the car is still in the pits and, for the leader and car-ahead lines,
 * still ahead. A late "P17 is pitting" was started three times by a run of
 * traffic calls before. The line for the rest of a group waits behind the
 * others (`queueBehind`), so "other cars as well" never comes before the car it
 * is said next to.
 *
 * **Weight 65** — the pit-window value: strategic info above chatter, below
 * flags.
 *
 * **Speak-time number.** The nearby line's position resolves through the
 * `opponentPit.number` var from the fire's own event, so each of two waiting
 * lines names its own car. The number prefers a live read through the injected resolver (the
 * plugins wire `getLiveCarPosition`), taken in the projection the event was
 * classified in (the payload's `isMultiClass`, so a transient session-info
 * dropout can't flip a multi-class read to overall space), and falls back to
 * the emit-time payload position. An event without one aborts the whole callout at
 * expansion (#835) — never a fragment, which is why the script step is a
 * required var and not an optional clause.
 *
 * Session gating (race-only / replay-only / pre-green / post-race) lives in
 * the translator diff (`diff/opponent-pit.ts`), NOT here, so the contracts
 * stay harness-firable.
 */
import { AudioBus, AudioChannel } from "@iracedeck/audio-service";
import { type CalloutIdOf, OPPONENT_PIT_CALLOUTS } from "@iracedeck/callout-settings";
import type { SimEventOf } from "@iracedeck/event-bus";

import type { ScenarioContext, ScenarioContract, SpeakGate } from "../../dsl.js";
import { CUT_REPLAY, poolRef } from "../../dsl.js";
import type { IScenarioEngine } from "../../interpreter.js";
import type { LiveCarPositionQuery, LiveCarPositionResolver, LivePositionResolver } from "./position-readout.js";

const OPPONENT_PIT_WEIGHT = 65;
const POSITION_NUMBER_GROUP = "position-number";

/**
 * The pitting car an event names, as the live position read is asked about it
 * (class-space position in multi-class), or `null` when it names none that can
 * be spoken. A fractional position would build a `position-number/4.5` lookup
 * with no clip behind it, so whole numbers only.
 */
function carOf(data: SimEventOf<"opponentPit.entered">["data"] | null): LiveCarPositionQuery | null {
  const { carIdx, position, isMultiClass } = data ?? {};

  if (carIdx === undefined || !Number.isInteger(carIdx) || carIdx < 0) return null;

  if (position === undefined || !Number.isInteger(position) || position <= 0) return null;

  return { carIdx, position, isMultiClass: isMultiClass === true };
}

/**
 * Register the vocabulary the opponent-pit script references (issue #1065):
 * the speak-time number var. Must run before the contracts are defined so the
 * first `setScripts` compile sees it.
 */
export function registerOpponentPitVocabulary(
  engine: Pick<IScenarioEngine, "defineVar">,
  getLiveCarPosition: LiveCarPositionResolver = () => null,
): void {
  engine.defineVar(
    "opponentPit.number",
    (ctx) => {
      const car = carOf(payloadOf(ctx));

      if (car === null) return null;

      const live = getLiveCarPosition(car);
      const n = live !== null && Number.isInteger(live) && live > 0 ? live : car.position;

      return poolRef(POSITION_NUMBER_GROUP, String(n));
    },
    'The pitting car\'s race position as a spoken number, drawn from the position-number group (position-number/4 is "P4"). Read live at speak time — class position in a multi-class race — and falling back to the position the event carried. Part of the sentence, so a number that cannot be resolved skips the whole line rather than leaving a gap.',
  );
}

type OpponentPitSubject = "leader" | "ahead" | "behind" | "nearby" | "others";

/**
 * Each contract's `description` (#1066): the sim moment, in the terms of the
 * translator's window (the leader plus same-lap, same-class cars within two
 * places; race only, between the green and the checkered), so a pack author
 * learns why a stop by a car three places up never speaks.
 */
const OPPONENT_PIT_DESCRIPTIONS: Record<OpponentPitSubject, string> = {
  leader:
    "The race leader, or your class leader in a multi-class race, heads into the pits under green in a race, unless it is right in front of you on the road.",
  ahead:
    "The car one place ahead of you in your class, on the same lap, heads into the pits under green in a race, unless it is right in front of you on the road.",
  behind:
    "The car one place behind you in your class, on the same lap, heads into the pits under green in a race, unless it is right in front of you on the road.",
  nearby:
    "A car two places ahead of or behind you in your class, on the same lap, heads into the pits under green in a race, unless it is right in front of you on the road.",
  others:
    "Two or more cars around you head into the pits in a race along with one that was just called, or within twelve seconds of it; further stops but the leader's stay uncalled until it is over.",
};

/** Whether another car is in its pit lane or stall; `null` when unknown (`PitCrewDeps.getCarInPitLane`). */
export type CarInPitLaneResolver = (carIdx: number) => boolean | null;

/** What a fire's event says about the car; `null` for an imperative `fire(id)`. */
const payloadOf = (ctx: ScenarioContext): SimEventOf<"opponentPit.entered">["data"] | null =>
  ctx.event === null ? null : (ctx.event as SimEventOf<"opponentPit.entered">).data;

/**
 * The gate of every line about one car. One that was cut is asked, before it
 * comes back (#1995), whether its car is still in the pits; the summary names no
 * car and has no gate. Something unreadable lets a line through.
 */
function stillInPitsGate(getCarInPitLane: CarInPitLaneResolver): SpeakGate {
  return {
    description: "a line that was cut is said again only while the car is still in the pits.",
    admit: () => true,
    readmit: (ctx) => {
      const carIdx = payloadOf(ctx)?.carIdx;

      return carIdx === undefined || getCarInPitLane(carIdx) !== false;
    },
  };
}

/**
 * The leader and car-ahead lines wait in the queue, and the player may pass
 * the car, slowing for the pits, meanwhile (#1728): what the driver saw is not
 * said, the first time or after a cut.
 */
function notPassedGate(
  getLiveCarPosition: LiveCarPositionResolver,
  getLivePosition: LivePositionResolver,
  stillInPits: SpeakGate,
): SpeakGate {
  const isNotPassed = (ctx: ScenarioContext): boolean => {
    const { carIdx, position, isMultiClass } = payloadOf(ctx) ?? {};
    const player = getLivePosition();

    if (carIdx === undefined || position === undefined || player === null) return true;

    const inClass = isMultiClass === true;
    const car = getLiveCarPosition({ carIdx, position, isMultiClass: inClass });
    const own = inClass ? player.classPosition : player.position;

    return car === null || own <= 0 || car < own;
  };

  return {
    description:
      "you have not passed the pitting car while the line waited; a line that was cut is said again only while the car is also still in the pits.",
    admit: isNotPassed,
    readmit: (ctx, wasHeard) => isNotPassed(ctx) && stillInPits.readmit?.(ctx, wasHeard) !== false,
  };
}

function opponentPitContract(
  subject: OpponentPitSubject,
  extra: Partial<Pick<ScenarioContract, "speakGate" | "supersedeGroup" | "queueBehind">>,
  where: (e: SimEventOf<"opponentPit.entered">) => boolean = () => true,
): ScenarioContract {
  return {
    id: `pit-crew.opponent-pit-${subject}`,
    channel: AudioChannel.Voice,
    bus: AudioBus.Voice,
    base: "voice/{voice}",
    weight: OPPONENT_PIT_WEIGHT,
    interrupt: false,
    queueable: true,
    cutReplay: CUT_REPLAY,
    ...extra,
    description: OPPONENT_PIT_DESCRIPTIONS[subject],
    when: {
      event: "opponentPit.entered",
      where: (e) => {
        const ev = e as SimEventOf<"opponentPit.entered">;

        return ev.data.relation === subject && where(ev);
      },
    },
  };
}

/** The family's five contracts; those about one car are gated at speak time: see {@link stillInPitsGate} and {@link notPassedGate}. */
export function createOpponentPitContracts(
  getLiveCarPosition: LiveCarPositionResolver = () => null,
  getLivePosition: LivePositionResolver = () => null,
  getCarInPitLane: CarInPitLaneResolver = () => null,
): readonly ScenarioContract[] {
  const stillInPits = stillInPitsGate(getCarInPitLane);
  const notPassed = notPassedGate(getLiveCarPosition, getLivePosition, stillInPits);

  const aboutOneCar = [
    opponentPitContract("leader", { speakGate: notPassed }),
    opponentPitContract("ahead", { speakGate: notPassed }),
    opponentPitContract("behind", { speakGate: stillInPits }),
    opponentPitContract(
      "nearby",
      { speakGate: stillInPits, supersedeGroup: null },
      (ev) => carOf(ev.data) !== null, // No usable car or position: nothing to speak.
    ),
  ];

  return [...aboutOneCar, opponentPitContract("others", { queueBehind: aboutOneCar.map((c) => c.id) })];
}

/** The contracts on no live position, for what reads only their shape. */
export const OPPONENT_PIT_CONTRACTS: readonly ScenarioContract[] = createOpponentPitContracts();

/**
 * Stable identifiers for the two opponent-pit opt-ins (issue #622). `leader`
 * gates the leader line; `nearby` gates the ±2-window lines (ahead / behind /
 * numbered) plus the line for the rest of a group.
 */
export type OpponentPitCalloutId = CalloutIdOf<typeof OPPONENT_PIT_CALLOUTS>;

export const SCENARIO_ID_TO_OPPONENT_PIT_ID: Record<string, OpponentPitCalloutId> = {
  "pit-crew.opponent-pit-leader": "leader",
  "pit-crew.opponent-pit-ahead": "nearby",
  "pit-crew.opponent-pit-behind": "nearby",
  "pit-crew.opponent-pit-nearby": "nearby",
  "pit-crew.opponent-pit-others": "nearby",
};

export const OPPONENT_PIT_SCENARIO_IDS: readonly string[] = OPPONENT_PIT_CONTRACTS.map((c) => c.id);

/**
 * The clip sources the opponent-pit script draws from — every
 * `pool:opponent-pit/<base>` the bundled script may write, as a literal list.
 * The completeness tests read it: the bundled voice must ship at least one
 * clip for each, and the bundled script must reference exactly this set. The
 * spoken number is not a source: it is the `opponentPit.number` var, drawn
 * from the `position-number` group at speak time.
 */
export const OPPONENT_PIT_CLIP_SOURCES: readonly { group: "opponent-pit"; base: string }[] = [
  { group: "opponent-pit", base: "leader" },
  { group: "opponent-pit", base: "ahead" },
  { group: "opponent-pit", base: "behind" },
  { group: "opponent-pit", base: "car-in" },
  { group: "opponent-pit", base: "is-pitting" },
  { group: "opponent-pit", base: "others" },
];
