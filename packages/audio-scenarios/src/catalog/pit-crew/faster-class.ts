/**
 * Faster class approaching (issue #1119): the engineer's warning that a car of
 * a faster class is catching the player on the road, said while there is still
 * time to choose where to be passed. Once at the driver's notice window with
 * the seconds, once more at about three seconds, then nothing: the blue flag
 * takes over. The translator decides which car, when, and that a car is not
 * called twice (`diff/faster-class.ts`); the two contracts map its event to a
 * line.
 *
 * **Weight.** {@link FASTER_CLASS_WEIGHT}, between the ordinary callouts and
 * `WEIGHT.SAFETY`, with `interrupt`: a ten-second notice that waits behind a
 * long gap call is heard at four seconds, so it cuts one, while a flag, a
 * caution, the pit-speeding cue and the spotter keep the radio.
 *
 * **Never stale.** The words name seconds that count down, so a line waits at
 * most {@link FASTER_CLASS_MAX_QUEUE_WAIT_MS}, and one an interrupt cuts is
 * gone. The follow-up replaces a notice still waiting.
 *
 * **The hand-off.** The follow-up is dropped while the driver is shown the blue
 * flag and that callout is on: it has just said the same. With the blue-flag
 * callout off nothing was said, so the follow-up is heard.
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
import { Flags, hasFlag } from "@iracedeck/iracing-sdk";
import type { TelemetryData } from "@iracedeck/sim-events-iracing";

import type { ScenarioContext, ScenarioContract } from "../../dsl.js";
import { poolRef, WEIGHT } from "../../dsl.js";
import type { IScenarioEngine } from "../../interpreter.js";

/** The clip group of both lines. */
export const FASTER_CLASS_GROUP = "faster-class";

/** Above an ordinary callout, below a flag (module header). */
export const FASTER_CLASS_WEIGHT = WEIGHT.NORMAL + 10;

/** How long a line may wait for the radio before its seconds are too wrong to say. */
export const FASTER_CLASS_MAX_QUEUE_WAIT_MS = 2000;

/** The var that speaks the whole notice with its seconds. */
export const FASTER_CLASS_NOTICE_VAR = "fasterClass.notice";

/** What the contracts read outside their own event. */
export type FasterClassContractDeps = {
  /** The latest telemetry tick; `null` with none (no sim, or the scenario harness). */
  getLatestTelemetry: () => TelemetryData | null;
  /** Whether the driver has the blue-flag callout on. */
  getBlueFlagCalloutEnabled: () => boolean;
};

/** The payload of the fire's own event, or null for any other event (or an imperative fire). */
function closingOf(ctx: Pick<ScenarioContext, "event">): TrafficFasterClassClosing | null {
  return ctx.event?.event === "traffic.fasterClassClosing"
    ? (ctx.event as SimEventOf<"traffic.fasterClassClosing">).data
    : null;
}

/** The pool of a notice at `seconds`. */
function noticeBase(seconds: number): string {
  return `notice-${seconds}`;
}

/** Every pool a notice can speak: one per whole second the event can carry. */
export const FASTER_CLASS_NOTICE_DRAWS: readonly { group: typeof FASTER_CLASS_GROUP; base: string }[] = Array.from(
  { length: TRAFFIC_FASTER_CLASS_NOTICE_MAX_SECONDS - TRAFFIC_FASTER_CLASS_NOTICE_MIN_SECONDS + 1 },
  (_, i) => ({ group: FASTER_CLASS_GROUP, base: noticeBase(TRAFFIC_FASTER_CLASS_NOTICE_MIN_SECONDS + i) }),
);

/** Registers what the faster-class script may name. Runs before the contracts are defined. */
export function registerFasterClassVocabulary(engine: Pick<IScenarioEngine, "defineVar">): void {
  engine.defineVar(
    FASTER_CLASS_NOTICE_VAR,
    (ctx) => {
      const data = closingOf(ctx);

      return data?.call === "notice" ? poolRef(FASTER_CLASS_GROUP, noticeBase(data.seconds)) : null;
    },
    "The whole notice about a car of a faster class closing on you, with how far behind it is in whole seconds, 4 to 30, drawn from the faster-class group's notice pool for that number (faster-class/notice-10). Nothing on the second call.",
    { draws: FASTER_CLASS_NOTICE_DRAWS },
  );
}

/** The notice's contract id. */
export const FASTER_CLASS_NOTICE_SCENARIO_ID = "pit-crew.faster-class-notice";

function fasterClassContract(line: string, call: TrafficFasterClassCall, description: string): ScenarioContract {
  return {
    id: `pit-crew.faster-class-${line}`,
    channel: AudioChannel.Voice,
    bus: AudioBus.Voice,
    base: "voice/{voice}",
    family: "faster-class",
    weight: FASTER_CLASS_WEIGHT,
    interrupt: true,
    // The translator says each call once, so a dropped one is lost.
    queueable: true,
    dropWhenCut: true,
    maxQueueWaitMs: FASTER_CLASS_MAX_QUEUE_WAIT_MS,
    supersedeGroup: "faster-class",
    description,
    when: {
      event: "traffic.fasterClassClosing",
      where: (e) => (e as SimEventOf<"traffic.fasterClassClosing">).data.call === call,
    },
  };
}

/** The two contracts, the follow-up's gate closing over `deps`. */
export function buildFasterClassContracts(deps: FasterClassContractDeps): readonly ScenarioContract[] {
  return [
    fasterClassContract(
      "notice",
      "notice",
      "A car of a faster class, any number of laps up or down, closes to within your notice window behind you on the road; once per car until it has passed or stayed away for a lap.",
    ),
    {
      ...fasterClassContract(
        "follow-up",
        "followUp",
        "The car of a faster class the notice was about is still closing at about three seconds behind you: the last call before the blue flag.",
      ),
      speakGate: {
        description:
          "Dropped while you are shown the blue flag, if the blue flag callout is on, since that has told you.",
        admit: () => !blueFlagTold(deps),
      },
    },
  ];
}

/** Whether the blue-flag callout has told the driver already (module header). */
function blueFlagTold(deps: FasterClassContractDeps): boolean {
  return deps.getBlueFlagCalloutEnabled() && hasFlag(deps.getLatestTelemetry()?.SessionFlags, Flags.Blue);
}

/** A build with no sim wired, for the id lists and the tests. */
export const FASTER_CLASS_CONTRACTS: readonly ScenarioContract[] = buildFasterClassContracts({
  getLatestTelemetry: () => null,
  getBlueFlagCalloutEnabled: () => true,
});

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
