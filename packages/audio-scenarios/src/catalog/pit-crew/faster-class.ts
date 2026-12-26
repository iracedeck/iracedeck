/**
 * Faster class approaching (issue #1119): the engineer's warning that a car of
 * a faster class is catching the player on the road, said while there is still
 * time to choose where to be passed. Once at the driver's notice window with
 * the seconds, once more at about three seconds, then nothing: the blue flag
 * takes over. The translator decides which car, when, and that a car is not
 * called twice (`diff/faster-class.ts`); the two contracts map its event to a
 * line.
 *
 * **Weight.** `WEIGHT.NORMAL` with `interrupt`, so it cuts only the background
 * lines below it, such as a gap call or a readback, which wait and come back
 * unless their own contract drops them when cut. An ordinary callout often
 * does neither, so cutting one would lose it: the call waits for it instead,
 * as it does for a flag, a caution and the spotter.
 *
 * **Never stale.** The words name seconds that count down, so a line waits
 * only briefly ({@link FASTER_CLASS_NOTICE_MAX_QUEUE_WAIT_MS},
 * {@link FASTER_CLASS_FOLLOW_UP_MAX_QUEUE_WAIT_MS}), and one an interrupt cuts
 * is gone. The follow-up replaces a notice still waiting.
 *
 * **The hand-off.** The follow-up is dropped when the blue-flag callout was
 * spoken in the last few seconds: it said the same. A blue flag that was shown
 * and not spoken, switched off or lost behind another line, drops nothing.
 *
 * **A group** arriving together gets one notice, in the plural.
 *
 * **One introduction.** Speaking either call remembers the approach of every
 * car it announced, so the rating readout (`closing-car.ts`, #1199) does not
 * introduce them again.
 *
 * One take per spoken figure, each a whole sentence, as the driver hears it.
 */
import { AudioBus, AudioChannel } from "@iracedeck/audio-service";
import { type CalloutIdOf, FASTER_CLASS_CALLOUTS } from "@iracedeck/callout-settings";
import {
  type SimEventOf,
  TRAFFIC_FASTER_CLASS_NOTICE_MAX_SECONDS,
  TRAFFIC_FASTER_CLASS_NOTICE_MIN_SECONDS,
  type TrafficFasterClassCall,
  type TrafficFasterClassClosing,
} from "@iracedeck/event-bus";

import type { ScenarioContext, ScenarioContract } from "../../dsl.js";
import { poolRef, WEIGHT } from "../../dsl.js";
import type { IScenarioEngine } from "../../interpreter.js";
import { wasBlueFlagSpokenWithin } from "./flag-alerts.js";

/** The clip group of both lines. */
export const FASTER_CLASS_GROUP = "faster-class";

/** How long a notice may wait for the radio: one ordinary line, in which the gap changes by about a second. */
export const FASTER_CLASS_NOTICE_MAX_QUEUE_WAIT_MS = 4000;

/** How long a follow-up may wait: past that the car is about to be alongside. */
export const FASTER_CLASS_FOLLOW_UP_MAX_QUEUE_WAIT_MS = 2000;

/** How long after a spoken blue-flag call the follow-up would only repeat it. */
export const FASTER_CLASS_BLUE_FLAG_MS = 5000;

/** The var that speaks the whole notice with its seconds. */
export const FASTER_CLASS_NOTICE_VAR = "fasterClass.notice";

/** The calls each car was announced with in its latest approach, on its own or in a group, by car index. */
const callsOf = new Map<number, { approachId: number; calls: TrafficFasterClassClosing[] }>();

/** Whether one of the two calls was spoken about this car in this approach (#1199). */
export function wasFasterClassCalled(carIdx: number, approachId: number): boolean {
  return callsOf.get(carIdx)?.approachId === approachId;
}

/** @internal Exported for test isolation only. */
export function _resetFasterClassCalls(): void {
  callsOf.clear();
}

