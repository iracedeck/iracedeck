/**
 * Faster class approaching (issue #1119): the engineer's calls about a car of a
 * faster class coming up behind on the road: when it will arrive and how many
 * cars are in between, what changes on the way, and that it is there. The
 * translator decides which car, when, and what is worth saying
 * (`diff/faster-class.ts`); the four contracts map its event to a line.
 *
 * **Weight.** `WEIGHT.NORMAL` with `interrupt`, so it cuts only the background
 * lines below it, such as a gap call or a readback, which wait and come back
 * unless their own contract drops them when cut. An ordinary callout often
 * does neither, so cutting one would lose it: the call waits for it instead,
 * as it does for a flag, a caution and the spotter. No `family`, for the same
 * reason: a second call waits for the first to be said.
 *
 * **Never stale.** The seconds are worked out when the line starts, for the
 * moment they are heard, and a line is dropped when that no longer rounds to
 * the least that can be named, ten seconds. A call waits
 * {@link FASTER_CLASS_MAX_QUEUE_WAIT_MS} at most, a newer one replaces it unless
 * it is a last call, and one an interrupt cuts is gone.
 *
 * **Nothing out of the blue.** "Two cars." means something only to a driver who
 * heard the first call, so an update and a held-up line are dropped unless the
 * first call was said to its end. `speakGate.release` takes a cut one back.
 *
 * **One introduction.** Speaking any call remembers the approach of every car
 * it announced, so the rating readout (`closing-car.ts`, #1199) does not
 * introduce them again.
 *
 * **The last call** is dropped when the blue-flag callout was spoken in the
 * last few seconds: it said the same. A blue flag that was shown and not
 * spoken, switched off or lost behind another line, drops nothing.
 */
import { AudioBus, AudioChannel } from "@iracedeck/audio-service";
import { type CalloutIdOf, FASTER_CLASS_CALLOUTS } from "@iracedeck/callout-settings";
import {
  type SimEventOf,
  TRAFFIC_FASTER_CLASS_FIRST_CALL_LEAD_SECONDS,
  TRAFFIC_FASTER_CLASS_MAX_ARRIVAL_SECONDS,
  TRAFFIC_FASTER_CLASS_MIN_ARRIVAL_SECONDS,
  type TrafficFasterClassCall,
  type TrafficFasterClassClosing,
} from "@iracedeck/event-bus";

import type { ScenarioContext, ScenarioContract, SpeakGate } from "../../dsl.js";
import { poolRef, WEIGHT } from "../../dsl.js";
import type { IScenarioEngine } from "../../interpreter.js";
import { wasBlueFlagSpokenWithin } from "./flag-alerts.js";

/** The clip group of every line. */
export const FASTER_CLASS_GROUP = "faster-class";

/** How long a call may wait for the radio: one ordinary line. */
export const FASTER_CLASS_MAX_QUEUE_WAIT_MS = 4000;

/** "Nobody in between" is dropped with less than this to go when it would start. */
export const FASTER_CLASS_MIN_ARRIVAL_MS = TRAFFIC_FASTER_CLASS_MIN_ARRIVAL_SECONDS * 1000;

/** The last call is dropped with less than this to go: the car would be alongside as it is said. */
export const FASTER_CLASS_LAST_MIN_ARRIVAL_MS = 1000;

/** How long after a spoken blue-flag call the last call would only repeat it. */
export const FASTER_CLASS_BLUE_FLAG_MS = 5000;

/** How long into its line the arrival is heard: "They've lost time." is shorter than a first call's opening. */
const ARRIVAL_HEARD_AFTER_S: Readonly<Partial<Record<TrafficFasterClassCall, number>>> = {
  first: TRAFFIC_FASTER_CLASS_FIRST_CALL_LEAD_SECONDS,
  heldUp: 2,
};

/** The step of the spoken arrivals, in seconds. */
const ARRIVAL_STEP_S = 5;

/** What a bundled or a pack's script may name. */
export const FASTER_CLASS_ARRIVAL_VAR = "fasterClass.arrival";
export const FASTER_CLASS_CARS_CASE = "fasterClass.cars";
export const FASTER_CLASS_CARS_BETWEEN_CASE = "fasterClass.carsBetween";
export const FASTER_CLASS_FIRST_CALL_HEARD_COND = "fasterClass.firstCallHeard";

