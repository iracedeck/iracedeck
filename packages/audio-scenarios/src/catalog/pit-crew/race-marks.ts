/**
 * Race marks: how much of the race is left, called at the marks the driver
 * chose (epic #939).
 *
 * - The laps to go (issue #1975): one contract for each of
 *   `RACE_LAPS_REMAINING_MARKS`, on `race.lapsRemaining.crossed`.
 * - The time to go (issue #1976), on `race.timeRemaining.crossed`: one contract
 *   for each minute mark of `RACE_TIME_REMAINING_MARKS`, and one for all its
 *   full hours, which share an opt-in. Which hour it is comes from the
 *   `raceMarks.hoursToGo` var.
 *
 * The translator (`diff/race-distance.ts`) decides everything about the count:
 * which limit ends the race, the silent first reading, and that a mark is
 * published only at that very count and never for one jumped over. Each
 * contract here just filters its count, so a pack can phrase or skip every
 * mark on its own. The mark events never say that a replay or a car out of
 * the race is on screen, so the contracts carry the flag family's
 * {@link createLiveRaceCar} gate, like the ten- and five-to-go calls they
 * replaced: a race session, live in the car, not after the finish.
 *
 * **Scheduling.** Ordinary `WEIGHT.NORMAL` news that cuts nothing and waits
 * its turn (`queueable`), since a mark is published once and a dropped one is
 * lost. All marks share one `family` and one `supersedeGroup`: a newer mark
 * makes the older one untrue, playing or waiting. A mark may wait longer than
 * the engine's default ({@link RACE_MARK_MAX_QUEUE_WAIT_MS}), because a car
 * alongside holds the radio for the spotter, and its speak-time gate drops it
 * once it is no longer true, which on a short oval is within the wait. The
 * engine asks that gate once, so a mark cut after it began would come back
 * unchecked: `dropWhenCut` ends it instead (a re-gated replay is #1774). A
 * full-course caution silences nothing here (the epic spec's decision 6).
 *
 * **Halfway.** A mark that falls on the race's midpoint arrives flagged
 * `atHalfway` and is called like any other, because nothing else says that
 * number yet. The halfway call (#1977) brings the setting that silences it.
 */
import { AudioBus, AudioChannel } from "@iracedeck/audio-service";
import type { CalloutIdOf, RACE_LAPS_LEFT_CALLOUTS, RACE_TIME_LEFT_CALLOUTS } from "@iracedeck/callout-settings";
import {
  RACE_LAPS_REMAINING_MARKS,
  RACE_TIME_REMAINING_MARKS,
  type RaceLapsRemainingMark,
  type RaceTimeRemainingMark,
  type SessionClass,
  type SimEventName,
  type SimEventOf,
} from "@iracedeck/event-bus";
import { resolveLapsRemaining, resolveTimeRemainingS, type TelemetryData } from "@iracedeck/iracing-sdk";

import type { ScenarioContract, SpeakGate } from "../../dsl.js";
import { poolRef, WEIGHT } from "../../dsl.js";
import type { IScenarioEngine, VarDraw } from "../../interpreter.js";
import { createLiveRaceCar } from "./flag-alerts.js";

/** What the race-mark contracts read beyond their event. */
export type RaceMarkContractDeps = {
  /** The classified session, for the race gate. */
  getSessionClass: () => SessionClass | null;
  /** The live reading, for the speak-time gate; `null` while there is none. */
  getLatestTelemetry: () => TelemetryData | null;
};

/**
 * How long a mark may wait for the radio. A car alongside keeps every line
 * below the spotter's floor waiting, often for longer than the default 8 s,
 * and a mark is never published again. The speak-time gate is what keeps a
 * mark heard this late true.
 */
export const RACE_MARK_MAX_QUEUE_WAIT_MS = 30_000;

/** Stable identifier for each laps-to-go mark's opt-in (issue #1975). */
export type RaceLapsLeftCalloutId = CalloutIdOf<typeof RACE_LAPS_LEFT_CALLOUTS>;