/** This file's module state, for the Telemetry Snapshot (issue #1387). A pure read. */
export function readFasterClassDebugState(): { calledApproach: [carIdx: number, approachId: number][] } {
  return { calledApproach: [...callsOf].map(([carIdx, { approachId }]) => [carIdx, approachId]) };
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

/** The pool of a notice at `seconds`, for one car or for a group. */
function noticeBase(seconds: number, isGroup: boolean): string {
  return `${isGroup ? "notice-group" : "notice"}-${seconds}`;
}

/** Every pool a notice can speak: one per whole second the event can carry, for one car and for a group. */
export const FASTER_CLASS_NOTICE_DRAWS: readonly { group: typeof FASTER_CLASS_GROUP; base: string }[] = [
  false,
  true,
].flatMap((isGroup) =>
  Array.from(
    { length: TRAFFIC_FASTER_CLASS_NOTICE_MAX_SECONDS - TRAFFIC_FASTER_CLASS_NOTICE_MIN_SECONDS + 1 },
    (_, i) => ({ group: FASTER_CLASS_GROUP, base: noticeBase(TRAFFIC_FASTER_CLASS_NOTICE_MIN_SECONDS + i, isGroup) }),
  ),
);

/** Registers what the faster-class script may name. Runs before the contracts are defined. */
export function registerFasterClassVocabulary(engine: Pick<IScenarioEngine, "defineVar">): void {
  engine.defineVar(
    FASTER_CLASS_NOTICE_VAR,
    (ctx) => {
      const data = closingOf(ctx);

      return data?.call === "notice"
        ? poolRef(FASTER_CLASS_GROUP, noticeBase(data.seconds, data.followers.length > 0))
        : null;
    },
    "The whole notice about a car of a faster class closing on you, or several arriving together, with how far behind the first is in whole seconds, 4 to 30, drawn from the faster-class group's pool for that number (faster-class/notice-10, or faster-class/notice-group-10 for several). Nothing on the second call.",
    { draws: FASTER_CLASS_NOTICE_DRAWS },
  );
}

/** The notice's contract id. */
export const FASTER_CLASS_NOTICE_SCENARIO_ID = "pit-crew.faster-class-notice";

function fasterClassContract(
  line: string,
  call: TrafficFasterClassCall,
  maxQueueWaitMs: number,
  description: string,
): ScenarioContract {
  return {
    id: `pit-crew.faster-class-${line}`,
    channel: AudioChannel.Voice,
    bus: AudioBus.Voice,
    base: "voice/{voice}",
    family: "faster-class",
    weight: WEIGHT.NORMAL,
    interrupt: true,
    // The translator says each call once, so a dropped one is lost.
    queueable: true,
    dropWhenCut: true,
    maxQueueWaitMs,
    supersedeGroup: "faster-class",
    description,
    when: {
      event: "traffic.fasterClassClosing",
      where: (e) => (e as SimEventOf<"traffic.fasterClassClosing">).data.call === call,
    },
  };
}

/** The two contracts. */
export const FASTER_CLASS_CONTRACTS: readonly ScenarioContract[] = [
  {
    ...fasterClassContract(
      "notice",
      "notice",
      FASTER_CLASS_NOTICE_MAX_QUEUE_WAIT_MS,
      "A car of a faster class, or several together, any number of laps up or down, closes to within your notice window behind you on the road; once per car until it has passed or stayed away for a lap.",
    ),
    speakGate: {
      description:
        "Always spoken once it reaches the radio; speaking it means the ratings of its cars are not read out as well.",
      admit: markCalled,
      release: forgetCall,
    },
  },
  {
    ...fasterClassContract(
      "follow-up",
      "followUp",
      FASTER_CLASS_FOLLOW_UP_MAX_QUEUE_WAIT_MS,
      "The car of a faster class the notice was about is still closing at about three seconds behind you: the last call before the blue flag.",
    ),
    speakGate: {
      description:
        "Dropped if the blue flag callout was spoken in the last five seconds, since that has told you; speaking it means the car's rating is not read out as well.",
      admit: (ctx) => !wasBlueFlagSpokenWithin(FASTER_CLASS_BLUE_FLAG_MS, ctx.now) && markCalled(ctx),
      release: forgetCall,
    },
  },
];

/** The family's opt-in ids (`@iracedeck/callout-settings`). */
export type FasterClassCalloutId = CalloutIdOf<typeof FASTER_CLASS_CALLOUTS>;

/** Both calls ride the one opt-in. */
export const SCENARIO_ID_TO_FASTER_CLASS_ID: Record<string, FasterClassCalloutId> = {
  [FASTER_CLASS_NOTICE_SCENARIO_ID]: "approaching",
  "pit-crew.faster-class-follow-up": "approaching",
};

export const FASTER_CLASS_SCENARIO_IDS: readonly string[] = FASTER_CLASS_CONTRACTS.map((c) => c.id);

/** The pools the bundled script addresses by name; the notices are {@link FASTER_CLASS_NOTICE_VAR}'s draws. */
export const FASTER_CLASS_CLIP_SOURCES: readonly { group: typeof FASTER_CLASS_GROUP; base: string }[] = [
  { group: FASTER_CLASS_GROUP, base: "follow-up" },
];