/** The first calls the driver has heard, by the translator's id. */
const heardFirstCalls = new Set<number>();

/** The calls each car was announced with in its latest approach, on its own or in a group, by car index. */
const callsOf = new Map<number, { approachId: number; calls: TrafficFasterClassClosing[] }>();

/** Whether a call was spoken about this car in this approach (#1199). */
export function wasFasterClassCalled(carIdx: number, approachId: number): boolean {
  return callsOf.get(carIdx)?.approachId === approachId;
}

/** @internal Exported for test isolation only. */
export function _resetFasterClassCalls(): void {
  callsOf.clear();
  heardFirstCalls.clear();
}

/** This file's module state, for the Telemetry Snapshot (issue #1387). A pure read. */
export function readFasterClassDebugState(): {
  heardFirstCalls: number[];
  calledApproach: [carIdx: number, approachId: number][];
} {
  return {
    heardFirstCalls: [...heardFirstCalls],
    calledApproach: [...callsOf].map(([carIdx, { approachId }]) => [carIdx, approachId]),
  };
}

/** Every car a call announces: its own and those arriving with it. */
function announcedBy(data: TrafficFasterClassClosing): { carIdx: number; approachId: number }[] {
  return [data, ...data.followers];
}

/** Remembers the fire's cars as called. Always admits. */
function markCalled(ctx: ScenarioContext): boolean {
  const data = closingOf(ctx);

  if (data) {
    for (const { carIdx, approachId } of announcedBy(data)) {
      const earlier = wasFasterClassCalled(carIdx, approachId) ? (callsOf.get(carIdx)?.calls ?? []) : [];

      callsOf.set(carIdx, { approachId, calls: [...earlier, data] });
    }
  }

  return true;
}

/**
 * Forgets a call that was cut short, so the rating of each of its cars may
 * still be read out. Not for a car another call of the same approach announced.
 */
function forgetCall(event: ScenarioContext["event"]): void {
  const data = closingOf({ event });

  if (!data) return;

  for (const { carIdx, approachId } of announcedBy(data)) {
    if (!wasFasterClassCalled(carIdx, approachId)) continue;

    const calls = (callsOf.get(carIdx)?.calls ?? []).filter((call) => call !== data);

    if (calls.length > 0) callsOf.set(carIdx, { approachId, calls });
    else callsOf.delete(carIdx);
  }
}

/** The payload of the fire's own event, or null for any other event (or an imperative fire). */
function closingOf(ctx: Pick<ScenarioContext, "event">): TrafficFasterClassClosing | null {
  return ctx.event?.event === "traffic.fasterClassClosing"
    ? (ctx.event as SimEventOf<"traffic.fasterClassClosing">).data
    : null;
}

/** How long (ms) until the car arrives, from the moment the line would start. */
function arrivalMs(ctx: Pick<ScenarioContext, "event" | "now">): number | null {
  const data = closingOf(ctx);

  return data && data.arrivalSeconds * 1000 - Math.max(0, ctx.now - ctx.event!.timestamp);
}

/** The arrival as it is spoken, for the moment it is heard: 10 to 30 seconds, in fives; null = too little is left. */
function spokenArrival(ctx: Pick<ScenarioContext, "event" | "now">): number | null {
  const heardAfter = ARRIVAL_HEARD_AFTER_S[closingOf(ctx)?.call ?? "last"];
  const ms = arrivalMs(ctx);

  if (heardAfter === undefined || ms === null) return null;

  const seconds = Math.round((ms / 1000 - heardAfter) / ARRIVAL_STEP_S) * ARRIVAL_STEP_S;

  if (seconds < TRAFFIC_FASTER_CLASS_MIN_ARRIVAL_SECONDS) return null;

  return Math.min(TRAFFIC_FASTER_CLASS_MAX_ARRIVAL_SECONDS, seconds);
}

/** Whether the first call this one follows was said to its end. */
function wasFirstCallHeard(ctx: Pick<ScenarioContext, "event">): boolean {
  const id = closingOf(ctx)?.firstCallId ?? null;

  return id !== null && heardFirstCalls.has(id);
}