/** The scheduling every race mark shares, whatever it counts, so the marks cannot drift apart. */
function raceMarkContract(
  subject: string,
  when: ScenarioContract["when"],
  description: string,
  speakGate: SpeakGate,
): ScenarioContract {
  return {
    id: `pit-crew.race-${subject}`,
    channel: AudioChannel.Voice,
    bus: AudioBus.Voice,
    base: "voice/{voice}",
    weight: WEIGHT.NORMAL,
    queueable: true,
    dropWhenCut: true,
    family: "race-marks",
    supersedeGroup: "race-marks",
    maxQueueWaitMs: RACE_MARK_MAX_QUEUE_WAIT_MS,
    speakGate,
    when,
    description,
  };
}

/** A mark is dropped once the lap count has moved off it; an unreadable count (no sim, the harness) admits. */
function stillAtLaps(count: RaceLapsRemainingMark, deps: RaceMarkContractDeps): SpeakGate {
  return {
    description: "Dropped if the laps to go have changed while it waited for the radio.",
    admit: () => {
      const left = resolveLapsRemaining(deps.getLatestTelemetry());

      return left === null || left === count;
    },
  };
}

/** The laps-to-go contracts, highest mark first. `registerPitCrew` builds them with the sim's session read. */
export function buildRaceLapsLeftContracts(deps: RaceMarkContractDeps): readonly ScenarioContract[] {
  const liveRaceCar = createLiveRaceCar(deps.getSessionClass);

  return RACE_LAPS_REMAINING_MARKS.map((count) =>
    raceMarkContract(
      `laps-left-${count}`,
      {
        event: "race.lapsRemaining.crossed",
        where: (e) => (e as SimEventOf<"race.lapsRemaining.crossed">).data.count === count && liveRaceCar(e),
      },
      `The leader starts a lap with ${count} laps to go in a race that ends on its lap count, while you are live in the car.`,
      stillAtLaps(count, deps),
    ),
  );
}

/** Contract ids in registration order; a build with no session read has the same ids. */
export const RACE_LAPS_LEFT_SCENARIO_IDS: readonly string[] = buildRaceLapsLeftContracts({
  getSessionClass: () => null,
  getLatestTelemetry: () => null,
}).map((c) => c.id);

/** Scenario id → opt-in id, one per mark. */
export const SCENARIO_ID_TO_RACE_LAPS_LEFT_ID: Readonly<Record<string, RaceLapsLeftCalloutId>> = Object.fromEntries(
  RACE_LAPS_REMAINING_MARKS.map((count) => [`pit-crew.race-laps-left-${count}`, `laps-left-${count}`] as const),
);

/**
 * The clip sources the bundled scripts draw the laps-to-go lines from, one per
 * mark. A `(group, base)` a script addresses is published: renaming one is a
 * rename in every pack.
 */
export const RACE_LAPS_LEFT_CLIP_SOURCES: readonly {
  group: "race-marks";
  base: `laps-${RaceLapsRemainingMark}`;
}[] = RACE_LAPS_REMAINING_MARKS.map((count) => ({ group: "race-marks", base: `laps-${count}` }));

// ─── Time to go (issue #1976) ────────────────────────────────────────────────

/** Stable identifier for each time-to-go opt-in (issue #1976). */
export type RaceTimeLeftCalloutId = CalloutIdOf<typeof RACE_TIME_LEFT_CALLOUTS>;

/** The one contract for every full hour. */
export const RACE_TIME_LEFT_HOURLY_SCENARIO_ID = "pit-crew.race-time-left-hourly";

/**
 * How far past its time a mark may still be said, in seconds: the lateness the
 * translator allows itself when it publishes one, so the wait for the radio
 * adds nothing to it.
 */
export const RACE_TIME_MARK_TRUE_FOR_S = 30;

const isFullHour = (minutes: number): boolean => minutes % 60 === 0;

const MINUTE_MARKS = RACE_TIME_REMAINING_MARKS.filter((minutes) => !isFullHour(minutes));
const HOURS = RACE_TIME_REMAINING_MARKS.filter(isFullHour).map((minutes) => minutes / 60);