/** Every pool {@link FASTER_CLASS_ARRIVAL_VAR} can speak. */
export const FASTER_CLASS_ARRIVAL_DRAWS: readonly { group: typeof FASTER_CLASS_GROUP; base: string }[] = Array.from(
  {
    length: (TRAFFIC_FASTER_CLASS_MAX_ARRIVAL_SECONDS - TRAFFIC_FASTER_CLASS_MIN_ARRIVAL_SECONDS) / ARRIVAL_STEP_S + 1,
  },
  (_, i) => ({
    group: FASTER_CLASS_GROUP,
    base: `arrival-${TRAFFIC_FASTER_CLASS_MIN_ARRIVAL_SECONDS + i * ARRIVAL_STEP_S}`,
  }),
);

/** Registers what the faster-class scripts may name. Runs before the contracts are defined. */
export function registerFasterClassVocabulary(
  engine: Pick<IScenarioEngine, "defineVar" | "defineCase" | "defineCond">,
): void {
  engine.defineVar(
    FASTER_CLASS_ARRIVAL_VAR,
    (ctx) => {
      const seconds = spokenArrival(ctx);

      return seconds === null ? null : poolRef(FASTER_CLASS_GROUP, `arrival-${seconds}`);
    },
    "In how many seconds the faster car is with you, as estimated for the moment you hear it: ten to thirty, in steps of five, drawn from the faster-class group's pool for that number (faster-class/arrival-15). Nothing on an update and on the last call, which name no time.",
    { draws: FASTER_CLASS_ARRIVAL_DRAWS },
  );

  engine.defineCase(
    FASTER_CLASS_CARS_CASE,
    (ctx) => {
      const data = closingOf(ctx);

      return data && (data.followers.length > 0 ? "several" : "one");
    },
    {
      one: "One faster car is coming.",
      several: "Several are coming together, each within three seconds of the next.",
    },
    "How many cars of a faster class the call is about.",
  );

  engine.defineCase(
    FASTER_CLASS_CARS_BETWEEN_CASE,
    (ctx) => {
      const data = closingOf(ctx);

      return data && (["none", "one", "two", "three"][data.carsBetween] ?? "several");
    },
    {
      none: "Nobody is in between.",
      one: "One car is in between.",
      two: "Two cars are in between.",
      three: "Three cars are in between.",
      several: "Four or more cars are in between.",
    },
    "How many cars are on the track between you and the faster car, whatever their class. Cars in the pit lane do not count.",
  );

  engine.defineCond(
    FASTER_CLASS_FIRST_CALL_HEARD_COND,
    wasFirstCallHeard,
    "You have heard the first call about this car. Always true on an update and on a held-up line. On the last call it is false for a car that was close when the engineer first saw it, so that line can name what is coming.",
  );
}

/** The two contracts that speak the arrival. */
export const FASTER_CLASS_FIRST_SCENARIO_ID = "pit-crew.faster-class-first";
export const FASTER_CLASS_HELD_UP_SCENARIO_ID = "pit-crew.faster-class-held-up";

/** One contract. Its gate also keeps which cars were called, and forgets that when the line is cut. */
function fasterClassContract(
  line: string,
  call: TrafficFasterClassCall,
  description: string,
  speakGate: SpeakGate,
): ScenarioContract {
  return {
    id: `pit-crew.faster-class-${line}`,
    channel: AudioChannel.Voice,
    bus: AudioBus.Voice,
    base: "voice/{voice}",
    weight: WEIGHT.NORMAL,
    interrupt: true,
    // The translator says each call once, so a dropped one is lost.
    queueable: true,
    dropWhenCut: true,
    maxQueueWaitMs: FASTER_CLASS_MAX_QUEUE_WAIT_MS,
    // A first call about the next car never takes the place of a waiting last call.
    supersedeGroup: call === "last" ? "faster-class-last" : "faster-class",
    description,
    when: {
      event: "traffic.fasterClassClosing",
      where: (e) => (e as SimEventOf<"traffic.fasterClassClosing">).data.call === call,
    },
    speakGate: {
      ...speakGate,
      admit: (ctx) => speakGate.admit(ctx) && markCalled(ctx),
      release: (event) => {
        speakGate.release?.(event);
        forgetCall(event);
      },
    },
  };
}

/** The four contracts. */
export const FASTER_CLASS_CONTRACTS: readonly ScenarioContract[] = [
  fasterClassContract(
    "first",
    "first",
    "A car of a faster class, or several together, will reach you in about the seconds you set as notice; once per car until it has passed, stayed away for a lap or fallen far back.",
    {
      description: "Dropped if less than about ten seconds would be left when you hear the time.",
      admit: (ctx) => {
        const id = closingOf(ctx)?.firstCallId ?? null;

        if (id === null || spokenArrival(ctx) === null) return false;

        heardFirstCalls.add(id);

        return true;
      },
      release: (event) => {
        const id = closingOf({ event })?.firstCallId ?? null;

        if (id !== null) heardFirstCalls.delete(id);
      },
    },
  ),
  fasterClassContract(
    "update",
    "update",
    "Fewer cars are in between you and the faster car than you were last told, for at least a second and a half; nobody in between is called only while the car is ten seconds or more away.",
    {
      description:
        "Dropped if you did not hear the first call about the car to its end, or if nobody is in between any more and it would be with you in less than ten seconds.",
      admit: (ctx) =>
        wasFirstCallHeard(ctx) &&
        (closingOf(ctx)?.carsBetween !== 0 || (arrivalMs(ctx) ?? 0) >= FASTER_CLASS_MIN_ARRIVAL_MS),
    },
  ),
  fasterClassContract(
    "held-up",
    "heldUp",
    "The faster car will be with you at least eight seconds later than you were told; twice per car at most.",
    {
      description:
        "Dropped if you did not hear the first call about the car to its end, or if less than about ten seconds would be left when you hear the time.",
      admit: (ctx) => wasFirstCallHeard(ctx) && spokenArrival(ctx) !== null,
    },
  ),
  fasterClassContract(
    "last",
    "last",
    "The faster car will be with you in about six seconds, or is within seven tenths of a second, with or without a first call; not while a car is beside you or within five seconds of the last such call.",
    {
      description:
        "Dropped if the blue flag callout was spoken in the last five seconds, since that has told you, or if the car would be beside you by the time the line starts.",
      admit: (ctx) =>
        !wasBlueFlagSpokenWithin(FASTER_CLASS_BLUE_FLAG_MS, ctx.now) &&
        (arrivalMs(ctx) ?? 0) >= FASTER_CLASS_LAST_MIN_ARRIVAL_MS,
    },
  ),
];

/** The family's opt-in ids (`@iracedeck/callout-settings`). */
export type FasterClassCalloutId = CalloutIdOf<typeof FASTER_CLASS_CALLOUTS>;

export const FASTER_CLASS_SCENARIO_IDS: readonly string[] = FASTER_CLASS_CONTRACTS.map((c) => c.id);

/** What the scripts address: every `pool:faster-class/<base>` of the bundled one. The arrivals are the var's own draws. */
export const FASTER_CLASS_CLIP_SOURCES: readonly { group: typeof FASTER_CLASS_GROUP; base: string }[] = [
  { group: FASTER_CLASS_GROUP, base: "first" },
  { group: FASTER_CLASS_GROUP, base: "first-group" },
  { group: FASTER_CLASS_GROUP, base: "between-none" },
  { group: FASTER_CLASS_GROUP, base: "between-one" },
  { group: FASTER_CLASS_GROUP, base: "between-two" },
  { group: FASTER_CLASS_GROUP, base: "between-three" },
  { group: FASTER_CLASS_GROUP, base: "between-several" },
  { group: FASTER_CLASS_GROUP, base: "lost-time" },
  { group: FASTER_CLASS_GROUP, base: "last" },
  { group: FASTER_CLASS_GROUP, base: "last-group" },
];

/** Every call rides the one opt-in. */
export const SCENARIO_ID_TO_FASTER_CLASS_ID: Record<string, FasterClassCalloutId> = Object.fromEntries(
  FASTER_CLASS_SCENARIO_IDS.map((id) => [id, "approaching"]),
);