const minutesOf = (e: SimEventOf<SimEventName>): RaceTimeRemainingMark =>
  (e as SimEventOf<"race.timeRemaining.crossed">).data.minutes;

/** Drops a mark once the clock is well past it, or above it again after an extension; an unreadable clock admits. */
function stillAtTime(deps: RaceMarkContractDeps): SpeakGate {
  return {
    description: `Dropped if the race clock is ${RACE_TIME_MARK_TRUE_FOR_S} seconds or more past the mark, or time was added, while it waited for the radio.`,
    admit: ({ event }) => {
      const left = resolveTimeRemainingS(deps.getLatestTelemetry());

      if (left === null || event === null) return true;

      const pastMark = minutesOf(event) * 60 - left;

      return pastMark >= 0 && pastMark < RACE_TIME_MARK_TRUE_FOR_S;
    },
  };
}

/** The time-to-go contracts: every full hour first, then the minute marks from the highest. */
export function buildRaceTimeLeftContracts(deps: RaceMarkContractDeps): readonly ScenarioContract[] {
  const liveRaceCar = createLiveRaceCar(deps.getSessionClass);
  const speakGate = stillAtTime(deps);
  const timeMark = (subject: string, matches: (minutes: number) => boolean, moment: string): ScenarioContract =>
    raceMarkContract(
      `time-left-${subject}`,
      { event: "race.timeRemaining.crossed", where: (e) => matches(minutesOf(e)) && liveRaceCar(e) },
      `The race clock reaches ${moment} in a race that ends on time, while you are live in the car.`,
      speakGate,
    );

  return [
    timeMark("hourly", isFullHour, "a full number of hours to go, from 23 down to 1,"),
    ...MINUTE_MARKS.map((mark) => timeMark(String(mark), (minutes) => minutes === mark, `${mark} minutes to go`)),
  ];
}

/** Contract ids in registration order; a build with no session read has the same ids. */
export const RACE_TIME_LEFT_SCENARIO_IDS: readonly string[] = buildRaceTimeLeftContracts({
  getSessionClass: () => null,
  getLatestTelemetry: () => null,
}).map((c) => c.id);

/** Scenario id → opt-in id: the two differ only in their prefix. */
export const SCENARIO_ID_TO_RACE_TIME_LEFT_ID: Readonly<Record<string, RaceTimeLeftCalloutId>> = Object.fromEntries(
  RACE_TIME_LEFT_SCENARIO_IDS.map((id) => [id, id.replace("pit-crew.race-", "") as RaceTimeLeftCalloutId] as const),
);

/** The minute-mark clips the bundled scripts address directly, one per mark. */
export const RACE_TIME_LEFT_CLIP_SOURCES: readonly { group: "race-marks"; base: string }[] = MINUTE_MARKS.map(
  (minutes) => ({ group: "race-marks", base: `minutes-${minutes}` }),
);

const RACE_HOURS_GROUP = "race-hours";
const hoursBase = (hours: number): string => `hours-${hours}`;

/** Every pool `raceMarks.hoursToGo` can name, one per full hour. */
export const RACE_HOURS_CLIP_DRAWS: readonly VarDraw[] = HOURS.map((hours) => ({
  group: RACE_HOURS_GROUP,
  base: hoursBase(hours),
  contracts: [RACE_TIME_LEFT_HOURLY_SCENARIO_ID],
}));

/** Registers what the race-mark scripts may name; call before the first `setScripts`. */
export function registerRaceMarksVocabulary(engine: IScenarioEngine): void {
  engine.defineVar(
    "raceMarks.hoursToGo",
    ({ event }) => {
      if (event?.event !== "race.timeRemaining.crossed") return null;

      const minutes = minutesOf(event);

      return isFullHour(minutes) ? poolRef(RACE_HOURS_GROUP, hoursBase(minutes / 60)) : null;
    },
    'The full hours to go in a race that ends on time, as one whole line from the race-hours group: "Three hours to go." Null for a minute mark, which has a callout of its own.',
    { draws: RACE_HOURS_CLIP_DRAWS },
  );
}
